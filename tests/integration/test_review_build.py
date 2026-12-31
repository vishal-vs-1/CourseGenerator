"""Integration tests for content review wired into builds, progress, and history.

Covers repair application to stored notes/questions, blocked-critical rollback
(first build and rebuild), manual-note skipping, review report persistence and
history API payloads, progress stage keys/labels, and reviewer adapter routing
with combined usage telemetry.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import BuildReport, CourseBuilder
from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    CourseTopic,
    Locator,
    Note,
    NoteSection,
    Question,
    Segment,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION, REVIEW_PROMPT_VERSION
from course_generator.llm.schemas import (
    ContentReviewSchema,
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
    IssueVerdictSchema,
    NoteBlockSchema,
    NotesSchema,
    QuestionSchema,
    QuizSchema,
    RepairPatchSchema,
    RepairTargetPatchSchema,
    RepairVerificationSchema,
    ReviewIssueSchema,
    ReviewTargetSchema,
)
from course_generator.ports.llm import Message
from course_generator.review.service import build_review_report, review_topic
from course_generator.storage.db import Database
from course_generator.storage.repos.build_runs import BuildRunRepository
from course_generator.storage.repos.gateway_models import GatewayModelRepository
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    ReviewDraftRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from course_generator.web.builds import BuildManager
from tests.support.stub_llm import StubLLM

TRANSCRIPT = (
    "Ownership moves values between scopes and prevents double frees. "
    "Borrowing shares values without copying the underlying data. "
    "Lifetimes ensure references never outlive the values they point to. "
    "The compiler checks these rules before the program runs."
)
REPAIRED_SUMMARY = "Ownership and borrowing keep memory safe by checking references before use."
Severity = Literal["critical", "major", "minor", "suggestion"]


def _issue(
    severity: Severity,
    *,
    question_id: str = "",
    targets: list[dict[str, str]] | None = None,
    issue_id: str = "issue_01",
    problem: str = "Summary contradicts the source evidence.",
    category: str = "",
) -> ReviewIssueSchema:
    """Build one structured review issue with stable id and targets."""
    if targets is None:
        targets = (
            [{"type": "question", "id": question_id}]
            if question_id
            else [{"type": "summary", "id": "summary"}]
        )
    if not category:
        category = (
            "quiz_correctness"
            if question_id or any(target.get("type") == "question" for target in targets)
            else "factual_correctness"
        )
    return ReviewIssueSchema(
        issue_id=issue_id,
        targets=[ReviewTargetSchema.model_validate(target) for target in targets],
        category=category,
        severity=severity,
        problem=problem,
        observed="The current content is wrong.",
        expected="Content consistent with the source evidence.",
        confidence="high",
        suggested_action="Correct the content.",
    )


def _json_after(prompt_text: str, marker: str) -> Any:
    """Parse the single-line JSON payload following a prompt marker."""
    index = prompt_text.find(marker)
    if index < 0:
        return None
    rest = prompt_text[index + len(marker) :].lstrip()
    block = rest.split("\n\n", 1)[0].strip()
    try:
        return json.loads(block)
    except ValueError:
        return None


def _lesson_block_refs(prompt_text: str) -> tuple[list[tuple[str, str, str]], list[str]]:
    """Collect real ``(section_id, block_id, type)`` blocks and key-point ids.

    Prompt instructions contain literal placeholders like ``[section_id: ...]``
    and ``[block_id: key_point:<1-based index>]``; only concrete ids from the
    serialized lesson/quiz material are kept.
    """
    current_section = ""
    blocks: list[tuple[str, str, str]] = []
    key_points: list[str] = []
    for raw_line in prompt_text.splitlines():
        line = raw_line.strip()
        section_match = re.match(r"^\[section_id:\s*([^\]]+)\]", line)
        if section_match:
            section_id = section_match.group(1).strip()
            if section_id and section_id != "...":
                current_section = section_id
            continue
        block_match = re.search(r"\[block_id:\s*([^\]]+)\](?:\s+type=(\S+))?", line)
        if block_match is None:
            continue
        block_id = block_match.group(1).strip()
        if block_id.startswith("key_point:"):
            index = block_id.split(":", 1)[1].strip()
            if index.isdigit():
                key_points.append(index)
        elif block_id in {"", "...", "summary"}:
            continue
        elif current_section:
            blocks.append((current_section, block_id, block_match.group(2) or "paragraph"))
    return blocks, key_points


def _repaired_block_schema(snapshot: dict[str, Any], replacement: str) -> NoteBlockSchema:
    """Build a changed, valid block patch from a repair target snapshot."""
    payload = dict(snapshot)
    block_type = str(payload.get("type") or "paragraph")
    if block_type in {"paragraph", "output", "callout", "example"}:
        payload["text"] = replacement
    elif block_type == "code":
        payload["code"] = replacement
    elif block_type == "table":
        rows = payload.get("rows")
        if isinstance(rows, list) and rows:
            new_rows = [list(row) if isinstance(row, list) else [row] for row in rows]
            new_rows[0][0] = replacement
            payload["rows"] = new_rows
        else:
            payload["headers"] = list(payload.get("headers") or ["Corrected"])
            payload["rows"] = [[replacement, *([""] * (len(payload["headers"]) - 1))]]
    elif block_type == "self_check":
        payload["answer"] = replacement
    elif block_type == "visual":
        payload["visual_caption"] = replacement
    else:
        payload["text"] = replacement
    return NoteBlockSchema.model_validate(payload)


def _question_patch_schema(snapshot: dict[str, Any]) -> QuestionSchema:
    """Build a clarified question patch from a repair target snapshot."""
    return QuestionSchema(
        type=str(snapshot.get("type", "mcq")),
        prompt=f"{snapshot.get('prompt', 'Question')} (clarified)",
        options=list(snapshot.get("options", [])),
        answer=str(snapshot.get("answer", "")),
        accepted_answers=list(snapshot.get("accepted_answers", [])),
        explanation=f"{snapshot.get('explanation', '')} Clarified explanation.",
        difficulty=int(snapshot.get("difficulty", 2) or 2),
        category=str(snapshot.get("category", "")),
        objective=str(snapshot.get("objective", "")),
        objective_id=str(snapshot.get("objective_id", "")),
        section=str(snapshot.get("section", "")),
        section_id=str(snapshot.get("section_id", "")),
        grading=str(snapshot.get("grading", "exact") or "exact"),
        rubric=list(snapshot.get("rubric", [])),
    )


class _ReviewFakeLLM(StubLLM):
    """StubLLM plus scripted content-review, repair, and verification replies.

    Review issues use the structured ``issue_id`` + ``targets`` contract.
    Repair replies return a multi-target ``patches`` list covering every key in
    the prompt's affected-targets JSON, and verification replies return one
    explicit ``IssueVerdictSchema`` result per original finding id.
    """

    def __init__(
        self,
        *,
        review_status: Literal["passed", "needs_repair"] = "passed",
        issue: ReviewIssueSchema | None = None,
        question_target: bool = False,
        multi_target: bool = False,
        repair_text: str = REPAIRED_SUMMARY,
        verify_verified: bool = True,
        verdict_status: str | None = None,
        summary_factory: Any = None,
        review_error: Exception | None = None,
    ) -> None:
        self.review_status = review_status
        self.issue = issue or _issue("major")
        self.question_target = question_target
        self.multi_target = multi_target
        self.repair_text = repair_text
        self.verify_verified = verify_verified
        self.verdict_status = verdict_status
        self.summary_factory = summary_factory
        self.review_error = review_error
        self.review_calls = 0
        self.repair_calls = 0
        self.verify_calls = 0
        self.notes_calls = 0
        self.tasks: list[str] = []
        self.repaired_target_labels: list[list[str]] = []

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        task = str(kwargs.get("task", ""))
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Ownership and Borrowing",
                        summary="Ownership manages memory and borrowing shares access safely.",
                        subtopics=[
                            ContentSubtopicSchema(text="Ownership moves values between scopes."),
                            ContentSubtopicSchema(
                                text="Borrowing shares values without copying data."
                            ),
                        ],
                        learning_objectives=["Explain ownership and borrowing."],
                    )
                ]
            )
        if schema is NotesSchema:
            self.notes_calls += 1
            note_schema = cast(NotesSchema, super().complete(**kwargs))  # type: ignore[arg-type]
            if self.summary_factory is not None:
                note_schema = note_schema.model_copy(
                    update={"summary": str(self.summary_factory(self.notes_calls))}
                )
            return note_schema
        if schema is QuizSchema:
            # Deterministic checks flag StubLLM's length-biased options; emit
            # balanced, coverage-complete MCQs so only scripted issues fire.
            return QuizSchema(
                questions=[
                    QuestionSchema(
                        type="mcq",
                        prompt=(
                            "Which mechanism moves values between scopes and prevents double frees?"
                        ),
                        options=["Ownership", "Borrowing", "Lifetimes", "Iterators"],
                        answer="Ownership",
                        explanation=(
                            "Ownership moves values between scopes and prevents double frees."
                        ),
                        difficulty=2,
                        category="understanding",
                        objective="Explain ownership and borrowing.",
                        section="Ownership moves values between scopes.",
                        grading="exact",
                    ),
                    QuestionSchema(
                        type="mcq",
                        prompt=(
                            "Which mechanism shares values without copying the underlying data?"
                        ),
                        options=["Borrowing", "Ownership", "Lifetimes", "Iterators"],
                        answer="Borrowing",
                        explanation=(
                            "Borrowing shares values without copying the underlying data."
                        ),
                        difficulty=2,
                        category="understanding",
                        objective="Explain ownership and borrowing.",
                        section="Borrowing shares values without copying data.",
                        grading="exact",
                    ),
                ]
            )
        messages = cast(Sequence[Message], kwargs.get("messages", []))
        prompt_text = messages[-1].content if messages else ""
        if schema is ContentReviewSchema:
            self.review_calls += 1
            self.tasks.append(task)
            if self.review_error is not None:
                raise self.review_error
            if self.review_status == "passed":
                return ContentReviewSchema(status="passed", issues=[])
            issue = self.issue
            if self.question_target and not issue.question_id:
                match = re.search(r"\[question_id:\s*([^\]]+)\]", prompt_text)
                question_id = match.group(1).strip() if match else ""
                issue = _issue(
                    "major",
                    question_id=question_id,
                    issue_id=issue.issue_id or "issue_01",
                    problem="Question prompt is misleading.",
                )
            if self.multi_target:
                blocks, key_points = _lesson_block_refs(prompt_text)
                targets: list[dict[str, str]] = [
                    {"type": "block", "section_id": section_id, "id": block_id}
                    for section_id, block_id, block_type in blocks
                    if block_type != "visual"
                ][:2]
                if key_points:
                    targets.append({"type": "key_point", "id": key_points[0]})
                if len(targets) < 2:
                    targets.append({"type": "summary", "id": "summary"})
                issue = _issue(
                    issue.severity,
                    targets=targets,
                    issue_id=issue.issue_id or "issue_01",
                    problem=issue.problem,
                    category="calculation_error",
                )
            return ContentReviewSchema(status="needs_repair", issues=[issue])
        if schema is RepairPatchSchema:
            self.repair_calls += 1
            self.tasks.append(task)
            issue_match = re.search(r"ISSUE ID:\s*(\S+)", prompt_text)
            issue_id = issue_match.group(1) if issue_match else (self.issue.issue_id or "issue_01")
            targets = _json_after(prompt_text, "AFFECTED TARGETS JSON:")
            patches: list[RepairTargetPatchSchema] = []
            if isinstance(targets, dict) and targets:
                self.repaired_target_labels.append(list(targets.keys()))
                for label, snapshot in targets.items():
                    if not isinstance(snapshot, dict):
                        snapshot = {}
                    if label == "summary":
                        patches.append(
                            RepairTargetPatchSchema(
                                target_type="summary",
                                target_id="summary",
                                text=self.repair_text,
                            )
                        )
                    elif label.startswith("key_point:"):
                        index = label.split(":", 1)[1] or str(snapshot.get("index", "1"))
                        patches.append(
                            RepairTargetPatchSchema(
                                target_type="key_point",
                                target_id=index,
                                text=self.repair_text,
                            )
                        )
                    elif label.startswith("question:"):
                        question_id = label.split(":", 1)[1] or str(snapshot.get("id", ""))
                        patches.append(
                            RepairTargetPatchSchema(
                                target_type="question",
                                target_id=question_id,
                                question=_question_patch_schema(snapshot),
                            )
                        )
                    elif label.startswith("block:"):
                        ref = label.split(":", 1)[1]
                        section_id = str(snapshot.get("section_id", "") or "")
                        if "/" in ref:
                            section_id, block_id = ref.split("/", 1)
                        else:
                            block_id = ref
                        block_id = block_id or str(snapshot.get("id", ""))
                        patches.append(
                            RepairTargetPatchSchema(
                                target_type="block",
                                section_id=section_id,
                                target_id=block_id,
                                block=_repaired_block_schema(snapshot, self.repair_text),
                            )
                        )
                if not patches:
                    patches.append(
                        RepairTargetPatchSchema(
                            target_type="summary",
                            target_id="summary",
                            text=self.repair_text,
                        )
                    )
            else:
                patches.append(
                    RepairTargetPatchSchema(
                        target_type="summary",
                        target_id="summary",
                        text=self.repair_text,
                    )
                )
            return RepairPatchSchema(issue_id=issue_id, patches=patches)
        if schema is RepairVerificationSchema:
            self.verify_calls += 1
            self.tasks.append(task)
            findings = _json_after(prompt_text, "ORIGINAL FINDINGS JSON:")
            if isinstance(findings, dict):
                findings = [findings]
            if not isinstance(findings, list):
                findings = []
            if not findings:
                findings = [self.issue.model_dump()]
            results: list[IssueVerdictSchema] = []
            for index, finding in enumerate(findings, start=1):
                if not isinstance(finding, dict):
                    continue
                finding_id = str(finding.get("issue_id") or f"issue_{index:02d}")
                status = self.verdict_status or (
                    "resolved" if self.verify_verified else "unresolved"
                )
                remaining = (
                    []
                    if status == "resolved"
                    else list(finding.get("targets") or self.issue.targets)
                )
                results.append(
                    IssueVerdictSchema(
                        issue_id=finding_id,
                        status=status,  # type: ignore[arg-type]
                        remaining_targets=remaining,
                        reason="" if status == "resolved" else "Verification did not pass.",
                    )
                )
            return RepairVerificationSchema(results=results, new_issues=[])
        return super().complete(**kwargs)  # type: ignore[arg-type]


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway SQLite database."""
    database = Database(tmp_path / "review_build.db")
    yield database
    database.close()


