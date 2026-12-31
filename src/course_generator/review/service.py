"""Content review service: AI review, multi-target repair, and verification.

Responsibilities:
- Run an independent AI reviewer over one topic's lesson and quiz, serialized
  with stable section/block/question references.
- Normalize review issues into logical defects with one or more structured
  targets, deduplicate findings across review calls, ignore suggestions, and
  validate every target against the current lesson/quiz.
- Repair each selected logical issue atomically across all affected targets in
  one bounded repair call, then verify explicit per-issue verdicts against the
  complete updated lesson/quiz with at most two repair and two verification
  rounds.
- Preserve unrelated verified corrections while reverting only defective,
  inconclusive, or unresolved issue groups, protect manually edited content,
  and block a topic when a critical issue remains unresolved (returning the
  original content so partial repairs are never published).
- Aggregate per-topic outcomes into a compact build review report.

Boundaries:
- Pure orchestration over immutable domain models plus ``LLMPort`` calls; no
  persistence, database, HTTP, or configuration access.
- Reviewer prompts and schemas come from ``llm/prompts.py`` and
  ``llm/schemas.py``; structural lesson validation stays in
  ``notes/validation.py``. Deterministic content checks were intentionally
  removed from this pipeline (see ``docs/DECISION_HISTORY.md``); only schema,
  target-integrity, and patch-structure validation happen here.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from ..domain.errors import ValidationError
from ..domain.models import CourseTopic, Note, NoteBlock, NoteSection, Question
from ..domain.note_blocks import (
    CALLOUT_VARIANTS,
    EXAMPLE_VARIANTS,
    block_to_dict,
    normalize_block_type,
    section_blocks,
)
from ..domain.refs import LessonRefs, resolved_section_id
from ..llm.prompts import (
    REVIEW_PROMPT_VERSION,
    lesson_review_messages,
    quiz_review_messages,
    repair_messages,
    review_messages,
    verify_repair_messages,
)
from ..llm.schemas import (
    ContentReviewSchema,
    NoteBlockSchema,
    QuestionSchema,
    RepairPatchSchema,
    RepairVerificationSchema,
    ReviewIssueSchema,
)
from ..notes.visuals import visual_html_error
from ..ports.llm import LLMPort
from ..quiz.generator import to_question

# Maximum number of logical issues automatically repaired per topic. This caps
# how many distinct defects a noisy review can send through repair/verify.
MAX_TOPIC_REPAIRS = 4

# Maximum total target patches attempted across all repair rounds per topic.
MAX_TOTAL_TARGET_PATCHES = 12

# Maximum repair rounds (initial multi-target repair plus one bounded follow-up).
MAX_REPAIR_ROUNDS = 2

# Maximum batched verification calls per topic (initial plus one re-verification).
MAX_VERIFICATION_ROUNDS = 2

# Severity -> canonical sort rank (lower is more important).
_SEVERITY_RANK: dict[str, int] = {
    "critical": 0,
    "major": 1,
    "minor": 2,
    "suggestion": 3,
}

# Canonical legacy keys every review issue mapping carries for the build
# report/SPA; new payloads add ``issue_id`` and ``targets`` alongside these.
_ISSUE_KEYS: tuple[str, ...] = (
    "category",
    "severity",
    "problem",
    "observed",
    "expected",
    "section_id",
    "block_id",
    "question_id",
    "confidence",
    "suggested_action",
)
_SEVERITY_ORDER: tuple[str, ...] = ("critical", "major", "minor", "suggestion")

# Prompt-size caps: enough context to judge correctness without sending an
# unbounded transcript or lesson repeatedly.
_MAX_EVIDENCE_CHARS = 12_000
_MAX_CONTEXT_CHARS = 8_000

_KEY_POINT_REF_RE = re.compile(r"^(?:key[\s_-]?points?|kp)\s*[:#\[]?\s*(\d+)", re.IGNORECASE)
_DIGITS_RE = re.compile(r"^\[?(\d+)\]?$")

_TargetKind = Literal["block", "question", "summary", "key_point"]
_TargetKey = tuple[str, str, str]

# Supported target kind aliases (mirrors the schema's normalization contract).
_TARGET_KIND_ALIASES: dict[str, _TargetKind] = {
    "block": "block",
    "note_block": "block",
    "lesson_block": "block",
    "question": "question",
    "quiz_question": "question",
    "summary": "summary",
    "note_summary": "summary",
    "key_point": "key_point",
    "keypoint": "key_point",
    "key_points": "key_point",
    "key_point_ref": "key_point",
    "takeaway": "key_point",
}


@dataclass(frozen=True)
class TopicReviewOutcome:
    """Result of reviewing one topic's lesson and quiz.

    ``note`` and ``questions`` are the publishable content: the repaired
    content when the topic is not blocked, or the original content when a
    critical issue remained unresolved or the note was manually edited
    (``skipped_manual``). Unresolved issues are plain mappings compatible with
    the API/SPA ``ReviewIssue`` shape without topic fields (added by
    :func:`build_review_report`).
    """

    note: Note
    questions: tuple[Question, ...]
    issues_found: int = 0
    issues_corrected: int = 0
    unresolved: tuple[dict[str, Any], ...] = ()
    blocked: bool = False
    review_calls: int = 0
    repair_calls: int = 0
    verification_calls: int = 0
    skipped_manual: bool = False


@dataclass(frozen=True)
class _Target:
    """Stable repairable target within one topic's content."""

    kind: _TargetKind
    ident: str
    section_id: str = ""


@dataclass(frozen=True)
class _BlockLocation:
    """Resolved position of a block inside the current note."""

    target: _Target
    section_index: int
    block_index: int


@dataclass
class _AppliedTargetPatch:
    """Applied repair for one target with enough state to revert it exactly."""

    issue_id: str
    target: _Target
    original_snapshot: str
    repaired_snapshot: str = ""
    original_block: NoteBlock | None = None
    original_question: Question | None = None
    original_text: str = ""
    key_point_index: int = -1


@dataclass
class _TrackedIssue:
    """Working AI-reported logical issue with repair/verification state."""

    data: dict[str, Any]
    issue_id: str = ""
    targets: list[_Target] = field(default_factory=list)
    targets_parse_invalid: bool = False
    targets_valid: bool = False
    invalid_target_labels: list[str] = field(default_factory=list)
    status: str = "open"
    note: str = ""
    verification_failed: bool = False
    patches: dict[_TargetKey, _AppliedTargetPatch] = field(default_factory=dict)
    pending_targets: list[_Target] = field(default_factory=list)
    remaining_targets: list[_Target] = field(default_factory=list)
    verification_feedback: str = ""
    is_new: bool = False


def _normalize_token(value: object) -> str:
    """Normalize a free-form label to lowercase snake_case tokens."""
    if not isinstance(value, str):
        return ""
    return re.sub(r"[^a-z0-9]+", "_", value.strip().casefold()).strip("_")


