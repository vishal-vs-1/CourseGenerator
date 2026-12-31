"""Integration regressions for session snapshots, timers, scopes, and backups.

Covers atomic concurrent submission, immutable question snapshots for open and
submitted sessions, server-side timer expiry enforcement, shuffle options,
unassigned/topic scope eligibility, interaction timestamps, and exact backup
round-trips for session history.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repos.sessions import SessionRepository
from course_generator.storage.repositories import (
    QuestionRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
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


def add_topic(client: TestClient, course_id: str, title: str = "Ownership") -> str:
    """Create one merged topic and return its id."""
    return TopicRepository(client.app.state.db).create_topic(
        course_id, title, f"Summary for {title}."
    )


def add_questions(
    client: TestClient,
    course_id: str,
    topic_id: str | None,
    count: int = 2,
    *,
    label: str = "Ownership",
    options: tuple[str, ...] = ("a", "b", "c"),
    answer: str = "a",
) -> list[str]:
    """Insert ``count`` MCQ questions and return their ids in insertion order."""
    questions: list[Question] = []
    for index in range(count):
        questions.append(
            Question(
                id=f"q_{label.lower().replace(' ', '_')}_{index}",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt=f"{label} question {index}?",
                options=options,
                answer=answer,
                explanation=f"Because {answer}.",
                difficulty=2,
                source_ref=None,
            )
        )
    QuestionRepository(client.app.state.db).add_many(questions, PROMPT_VERSION)
    return [question.id for question in questions]


def create_session(client: TestClient, course_id: str, payload: dict[str, Any]) -> str:
    """Create a session and return its id."""
    response = client.post(f"/api/courses/{course_id}/session", json=payload)
    assert response.status_code == 201, response.text
    return str(response.json()["session_id"])


def expire_session(client: TestClient, session_id: str) -> None:
    """Force a session's server-side timer deadline into the past."""
    past = (datetime.now(UTC) - timedelta(seconds=5)).isoformat(timespec="microseconds")
    client.app.state.db.execute(
        "UPDATE quiz_sessions SET timer_expires_at = ? WHERE id = ?",
        (past, session_id),
    )


def test_simultaneous_submissions_count_stats_once(client: TestClient) -> None:
    """Concurrent POSTs to /results grade once and never double-count stats."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    q0, q1 = add_questions(client, course_id, topic_id, 2)
    session_id = create_session(client, course_id, {"question_ids": [q0, q1]})
    answers = {q0: "a", q1: "b"}
    barrier = threading.Barrier(2)
    outcomes: dict[int, tuple[int, dict[str, Any]]] = {}

    def _submit(index: int) -> None:
        barrier.wait(timeout=5)
        response = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
        outcomes[index] = (response.status_code, response.json())

    threads = [threading.Thread(target=_submit, args=(index,)) for index in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=15)
        assert not thread.is_alive()

    assert set(outcomes) == {0, 1}
    for status_code, payload in outcomes.values():
        assert status_code == 200
        by_id = {item["question"]["id"]: item for item in payload["results"]}
        assert by_id[q0]["correct"] is True
        assert by_id[q1]["correct"] is False
    assert outcomes[0][1]["results"] == outcomes[1][1]["results"]

    rows = client.app.state.db.query(
        "SELECT question_id, times_seen, correct, wrong FROM question_stats"
    )
    stats = {str(row["question_id"]): dict(row) for row in rows}
    assert stats[q0]["times_seen"] == 1
    assert stats[q0]["correct"] == 1
    assert stats[q0]["wrong"] == 0
    assert stats[q1]["times_seen"] == 1
    assert stats[q1]["correct"] == 0
    assert stats[q1]["wrong"] == 1


def test_edit_options_and_answer_keeps_open_session_and_original_grading(
    client: TestClient,
) -> None:
    """Editing options 3->2 and changing the answer never breaks or regrades a session."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1)
    session_id = create_session(client, course_id, {"question_ids": [q0]})

    edited = client.patch(f"/api/questions/{q0}", json={"options": ["x", "y"], "answer": "x"})
    assert edited.status_code == 200, edited.text

    reopened = client.get(f"/api/sessions/{session_id}")
    assert reopened.status_code == 200, reopened.text
    body = reopened.json()
    assert len(body["items"]) == 1
    item = body["items"][0]
    assert item["question"]["options"] == ["a", "b", "c"]
    assert item["question"]["answer"] == "a"
    assert len(item["options"]) == 3
    assert set(item["options"]) == {"a", "b", "c"}

    graded = client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "a"}})
    assert graded.status_code == 200, graded.text
    result = graded.json()["results"][0]
    assert result["correct"] is True
    # Review repeats the session's shuffled option order, not canonical bank order.
    assert result["question"]["options"] == item["options"]
    assert result["question"]["answer"] == "a"


