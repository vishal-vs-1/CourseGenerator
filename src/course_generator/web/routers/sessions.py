"""Practice session routes: fetch, drafts, idempotent grading, explanations.

Serves session questions from immutable creation snapshots in stored option
shuffling, persists in-progress drafts and navigator state (current question
index + flagged questions), grades submissions exactly once from immutable
question snapshots inside an atomic transaction (resubmissions replay stored
outcomes without double-counting mastery stats, and later question edits or
deletions never rewrite historical results), enforces server-side timer
deadlines on both drafts and late submits, and returns cached-or-fresh styled
explanations for one answered question. Grading updates latest-attempt mastery
only; spaced-repetition scheduling happens solely through explicit review
rating calls, never automatically on quiz submission.

Boundaries:
- Grading helpers read/write repositories only; HTTP models stay in this module.
"""

from __future__ import annotations

import hashlib
import sqlite3
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...domain.answers import is_rubric_answer, short_answer_matches
from ...domain.enums import ExplanationStyle, QuestionType
from ...llm.prompts import PROMPT_VERSION, explain_messages
from ...llm.schemas import ExplanationSchema
from ...storage.repos.common import utcnow
from ...storage.repos.sessions import is_timer_expired
from ..deps import AppContainer
from ..progress import fully_mastered_topic_ids
from ..serializers import _answers_match, _question_json


class _DraftSave(BaseModel):
    """POST /api/sessions/{id}/draft body: answers plus optional navigator state."""

    answers: dict[str, str] = Field(default_factory=dict)
    current_index: int | None = Field(default=None, ge=0)
    flags: list[str] | None = None


class _ResultsSubmit(BaseModel):
    """POST /api/sessions/{id}/results body: question id -> chosen answer text.

    Legacy clients may still send ``confidence``/``ratings`` fields; Pydantic's
    default extra-field ignoring keeps those requests accepted while mastery is
    driven solely by latest-attempt correctness.
    """

    answers: dict[str, str] = Field(default_factory=dict)


def _result_question_json(question: Any) -> dict[str, Any]:
    """Serialize a result's question whether it is a snapshot dict or model."""
    if isinstance(question, dict):
        return dict(question)
    return _question_json(question)


def _serialize_results(results: list[dict[str, Any]], session: Any) -> list[dict[str, Any]]:
    """Serialize results in the session's question and option order.

    Results snapshots keep canonical question payloads for immutability, but
    review must replay exactly what the learner saw during the quiz: the same
    question sequence and per-question option permutations stored on the
    session. Ordering is applied at this boundary without mutating persisted
    snapshots.

    Args:
        results: Graded result entries with canonical question payloads.
        session: Stored practice session holding ``question_ids`` and
            ``option_orders``.

    Returns:
        Serialized result entries ordered like ``session.question_ids`` with
        each question's options in ``session.option_orders`` order.
    """
    order_by_id = {str(qid): index for index, qid in enumerate(session.question_ids)}
    fallback_index = len(order_by_id)
    entries: list[tuple[str, dict[str, Any]]] = []
    for result in results:
        question = _result_question_json(result["question"])
        qid = str(question.get("id") or "")
        question["options"] = _ordered_options(question, session.option_orders.get(qid))
        entry: dict[str, Any] = {
            "question": question,
            "chosen": str(result["chosen"]),
            "correct": bool(result["correct"]),
        }
        if result.get("pending_self_assessment"):
            entry["pending_self_assessment"] = True
        entries.append((qid, entry))
    entries.sort(key=lambda entry: order_by_id.get(entry[0], fallback_index))
    return [entry for _, entry in entries]


def _safe_option_order(order: Any, option_count: int) -> list[int]:
    """Validate a stored option permutation, falling back to identity order.

    Sessions created before snapshots (or whose question options changed)
    may carry an order that no longer covers the displayed option list.
    Falling back to identity keeps the quiz readable instead of raising.

    Args:
        order: Stored permutation for one question (untrusted JSON).
        option_count: Number of options currently in the payload.

    Returns:
        A valid permutation of ``range(option_count)``.
    """
    identity = list(range(option_count))
    if not isinstance(order, list) or len(order) != option_count:
        return identity
    try:
        parsed = [int(index) for index in order]
    except (TypeError, ValueError):
        return identity
    if sorted(parsed) != identity:
        return identity
    return parsed


def _ordered_options(payload: dict[str, Any], order: Any) -> list[str]:
    """Return a question payload's options in validated display order."""
    raw_options = payload.get("options")
    options = [str(option) for option in raw_options] if isinstance(raw_options, list) else []
    if not options:
        return []
    indices = _safe_option_order(order, len(options))
    return [options[index] for index in indices]


