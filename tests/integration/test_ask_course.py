"""Integration tests for grounded "Ask this course" retrieval and citation checks."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment, Subtopic
from course_generator.llm.schemas import AskCitationSchema, AskCourseSchema
from course_generator.research.ask import answer_course_question
from course_generator.research.retrieval import retrieve_course_segments
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)


class _FakeLLM:
    """Captures the ask prompt and returns a configured schema object."""

    def __init__(self, result: AskCourseSchema) -> None:
        self.result = result
        self.calls: list[dict[str, Any]] = []

    def complete(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return self.result


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "ask.db")
    yield database
    database.close()


def _seed(db: Database) -> tuple[str, str, str]:
    course = CourseRepository(db).create("Ask course")
    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "Memory.")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Rust Book", "upload:rust")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [Subtopic(text="Ownership rules", covered_by=(source.id,), refs=())],
    )
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text="Ownership allows one mutable owner at a time and prevents data races.",
                locator=Locator(page_start=4, page_end=4),
            ),
            Segment(
                id="seg_2",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text="Borrowing rules permit many shared references or one mutable one.",
                locator=Locator(page_start=5, page_end=5),
            ),
        ],
    )
    return course.id, topic_id, source.id


def test_ask_course_filters_hallucinated_citations_and_keeps_real_segments(
    db: Database,
) -> None:
    """Only citations matching supplied segments survive; answer stays grounded."""
    course_id, topic_id, source_id = _seed(db)
    llm = _FakeLLM(
        AskCourseSchema(
            answer="Ownership prevents data races.",
            citations=[
                AskCitationSchema(
                    source_id=source_id, segment_id="seg_1", page=4, quote="one mutable owner"
                ),
                AskCitationSchema(source_id="src_fake", segment_id="seg_fake"),
            ],
        )
    )
    result = answer_course_question(
        db, llm, course_id, "How does ownership prevent data races?", topic_id=topic_id
    )
    assert result["grounded"] is True
    assert result["answer"] == "Ownership prevents data races."
    assert [c["segment_id"] for c in result["citations"]] == ["seg_1"]
    assert result["citations"][0]["source_id"] == source_id
    assert result["citations"][0]["page"] == 4
    assert result["citations"][0]["title"] == "Rust Book"
    assert llm.calls[0]["task"] == "ask"
    assert llm.calls[0]["schema"] is AskCourseSchema


def test_ask_course_without_matching_segments_skips_llm(db: Database) -> None:
    """No retrieved segments -> honest no-grounding answer, zero LLM calls."""
    course_id, _topic_id, _source_id = _seed(db)
    llm = _FakeLLM(AskCourseSchema(answer="should not be called"))
    result = answer_course_question(db, llm, course_id, "quantum chromodynamics")
    assert result["grounded"] is False
    assert result["citations"] == []
    assert "couldn't find relevant material" in result["answer"]
    assert llm.calls == []


def test_retrieval_scopes_course_topic_and_deleted_sources(db: Database) -> None:
    """Retrieval filters by course/topic and ignores removed sources."""
    course_id, topic_id, source_id = _seed(db)
    assert retrieve_course_segments(db, course_id, "ownership", topic_id=topic_id)
    assert retrieve_course_segments(db, "c_other", "ownership") == []
    SourceRepository(db).delete(source_id)
    assert retrieve_course_segments(db, course_id, "ownership") == []
