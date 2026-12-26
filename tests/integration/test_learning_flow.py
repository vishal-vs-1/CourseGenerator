"""Integration tests for progress, practice modes, drafts, references, and backup restore."""

import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import (
    JobState,
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    Locator,
    Note,
    NoteExample,
    NoteSection,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.pipeline.pdf_processing import PdfProcessor
from course_generator.pipeline.worker import Worker
from course_generator.sources.pdf import PdfPage
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from course_generator.web.progress import COURSE_LEARNING_STAT_FIELDS
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with an isolated database and no background workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as test_client:
        yield test_client


def make_course(client: TestClient, title: str = "Rust") -> str:
    """Create a course through the API and return its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def add_topic_with_questions(
    client: TestClient, course_id: str, count: int = 10, title: str = "Ownership"
) -> tuple[str, list[str]]:
    """Create one merged topic with ``count`` MCQ questions (answer 'a')."""
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, title, "How ownership works.")
    question_ids: list[str] = []
    questions = []
    for index in range(count):
        qid = f"q_{title.lower()}_{index}"
        question_ids.append(qid)
        questions.append(
            Question(
                id=qid,
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt=f"What is {title} fact {index}?",
                options=("a", "b", "c"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        )
    QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    return topic_id, question_ids


def submit_answers(client: TestClient, session_id: str, answers: dict[str, str]) -> dict[str, Any]:
    """Submit answers for a session."""
    response = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
    assert response.status_code == 200
    return response.json()


def test_opening_topic_records_views_without_starting_course(client: TestClient) -> None:
    """Opening topics records first/last views without making the course started."""
    course_id = make_course(client)
    first_topic, _first_questions = add_topic_with_questions(client, course_id, 3, "Ownership")
    second_topic, _second_questions = add_topic_with_questions(client, course_id, 3, "Borrowing")
    other_course = make_course(client, "Go")
    other_topic, _ = add_topic_with_questions(client, other_course, 1, "Goroutines")

    before = client.get(f"/api/courses/{course_id}/progress").json()
    assert before["status"] == "not_started"
    assert before["topics"][0]["status"] == "not_started"
    assert before["topics"][0]["reading_status"] == "not_started"

    viewed = client.post(f"/api/courses/{course_id}/topics/{first_topic}/view")
    assert viewed.status_code == 200
    assert viewed.json() == {"ok": True, "topic_id": first_topic}
    assert client.post(f"/api/courses/{course_id}/topics/{first_topic}/view").status_code == 200
    assert client.post(f"/api/courses/{other_course}/topics/{first_topic}/view").status_code == 404
    assert client.post(f"/api/courses/{course_id}/topics/missing/view").status_code == 404

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    # Mere opening is a reading state, not course progress.
    assert progress["status"] == "not_started"
    assert progress["completed_topics"] == 0
    assert progress["read_topics"] == 0
    assert progress["questions_seen"] == 0
    assert progress["questions_mastered"] == 0
    assert progress["accuracy_pct"] is None
    topics = {item["id"]: item for item in progress["topics"]}
    first = topics[first_topic]
    assert first["status"] == "not_started"
    assert first["reading_status"] == "reading"
    assert first["first_viewed_at"] is not None
    assert first["last_viewed_at"] >= first["first_viewed_at"]
    assert first["accuracy"] is None
    assert first["answered"] == 0
    assert topics[second_topic]["status"] == "not_started"
    assert topics[second_topic]["reading_status"] == "not_started"

    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["status"] == "not_started"
    assert detail["topics"][0]["reading_status"] == "reading"
    summary = client.get("/api/courses").json()["courses"]
    by_id = {item["id"]: item for item in summary}
    assert by_id[course_id]["status"] == "not_started"
    assert by_id[other_course]["status"] == "not_started"

    # Viewing another course's topic keeps that course not started as well.
    assert client.post(f"/api/courses/{other_course}/topics/{other_topic}/view").status_code == 200
    other_progress = client.get(f"/api/courses/{other_course}/progress").json()
    assert other_progress["status"] == "not_started"
    assert other_progress["topics"][0]["reading_status"] == "reading"

    # Deleting a course cascades its topic_views rows via the schema FK.
    assert client.delete(f"/api/courses/{course_id}").status_code == 200
    remaining = client.app.state.db.query("SELECT topic_id FROM topic_views")
    assert {row["topic_id"] for row in remaining} == {other_topic}


def test_progress_marks_started_and_complete_at_hundred_percent(client: TestClient) -> None:
    """Course/topic progress is Started until every question is 100% mastered."""
    course_id = make_course(client)
    topic_id, question_ids = add_topic_with_questions(client, course_id, 10)

    initial = client.get(f"/api/courses/{course_id}/progress").json()
    assert initial["status"] == "not_started"
    assert initial["completed_topics"] == 0
    assert initial["best_score"] is None
    assert initial["full_quiz_best_score"] is None
    assert initial["full_quiz_latest_score"] is None
    assert initial["full_quiz_count"] == 0
    assert initial["mixed_sample_count"] == 0
    assert initial["question_count"] == 10
    assert initial["questions_mastered"] == 0
    assert initial["questions_seen"] == 0
    assert initial["questions_missed"] == 0
    assert initial["mastery_pct"] == 0
    assert initial["sessions_submitted"] == 0
    assert initial["has_draft_session"] is False
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["status"] == "not_started"
    assert detail["topics"][0]["status"] == "not_started"
    assert detail["topics"][0]["accuracy"] is None
    assert detail["topics"][0]["answered"] == 0
    assert detail["topics"][0]["total"] == 10
    assert detail["topics"][0]["mastered"] == 0
    assert detail["topics"][0]["missed"] == 0
    assert detail["topics"][0]["topic_quiz_best_score"] is None
    assert detail["topics"][0]["topic_quiz_count"] == 0

    # Selecting the only course topic covers every topic, so it is normalized
    # to a whole-course session (a full quiz on this single-topic course).
    first = client.post(f"/api/courses/{course_id}/session", json={"topic_ids": [topic_id]})
    assert first.status_code == 201
    first_answers = {qid: ("a" if index < 8 else "b") for index, qid in enumerate(question_ids)}
    submit_answers(client, first.json()["session_id"], first_answers)

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["status"] == "started"
    assert progress["completed_topics"] == 0
    assert progress["best_score"] == 80
    assert progress["full_quiz_best_score"] == 80
    assert progress["full_quiz_latest_score"] == 80
    assert progress["full_quiz_count"] == 1
    assert progress["mixed_sample_count"] == 0
    assert progress["question_count"] == 10
    assert progress["questions_mastered"] == 8
    assert progress["questions_seen"] == 10
    assert progress["questions_missed"] == 2
    assert progress["mastery_pct"] == 80
    assert progress["sessions_submitted"] == 1
    assert progress["sessions"][0]["score"] == 80
    assert progress["sessions"][0]["scope_kind"] == "full_course"
    assert progress["sessions"][0]["scope_label"] == "Full course"
    assert progress["sessions"][0]["topic_ids"] == []
    assert progress["sessions"][0]["mode"] == "all"
    assert progress["topics"][0]["status"] == "started"
    assert progress["topics"][0]["accuracy"] == 80
    assert progress["topics"][0]["answered"] == 10
    assert progress["topics"][0]["mastered"] == 8
    assert progress["topics"][0]["missed"] == 2
    # Full-course sessions never count as single-topic topic quiz scores.
    assert progress["topics"][0]["topic_quiz_best_score"] is None
    assert progress["topics"][0]["topic_quiz_latest_score"] is None
    assert progress["topics"][0]["topic_quiz_count"] == 0

    second = client.post(f"/api/courses/{course_id}/session", json={"topic_ids": [topic_id]})
    assert second.status_code == 201
    second_answers = {qid: ("a" if index < 9 else "b") for index, qid in enumerate(question_ids)}
    submit_answers(client, second.json()["session_id"], second_answers)

    # 9/10 (90%) is still in progress: completion requires every question mastered.
    almost = client.get(f"/api/courses/{course_id}/progress").json()
    assert almost["status"] == "started"
    assert almost["completed_topics"] == 0
    assert almost["best_score"] == 90
    assert almost["full_quiz_best_score"] == 90
    assert almost["full_quiz_latest_score"] == 90
    assert almost["full_quiz_count"] == 2
    assert almost["questions_mastered"] == 9
    assert almost["questions_missed"] == 1
    assert almost["mastery_pct"] == 90
    assert almost["sessions_submitted"] == 2
    assert almost["topics"][0]["status"] == "started"
    # Attempt accuracy: (8 + 9) correct out of 20 submitted attempts = 85%.
    assert almost["topics"][0]["accuracy"] == 85
    assert almost["topics"][0]["missed"] == 1

    third = client.post(f"/api/courses/{course_id}/session", json={"topic_ids": [topic_id]})
    assert third.status_code == 201
    third_answers = {qid: "a" for qid in question_ids}
    submit_answers(client, third.json()["session_id"], third_answers)

    done = client.get(f"/api/courses/{course_id}/progress").json()
    # Quiz mastery alone does not mark reading complete; status stays in progress.
    assert done["status"] == "started"
    assert done["completed_topics"] == 0
    assert done["read_topics"] == 0
    assert done["best_score"] == 100
    assert done["full_quiz_best_score"] == 100
    assert done["full_quiz_latest_score"] == 100
    assert done["full_quiz_count"] == 3
    assert done["questions_mastered"] == 10
    assert done["questions_missed"] == 0
    assert done["mastery_pct"] == 100
    # Attempt accuracy: (8 + 9 + 10) correct out of 30 submitted attempts = 90%.
    assert done["accuracy_pct"] == 90
    assert done["coverage_pct"] == 100
    assert done["sessions_submitted"] == 3
    assert done["topics"][0]["status"] == "started"
    assert done["topics"][0]["accuracy"] == 90
    assert done["topics"][0]["missed"] == 0
    assert done["topics"][0]["read"] is False

    marked = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/complete",
        json={"completed": True},
    )
    assert marked.status_code == 200
    complete = client.get(f"/api/courses/{course_id}/progress").json()
    assert complete["status"] == "complete"
    assert complete["completed_topics"] == 1
    assert complete["read_topics"] == 1
    assert complete["reading_pct"] == 100
    assert complete["topics"][0]["status"] == "complete"
    assert complete["topics"][0]["reading_status"] == "read"
    assert complete["topics"][0]["accuracy"] == 90

    summary = client.get("/api/courses").json()["courses"][0]
    assert summary["status"] == "complete"
    assert summary["completed_topics"] == 1
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["status"] == "complete"
    assert {key: summary[key] for key in COURSE_LEARNING_STAT_FIELDS} == {
        key: detail[key] for key in COURSE_LEARNING_STAT_FIELDS
    }


def test_quiz_counts_and_session_modes_missed_unseen_and_retry(client: TestClient) -> None:
    """Missed/unseen counts, mode filtering, and explicit retry question ids work."""
    course_id = make_course(client)
    topic_id, question_ids = add_topic_with_questions(client, course_id, 3)
    quiz = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz["counts"] == {"all": 3, "unseen": 3, "missed": 0}
    assert quiz["topic_counts"][topic_id] == {"questions": 3, "unseen": 3, "missed": 0}

    first = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": [question_ids[0]]}
    )
    assert first.status_code == 201
    fetched = client.get(f"/api/sessions/{first.json()['session_id']}").json()
    assert [item["question"]["id"] for item in fetched["items"]] == [question_ids[0]]
    submit_answers(client, first.json()["session_id"], {question_ids[0]: "b"})

    quiz = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz["counts"] == {"all": 3, "unseen": 2, "missed": 1}
    assert quiz["topic_counts"][topic_id] == {"questions": 3, "unseen": 2, "missed": 1}

    missed = client.post(f"/api/courses/{course_id}/session", json={"mode": "missed"})
    assert missed.status_code == 201
    missed_items = client.get(f"/api/sessions/{missed.json()['session_id']}").json()["items"]
    assert {item["question"]["id"] for item in missed_items} == {question_ids[0]}

    unseen = client.post(f"/api/courses/{course_id}/session", json={"mode": "unseen"})
    assert unseen.status_code == 201
    unseen_items = client.get(f"/api/sessions/{unseen.json()['session_id']}").json()["items"]
    assert {item["question"]["id"] for item in unseen_items} == set(question_ids[1:])

    retry = client.post(
        f"/api/courses/{course_id}/session",
        json={"question_ids": question_ids[:2]},
    )
    assert retry.status_code == 201
    retry_items = client.get(f"/api/sessions/{retry.json()['session_id']}").json()["items"]
    assert {item["question"]["id"] for item in retry_items} == set(question_ids[:2])

    bad = client.post(f"/api/courses/{course_id}/session", json={"question_ids": ["q_missing"]})
    assert bad.status_code == 400
    assert "requested questions" in bad.json()["detail"]


def test_correcting_missed_question_clears_missed_pool_and_counts(client: TestClient) -> None:
    """Latest-attempt mastery: answering a missed question right clears it."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 3)

    first = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": [question_ids[0]]}
    )
    assert first.status_code == 201
    submit_answers(client, first.json()["session_id"], {question_ids[0]: "b"})

    quiz = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz["counts"] == {"all": 3, "unseen": 2, "missed": 1}

    retry = client.post(f"/api/courses/{course_id}/session", json={"mode": "missed"})
    assert retry.status_code == 201
    retry_id = retry.json()["session_id"]
    retry_items = client.get(f"/api/sessions/{retry_id}").json()["items"]
    assert [item["question"]["id"] for item in retry_items] == [question_ids[0]]

    submit_answers(client, retry_id, {question_ids[0]: "a"})

    quiz = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz["counts"] == {"all": 3, "unseen": 2, "missed": 0}
    assert quiz["topic_counts"][_topic_id] == {"questions": 3, "unseen": 2, "missed": 0}
    empty_missed = client.post(f"/api/courses/{course_id}/session", json={"mode": "missed"})
    assert empty_missed.status_code == 400
    assert "no missed questions" in empty_missed.json()["detail"]

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["questions_mastered"] == 1
    assert progress["questions_seen"] == 1
    assert progress["questions_missed"] == 0
    assert progress["mastery_pct"] == 33
    scopes = {(item["scope_kind"], item["scope_label"]) for item in progress["sessions"]}
    assert scopes == {("retry", "Retry missed"), ("missed", "Missed practice")}