def _add_source(db: Database, course_id: str) -> str:
    """Register one video source with transcript segments."""
    source = SourceRepository(db).add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Ownership lesson", "video:ownership"
    )
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_ownership",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=TRANSCRIPT,
                locator=Locator(start_s=0.0, end_s=120.0),
            )
        ],
    )
    return source.id


def _builder(db: Database, llm: StubLLM) -> CourseBuilder:
    """CourseBuilder wired to the test database and source repositories."""
    return CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )


def test_review_repairs_stored_note_summary_and_records_report(db: Database) -> None:
    """A verified major summary repair is persisted and counted in the report."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("major"),
        repair_text=REPAIRED_SUMMARY,
    )
    builder = _builder(db, llm)
    builder.configure_review("standard", "reviewer-model")

    report = builder.build(course.id)

    assert llm.tasks == ["review", "review_repair", "review_verify"]
    topic = TopicRepository(db).course_topics(course.id)[0]
    stored = NotesRepository(db).get(topic.id)
    assert stored is not None
    assert stored.summary == REPAIRED_SUMMARY
    assert report.failures == ()
    assert report.review is not None
    assert report.review["mode"] == "standard"
    assert report.review["reviewer_model"] == "reviewer-model"
    assert report.review["reviewed_topics"] == 1
    assert report.review["issues_found"] == 1
    assert report.review["issues_corrected"] == 1
    assert report.review["unresolved_count"] == 0
    assert report.review["review_calls"] == 1
    assert report.review["repair_calls"] == 1
    assert report.review["verification_calls"] == 1


def test_review_repairs_stored_question_and_refreshes_lesson_hash(db: Database) -> None:
    """A verified major question repair updates the stored row and lesson hash."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    llm = _ReviewFakeLLM(review_status="needs_repair", question_target=True)
    builder = _builder(db, llm)
    builder.configure_review("standard")

    report = builder.build(course.id)

    assert llm.review_calls == 1
    assert llm.repair_calls == 1
    assert llm.verify_calls == 1
    topic = TopicRepository(db).course_topics(course.id)[0]
    note = NotesRepository(db).get(topic.id)
    assert note is not None
    stored_questions = [
        question
        for question in QuestionRepository(db).list_for_course(course.id)
        if question.topic_id == topic.id
    ]
    assert stored_questions
    assert any("(clarified)" in question.prompt for question in stored_questions)
    assert report.review is not None
    assert report.review["issues_corrected"] == 1
    assert report.failures == ()
    # The refreshed question carries the repaired-note lesson hash so the next
    # build does not consider the quiz stale.
    lesson_hash = CourseBuilder._lesson_hash(note)
    stale = QuestionRepository(db).stale_topic_ids(
        course.id, PROMPT_VERSION, {topic.id: lesson_hash}
    )
    assert topic.id not in stale


