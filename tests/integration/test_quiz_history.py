"""Integration tests for quiz history, navigation state, reports, mistakes, and more.

Covers immutable result snapshots, draft navigator state, question reports,
the mistake notebook, custom flashcards, build ETAs, duplicate YouTube
detection, and backup round-trips.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import BuildReport
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import PlaylistItem, Question
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.db import Database
from course_generator.storage.repos.build_runs import BuildRunRepository
from course_generator.storage.repos.gateway_models import GatewayModelRepository
from course_generator.storage.repos.sessions import SessionRepository
from course_generator.storage.repositories import (
    CourseRepository,
    QuestionRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from course_generator.web.builds import BuildManager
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


def add_topic_questions(
    client: TestClient,
    course_id: str,
    count: int = 2,
    title: str = "Ownership",
) -> tuple[str, list[str]]:
    """Create one topic with ``count`` MCQ questions (all answered 'a')."""
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, title, f"Summary for {title}.")
    question_ids: list[str] = []
    questions: list[Question] = []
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
                prompt=f"{title} question {index}?",
                options=("a", "b", "c"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        )
    if questions:
        QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    return topic_id, question_ids


def create_session(client: TestClient, course_id: str, question_ids: list[str]) -> str:
    """Create an explicit-question session and return its id."""
    response = client.post(f"/api/courses/{course_id}/session", json={"question_ids": question_ids})
    assert response.status_code == 201, response.text
    return str(response.json()["session_id"])


def submit(client: TestClient, session_id: str, answers: dict[str, str]) -> dict[str, Any]:
    """Submit answers for a session and return the response JSON."""
    response = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
    assert response.status_code == 200, response.text
    return dict(response.json())


def test_question_edit_after_submit_keeps_results_and_progress_score(
    client: TestClient,
) -> None:
    """Editing question answers after submission never rewrites frozen results/scores."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, 3)
    q0, q1, q2 = qids
    created = client.post(f"/api/courses/{course_id}/session", json={})
    assert created.status_code == 201
    session_id = str(created.json()["session_id"])
    submitted = submit(client, session_id, {q0: "a", q1: "b", q2: "a"})
    submitted_by_id = {item["question"]["id"]: item for item in submitted["results"]}
    assert submitted_by_id[q0]["correct"] is True
    assert submitted_by_id[q1]["correct"] is False
    assert submitted_by_id[q2]["correct"] is True

    before_results = client.get(f"/api/sessions/{session_id}/results").json()
    before_progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert before_progress["sessions"][0]["score"] == 67
    assert before_progress["full_quiz_best_score"] == 67

    # Change q0's answer to a different option and q1's answer to the one chosen.
    assert client.patch(f"/api/questions/{q0}", json={"answer": "c"}).status_code == 200
    assert client.patch(f"/api/questions/{q1}", json={"answer": "a"}).status_code == 200

    after_results = client.get(f"/api/sessions/{session_id}/results").json()
    assert after_results == before_results
    frozen_by_id = {item["question"]["id"]: item for item in after_results["results"]}
    assert frozen_by_id[q0]["question"]["answer"] == "a"
    assert frozen_by_id[q1]["question"]["answer"] == "a"
    assert frozen_by_id[q1]["correct"] is False

    # Resubmitting returns the frozen snapshot and never re-records stats.
    resubmitted = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {q0: "c", q1: "a", q2: "a"}},
    )
    assert resubmitted.status_code == 200
    assert resubmitted.json()["results"] == before_results["results"]

    after_progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert after_progress["sessions"][0]["score"] == 67
    assert after_progress["full_quiz_best_score"] == 67
    assert after_progress["questions_mastered"] == 2
    assert after_progress["questions_missed"] == 1


