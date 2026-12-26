"""Integration tests for course library metadata, manual completion, notes, and snapshots."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Note, NoteExample, NoteSection, Question
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import (
    NotesRepository,
    QuestionRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from course_generator.web.progress import COURSE_LEARNING_STAT_FIELDS
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with an isolated database and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as test_client:
        yield test_client


def make_course(client: TestClient, title: str = "Rust") -> str:
    """Create a course through the API and return its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def add_topic_questions(
    client: TestClient, course_id: str, title: str = "Ownership", count: int = 2
) -> tuple[str, list[str]]:
    """Create one merged topic with ``count`` MCQ questions (answer 'a')."""
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, title, f"Summary for {title}.")
    slug = title.lower().replace(" ", "_")
    question_ids: list[str] = []
    questions: list[Question] = []
    for index in range(count):
        qid = f"q_{slug}_{index}"
        question_ids.append(qid)
        questions.append(
            Question(
                id=qid,
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt=f"{title} question {index}?",
                options=("a", "b", "c"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        )
    QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    return topic_id, question_ids


def learning_stats(payload: dict[str, Any]) -> dict[str, Any]:
    """Project the shared CourseLearningStats fields from any course payload."""
    return {key: payload[key] for key in COURSE_LEARNING_STAT_FIELDS}


def session_by_id(progress: dict[str, Any], session_id: str) -> dict[str, Any]:
    """Find one progress history entry by session id."""
    return next(item for item in progress["sessions"] if item["id"] == session_id)


def repeated_words(count: int) -> str:
    """Return ``count`` space-separated placeholder words."""
    return " ".join(["word"] * count)


def test_course_library_metadata_patch_and_list_fields(client: TestClient) -> None:
    """Patch updates title/favorite/pin/archive/folder/cover; list/detail expose them."""
    course_id = make_course(client, "rust async")
    patched = client.patch(f"/api/courses/{course_id}", json={"title": "  core rust  "})
    assert patched.status_code == 200
    assert patched.json() == {
        "course": {
            "id": course_id,
            "title": "Core Rust",
            "favorite": False,
            "pinned": False,
            "archived": False,
            "folder": None,
            "cover_color": None,
        }
    }

    updated = client.patch(
        f"/api/courses/{course_id}",
        json={
            "favorite": True,
            "pinned": True,
            "archived": True,
            "folder": "  Systems  ",
            "cover_color": "blue_1",
        },
    )
    assert updated.status_code == 200
    course = updated.json()["course"]
    assert course["favorite"] is True
    assert course["pinned"] is True
    assert course["archived"] is True
    assert course["folder"] == "Systems"
    assert course["cover_color"] == "blue_1"
    archived_row = client.app.state.db.query_one(
        "SELECT archived_at FROM courses WHERE id = ?", (course_id,)
    )
    assert archived_row["archived_at"] is not None

    second_id = make_course(client, "Go")
    listing = client.get("/api/courses").json()["courses"]
    assert [item["id"] for item in listing] == [second_id, course_id]
    summary = next(item for item in listing if item["id"] == course_id)
    assert summary["favorite"] is True
    assert summary["pinned"] is True
    assert summary["archived"] is True
    assert summary["folder"] == "Systems"
    assert summary["cover_color"] == "blue_1"

    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["favorite"] is True
    assert detail["pinned"] is True
    assert detail["archived"] is True
    assert detail["folder"] == "Systems"
    assert detail["cover_color"] == "blue_1"

    cleared = client.patch(
        f"/api/courses/{course_id}",
        json={"archived": False, "folder": "   ", "cover_color": None},
    )
    assert cleared.status_code == 200
    cleared_course = cleared.json()["course"]
    assert cleared_course["archived"] is False
    assert cleared_course["folder"] is None
    assert cleared_course["cover_color"] is None
    assert cleared_course["favorite"] is True
    assert cleared_course["pinned"] is True
    cleared_row = client.app.state.db.query_one(
        "SELECT archived_at FROM courses WHERE id = ?", (course_id,)
    )
    assert cleared_row["archived_at"] is None

    for bad_color in ("Bad Color", "", "UPPER", "a" * 25, "bad!"):
        invalid = client.patch(f"/api/courses/{course_id}", json={"cover_color": bad_color})
        assert invalid.status_code == 400
    assert client.patch(f"/api/courses/{course_id}", json={"title": "   "}).status_code == 400
    assert client.patch("/api/courses/c_missing", json={"favorite": True}).status_code == 404


def test_delete_course_removes_quiz_sessions(client: TestClient) -> None:
    """Deleting a course removes its course-scoped quiz sessions explicitly."""
    course_id = make_course(client, "Rust")
    add_topic_questions(client, course_id)
    other_course = make_course(client, "Go")
    add_topic_questions(client, other_course, "Goroutines", 1)

    doomed_session = client.post(f"/api/courses/{course_id}/session", json={})
    assert doomed_session.status_code == 201
    kept_session = client.post(f"/api/courses/{other_course}/session", json={})
    assert kept_session.status_code == 201
    db = client.app.state.db
    doomed_id = doomed_session.json()["session_id"]
    kept_id = kept_session.json()["session_id"]
    assert db.query_one("SELECT id FROM quiz_sessions WHERE id = ?", (doomed_id,)) is not None

    deleted = client.delete(f"/api/courses/{course_id}")

    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}
    assert db.query_one("SELECT id FROM quiz_sessions WHERE id = ?", (doomed_id,)) is None
    assert db.query_one("SELECT id FROM quiz_sessions WHERE id = ?", (kept_id,)) is not None


def test_topic_open_and_manual_read_toggle_status_without_mastery(client: TestClient) -> None:
    """Opening records reading state; manual Mark as read completes without mastery."""
    course_id = make_course(client)
    topic_id = TopicRepository(client.app.state.db).create_topic(
        course_id, "Ownership", "How ownership works."
    )
    QuestionRepository(client.app.state.db).add_many(
        [
            Question(
                id="q_own_0",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Ownership question 0?",
                options=("a", "b"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            ),
            Question(
                id="q_own_1",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Ownership question 1?",
                options=("a", "b"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            ),
        ],
        PROMPT_VERSION,
    )

    initial = client.get(f"/api/courses/{course_id}/progress").json()
    assert initial["status"] == "not_started"
    assert initial["topics"][0]["manually_completed"] is False
    assert initial["topics"][0]["reading_status"] == "not_started"

    opened = client.post(f"/api/courses/{course_id}/topics/{topic_id}/view")
    assert opened.status_code == 200
    started = client.get(f"/api/courses/{course_id}/progress").json()
    # Mere opening records a reading state but does not make the course in-progress.
    assert started["status"] == "not_started"
    topic = started["topics"][0]
    assert topic["status"] == "not_started"
    assert topic["reading_status"] == "reading"
    assert topic["first_viewed_at"] is not None
    assert topic["last_viewed_at"] is not None
    first_view = topic["last_viewed_at"]
    # Reopening refreshes last_viewed_at while keeping the first timestamp.
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    reopened = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    assert reopened["first_viewed_at"] == topic["first_viewed_at"]
    assert reopened["last_viewed_at"] >= first_view

    # Half mastery keeps the topic started; manual Mark as read adds no accuracy.
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    created = client.post(f"/api/courses/{course_id}/session", json={})
    assert created.status_code == 201
    qids = created.json()["question_ids"]
    submitted = client.post(
        f"/api/sessions/{created.json()['session_id']}/results",
        json={"answers": {qids[0]: "a", qids[1]: "b"}},
    )
    assert submitted.status_code == 200
    partial = client.get(f"/api/courses/{course_id}/progress").json()
    assert partial["status"] == "started"
    assert partial["topics"][0]["accuracy"] == 50
    assert partial["topics"][0]["read"] is False

    completed = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/complete",
        json={"completed": True},
    )
    assert completed.status_code == 200
    assert completed.json() == {"ok": True, "topic_id": topic_id, "completed": True}
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["status"] == "complete"
    assert progress["completed_topics"] == 1
    assert progress["read_topics"] == 1
    assert progress["reading_pct"] == 100
    topic = progress["topics"][0]
    assert topic["status"] == "complete"
    assert topic["reading_status"] == "read"
    assert topic["manually_completed"] is True
    assert topic["read"] is True
    assert topic["completed_at"] is not None
    assert topic["accuracy"] == 50
    assert progress["questions_mastered"] == 1
    assert progress["mastery_pct"] == 50

    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["status"] == "complete"
    assert detail["completed_topics"] == 1
    detail_topic = detail["topics"][0]
    assert detail_topic["status"] == "complete"
    assert detail_topic["manually_completed"] is True
    assert detail_topic["accuracy"] == 50

    summary = next(
        item for item in client.get("/api/courses").json()["courses"] if item["id"] == course_id
    )
    assert summary["status"] == "complete"
    assert summary["completed_topics"] == 1

    toggled_off = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/complete",
        json={"completed": False},
    )
    assert toggled_off.status_code == 200
    assert toggled_off.json() == {"ok": True, "topic_id": topic_id, "completed": False}
    after = client.get(f"/api/courses/{course_id}/progress").json()
    assert after["status"] == "started"
    assert after["completed_topics"] == 0
    assert after["topics"][0]["status"] == "started"
    assert after["topics"][0]["manually_completed"] is False
    assert after["topics"][0]["accuracy"] == 50

    missing = client.put(
        f"/api/courses/{course_id}/topics/topic_missing/complete",
        json={"completed": True},
    )
    assert missing.status_code == 404
    other_course = make_course(client, "Other")
    other_topic = TopicRepository(client.app.state.db).create_topic(other_course, "Elsewhere", "x")
    wrong_course = client.put(
        f"/api/courses/{course_id}/topics/{other_topic}/complete",
        json={"completed": True},
    )
    assert wrong_course.status_code == 404


def test_put_topic_read_alias_toggles_reading_completion_without_mastery(
    client: TestClient,
) -> None:
    """PUT /topics/{id}/read marks reading completion without touching mastery."""
    course_id = make_course(client)
    topic_id, _qids = add_topic_questions(client, course_id, "Ownership", 2)

    marked = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/read",
        json={"completed": True},
    )
    assert marked.status_code == 200
    assert marked.json() == {"ok": True, "topic_id": topic_id, "completed": True}
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["status"] == "complete"
    assert progress["read_topics"] == 1
    topic = progress["topics"][0]
    assert topic["read"] is True
    assert topic["reading_status"] == "read"
    assert topic["completed_at"] is not None
    assert topic["mastered"] == 0
    assert topic["accuracy"] is None
    assert progress["questions_seen"] == 0
    first_completed_at = topic["completed_at"]

    # Repeating true is idempotent and keeps the first completion timestamp.
    date = client.app.state.db.query_one(
        "SELECT completed_at FROM topic_completions WHERE topic_id = ?", (topic_id,)
    )
    assert str(date["completed_at"]) == first_completed_at
    again = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/read",
        json={"completed": True},
    )
    assert again.status_code == 200
    assert (
        client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]["completed_at"]
        == first_completed_at
    )

    unread = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/read",
        json={"completed": False},
    )
    assert unread.status_code == 200
    assert unread.json() == {"ok": True, "topic_id": topic_id, "completed": False}
    after = client.get(f"/api/courses/{course_id}/progress").json()
    assert after["status"] == "not_started"
    assert after["read_topics"] == 0
    assert after["topics"][0]["read"] is False
    assert after["topics"][0]["reading_status"] == "not_started"
    assert after["topics"][0]["completed_at"] is None

    assert (
        client.put(
            f"/api/courses/{course_id}/topics/topic_missing/read",
            json={"completed": True},
        ).status_code
        == 404
    )
    other_course = make_course(client, "Other")
    assert (
        client.put(
            f"/api/courses/{other_course}/topics/{topic_id}/read",
            json={"completed": True},
        ).status_code
        == 404
    )