def test_session_draft_is_saved_restored_and_shown_in_history(client: TestClient) -> None:
    """In-progress answers persist for resume and clear once submitted."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 2)
    created = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": [question_ids[0]]}
    )
    assert created.status_code == 201
    session_id = created.json()["session_id"]

    saved = client.post(
        f"/api/sessions/{session_id}/draft", json={"answers": {question_ids[0]: "a"}}
    )
    assert saved.status_code == 200
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["draft_answers"] == {question_ids[0]: "a"}
    assert fetched["submitted"] is False

    results_before = client.get(f"/api/sessions/{session_id}/results").json()
    assert results_before == {"results": [], "submitted": False}

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert len(progress["sessions"]) == 1
    assert progress["sessions"][0]["submitted"] is False
    assert progress["sessions"][0]["answered"] == 1
    assert progress["sessions"][0]["score"] is None
    assert progress["sessions"][0]["has_draft"] is True

    submit_answers(client, session_id, {question_ids[0]: "a"})
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["draft_answers"] == {}
    assert fetched["submitted"] is True
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["sessions"][0]["submitted"] is True
    assert progress["sessions"][0]["score"] == 100

    # Saving a draft after submission is ignored.
    client.post(f"/api/sessions/{session_id}/draft", json={"answers": {question_ids[0]: "b"}})
    assert client.get(f"/api/sessions/{session_id}").json()["draft_answers"] == {}


def test_resubmitting_results_is_idempotent(client: TestClient) -> None:
    """Submitting a session twice never double-counts question stats."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 2)
    created = client.post(f"/api/courses/{course_id}/session", json={"question_ids": question_ids})
    session_id = created.json()["session_id"]
    first = submit_answers(client, session_id, {question_ids[0]: "a", question_ids[1]: "b"})
    db = client.app.state.db
    stats_before = {
        row["question_id"]: dict(row) for row in db.query("SELECT * FROM question_stats")
    }
    assert {qid: stats_before[qid]["times_seen"] for qid in question_ids} == {
        question_ids[0]: 1,
        question_ids[1]: 1,
    }

    second = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {question_ids[0]: "b", question_ids[1]: "a"}},
    )

    assert second.status_code == 200
    assert second.json() == first
    stats_after = {
        row["question_id"]: dict(row) for row in db.query("SELECT * FROM question_stats")
    }
    assert stats_after == stats_before
    stored = client.get(f"/api/sessions/{session_id}").json()
    assert stored["submitted"] is True
    assert stored["draft_answers"] == {}