def test_question_delete_after_submit_keeps_history_and_preserves_snapshots(
    client: TestClient,
) -> None:
    """Deleting a question preserves submitted history and active snapshot access."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, 2)
    q0, q1 = qids
    submitted_id = create_session(client, course_id, [q0, q1])
    submit(client, submitted_id, {q0: "a", q1: "b"})
    draft_id = create_session(client, course_id, [q0])
    saved = client.post(
        f"/api/sessions/{draft_id}/draft",
        json={"answers": {q0: "a"}, "current_index": 0, "flags": [q0]},
    )
    assert saved.status_code == 200

    before_results = client.get(f"/api/sessions/{submitted_id}/results").json()
    assert client.delete(f"/api/questions/{q0}").status_code == 200

    # Submitted results/snapshot and history survive the question deletion.
    assert client.get(f"/api/sessions/{submitted_id}/results").json() == before_results
    # The active draft survives too and still displays the deleted question
    # from its immutable creation snapshot.
    draft_fetched = client.get(f"/api/sessions/{draft_id}")
    assert draft_fetched.status_code == 200
    draft_body = draft_fetched.json()
    assert draft_body["submitted"] is False
    assert [item["question"]["id"] for item in draft_body["items"]] == [q0]
    assert draft_body["draft_answers"] == {q0: "a"}
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entries = {item["id"]: item for item in progress["sessions"]}
    assert draft_id in entries
    assert entries[draft_id]["submitted"] is False
    assert entries[submitted_id]["score"] == 50
    assert entries[submitted_id]["total"] == 2
    assert entries[submitted_id]["submitted"] is True
    assert progress["sessions_submitted"] == 1
    assert progress["has_draft_session"] is True
    quiz = client.get(f"/api/courses/{course_id}/quiz").json()["questions"]
    assert [question["id"] for question in quiz] == [q1]


def test_regenerate_replace_preserves_submitted_sessions_and_drops_unsubmitted(
    client: TestClient,
) -> None:
    """Accepted single-topic regeneration keeps submitted snapshots, drops drafts."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, 1)
    q0 = qids[0]
    submitted_id = create_session(client, course_id, [q0])
    submit(client, submitted_id, {q0: "a"})
    pending_id = create_session(client, course_id, [q0])
    before_results = client.get(f"/api/sessions/{submitted_id}/results").json()

    accept = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate/accept",
        json={
            "note": {"summary": "New summary.", "key_points": ["New point"]},
            "questions": [
                {
                    "type": "mcq",
                    "prompt": "Brand new question?",
                    "options": ["x", "y"],
                    "answer": "x",
                    "explanation": "Because x.",
                    "difficulty": 2,
                }
            ],
        },
    )
    assert accept.status_code == 200, accept.text
    new_questions = accept.json()["questions"]
    assert len(new_questions) == 1 and new_questions[0]["id"] != q0

    assert client.get(f"/api/sessions/{pending_id}").status_code == 200
    pending_body = client.get(f"/api/sessions/{pending_id}").json()
    assert [item["question"]["id"] for item in pending_body["items"]] == [q0]
    assert client.get(f"/api/sessions/{submitted_id}/results").json() == before_results
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entries = {item["id"]: item for item in progress["sessions"]}
    assert pending_id not in entries
    assert entries[submitted_id]["score"] == 100
    assert entries[submitted_id]["total"] == 1
    assert progress["sessions_submitted"] == 1


