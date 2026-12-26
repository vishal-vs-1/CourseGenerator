"""Regression tests for the progress-model, timer, and history fixes (plan sections 8-10)."""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.duplicates import find_duplicate_topics
from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question, Subtopic
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import QuestionRepository, TopicRepository
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with isolated SQLite and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as test_client:
        yield test_client


def make_course(client: TestClient, title: str = "Rust") -> str:
    """Create a course via the API and return its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def add_topic_questions(
    client: TestClient, course_id: str, title: str, count: int
) -> tuple[str, list[str]]:
    """Create a topic with ``count`` MCQ questions (correct answer 'a')."""
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, title, f"Summary for {title}.")
    slug = title.lower().replace(" ", "_")
    ids: list[str] = []
    questions: list[Question] = []
    for index in range(count):
        qid = f"q_{slug}_{index}"
        ids.append(qid)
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
    return topic_id, ids


def create_and_submit(
    client: TestClient,
    course_id: str,
    payload: dict[str, Any],
    answers_for: dict[str, str] | None = None,
) -> tuple[str, dict[str, Any]]:
    """Create a session, submit chosen answers, and return (id, response json)."""
    created = client.post(f"/api/courses/{course_id}/session", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    qids = [str(qid) for qid in body["question_ids"]]
    answers = answers_for or {qid: "a" for qid in qids}
    submitted = client.post(
        f"/api/sessions/{body['session_id']}/results", json={"answers": answers}
    )
    assert submitted.status_code == 200, submitted.text
    return str(body["session_id"]), submitted.json()


def test_accuracy_uses_attempted_questions_and_unseen_never_lowers_it(
    client: TestClient,
) -> None:
    """Bug A: 1 correct of 1 attempted is 100% accuracy with 33% coverage."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 3)
    _sid, _result = create_and_submit(
        client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "a"}
    )
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    topic = next(item for item in progress["topics"] if item["id"] == topic_id)
    assert topic["accuracy"] == 100
    assert topic["coverage_pct"] == 33
    assert topic["answered"] == 1
    assert topic["mastered"] == 1
    assert topic["total"] == 3
    assert topic["missed"] == 0
    assert topic["weak"] is False
    assert progress["accuracy_pct"] == 100
    assert progress["coverage_pct"] == 33
    assert progress["mastery_pct"] == 33

    # Unattempted topics report no accuracy at all.
    other_id, _ = add_topic_questions(client, course_id, "Borrowing", 2)
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    other = next(item for item in progress["topics"] if item["id"] == other_id)
    assert other["accuracy"] is None
    assert other["coverage_pct"] == 0
    assert other["weak"] is False


def test_weak_topic_requires_a_current_miss_and_low_attempted_accuracy(
    client: TestClient,
) -> None:
    """Weak classification needs at least one currently missed question."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 3)
    # One wrong out of one attempted -> 0% accuracy and currently missed -> weak.
    create_and_submit(client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "b"})
    topic = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    assert topic["accuracy"] == 0
    assert topic["missed"] == 1
    assert topic["weak"] is True

    # Correcting the missed question leaves 100% accuracy and clears weak.
    create_and_submit(client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "a"})
    topic = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    assert topic["accuracy"] == 100
    assert topic["missed"] == 0
    assert topic["weak"] is False
    assert topic["answered"] == 1
    assert topic["coverage_pct"] == 33
    assert topic_id


def test_mistakes_report_actual_wrong_count_not_total_attempts(client: TestClient) -> None:
    """Bug C: wrong_count counts wrong answers, not every attempt."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 1)
    qid = qids[0]
    # Wrong, then correct, then wrong again: 3 attempts, 2 wrong, currently missed.
    create_and_submit(client, course_id, {"question_ids": [qid]}, {qid: "b"})
    create_and_submit(client, course_id, {"question_ids": [qid]}, {qid: "a"})
    create_and_submit(client, course_id, {"question_ids": [qid]}, {qid: "c"})
    mistakes = client.get(f"/api/courses/{course_id}/mistakes").json()
    assert mistakes["count"] == 1
    item = mistakes["questions"][0]
    assert item["times_seen"] == 3
    assert item["wrong_count"] == 2