def test_legacy_submitted_session_ignores_draft_writes(client: TestClient) -> None:
    """A legacy row with answers but NULL submitted_at cannot accept drafts."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 1)
    created = client.post(f"/api/courses/{course_id}/session", json={"question_ids": question_ids})
    session_id = created.json()["session_id"]
    db = client.app.state.db
    legacy_answers = '{"' + question_ids[0] + '": "a"}'
    db.execute(
        "UPDATE quiz_sessions SET answers_json = ?, submitted_at = NULL WHERE id = ?",
        (legacy_answers, session_id),
    )

    saved = client.post(
        f"/api/sessions/{session_id}/draft", json={"answers": {question_ids[0]: "b"}}
    )

    assert saved.status_code == 200
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["submitted"] is True
    assert fetched["draft_answers"] == {}


def test_course_list_summary_matches_detail_and_reuses_status_data(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Dashboard summaries match detail values without duplicate status queries."""
    course_id = make_course(client, "Summary course")
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 2)
    created = client.post(f"/api/courses/{course_id}/session", json={"question_ids": question_ids})
    submit_answers(
        client,
        created.json()["session_id"],
        {question_ids[0]: "a", question_ids[1]: "a"},
    )
    counts = {"topics": 0, "questions": 0}
    topics_repo = client.app.state.course_topics
    questions_repo = client.app.state.questions
    original_topics = topics_repo.course_topics
    original_questions = questions_repo.list_for_course

    def counted_topics(cid: str) -> Any:
        counts["topics"] += 1
        return original_topics(cid)

    def counted_questions(cid: str) -> Any:
        counts["questions"] += 1
        return original_questions(cid)

    monkeypatch.setattr(topics_repo, "course_topics", counted_topics)
    monkeypatch.setattr(questions_repo, "list_for_course", counted_questions)

    detail = client.get(f"/api/courses/{course_id}").json()
    # One status derivation (topics once; generation freshness adds one
    # question-list read for prompt staleness).
    assert counts["topics"] == 1
    assert counts["questions"] <= 2

    counts["topics"] = 0
    counts["questions"] = 0
    listing = client.get("/api/courses").json()["courses"]
    summary = next(course for course in listing if course["id"] == course_id)
    assert counts["topics"] == 1
    assert counts["questions"] == 1
    assert summary["topic_count"] == detail["topic_count"]
    assert summary["status"] == detail["status"]
    assert summary["completed_topics"] == detail["completed_topics"]
    assert summary["best_score"] == detail["best_score"]
    assert {key: summary[key] for key in COURSE_LEARNING_STAT_FIELDS} == {
        key: detail[key] for key in COURSE_LEARNING_STAT_FIELDS
    }
    # The only session was an explicit retry scope, never a full quiz.
    assert detail["best_score"] is None
    assert detail["full_quiz_best_score"] is None
    assert detail["full_quiz_count"] == 0
    assert detail["mixed_sample_count"] == 0
    assert detail["questions_mastered"] == 2
    assert detail["questions_seen"] == 2
    assert detail["questions_missed"] == 0
    assert detail["mastery_pct"] == 100
    assert detail["sessions_submitted"] == 1
    assert detail["has_draft_session"] is False