def _clean_text(value: object) -> str:
    """Return a trimmed string, treating missing values as empty."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    return str(value).strip()


def _normalize_target_kind(value: object) -> _TargetKind | None:
    """Map target kind aliases onto the four structured target kinds."""
    return _TARGET_KIND_ALIASES.get(_normalize_token(value))


def _parse_key_point_index(value: str) -> int | None:
    """Parse key-point reference spellings (``key_point:1``, ``1``) to an index."""
    text = value.strip()
    if not text:
        return None
    match = _KEY_POINT_REF_RE.match(text)
    if match is not None:
        return int(match.group(1))
    digits = _DIGITS_RE.match(text)
    if digits is not None:
        return int(digits.group(1))
    return None


def _parse_target_mapping(raw: Mapping[str, Any]) -> _Target | None:
    """Parse one structured target mapping into a canonical :class:`_Target`."""
    kind = _normalize_target_kind(
        raw.get("type") or raw.get("target_type") or raw.get("kind") or ""
    )
    if kind is None:
        return None
    section_id = _clean_text(raw.get("section_id"))
    ident = _clean_text(
        raw.get("id") or raw.get("target_id") or raw.get("block_id") or raw.get("question_id")
    )
    if kind == "block":
        if not ident:
            return None
        if ident.casefold() == "summary":
            return _Target("summary", "summary")
        if _KEY_POINT_REF_RE.match(ident):
            index = _parse_key_point_index(ident)
            if index is not None:
                return _Target("key_point", str(index))
        return _Target("block", ident, section_id)
    if kind == "question":
        if not ident:
            return None
        return _Target("question", ident, section_id)
    if kind == "summary":
        if ident and ident.casefold() not in {"summary", "note_summary", "block:summary"}:
            return None
        return _Target("summary", "summary")
    # key_point
    index = _parse_key_point_index(ident)
    if index is None:
        return None
    return _Target("key_point", str(index))


def _target_from_legacy(data: Mapping[str, Any]) -> _Target | None:
    """Derive a single structured target from legacy singular issue refs."""
    question_id = _clean_text(data.get("question_id"))
    block_id = _clean_text(data.get("block_id"))
    section_id = _clean_text(data.get("section_id"))
    if question_id:
        return _Target("question", question_id, section_id)
    if block_id:
        if block_id.casefold() == "summary":
            return _Target("summary", "summary")
        if _KEY_POINT_REF_RE.match(block_id):
            index = _parse_key_point_index(block_id)
            if index is not None:
                return _Target("key_point", str(index))
        return _Target("block", block_id, section_id)
    if section_id.casefold() == "summary":
        return _Target("summary", "summary")
    return None


def _target_key(target: _Target) -> _TargetKey:
    """Return the stable identity key for one target."""
    if target.kind == "block":
        return ("block", target.section_id, target.ident)
    if target.kind == "question":
        return ("question", "", target.ident)
    return (target.kind, "", target.ident)


def _add_target(targets: list[_Target], incoming: _Target) -> None:
    """Append ``incoming`` unless a target with the same identity exists."""
    key = _target_key(incoming)
    if any(_target_key(existing) == key for existing in targets):
        return
    targets.append(incoming)


def _target_payload(target: _Target) -> dict[str, str]:
    """Return the public structured target mapping."""
    if target.kind == "block":
        return {"type": "block", "section_id": target.section_id, "id": target.ident}
    if target.kind == "question":
        return {"type": "question", "section_id": target.section_id, "id": target.ident}
    if target.kind == "summary":
        return {"type": "summary", "section_id": "", "id": "summary"}
    return {"type": "key_point", "section_id": "", "id": target.ident}


def _target_label(target: _Target) -> str:
    """Return a stable unique label used in repair/verification payloads."""
    if target.kind == "block":
        return f"block:{target.section_id}/{target.ident}"
    if target.kind == "question":
        return f"question:{target.ident}"
    if target.kind == "key_point":
        return f"key_point:{target.ident}"
    return "summary"


def _sync_legacy_refs(issue: _TrackedIssue) -> None:
    """Synchronize legacy singular refs from the first structured target."""
    if not issue.targets:
        return
    first = issue.targets[0]
    if first.kind == "block":
        issue.data["section_id"] = first.section_id
        issue.data["block_id"] = first.ident
        issue.data["question_id"] = ""
    elif first.kind == "question":
        issue.data["section_id"] = first.section_id
        issue.data["block_id"] = ""
        issue.data["question_id"] = first.ident
    elif first.kind == "summary":
        issue.data["section_id"] = ""
        issue.data["block_id"] = "summary"
        issue.data["question_id"] = ""
    else:
        issue.data["section_id"] = ""
        issue.data["block_id"] = f"key_point:{first.ident}"
        issue.data["question_id"] = ""


def _issue_from_schema(schema: ReviewIssueSchema) -> _TrackedIssue:
    """Normalize a schema-validated reviewer issue into a tracked issue."""
    dumped = schema.model_dump()
    data = {key: _clean_text(dumped.get(key, "")) for key in _ISSUE_KEYS}
    issue_id = _clean_text(dumped.get("issue_id"))
    raw_targets = dumped.get("targets") or []
    targets: list[_Target] = []
    parse_invalid = False
    if isinstance(raw_targets, Mapping):
        raw_targets = [raw_targets]
    if isinstance(raw_targets, Sequence) and not isinstance(raw_targets, (str, bytes)):
        for raw in raw_targets:
            mapping = raw.model_dump() if hasattr(raw, "model_dump") else raw
            if not isinstance(mapping, Mapping):
                parse_invalid = True
                continue
            parsed = _parse_target_mapping(mapping)
            if parsed is None:
                parse_invalid = True
                continue
            _add_target(targets, parsed)
    else:
        parse_invalid = True
    if not raw_targets:
        legacy = _target_from_legacy(data)
        if legacy is not None:
            targets.append(legacy)
    elif (
        "targets" not in getattr(schema, "model_fields_set", set())
        and targets
        and targets[0].kind == "question"
        and not targets[0].section_id
        and data["section_id"]
    ):
        # Legacy question refs may carry a section_id that the schema-derived
        # question target omits; keep it on the target so synced legacy refs
        # remain stable for old reports.
        targets[0] = replace(targets[0], section_id=data["section_id"])
    issue = _TrackedIssue(
        data=data,
        issue_id=issue_id,
        targets=targets,
        targets_parse_invalid=parse_invalid,
    )
    _sync_legacy_refs(issue)
    return issue


def _problem_key(problem: object) -> str:
    """Normalize problem text for deduplication."""
    return " ".join(str(problem or "").casefold().split()).rstrip(" .:;!?")


def _same_problem(a: Mapping[str, Any], b: Mapping[str, Any]) -> bool:
    """True when two issues carry the same non-empty normalized problem text."""
    key_a = _problem_key(a.get("problem"))
    key_b = _problem_key(b.get("problem"))
    return bool(key_a) and key_a == key_b


def _same_refs(a: Mapping[str, Any], b: Mapping[str, Any]) -> bool:
    """True when two issues reference the same non-empty legacy refs."""
    refs_a = (
        str(a.get("section_id") or ""),
        str(a.get("block_id") or ""),
        str(a.get("question_id") or ""),
    )
    refs_b = (
        str(b.get("section_id") or ""),
        str(b.get("block_id") or ""),
        str(b.get("question_id") or ""),
    )
    return refs_a == refs_b and any(refs_a)


def _same_targets(a: Sequence[_Target], b: Sequence[_Target]) -> bool:
    """True when two issues target the exact same non-empty target set."""
    keys_a = {_target_key(target) for target in a}
    keys_b = {_target_key(target) for target in b}
    return bool(keys_a) and keys_a == keys_b


def _same_evidence(a: Mapping[str, Any], b: Mapping[str, Any]) -> bool:
    """True when two findings cite the same non-empty observed/expected pair."""
    observed_a = _problem_key(a.get("observed"))
    observed_b = _problem_key(b.get("observed"))
    expected_a = _problem_key(a.get("expected"))
    expected_b = _problem_key(b.get("expected"))
    return bool(observed_a or expected_a) and observed_a == observed_b and expected_a == expected_b


def _find_duplicate(
    tracked: Sequence[_TrackedIssue], incoming: _TrackedIssue
) -> _TrackedIssue | None:
    """Find an already-tracked logical issue duplicated by another finding.

    Same problem text always merges (across thorough lesson/quiz calls one
    logical defect may gain targets). Matching refs alone is never enough:
    one block can contain distinct defects, so a different problem also needs
    the same category and identical observed/expected evidence to merge.
    """
    for existing in tracked:
        if _same_problem(existing.data, incoming.data):
            return existing
        same_location = _same_refs(existing.data, incoming.data) or _same_targets(
            existing.targets, incoming.targets
        )
        same_category = (
            str(existing.data.get("category") or "").strip().casefold()
            == str(incoming.data.get("category") or "").strip().casefold()
        )
        if same_location and same_category and _same_evidence(existing.data, incoming.data):
            return existing
    return None


def _merge_issue_into(existing: _TrackedIssue, incoming: _TrackedIssue) -> None:
    """Merge a duplicate finding, keeping higher severity and unioning targets."""
    existing_severity = str(existing.data.get("severity") or "major")
    incoming_severity = str(incoming.data.get("severity") or "major")
    if _SEVERITY_RANK.get(incoming_severity, 1) < _SEVERITY_RANK.get(existing_severity, 1):
        existing.data["severity"] = incoming_severity
    for key in ("observed", "expected", "suggested_action"):
        existing_value = str(existing.data.get(key) or "").strip()
        incoming_value = str(incoming.data.get(key) or "").strip()
        if not existing_value and incoming_value:
            existing.data[key] = incoming.data[key]
    if str(existing.data.get("category") or "") == "other" and str(
        incoming.data.get("category") or ""
    ) not in {"", "other"}:
        existing.data["category"] = incoming.data["category"]
    existing.targets_parse_invalid = (
        existing.targets_parse_invalid or incoming.targets_parse_invalid
    )
    for target in incoming.targets:
        _add_target(existing.targets, target)
    if not existing.issue_id and incoming.issue_id:
        existing.issue_id = incoming.issue_id
    _sync_legacy_refs(existing)


def _assign_issue_ids(issues: list[_TrackedIssue]) -> None:
    """Assign deterministic unique issue ids, preserving unique model ids."""
    raw_ids = [issue.issue_id.strip() for issue in issues]
    counts = Counter(raw_ids)
    used: set[str] = {raw for raw in raw_ids if raw and counts[raw] == 1}
    next_number = 1

    def _next_generated() -> str:
        nonlocal next_number
        while True:
            candidate = f"issue_{next_number:02d}"
            next_number += 1
            if candidate not in used:
                used.add(candidate)
                return candidate

    for issue, raw in zip(issues, raw_ids, strict=True):
        if raw and counts[raw] == 1:
            issue.issue_id = raw
        else:
            issue.issue_id = _next_generated()


def _assign_new_issue_id(issue: _TrackedIssue, used_ids: set[str]) -> None:
    """Assign a unique id to a newly discovered issue."""
    raw = issue.issue_id.strip()
    if raw and raw not in used_ids:
        issue.issue_id = raw
        used_ids.add(raw)
        return
    number = 1
    while True:
        candidate = f"issue_{number:02d}"
        number += 1
        if candidate not in used_ids:
            issue.issue_id = candidate
            used_ids.add(candidate)
            return


def _resolve_target_reference(
    target: _Target, note: Note, questions: Sequence[Question]
) -> tuple[_Target | None, str]:
    """Validate one target against current lesson/quiz content.

    Returns ``(canonical_target, "")`` when the target exists or
    ``(None, reason)`` when any reference is invalid/unresolvable.
    """
    if target.kind == "block":
        location = _find_block_location(note, target.section_id, target.ident)
        if location is None:
            return None, "block target was not found"
        return location.target, ""
    if target.kind == "question":
        question = _find_question(questions, target.ident)
        if question is None:
            return None, "question target was not found"
        return _Target("question", target.ident, target.section_id), ""
    if target.kind == "summary":
        return _Target("summary", "summary"), ""
    index = int(target.ident)
    if not 1 <= index <= len(note.key_points):
        return None, "key point target was not found"
    return _Target("key_point", str(index)), ""


def _resolve_issue_targets(issue: _TrackedIssue, note: Note, questions: Sequence[Question]) -> None:
    """Validate every target of an issue and canonicalize its refs."""
    if issue.targets_parse_invalid or not issue.targets:
        issue.targets_valid = False
        issue.invalid_target_labels = [_target_label(target) for target in issue.targets]
        _sync_legacy_refs(issue)
        return
    resolved: list[_Target] = []
    invalid_labels: list[str] = []
    for target in issue.targets:
        canonical, _reason = _resolve_target_reference(target, note, questions)
        if canonical is None:
            invalid_labels.append(_target_label(target))
        else:
            _add_target(resolved, canonical)
    if not resolved or invalid_labels:
        issue.targets_valid = False
        issue.invalid_target_labels = invalid_labels
        _sync_legacy_refs(issue)
        return
    issue.targets = resolved
    issue.targets_valid = True
    issue.invalid_target_labels = []
    _sync_legacy_refs(issue)


def _is_repairable_issue(issue: _TrackedIssue, review_mode: str) -> bool:
    """Decide whether one AI-reported issue should receive a repair call."""
    severity = str(issue.data.get("severity") or "major").strip().lower()
    if severity in {"critical", "major"}:
        return True
    return severity == "minor" and review_mode == "thorough"


def _issue_severity(issue: _TrackedIssue) -> str:
    """Return the canonical severity string for sorting/block decisions."""
    return str(issue.data.get("severity") or "major").strip().lower() or "major"


def _mark_unresolved(
    issue: _TrackedIssue,
    *,
    note: str = "",
    verification_failed: bool = False,
    manual: bool = False,
) -> None:
    """Mark one logical issue unresolved with an optional reason/manual note."""
    issue.status = "unresolved"
    if note:
        issue.note = note
    if verification_failed:
        issue.verification_failed = True
    if manual:
        phrase = "Manual edit preserved; review manually."
        base_action = str(issue.data.get("suggested_action") or "").strip()
        if phrase.casefold() not in base_action.casefold():
            issue.data["suggested_action"] = (
                f"{base_action} {phrase}".strip() if base_action else phrase
            )
        if not issue.note:
            issue.note = phrase


def review_topic(
    topic: CourseTopic,
    note: Note,
    questions: Sequence[Question],
    llm: LLMPort,
    *,
    excerpts: Mapping[str, str] | None = None,
    mode: str = "standard",
    manual_note: bool = False,
    manual_question_ids: Iterable[str] = (),
) -> TopicReviewOutcome:
    """Review one topic's lesson and quiz, repair logical defects, verify them.

    Args:
        topic: Merged topic whose lesson and quiz are reviewed.
        note: Current study note for the topic.
        questions: Current quiz questions for the topic.
        llm: Structured-completion adapter; review, repair, and verification
            tasks use tasks ``review``, ``review_repair``, ``review_verify``.
        excerpts: Optional private source text keyed by source id, used to
            verify factual/source claims.
        mode: ``standard`` (combined lesson+quiz review, minor issues left
            unresolved) or ``thorough`` (separate lesson and quiz reviews plus
            minor repairs). Invalid values fall back to ``standard``.
        manual_note: True when the learner manually edited the note; the note
            is returned unchanged with ``skipped_manual=True`` and no LLM calls.
        manual_question_ids: Ids of questions that must not be altered
            (manually edited, flagged, or answered). Flagged/edited questions
            are also protected defensively.

    Returns:
        A :class:`TopicReviewOutcome` with publishable content, counts, and
        unresolved issues. A topic with any unresolved critical issue is
        marked ``blocked`` and returns the original note/questions unchanged.
    """
    review_mode = _normalize_review_mode(mode)
    original_note = note
    original_questions = tuple(questions)
    if manual_note:
        # Manually edited notes are never silently rewritten by the reviewer.
        return TopicReviewOutcome(
            note=original_note,
            questions=original_questions,
            skipped_manual=True,
        )

    protected_ids = {str(item).strip() for item in manual_question_ids if str(item).strip()}
    evidence = _evidence_text(excerpts)
    lesson_text = serialize_lesson(note)
    quiz_text = serialize_quiz(original_questions)

    review_calls = 0
    ai_responses: tuple[ContentReviewSchema, ...]
    if review_mode == "thorough":
        # Thorough review asks separately about the lesson and the quiz so each
        # call focuses on its own defect classes.
        review_calls += 1
        lesson_response = llm.complete(
            task="review",
            prompt_version=REVIEW_PROMPT_VERSION,
            messages=lesson_review_messages(topic.title, lesson_text, evidence),
            schema=ContentReviewSchema,
        )
        review_calls += 1
        quiz_response = llm.complete(
            task="review",
            prompt_version=REVIEW_PROMPT_VERSION,
            messages=quiz_review_messages(
                topic.title, quiz_text, evidence, lesson_text=lesson_text
            ),
            schema=ContentReviewSchema,
        )
        ai_responses = (lesson_response, quiz_response)
    else:
        review_calls += 1
        combined = llm.complete(
            task="review",
            prompt_version=REVIEW_PROMPT_VERSION,
            messages=review_messages(
                topic.title, lesson_text, quiz_text, evidence, mode="standard"
            ),
            schema=ContentReviewSchema,
        )
        ai_responses = (combined,)

    tracked: list[_TrackedIssue] = []
    for response in ai_responses:
        for ai_issue in response.issues:
            if str(ai_issue.severity) == "suggestion":
                # Suggestions are advisory only: never counted/repaired/reported.
                continue
            incoming = _issue_from_schema(ai_issue)
            duplicate = _find_duplicate(tracked, incoming)
            if duplicate is not None:
                _merge_issue_into(duplicate, incoming)
                continue
            tracked.append(incoming)

    _assign_issue_ids(tracked)
    used_ids = {issue.issue_id for issue in tracked}

    for issue in tracked:
        _resolve_issue_targets(issue, original_note, original_questions)
        if not issue.targets_valid:
            if issue.invalid_target_labels:
                labels = ", ".join(issue.invalid_target_labels)
                _mark_unresolved(
                    issue,
                    note=f"Repair target not found in the lesson or quiz: {labels}.",
                )
            else:
                _mark_unresolved(issue, note="Repair target not found in the lesson or quiz.")
        elif _has_protected_question_target(issue, protected_ids, original_questions):
            _mark_unresolved(issue, manual=True)

    if not tracked:
        return TopicReviewOutcome(
            note=original_note,
            questions=original_questions,
            review_calls=review_calls,
        )

    for issue in tracked:
        if issue.status == "open" and not _is_repairable_issue(issue, review_mode):
            issue.status = "unresolved"

    candidates = [issue for issue in tracked if issue.status == "open"]
    candidates.sort(key=lambda issue: _SEVERITY_RANK.get(_issue_severity(issue), 1))
    selected = candidates[:MAX_TOPIC_REPAIRS]
    for issue in candidates[MAX_TOPIC_REPAIRS:]:
        _mark_unresolved(
            issue,
            note=f"Repair limit of {MAX_TOPIC_REPAIRS} logical issues per topic reached.",
        )

    # Reject overlapping selected logical issues up front so no conflicting
    # patches can ever be applied to the same target.
    claimed_targets: dict[_TargetKey, str] = {}
    selected_issues: list[_TrackedIssue] = []
    for issue in selected:
        conflict = next(
            (target for target in issue.targets if _target_key(target) in claimed_targets),
            None,
        )
        if conflict is not None:
            _mark_unresolved(
                issue,
                note=(
                    f"Conflicting patch target {_target_label(conflict)}: target is "
                    "already assigned to another issue."
                ),
            )
            continue
        for target in issue.targets:
            claimed_targets[_target_key(target)] = issue.issue_id
        selected_issues.append(issue)

    current_note = original_note
    current_questions = list(original_questions)
    repair_calls = 0
    verification_calls = 0
    patches_used = 0
    repair_rounds_done = 0

    if selected_issues:
        repair_rounds_done = 1

    # Initial multi-target repair round (one call per logical issue).
    for issue in selected_issues:
        if patches_used + len(issue.targets) > MAX_TOTAL_TARGET_PATCHES:
            _mark_unresolved(
                issue,
                note=(
                    f"Repair limit of {MAX_TOTAL_TARGET_PATCHES} target patches per topic reached."
                ),
            )
            continue
        snapshots = _targets_snapshot_map(issue.targets, current_note, current_questions)
        if snapshots is None:
            _mark_unresolved(issue, note="Repair target was not found in the lesson or quiz.")
            continue
        patches_used += len(issue.targets)
        repair_calls += 1
        issue_json = json.dumps(_repair_issue_dict(issue, issue.targets, ""), ensure_ascii=False)
        targets_json = json.dumps(snapshots, ensure_ascii=False)
        context_text = _repair_context_text(issue.targets, current_note)
        try:
            patch_response = llm.complete(
                task="review_repair",
                prompt_version=REVIEW_PROMPT_VERSION,
                messages=repair_messages(
                    topic.title,
                    issue.issue_id,
                    issue_json,
                    targets_json,
                    evidence,
                    context_text=context_text,
                ),
                schema=RepairPatchSchema,
            )
        except ValidationError as exc:
            _mark_unresolved(issue, note=f"Repair call failed validation: {str(exc)[:160]}")
            continue
        applied = _apply_repair_group(
            patch_response=patch_response,
            issue=issue,
            targets=issue.targets,
            note=current_note,
            questions=current_questions,
            topic=topic,
        )
        if isinstance(applied, str):
            _mark_unresolved(issue, note=applied)
            continue
        current_note, current_questions, records = applied
        issue.patches = dict(records)
        issue.status = "pending_verification"

    def _run_verification_round(
        active_issues: list[_TrackedIssue],
        *,
        round_number: int,
        can_repair_followup: bool,
        can_reverify: bool,
    ) -> None:
        """Call batched verification and apply explicit per-issue verdicts."""
        nonlocal current_note, current_questions, verification_calls
        issues_payload = [_issue_prompt_dict(issue) for issue in active_issues]
        original_targets: dict[str, Any] = {}
        repair_patches: dict[str, Any] = {}
        for issue in active_issues:
            for record in issue.patches.values():
                label = _target_label(record.target)
                original_targets[label] = json.loads(record.original_snapshot)
                repair_patches[label] = json.loads(record.repaired_snapshot)
        verification_calls += 1
        try:
            response: RepairVerificationSchema | None = llm.complete(
                task="review_verify",
                prompt_version=REVIEW_PROMPT_VERSION,
                messages=verify_repair_messages(
                    topic.title,
                    json.dumps(issues_payload, ensure_ascii=False),
                    json.dumps(original_targets, ensure_ascii=False),
                    json.dumps(repair_patches, ensure_ascii=False),
                    serialize_lesson(current_note),
                    serialize_quiz(current_questions),
                    evidence,
                    verification_round=round_number,
                ),
                schema=RepairVerificationSchema,
            )
        except ValidationError as exc:
            response = None
            validation_failure = str(exc)[:160]
        else:
            validation_failure = ""

        active_by_id = {issue.issue_id: issue for issue in active_issues}
        verdicts: dict[str, Any] = {}
        duplicate_ids: set[str] = set()
        new_schemas: list[ReviewIssueSchema] = []
        if response is not None:
            for result_item in response.results:
                verdict_id = _clean_text(getattr(result_item, "issue_id", ""))
                if verdict_id not in active_by_id:
                    continue
                if verdict_id in verdicts:
                    duplicate_ids.add(verdict_id)
                else:
                    verdicts[verdict_id] = result_item
            new_schemas = list(response.new_issues)

        for issue in active_issues:
            verdict_item: Any = verdicts.get(issue.issue_id)
            remaining_parsed: list[_Target] = []
            remaining_invalid = False
            if response is None:
                status_value = "inconclusive"
                reason = f"verification response failed validation: {validation_failure}"
            elif issue.issue_id in duplicate_ids:
                status_value = "inconclusive"
                reason = "verification returned duplicate verdicts for this issue_id"
            elif verdict_item is None:
                status_value = "inconclusive"
                reason = "verification returned no verdict for this issue_id"
            else:
                status_value = _clean_text(getattr(verdict_item, "status", "")).lower()
                reason = _clean_text(getattr(verdict_item, "reason", ""))[:300]
                if status_value == "partially_resolved":
                    remaining_parsed, remaining_invalid = _parse_remaining_targets(
                        verdict_item, current_note, current_questions
                    )

            if status_value == "resolved":
                issue.status = "corrected"
                issue.note = ""
                issue.verification_failed = False
                issue.pending_targets = []
                issue.remaining_targets = []
                issue.verification_feedback = ""
            elif status_value == "partially_resolved":
                for target in remaining_parsed:
                    _add_target(issue.targets, target)
                all_remaining_valid = bool(remaining_parsed) and not remaining_invalid
                if all_remaining_valid and can_repair_followup:
                    # Keep verified corrected targets; revert only the remaining
                    # target patches so follow-up repair starts from original.
                    keys = [_target_key(target) for target in remaining_parsed]
                    current_note, current_questions = _revert_issue_patch_keys(
                        issue, keys, current_note, current_questions
                    )
                    issue.pending_targets = list(remaining_parsed)
                    issue.remaining_targets = list(remaining_parsed)
                    issue.verification_feedback = reason
                    issue.status = "pending_followup"
                    issue.note = ""
                    issue.verification_failed = False
                else:
                    keys = [_target_key(target) for target in remaining_parsed]
                    current_note, current_questions = _revert_issue_patch_keys(
                        issue, keys, current_note, current_questions
                    )
                    issue.status = "unresolved"
                    issue.verification_failed = True
                    issue.pending_targets = []
                    issue.remaining_targets = list(remaining_parsed)
                    if not all_remaining_valid:
                        message = (
                            "Repair verification reported the issue partially resolved "
                            "without valid structured remaining targets."
                        )
                    else:
                        labels = ", ".join(_target_label(target) for target in remaining_parsed)
                        message = (
                            "Repair verification reported the issue partially resolved "
                            f"(remaining: {labels})."
                        )
                    if reason:
                        message += f" Reason: {reason}."
                    if issue.patches:
                        message += " Corrected targets were kept."
                    issue.note = message
            elif status_value == "unresolved":
                if can_repair_followup:
                    keys = list(issue.patches.keys())
                    current_note, current_questions = _revert_issue_patch_keys(
                        issue, keys, current_note, current_questions
                    )
                    issue.pending_targets = list(issue.targets)
                    issue.verification_feedback = reason
                    issue.status = "pending_followup"
                    issue.note = ""
                    issue.verification_failed = False
                    issue.remaining_targets = list(issue.targets)
                else:
                    keys = list(issue.patches.keys())
                    current_note, current_questions = _revert_issue_patch_keys(
                        issue, keys, current_note, current_questions
                    )
                    issue.status = "unresolved"
                    issue.verification_failed = True
                    issue.pending_targets = []
                    issue.remaining_targets = list(issue.targets)
                    message = "Repair verification reported the issue unresolved"
                    if reason:
                        message += f": {reason}"
                    message += ". Original content restored."
                    issue.note = message
            elif status_value == "regression":
                keys = list(issue.patches.keys())
                current_note, current_questions = _revert_issue_patch_keys(
                    issue, keys, current_note, current_questions
                )
                issue.status = "unresolved"
                issue.verification_failed = True
                issue.pending_targets = []
                issue.remaining_targets = []
                message = "Repair verification reported a regression"
                if reason:
                    message += f": {reason}"
                message += ". Original content restored."
                issue.note = message
            else:
                inconclusive_reason = reason or "verification returned inconclusive status"
                if can_reverify:
                    issue.status = "pending_reverify"
                    issue.note = (
                        "Repair verification was inconclusive: "
                        f"{inconclusive_reason}. Re-verifying."
                    )
                    issue.verification_failed = False
                else:
                    keys = list(issue.patches.keys())
                    current_note, current_questions = _revert_issue_patch_keys(
                        issue, keys, current_note, current_questions
                    )
                    issue.status = "unresolved"
                    issue.verification_failed = True
                    issue.pending_targets = []
                    issue.note = (
                        "Repair verification was inconclusive: "
                        f"{inconclusive_reason}. Original content restored."
                    )

        if new_schemas:
            _register_new_issues(new_schemas, tracked, used_ids, current_note, current_questions)

    active_round1 = [issue for issue in tracked if issue.status == "pending_verification"]
    if active_round1:
        _run_verification_round(
            active_round1,
            round_number=1,
            can_repair_followup=repair_rounds_done < MAX_REPAIR_ROUNDS,
            can_reverify=MAX_VERIFICATION_ROUNDS > 1,
        )

    # One bounded follow-up repair round for partial remaining targets and
    # unresolved retries (only already-selected logical issues; no new issues).
    followups = [issue for issue in tracked if issue.status == "pending_followup"]
    if followups and repair_rounds_done < MAX_REPAIR_ROUNDS:
        repair_rounds_done += 1
        selected_ids = {issue.issue_id for issue in selected_issues}
        followups.sort(key=lambda issue: _SEVERITY_RANK.get(_issue_severity(issue), 1))
        for issue in followups:
            target_list = list(issue.pending_targets)
            if not target_list:
                _mark_unresolved(
                    issue,
                    note="Repair follow-up had no valid targets.",
                    verification_failed=True,
                )
                continue
            followup_conflict: _Target | None = None
            for other in tracked:
                if other is issue or other.issue_id not in selected_ids:
                    continue
                other_keys = {_target_key(target) for target in other.targets}
                followup_conflict = next(
                    (target for target in target_list if _target_key(target) in other_keys),
                    None,
                )
                if followup_conflict is not None:
                    break
            if followup_conflict is not None:
                had_patches = bool(issue.patches)
                issue.pending_targets = []
                _mark_unresolved(
                    issue,
                    note=(
                        f"Conflicting patch target {_target_label(followup_conflict)}: "
                        "target is already assigned to another issue."
                        + (
                            " Corrected targets were kept."
                            if had_patches
                            else " Original content restored."
                        )
                    ),
                    verification_failed=True,
                )
                continue
            if patches_used + len(target_list) > MAX_TOTAL_TARGET_PATCHES:
                had_patches = bool(issue.patches)
                issue.pending_targets = []
                _mark_unresolved(
                    issue,
                    note=(
                        f"Repair limit of {MAX_TOTAL_TARGET_PATCHES} target patches "
                        "per topic reached."
                        + (
                            " Corrected targets were kept; remaining targets were not repaired."
                            if had_patches
                            else " Original content restored."
                        )
                    ),
                    verification_failed=True,
                )
                continue
            snapshots = _targets_snapshot_map(target_list, current_note, current_questions)
            if snapshots is None:
                had_patches = bool(issue.patches)
                issue.pending_targets = []
                _mark_unresolved(
                    issue,
                    note="Repair target was not found in the lesson or quiz."
                    + (
                        " Corrected targets were kept."
                        if had_patches
                        else " Original content restored."
                    ),
                    verification_failed=True,
                )
                continue
            patches_used += len(target_list)
            repair_calls += 1
            issue_json = json.dumps(
                _repair_issue_dict(issue, target_list, issue.verification_feedback),
                ensure_ascii=False,
            )
            targets_json = json.dumps(snapshots, ensure_ascii=False)
            context_text = _repair_context_text(target_list, current_note)
            try:
                patch_response = llm.complete(
                    task="review_repair",
                    prompt_version=REVIEW_PROMPT_VERSION,
                    messages=repair_messages(
                        topic.title,
                        issue.issue_id,
                        issue_json,
                        targets_json,
                        evidence,
                        context_text=context_text,
                    ),
                    schema=RepairPatchSchema,
                )
            except ValidationError as exc:
                had_patches = bool(issue.patches)
                issue.pending_targets = []
                _mark_unresolved(
                    issue,
                    note=(
                        f"Repair follow-up call failed validation: {str(exc)[:160]}"
                        + (
                            " Corrected targets were kept."
                            if had_patches
                            else " Original content restored."
                        )
                    ),
                    verification_failed=True,
                )
                continue
            applied = _apply_repair_group(
                patch_response=patch_response,
                issue=issue,
                targets=target_list,
                note=current_note,
                questions=current_questions,
                topic=topic,
            )
            if isinstance(applied, str):
                had_patches = bool(issue.patches)
                issue.pending_targets = []
                _mark_unresolved(
                    issue,
                    note=applied
                    + (
                        " Corrected targets were kept."
                        if had_patches
                        else " Original content restored."
                    ),
                    verification_failed=True,
                )
                continue
            current_note, current_questions, records = applied
            issue.patches.update(records)
            issue.pending_targets = []
            issue.remaining_targets = []
            issue.note = ""
            issue.verification_failed = False
            issue.status = "pending_verification"

    for issue in tracked:
        if issue.status == "pending_followup":
            keys = list(issue.patches.keys())
            current_note, current_questions = _revert_issue_patch_keys(
                issue, keys, current_note, current_questions
            )
            issue.pending_targets = []
            _mark_unresolved(
                issue,
                note="Repair round limit reached; issue remains unresolved.",
                verification_failed=True,
            )

    active_round2 = [
        issue for issue in tracked if issue.status in {"pending_verification", "pending_reverify"}
    ]
    if active_round2 and verification_calls < MAX_VERIFICATION_ROUNDS:
        _run_verification_round(
            active_round2,
            round_number=2,
            can_repair_followup=False,
            can_reverify=False,
        )

    for issue in tracked:
        if issue.status in {
            "open",
            "pending_verification",
            "pending_reverify",
            "pending_followup",
        }:
            keys = list(issue.patches.keys())
            current_note, current_questions = _revert_issue_patch_keys(
                issue, keys, current_note, current_questions
            )
            issue.pending_targets = []
            _mark_unresolved(
                issue,
                note="Repair verification did not complete; issue remains unresolved.",
                verification_failed=True,
            )

    issues_found = len(tracked)
    blocked_critical = any(
        _issue_severity(issue) == "critical" and issue.status != "corrected" for issue in tracked
    )
    if blocked_critical:
        blocked_note = (
            "Topic blocked: repaired content was reverted because a critical issue "
            "remained unresolved."
        )
        unresolved_blocked = tuple(
            _issue_payload(
                issue,
                blocked_note=blocked_note if issue.status == "corrected" else "",
            )
            for issue in tracked
        )
        return TopicReviewOutcome(
            note=original_note,
            questions=original_questions,
            issues_found=issues_found,
            issues_corrected=0,
            unresolved=unresolved_blocked,
            blocked=True,
            review_calls=review_calls,
            repair_calls=repair_calls,
            verification_calls=verification_calls,
        )

    corrected = [issue for issue in tracked if issue.status == "corrected"]
    unresolved = tuple(_issue_payload(issue) for issue in tracked if issue.status != "corrected")
    return TopicReviewOutcome(
        note=current_note,
        questions=tuple(current_questions),
        issues_found=issues_found,
        issues_corrected=len(corrected),
        unresolved=unresolved,
        blocked=False,
        review_calls=review_calls,
        repair_calls=repair_calls,
        verification_calls=verification_calls,
    )


def _register_new_issues(
    schemas: Sequence[ReviewIssueSchema],
    tracked: list[_TrackedIssue],
    used_ids: set[str],
    note: Note,
    questions: Sequence[Question],
) -> None:
    """Normalize verification-discovered issues as unresolved logical issues.

    New issues are never auto-repaired in the same run; non-suggestions are
    recorded in the report (deduped against existing/new findings), and a
    critical new issue blocks publication in the final outcome.
    """
    for schema in schemas:
        if str(schema.severity) == "suggestion":
            continue
        incoming = _issue_from_schema(schema)
        duplicate = _find_duplicate(tracked, incoming)
        if duplicate is not None:
            previous_keys = {_target_key(target) for target in duplicate.targets}
            _merge_issue_into(duplicate, incoming)
            new_keys = {_target_key(target) for target in duplicate.targets} - previous_keys
            if duplicate.status == "corrected":
                # A verification-discovered issue must never be swallowed by a
                # previously corrected finding: reopen it for reporting/blocking.
                duplicate.status = "unresolved"
                duplicate.verification_failed = True
                duplicate.note = (
                    "Verification reported the issue on an additional target; "
                    "not auto-repaired in this run."
                    if new_keys
                    else "Verification reported this issue again; not auto-repaired in this run."
                )
            continue
        _assign_new_issue_id(incoming, used_ids)
        _resolve_issue_targets(incoming, note, questions)
        incoming.is_new = True
        incoming.status = "unresolved"
        incoming.note = "New issue discovered during verification; not auto-repaired in this run."
        tracked.append(incoming)


def _parse_remaining_targets(
    verdict_item: Any, note: Note, questions: Sequence[Question]
) -> tuple[list[_Target], bool]:
    """Parse structured ``remaining_targets`` from one verification verdict."""
    raw_remaining = getattr(verdict_item, "remaining_targets", ())
    if raw_remaining is None:
        raw_remaining = []
    if isinstance(raw_remaining, Mapping):
        raw_remaining = [raw_remaining]
    parsed: list[_Target] = []
    invalid = False
    if not isinstance(raw_remaining, Sequence) or isinstance(raw_remaining, (str, bytes)):
        return parsed, True
    for raw in raw_remaining:
        mapping = raw.model_dump() if hasattr(raw, "model_dump") else raw
        if not isinstance(mapping, Mapping):
            invalid = True
            continue
        candidate = _parse_target_mapping(mapping)
        if candidate is None:
            invalid = True
            continue
        resolved, _reason = _resolve_target_reference(candidate, note, questions)
        if resolved is None:
            invalid = True
            continue
        _add_target(parsed, resolved)
    return parsed, invalid


def build_review_report(
    *,
    mode: str,
    reviewer_model: str,
    outcomes: Sequence[tuple[CourseTopic, TopicReviewOutcome]],
) -> dict[str, Any]:
    """Aggregate per-topic review outcomes into one compact build report.

    Args:
        mode: Review mode label (``off``, ``standard``, or ``thorough``).
        reviewer_model: Model id used for review calls (or build model when
            no separate reviewer was configured).
        outcomes: ``(topic, outcome)`` pairs for every reviewed topic,
            including skipped/manual topics.

    Returns:
        JSON-ready report mapping. ``by_severity`` and ``by_category`` count
        the unresolved logical issues only (the actionable remainder),
        matching ``unresolved_count``. Each unresolved issue carries its topic
        id/title plus canonical issue fields, ``issue_id``, structured
        ``targets``, legacy singular refs from the first target, and optional
        verification notes.
    """
    raw_mode = str(mode or "").strip().lower()
    report_mode = (
        "thorough" if raw_mode == "thorough" else ("off" if raw_mode == "off" else "standard")
    )
    reviewed_topics = 0
    skipped_manual_topics = 0
    issues_found = 0
    issues_corrected = 0
    review_calls = 0
    repair_calls = 0
    verification_calls = 0
    blocked_topics: list[str] = []
    unresolved_rows: list[dict[str, Any]] = []
    severity_counts: Counter[str] = Counter()
    category_counts: Counter[str] = Counter()

    for topic, outcome in outcomes:
        if outcome.skipped_manual:
            skipped_manual_topics += 1
        else:
            reviewed_topics += 1
        issues_found += outcome.issues_found
        issues_corrected += outcome.issues_corrected
        review_calls += outcome.review_calls
        repair_calls += outcome.repair_calls
        verification_calls += outcome.verification_calls
        if outcome.blocked:
            blocked_topics.append(topic.id)
        for raw_issue in outcome.unresolved:
            issue = _report_issue(raw_issue, topic)
            unresolved_rows.append(issue)
            severity_counts[str(issue["severity"])] += 1
            category_counts[str(issue["category"])] += 1

    by_severity = {
        severity: severity_counts[severity]
        for severity in _SEVERITY_ORDER
        if severity_counts.get(severity)
    }
    by_category = {category: category_counts[category] for category in sorted(category_counts)}
    return {
        "mode": report_mode,
        "reviewer_model": reviewer_model,
        "reviewed_topics": reviewed_topics,
        "skipped_manual_topics": skipped_manual_topics,
        "issues_found": issues_found,
        "issues_corrected": issues_corrected,
        "unresolved_count": len(unresolved_rows),
        "unresolved": unresolved_rows,
        "by_severity": by_severity,
        "by_category": by_category,
        "review_calls": review_calls,
        "repair_calls": repair_calls,
        "verification_calls": verification_calls,
        "blocked_topics": blocked_topics,
    }


def serialize_lesson(note: Note) -> str:
    """Serialize a note for review prompts with stable section/block references.

    Each section carries ``[section_id: ...]`` and each block carries
    ``[block_id: ...]`` (explicit stable id or positional ``b1``/``b2`` fallback
    for legacy blocks). The summary is labeled ``[block_id: summary]`` and key
    points use ``[block_id: key_point:<1-based index>]`` so the reviewer can
    return exact target references.

    Args:
        note: Study note to serialize.

    Returns:
        Plain-text lesson representation for the reviewer prompt.
    """
    lines: list[str] = ["[block_id: summary] TOPIC SUMMARY:", note.summary.strip() or "(empty)"]
    if note.sections:
        lines.append("")
        lines.append(
            "SECTIONS (each section carries [section_id: ...]; each block carries "
            "[block_id: ...] and belongs to its enclosing section_id):"
        )
        for section_index, section in enumerate(note.sections):
            section_id = _section_resolved_id(section, section_index)
            lines.append("")
            lines.extend(_serialize_section(section, section_id))
    if note.key_points:
        lines.append("")
        lines.append("KEY POINTS (reference as [block_id: key_point:<1-based index>]):")
        for point_index, point in enumerate(note.key_points, start=1):
            lines.append(f"- [block_id: key_point:{point_index}] {point}")
    return "\n".join(lines).strip()


def serialize_quiz(questions: Sequence[Question]) -> str:
    """Serialize quiz questions for review prompts with stable question ids.

    Args:
        questions: Quiz questions for the topic.

    Returns:
        Plain-text quiz representation including ``[question_id: ...]`` markers,
        options with per-option feedback, answer, explanation, and metadata.
    """
    if not questions:
        return "(no quiz questions)"
    lines: list[str] = []
    for question in questions:
        lines.append(
            f"[question_id: {question.id}] type={question.type.value} "
            f"category={question.category or 'unspecified'}"
        )
        meta: list[str] = []
        if question.section_id:
            meta.append(f"section_id={question.section_id}")
        if question.section:
            meta.append(f"section={question.section}")
        if question.objective_id:
            meta.append(f"objective_id={question.objective_id}")
        if question.objective:
            meta.append(f"objective={question.objective}")
        if question.grading:
            meta.append(f"grading={question.grading}")
        if meta:
            lines.append(" | ".join(meta))
        lines.append(f"prompt: {question.prompt.strip()}")
        if question.options:
            lines.append("options:")
            for option in question.options:
                feedback = question.option_feedback.get(option, "").strip()
                suffix = f" | feedback: {feedback}" if feedback else ""
                lines.append(f"  - {option}{suffix}")
        lines.append(f"answer: {question.answer}")
        if question.accepted_answers:
            lines.append(
                "accepted_answers: "
                + json.dumps(list(question.accepted_answers), ensure_ascii=False)
            )
        if question.rubric:
            lines.append("rubric: " + json.dumps(list(question.rubric), ensure_ascii=False))
        lines.append(f"explanation: {question.explanation}")
        markers: list[str] = []
        if question.flagged:
            markers.append("flagged")
        if question.edited_at:
            markers.append("edited")
        if markers:
            lines.append("manual markers: " + ", ".join(markers))
        lines.append("")
    return "\n".join(lines).strip()


# ---------------------------------------------------------------------------
# Serialization helpers
# ---------------------------------------------------------------------------


def _normalize_review_mode(mode: str) -> str:
    """Return ``thorough`` only for an explicit thorough request, else standard."""
    return "thorough" if str(mode or "").strip().lower() == "thorough" else "standard"


def _truncate(text: str, limit: int) -> str:
    """Bound prompt text while keeping the beginning intact."""
    if len(text) <= limit:
        return text
    if limit <= 20:
        return text[:limit]
    return text[: limit - 18].rstrip() + "\n...[truncated]"


def _evidence_text(excerpts: Mapping[str, str] | None) -> str:
    """Join private source excerpts into one bounded evidence string."""
    if not excerpts:
        return "(no source excerpts provided)"
    parts: list[str] = []
    for source_id, text in excerpts.items():
        cleaned = str(text or "").strip()
        if cleaned:
            parts.append(f"[{source_id}]\n{cleaned}")
    if not parts:
        return "(no source excerpts provided)"
    return _truncate("\n\n".join(parts), _MAX_EVIDENCE_CHARS)


def _section_resolved_id(section: NoteSection, section_index: int) -> str:
    """Return the section's stable id or a deterministic legacy fallback."""
    return resolved_section_id(section, section_index)


