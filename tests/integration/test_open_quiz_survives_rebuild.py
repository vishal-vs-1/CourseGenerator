"""A quiz in progress stays usable when a rebuild replaces its questions."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.web.app import create_app
from tests.integration.test_learning_flow import add_topic_with_questions, make_course
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with a throwaway database and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _open_quiz(client: TestClient) -> tuple[str, list[str]]:
    """Start a three-question quiz; returns session id and question ids."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 3)
    session = client.post(f"/api/courses/{course_id}/session", json={"count": 3}).json()
    return str(session["session_id"]), question_ids


def test_missing_question_is_preserved_from_snapshot(client: TestClient) -> None:
    """Deleted bank questions remain reproducible from the immutable session snapshot."""
    session_id, question_ids = _open_quiz(client)
    client.app.state.db.execute("DELETE FROM questions WHERE id = ?", (question_ids[0],))

    opened = client.get(f"/api/sessions/{session_id}")
    assert opened.status_code == 200
    items = opened.json()["items"]
    assert len(items) == 3
    assert {item["question"]["id"] for item in items} == set(question_ids)

    graded = client.post(
        f"/api/sessions/{session_id}/results", json={"answers": {question_ids[1]: "a"}}
    )
    assert graded.status_code == 200
    results = graded.json()["results"]
    assert len(results) == 3
    assert {item["question"]["id"] for item in results} == set(question_ids)


def test_quiz_without_any_question_left_still_uses_snapshot(client: TestClient) -> None:
    """Even an emptied bank cannot break an in-progress attempt."""
    session_id, question_ids = _open_quiz(client)
    client.app.state.db.execute("DELETE FROM questions")

    response = client.get(f"/api/sessions/{session_id}")

    assert response.status_code == 200
    assert {item["question"]["id"] for item in response.json()["items"]} == set(question_ids)