def test_course_detail_loads_course_notes_once(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Course detail reuses loaded notes for note ids, read time, and generation."""
    course_id = make_course(client, "Notes count")
    topic_id, _question_ids = add_topic_with_questions(client, course_id, 2)
    NotesRepository(client.app.state.db).upsert(
        Note(
            topic_id=topic_id,
            summary="word " * 20,
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
        )
    )
    counts = {"notes": 0}
    original_notes = NotesRepository.list_for_course

    def counted_notes(repo: Any, cid: str) -> Any:
        counts["notes"] += 1
        return original_notes(repo, cid)

    monkeypatch.setattr(NotesRepository, "list_for_course", counted_notes)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert counts["notes"] == 1
    assert detail["generation"]["notes_total"] == 1
    assert detail["remaining_read_minutes"] >= 1


def test_build_model_override_does_not_leak_into_explain_requests(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A background build override never changes the model used by /explain."""
    from course_generator.settings_store import save_stored_llm
    from tests.support.stub_llm import StubLLM

    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    save_stored_llm(tmp_path, "test-key", "default-model")
    started = threading.Event()
    release = threading.Event()
    calls: list[tuple[str, str]] = []

    class FakeGateway(StubLLM):
        """Stand-in GatewayLLM recording which model each call used."""

        def __init__(self, llm_settings: Any, known_catalog: Any = None) -> None:
            self.model = str(llm_settings.model)
            self.thinking_mode = str(getattr(llm_settings, "thinking_mode", "") or "")

        def catalog(self, timeout_s: float | None = None) -> list[dict[str, Any]]:
            return [
                {"id": "default-model", "type": "chat"},
                {"id": "override-model", "type": "chat"},
            ]

        def complete(self, **kwargs: Any) -> Any:
            task = str(kwargs.get("task") or "")
            calls.append((self.model, task))
            if self.model == "override-model" and task != "explain" and not started.is_set():
                started.set()
                release.wait(timeout=5)
            return super().complete(**kwargs)

        def resolve_model(self, task: str) -> str:
            return self.model

        def embed_model_name(self) -> str:
            return "text-embedding-3-small"

    monkeypatch.setattr("course_generator.web.app.GatewayLLM", FakeGateway)
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "leak.db", workers_enabled=False)
    app = create_app(settings)
    with TestClient(app) as live:
        course_id = make_course(live, "Leak check")
        _topic_id, question_ids = add_topic_with_questions(live, course_id, 1)
        session = live.post(
            f"/api/courses/{course_id}/session", json={"question_ids": question_ids}
        )
        session_id = session.json()["session_id"]
        source = live.app.state.sources.add(course_id, SourceKind.PDF, "Book", "upload:leak")
        SegmentRepository(live.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_leak",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=(
                        "Gzip is very fast on small payloads because the dictionary stays "
                        "small. Brotli compresses significantly better for large documents "
                        "with repeated phrases."
                    ),
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )
        try:
            response = live.post(
                f"/api/courses/{course_id}/build", json={"model": "override-model"}
            )
            assert response.status_code == 200
            assert started.wait(timeout=3)
            explain = live.get(
                f"/api/sessions/{session_id}/explain/{question_ids[0]}?style=simple&answer=a"
            )
            assert explain.status_code == 200
            explain_models = [model for model, task in calls if task == "explain"]
            assert explain_models and explain_models[-1] == "default-model"
            assert all(model == "override-model" for model, task in calls if task != "explain")
        finally:
            release.set()
            live.app.state.wait_for_build(course_id)