def test_delete_question_keeps_submitted_and_active_sessions_accessible(
    client: TestClient,
) -> None:
    """Deleting a question preserves both submitted results and active snapshot items."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1)
    submitted_id = create_session(client, course_id, {"question_ids": [q0]})
    submitted = client.post(f"/api/sessions/{submitted_id}/results", json={"answers": {q0: "a"}})
    assert submitted.status_code == 200
    before_results = client.get(f"/api/sessions/{submitted_id}/results").json()
    draft_id = create_session(client, course_id, {"question_ids": [q0]})
    saved = client.post(f"/api/sessions/{draft_id}/draft", json={"answers": {q0: "b"}})
    assert saved.status_code == 200

    assert client.delete(f"/api/questions/{q0}").status_code == 200

    submitted_session = client.get(f"/api/sessions/{submitted_id}")
    assert submitted_session.status_code == 200
    submitted_body = submitted_session.json()
    assert submitted_body["submitted"] is True
    assert [item["question"]["id"] for item in submitted_body["items"]] == [q0]
    assert client.get(f"/api/sessions/{submitted_id}/results").json() == before_results
    assert client.get(f"/api/sessions/{submitted_id}/results").status_code == 200

    active_session = client.get(f"/api/sessions/{draft_id}")
    assert active_session.status_code == 200
    active_body = active_session.json()
    assert active_body["draft_answers"] == {q0: "b"}
    assert [item["question"]["id"] for item in active_body["items"]] == [q0]

    # The active snapshot session can still be graded even after its live
    # question was deleted (stats update is skipped for the missing FK row).
    graded = client.post(f"/api/sessions/{draft_id}/results", json={"answers": {q0: "a"}})
    assert graded.status_code == 200, graded.text
    result = graded.json()["results"][0]
    assert result["question"]["id"] == q0
    assert result["correct"] is True
    assert client.get(f"/api/sessions/{draft_id}/results").status_code == 200


def test_expired_timer_locks_draft_and_grades_persisted_draft(client: TestClient) -> None:
    """Late drafts are locked; late submits grade the stored draft, idempotently."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1, options=("a", "b"))
    session_id = create_session(client, course_id, {"question_ids": [q0], "timer_seconds": 60})
    saved = client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {q0: "a"}, "current_index": 0, "flags": [q0]},
    )
    assert saved.status_code == 200
    db = client.app.state.db
    before = db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
    assert before["last_interacted_at"] is not None
    expire_session(client, session_id)

    late_draft = client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {q0: "b"}, "current_index": 1, "flags": []},
    )
    assert late_draft.status_code == 200
    assert late_draft.json() == {"ok": True, "locked": True}
    after_draft = db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
    assert after_draft["draft_answers_json"] == before["draft_answers_json"]
    assert after_draft["current_index"] == before["current_index"]
    assert after_draft["flags_json"] == before["flags_json"]
    assert after_draft["last_interacted_at"] == before["last_interacted_at"]

    late_submit = client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "b"}})
    assert late_submit.status_code == 200, late_submit.text
    first_results = late_submit.json()["results"]
    assert len(first_results) == 1
    assert first_results[0]["chosen"] == "a"
    assert first_results[0]["correct"] is True
    stats = db.query(
        "SELECT times_seen, correct, wrong FROM question_stats WHERE question_id = ?",
        (q0,),
    )
    assert [dict(row) for row in stats] == [{"times_seen": 1, "correct": 1, "wrong": 0}]

    retry = client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "b"}})
    assert retry.status_code == 200
    assert retry.json()["results"] == first_results
    assert retry.json()["newly_mastered_topic_ids"] == []
    stats_after = db.query(
        "SELECT times_seen, correct, wrong FROM question_stats WHERE question_id = ?",
        (q0,),
    )
    assert [dict(row) for row in stats_after] == [{"times_seen": 1, "correct": 1, "wrong": 0}]
    assert client.get(f"/api/sessions/{session_id}/results").json()["results"] == first_results