def test_reopening_topic_updates_last_viewed_while_keeping_first(
    client: TestClient,
) -> None:
    """Bug D: last_viewed_at follows revisits; first_viewed_at stays frozen."""
    course_id = make_course(client)
    topic_id, _ = add_topic_questions(client, course_id, "Ownership", 1)
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    first = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    time.sleep(0.01)
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    second = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    assert second["first_viewed_at"] == first["first_viewed_at"]
    assert second["last_viewed_at"] > first["last_viewed_at"]


def test_latest_quiz_score_follows_submission_time_not_creation_order(
    client: TestClient,
) -> None:
    """Bug F: an older draft submitted later is the latest score."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 2)
    first_created = client.post(f"/api/courses/{course_id}/session", json={}).json()
    second_created = client.post(f"/api/courses/{course_id}/session", json={}).json()
    # Submit the newer quiz first (100%), then the older draft (0%).
    assert (
        client.post(
            f"/api/sessions/{second_created['session_id']}/results",
            json={"answers": {qid: "a" for qid in qids}},
        ).status_code
        == 200
    )
    time.sleep(0.01)
    assert (
        client.post(
            f"/api/sessions/{first_created['session_id']}/results",
            json={"answers": {qid: "b" for qid in qids}},
        ).status_code
        == 200
    )
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["full_quiz_latest_score"] == 0
    assert progress["full_quiz_best_score"] == 100
    assert progress["sessions"][0]["id"] == first_created["session_id"]
    assert progress["sessions"][0]["score"] == 0


def test_persisted_scope_classification_survives_later_bank_growth(
    client: TestClient,
) -> None:
    """Bug G: adding questions later does not reclassify a historical full quiz."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 2)
    created = client.post(f"/api/courses/{course_id}/session", json={})
    assert created.status_code == 201
    session_id = created.json()["session_id"]
    row = client.app.state.db.query_one(
        "SELECT scope_kind, scope_label, question_bank_size FROM quiz_sessions WHERE id = ?",
        (session_id,),
    )
    assert row["scope_kind"] == "full_course"
    assert row["scope_label"] == "Full course"
    assert row["question_bank_size"] == 2

    # Add a third question after creation, then submit the old session.
    _other_topic, _ = add_topic_questions(client, course_id, "Borrowing", 1)
    answers = {qid: "a" for qid in qids}
    assert (
        client.post(f"/api/sessions/{session_id}/results", json={"answers": answers}).status_code
        == 200
    )
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    entry = next(item for item in progress["sessions"] if item["id"] == session_id)
    assert entry["scope_kind"] == "full_course"
    assert entry["scope_label"] == "Full course"
    assert progress["full_quiz_count"] == 1
    assert progress["mixed_sample_count"] == 0


def test_session_timer_expiry_is_persisted_server_side(client: TestClient) -> None:
    """Timed sessions store an absolute expiration timestamp returned on fetch."""
    course_id = make_course(client)
    _topic_id, qids = add_topic_questions(client, course_id, "Ownership", 1)
    before = datetime.now(UTC)
    created = client.post(
        f"/api/courses/{course_id}/session",
        json={"question_ids": qids, "timer_seconds": 60},
    )
    assert created.status_code == 201
    body = created.json()
    expires = body["timer_expires_at"]
    assert isinstance(expires, str)
    parsed = datetime.fromisoformat(expires)
    assert (parsed - before).total_seconds() >= 59
    assert (parsed - before).total_seconds() <= 61
    fetched = client.get(f"/api/sessions/{body['session_id']}").json()
    assert fetched["timer_expires_at"] == expires

    untimed = client.post(f"/api/courses/{course_id}/session", json={"question_ids": qids})
    assert untimed.json()["timer_expires_at"] is None
    assert (
        client.get(f"/api/sessions/{untimed.json()['session_id']}").json()["timer_expires_at"]
        is None
    )