def test_topic_references_return_timestamp_links_and_pdf_pages(client: TestClient) -> None:
    """References expose source title, media timestamp link, and PDF page."""
    course_id = make_course(client, "Java")
    db = client.app.state.db
    youtube = SourceRepository(db).add(
        course_id,
        SourceKind.YOUTUBE_VIDEO,
        "Java Lesson 1",
        "https://www.youtube.com/watch?v=abc123",
    )
    pdf = SourceRepository(db).add(
        course_id,
        SourceKind.PDF,
        "Java Book",
        "upload:abc",
        page_count=40,
        page_start=10,
        page_end=20,
    )
    topic_id = TopicRepository(db).create_topic(course_id, "Strings", "Text types.")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="String immutability",
                covered_by=(youtube.id,),
                refs=(
                    SourceCitation(source_id=youtube.id, kind=SourceKind.YOUTUBE_VIDEO, ts="1:05"),
                ),
            ),
            Subtopic(
                text="StringBuilder append",
                covered_by=(pdf.id,),
                refs=(SourceCitation(source_id=pdf.id, kind=SourceKind.PDF, page=14),),
            ),
        ],
    )
    response = client.get(f"/api/courses/{course_id}/topics/{topic_id}/references")
    assert response.status_code == 200
    items = response.json()["items"]
    assert items[0]["subtopic"] == "String immutability"
    assert items[0]["refs"][0]["title"] == "Java Lesson 1"
    assert items[0]["refs"][0]["ts"] == "1:05"
    assert items[0]["refs"][0]["url"].endswith("t=65s")
    assert items[1]["refs"][0]["title"] == "Java Book"
    assert items[1]["refs"][0]["page"] == 14
    assert items[1]["refs"][0]["url"] is None

    missing = client.get(f"/api/courses/{course_id}/topics/topic_missing/references")
    assert missing.status_code == 404


