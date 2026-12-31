"""Integration tests for recoverable review drafts and review retry flows.

Covers blocked/error builds saving unpublished drafts while rolling back the
published tables, retry promotion/preservation of manual or answered questions,
retry error handling, and the HTTP retry-review/list-drafts endpoints.
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import CourseBuilder
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.errors import TransientError, ValidationError
from course_generator.domain.models import Locator, Segment
from course_generator.settings_store import save_stored_llm
from course_generator.storage.db import Database
from course_generator.storage.repos.curation import CurationRepository
from course_generator.storage.repos.review_drafts import ReviewDraftRepository
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.integration.test_review_build import (
    REPAIRED_SUMMARY,
    TRANSCRIPT,
    _add_source,
    _issue,
    _ReviewFakeLLM,
)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway SQLite database."""
    database = Database(tmp_path / "review_drafts_flow.db")
    yield database
    database.close()


def _review_builder(
    db: Database, llm: _ReviewFakeLLM, *, mode: str = "standard"
) -> tuple[CourseBuilder, ReviewDraftRepository]:
    """Builder wired to the database, source repos, and review-draft repo."""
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
    if mode != "off":
        builder.configure_review(mode)
    return builder, drafts


def test_blocked_first_build_saves_draft_and_removes_published_content(db: Database) -> None:
    """A blocked first build keeps generated content only as an unpublished draft."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    attempted_summary = "Unpublished draft summary with a factual error about ownership."
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical factual error in the summary."),
        repair_text=REPAIRED_SUMMARY,
        verify_verified=False,
        summary_factory=lambda _call: attempted_summary,
    )
    builder, drafts = _review_builder(db, llm)

    report = builder.build(course.id)

    topic = TopicRepository(db).course_topics(course.id)[0]
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.course_id == course.id
    assert draft.note.topic_id == topic.id
    assert draft.note.summary == attempted_summary
    assert draft.questions
    assert draft.review is not None
    assert draft.review["mode"] == "standard"
    assert draft.review["status"] == "blocked"
    issues = draft.review["issues"]
    assert issues and issues[0]["issue_id"] == "issue_01"
    assert issues[0]["targets"]
    # Published tables stay empty and the topic is pending again.
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")
    assert any(
        f'review "{topic.title}": unresolved critical issue(s)' in failure
        for failure in report.failures
    )


def test_blocked_regenerate_preserves_previous_content_and_saves_new_draft(
    db: Database,
) -> None:
    """Blocked regeneration restores the previous published note/quiz and drafts the new attempt."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    notes = NotesRepository(db)
    questions = QuestionRepository(db)
    old_note = notes.get(topic.id)
    assert old_note is not None
    old_questions = [q for q in questions.list_for_course(course.id) if q.topic_id == topic.id]
    assert old_questions

    blocked_summary = "Regenerated draft summary attempt with an ownership error."
    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical factual error after regeneration."),
        verify_verified=False,
        summary_factory=lambda _call: blocked_summary,
    )
    review_builder, drafts = _review_builder(db, blocked_llm)

    report = review_builder.regenerate(course.id)

    restored_note = notes.get(topic.id)
    assert restored_note == old_note
    restored_questions = [q for q in questions.list_for_course(course.id) if q.topic_id == topic.id]
    assert {q.id for q in restored_questions} == {q.id for q in old_questions}
    assert {q.prompt: q.answer for q in restored_questions} == {
        q.prompt: q.answer for q in old_questions
    }
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.note.summary == blocked_summary
    assert draft.questions
    assert draft.review is not None
    assert draft.review["status"] == "blocked"
    assert any(
        f'review "{topic.title}": unresolved critical issue(s)' in failure
        for failure in report.failures
    )
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def test_retry_review_topic_promotes_draft_and_preserves_manual_and_answered_questions(
    db: Database,
) -> None:
    """Retry promotes reviewed draft content, deletes the draft, clears pending, keeps curation."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    questions = QuestionRepository(db)
    old_questions = [q for q in questions.list_for_course(course.id) if q.topic_id == topic.id]
    assert len(old_questions) >= 2
    manual_target = old_questions[0]
    answered_target = old_questions[1]
    curation = CurationRepository(db)
    manual_question = curation.update_question(
        manual_target.id,
        prompt="My manually edited question about ownership and memory?",
        flagged=True,
    )
    assert manual_question.edited_at is not None
    questions.record_answer(answered_target.id, True)

    blocked_summary = "Regenerated draft summary saved for review retry."
    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical error in regenerated draft."),
        verify_verified=False,
        summary_factory=lambda _call: blocked_summary,
    )
    review_builder, drafts = _review_builder(db, blocked_llm)
    review_builder.regenerate(course.id)
    blocked_draft = drafts.get(topic.id)
    assert blocked_draft is not None
    assert blocked_draft.note.summary == blocked_summary

    repaired_summary = "Retry-reviewed summary about ownership and borrowing."
    retry_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue(
            "major",
            issue_id="issue_retry",
            problem="Summary needs a clearer statement.",
        ),
        repair_text=repaired_summary,
        verify_verified=True,
    )
    retry_builder, retry_drafts = _review_builder(db, retry_llm)

    result = retry_builder.retry_review_topic(course.id, topic.id)

    assert result["ok"] is True
    assert result["blocked"] is False
    assert result["topic_id"] == topic.id
    assert result["issues_found"] == 1
    assert result["issues_corrected"] == 1
    assert result["unresolved"] == []
    assert result["note"].summary == repaired_summary
    assert result["questions"]
    # Published note/questions reflect the promoted reviewed content.
    published_note = NotesRepository(db).get(topic.id)
    assert published_note is not None
    assert published_note.summary == repaired_summary
    published = questions.list_for_course(course.id)
    published_ids = {q.id for q in published}
    assert manual_target.id in published_ids
    assert answered_target.id in published_ids
    assert {q.id for q in result["questions"]}.issubset(published_ids)
    stored_manual = questions.get(manual_target.id)
    assert stored_manual.prompt == "My manually edited question about ownership and memory?"
    assert stored_manual.flagged is True
    assert stored_manual.edited_at is not None
    assert questions.mastery_for_course(course.id)[answered_target.id] == (True, 1)
    # Draft removed, pending work cleared.
    assert retry_drafts.get(topic.id) is None
    topics = TopicRepository(db)
    assert topic.id not in topics.pending_topic_ids(course.id, "notes")
    assert topic.id not in topics.pending_topic_ids(course.id, "quiz")


def test_retry_review_topic_keeps_manual_note_and_draft_untouched(db: Database) -> None:
    """A manual note edit after a blocked draft prevents retry promotion."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical error in regenerated draft."),
        verify_verified=False,
        summary_factory=lambda _call: "Blocked draft summary before manual edit.",
    )
    review_builder, drafts = _review_builder(db, blocked_llm)
    review_builder.regenerate(course.id)
    draft = drafts.get(topic.id)
    assert draft is not None

    notes = NotesRepository(db)
    published = notes.get(topic.id)
    assert published is not None
    manual = replace(published, summary="Learner manually rewrote this summary.")
    notes.save_manual(manual)

    retry_llm = _ReviewFakeLLM()
    retry_builder, retry_drafts = _review_builder(db, retry_llm)
    result = retry_builder.retry_review_topic(course.id, topic.id)

    assert result["ok"] is False
    assert result["blocked"] is False
    assert "manually edited" in result["error"]
    assert notes.get(topic.id).summary == "Learner manually rewrote this summary."
    assert retry_llm.review_calls == 0
    assert retry_drafts.get(topic.id) is not None