def _block_ref(block: NoteBlock, block_index: int) -> str:
    """Return a block's stable id or positional ``b<n>`` fallback for legacy rows."""
    explicit = str(getattr(block, "id", "") or "").strip()
    return explicit or f"b{block_index + 1}"


def _serialize_block(block: NoteBlock, block_id: str) -> list[str]:
    """Serialize one block for the reviewer, preserving its stable id marker."""
    lines = [f"[block_id: {block_id}] type={block.type}"]
    if block.title.strip():
        lines.append(f"title: {block.title.strip()}")
    if block.variant.strip():
        lines.append(f"variant: {block.variant.strip()}")
    if block.language.strip():
        lines.append(f"language: {block.language.strip()}")
    if block.text.strip():
        lines.append(f"text: {block.text.strip()}")
    if block.code.strip():
        lines.append(f"code:\n{block.code}")
    if block.headers or block.rows:
        table = {
            "headers": list(block.headers),
            "rows": [list(row) for row in block.rows],
        }
        lines.append("table: " + json.dumps(table, ensure_ascii=False))
    if block.diagram:
        lines.append("diagram: " + json.dumps(block.diagram, ensure_ascii=False))
    if block.visual_html.strip():
        lines.append(f"visual_html: {block.visual_html.strip()}")
    if block.visual_caption.strip():
        lines.append(f"visual_caption: {block.visual_caption.strip()}")
    if block.question.strip():
        lines.append(f"question: {block.question.strip()}")
    if block.answer.strip():
        lines.append(f"answer: {block.answer.strip()}")
    return lines