def test_newly_mastered_topics_only_on_real_mastery_transition(client: TestClient) -> None:
    """Bug B: celebration signal follows actual mastery transitions only."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 2)
    # Manual reading completion never grants or triggers mastery.
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{topic_id}/complete",
            json={"completed": True},
        ).status_code
        == 200
    )
    _sid, partial = create_and_submit(
        client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "a"}
    )
    assert partial["newly_mastered_topic_ids"] == []
    sid, complete = create_and_submit(
        client, course_id, {"question_ids": [qids[1]]}, {qids[1]: "a"}
    )
    assert complete["newly_mastered_topic_ids"] == [topic_id]
    # Resubmitting the same session is idempotent and does not re-celebrate.
    resubmitted = client.post(f"/api/sessions/{sid}/results", json={"answers": {qids[1]: "a"}})
    assert resubmitted.status_code == 200
    assert resubmitted.json()["newly_mastered_topic_ids"] == []
    # A later session on an already mastered topic does not celebrate again.
    _sid2, repeated = create_and_submit(
        client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "a"}
    )
    assert repeated["newly_mastered_topic_ids"] == []


def test_course_detail_flags_similar_duplicate_topics(client: TestClient) -> None:
    """Duplicate-topic detection groups 3+ duplicates for inspection/merge."""
    course_id = make_course(client)
    db = client.app.state.db
    repo = TopicRepository(db)
    first = repo.create_topic(course_id, "Dependency Injection in Spring", "Inversion of control.")
    second = repo.create_topic(course_id, "Dependency injection in Spring!", "Beans and wiring.")
    third = repo.create_topic(course_id, "Dependency Injection in Spring?", "IoC container.")
    repo.replace_subtopics(
        first,
        [Subtopic("Spring beans and dependency injection", (), ())],
    )
    repo.replace_subtopics(
        second,
        [Subtopic("Spring dependency injection with beans", (), ())],
    )
    repo.replace_subtopics(
        third,
        [Subtopic("Bean wiring through dependency injection", (), ())],
    )
    repo.create_topic(course_id, "Java Collections", "Lists, maps, sets.")
    detail = client.get(f"/api/courses/{course_id}").json()
    groups = detail["duplicate_topics"]
    assert len(groups) == 1
    pair = groups[0]
    assert set(pair["topic_ids"]) == {first, second, third}
    assert len(pair["titles"]) == 3
    assert pair["reason"] == "Same normalized title"
    # The existing merge route preserves study data while merging.
    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": second, "target_topic_id": first},
    )
    assert merged.status_code == 200


def test_backup_round_trip_preserves_last_viewed_and_session_classification(
    client: TestClient,
) -> None:
    """Backup/import keeps reading timestamps, timer, and frozen scope fields."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 1)
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    time.sleep(0.01)
    assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
    viewed = client.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
    created = client.post(
        f"/api/courses/{course_id}/session",
        json={"question_ids": qids, "timer_seconds": 60},
    ).json()
    assert (
        client.post(
            f"/api/sessions/{created['session_id']}/draft",
            json={"answers": {qids[0]: "a"}},
        ).status_code
        == 200
    )
    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_course = imported.json()["id"]
    new_progress = client.get(f"/api/courses/{new_course}/progress").json()
    new_topic = new_progress["topics"][0]
    assert new_topic["first_viewed_at"] == viewed["first_viewed_at"]
    assert new_topic["last_viewed_at"] == viewed["last_viewed_at"]
    sessions = new_progress["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["scope_kind"] == "retry"
    assert sessions[0]["timer_expires_at"] is not None
    assert created["session_id"]


def test_find_duplicate_topics_pure_helper() -> None:
    """Pure duplicate detector handles normalized titles and content overlap."""

    class _Sub:
        def __init__(self, text: str) -> None:
            self.text = text

    class _Topic:
        def __init__(self, tid: str, title: str, summary: str, subtopics: list[str]) -> None:
            self.id = tid
            self.title = title
            self.summary = summary
            self.subtopics = [_Sub(text) for text in subtopics]

    topics = [
        _Topic("a", "Dependency Injection in Spring", "Beans", ["Spring beans and wiring"]),
        _Topic(
            "b", "Dependency Injection in Spring", "IoC", ["Spring beans and dependency wiring"]
        ),
        _Topic("c", "Java Collections", "Lists and maps", ["ArrayList and HashMap"]),
    ]
    groups = find_duplicate_topics(topics)
    assert len(groups) == 1
    assert groups[0]["topic_ids"] == ["a", "b"]
    assert "title" in groups[0]["reason"].lower()
    assert json.dumps(groups)

    # Identical content with unrelated titles must not be treated as duplicates.
    false_positive = [
        _Topic(
            "own",
            "Ownership Rules",
            "Spring beans wiring inversion of control",
            ["Spring beans dependency wiring"],
        ),
        _Topic(
            "db",
            "Database Indexing",
            "Spring beans wiring inversion of control",
            ["Spring beans dependency wiring"],
        ),
    ]
    assert find_duplicate_topics(false_positive) == []

    # Three or more duplicate topics form one cluster with the same shape.
    trio = [
        _Topic("a", "Dependency Injection in Spring", "Beans", ["Spring beans wiring"]),
        _Topic("b", "Dependency injection in Spring!", "IoC", ["Spring dependency wiring"]),
        _Topic("c", " dependency   injection in spring ", "Wiring", ["Spring beans"]),
    ]
    clustered = find_duplicate_topics(trio)
    assert len(clustered) == 1
    group = clustered[0]
    assert group["topic_ids"] == ["a", "b", "c"]
    assert group["titles"] == [topic.title for topic in trio]
    assert set(group) == {"topic_ids", "titles", "similarity", "content_similarity", "reason"}
    assert group["reason"] == "Same normalized title"


def test_weak_topic_threshold_env_override_and_clamping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """COURSE_WEAK_TOPIC_THRESHOLD overrides the default and clamps to 0..100."""
    for raw, expected in (("75", 75.0), ("150", 100.0), ("-5", 0.0)):
        monkeypatch.setenv("COURSE_WEAK_TOPIC_THRESHOLD", raw)
        settings = Settings.from_env(dotenv_path=tmp_path / "absent.env")
        assert settings.weak_topic_accuracy_pct == expected


def test_custom_weak_topic_threshold_controls_weak_flag(tmp_path: Path) -> None:
    """The configured weak threshold drives topic weak classification."""
    for threshold, expected_weak in ((50.0, False), (60.0, True)):
        settings = Settings(
            data_dir=tmp_path,
            db_path=tmp_path / f"weak_{int(threshold)}.db",
            workers_enabled=False,
            weak_topic_accuracy_pct=threshold,
        )
        with TestClient(create_app(settings, llm=StubLLM())) as custom:
            course_id = make_course(custom)
            _topic_id, qids = add_topic_questions(custom, course_id, "Ownership", 2)
            # 1 correct / 1 wrong = 50% accuracy with one currently missed.
            create_and_submit(
                custom,
                course_id,
                {"question_ids": qids},
                {qids[0]: "a", qids[1]: "b"},
            )
            topic = custom.get(f"/api/courses/{course_id}/progress").json()["topics"][0]
            assert topic["accuracy"] == 50
            assert topic["missed"] == 1
            assert topic["weak"] is expected_weak


def test_legacy_backup_import_preserves_retry_scope_question_ids(
    client: TestClient,
) -> None:
    """Legacy /1 backups keep explicit retry question_ids mapped in scope_json."""
    snapshot = {
        "format": "course-generator-dump/1",
        "course": {"title": "Legacy retry"},
        "topics": [
            {
                "id": "topic_old",
                "title": "Ownership",
                "summary": "Old summary",
                "subtopics": [],
                "questions": [
                    {
                        "id": "q_old",
                        "origin": "video",
                        "type": "mcq",
                        "prompt": "Old question?",
                        "options": ["a", "b"],
                        "answer": "a",
                        "explanation": "Because a.",
                        "difficulty": 2,
                    }
                ],
            }
        ],
        "sessions": [
            {
                "id": "sess_old",
                "scope": {"course_id": "course_old", "question_ids": ["q_old"]},
                "seed": 42,
                "question_ids": ["q_old"],
                "option_orders": {},
                "answers": {"q_old": "a"},
                "draft_answers": {},
                "submitted": True,
                "created_at": "2026-01-01T00:00:00+00:00",
            }
        ],
    }
    imported = client.post(
        "/api/courses/import",
        files={
            "file": (
                "legacy.json",
                json.dumps(snapshot).encode("utf-8"),
                "application/json",
            )
        },
    )
    assert imported.status_code == 201, imported.text
    new_course = imported.json()["id"]
    progress = client.get(f"/api/courses/{new_course}/progress").json()
    entry = progress["sessions"][0]
    assert entry["scope_kind"] == "retry"
    assert entry["scope_label"] == "Retry missed"
    assert entry["score"] == 100
    new_question_id = client.get(f"/api/courses/{new_course}/quiz").json()["questions"][0]["id"]
    row = client.app.state.db.query_one(
        "SELECT scope_json FROM quiz_sessions WHERE id = ?", (entry["id"],)
    )
    assert json.loads(row["scope_json"])["question_ids"] == [new_question_id]
    # Older backups without newly_mastered_topic_ids import gracefully.
    results = client.get(f"/api/sessions/{entry['id']}/results").json()
    assert results["newly_mastered_topic_ids"] == []


def test_results_get_replays_persisted_newly_mastered_ids(client: TestClient) -> None:
    """GET results replays stored mastery transitions; legacy rows return []."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 2)
    _partial_id, partial = create_and_submit(
        client, course_id, {"question_ids": [qids[0]]}, {qids[0]: "a"}
    )
    assert partial["newly_mastered_topic_ids"] == []
    session_id, complete = create_and_submit(
        client, course_id, {"question_ids": [qids[1]]}, {qids[1]: "a"}
    )
    assert complete["newly_mastered_topic_ids"] == [topic_id]

    fetched = client.get(f"/api/sessions/{session_id}/results").json()
    assert fetched["submitted"] is True
    assert fetched["newly_mastered_topic_ids"] == [topic_id]
    assert [item["question"]["id"] for item in fetched["results"]] == [qids[1]]
    # Resubmission stays idempotent and never repeats the celebration.
    resubmitted = client.post(
        f"/api/sessions/{session_id}/results", json={"answers": {qids[1]: "a"}}
    )
    assert resubmitted.status_code == 200
    assert resubmitted.json()["newly_mastered_topic_ids"] == []
    assert client.get(f"/api/sessions/{session_id}/results").json()["newly_mastered_topic_ids"] == [
        topic_id
    ]

    # Legacy rows whose column is NULL behave as no newly mastered topics.
    client.app.state.db.execute(
        "UPDATE quiz_sessions SET newly_mastered_topic_ids_json = NULL WHERE id = ?",
        (session_id,),
    )
    legacy = client.get(f"/api/sessions/{session_id}/results").json()
    assert legacy["submitted"] is True
    assert legacy["newly_mastered_topic_ids"] == []


def test_backup_round_trip_preserves_newly_mastered_topic_ids(client: TestClient) -> None:
    """Backup dump/import exports and remaps persisted newly-mastered topic ids."""
    course_id = make_course(client)
    topic_id, qids = add_topic_questions(client, course_id, "Ownership", 1)
    session_id, submitted = create_and_submit(client, course_id, {}, {qids[0]: "a"})
    assert submitted["newly_mastered_topic_ids"] == [topic_id]
    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    dumped = {row["id"]: row for row in exported.json()["sessions"]}
    assert dumped[session_id]["newly_mastered_topic_ids"] == [topic_id]

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_course = imported.json()["id"]
    new_progress = client.get(f"/api/courses/{new_course}/progress").json()
    new_topic_id = new_progress["topics"][0]["id"]
    new_session_id = new_progress["sessions"][0]["id"]
    fetched = client.get(f"/api/sessions/{new_session_id}/results").json()
    assert fetched["newly_mastered_topic_ids"] == [new_topic_id]