def test_expired_timer_with_empty_draft_grades_skipped(client: TestClient) -> None:
    """An expired timed session with no draft ignores late answers and skips stats."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1, options=("a", "b"))
    session_id = create_session(client, course_id, {"question_ids": [q0], "timer_seconds": 60})
    expire_session(client, session_id)

    late_submit = client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "a"}})
    assert late_submit.status_code == 200
    results = late_submit.json()["results"]
    assert results[0]["chosen"] == ""
    assert results[0]["correct"] is False
    db = client.app.state.db
    rows = db.query("SELECT * FROM question_stats WHERE question_id = ?", (q0,))
    assert rows == []
    retry = client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "a"}})
    assert retry.status_code == 200
    assert retry.json()["results"] == results
    assert db.query("SELECT * FROM question_stats WHERE question_id = ?", (q0,)) == []


def test_draft_and_submit_stamp_last_interacted_and_keep_created_at(
    client: TestClient,
) -> None:
    """created_at stays the start time while draft/submit update interaction stamps."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1, options=("a", "b"))
    session_id = create_session(client, course_id, {"question_ids": [q0]})
    db = client.app.state.db
    created_row = db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
    assert created_row["created_at"]
    assert created_row["last_interacted_at"] is None
    assert created_row["submitted_at"] is None

    assert (
        client.post(f"/api/sessions/{session_id}/draft", json={"answers": {q0: "a"}}).status_code
        == 200
    )
    drafted = db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
    assert drafted["created_at"] == created_row["created_at"]
    assert drafted["last_interacted_at"] is not None
    assert drafted["submitted_at"] is None

    assert (
        client.post(f"/api/sessions/{session_id}/results", json={"answers": {q0: "a"}}).status_code
        == 200
    )
    submitted = db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
    assert submitted["created_at"] == created_row["created_at"]
    assert submitted["submitted_at"] is not None
    assert submitted["last_interacted_at"] == submitted["submitted_at"]