def _serialize_section(section: NoteSection, section_id: str) -> list[str]:
    """Serialize one section and its ordered blocks with stable references."""
    lines = [f"## {section.heading.strip() or 'Untitled section'}", f"[section_id: {section_id}]"]
    if section.subtopic.strip():
        lines.append(f"SUBTOPIC: {section.subtopic.strip()}")
    blocks = section_blocks(section)
    for block_index, block in enumerate(blocks):
        lines.extend(_serialize_block(block, _block_ref(block, block_index)))
    if not section.blocks:
        # Legacy sections keep some fields outside projected blocks; include
        # them so the reviewer can still judge visual/diagram correctness.
        if section.visual_html.strip():
            lines.append(f"section_visual_html: {section.visual_html.strip()}")
        if section.visual_caption.strip():
            lines.append(f"section_visual_caption: {section.visual_caption.strip()}")
        if section.diagram:
            lines.append("section_diagram: " + json.dumps(section.diagram, ensure_ascii=False))
    return lines


# ---------------------------------------------------------------------------
# Target resolution, snapshots, and protection helpers
# ---------------------------------------------------------------------------


def _block_index(note: Note) -> dict[tuple[str, str], _BlockLocation]:
    """Map ``(section_id, block_id)`` pairs to their current block positions."""
    entries: dict[tuple[str, str], _BlockLocation] = {}
    for section_index, section in enumerate(note.sections):
        section_id = _section_resolved_id(section, section_index)
        for block_index, block in enumerate(section_blocks(section)):
            block_id = _block_ref(block, block_index)
            entries[(section_id, block_id)] = _BlockLocation(
                target=_Target("block", block_id, section_id),
                section_index=section_index,
                block_index=block_index,
            )
    return entries