def test_merge_topics_transfers_learner_history_to_target(client: TestClient) -> None:
    """Merging a topic moves view, completion, personal note, and flashcards."""
    course_id = make_course(client)
    db = client.app.state.db
    topics = TopicRepository(db)
    target = topics.create_topic(course_id, "Ownership", "Target")
    source = topics.create_topic(course_id, "Borrowing", "Source")

    assert client.post(f"/api/courses/{course_id}/topics/{source}/view").status_code == 200
    db.execute(
        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ? WHERE topic_id = ?",
        ("2026-01-02T00:00:00+00:00", "2026-01-08T00:00:00+00:00", source),
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{source}/read",
            json={"completed": True},
        ).status_code
        == 200
    )
    db.execute(
        "UPDATE topic_completions SET completed_at = ? WHERE topic_id = ?",
        ("2026-01-03T00:00:00+00:00", source),
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{source}/personal-note",
            json={"content": "Source note"},
        ).status_code
        == 200
    )
    card = client.post(
        f"/api/courses/{course_id}/flashcards/custom",
        json={"front": "Card question", "back": "Card answer", "topic_id": source},
    )
    assert card.status_code == 201

    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": source, "target_topic_id": target},
    )
    assert merged.status_code == 200

    view = db.query_one(
        "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?", (target,)
    )
    assert view["viewed_at"] == "2026-01-02T00:00:00+00:00"
    assert view["last_viewed_at"] == "2026-01-08T00:00:00+00:00"
    assert db.query_one("SELECT 1 FROM topic_views WHERE topic_id = ?", (source,)) is None
    completion = db.query_one(
        "SELECT completed_at FROM topic_completions WHERE topic_id = ?", (target,)
    )
    assert completion["completed_at"] == "2026-01-03T00:00:00+00:00"
    assert db.query_one("SELECT 1 FROM topic_completions WHERE topic_id = ?", (source,)) is None
    note = client.get(f"/api/courses/{course_id}/topics/{target}/personal-note").json()
    assert note["content"] == "Source note"
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    topic_progress = next(item for item in progress["topics"] if item["id"] == target)
    assert topic_progress["read"] is True
    assert topic_progress["first_viewed_at"] == "2026-01-02T00:00:00+00:00"
    assert topic_progress["last_viewed_at"] == "2026-01-08T00:00:00+00:00"
    assert topic_progress["completed_at"] == "2026-01-03T00:00:00+00:00"
    cards = client.get(f"/api/courses/{course_id}/flashcards").json()["cards"]
    custom_cards = [item for item in cards if item["source"] == "custom"]
    assert len(custom_cards) == 1
    assert custom_cards[0]["topic_id"] == target