def test_session_shuffle_flags_control_question_and_option_order(
    client: TestClient,
) -> None:
    """shuffle_questions=False keeps pool order; shuffle_answers=False keeps identity."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    qids = add_questions(client, course_id, topic_id, 3)
    bank_order = [
        question.id
        for question in QuestionRepository(client.app.state.db).list_for_course(course_id)
    ]
    session_id = create_session(
        client,
        course_id,
        {"count": 2, "shuffle_questions": False, "shuffle_answers": False},
    )
    created = client.get(f"/api/sessions/{session_id}").json()
    assert [item["question"]["id"] for item in created["items"]] == bank_order[:2]
    for item in created["items"]:
        assert item["options"] == item["question"]["options"]
    row = client.app.state.db.query_one(
        "SELECT option_orders_json FROM quiz_sessions WHERE id = ?", (session_id,)
    )
    orders = json.loads(row["option_orders_json"])
    for qid in bank_order[:2]:
        assert orders[qid] == [0, 1, 2]

    capped = create_session(
        client,
        course_id,
        {"count": 2, "shuffle_questions": False, "shuffle_answers": True},
    )
    capped_body = client.get(f"/api/sessions/{capped}").json()
    assert len(capped_body["items"]) == 2
    full = create_session(
        client,
        course_id,
        {"count": 99, "shuffle_questions": False, "shuffle_answers": False},
    )
    full_body = client.get(f"/api/sessions/{full}").json()
    assert {item["question"]["id"] for item in full_body["items"]} == set(qids)


def test_results_replay_session_question_and_option_order(client: TestClient) -> None:
    """Review returns the same question order and options the session showed."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    add_questions(client, course_id, topic_id, 3)
    session_id = create_session(
        client,
        course_id,
        {"shuffle_questions": False, "shuffle_answers": True},
    )
    db = client.app.state.db
    initial_items = client.get(f"/api/sessions/{session_id}").json()["items"]
    question_ids = [item["question"]["id"] for item in initial_items]
    assert len(question_ids) == 3
    orders = {qid: [2, 0, 1] for qid in question_ids}
    db.execute(
        "UPDATE quiz_sessions SET option_orders_json = ? WHERE id = ?",
        (json.dumps(orders), session_id),
    )

    review_source = client.get(f"/api/sessions/{session_id}").json()["items"]
    assert [item["question"]["id"] for item in review_source] == question_ids
    assert all(item["options"] == ["c", "a", "b"] for item in review_source)

    answers = {qid: "a" for qid in question_ids}
    submitted = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
    assert submitted.status_code == 200
    submitted_results = submitted.json()["results"]
    assert [item["question"]["id"] for item in submitted_results] == question_ids
    for item in submitted_results:
        assert item["question"]["options"] == ["c", "a", "b"]
        assert item["question"]["answer"] == "a"
        assert item["correct"] is True

    fetched = client.get(f"/api/sessions/{session_id}/results")
    assert fetched.status_code == 200
    assert fetched.json()["results"] == submitted_results

    # An older stored snapshot whose entries are out of order still reviews in
    # the session's frozen question sequence.
    stored = db.query_one("SELECT results_json FROM quiz_sessions WHERE id = ?", (session_id,))
    reversed_results = list(reversed(json.loads(stored["results_json"])))
    db.execute(
        "UPDATE quiz_sessions SET results_json = ? WHERE id = ?",
        (json.dumps(reversed_results), session_id),
    )
    reordered = client.get(f"/api/sessions/{session_id}/results").json()["results"]
    assert [item["question"]["id"] for item in reordered] == question_ids