def _find_block_location(note: Note, section_id: str, block_id: str) -> _BlockLocation | None:
    """Resolve a block reference, requiring a section match when one is given."""
    entries = _block_index(note)
    if section_id:
        return entries.get((section_id, block_id))
    # Block ids are per-section (b1, b2, ...), so an unqualified match is only
    # safe when exactly one section contains that id.
    matches = [location for (_, bid), location in entries.items() if bid == block_id]
    if len(matches) == 1:
        return matches[0]
    return None


def _find_question(questions: Sequence[Question], question_id: str) -> Question | None:
    """Return the current question matching ``question_id``, or None."""
    for question in questions:
        if question.id == question_id:
            return question
    return None


def _is_protected_question(question: Question, protected_ids: set[str]) -> bool:
    """True when a question must not be altered by automated review."""
    return (
        question.id in protected_ids
        or bool(getattr(question, "flagged", False))
        or getattr(question, "edited_at", None) is not None
    )


def _has_protected_question_target(
    issue: _TrackedIssue, protected_ids: set[str], questions: Sequence[Question]
) -> bool:
    """True when any target question of a logical issue is manually protected."""
    for target in issue.targets:
        if target.kind != "question":
            continue
        question = _find_question(questions, target.ident)
        if question is not None and _is_protected_question(question, protected_ids):
            return True
    return False