def test_merge_topics_combines_existing_target_history(client: TestClient) -> None:
    """Merging with existing target rows preserves them and combines timestamps."""
    course_id = make_course(client)
    db = client.app.state.db
    topics = TopicRepository(db)
    target = topics.create_topic(course_id, "Ownership", "Target")
    source = topics.create_topic(course_id, "Borrowing", "Source")
    for topic_id in (target, source):
        assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
        assert (
            client.put(
                f"/api/courses/{course_id}/topics/{topic_id}/read",
                json={"completed": True},
            ).status_code
            == 200
        )
    db.execute(
        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ? WHERE topic_id = ?",
        ("2026-01-01T00:00:00+00:00", "2026-01-04T00:00:00+00:00", target),
    )
    db.execute(
        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ? WHERE topic_id = ?",
        ("2026-01-02T00:00:00+00:00", "2026-01-09T00:00:00+00:00", source),
    )
    db.execute(
        "UPDATE topic_completions SET completed_at = ? WHERE topic_id = ?",
        ("2026-01-06T00:00:00+00:00", target),
    )
    db.execute(
        "UPDATE topic_completions SET completed_at = ? WHERE topic_id = ?",
        ("2026-01-03T00:00:00+00:00", source),
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{target}/personal-note",
            json={"content": "Target note"},
        ).status_code
        == 200
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{source}/personal-note",
            json={"content": "Source note"},
        ).status_code
        == 200
    )

    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": source, "target_topic_id": target},
    )
    assert merged.status_code == 200
    view = db.query_one(
        "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?", (target,)
    )
    assert view["viewed_at"] == "2026-01-01T00:00:00+00:00"
    assert view["last_viewed_at"] == "2026-01-09T00:00:00+00:00"
    completion = db.query_one(
        "SELECT completed_at FROM topic_completions WHERE topic_id = ?", (target,)
    )
    assert completion["completed_at"] == "2026-01-06T00:00:00+00:00"
    assert db.query_one("SELECT 1 FROM topic_completions WHERE topic_id = ?", (source,)) is None
    note = client.get(f"/api/courses/{course_id}/topics/{target}/personal-note").json()
    # Default preserve_both keeps both non-empty personal notes with a separator.
    assert "Target note" in note["content"]
    assert "Source note" in note["content"]


