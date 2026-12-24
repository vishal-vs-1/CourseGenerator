"""Skipped quiz questions are not counted as wrong answers."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.web.app import create_app
from tests.integration.test_learning_flow import (
    add_topic_with_questions,
    make_course,
    submit_answers,
)
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with a throwaway database and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def test_only_answered_questions_change_mastery(client: TestClient) -> None:
    """One wrong answer and two skips record exactly one missed question."""
    course_id = make_course(client)
    _topic_id, question_ids = add_topic_with_questions(client, course_id, 3)
    session = client.post(f"/api/courses/{course_id}/session", json={"count": 3}).json()

    results = submit_answers(
        client, session["session_id"], {question_ids[0]: "b", question_ids[1]: "   "}
    )

    assert len(results["results"]) == 3
    mastery = client.app.state.questions.mastery_for_course(course_id)
    assert mastery == {question_ids[0]: (False, 1)}
    progress = client.get(f"/api/courses/{course_id}/progress").json()
    assert progress["questions_seen"] == 1
    assert progress["questions_missed"] == 1