def test_pdf_page_range_filters_extracted_segments(tmp_path: Path) -> None:
    """PDF uploads can select a page range; only those pages become segments."""
    db = Database(tmp_path / "pdf.db")
    try:
        course = CourseRepository(db).create("Book course")
        sources = SourceRepository(db)
        segments = SegmentRepository(db)
        jobs = JobRepository(db)
        source = sources.add(
            course.id,
            SourceKind.PDF,
            "Chapter",
            "upload:range",
            page_count=4,
            page_start=2,
            page_end=3,
        )
        target = tmp_path / source.id / "book.pdf"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"%PDF-fake")
        assert source.page_start == 2 and source.page_end == 3
        job_id = jobs.enqueue(source.id)

        class FakeReader:
            def read_pages(self, path: Path) -> list[PdfPage]:
                return [
                    PdfPage(number=1, text="one"),
                    PdfPage(number=2, text="two"),
                    PdfPage(number=3, text="three"),
                    PdfPage(number=4, text="four"),
                ]

        processor = PdfProcessor(sources, segments, FakeReader(), tmp_path)
        worker = Worker(jobs, processor)
        for _ in range(5):
            assert worker.run_once()
        assert jobs.latest_for_source(source.id).state is JobState.TOPICS_DONE
        rows = db.query(
            "SELECT page_start FROM segments WHERE source_id = ? ORDER BY page_start",
            (source.id,),
        )
        assert [row["page_start"] for row in rows] == [2, 3]
        assert job_id
    finally:
        db.close()