def test_draft_navigator_state_round_trips_without_resetting(client: TestClient) -> None:
    """Draft saves persist current_index/flags and partial saves preserve them."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, 3)
    session_id = create_session(client, course_id, qids)

    initial = client.get(f"/api/sessions/{session_id}").json()
    assert initial["current_index"] == 0
    assert initial["flags"] == []

    saved = client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {qids[0]: "a"}, "current_index": 2, "flags": [qids[1]]},
    )
    assert saved.status_code == 200
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["draft_answers"] == {qids[0]: "a"}
    assert fetched["current_index"] == 2
    assert fetched["flags"] == [qids[1]]

    # Answers-only save (existing client shape) keeps prior navigator state.
    client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {qids[0]: "a", qids[1]: "b"}},
    )
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["current_index"] == 2
    assert fetched["flags"] == [qids[1]]

    bad = client.post(
        f"/api/sessions/{session_id}/draft", json={"answers": {}, "current_index": -1}
    )
    assert bad.status_code == 422

    sessions = SessionRepository(client.app.state.db)
    row = next(r for r in sessions.list_for_course(course_id) if r["id"] == session_id)
    assert row["current_index"] == 2
    assert row["flags"] == [qids[1]]
    assert row["results"] is None

    # Submission freezes the snapshot; later draft writes are ignored.
    submit(client, session_id, {qids[0]: "a"})
    row = next(r for r in sessions.list_for_course(course_id) if r["id"] == session_id)
    assert row["results"] is not None
    snapshot_by_id = {item["question"]["id"]: item for item in row["results"]}
    assert set(snapshot_by_id) == set(qids)
    assert snapshot_by_id[qids[0]]["chosen"] == "a"
    assert snapshot_by_id[qids[0]]["correct"] is True
    assert snapshot_by_id[qids[1]]["correct"] is False

    client.post(
        f"/api/sessions/{session_id}/draft",
        json={"answers": {qids[0]: "b"}, "current_index": 0, "flags": []},
    )
    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["draft_answers"] == {}
    assert fetched["current_index"] == 2
    assert fetched["flags"] == [qids[1]]


def test_report_question_flags_and_inserts_report(client: TestClient) -> None:
    """Reporting a question inserts a report row and flags the question."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, 1)
    qid = qids[0]

    missing = client.post("/api/questions/q_missing/report", json={"reason": "typo"})
    assert missing.status_code == 404

    long_reason = "x" * 600
    reported = client.post(f"/api/questions/{qid}/report", json={"reason": long_reason})
    assert reported.status_code == 200
    assert reported.json() == {"ok": True, "flagged": True}

    db = client.app.state.db
    rows = db.query("SELECT * FROM question_reports WHERE question_id = ?", (qid,))
    assert len(rows) == 1
    assert rows[0]["id"].startswith("qr_")
    assert rows[0]["course_id"] == course_id
    assert rows[0]["reason"] == "x" * 500
    assert rows[0]["created_at"]
    quiz = client.get(f"/api/courses/{course_id}/quiz").json()["questions"]
    assert quiz[0]["flagged"] is True

    # A body-less report still records with an empty reason.
    no_body = client.post(f"/api/questions/{qid}/report")
    assert no_body.status_code == 200
    rows = db.query("SELECT * FROM question_reports WHERE question_id = ?", (qid,))
    assert len(rows) == 2
    assert [row["reason"] for row in rows if row["reason"] == ""] == [""]


