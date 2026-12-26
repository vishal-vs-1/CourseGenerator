"""Regression tests for duplicate detection and on-demand coverage summaries."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses import coverage as coverage_module
from course_generator.courses.duplicates import find_duplicate_topics, normalize_topic_title
from course_generator.domain.enums import QuestionOrigin, QuestionType, SourceKind
from course_generator.domain.models import Note, Question, Subtopic
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import (
    NotesRepository,
    QuestionRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with isolated SQLite and no background workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _create_course(client: TestClient, title: str = "Programming") -> str:
    """Create a course through the API and return its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def _add_note(
    db: Any,
    topic_id: str,
    summary: str,
    *,
    key_point: str = "",
) -> None:
    """Store generated notes for a topic."""
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary=summary,
            key_points=(key_point,) if key_point else (),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
        )
    )


def _add_questions(db: Any, course_id: str, topic_id: str, count: int) -> None:
    """Seed ``count`` questions assigned to one topic."""
    questions = [
        Question(
            id=f"q_{topic_id}_{index}",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt=f"Prompt {index}?",
            options=("a", "b"),
            answer="a",
            explanation="Because a.",
            difficulty=2,
            source_ref=None,
        )
        for index in range(count)
    ]
    if questions:
        QuestionRepository(db).add_many(questions, PROMPT_VERSION)


# ---------------------------------------------------------------------------
# Duplicate detection normalization and content signals
# ---------------------------------------------------------------------------


def test_normalize_title_preserves_language_symbols_and_unicode() -> None:
    """C, C++, C#, and Hindi titles keep distinct non-empty normalized tokens."""
    assert normalize_topic_title("C") == "c"
    assert normalize_topic_title("C++") == "c++"
    assert normalize_topic_title("C#") == "c#"
    normalized = {
        normalize_topic_title("C"),
        normalize_topic_title("C++"),
        normalize_topic_title("C#"),
    }
    assert len(normalized) == 3
    hindi = normalize_topic_title("प्रोग्रामिंग मूल बातें")
    assert hindi
    assert hindi == normalize_topic_title("प्रोग्रामिंग मूल बातें!")


def test_duplicate_helper_keeps_c_languages_distinct_and_groups_unicode() -> None:
    """Programming-language titles are not conflated; Unicode duplicates group."""

    class _Topic:
        def __init__(self, tid: str, title: str) -> None:
            self.id = tid
            self.title = title
            self.summary = ""
            self.subtopics: list[Any] = []

    distinct = [
        _Topic("c", "C"),
        _Topic("cpp", "C++"),
        _Topic("csharp", "C#"),
    ]
    assert find_duplicate_topics(distinct) == []

    cpp_pair = [_Topic("a", "C++"), _Topic("b", "c++")]
    cpp_groups = find_duplicate_topics(cpp_pair)
    assert len(cpp_groups) == 1
    assert cpp_groups[0]["reason"] == "Same normalized title"
    assert set(cpp_groups[0]) == {
        "topic_ids",
        "titles",
        "title_similarity",
        "content_similarity",
        "reason",
    }

    hindi_pair = [_Topic("h1", "प्रोग्रामिंग मूल बातें"), _Topic("h2", "प्रोग्रामिंग मूल बातें!")]
    hindi_groups = find_duplicate_topics(hindi_pair)
    assert len(hindi_groups) == 1
    assert hindi_groups[0]["reason"] == "Same normalized title"


def test_duplicate_detection_uses_actual_note_content_and_reports_content_reason(
    client: TestClient,
) -> None:
    """Two differently titled topics with matching lesson notes are flagged."""
    course_id = _create_course(client)
    db = client.app.state.db
    repo = TopicRepository(db)
    first = repo.create_topic(course_id, "Variables", "")
    second = repo.create_topic(course_id, "Inheritance", "")
    shared = (
        "Ownership prevents double frees using unique owners and move semantics "
        "through compile time borrow checking rules"
    )
    _add_note(db, first, shared, key_point="Borrow checker enforces lifetimes")
    _add_note(db, second, shared, key_point="Borrow checker enforces lifetimes")

    # Without note content there is nothing to compare, so no group is made.
    assert find_duplicate_topics(repo.course_topics(course_id)) == []

    response = client.get(f"/api/courses/{course_id}/duplicate-topics")
    assert response.status_code == 200
    groups = response.json()["groups"]
    assert len(groups) == 1
    assert set(groups[0]["topic_ids"]) == {first, second}
    assert groups[0]["reason"] == "Similar content with different titles"
    assert groups[0]["content_similarity"] >= 0.45


def test_duplicate_cluster_scores_are_not_single_strongest_pair(client: TestClient) -> None:
    """3+ identical-title topics form one cluster with conservative group scores."""
    course_id = _create_course(client)
    db = client.app.state.db
    repo = TopicRepository(db)
    first = repo.create_topic(course_id, "Dependency Injection", "Spring beans wiring")
    second = repo.create_topic(course_id, "Dependency Injection", "Beans and containers")
    third = repo.create_topic(course_id, "Dependency Injection!", "Inversion of control")
    repo.replace_subtopics(first, [Subtopic("Spring bean wiring", (), ())])
    repo.replace_subtopics(second, [Subtopic("Bean container wiring", (), ())])
    repo.replace_subtopics(third, [Subtopic("Inversion of control", (), ())])
    repo.create_topic(course_id, "Java Collections", "Lists and maps")

    groups = client.get(f"/api/courses/{course_id}/duplicate-topics").json()["groups"]
    assert len(groups) == 1
    group = groups[0]
    assert set(group["topic_ids"]) == {first, second, third}
    assert len(group["titles"]) == 3
    assert group["reason"] == "Same normalized title"
    assert group["title_similarity"] == 1.0
    # Content similarity is not the strongest pair's score for the whole group.
    assert group["content_similarity"] < 1.0
    assert "similarity" not in group