def test_personal_note_get_put_validation_and_404(client: TestClient) -> None:
    """Personal notes round-trip per topic, reject oversized content, and 404 cleanly."""
    course_id = make_course(client)
    topic_id = TopicRepository(client.app.state.db).create_topic(course_id, "Ownership", "S.")
    other_course = make_course(client, "Go")
    other_topic = TopicRepository(client.app.state.db).create_topic(other_course, "Maps", "S.")

    empty = client.get(f"/api/courses/{course_id}/topics/{topic_id}/personal-note")
    assert empty.status_code == 200
    assert empty.json() == {"topic_id": topic_id, "content": "", "updated_at": None}

    saved = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/personal-note",
        json={"content": "Remember the ownership rules."},
    )
    assert saved.status_code == 200
    body = saved.json()
    assert body["topic_id"] == topic_id
    assert body["content"] == "Remember the ownership rules."
    assert isinstance(body["updated_at"], str)
    fetched = client.get(f"/api/courses/{course_id}/topics/{topic_id}/personal-note")
    assert fetched.json() == body

    updated = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/personal-note",
        json={"content": "Updated personal note."},
    )
    assert updated.status_code == 200
    assert updated.json()["content"] == "Updated personal note."

    at_limit = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/personal-note",
        json={"content": "x" * 100_000},
    )
    assert at_limit.status_code == 200
    assert len(at_limit.json()["content"]) == 100_000
    too_long = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/personal-note",
        json={"content": "x" * 100_001},
    )
    assert too_long.status_code == 400
    assert "100000" in too_long.json()["detail"]

    assert client.get(f"/api/courses/c_missing/topics/{topic_id}/personal-note").status_code == 404
    assert (
        client.get(f"/api/courses/{course_id}/topics/topic_missing/personal-note").status_code
        == 404
    )
    assert (
        client.get(f"/api/courses/{course_id}/topics/{other_topic}/personal-note").status_code
        == 404
    )
    missing_put = client.put(
        f"/api/courses/{course_id}/topics/topic_missing/personal-note",
        json={"content": "nope"},
    )
    assert missing_put.status_code == 404
    wrong_put = client.put(
        f"/api/courses/{course_id}/topics/{other_topic}/personal-note",
        json={"content": "nope"},
    )
    assert wrong_put.status_code == 404