def test_mistakes_endpoint_returns_latest_missed_only(client: TestClient) -> None:
    """Mistake notebook lists questions whose latest attempt is still wrong."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, 3)
    q0, q1, q2 = qids
    # First attempt: q0 wrong, q1 right, q2 wrong.
    first_id = create_session(client, course_id, qids)
    submit(client, first_id, {q0: "b", q1: "a", q2: "b"})
    # Retry q2 correctly: it leaves the missed pool immediately.
    retry_id = create_session(client, course_id, [q2])
    submit(client, retry_id, {q2: "a"})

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
                options=("a", "b"),
                answer="a",
                explanation="Because a.",
                difficulty=2,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )
    unassigned_id = create_session(client, course_id, ["q_unassigned"])
    submit(client, unassigned_id, {"q_unassigned": "b"})

    response = client.get(f"/api/courses/{course_id}/mistakes")
    assert response.status_code == 200
    payload = response.json()
    assert payload["course"] == {"id": course_id, "title": "Rust"}
    assert payload["count"] == 2
    by_id = {item["id"]: item for item in payload["questions"]}
    assert set(by_id) == {q0, "q_unassigned"}
    assert by_id[q0]["topic_title"] == "Ownership"
    assert by_id[q0]["times_seen"] == 1
    assert by_id[q0]["prompt"] == "Ownership question 0?"
    assert by_id[q0]["answer"] == "a"
    assert by_id[q0]["flagged"] is False
    assert by_id["q_unassigned"]["topic_title"] == "Unassigned"
    assert by_id["q_unassigned"]["times_seen"] == 1

    assert client.get("/api/courses/c_missing/mistakes").status_code == 404
    assert topic_id


def test_custom_flashcards_create_deck_rate_and_cascade(client: TestClient) -> None:
    """Selection-created flashcards appear in decks, filter by topic, rate, and cascade."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, 1)
    initial = client.get(f"/api/courses/{course_id}/flashcards").json()
    assert initial["count"] == 1
    generated_id = f"question:{qids[0]}"
    assert initial["cards"][0]["id"] == generated_id

    assert (
        client.post(f"/api/courses/{course_id}/flashcards/custom", json={"front": "  "}).status_code
        == 400
    )
    assert (
        client.post(
            f"/api/courses/{course_id}/flashcards/custom",
            json={"front": "x", "topic_id": "t_missing"},
        ).status_code
        == 404
    )
    assert (
        client.post("/api/courses/c_missing/flashcards/custom", json={"front": "x"}).status_code
        == 404
    )

    created = client.post(
        f"/api/courses/{course_id}/flashcards/custom",
        json={"front": "  What is ownership?  ", "back": "  One owner  ", "topic_id": topic_id},
    )
    assert created.status_code == 201, created.text
    card = created.json()["card"]
    assert card["id"].startswith("custom:cf_")
    assert card["front"] == "What is ownership?"
    assert card["back"] == "One owner"
    assert card["topic_id"] == topic_id
    assert card["topic_title"] == "Ownership"
    assert card["source"] == "custom"
    assert card["state"]["repetitions"] == 0
    assert card["last_rating"] is None
    assert card["times_reviewed"] == 0
    assert card["due"] is False

    untopiced = client.post(
        f"/api/courses/{course_id}/flashcards/custom", json={"front": "Quick fact"}
    )
    assert untopiced.status_code == 201
    untopiced_card = untopiced.json()["card"]
    assert untopiced_card["back"] == ""
    assert untopiced_card["topic_id"] is None
    assert untopiced_card["topic_title"] == "General"

    deck = client.get(f"/api/courses/{course_id}/flashcards").json()
    assert deck["count"] == 3
    # Generated cards come first; custom cards append oldest-first.
    assert [item["id"] for item in deck["cards"]] == [
        generated_id,
        card["id"],
        untopiced_card["id"],
    ]
    filtered = client.get(
        f"/api/courses/{course_id}/flashcards", params={"topic_id": topic_id}
    ).json()
    assert [item["id"] for item in filtered["cards"]] == [generated_id, card["id"]]

    rated = client.post(
        f"/api/courses/{course_id}/flashcards/rate",
        json={"card_id": card["id"], "rating": 2},
    )
    assert rated.status_code == 200
    assert rated.json()["state"]["repetitions"] == 1
    assert rated.json()["rating"] == 2
    after = client.get(f"/api/courses/{course_id}/flashcards").json()
    rated_card = next(item for item in after["cards"] if item["id"] == card["id"])
    assert rated_card["last_rating"] == 2
    assert rated_card["times_reviewed"] == 1
    assert rated_card["due"] is False

    db = client.app.state.db
    assert db.query("SELECT COUNT(*) AS n FROM custom_flashcards")[0]["n"] == 2
    assert client.delete(f"/api/courses/{course_id}").status_code == 200
    assert db.query("SELECT COUNT(*) AS n FROM custom_flashcards")[0]["n"] == 0