def test_course_detail_omits_duplicate_topics_and_endpoint_returns_groups(
    client: TestClient,
) -> None:
    """Duplicate work is on demand only; the polled course detail has no field."""
    course_id = _create_course(client)
    db = client.app.state.db
    repo = TopicRepository(db)
    repo.create_topic(course_id, "Ownership", "Memory safety")
    repo.create_topic(course_id, "Ownership!", "Memory safety")
    detail = client.get(f"/api/courses/{course_id}").json()
    assert "duplicate_topics" not in detail
    groups = client.get(f"/api/courses/{course_id}/duplicate-topics").json()
    assert len(groups["groups"]) == 1
    assert client.get("/api/courses/c_missing/duplicate-topics").status_code == 404


# ---------------------------------------------------------------------------
# Coverage summary and on-demand detail
# ---------------------------------------------------------------------------


def test_coverage_summary_and_topic_detail_contracts(client: TestClient) -> None:
    """Summary counts are cheap; detail only computes missing sources per topic."""
    course_id = _create_course(client)
    db = client.app.state.db
    first = SourceRepository(db).add(course_id, SourceKind.PDF, "Book A", "upload:a")
    second = SourceRepository(db).add(course_id, SourceKind.PDF, "Book B", "upload:b")
    repo = TopicRepository(db)
    shared_topic = repo.create_topic(course_id, "Ownership", "Memory safety.")
    repo.replace_subtopics(
        shared_topic,
        [
            Subtopic("Shared idea", (first.id, second.id), ()),
            Subtopic("Only A", (first.id,), ()),
            Subtopic("Uncited idea", (), ()),
        ],
    )
    second_topic = repo.create_topic(course_id, "Borrowing", "References.")
    repo.replace_subtopics(
        second_topic,
        [
            Subtopic("Borrow checker", ("src_unknown",), ()),
        ],
    )
    _add_questions(db, course_id, shared_topic, 2)

    # The summary route must not call the legacy full-matrix builder.
    def _fail_full_matrix(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("legacy full coverage matrix should not be built")

    monkeypatch = pytest.MonkeyPatch()
    monkeypatch.setattr(coverage_module, "build_coverage", _fail_full_matrix)
    try:
        summary_response = client.get(f"/api/courses/{course_id}/coverage")
    finally:
        monkeypatch.undo()
    assert summary_response.status_code == 200
    summary = summary_response.json()
    assert summary["course_id"] == course_id
    assert summary["topic_count"] == 2
    assert summary["subtopic_count"] == 4
    assert summary["supported_subtopic_count"] == 2
    assert summary["unsupported_subtopic_count"] == 2
    assert "gaps_by_source" not in summary
    assert "single_source_subtopics" not in summary
    first_row = next(row for row in summary["topics"] if row["id"] == shared_topic)
    assert first_row == {
        "id": shared_topic,
        "title": "Ownership",
        "subtopic_count": 3,
        "source_count": 2,
        "question_count": 2,
        "uncited_count": 1,
    }
    second_row = next(row for row in summary["topics"] if row["id"] == second_topic)
    assert second_row["source_count"] == 0
    assert second_row["uncited_count"] == 1
    assert all("subtopics" not in row and "missing" not in row for row in summary["topics"])

    detail_response = client.get(f"/api/courses/{course_id}/coverage/topic/{shared_topic}")
    assert detail_response.status_code == 200
    detail = detail_response.json()
    assert detail["course_id"] == course_id
    assert detail["topic"] == {"id": shared_topic, "title": "Ownership"}
    assert detail["sources"] == [
        {"id": first.id, "title": "Book A", "kind": "pdf"},
        {"id": second.id, "title": "Book B", "kind": "pdf"},
    ]
    assert detail["source_ids"] == [first.id, second.id]
    assert detail["question_count"] == 2
    assert detail["subtopics"] == [
        {
            "text": "Shared idea",
            "covered_by": [first.id, second.id],
            "missing": [],
        },
        {"text": "Only A", "covered_by": [first.id], "missing": [second.id]},
        {
            "text": "Uncited idea",
            "covered_by": [],
            "missing": [first.id, second.id],
        },
    ]

    # Unknown and cross-course topic ids are 404s.
    assert client.get(f"/api/courses/{course_id}/coverage/topic/topic_unknown").status_code == 404
    other_course = _create_course(client, "Other")
    other_topic = TopicRepository(db).create_topic(other_course, "Ownership", "Other")
    assert client.get(f"/api/courses/{course_id}/coverage/topic/{other_topic}").status_code == 404
    assert client.get("/api/courses/c_missing/coverage").status_code == 404