def _session_items(container: AppContainer, session: Any) -> list[dict[str, Any]]:
    """Build session items from immutable snapshots with live legacy fallback.

    Snapshot sessions stay readable even after their source questions are
    edited or deleted. Legacy sessions without snapshots keep the previous
    behaviour of skipping removed questions and failing when none remain.

    Args:
        container: App dependency container.
        session: Stored practice session.

    Returns:
        ``[{"question": canonical_payload, "options": ordered_options}]``.

    Raises:
        LookupError: A legacy session has no questions left.
    """
    snapshots = container.sessions.get_question_snapshots(session.id)
    live: dict[str, Any] | None = None
    items: list[dict[str, Any]] = []
    for qid in session.question_ids:
        snapshot = snapshots.get(qid)
        if snapshot is not None:
            payload = dict(snapshot)
        else:
            if live is None:
                live = container.questions.get_many(session.question_ids)
            question = live.get(qid)
            if question is None:
                continue
            payload = _question_json(question)
        items.append(
            {
                "question": payload,
                "options": _ordered_options(payload, session.option_orders.get(qid)),
            }
        )
    if not items:
        raise LookupError("the questions of this quiz were removed; please start a new quiz")
    return items


def _live_questions(container: AppContainer, session: Any) -> list[Any]:
    """Questions of a legacy session that still exist, in their frozen order.

    A rebuild may replace unanswered questions while a quiz is open. Legacy
    rows without question snapshots skip removed ids so the rest stays usable.

    Args:
        container: App dependency container.
        session: Stored practice session.

    Returns:
        The remaining questions, never empty.

    Raises:
        LookupError: Every question of the session was removed.
    """
    by_id = container.questions.get_many(session.question_ids)
    found = [by_id[qid] for qid in session.question_ids if qid in by_id]
    if not found:
        raise LookupError("the questions of this quiz were removed; please start a new quiz")
    return found


def _grading_payloads(container: AppContainer, session: Any) -> list[dict[str, Any]]:
    """Canonical question payloads used to grade a session's first submit.

    Snapshot sessions always grade against their frozen payloads; legacy rows
    without snapshots fall back to the live bank exactly as before.
    """
    snapshots = container.sessions.get_question_snapshots(session.id)
    payloads: list[dict[str, Any]] = []
    if snapshots:
        for qid in session.question_ids:
            snapshot = snapshots.get(qid)
            if snapshot is not None:
                payloads.append(dict(snapshot))
        if payloads:
            return payloads
    for question in _live_questions(container, session):
        payloads.append(_question_json(question))
    return payloads


def _is_rubric_payload(payload: dict[str, Any]) -> bool:
    """Return True when a serialized question uses rubric self-assessment."""
    return is_rubric_answer(str(payload.get("grading") or "exact"))


def _payload_accepted_answers(payload: dict[str, Any]) -> tuple[str, ...]:
    """Extract cleaned accepted short-answer alternatives from a payload."""
    raw = payload.get("accepted_answers")
    if isinstance(raw, str):
        return (raw.strip(),) if raw.strip() else ()
    if isinstance(raw, (list, tuple)):
        return tuple(str(item).strip() for item in raw if str(item).strip())
    return ()


def _answers_match_payload(payload: dict[str, Any], chosen: str) -> bool:
    """Grade one chosen answer against a canonical question payload.

    Exact-graded short answers accept stored alternatives; rubric-graded
    answers never auto-grade through string matching.
    """
    raw_type = payload.get("type")
    if isinstance(raw_type, QuestionType):
        raw_type = raw_type.value
    answer = str(payload.get("answer") or "")
    if str(raw_type) == QuestionType.SHORT.value:
        if _is_rubric_payload(payload):
            return False
        return short_answer_matches(
            answer,
            chosen,
            accepted_answers=_payload_accepted_answers(payload),
        )
    return bool(chosen == answer)


def _record_answer_in_transaction(
    conn: sqlite3.Connection, question_id: str, correct: bool, now: str
) -> None:
    """Update question_stats on the open submit transaction connection.

    Mirrors ``QuestionRepository.record_answer`` but executes on ``conn``
    directly so stats, claim, and saved results commit or roll back together.
    """
    conn.execute(
        "INSERT INTO question_stats"
        " (question_id, times_seen, correct, wrong, last_seen_at, last_correct)"
        " VALUES (?, 1, ?, ?, ?, ?)"
        " ON CONFLICT(question_id) DO UPDATE SET"
        "  times_seen = times_seen + 1,"
        "  correct = correct + excluded.correct,"
        "  wrong = wrong + excluded.wrong,"
        "  last_seen_at = excluded.last_seen_at,"
        "  last_correct = excluded.last_correct",
        (
            question_id,
            1 if correct else 0,
            0 if correct else 1,
            now,
            1 if correct else 0,
        ),
    )