def test_last_studied_at_reflects_topic_views_and_sessions(client: TestClient) -> None:
    """last_studied_at tracks latest topic view and session create/submit stamps."""
    course_id = make_course(client)
    topic_id, question_ids = add_topic_questions(client, course_id, "Ownership", 1)
    db = client.app.state.db

    initial = client.get(f"/api/courses/{course_id}/progress").json()
    assert initial["last_studied_at"] is None
    assert initial["remaining_read_minutes"] == 0
    assert client.get(f"/api/courses/{course_id}").json()["last_studied_at"] is None
    assert client.get("/api/courses").json()["courses"][0]["last_studied_at"] is None

    opened = client.post(f"/api/courses/{course_id}/topics/{topic_id}/view")
    assert opened.status_code == 200
    viewed = db.query_one(
        "SELECT MAX(v.viewed_at) AS ts FROM topic_views v"
        " JOIN topics t ON t.id = v.topic_id WHERE t.course_id = ?",
        (course_id,),
    )
    viewed_at = str(viewed["ts"])
    after_view = client.get(f"/api/courses/{course_id}/progress").json()
    assert after_view["last_studied_at"] == viewed_at

    created = client.post(f"/api/courses/{course_id}/session", json={})
    assert created.status_code == 201
    session_id = created.json()["session_id"]
    # Creating an attempt alone does not count as study activity.
    after_create = client.get(f"/api/courses/{course_id}/progress").json()
    assert after_create["last_studied_at"] == viewed_at

    # Saving meaningful draft activity updates last_interacted_at.
    draft = client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {}, "flags": [question_ids[0]]},
    )
    assert draft.status_code == 200
    interacted_row = db.query_one(
        "SELECT last_interacted_at FROM quiz_sessions WHERE id = ?", (session_id,)
    )
    interacted_at = str(interacted_row["last_interacted_at"])
    after_interaction = client.get(f"/api/courses/{course_id}/progress").json()
    assert after_interaction["last_studied_at"] == max(viewed_at, interacted_at)

    submitted = client.post(
        f"/api/sessions/{session_id}/results", json={"answers": {question_ids[0]: "a"}}
    )
    assert submitted.status_code == 200
    submitted_row = db.query_one(
        "SELECT submitted_at FROM quiz_sessions WHERE id = ?", (session_id,)
    )
    submitted_at = str(submitted_row["submitted_at"])
    expected_submitted = max(viewed_at, interacted_at, submitted_at)
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    summary = client.get("/api/courses").json()["courses"][0]
    detail = client.get(f"/api/courses/{course_id}").json()
    assert progress["last_studied_at"] == expected_submitted
    assert summary["last_studied_at"] == expected_submitted
    assert detail["last_studied_at"] == expected_submitted
    assert learning_stats(summary) == learning_stats(progress) == learning_stats(detail)