def _issue_prompt_dict(issue: _TrackedIssue) -> dict[str, Any]:
    """Return the canonical issue mapping sent to repair/verify prompts."""
    payload: dict[str, Any] = {key: str(issue.data.get(key, "")) for key in _ISSUE_KEYS}
    payload["issue_id"] = issue.issue_id
    payload["targets"] = [_target_payload(target) for target in issue.targets]
    return payload


def _repair_issue_dict(
    issue: _TrackedIssue, targets: Sequence[_Target], feedback: str
) -> dict[str, Any]:
    """Return the issue mapping sent to one repair call for ``targets``."""
    payload: dict[str, Any] = {key: str(issue.data.get(key, "")) for key in _ISSUE_KEYS}
    payload["issue_id"] = issue.issue_id
    payload["targets"] = [_target_payload(target) for target in targets]
    if feedback:
        payload["verification_feedback"] = feedback
    return payload


def _issue_payload(issue: _TrackedIssue, *, blocked_note: str = "") -> dict[str, Any]:
    """Return the public unresolved-issue mapping for one tracked issue."""
    payload = _issue_prompt_dict(issue)
    note = issue.note or blocked_note
    if note:
        payload["note"] = note
    if issue.verification_failed:
        payload["verification_failed"] = True
    return payload


# ---------------------------------------------------------------------------
# Snapshots and repair application / reversion
# ---------------------------------------------------------------------------