def _grade_stored_session(
    container: AppContainer, session_id: str
) -> tuple[Any, list[dict[str, Any]]]:
    """Return stored grading without mutating stats.

    Snapshot rows (all modern submissions) return their frozen results so
    edits or deletions of source questions never change history. Legacy rows
    without a snapshot fall back to re-grading stored answers against the
    current bank.
    """
    session = container.sessions.get(session_id)
    snapshot = container.sessions.get_results_snapshot(session_id)
    if snapshot is not None:
        return session, snapshot
    stored = container.sessions.get_answers(session_id)
    results: list[dict[str, Any]] = []
    for question in _live_questions(container, session):
        chosen = stored.get(question.id, "")
        rubric = is_rubric_answer(str(getattr(question, "grading", "exact") or "exact"))
        entry: dict[str, Any] = {
            "question": question,
            "chosen": chosen,
            "correct": False if rubric else _answers_match(question, chosen),
        }
        if rubric:
            entry["pending_self_assessment"] = True
        results.append(entry)
    return session, results


def _grade_session(
    container: AppContainer,
    session_id: str,
    answers: dict[str, str],
) -> tuple[Any, list[dict[str, Any]], list[str]]:
    """Grade a session exactly once inside one atomic transaction.

    The first submit atomically claims the unsubmitted row, grades against
    immutable question snapshots (falling back to the live bank for legacy
    rows), updates question stats, and stores answers/results/timestamps
    together. Duplicate or simultaneous submits wait for the transaction and
    then return the saved snapshot without changing stats or answers. For a
    timed session past its server deadline, late body answers are ignored and
    the persisted draft (possibly empty/skipped) is graded as the final input.
    ``newly_mastered_topic_ids`` is computed from the actual before/after
    full-question-mastery transition and persisted with the submission so GET
    results can replay it without client sessionStorage.
    """
    now = utcnow()
    # The transaction holds both the DB lock and the conditional submit claim,
    # so concurrent callers serialize and only one can claim the first submit.
    with container.db.transaction() as conn:
        session = container.sessions.get(session_id)
        claimed = container.sessions.claim_submission(conn, session_id, now)
        if not claimed:
            stored_session, stored_results = _grade_stored_session(container, session_id)
            return stored_session, stored_results, []
        expires_at = container.sessions.get_timer_expires_at(session_id)
        if is_timer_expired(expires_at):
            # Expired timers freeze late body changes: only the last persisted
            # draft (empty means skipped/unanswered) is eligible for grading.
            final_answers = container.sessions.get_draft(session_id)
        else:
            final_answers = {str(key): str(value) for key, value in answers.items()}
        course_id = container.sessions.get_course_id(session_id)
        mastered_before = fully_mastered_topic_ids(container, course_id)
        payloads = _grading_payloads(container, session)
        results: list[dict[str, Any]] = []
        for payload in payloads:
            qid = str(payload.get("id") or "")
            chosen = str(final_answers.get(qid, "") or "")
            rubric = _is_rubric_payload(payload)
            entry: dict[str, Any] = {
                "question": payload,
                "chosen": chosen,
                "correct": False if rubric else _answers_match_payload(payload, chosen),
            }
            if rubric:
                # Rubric answers wait for learner self-assessment and are never
                # marked wrong or allowed to affect mastery stats.
                entry["pending_self_assessment"] = True
            results.append(entry)
        live_ids = set(
            container.questions.get_many(
                [str(result["question"].get("id") or "") for result in results]
            )
        )
        for result in results:
            if result.get("pending_self_assessment"):
                # Not auto-gradable: skip stats so mastery is unaffected.
                continue
            chosen = str(result["chosen"])
            if not chosen.strip():
                # Skipped is not wrong: the question stays "unseen" for practice.
                continue
            qid = str(result["question"].get("id") or "")
            if qid not in live_ids:
                # Deleted source question: keep snapshot grading but skip FK stats.
                continue
            # Mastery only: no automatic SM-2 scheduling or streak activity here.
            _record_answer_in_transaction(conn, qid, bool(result["correct"]), now)
        mastered_after = fully_mastered_topic_ids(container, course_id)
        newly_mastered = sorted(mastered_after - mastered_before)
        container.sessions.finalize_submission(
            conn,
            session_id,
            final_answers,
            results,
            newly_mastered,
            now,
        )
    return session, results, newly_mastered