def test_remaining_read_minutes_counts_only_incomplete_notes(client: TestClient) -> None:
    """Reading estimate sums incomplete topic notes; complete topics are excluded."""
    course_id = make_course(client)
    db = client.app.state.db
    topics = TopicRepository(db)
    notes = NotesRepository(db)
    topic_a = topics.create_topic(course_id, "Ownership", "Summary A.")
    topic_b = topics.create_topic(course_id, "Borrowing", "Summary B.")
    topic_c = topics.create_topic(course_id, "Lifetimes", "Summary C.")

    # 100 summary + 5 heading + 100 body + 5 example title + 50 example body
    # + 40 key-point words = 300 words -> ceil(300/200) = 2 minutes.
    note_a = Note(
        topic_id=topic_a,
        summary=repeated_words(100),
        key_points=(repeated_words(40),),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(NoteSection(repeated_words(5), repeated_words(100)),),
        examples=(NoteExample(repeated_words(5), repeated_words(50)),),
    )
    note_b = Note(
        topic_id=topic_b,
        summary=repeated_words(1),
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
    )
    note_c = Note(
        topic_id=topic_c,
        summary=repeated_words(1000),
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
    )
    for note in (note_a, note_b, note_c):
        notes.upsert(note)
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_c}/complete",
            json={"completed": True},
        ).status_code
        == 200
    )

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["remaining_read_minutes"] == 3
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["remaining_read_minutes"] == 3
    assert detail["generation"]["manual_notes"] == 0
    summary = client.get("/api/courses").json()["courses"][0]
    assert summary["remaining_read_minutes"] == 3
    assert learning_stats(summary) == learning_stats(progress) == learning_stats(detail)

    notes.save_manual(note_a)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["generation"]["manual_notes"] == 1

    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_a}/complete",
            json={"completed": True},
        ).status_code
        == 200
    )
    assert client.get(f"/api/courses/{course_id}/progress").json()["remaining_read_minutes"] == 1

    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_c}/complete",
            json={"completed": False},
        ).status_code
        == 200
    )
    assert client.get(f"/api/courses/{course_id}/progress").json()["remaining_read_minutes"] == 6


def test_snapshot_progress_history_stays_unchanged_after_question_edit_and_delete(
    client: TestClient,
) -> None:
    """Submitted result snapshots preserve history when questions change or vanish."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_questions(client, course_id, "Ownership", 2)
    created = client.post(f"/api/courses/{course_id}/session", json={})
    assert created.status_code == 201
    session_id = created.json()["session_id"]
    submitted = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {qid: "a" for qid in question_ids}},
    )
    assert submitted.status_code == 200
    snapshot = submitted.json()["results"]
    assert len(snapshot) == 2
    db = client.app.state.db
    db.execute(
        "UPDATE quiz_sessions SET results_json = ? WHERE id = ?",
        (json.dumps(snapshot), session_id),
    )

    before = client.get(f"/api/courses/{course_id}/progress").json()
    entry_before = session_by_id(before, session_id)
    assert entry_before["score"] == 100
    assert entry_before["total"] == 2
    assert entry_before["answered"] == 2
    assert before["full_quiz_latest_score"] == 100

    # Editing the current answer would regrade the stored answer as wrong, and
    # deleting a bank question would drop it from the session without snapshots.
    db.execute(
        "UPDATE questions SET answer = ?, edited_at = ? WHERE id = ?",
        ("b", "2026-12-24T00:00:00+00:00", question_ids[0]),
    )
    db.execute("DELETE FROM questions WHERE id = ?", (question_ids[1],))

    after = client.get(f"/api/courses/{course_id}/progress").json()
    entry_after = session_by_id(after, session_id)
    assert entry_after == entry_before
    assert after["sessions_submitted"] == 1
    assert after["full_quiz_latest_score"] == 100
    assert after["full_quiz_best_score"] == 100
    assert after["full_quiz_count"] == 1
    assert after["question_count"] == 1