def test_topic_scope_handles_unassigned_and_preserves_single_topic(
    client: TestClient,
) -> None:
    """Unassigned is selectable and topic scopes never absorb unassigned questions."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    topic_qids = add_questions(client, course_id, topic_id, 2, label="Ownership")
    unassigned_qids = add_questions(client, course_id, None, 1, label="Unassigned")

    topic_session = create_session(client, course_id, {"question_ids": [], "topic_ids": [topic_id]})
    topic_created = client.get(f"/api/sessions/{topic_session}").json()
    assert {item["question"]["id"] for item in topic_created["items"]} == set(topic_qids)
    row = client.app.state.db.query_one(
        "SELECT scope_json, scope_kind FROM quiz_sessions WHERE id = ?",
        (topic_session,),
    )
    assert json.loads(row["scope_json"])["topic_ids"] == [topic_id]
    assert row["scope_kind"] == "single_topic"

    unassigned_session = create_session(client, course_id, {"topic_ids": ["__unassigned__"]})
    unassigned_created = client.get(f"/api/sessions/{unassigned_session}").json()
    assert [item["question"]["id"] for item in unassigned_created["items"]] == unassigned_qids

    other_topic = add_topic(client, course_id, "Borrowing")
    add_questions(client, course_id, other_topic, 1, label="Borrowing")
    all_topics_session = create_session(client, course_id, {"topic_ids": [topic_id, other_topic]})
    all_topics_created = client.get(f"/api/sessions/{all_topics_session}").json()
    selected_ids = {item["question"]["id"] for item in all_topics_created["items"]}
    assert selected_ids.isdisjoint(unassigned_qids)
    assert set(topic_qids) <= selected_ids

    # Without unassigned questions, selecting the only topic still normalizes
    # to the whole-course scope exactly as before.
    clean_course = make_course(client, "Clean")
    clean_topic = add_topic(client, clean_course)
    add_questions(client, clean_course, clean_topic, 2, label="Clean")
    normalized = create_session(client, clean_course, {"topic_ids": [clean_topic]})
    normalized_row = client.app.state.db.query_one(
        "SELECT scope_json, scope_kind FROM quiz_sessions WHERE id = ?", (normalized,)
    )
    assert "topic_ids" not in json.loads(normalized_row["scope_json"])
    assert normalized_row["scope_kind"] == "full_course"


def test_export_import_roundtrips_exact_session_dates_and_snapshots(
    client: TestClient,
) -> None:
    """Backup restore keeps exact started/submitted/interacted dates and snapshots."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    q0, q1 = add_questions(client, course_id, topic_id, 2)
    submitted_id = create_session(
        client,
        course_id,
        {"question_ids": [q0, q1], "timer_seconds": 60, "shuffle_answers": False},
    )
    submitted = client.post(
        f"/api/sessions/{submitted_id}/results",
        json={"answers": {q0: "a", q1: "a"}},
    )
    assert submitted.status_code == 200
    draft_id = create_session(client, course_id, {"question_ids": [q0], "timer_seconds": 60})
    assert (
        client.post(
            f"/api/sessions/{draft_id}/draft",
            json={"answers": {q0: "b"}, "current_index": 0, "flags": [q0]},
        ).status_code
        == 200
    )

    db = client.app.state.db
    created_at = "2024-02-01T09:00:00.000000+00:00"
    submitted_at = "2024-02-01T09:30:00.000000+00:00"
    interacted_at = "2024-02-01T09:29:00.000000+00:00"
    timer_expires_at = "2024-02-01T10:00:00.000000+00:00"
    db.execute(
        "UPDATE quiz_sessions SET created_at = ?, submitted_at = ?,"
        " last_interacted_at = ?, timer_expires_at = ? WHERE id = ?",
        (created_at, submitted_at, interacted_at, timer_expires_at, submitted_id),
    )
    draft_created_at = "2024-02-03T08:00:00.000000+00:00"
    draft_interacted_at = "2024-02-03T08:05:00.000000+00:00"
    draft_timer = "2024-02-03T08:15:00.000000+00:00"
    db.execute(
        "UPDATE quiz_sessions SET created_at = ?, submitted_at = NULL,"
        " last_interacted_at = ?, timer_expires_at = ? WHERE id = ?",
        (draft_created_at, draft_interacted_at, draft_timer, draft_id),
    )
    before_results = client.get(f"/api/sessions/{submitted_id}/results").json()
    source_rows = {
        str(row["id"]): dict(row)
        for row in db.query(
            "SELECT * FROM quiz_sessions WHERE json_extract(scope_json, '$.course_id') = ?",
            (course_id,),
        )
    }
    source_snapshots = {
        sid: json.loads(row["question_snapshots_json"]) for sid, row in source_rows.items()
    }
    assert set(source_snapshots[submitted_id]) == {q0, q1}

    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    snapshot = exported.json()
    dumped = {row["id"]: row for row in snapshot["sessions"]}
    assert dumped[submitted_id]["created_at"] == created_at
    assert dumped[submitted_id]["submitted_at"] == submitted_at
    assert dumped[submitted_id]["last_interacted_at"] == interacted_at
    assert dumped[submitted_id]["timer_expires_at"] == timer_expires_at
    assert dumped[submitted_id]["scope_kind"] == "retry"
    assert dumped[submitted_id]["question_bank_size"] == 2
    assert dumped[submitted_id]["newly_mastered_topic_ids"] == [topic_id]
    assert dumped[submitted_id]["question_snapshots"] == source_snapshots[submitted_id]
    assert dumped[submitted_id]["question_snapshots_json"] == source_snapshots[submitted_id]
    assert dumped[draft_id]["created_at"] == draft_created_at
    assert dumped[draft_id]["last_interacted_at"] == draft_interacted_at
    assert dumped[draft_id]["timer_expires_at"] == draft_timer
    assert dumped[draft_id]["question_snapshots"] == source_snapshots[draft_id]

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201, imported.text
    new_course_id = imported.json()["id"]
    new_questions = client.get(f"/api/courses/{new_course_id}/quiz").json()["questions"]
    new_qid_by_prompt = {item["prompt"]: item["id"] for item in new_questions}
    new_q0 = new_qid_by_prompt["Ownership question 0?"]
    new_q1 = new_qid_by_prompt["Ownership question 1?"]
    new_topics = client.get(f"/api/courses/{new_course_id}/quiz").json()["topics"]
    new_topic_id = new_topics[0]["id"]

    new_rows = db.query(
        "SELECT * FROM quiz_sessions WHERE json_extract(scope_json, '$.course_id') = ?",
        (new_course_id,),
    )
    assert len(new_rows) == 2
    new_submitted = next(row for row in new_rows if row["submitted_at"])
    new_draft = next(row for row in new_rows if not row["submitted_at"])
    assert new_submitted["created_at"] == created_at
    assert new_submitted["submitted_at"] == submitted_at
    assert new_submitted["last_interacted_at"] == interacted_at
    assert new_submitted["timer_expires_at"] == timer_expires_at
    assert new_submitted["scope_kind"] == "retry"
    assert new_submitted["question_bank_size"] == 2
    assert json.loads(new_submitted["newly_mastered_topic_ids_json"]) == [new_topic_id]
    imported_snapshots = json.loads(new_submitted["question_snapshots_json"])
    assert set(imported_snapshots) == {new_q0, new_q1}
    assert imported_snapshots[new_q0]["prompt"] == "Ownership question 0?"
    assert imported_snapshots[new_q0]["options"] == ["a", "b", "c"]
    assert imported_snapshots[new_q0]["answer"] == "a"
    assert imported_snapshots[new_q0]["course_id"] == new_course_id
    assert imported_snapshots[new_q0]["topic_id"] == new_topic_id
    imported_results = client.get(f"/api/sessions/{new_submitted['id']}/results").json()
    assert imported_results["submitted"] is True
    expected_by_prompt = {
        item["question"]["prompt"]: (
            item["chosen"],
            item["correct"],
            item["question"]["options"],
            item["question"]["answer"],
        )
        for item in before_results["results"]
    }
    assert {
        item["question"]["prompt"]: (
            item["chosen"],
            item["correct"],
            item["question"]["options"],
            item["question"]["answer"],
        )
        for item in imported_results["results"]
    } == expected_by_prompt

    assert new_draft["created_at"] == draft_created_at
    assert new_draft["submitted_at"] is None
    assert new_draft["last_interacted_at"] == draft_interacted_at
    assert new_draft["timer_expires_at"] == draft_timer
    draft_snapshots = json.loads(new_draft["question_snapshots_json"])
    assert set(draft_snapshots) == {new_q0}
    new_draft_session = client.get(f"/api/sessions/{new_draft['id']}")
    assert new_draft_session.status_code == 200
    assert new_draft_session.json()["draft_answers"] == {new_q0: "b"}
    assert new_draft_session.json()["flags"] == [new_q0]


