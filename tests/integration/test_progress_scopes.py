"""Integration tests for scope-aware learning stats and session scope rules."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import QuestionRepository, TopicRepository
from course_generator.web.app import create_app
from course_generator.web.progress import COURSE_LEARNING_STAT_FIELDS, classify_session_scope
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
    client: TestClient, course_id: str, title: str, count: int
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


def submit_session(
    client: TestClient,
    course_id: str,
    payload: dict[str, Any],
    *,
    correct: int | None = None,
) -> str:
    """Create a session and submit right/wrong answers; returns the session id."""
    created = client.post(f"/api/courses/{course_id}/session", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    session_id = str(body["session_id"])
    qids = [str(qid) for qid in body["question_ids"]]
    right = len(qids) if correct is None else correct
    answers = {qid: ("a" if index < right else "b") for index, qid in enumerate(qids)}
    response = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
    assert response.status_code == 200, response.text
    return session_id


def learning_stats(payload: dict[str, Any]) -> dict[str, Any]:
    """Project the CourseLearningStats fields from any course payload."""
    return {key: payload[key] for key in COURSE_LEARNING_STAT_FIELDS}


def session_by_id(progress: dict[str, Any], session_id: str) -> dict[str, Any]:
    """Find one progress history entry by session id."""
    return next(item for item in progress["sessions"] if item["id"] == session_id)


def test_classify_session_scope_rules() -> None:
    """Scope classification covers retry, pool modes, topics, full, and sample."""
    topics = {"t1": "Ownership", "t2": "Borrowing", "t3": "Lifetimes"}
    all_ids = [f"q{index}" for index in range(40)]
    sample_ids = all_ids[:10]

    assert classify_session_scope(
        {"question_ids": ["q0"], "topic_ids": ["t1"], "mode": "missed"},
        all_ids,
        40,
        topics,
    ) == {
        "scope_kind": "retry",
        "scope_label": "Retry missed",
        "topic_ids": [],
        "mode": "missed",
    }
    assert classify_session_scope({"question_ids": ["q0"]}, all_ids, 40, topics)["mode"] == "all"
    assert classify_session_scope({"mode": "missed"}, all_ids, 40, topics) == {
        "scope_kind": "missed",
        "scope_label": "Missed practice",
        "topic_ids": [],
        "mode": "missed",
    }
    assert classify_session_scope({"mode": "unseen", "topic_ids": ["t1"]}, all_ids, 40, topics) == {
        "scope_kind": "unseen",
        "scope_label": "Unseen practice",
        "topic_ids": ["t1"],
        "mode": "unseen",
    }
    assert classify_session_scope({"mode": "due"}, all_ids, 40, topics) == {
        "scope_kind": "due",
        "scope_label": "Review practice",
        "topic_ids": [],
        "mode": "due",
    }
    assert classify_session_scope({"topic_ids": ["t1"]}, all_ids, 40, topics) == {
        "scope_kind": "single_topic",
        "scope_label": "Topic: Ownership",
        "topic_ids": ["t1"],
        "mode": "all",
    }
    # Unknown/deleted topic ids are filtered out before counting.
    assert classify_session_scope(
        {"topic_ids": ["t1", "t_deleted", "t1"]}, all_ids, 40, topics
    ) == {
        "scope_kind": "single_topic",
        "scope_label": "Topic: Ownership",
        "topic_ids": ["t1"],
        "mode": "all",
    }
    assert classify_session_scope({"topic_ids": ["t1", "t2"]}, all_ids, 40, topics) == {
        "scope_kind": "multi_topic",
        "scope_label": "2 topics",
        "topic_ids": ["t1", "t2"],
        "mode": "all",
    }
    # Selecting every course topic behaves like no topic filter.
    assert classify_session_scope({"topic_ids": ["t1", "t2", "t3"]}, all_ids, 40, topics) == {
        "scope_kind": "full_course",
        "scope_label": "Full course",
        "topic_ids": [],
        "mode": "all",
    }
    assert classify_session_scope({"topic_ids": ["t1", "t2", "t3"]}, sample_ids, 40, topics) == {
        "scope_kind": "mixed_sample",
        "scope_label": "10-question practice",
        "topic_ids": [],
        "mode": "all",
    }
    # A one-topic course's only topic is the whole course.
    assert classify_session_scope({"topic_ids": ["t1"]}, sample_ids, 10, {"t1": "Ownership"}) == {
        "scope_kind": "full_course",
        "scope_label": "Full course",
        "topic_ids": [],
        "mode": "all",
    }
    assert classify_session_scope({}, all_ids, 40, topics)["scope_kind"] == "full_course"
    assert classify_session_scope(None, sample_ids, 40, topics)["scope_label"] == (
        "10-question practice"
    )
    assert classify_session_scope({}, [], 0, topics)["scope_label"] == "0-question practice"


def test_single_topic_quiz_updates_only_its_topic_and_mastery(client: TestClient) -> None:
    """A 1-topic quiz sets topic_quiz_* only; full quiz stays unattempted."""
    course_id = make_course(client)
    topic_one, _ = add_topic_questions(client, course_id, "Ownership", 3)
    topic_two, _ = add_topic_questions(client, course_id, "Borrowing", 7)

    session_id = submit_session(client, course_id, {"topic_ids": [topic_one]})
    progress = client.get(f"/api/courses/{course_id}/progress").json()

    assert progress["question_count"] == 10
    assert progress["questions_mastered"] == 3
    assert progress["questions_seen"] == 3
    assert progress["questions_missed"] == 0
    assert progress["mastery_pct"] == 30
    assert progress["full_quiz_best_score"] is None
    assert progress["full_quiz_latest_score"] is None
    assert progress["full_quiz_count"] == 0
    assert progress["mixed_sample_best_score"] is None
    assert progress["mixed_sample_latest_score"] is None
    assert progress["mixed_sample_avg_score"] is None
    assert progress["mixed_sample_count"] == 0
    assert progress["sessions_submitted"] == 1
    assert progress["has_draft_session"] is False
    # Deprecated alias mirrors full-quiz best only, never a partial quiz.
    assert progress["best_score"] is None

    topics = {item["id"]: item for item in progress["topics"]}
    # Quiz mastery alone is not reading completion; the topic is in progress.
    assert topics[topic_one]["status"] == "started"
    assert topics[topic_one]["accuracy"] == 100
    assert topics[topic_one]["answered"] == 3
    assert topics[topic_one]["total"] == 3
    assert topics[topic_one]["mastered"] == 3
    assert topics[topic_one]["missed"] == 0
    assert topics[topic_one]["read"] is False
    # Manual Mark as read completes the reading side without changing mastery.
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_one}/complete",
            json={"completed": True},
        ).status_code
        == 200
    )
    after_read = client.get(f"/api/courses/{course_id}/progress").json()
    progress = after_read
    read_topic = next(item for item in after_read["topics"] if item["id"] == topic_one)
    assert read_topic["status"] == "complete"
    assert read_topic["read"] is True
    assert read_topic["accuracy"] == 100
    assert read_topic["mastered"] == 3
    topics = {item["id"]: item for item in after_read["topics"]}
    assert topics[topic_one]["topic_quiz_best_score"] == 100
    assert topics[topic_one]["topic_quiz_latest_score"] == 100
    assert topics[topic_one]["topic_quiz_count"] == 1
    assert topics[topic_one]["topic_quiz_best_correct"] == 3
    assert topics[topic_one]["topic_quiz_best_total"] == 3
    assert topics[topic_one]["topic_quiz_latest_correct"] == 3
    assert topics[topic_one]["topic_quiz_latest_total"] == 3
    assert topics[topic_two]["status"] == "not_started"
    assert topics[topic_two]["accuracy"] is None
    assert topics[topic_two]["missed"] == 0
    assert topics[topic_two]["topic_quiz_best_score"] is None
    assert topics[topic_two]["topic_quiz_latest_score"] is None
    assert topics[topic_two]["topic_quiz_count"] == 0
    assert topics[topic_two]["topic_quiz_best_correct"] is None
    assert topics[topic_two]["topic_quiz_best_total"] is None
    assert topics[topic_two]["topic_quiz_latest_correct"] is None
    assert topics[topic_two]["topic_quiz_latest_total"] is None

    entry = session_by_id(progress, session_id)
    assert entry["scope_kind"] == "single_topic"
    assert entry["scope_label"] == "Topic: Ownership"
    assert entry["topic_ids"] == [topic_one]
    assert entry["mode"] == "all"
    assert entry["score"] == 100
    assert entry["total"] == 3

    listing = client.get("/api/courses").json()["courses"]
    summary = next(item for item in listing if item["id"] == course_id)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert learning_stats(summary) == learning_stats(progress)
    assert learning_stats(detail) == learning_stats(progress)

    detail_topics = {item["id"]: item for item in detail["topics"]}
    expected_topic_keys = {
        "id",
        "title",
        "summary",
        "position",
        "subtopics",
        "has_note",
        "status",
        "accuracy",
        "answered",
        "total",
        "mastered",
        "missed",
        "topic_quiz_best_score",
        "topic_quiz_latest_score",
        "topic_quiz_count",
    }
    for topic_id in (topic_one, topic_two):
        assert expected_topic_keys <= set(detail_topics[topic_id])
        for key in expected_topic_keys - {
            "id",
            "title",
            "summary",
            "position",
            "subtopics",
            "has_note",
        }:
            assert detail_topics[topic_id][key] == topics[topic_id][key]


def test_topic_quiz_latest_and_best_raw_counts_use_submitted_order_and_snapshot(
    client: TestClient,
) -> None:
    """Topic quiz exposes latest/best correct/total from single-topic sessions."""
    course_id = make_course(client)
    topic_one, _qids_one = add_topic_questions(client, course_id, "Ownership", 3)
    topic_two, _ = add_topic_questions(client, course_id, "Borrowing", 2)

    submit_session(client, course_id, {"topic_ids": [topic_one]}, correct=3)
    submit_session(client, course_id, {"topic_ids": [topic_one]}, correct=1)
    # Later bank growth must not change the frozen snapshot totals of history.
    QuestionRepository(client.app.state.db).add_many(
        [
            Question(
                id="q_ownership_extra",
                course_id=course_id,
                topic_id=topic_one,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Ownership extra?",
                options=("a", "b"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    topics = {item["id"]: item for item in progress["topics"]}
    first = topics[topic_one]
    # First submit 3/3, second submit 1/3 -> latest is 1/3, best remains 3/3.
    assert first["topic_quiz_count"] == 2
    assert first["topic_quiz_latest_score"] == 33
    assert first["topic_quiz_latest_correct"] == 1
    assert first["topic_quiz_latest_total"] == 3
    assert first["topic_quiz_best_score"] == 100
    assert first["topic_quiz_best_correct"] == 3
    assert first["topic_quiz_best_total"] == 3
    second = topics[topic_two]
    assert second["topic_quiz_count"] == 0
    assert second["topic_quiz_latest_correct"] is None
    assert second["topic_quiz_latest_total"] is None
    assert second["topic_quiz_best_correct"] is None
    assert second["topic_quiz_best_total"] is None


def test_retry_missed_session_never_changes_full_or_topic_quiz_stats(client: TestClient) -> None:
    """A question_ids retry session is labeled Retry missed and only moves mastery."""
    course_id = make_course(client)
    topic_one, qids_one = add_topic_questions(client, course_id, "Ownership", 3)
    topic_two, qids_two = add_topic_questions(client, course_id, "Borrowing", 7)
    submit_session(client, course_id, {"topic_ids": [topic_one]})

    retry_id = submit_session(
        client,
        course_id,
        {"question_ids": [qids_one[0], qids_two[0]]},
    )
    progress = client.get(f"/api/courses/{course_id}/progress").json()

    entry = session_by_id(progress, retry_id)
    assert entry["scope_kind"] == "retry"
    assert entry["scope_label"] == "Retry missed"
    assert entry["topic_ids"] == []
    assert entry["mode"] == "all"
    assert entry["score"] == 100
    assert entry["total"] == 2

    assert progress["full_quiz_best_score"] is None
    assert progress["full_quiz_latest_score"] is None
    assert progress["full_quiz_count"] == 0
    assert progress["mixed_sample_count"] == 0
    assert progress["best_score"] is None
    assert progress["sessions_submitted"] == 2
    assert progress["questions_mastered"] == 4
    assert progress["questions_seen"] == 4
    assert progress["questions_missed"] == 0
    assert progress["mastery_pct"] == 40

    topics = {item["id"]: item for item in progress["topics"]}
    assert topics[topic_one]["topic_quiz_best_score"] == 100
    assert topics[topic_one]["topic_quiz_latest_score"] == 100
    assert topics[topic_one]["topic_quiz_count"] == 1
    # Retry practice targeting topic two's question is not a topic quiz.
    assert topics[topic_two]["topic_quiz_best_score"] is None
    assert topics[topic_two]["topic_quiz_latest_score"] is None
    assert topics[topic_two]["topic_quiz_count"] == 0


def test_mixed_sample_and_full_course_quiz_stats_stay_separate(client: TestClient) -> None:
    """Quick mixed samples and full-course quizzes track separate headline scores."""
    course_id = make_course(client)
    all_question_ids: list[str] = []
    for title in ("Ownership", "Borrowing", "Lifetimes", "Traits"):
        _topic_id, qids = add_topic_questions(client, course_id, title, 10)
        all_question_ids.extend(qids)

    first_sample = submit_session(client, course_id, {"count": 10}, correct=8)
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entry = session_by_id(progress, first_sample)
    assert entry["scope_kind"] == "mixed_sample"
    assert entry["scope_label"] == "10-question practice"
    assert entry["topic_ids"] == []
    assert entry["mode"] == "all"
    assert entry["score"] == 80
    assert progress["mixed_sample_best_score"] == 80
    assert progress["mixed_sample_latest_score"] == 80
    assert progress["mixed_sample_avg_score"] == 80
    assert progress["mixed_sample_count"] == 1
    assert progress["full_quiz_best_score"] is None
    assert progress["full_quiz_latest_score"] is None
    assert progress["full_quiz_count"] == 0
    assert progress["best_score"] is None
    assert progress["questions_mastered"] == 8
    assert progress["questions_seen"] == 10
    assert progress["questions_missed"] == 2
    assert progress["mastery_pct"] == 20

    second_sample = submit_session(client, course_id, {"count": 10}, correct=7)
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    second_entry = session_by_id(progress, second_sample)
    assert second_entry["scope_kind"] == "mixed_sample"
    assert second_entry["scope_label"] == "10-question practice"
    assert progress["mixed_sample_best_score"] == 80
    assert progress["mixed_sample_latest_score"] == 70
    assert progress["mixed_sample_avg_score"] == 75
    assert progress["mixed_sample_count"] == 2
    assert progress["full_quiz_best_score"] is None
    assert progress["full_quiz_count"] == 0

    # Full-course quiz covers all 40 questions: 29/40 rounds to 72%.
    full_id = submit_session(client, course_id, {}, correct=29)
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    full_entry = session_by_id(progress, full_id)
    assert full_entry["scope_kind"] == "full_course"
    assert full_entry["scope_label"] == "Full course"
    assert full_entry["topic_ids"] == []
    assert full_entry["mode"] == "all"
    assert full_entry["score"] == 72
    assert full_entry["total"] == 40
    assert progress["full_quiz_best_score"] == 72
    assert progress["full_quiz_latest_score"] == 72
    assert progress["full_quiz_count"] == 1
    assert progress["best_score"] == 72
    # Short practice stats are untouched by the full-course attempt.
    assert progress["mixed_sample_best_score"] == 80
    assert progress["mixed_sample_latest_score"] == 70
    assert progress["mixed_sample_avg_score"] == 75
    assert progress["mixed_sample_count"] == 2
    assert progress["questions_mastered"] == 29
    assert progress["questions_seen"] == 40
    assert progress["questions_missed"] == 11
    assert progress["mastery_pct"] == 72
    assert progress["sessions_submitted"] == 3
    assert len(all_question_ids) == 40

    listing = client.get("/api/courses").json()["courses"]
    summary = next(item for item in listing if item["id"] == course_id)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert learning_stats(summary) == learning_stats(progress)
    assert learning_stats(detail) == learning_stats(progress)


def test_selecting_every_topic_matches_empty_topic_filter(client: TestClient) -> None:
    """Checking all course topics stores no topic scope and acts like no filter."""
    course_id = make_course(client)
    topic_one, qids_one = add_topic_questions(client, course_id, "Ownership", 5)
    topic_two, qids_two = add_topic_questions(client, course_id, "Borrowing", 5)
    all_qids = set(qids_one + qids_two)

    created = client.post(
        f"/api/courses/{course_id}/session",
        json={"topic_ids": [topic_one, topic_two]},
    )
    assert created.status_code == 201
    full_session_id = created.json()["session_id"]
    assert set(created.json()["question_ids"]) == all_qids
    row = client.app.state.db.query_one(
        "SELECT scope_json FROM quiz_sessions WHERE id = ?", (full_session_id,)
    )
    stored_scope = json.loads(row["scope_json"])
    assert "topic_ids" not in stored_scope
    assert stored_scope["course_id"] == course_id
    answers = {qid: "a" for qid in created.json()["question_ids"]}
    submitted = client.post(f"/api/sessions/{full_session_id}/results", json={"answers": answers})
    assert submitted.status_code == 200

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    full_entry = session_by_id(progress, full_session_id)
    assert full_entry["scope_kind"] == "full_course"
    assert full_entry["scope_label"] == "Full course"
    assert full_entry["topic_ids"] == []
    assert full_entry["mode"] == "all"
    assert progress["full_quiz_best_score"] == 100
    assert progress["full_quiz_count"] == 1
    assert progress["mixed_sample_count"] == 0

    mixed = client.post(
        f"/api/courses/{course_id}/session",
        json={"topic_ids": [topic_one, topic_two], "count": 4},
    )
    assert mixed.status_code == 201
    assert len(mixed.json()["question_ids"]) == 4
    mixed_row = client.app.state.db.query_one(
        "SELECT scope_json FROM quiz_sessions WHERE id = ?", (mixed.json()["session_id"],)
    )
    assert "topic_ids" not in json.loads(mixed_row["scope_json"])
    mixed_answers = {qid: "a" for qid in mixed.json()["question_ids"]}
    client.post(
        f"/api/sessions/{mixed.json()['session_id']}/results",
        json={"answers": mixed_answers},
    )

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    mixed_entry = session_by_id(progress, mixed.json()["session_id"])
    assert mixed_entry["scope_kind"] == "mixed_sample"
    assert mixed_entry["scope_label"] == "4-question practice"
    assert mixed_entry["topic_ids"] == []
    assert progress["mixed_sample_best_score"] == 100
    assert progress["mixed_sample_count"] == 1
    # Full-course stats only include the full-course session.
    assert progress["full_quiz_count"] == 1
    assert progress["full_quiz_best_score"] == 100


def test_multi_topic_scope_and_draft_session_progress_fields(client: TestClient) -> None:
    """Multi-topic sessions stay out of topic quizzes; drafts set has_draft_session."""
    course_id = make_course(client)
    topic_one, _ = add_topic_questions(client, course_id, "Ownership", 4)
    topic_two, _ = add_topic_questions(client, course_id, "Borrowing", 4)
    topic_three, _ = add_topic_questions(client, course_id, "Lifetimes", 4)

    single_id = submit_session(client, course_id, {"topic_ids": [topic_one]})
    multi_id = submit_session(
        client,
        course_id,
        {"topic_ids": [topic_one, topic_two]},
        correct=6,
    )
    draft_payload = client.post(f"/api/courses/{course_id}/session", json={"count": 3})
    assert draft_payload.status_code == 201
    draft_id = draft_payload.json()["session_id"]
    draft_qid = draft_payload.json()["question_ids"][0]
    saved = client.post(f"/api/sessions/{draft_id}/draft", json={"answers": {draft_qid: "a"}})
    assert saved.status_code == 200

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    single_entry = session_by_id(progress, single_id)
    assert single_entry["scope_kind"] == "single_topic"
    assert single_entry["scope_label"] == "Topic: Ownership"
    assert single_entry["topic_ids"] == [topic_one]
    multi_entry = session_by_id(progress, multi_id)
    assert multi_entry["scope_kind"] == "multi_topic"
    assert multi_entry["scope_label"] == "2 topics"
    assert multi_entry["topic_ids"] == [topic_one, topic_two]
    assert multi_entry["mode"] == "all"
    assert multi_entry["score"] == 75
    assert multi_entry["total"] == 8
    draft_entry = session_by_id(progress, draft_id)
    assert draft_entry["submitted"] is False
    assert draft_entry["answered"] == 1
    assert draft_entry["total"] == 3
    assert draft_entry["score"] is None
    assert draft_entry["has_draft"] is True
    assert draft_entry["scope_kind"] == "mixed_sample"
    assert draft_entry["scope_label"] == "3-question practice"
    assert draft_entry["topic_ids"] == []
    assert draft_entry["mode"] == "all"

    required_entry_keys = {
        "id",
        "created_at",
        "started_at",
        "last_interacted_at",
        "submitted_at",
        "submitted",
        "answered",
        "total",
        "score",
        "has_draft",
        "scope_kind",
        "scope_label",
        "topic_ids",
        "mode",
    }
    for entry in progress["sessions"]:
        assert required_entry_keys <= set(entry)

    # Multi-topic and draft sessions never pollute full/mixed/topic quiz stats.
    assert progress["full_quiz_best_score"] is None
    assert progress["full_quiz_count"] == 0
    assert progress["mixed_sample_count"] == 0
    assert progress["sessions_submitted"] == 2
    assert progress["has_draft_session"] is True
    topics = {item["id"]: item for item in progress["topics"]}
    assert topics[topic_one]["topic_quiz_best_score"] == 100
    assert topics[topic_one]["topic_quiz_latest_score"] == 100
    assert topics[topic_one]["topic_quiz_count"] == 1
    for untouched in (topic_two, topic_three):
        assert topics[untouched]["topic_quiz_best_score"] is None
        assert topics[untouched]["topic_quiz_latest_score"] is None
        assert topics[untouched]["topic_quiz_count"] == 0

    listing = client.get("/api/courses").json()["courses"]
    summary = next(item for item in listing if item["id"] == course_id)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert summary["has_draft_session"] is True
    assert detail["has_draft_session"] is True
    assert learning_stats(summary) == learning_stats(progress)
    assert learning_stats(detail) == learning_stats(progress)


def test_progress_aggregates_include_sessions_beyond_twelve_item_cap(
    client: TestClient,
) -> None:
    """Aggregates scan every session even though history is capped at 12 rows."""
    course_id = make_course(client)
    add_topic_questions(client, course_id, "Solo", 1)
    session_ids = [
        submit_session(client, course_id, {}, correct=1 if index == 0 else 0) for index in range(13)
    ]

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert len(progress["sessions"]) == 12
    history_ids = [entry["id"] for entry in progress["sessions"]]
    assert session_ids[0] not in history_ids
    assert history_ids[0] == session_ids[12]
    assert all(entry["score"] == 0 for entry in progress["sessions"])

    assert progress["sessions_submitted"] == 13
    assert progress["full_quiz_count"] == 13
    # The best score lives in the oldest (13th) session beyond the cap.
    assert progress["full_quiz_best_score"] == 100
    assert progress["full_quiz_latest_score"] == 0
    assert progress["best_score"] == 100
    assert progress["question_count"] == 1
    assert progress["questions_seen"] == 1
    assert progress["questions_mastered"] == 0
    assert progress["questions_missed"] == 1
    assert progress["mastery_pct"] == 0


def test_progress_keeps_answered_draft_beyond_twelve_submitted_cap(
    client: TestClient,
) -> None:
    """An older answered draft stays in sessions even behind 12+ new submitted ones."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 1)
    draft_payload = client.post(f"/api/courses/{course_id}/session", json={})
    assert draft_payload.status_code == 201
    draft_id = str(draft_payload.json()["session_id"])
    saved = client.post(f"/api/sessions/{draft_id}/draft", json={"answers": {qids[0]: "a"}})
    assert saved.status_code == 200
    # Make the draft older than every submitted session so the old total cap
    # would have dropped it from history[:12].
    client.app.state.db.execute(
        "UPDATE quiz_sessions SET created_at = ? WHERE id = ?",
        ("2000-01-01T00:00:00+00:00", draft_id),
    )
    submitted_ids = [submit_session(client, course_id, {}, correct=1) for _ in range(13)]

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    sessions = progress["sessions"]
    submitted = [item for item in sessions if item["submitted"]]
    drafts = [item for item in sessions if not item["submitted"]]
    assert len(submitted) == 12
    assert len(drafts) == 1
    assert drafts[0]["id"] == draft_id
    assert drafts[0]["answered"] == 1
    assert drafts[0]["has_draft"] is True
    assert progress["has_draft_session"] is True
    # Submitted history keeps newest-first order and drops only the 13th oldest.
    assert [item["id"] for item in submitted] == list(reversed(submitted_ids[1:]))
    assert submitted_ids[0] not in {item["id"] for item in submitted}
    # Global newest-first ordering places the older draft after newer submissions.
    assert sessions[-1]["id"] == draft_id