def test_review_blocked_critical_on_first_build_removes_generated_content(db: Database) -> None:
    """Unresolved critical review on a first build rolls back note/quiz and records failure."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    critical = _issue("critical", problem="Critical factual error in the summary.")
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=critical,
        repair_text=REPAIRED_SUMMARY,
        verify_verified=False,
    )
    builder = _builder(db, llm)
    builder.configure_review("standard")

    report = builder.build(course.id)

    topic = TopicRepository(db).course_topics(course.id)[0]
    assert report.notes == 1  # generated before review
    assert any(
        f'review "{topic.title}": unresolved critical issue(s)' in failure
        for failure in report.failures
    )
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    assert report.review is not None
    assert report.review["blocked_topics"] == [topic.id]
    assert report.review["issues_corrected"] == 0
    assert report.review["unresolved_count"] == 1
    assert report.review["by_severity"].get("critical") == 1
    # The topic is pending again so a later build retries it.
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def test_review_blocked_critical_on_regenerate_restores_previous_note_and_questions(
    db: Database,
) -> None:
    """A blocked critical issue on regenerate restores the previous note/questions."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder = _builder(db, _ReviewFakeLLM())
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    notes = NotesRepository(db)
    questions = QuestionRepository(db)
    old_note = notes.get(topic.id)
    assert old_note is not None
    old_questions = [q for q in questions.list_for_course(course.id) if q.topic_id == topic.id]
    assert old_questions

    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical factual error after regeneration."),
        verify_verified=False,
        summary_factory=lambda call: (
            f"Regenerated summary attempt {call} with incorrect ownership details."
        ),
    )
    review_builder = _builder(db, blocked_llm)
    review_builder.configure_review("standard")
    report = review_builder.regenerate(course.id)

    assert blocked_llm.notes_calls == 1
    restored_note = notes.get(topic.id)
    assert restored_note is not None
    assert restored_note.summary == old_note.summary
    assert restored_note.sections == old_note.sections
    restored_questions = [q for q in questions.list_for_course(course.id) if q.topic_id == topic.id]
    assert {q.id for q in restored_questions} == {q.id for q in old_questions}
    assert {q.prompt for q in restored_questions} == {q.prompt for q in old_questions}
    assert any(
        f'review "{topic.title}": unresolved critical issue(s)' in failure
        for failure in report.failures
    )
    assert report.review is not None
    assert report.review["blocked_topics"] == [topic.id]
    assert report.review["unresolved_count"] == 1