def _block_snapshot(block: NoteBlock, block_index: int) -> dict[str, Any]:
    """Return a complete JSON-ready block mapping including its stable id."""
    payload: dict[str, Any] = dict(block_to_dict(block))
    payload["id"] = _block_ref(block, block_index)
    return payload


def _question_snapshot(question: Question) -> dict[str, Any]:
    """Return a schema-compatible question mapping including its id."""
    return {
        "id": question.id,
        "type": question.type.value,
        "prompt": question.prompt,
        "options": [
            {"text": option, "feedback": question.option_feedback.get(option, "")}
            for option in question.options
        ],
        "answer": question.answer,
        "accepted_answers": list(question.accepted_answers),
        "explanation": question.explanation,
        "category": question.category,
        "objective": question.objective,
        "objective_id": question.objective_id,
        "section": question.section,
        "section_id": question.section_id,
        "grading": question.grading,
        "rubric": list(question.rubric),
    }


def _target_snapshot(
    target: _Target, note: Note, questions: Sequence[Question]
) -> dict[str, Any] | None:
    """Return the current target content as a JSON-ready mapping."""
    if target.kind == "block":
        location = _find_block_location(note, target.section_id, target.ident)
        if location is None:
            return None
        blocks = section_blocks(note.sections[location.section_index])
        if location.block_index >= len(blocks):
            return None
        return _block_snapshot(blocks[location.block_index], location.block_index)
    if target.kind == "question":
        question = _find_question(questions, target.ident)
        return _question_snapshot(question) if question is not None else None
    if target.kind == "summary":
        return {"summary": note.summary}
    index = int(target.ident)
    if not 1 <= index <= len(note.key_points):
        return None
    return {"index": index, "text": note.key_points[index - 1]}


def _targets_snapshot_map(
    targets: Sequence[_Target], note: Note, questions: Sequence[Question]
) -> dict[str, dict[str, Any]] | None:
    """Return snapshots keyed by stable target labels, or None if missing."""
    snapshots: dict[str, dict[str, Any]] = {}
    for target in targets:
        snapshot = _target_snapshot(target, note, questions)
        if snapshot is None:
            return None
        snapshots[_target_label(target)] = snapshot
    return snapshots


def _repair_context_text(targets: Sequence[_Target], note: Note) -> str:
    """Return bounded lesson/section context for the affected targets."""
    if any(target.kind != "block" for target in targets):
        return _truncate(serialize_lesson(note), _MAX_CONTEXT_CHARS)
    parts: list[str] = []
    seen_sections: set[int] = set()
    for target in targets:
        location = _find_block_location(note, target.section_id, target.ident)
        if location is None or location.section_index in seen_sections:
            continue
        seen_sections.add(location.section_index)
        section = note.sections[location.section_index]
        section_id = _section_resolved_id(section, location.section_index)
        parts.append("\n".join(_serialize_section(section, section_id)))
    if not parts:
        return _truncate(serialize_lesson(note), _MAX_CONTEXT_CHARS)
    return _truncate("\n\n".join(parts), _MAX_CONTEXT_CHARS)


def _build_block_from_schema(
    item: NoteBlockSchema, *, original: NoteBlock, block_id: str
) -> NoteBlock | None:
    """Validate a block repair patch and convert it to a domain ``NoteBlock``.

    Returns None when the patch is empty, changes the block type, or leaves
    type-specific required fields missing/invalid (including unsafe visual
    HTML). Structured diagrams are already validated by ``NoteBlockSchema``.
    """
    block_type, implied_variant = normalize_block_type(item.type)
    original_type, _ = normalize_block_type(original.type)
    if block_type != original_type:
        return None
    stable_id = original.id.strip() or block_id
    variant = (item.variant.strip().lower().replace(" ", "_") or implied_variant).strip()
    text = item.text.strip()
    title = item.title.strip()

    if block_type == "paragraph":
        return NoteBlock(id=stable_id, type="paragraph", text=text) if text else None
    if block_type == "code":
        code = item.code.strip() or text
        if not code:
            return None
        return NoteBlock(
            id=stable_id,
            type="code",
            language=item.language.strip(),
            code=code,
        )
    if block_type == "output":
        return NoteBlock(id=stable_id, type="output", text=text) if text else None
    if block_type == "callout":
        if not text:
            return None
        callout_variant = variant if variant in CALLOUT_VARIANTS else "note"
        return NoteBlock(
            id=stable_id,
            type="callout",
            text=text,
            title=title,
            variant=callout_variant,
        )
    if block_type == "table":
        headers = tuple(header.strip() for header in item.headers if header.strip())
        if not headers:
            return None
        rows: list[tuple[str, ...]] = []
        for raw_row in item.rows:
            cells = [str(cell).strip() for cell in raw_row]
            if not any(cells):
                continue
            cells = (cells + [""] * len(headers))[: len(headers)]
            rows.append(tuple(cells))
        if not rows:
            return None
        return NoteBlock(
            id=stable_id,
            type="table",
            headers=headers,
            rows=tuple(rows),
            title=title,
        )
    if block_type == "example":
        if not text:
            return None
        example_variant = variant if variant in EXAMPLE_VARIANTS else "worked"
        return NoteBlock(
            id=stable_id,
            type="example",
            title=title or "Worked example",
            text=text,
            variant=example_variant,
        )
    if block_type == "visual":
        caption = item.visual_caption.strip()
        if item.diagram is not None:
            return NoteBlock(
                id=stable_id,
                type="visual",
                visual_caption=caption,
                diagram=item.diagram.normalized(),
            )
        html = item.visual_html.strip()
        if not html or visual_html_error(html) is not None:
            return None
        return NoteBlock(
            id=stable_id,
            type="visual",
            visual_html=html,
            visual_caption=caption,
        )
    if block_type == "self_check":
        question = (item.question or text).strip()
        if not question:
            return None
        return NoteBlock(
            id=stable_id,
            type="self_check",
            question=question,
            answer=item.answer.strip(),
        )
    return None


def _build_question_from_schema(
    item: QuestionSchema, *, existing: Question, topic: CourseTopic, note: Note
) -> Question | None:
    """Validate a question repair patch preserving stable identity and refs.

    Reuses ``quiz.generator.to_question`` so MCQ/true-false/short-answer domain
    invariants match freshly generated questions, then preserves the existing
    question's id, ownership, origin, provenance, difficulty, manual markers,
    and valid lesson references.
    """
    lesson_refs = LessonRefs.from_lesson(topic, note)
    converted = to_question(
        course_id=existing.course_id,
        topic_id=existing.topic_id or "",
        item=item,
        origin=existing.origin,
        lesson_refs=lesson_refs,
    )
    if converted is None:
        return None
    section_id = converted.section_id or existing.section_id
    section = converted.section if converted.section_id else existing.section
    objective_id = converted.objective_id or existing.objective_id
    objective = converted.objective if converted.objective_id else existing.objective
    return replace(
        converted,
        id=existing.id,
        course_id=existing.course_id,
        topic_id=existing.topic_id,
        origin=existing.origin,
        source_ref=existing.source_ref,
        difficulty=existing.difficulty,
        flagged=existing.flagged,
        edited_at=existing.edited_at,
        section=section,
        section_id=section_id,
        objective=objective,
        objective_id=objective_id,
    )


def _effective_patches(patch_response: RepairPatchSchema) -> list[Any]:
    """Return the response's patches, falling back to legacy single fields."""
    raw_patches = list(getattr(patch_response, "patches", []) or [])
    if raw_patches:
        return raw_patches
    has_legacy = any(
        (
            _clean_text(getattr(patch_response, "target_id", "")),
            _clean_text(getattr(patch_response, "section_id", "")),
            getattr(patch_response, "block", None) is not None,
            getattr(patch_response, "question", None) is not None,
            _clean_text(getattr(patch_response, "text", "")),
        )
    )
    return [patch_response] if has_legacy else []