def test_unassigned_question_totals_stay_consistent(client: TestClient) -> None:
    """Coverage/accuracy include unassigned bank questions consistently."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 2)
    db = client.app.state.db
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_unassigned",
                course_id=course_id,
                topic_id=None,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Unassigned question?",
                options=("a", "b", "c"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )
    created = client.post(
        f"/api/courses/{course_id}/session",
        json={"question_ids": [qids[0], "q_unassigned"]},
    )
    assert created.status_code == 201
    picked = [str(qid) for qid in created.json()["question_ids"]]
    answers = {qid: ("a" if qid == qids[0] else "b") for qid in picked}
    submitted = client.post(
        f"/api/sessions/{created.json()['session_id']}/results",
        json={"answers": answers},
    )
    assert submitted.status_code == 200
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["question_count"] == 3
    assert progress["questions_seen"] == 2
    assert progress["questions_mastered"] == 1
    assert progress["questions_missed"] == 1
    assert progress["unassigned_questions"] == {
        "total": 1,
        "answered": 1,
        "missed": 1,
    }
    assert progress["mastery_pct"] == 33
    assert progress["coverage_pct"] == 67
    assert progress["accuracy_pct"] == 50
    listing = client.get("/api/courses").json()["courses"]
    summary = next(item for item in listing if item["id"] == course_id)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert learning_stats(summary) == learning_stats(progress) == learning_stats(detail)


def test_single_topic_session_survives_topic_deletion_and_unassigned_totals(
    client: TestClient,
) -> None:
    """Deleting a persisted single-topic session's topic keeps progress readable."""
    course_id = make_course(client)
    topic_one, _qids_one = add_topic_questions(client, course_id, "Ownership", 2)
    topic_two, _qids_two = add_topic_questions(client, course_id, "Borrowing", 1)
    session_id = submit_session(client, course_id, {"topic_ids": [topic_one]})

    deleted = client.delete(f"/api/courses/{course_id}/topics/{topic_one}")
    assert deleted.status_code == 200
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entry = session_by_id(progress, session_id)
    assert entry["scope_kind"] == "single_topic"
    assert entry["scope_label"] == "Topic: Ownership"
    assert entry["topic_ids"] == [topic_one]
    assert entry["score"] == 100
    assert [topic["id"] for topic in progress["topics"]] == [topic_two]
    # Questions kept in the bank as unassigned still drive top-level totals.
    assert progress["question_count"] == 3
    assert progress["questions_seen"] == 2
    assert progress["questions_mastered"] == 2
    assert progress["coverage_pct"] == 67
    assert progress["accuracy_pct"] == 100
    assert progress["unassigned_questions"] == {
        "total": 2,
        "answered": 2,
        "missed": 0,
    }
    assert client.get(f"/api/courses/{course_id}").status_code == 200
    listing = client.get("/api/courses").json()["courses"]
    assert any(item["id"] == course_id for item in listing)