def test_build_snapshot_includes_stage_elapsed_and_eta(tmp_path: Path) -> None:
    """Live build snapshots expose current_stage, elapsed_seconds, and eta_seconds."""
    db = Database(tmp_path / "builds.db")
    try:
        settings = Settings(
            data_dir=tmp_path,
            db_path=tmp_path / "builds.db",
            workers_enabled=False,
        )
        course = CourseRepository(db).create("Eta")

        class _SlowBuilder:
            """Builder that blocks after emitting extract progress."""

            def __init__(self) -> None:
                self.started = threading.Event()
                self.release = threading.Event()

            def build(
                self,
                course_id: str,
                progress: Any = None,
                cancelled: Any = None,
            ) -> BuildReport:
                assert progress is not None
                progress("extract", 0, 1, "Preparing sources for extraction")
                progress("extract", 1, 1, "Topic extraction complete")
                progress("merge", 0, 1, "Merging topics across sources")
                progress("merge", 1, 1, "Topics merged")
                progress("outline", 0, 1, "Ordering the course outline")
                progress("outline", 1, 1, "Outline ready")
                # All stage totals must be known for a determinate overall percent.
                progress("quiz", 0, 2, "Writing quiz questions (0/2)")
                progress("notes", 0, 4, "Writing notes (0/4)")
                time.sleep(0.05)
                progress("notes", 1, 4, "Writing notes (1/4)")
                time.sleep(0.05)
                # Three consecutive observations on the current stage yield ETA.
                progress("notes", 2, 4, "Writing notes (2/4)")
                self.started.set()
                assert self.release.wait(timeout=5)
                return BuildReport(topics=1, notes=1, questions=1)

        slow = _SlowBuilder()
        llm = StubLLM()
        manager = BuildManager(
            settings=settings,
            courses=CourseRepository(db),
            sources=SourceRepository(db),
            gateway_models=GatewayModelRepository(db),
            llm=llm,
            new_llm=lambda model, thinking: llm,
            new_builder=lambda run_llm: slow,  # type: ignore[arg-type,return-value]
            sync_models=lambda: None,
            build_runs=BuildRunRepository(db),
        )
        assert manager.start_build(course.id, model="test-model") is True
        try:
            assert slow.started.wait(timeout=3)
            running = manager.snapshot(course.id)
            assert running is not None
            assert running["status"] == "running"
            assert running["current_stage"] == "notes"
            # Actual work units: extract/merge/outline (3) + notes half (2) = 5 of 9.
            assert running["percent"] == round(100 * 5 / 9)
            assert running["indeterminate"] is False
            assert running["work_done"] == 5
            assert running["work_total"] == 9
            assert isinstance(running["elapsed_seconds"], int)
            assert running["elapsed_seconds"] >= 0
            assert running["eta_seconds"] is not None
            assert running["eta_seconds"] >= 0
            assert {"started_at", "updated_at", "steps", "model", "mode"} <= set(running)
        finally:
            slow.release.set()
            manager.wait_for_build(course.id, timeout=5)
        done = manager.snapshot(course.id)
        assert done is not None
        assert done["status"] == "complete"
        assert done["percent"] == 100
        assert done["eta_seconds"] is None
        assert isinstance(done["elapsed_seconds"], int)
        assert done["elapsed_seconds"] >= 0
        assert done["current_stage"] == "notes"
        assert done["finished_at"] is not None
    finally:
        db.close()


class _SingleItemYouTube:
    """Fake YouTube adapter returning whichever single item tests configure."""

    def __init__(self) -> None:
        self.items: list[PlaylistItem] = []

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        return list(self.items)