def test_review_skips_manual_note_without_review_calls(db: Database) -> None:
    """Manual notes are skipped by review and remain untouched."""
    course = CourseRepository(db).create("Manual notes")
    topics = TopicRepository(db)
    topic_id = topics.create_topic(
        course.id, "Ownership", "Ownership manages memory in Rust programs."
    )
    topics.replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership moves values between scopes.",
                covered_by=("src_manual",),
                refs=(),
            )
        ],
    )
    manual_note = Note(
        topic_id=topic_id,
        summary="Manually edited summary about ownership and memory safety.",
        key_points=("Ownership moves values between scopes.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(
            NoteSection(
                heading="Ownership",
                body="Ownership moves values between scopes and frees them once.",
                subtopic="Ownership moves values between scopes.",
            ),
        ),
    )
    notes = NotesRepository(db)
    notes.save_manual(manual_note)
    questions = QuestionRepository(db)
    questions.add_many(
        [
            Question(
                id="q_manual_topic",
                course_id=course.id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="What does ownership prevent?",
                options=("Double frees", "Borrowing", "Copies", "Lifetimes"),
                answer="Double frees",
                explanation="Ownership prevents double frees.",
                difficulty=1,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Should never be requested."),
    )
    builder = _builder(db, llm)
    builder.configure_review("standard")

    report = builder.regenerate(course.id)

    assert llm.review_calls == 0
    assert llm.repair_calls == 0
    stored = notes.get(topic_id)
    assert stored is not None
    assert stored.edited_at is not None
    assert stored.summary == manual_note.summary
    assert report.review is not None
    assert report.review["skipped_manual_topics"] == 1
    assert report.review["reviewed_topics"] == 0
    assert report.failures == ()


class _RecordingAdapter:
    """Minimal LLM adapter recording which tasks it receives and token usage."""

    def __init__(self, name: str, usage: dict[str, dict[str, int]]) -> None:
        self.name = name
        self.usage_by_task = usage
        self.tasks: list[str] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[Any],
    ) -> Any:
        """Record the task and return a default-valid schema instance."""
        del prompt_version, messages
        self.tasks.append(task)
        return schema()

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Return zero vectors (never used by routing assertions)."""
        return [[0.0] for _ in texts]


class _RoutingBuilder:
    """Fake builder invoking all review task kinds through its routed LLM."""

    def __init__(self, llm: Any) -> None:
        self.llm = llm
        self.configured: tuple[str, str] | None = None
        self.report_review: dict[str, Any] = {
            "mode": "standard",
            "reviewer_model": "model-b",
            "reviewed_topics": 1,
            "skipped_manual_topics": 0,
            "issues_found": 2,
            "issues_corrected": 2,
            "unresolved_count": 0,
            "unresolved": [],
            "by_severity": {},
            "by_category": {},
            "review_calls": 1,
            "repair_calls": 1,
            "verification_calls": 1,
            "blocked_topics": [],
        }

    def configure_review(self, mode: str, reviewer_model: str = "") -> None:
        """Record the effective review configuration from BuildManager."""
        self.configured = (mode, reviewer_model)

    def build(self, course_id: str, progress: Any = None, cancelled: Any = None) -> BuildReport:
        """Emit review stages, run routed tasks, and return a review report."""
        del course_id, cancelled
        assert progress is not None
        progress("review", 1, 1, "Reviewing content (1/1)")
        progress("repair", 1, 1, "Applying corrections (1/1)")
        for task in ("notes", "quiz", "review", "review_repair", "review_verify"):
            self.llm.complete(
                task=task,
                prompt_version=REVIEW_PROMPT_VERSION,
                messages=[],
                schema=ContentReviewSchema,
            )
        return BuildReport(topics=1, notes=1, questions=1, review=self.report_review)


def test_build_manager_routes_review_tasks_and_persists_report_and_usage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Review tasks hit the reviewer adapter; report and combined usage persist."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    db = Database(tmp_path / "routing.db")
    try:
        settings = Settings(
            data_dir=tmp_path,
            db_path=tmp_path / "routing.db",
            workers_enabled=False,
        )
        course = CourseRepository(db).create("Routing course")
        primary = _RecordingAdapter(
            "primary",
            {"notes": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}},
        )
        reviewer = _RecordingAdapter(
            "reviewer",
            {"review": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30}},
        )
        new_llm_calls: list[tuple[str | None, str | None]] = []

        def new_llm(model: str | None, thinking: str | None) -> Any:
            new_llm_calls.append((model, thinking))
            return reviewer if model == "model-b" else primary

        builders: list[_RoutingBuilder] = []

        def new_builder(run_llm: Any) -> _RoutingBuilder:
            builder = _RoutingBuilder(run_llm)
            builders.append(builder)
            return builder

        manager = BuildManager(
            settings=settings,
            courses=CourseRepository(db),
            sources=SourceRepository(db),
            gateway_models=GatewayModelRepository(db),
            llm=None,
            new_llm=new_llm,
            new_builder=new_builder,  # type: ignore[arg-type]
            sync_models=lambda: None,
            build_runs=BuildRunRepository(db),
        )
        assert manager.start_build(
            course.id,
            model="model-a",
            thinking="low",
            review_mode="standard",
            reviewer_model="model-b",
            reviewer_thinking="high",
        )
        manager.wait_for_build(course.id, timeout=5)

        assert new_llm_calls == [("model-a", "low"), ("model-b", "high")]
        builder = builders[0]
        assert builder.configured == ("standard", "model-b")
        assert primary.tasks == ["notes", "quiz"]
        assert reviewer.tasks == ["review", "review_repair", "review_verify"]
        snapshot = manager.snapshot(course.id)
        assert snapshot is not None
        assert snapshot["status"] == "complete"
        labels = {step["key"]: step["label"] for step in snapshot["steps"]}
        assert labels["review"] == "Reviewing content"
        assert labels["repair"] == "Applying corrections"
        assert (
            "Review: 1 topics reviewed, 2 issues corrected, 0 require attention."
            in snapshot["message"]
        )
        history = BuildRunRepository(db).list_for_course(course.id)
        run = history["runs"][0]
        assert run["review"] == builder.report_review
        assert run["usage"]["notes"]["total_tokens"] == 15
        assert run["usage"]["review"]["total_tokens"] == 30
    finally:
        db.close()


def test_review_report_persists_and_history_api_returns_it(tmp_path: Path) -> None:
    """A real build with review persists its report and exposes it via history API."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api_review.db",
        workers_enabled=False,
    )
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("major"),
        repair_text=REPAIRED_SUMMARY,
    )
    app = create_app(settings, llm=llm)
    with TestClient(app) as client:
        created = client.post("/api/courses", json={"title": "API review"})
        assert created.status_code == 201
        course_id = created.json()["id"]
        source = client.app.state.sources.add(
            course_id, SourceKind.YOUTUBE_VIDEO, "Ownership lesson", "video:api"
        )
        SegmentRepository(client.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_api_ownership",
                    source_id=source.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text=TRANSCRIPT,
                    locator=Locator(start_s=0.0, end_s=120.0),
                )
            ],
        )
        started = client.post(
            f"/api/courses/{course_id}/build",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert started.status_code == 200
        client.app.state.wait_for_build(course_id)

        history = client.get(f"/api/courses/{course_id}/builds").json()
        assert history["total"] == 1
        run = history["runs"][0]
        assert run["status"] == "complete"
        review = run["review"]
        assert review["mode"] == "standard"
        assert review["reviewer_model"] == "test-model"
        assert review["reviewed_topics"] == 1
        assert review["issues_corrected"] == 1
        assert review["unresolved_count"] == 0
        progress = client.get(f"/api/courses/{course_id}").json()["build_progress"]
        assert progress["status"] == "complete"
        keys = [step["key"] for step in progress["steps"]]
        assert keys[-2:] == ["review", "repair"]
        labels = {step["key"]: step["label"] for step in progress["steps"]}
        assert labels["review"] == "Reviewing content"
        assert labels["repair"] == "Applying corrections"
        assert (
            "Review: 1 topics reviewed, 1 issues corrected, 0 require attention."
            in progress["message"]
        )

        # A regenerate build without review fields stays review-disabled and
        # its steps omit review/repair with review None in history.
        regenerated = client.post(
            f"/api/courses/{course_id}/build",
            json={"model": "test-model", "mode": "regenerate"},
        )
        assert regenerated.status_code == 200
        client.app.state.wait_for_build(course_id)
        history = client.get(f"/api/courses/{course_id}/builds").json()
        latest = history["runs"][0]
        assert latest["mode"] == "regenerate"
        assert latest["review"] is None
        progress = client.get(f"/api/courses/{course_id}").json()["build_progress"]
        assert [step["key"] for step in progress["steps"]] == ["notes", "quiz"]


def test_review_report_contract_and_build_report_default_none() -> None:
    """build_review_report aggregates outcomes; BuildReport review defaults to None."""
    course_topic = CourseTopic(
        id="topic_1",
        course_id="course_1",
        title="Ownership",
        summary="Summary",
        position=0,
        subtopics=(),
    )
    note = Note(
        topic_id="topic_1",
        summary="Summary text about ownership and memory.",
        key_points=("Ownership prevents double frees.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
    )
    outcome = review_topic(course_topic, note, [], _ReviewFakeLLM(review_status="passed"))
    report = build_review_report(
        mode="standard", reviewer_model="model-a", outcomes=[(course_topic, outcome)]
    )
    assert report["reviewed_topics"] == 1
    assert report["issues_found"] == 0
    assert report["unresolved_count"] == 0
    assert report["blocked_topics"] == []
    assert BuildReport(topics=0, notes=0, questions=0).review is None


def test_review_multi_target_url_like_issue_blocks_saves_draft_and_reports_targets(
    db: Database,
) -> None:
    """A multi-location issue repairs every target together, blocks, and keeps a draft."""
    course = CourseRepository(db).create("URL shortener capacity")
    _add_source(db, course.id)
    issue = _issue(
        "critical",
        issue_id="issue_365_tb",
        problem=(
            "Storage math says 365 TB in multiple locations; 365 billion records "
            "times 100 bytes is 36.5 TB."
        ),
        category="calculation_error",
    )
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=issue,
        multi_target=True,
        repair_text="36.5 TB of storage is required (corrected).",
        verify_verified=False,
    )
    drafts = ReviewDraftRepository(db)
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
        review_drafts=drafts,
    )
    builder.configure_review("standard")

    report = builder.build(course.id)

    topic = TopicRepository(db).course_topics(course.id)[0]
    # The first repair call carried all logical targets of the one issue.
    assert llm.repaired_target_labels
    assert len(llm.repaired_target_labels[0]) >= 2
    target_types = {label.split(":", 1)[0] for label in llm.repaired_target_labels[0]}
    assert "block" in target_types
    assert "key_point" in target_types
    # Blocked multi-target review is rolled back from published tables and
    # kept as a recoverable unpublished draft.
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.review is not None
    assert draft.review["status"] == "blocked"
    assert draft.review["issues"]
    saved_issue = draft.review["issues"][0]
    assert saved_issue["issue_id"] == "issue_365_tb"
    assert len(saved_issue["targets"]) >= 2
    assert report.review is not None
    assert report.review["blocked_topics"] == [topic.id]
    assert report.review["issues_found"] == 1
    assert report.review["issues_corrected"] == 0
    row = report.review["unresolved"][0]
    assert row["issue_id"] == "issue_365_tb"
    assert len(row["targets"]) >= 2
    assert any(target["type"] == "block" for target in row["targets"])
    assert any(target["type"] == "key_point" for target in row["targets"])