def test_pdf_upload_rejects_reversed_page_range(client: TestClient) -> None:
    """Invalid page range returns 400 before queuing anything."""
    course_id = make_course(client, "Book")
    response = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", b"%PDF-fake", "application/pdf")},
        data={"page_start": "5", "page_end": "2"},
    )
    assert response.status_code == 400
    assert "page_end" in response.json()["detail"]


def test_generation_reports_prompt_staleness_in_course_settings_data(client: TestClient) -> None:
    """Generation freshness flags stale prompt versions, notes, questions, and sources."""
    course_id = make_course(client, "Java")
    db = client.app.state.db
    source = SourceRepository(db).add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://example.com/v"
    )
    SourceRepository(db).mark_topics_extracted(source.id, "older-prompt")
    topic_id, question_ids = add_topic_with_questions(client, course_id, 1)
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Old notes",
            key_points=("p",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="older-prompt",
            sections=(NoteSection(heading="H", body="B"),),
            examples=(NoteExample(title="E", body="X"),),
        )
    )
    db.execute(
        "UPDATE questions SET prompt_version = 'older-prompt' WHERE id = ?", (question_ids[0],)
    )

    detail = client.get(f"/api/courses/{course_id}").json()
    generation = detail["generation"]
    assert generation["prompt_version"] == PROMPT_VERSION
    assert generation["notes_total"] == 1
    assert generation["notes_outdated"] == 1
    assert generation["questions_total"] == 1
    assert generation["questions_outdated"] == 1
    assert generation["sources_outdated"] == 1
    assert generation["needs_rebuild"] is True
    assert "generation" not in client.get("/api/courses").json()["courses"][0]