def test_single_topic_session_survives_when_only_its_topic_remains(
    client: TestClient,
) -> None:
    """A sibling deletion must not drop the persisted single-topic quiz bucket."""
    course_id = make_course(client)
    topic_one, _qids_one = add_topic_questions(client, course_id, "Ownership", 1)
    topic_two, _qids_two = add_topic_questions(client, course_id, "Borrowing", 1)
    session_id = submit_session(client, course_id, {"topic_ids": [topic_one]})
    assert client.delete(f"/api/courses/{course_id}/topics/{topic_two}").status_code == 200

    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entry = session_by_id(progress, session_id)
    assert entry["scope_kind"] == "single_topic"
    assert entry["scope_label"] == "Topic: Ownership"
    assert entry["topic_ids"] == [topic_one]
    topic = progress["topics"][0]
    assert topic["id"] == topic_one
    assert topic["topic_quiz_best_score"] == 100
    assert topic["topic_quiz_count"] == 1
    assert client.get(f"/api/courses/{course_id}").status_code == 200


def test_single_topic_session_survives_topic_merge(client: TestClient) -> None:
    """Merging away a persisted single-topic session's topic never crashes progress."""
    course_id = make_course(client)
    topic_one, _qids_one = add_topic_questions(client, course_id, "Ownership", 1)
    topic_two, _qids_two = add_topic_questions(client, course_id, "Borrowing", 2)
    session_id = submit_session(client, course_id, {"topic_ids": [topic_two]})

    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": topic_two, "target_topic_id": topic_one},
    )
    assert merged.status_code == 200
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entry = session_by_id(progress, session_id)
    assert entry["scope_kind"] == "single_topic"
    assert entry["scope_label"] == "Topic: Borrowing"
    assert entry["topic_ids"] == [topic_two]
    assert entry["score"] == 100
    assert progress["question_count"] == 3
    assert progress["questions_seen"] == 2
    assert progress["coverage_pct"] == 67
    assert progress["accuracy_pct"] == 100
    assert [topic["id"] for topic in progress["topics"]] == [topic_one]
    assert client.get(f"/api/courses/{course_id}").status_code == 200
    assert client.get("/api/courses").status_code == 200