def _explain_text(
    container: AppContainer, session_id: str, question_id: str, style: str, answer: str
) -> tuple[Any, Any, str]:
    """Cached-or-fresh styled explanation for one answered question."""
    try:
        ExplanationStyle(style)
    except ValueError:
        valid = ", ".join(s.value for s in ExplanationStyle)
        raise ValueError(f"unknown explanation style '{style}'; use one of: {valid}") from None
    session = container.sessions.get(session_id)
    question = container.questions.get(question_id)
    answer = answer[:2000]
    answer_hash = hashlib.sha256(answer.encode("utf-8")).hexdigest()[:16]
    cached = container.explanations.get(question_id, style, answer_hash, PROMPT_VERSION)
    if cached is None:
        excerpt = (
            question.source_ref.excerpt
            if question.source_ref and question.source_ref.excerpt
            else question.explanation
        )
        schema = container.active_llm.complete(
            task="explain",
            prompt_version=PROMPT_VERSION,
            messages=explain_messages(
                question.prompt,
                question.answer,
                answer or None,
                style,
                excerpt,
                options=question.options,
                explanation=question.explanation,
            ),
            schema=ExplanationSchema,
        )
        cached = schema.text
        container.explanations.put(question_id, style, answer_hash, PROMPT_VERSION, cached)
    return session, question, cached


def build_sessions_router(container: AppContainer) -> APIRouter:
    """Create the practice-session route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with session fetch/draft/results/explain routes registered.
    """
    router = APIRouter()

    @router.get("/api/sessions/{session_id}")
    def api_get_session(session_id: str) -> dict[str, Any]:
        """Session questions from immutable snapshots in stored option order."""
        session = container.sessions.get(session_id)
        items = _session_items(container, session)
        return {
            "session_id": session.id,
            "seed": session.seed,
            "items": items,
            "draft_answers": container.sessions.get_draft(session.id),
            "current_index": container.sessions.get_current_index(session.id),
            "flags": container.sessions.get_flags(session.id),
            "submitted": container.sessions.is_submitted(session.id),
            "timer_expires_at": container.sessions.get_timer_expires_at(session.id),
            "last_interacted_at": container.sessions.get_last_interacted_at(session.id),
        }

    @router.post("/api/sessions/{session_id}/draft")
    def api_save_draft(session_id: str, body: _DraftSave) -> dict[str, Any]:
        """Persist in-progress answers and optional navigator state.

        Expired timed sessions reject all draft/navigator changes with
        ``{ok: true, locked: true}`` while leaving stored data untouched.
        """
        outcome = container.sessions.save_draft(
            session_id,
            body.answers,
            current_index=body.current_index,
            flags=body.flags,
        )
        if outcome == "locked":
            return {"ok": True, "locked": True}
        return {"ok": True}

    @router.post("/api/sessions/{session_id}/results")
    def api_submit_results(session_id: str, body: _ResultsSubmit) -> dict[str, Any]:
        """Grade submitted answers by question id; idempotent once submitted.

        The first submit persists answers, a frozen results snapshot, and
        records stats; later submits return the stored grading unchanged (no
        double-counting).
        """
        session, results, newly_mastered = _grade_session(container, session_id, body.answers)
        return {
            "results": _serialize_results(results, session),
            "newly_mastered_topic_ids": newly_mastered,
        }

    @router.get("/api/sessions/{session_id}/results")
    def api_get_results(session_id: str) -> dict[str, Any]:
        """Stored frozen results and persisted mastery notice (empty until submitted)."""
        if not container.sessions.is_submitted(session_id):
            return {"results": [], "submitted": False}
        session, graded = _grade_stored_session(container, session_id)
        return {
            "results": _serialize_results(graded, session),
            "submitted": True,
            "newly_mastered_topic_ids": (
                container.sessions.get_newly_mastered_topic_ids(session_id)
            ),
        }

    @router.get("/api/sessions/{session_id}/explain/{question_id}")
    def api_explain(
        session_id: str, question_id: str, style: str = "simple", answer: str = ""
    ) -> dict[str, Any]:
        """On-demand styled explanation (cached), as JSON."""
        _session, _question, text = _explain_text(container, session_id, question_id, style, answer)
        return {"text": text, "style": style}

    return router