def test_duplicate_youtube_add_and_selection_are_rejected(tmp_path: Path) -> None:
    """Re-adding the same YouTube URL/video id is rejected before creating sources."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "yt.db",
        workers_enabled=False,
    )
    youtube = _SingleItemYouTube()
    with TestClient(create_app(settings, youtube=youtube, llm=StubLLM())) as client:  # type: ignore[arg-type]
        course_id = make_course(client)
        youtube.items = [PlaylistItem(0, "v1", "Video One", 60.0)]
        first = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://www.youtube.com/watch?v=v1"},
        )
        assert first.status_code == 200
        assert first.json()["type"] == "single"

        same_url = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://www.youtube.com/watch?v=v1"},
        )
        assert same_url.status_code == 400
        assert "already in this course" in same_url.json()["detail"]

        # Same video id via a short link / extra params is also a duplicate.
        short_link = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://youtu.be/v1"},
        )
        assert short_link.status_code == 400
        assert "already in this course" in short_link.json()["detail"]
        extra_param = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://www.youtube.com/watch?v=v1&t=30"},
        )
        assert extra_param.status_code == 400

        youtube.items = [PlaylistItem(0, "v2", "Video Two", 90.0)]
        second = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://www.youtube.com/watch?v=v2"},
        )
        assert second.status_code == 200
        assert len(client.get(f"/api/courses/{course_id}").json()["sources"]) == 2

        # Playlist selection rejects already-registered video ids too.
        duplicate_select = client.post(
            f"/api/courses/{course_id}/youtube/select",
            json={"url": "https://youtube.com/playlist?list=x", "video_ids": ["v1"]},
        )
        assert duplicate_select.status_code == 400
        assert "already in this course" in duplicate_select.json()["detail"]
        assert len(client.get(f"/api/courses/{course_id}").json()["sources"]) == 2

        youtube.items = [PlaylistItem(2, "v3", "Video Three", 60.0)]
        fresh_select = client.post(
            f"/api/courses/{course_id}/youtube/select",
            json={"url": "https://youtube.com/playlist?list=x", "video_ids": ["v3"]},
        )
        assert fresh_select.status_code == 200
        assert fresh_select.json()["added"] == 1
        assert len(client.get(f"/api/courses/{course_id}").json()["sources"]) == 3


def test_export_import_preserves_results_snapshot_and_navigator_state(
    client: TestClient,
) -> None:
    """JSON backup round-trip carries result snapshots, current_index, and flags."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, 2)
    q0, q1 = qids
    submitted_id = create_session(client, course_id, [q0, q1])
    submit(client, submitted_id, {q0: "a", q1: "b"})
    before_results = client.get(f"/api/sessions/{submitted_id}/results").json()
    draft_id = create_session(client, course_id, [q0, q1])
    client.post(
        f"/api/sessions/{draft_id}/draft",
        json={"answers": {q0: "b"}, "current_index": 1, "flags": [q1]},
    )

    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    snapshot = exported.json()
    assert snapshot["format"] == "course-generator-dump/2"
    dumped = {row["id"]: row for row in snapshot["sessions"]}
    stored_snapshot = SessionRepository(client.app.state.db).get_results_snapshot(submitted_id)
    assert dumped[submitted_id]["results"] == stored_snapshot
    assert dumped[draft_id]["current_index"] == 1
    assert dumped[draft_id]["flags"] == [q1]

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_course_id = imported.json()["id"]
    progress = client.get(f"/api/courses/{new_course_id}/progress").json()
    assert len(progress["sessions"]) == 2
    new_submitted = next(item for item in progress["sessions"] if item["submitted"])
    new_draft = next(item for item in progress["sessions"] if not item["submitted"])
    assert new_submitted["score"] == 50

    new_questions = client.get(f"/api/courses/{new_course_id}/quiz").json()["questions"]
    by_prompt = {item["prompt"]: item for item in new_questions}
    new_q0 = by_prompt["Ownership question 0?"]["id"]
    new_q1 = by_prompt["Ownership question 1?"]["id"]
    assert new_q0 != q0 and new_q1 != q1
    # Editing the imported question's answer cannot change the imported snapshot.
    assert client.patch(f"/api/questions/{new_q0}", json={"answer": "b"}).status_code == 200
    imported_results = client.get(f"/api/sessions/{new_submitted['id']}/results").json()
    assert [
        (item["question"]["prompt"], item["chosen"], item["correct"], item["question"]["options"])
        for item in imported_results["results"]
    ] == [
        (item["question"]["prompt"], item["chosen"], item["correct"], item["question"]["options"])
        for item in before_results["results"]
    ]
    imported_by_prompt = {item["question"]["prompt"]: item for item in imported_results["results"]}
    assert imported_by_prompt["Ownership question 0?"]["correct"] is True
    assert imported_by_prompt["Ownership question 0?"]["question"]["answer"] == "a"
    assert imported_by_prompt["Ownership question 1?"]["correct"] is False

    new_draft_fetched = client.get(f"/api/sessions/{new_draft['id']}").json()
    assert new_draft_fetched["draft_answers"] == {new_q0: "b"}
    assert new_draft_fetched["current_index"] == 1
    assert new_draft_fetched["flags"] == [new_q1]