def test_session_grades_short_accepted_answers_and_skips_rubric_stats(
    client: TestClient,
) -> None:
    """Exact short answers accept stored alternatives; rubric items stay ungraded."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    questions = [
        Question(
            id="q_short_gzip",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.SHORT,
            prompt="Which compressor is fastest for tiny payloads?",
            options=(),
            answer="gzip",
            explanation="CPU cost dominates for tiny payloads.",
            difficulty=1,
            source_ref=None,
            category="recall",
            objective="Name the fastest codec for tiny payloads.",
            section="Compression basics",
            accepted_answers=("GNU zip", "gzip"),
        ),
        Question(
            id="q_rubric_ownership",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.SHORT,
            prompt="Explain how a move affects the original binding.",
            options=(),
            answer="A move transfers ownership and invalidates the original binding.",
            explanation="Moves avoid double frees by leaving the source unusable.",
            difficulty=3,
            source_ref=None,
            category="analysis",
            objective="Explain ownership transfer.",
            section="Moves",
            grading="rubric",
            rubric=("Mentions ownership transfer.", "Mentions source invalidation."),
        ),
    ]
    QuestionRepository(client.app.state.db).add_many(questions, PROMPT_VERSION)
    session_id = create_session(
        client,
        course_id,
        {
            "question_ids": ["q_short_gzip", "q_rubric_ownership"],
            "shuffle_questions": False,
            "shuffle_answers": False,
        },
    )
    items = client.get(f"/api/sessions/{session_id}").json()["items"]
    short_payload = items[0]["question"]
    rubric_payload = items[1]["question"]
    assert short_payload["accepted_answers"] == ["GNU zip", "gzip"]
    assert short_payload["grading"] == "exact"
    assert short_payload["rubric"] == []
    assert short_payload["option_feedback"] == {}
    assert short_payload["category"] == "recall"
    assert rubric_payload["grading"] == "rubric"
    assert rubric_payload["rubric"] == [
        "Mentions ownership transfer.",
        "Mentions source invalidation.",
    ]
    assert rubric_payload["accepted_answers"] == []

    graded = client.post(
        f"/api/sessions/{session_id}/results",
        json={
            "answers": {
                "q_short_gzip": "  GNU ZIP! ",
                "q_rubric_ownership": "anything typed",
            }
        },
    )
    assert graded.status_code == 200, graded.text
    by_id = {item["question"]["id"]: item for item in graded.json()["results"]}
    assert by_id["q_short_gzip"]["correct"] is True
    assert "pending_self_assessment" not in by_id["q_short_gzip"]
    assert by_id["q_rubric_ownership"]["correct"] is False
    assert by_id["q_rubric_ownership"]["pending_self_assessment"] is True

    stats = client.app.state.db.query(
        "SELECT question_id, times_seen, correct, wrong FROM question_stats"
    )
    assert [dict(row) for row in stats] == [
        {"question_id": "q_short_gzip", "times_seen": 1, "correct": 1, "wrong": 0}
    ]

    stored = client.get(f"/api/sessions/{session_id}/results").json()["results"]
    stored_by_id = {item["question"]["id"]: item for item in stored}
    assert stored_by_id["q_rubric_ownership"]["pending_self_assessment"] is True
    retry = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {"q_short_gzip": "wrong", "q_rubric_ownership": "changed"}},
    )
    assert retry.status_code == 200
    assert {item["question"]["id"]: item for item in retry.json()["results"]} == stored_by_id


def test_legacy_session_without_snapshot_falls_back_to_live_bank_safely(
    client: TestClient,
) -> None:
    """Pre-migration rows keep working and invalid option orders fall back to identity."""
    course_id = make_course(client)
    topic_id = add_topic(client, course_id)
    (q0,) = add_questions(client, course_id, topic_id, 1)
    db = client.app.state.db
    legacy = SessionRepository(db).create(
        json.dumps({"course_id": course_id}),
        7,
        [q0],
        {q0: [2, 1, 0]},
    )
    before_edit = client.get(f"/api/sessions/{legacy.id}")
    assert before_edit.status_code == 200
    assert before_edit.json()["items"][0]["options"] == ["c", "b", "a"]

    edited = client.patch(f"/api/questions/{q0}", json={"options": ["a", "b"], "answer": "a"})
    assert edited.status_code == 200
    after_edit = client.get(f"/api/sessions/{legacy.id}")
    assert after_edit.status_code == 200
    assert after_edit.json()["items"][0]["options"] == ["a", "b"]

    graded = client.post(f"/api/sessions/{legacy.id}/results", json={"answers": {q0: "a"}})
    assert graded.status_code == 200
    assert graded.json()["results"][0]["correct"] is True
    assert graded.json()["results"][0]["question"]["options"] == ["a", "b"]