def _match_patch_to_target(patch_item: Any, targets: Sequence[_Target]) -> _Target | str:
    """Match one structured repair patch to an affected target, or return reason."""
    kind = _normalize_target_kind(getattr(patch_item, "target_type", ""))
    if kind is None:
        return "Repair patch target type did not match an affected target."
    section_id = _clean_text(getattr(patch_item, "section_id", ""))
    target_id = _clean_text(getattr(patch_item, "target_id", ""))
    if kind == "block":
        # Schemas default target_type to "block"; infer the unambiguous summary
        # and key-point labels when a model omits the explicit type.
        if target_id.casefold() in {"summary", "note_summary"}:
            kind = "summary"
        elif _KEY_POINT_REF_RE.match(target_id):
            kind = "key_point"

    if kind == "block":
        cleaned = target_id
        if cleaned.casefold().startswith("block:"):
            cleaned = cleaned.split(":", 1)[1].strip()
        if "/" in cleaned:
            section_part, block_part = cleaned.split("/", 1)
            if not section_id:
                section_id = section_part.strip()
            cleaned = block_part.strip()
        target_id = cleaned
        if not target_id:
            return "Repair patch target did not match an affected target."
        candidates = [
            target
            for target in targets
            if target.kind == "block"
            and target.ident == target_id
            and (not section_id or target.section_id == section_id)
        ]
    elif kind == "question":
        if target_id.casefold().startswith("question:"):
            target_id = target_id.split(":", 1)[1].strip()
        if not target_id:
            return "Repair patch target did not match an affected target."
        candidates = [
            target
            for target in targets
            if target.kind == "question"
            and target.ident == target_id
            and (not section_id or not target.section_id or target.section_id == section_id)
        ]
    elif kind == "summary":
        if target_id and target_id.casefold() not in {"summary", "note_summary"}:
            return "Repair patch target did not match an affected target."
        candidates = [target for target in targets if target.kind == "summary"]
    else:
        index = _parse_key_point_index(target_id)
        if index is None:
            return "Repair patch target did not match an affected target."
        candidates = [
            target
            for target in targets
            if target.kind == "key_point" and target.ident == str(index)
        ]
    if not candidates:
        return "Repair patch target did not match an affected target."
    if len(candidates) > 1:
        return "Repair patch target did not match exactly one affected target."
    return candidates[0]


def _apply_repair_group(
    *,
    patch_response: RepairPatchSchema,
    issue: _TrackedIssue,
    targets: Sequence[_Target],
    note: Note,
    questions: list[Question],
    topic: CourseTopic,
) -> tuple[Note, list[Question], dict[_TargetKey, _AppliedTargetPatch]] | str:
    """Validate and atomically apply all patches for one logical issue group.

    Every affected target must have exactly one valid patch. All patches are
    validated against temporary working copies first; any failure returns a
    reason string and leaves the caller's note/questions unchanged.
    """
    effective = _effective_patches(patch_response)
    if not effective:
        return "Repair patch contained no target patches."
    patch_for_target: dict[_TargetKey, Any] = {}
    for patch_item in effective:
        matched = _match_patch_to_target(patch_item, targets)
        if isinstance(matched, str):
            return matched
        key = _target_key(matched)
        if key in patch_for_target:
            return f"Repair patch contained duplicate target {_target_label(matched)}."
        patch_for_target[key] = patch_item
    missing = [
        _target_label(target) for target in targets if _target_key(target) not in patch_for_target
    ]
    if missing:
        return "Repair patch did not cover every affected target: " + ", ".join(missing) + "."

    temp_note = note
    temp_questions = list(questions)
    records: dict[_TargetKey, _AppliedTargetPatch] = {}
    for target in targets:
        key = _target_key(target)
        patch_item = patch_for_target[key]
        if target.kind == "block":
            if getattr(patch_item, "block", None) is None:
                return "Repair patch did not include a corrected block."
            location = _find_block_location(temp_note, target.section_id, target.ident)
            if location is None:
                return "Repair target block was not found."
            section = temp_note.sections[location.section_index]
            blocks = list(section_blocks(section))
            if location.block_index >= len(blocks):
                return "Repair target block was not found."
            original_block = blocks[location.block_index]
            original_snapshot = json.dumps(
                _block_snapshot(original_block, location.block_index),
                ensure_ascii=False,
            )
            new_block = _build_block_from_schema(
                patch_item.block, original=original_block, block_id=target.ident
            )
            if new_block is None:
                return "Repair patch block was invalid or incomplete."
            # An unchanged valid patch is kept rather than rejecting the whole
            # atomic group; verification decides whether the target is fixed.
            blocks[location.block_index] = new_block
            sections = list(temp_note.sections)
            sections[location.section_index] = replace(section, blocks=tuple(blocks))
            temp_note = replace(temp_note, sections=tuple(sections))
            repaired_snapshot = json.dumps(
                _block_snapshot(new_block, location.block_index),
                ensure_ascii=False,
            )
            records[key] = _AppliedTargetPatch(
                issue_id=issue.issue_id,
                target=target,
                original_snapshot=original_snapshot,
                repaired_snapshot=repaired_snapshot,
                original_block=original_block,
            )
        elif target.kind == "question":
            if getattr(patch_item, "question", None) is None:
                return "Repair patch did not include a corrected question."
            question_index = next(
                (
                    index
                    for index, question in enumerate(temp_questions)
                    if question.id == target.ident
                ),
                None,
            )
            if question_index is None:
                return "Repair target question was not found."
            original_question = temp_questions[question_index]
            original_snapshot = json.dumps(
                _question_snapshot(original_question), ensure_ascii=False
            )
            new_question = _build_question_from_schema(
                patch_item.question,
                existing=original_question,
                topic=topic,
                note=temp_note,
            )
            if new_question is None:
                return "Repair patch question failed validation."
            temp_questions[question_index] = new_question
            records[key] = _AppliedTargetPatch(
                issue_id=issue.issue_id,
                target=target,
                original_snapshot=original_snapshot,
                repaired_snapshot=json.dumps(_question_snapshot(new_question), ensure_ascii=False),
                original_question=original_question,
            )
        elif target.kind == "summary":
            text = _clean_text(getattr(patch_item, "text", ""))
            if not text:
                return "Repair patch summary text was empty."
            original_text = temp_note.summary
            temp_note = replace(temp_note, summary=text)
            records[key] = _AppliedTargetPatch(
                issue_id=issue.issue_id,
                target=target,
                original_snapshot=json.dumps({"summary": original_text}, ensure_ascii=False),
                repaired_snapshot=json.dumps({"summary": text}, ensure_ascii=False),
                original_text=original_text,
            )
        else:
            # key_point
            text = _clean_text(getattr(patch_item, "text", ""))
            if not text:
                return "Repair patch key point text was empty."
            index = int(target.ident)
            if not 1 <= index <= len(temp_note.key_points):
                return "Repair target key point was not found."
            original_text = temp_note.key_points[index - 1]
            points = list(temp_note.key_points)
            points[index - 1] = text
            temp_note = replace(temp_note, key_points=tuple(points))
            records[key] = _AppliedTargetPatch(
                issue_id=issue.issue_id,
                target=target,
                original_snapshot=json.dumps(
                    {"index": index, "text": original_text}, ensure_ascii=False
                ),
                repaired_snapshot=json.dumps({"index": index, "text": text}, ensure_ascii=False),
                original_text=original_text,
                key_point_index=index - 1,
            )
    return temp_note, temp_questions, records


def _revert_record(
    record: _AppliedTargetPatch, note: Note, questions: list[Question]
) -> tuple[Note, list[Question]]:
    """Restore exactly the original content of one target patch."""
    target = record.target
    if target.kind == "block":
        if record.original_block is None:
            return note, questions
        location = _find_block_location(note, target.section_id, target.ident)
        if location is None:
            return note, questions
        section = note.sections[location.section_index]
        blocks = list(section_blocks(section))
        if location.block_index >= len(blocks):
            return note, questions
        blocks[location.block_index] = record.original_block
        sections = list(note.sections)
        sections[location.section_index] = replace(section, blocks=tuple(blocks))
        return replace(note, sections=tuple(sections)), questions
    if target.kind == "question":
        if record.original_question is None:
            return note, questions
        updated = list(questions)
        for index, question in enumerate(updated):
            if question.id == target.ident:
                updated[index] = record.original_question
                return note, updated
        return note, questions
    if target.kind == "summary":
        return replace(note, summary=record.original_text), questions
    points = list(note.key_points)
    index = record.key_point_index
    if not 0 <= index < len(points):
        parsed = _parse_key_point_index(target.ident)
        index = (parsed - 1) if parsed is not None else -1
    if 0 <= index < len(points):
        points[index] = record.original_text
        return replace(note, key_points=tuple(points)), questions
    return note, questions


def _revert_records(
    records: Sequence[_AppliedTargetPatch], note: Note, questions: list[Question]
) -> tuple[Note, list[Question]]:
    """Revert several target patches on copy-on-write note/questions state."""
    for record in records:
        note, questions = _revert_record(record, note, questions)
    return note, questions


def _revert_issue_patch_keys(
    issue: _TrackedIssue,
    keys: Iterable[_TargetKey],
    note: Note,
    questions: list[Question],
) -> tuple[Note, list[Question]]:
    """Revert and remove the named applied patch keys from one issue."""
    records: list[_AppliedTargetPatch] = []
    for key in keys:
        record = issue.patches.pop(key, None)
        if record is not None:
            records.append(record)
    if not records:
        return note, questions
    return _revert_records(records, note, questions)


# ---------------------------------------------------------------------------
# Output payload helpers
# ---------------------------------------------------------------------------


def _report_issue(raw: Mapping[str, Any], topic: CourseTopic) -> dict[str, Any]:
    """Return one report unresolved issue with topic fields and canonical keys."""
    schema = ReviewIssueSchema.model_validate(dict(raw))
    parsed = _issue_from_schema(schema)
    data = parsed.data
    issue: dict[str, Any] = {
        "topic_id": topic.id,
        "topic_title": topic.title,
        "category": data["category"],
        "severity": data["severity"],
        "problem": data["problem"],
        "observed": data["observed"],
        "expected": data["expected"],
        "section_id": data["section_id"],
        "block_id": data["block_id"],
        "question_id": data["question_id"],
        "confidence": data["confidence"],
        "suggested_action": data["suggested_action"],
        "issue_id": parsed.issue_id,
        "targets": [_target_payload(target) for target in parsed.targets],
    }
    if raw.get("note"):
        issue["note"] = str(raw["note"])
    if raw.get("verification_failed"):
        issue["verification_failed"] = True
    return issue