def test_full_course_export_import_restores_content_sessions_and_progress(
    client: TestClient,
) -> None:
    """Exporting a full JSON backup and importing it restores a complete new course."""
    course_id = make_course(client, "Java")
    db = client.app.state.db
    source = SourceRepository(db).add(
        course_id,
        SourceKind.YOUTUBE_VIDEO,
        "Java Lesson 1",
        "https://www.youtube.com/watch?v=abc",
    )
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text="Ownership transfers values.",
                locator=Locator(start_s=0.0, end_s=30.0),
            )
        ],
    )
    topic_id, question_ids = add_topic_with_questions(client, course_id, 1, title="Ownership")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership moves",
                covered_by=(source.id,),
                refs=(
                    SourceCitation(source_id=source.id, kind=SourceKind.YOUTUBE_VIDEO, ts="0:10"),
                ),
            )
        ],
    )
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Ownership summary",
            key_points=("Moves transfer.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(NoteSection(heading="Rules", body="One owner at a time."),),
            examples=(NoteExample(title="Move", body="let b = a;"),),
        )
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_id}/complete",
            json={"completed": True},
        ).status_code
        == 200
    )
    session = client.post(f"/api/courses/{course_id}/session", json={})
    assert session.status_code == 201
    submit_answers(client, session.json()["session_id"], {question_ids[0]: "a"})
    draft_session = client.post(f"/api/courses/{course_id}/session", json={})
    assert draft_session.status_code == 201
    client.post(
        f"/api/sessions/{draft_session.json()['session_id']}/draft",
        json={"answers": {question_ids[0]: "b"}},
    )

    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    snapshot = exported.json()
    assert snapshot["format"] == "course-generator-dump/2"
    assert snapshot["topics"][0]["note"]["prompt_version"] == PROMPT_VERSION
    assert snapshot["topics"][0]["questions"][0]["prompt_version"] == PROMPT_VERSION

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_id = imported.json()["id"]
    assert new_id != course_id

    detail = client.get(f"/api/courses/{new_id}").json()
    assert detail["course"]["title"] == "Java"
    assert detail["topic_count"] == 1
    assert detail["status"] == "complete"
    assert detail["generation"]["notes_total"] == 1
    assert detail["generation"]["notes_current"] == 1
    assert detail["generation"]["questions_current"] == 1
    new_topic_id = detail["topics"][0]["id"]
    assert new_topic_id != topic_id

    notes = client.get(f"/api/courses/{new_id}/notes").json()
    note = notes["notes"][new_topic_id]
    assert note["summary"] == "Ownership summary"
    assert note["sections"] == [{"heading": "Rules", "body": "One owner at a time."}]
    assert note["examples"] == [{"title": "Move", "body": "let b = a;"}]

    progress = client.get(f"/api/courses/{new_id}/progress").json()
    assert progress["status"] == "complete"
    assert progress["sessions_submitted"] == 1
    assert progress["best_score"] == 100
    assert progress["full_quiz_best_score"] == 100
    assert progress["full_quiz_latest_score"] == 100
    assert progress["full_quiz_count"] == 1
    assert progress["mixed_sample_count"] == 0
    assert progress["questions_mastered"] == 1
    assert progress["mastery_pct"] == 100
    assert progress["has_draft_session"] is True
    assert len(progress["sessions"]) == 2
    assert any(item["submitted"] for item in progress["sessions"])
    assert any(not item["submitted"] and item["has_draft"] for item in progress["sessions"])
    assert all(item["scope_kind"] == "full_course" for item in progress["sessions"])

    references = client.get(f"/api/courses/{new_id}/topics/{new_topic_id}/references").json()
    assert references["items"][0]["subtopic"] == "Ownership moves"
    assert references["items"][0]["refs"][0]["title"] == "Java Lesson 1"
    assert references["items"][0]["refs"][0]["ts"] == "0:10"

    invalid_json = client.post(
        "/api/courses/import",
        files={"file": ("bad.json", b"not-json", "application/json")},
    )
    assert invalid_json.status_code == 400
    invalid_shape = client.post(
        "/api/courses/import",
        files={"file": ("bad.json", b"{}", "application/json")},
    )
    assert invalid_shape.status_code == 400