def test_retry_review_topic_passes_protected_question_ids(db: Database) -> None:
    """Answered/edited questions are protected from review repair during retry."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    questions_repo = QuestionRepository(db)
    old_questions = [
        question
        for question in questions_repo.list_for_course(course.id)
        if question.topic_id == topic.id
    ]
    answered = old_questions[0]
    questions_repo.record_answer(answered.id, True)

    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical error in regenerated draft."),
        verify_verified=False,
        summary_factory=lambda _call: "Blocked draft summary for protected question retry.",
    )
    review_builder, drafts = _review_builder(db, blocked_llm)
    review_builder.regenerate(course.id)
    draft = drafts.get(topic.id)
    assert draft is not None
    assert answered.id in {question.id for question in draft.questions}

    retry_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue(
            "major",
            issue_id="protected_q",
            targets=[{"type": "question", "id": answered.id}],
            category="quiz_correctness",
            problem="Clarify the answered question.",
        ),
        verify_verified=True,
    )
    retry_builder, retry_drafts = _review_builder(db, retry_llm)
    result = retry_builder.retry_review_topic(course.id, topic.id)

    assert result["ok"] is True
    assert result["blocked"] is False
    assert retry_llm.repair_calls == 0
    assert result["issues_corrected"] == 0
    assert len(result["unresolved"]) == 1
    assert "manual edit preserved" in result["unresolved"][0]["suggested_action"].lower()
    stored = questions_repo.get(answered.id)
    assert stored == answered
    assert questions_repo.mastery_for_course(course.id)[answered.id] == (True, 1)
    assert retry_drafts.get(topic.id) is None


def test_retry_blocked_updates_draft_and_keeps_published_untouched(db: Database) -> None:
    """A still-blocked retry refreshes draft metadata without touching published content."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    notes = NotesRepository(db)
    questions = QuestionRepository(db)
    old_note = notes.get(topic.id)
    assert old_note is not None
    old_ids = {q.id for q in questions.list_for_course(course.id) if q.topic_id == topic.id}

    blocked_summary = "Regenerated draft summary that stays blocked."
    blocked_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical error in regenerated draft."),
        verify_verified=False,
        summary_factory=lambda _call: blocked_summary,
    )
    review_builder, drafts = _review_builder(db, blocked_llm)
    review_builder.regenerate(course.id)
    first_draft = drafts.get(topic.id)
    assert first_draft is not None
    time.sleep(0.01)

    retry_llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue(
            "critical",
            issue_id="issue_still_blocked",
            problem="Still incorrect after retry.",
        ),
        repair_text="Attempted fix.",
        verify_verified=False,
    )
    retry_builder, retry_drafts = _review_builder(db, retry_llm)

    result = retry_builder.retry_review_topic(course.id, topic.id)

    assert result["ok"] is False
    assert result["blocked"] is True
    assert result["topic_id"] == topic.id
    assert result["unresolved"]
    assert result["unresolved"][0]["issue_id"] == "issue_still_blocked"
    assert result["unresolved"][0]["targets"]
    # Published previous content stayed untouched.
    assert notes.get(topic.id) == old_note
    assert {q.id for q in questions.list_for_course(course.id)} == old_ids
    # Draft updated with the blocked retry metadata and preserved content.
    updated = retry_drafts.get(topic.id)
    assert updated is not None
    assert updated.created_at == first_draft.created_at
    assert updated.updated_at > first_draft.updated_at
    assert updated.note.summary == blocked_summary
    assert updated.review is not None
    assert updated.review["status"] == "blocked"
    issues = updated.review["issues"]
    assert issues[0]["issue_id"] == "issue_still_blocked"
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def test_retry_review_topic_error_keeps_draft_and_reports_error(db: Database) -> None:
    """A review API failure during retry keeps the draft with error metadata."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", problem="Critical factual error."),
        verify_verified=False,
        summary_factory=lambda _call: "Draft summary waiting for retry.",
    )
    builder, drafts = _review_builder(db, llm)
    builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    draft_before = drafts.get(topic.id)
    assert draft_before is not None

    failing_llm = _ReviewFakeLLM(review_error=TransientError("review API timed out"))
    retry_builder, retry_drafts = _review_builder(db, failing_llm)

    result = retry_builder.retry_review_topic(course.id, topic.id)

    assert result["ok"] is False
    assert result["blocked"] is False
    assert result["topic_id"] == topic.id
    assert "review API timed out" in result["error"]
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    kept = retry_drafts.get(topic.id)
    assert kept is not None
    assert kept.note.summary == draft_before.note.summary
    assert kept.review is not None
    assert kept.review["status"] == "error"
    assert "review API timed out" in kept.review["error"]
    assert kept.review["issues"] == []


def test_review_worker_error_saves_draft_and_removes_unverified_first_build_content(
    db: Database,
) -> None:
    """A per-topic review failure never publishes unverified generated content."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    attempted_summary = "Unverified generated summary before reviewer error."
    llm = _ReviewFakeLLM(
        review_error=ValidationError("reviewer schema validation failed"),
        summary_factory=lambda _call: attempted_summary,
    )
    builder, drafts = _review_builder(db, llm)

    report = builder.build(course.id)

    topic = TopicRepository(db).course_topics(course.id)[0]
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.note.summary == attempted_summary
    assert draft.questions
    assert draft.review is not None
    assert draft.review["status"] == "error"
    assert "reviewer schema validation failed" in draft.review["error"]
    assert draft.review["issues"] == []
    assert any(
        f'review "{topic.title}": reviewer schema validation failed' in failure
        for failure in report.failures
    )
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def test_reviewed_output_validation_failure_saves_draft_and_rolls_back(db: Database) -> None:
    """An invalid reviewed note is kept as a draft, not published."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    invalid_summary = "placeholder_summary"
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("major", problem="Summary needs correction."),
        repair_text=invalid_summary,
        verify_verified=True,
    )
    builder, drafts = _review_builder(db, llm)

    report = builder.build(course.id)

    topic = TopicRepository(db).course_topics(course.id)[0]
    assert NotesRepository(db).get(topic.id) is None
    assert QuestionRepository(db).list_for_course(course.id) == []
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.note.summary == invalid_summary
    assert draft.questions
    assert draft.review is not None
    assert draft.review["status"] == "error"
    assert draft.review["error"]
    assert draft.review["issues"] == []
    assert any(f'review "{topic.title}":' in failure for failure in report.failures)
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def test_regenerate_review_worker_error_restores_previous_content_and_saves_draft(
    db: Database,
) -> None:
    """A review failure during regeneration rolls back to previous published content."""
    course = CourseRepository(db).create("Rust ownership")
    _add_source(db, course.id)
    first_builder, _ = _review_builder(db, _ReviewFakeLLM(), mode="off")
    first_builder.build(course.id)
    topic = TopicRepository(db).course_topics(course.id)[0]
    notes = NotesRepository(db)
    questions = QuestionRepository(db)
    old_note = notes.get(topic.id)
    assert old_note is not None
    old_ids = {q.id for q in questions.list_for_course(course.id) if q.topic_id == topic.id}

    attempted_summary = "Regenerated unverified summary on review API failure."
    error_llm = _ReviewFakeLLM(
        review_error=TransientError("reviewer gateway timeout"),
        summary_factory=lambda _call: attempted_summary,
    )
    review_builder, drafts = _review_builder(db, error_llm)

    report = review_builder.regenerate(course.id)

    assert notes.get(topic.id) == old_note
    assert {q.id for q in questions.list_for_course(course.id)} == old_ids
    draft = drafts.get(topic.id)
    assert draft is not None
    assert draft.note.summary == attempted_summary
    assert draft.review is not None
    assert draft.review["status"] == "error"
    assert "reviewer gateway timeout" in draft.review["error"]
    assert any(
        f'review "{topic.title}": reviewer gateway timeout' in failure
        for failure in report.failures
    )
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "notes")
    assert topic.id in TopicRepository(db).pending_topic_ids(course.id, "quiz")


def _add_api_source(client: TestClient, course_id: str) -> None:
    """Register one transcript-backed video source directly in the test app."""
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Ownership lesson", "video:api-draft"
    )
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{source.id}",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=TRANSCRIPT,
                locator=Locator(start_s=0.0, end_s=120.0),
            )
        ],
    )


def test_api_retry_review_route_promotes_draft_and_handles_errors(tmp_path: Path) -> None:
    """HTTP retry endpoint re-reviews a draft, serializes content, and maps errors."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api_retry.db",
        workers_enabled=False,
    )
    attempted_summary = "Draft summary saved by API build with critical issue."
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue(
            "critical",
            issue_id="issue_api_block",
            problem="API blocked critical issue.",
        ),
        verify_verified=False,
        summary_factory=lambda _call: attempted_summary,
    )
    app = create_app(settings, llm=llm)
    with TestClient(app) as client:
        created = client.post("/api/courses", json={"title": "API review drafts"})
        assert created.status_code == 201
        course_id = created.json()["id"]
        _add_api_source(client, course_id)
        started = client.post(
            f"/api/courses/{course_id}/build",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert started.status_code == 200
        client.app.state.wait_for_build(course_id)

        topic = TopicRepository(client.app.state.db).course_topics(course_id)[0]
        drafts_response = client.get(f"/api/courses/{course_id}/review-drafts")
        assert drafts_response.status_code == 200
        drafts = drafts_response.json()["drafts"]
        assert len(drafts) == 1
        assert drafts[0]["topic_id"] == topic.id
        assert drafts[0]["status"] == "blocked"
        assert drafts[0]["review"]["issues"][0]["issue_id"] == "issue_api_block"
        assert NotesRepository(client.app.state.db).get(topic.id) is None

        # Disabled review and invalid config return 400 without losing the draft.
        disabled = client.post(
            f"/api/courses/{course_id}/topics/{topic.id}/retry-review",
            json={"model": "test-model"},
        )
        assert disabled.status_code == 400
        assert disabled.json()["detail"] == "content review is disabled"
        invalid_mode = client.post(
            f"/api/courses/{course_id}/topics/{topic.id}/retry-review",
            json={"model": "test-model", "review_mode": "bogus"},
        )
        assert invalid_mode.status_code == 400
        assert client.app.state.review_drafts.get(topic.id) is not None

        repaired_summary = "API retry repaired summary about ownership and borrowing."
        llm.issue = _issue(
            "major",
            issue_id="issue_api_retry",
            problem="Summary needs polish.",
        )
        llm.repair_text = repaired_summary
        llm.verify_verified = True
        retried = client.post(
            f"/api/courses/{course_id}/topics/{topic.id}/retry-review",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert retried.status_code == 200
        body = retried.json()
        assert body["ok"] is True
        assert body["blocked"] is False
        assert body["topic_id"] == topic.id
        assert body["issues_found"] == 1
        assert body["issues_corrected"] == 1
        assert body["unresolved"] == []
        assert body["note"]["summary"] == repaired_summary
        assert body["questions"]
        assert body["questions"][0]["id"]
        published = NotesRepository(client.app.state.db).get(topic.id)
        assert published is not None
        assert published.summary == repaired_summary
        assert client.app.state.review_drafts.get(topic.id) is None
        assert client.get(f"/api/courses/{course_id}/review-drafts").json()["drafts"] == []
        assert topic.id not in TopicRepository(client.app.state.db).pending_topic_ids(
            course_id, "notes"
        )
        assert topic.id not in TopicRepository(client.app.state.db).pending_topic_ids(
            course_id, "quiz"
        )

        # Unknown course/topic and a valid topic without a draft return 404.
        missing_course = client.post(
            "/api/courses/c_missing/topics/topic_missing/retry-review",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert missing_course.status_code == 404
        missing_topic = client.post(
            f"/api/courses/{course_id}/topics/topic_missing/retry-review",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert missing_topic.status_code == 404
        no_draft = client.post(
            f"/api/courses/{course_id}/topics/{topic.id}/retry-review",
            json={"model": "test-model", "review_mode": "standard"},
        )
        assert no_draft.status_code == 404
        assert "review draft not found" in no_draft.json()["detail"]


def test_api_retry_review_route_uses_stored_model_and_review_mode_without_body(
    tmp_path: Path,
) -> None:
    """Retry route resolves model and review mode from stored settings when body is omitted."""
    save_stored_llm(
        tmp_path,
        api_key=None,
        model="stored-model",
        review_mode="standard",
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api_retry_stored.db",
        workers_enabled=False,
    )
    llm = _ReviewFakeLLM(
        review_status="needs_repair",
        issue=_issue("critical", issue_id="issue_stored_block", problem="Blocked."),
        verify_verified=False,
        summary_factory=lambda _call: "Stored-settings draft summary with error.",
    )
    app = create_app(settings, llm=llm)
    with TestClient(app) as client:
        created = client.post("/api/courses", json={"title": "Stored review settings"})
        course_id = created.json()["id"]
        _add_api_source(client, course_id)
        started = client.post(
            f"/api/courses/{course_id}/build",
            json={"model": "stored-model"},
        )
        assert started.status_code == 200
        client.app.state.wait_for_build(course_id)
        topic = TopicRepository(client.app.state.db).course_topics(course_id)[0]
        assert client.app.state.review_drafts.get(topic.id) is not None

        llm.issue = _issue("major", issue_id="issue_stored_retry", problem="Polish.")
        llm.repair_text = "Stored-settings retry repaired summary about ownership and borrowing."
        llm.verify_verified = True
        retried = client.post(f"/api/courses/{course_id}/topics/{topic.id}/retry-review")
        assert retried.status_code == 200
        body = retried.json()
        assert body["ok"] is True
        assert body["note"]["summary"] == llm.repair_text
        assert client.app.state.review_drafts.get(topic.id) is None
