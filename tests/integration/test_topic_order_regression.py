"""Regression test: a topic from a later PDF chapter must not become topic #1."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from course_generator.courses.extraction import LessonExtractor
from course_generator.courses.merger import merge_extracted_topics
from course_generator.courses.outline import order_topics
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM


class _ChunkTopicsLLM(StubLLM):
    """Returns one topic per PDF chunk, with a late-chapter claim that shares no words."""

    def complete(self, **kwargs: Any) -> Any:
        if kwargs.get("schema") is ContentTopicsSchema:
            text = "\n".join(str(message.content) for message in kwargs["messages"])
            if "alpha-marker" in text:
                return ContentTopicsSchema(
                    topics=[
                        ContentTopicSchema(
                            title="Foundations",
                            summary="Foundations summary.",
                            subtopics=[
                                ContentSubtopicSchema(text="alpha-marker foundations variables")
                            ],
                        )
                    ]
                )
            if "beta-marker" in text:
                return ContentTopicsSchema(
                    topics=[
                        ContentTopicSchema(
                            title="Inheritance",
                            summary="Inheritance summary.",
                            subtopics=[
                                ContentSubtopicSchema(text="beta-marker inheritance polymorphism")
                            ],
                        )
                    ]
                )
            if "gamma-marker" in text:
                return ContentTopicsSchema(
                    topics=[
                        ContentTopicSchema(
                            title="Graph Traversal",
                            summary="Traversal summary.",
                            subtopics=[
                                # Deliberately shares no words with any page text:
                                # the old grounding code fell back to page 1 here.
                                ContentSubtopicSchema(text="unmatched zebra phrase")
                            ],
                        )
                    ]
                )
        return super().complete(**kwargs)  # type: ignore[arg-type]


class _PrerequisiteLLM(StubLLM):
    """Extraction fake returning two topics with prerequisites/objectives."""

    def complete(self, **kwargs: Any) -> Any:
        if kwargs.get("schema") is ContentTopicsSchema:
            text = "\n".join(str(message.content) for message in kwargs["messages"])
            topics: list[ContentTopicSchema] = []
            if "alpha-marker" in text:
                topics.append(
                    ContentTopicSchema(
                        title="Consensus",
                        summary="Consensus protocols coordinate replicas.",
                        subtopics=[
                            ContentSubtopicSchema(
                                text="alpha-marker advanced consensus protocol",
                                source=1,
                            )
                        ],
                        learning_objectives=[
                            "  Explain consensus  ",
                            "",
                            "Explain consensus",
                            "Compare protocols",
                        ],
                        prerequisites=["Foundations", "Unknown Concept"],
                        source=1,
                    )
                )
            if "beta-marker" in text:
                topics.append(
                    ContentTopicSchema(
                        title="Foundations",
                        summary="Foundations introduce distributed systems.",
                        subtopics=[
                            ContentSubtopicSchema(
                                text="beta-marker foundations distributed systems",
                                source=2,
                            )
                        ],
                        learning_objectives=["Define distributed systems"],
                        prerequisites=[],
                        source=2,
                    )
                )
            return ContentTopicsSchema(topics=topics)
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_extraction_persists_metadata_and_orders_outline_by_prerequisite(
    tmp_path: Path,
) -> None:
    """Extraction->merge->outline persists metadata and orders prereqs first."""
    db = Database(tmp_path / "prereq_order.db")
    try:
        course = CourseRepository(db).create("Distributed Systems")
        advanced = SourceRepository(db).add(
            course.id,
            SourceKind.YOUTUBE_VIDEO,
            "Advanced",
            "https://example.test/advanced",
        )
        foundations = SourceRepository(db).add(
            course.id,
            SourceKind.YOUTUBE_VIDEO,
            "Foundations",
            "https://example.test/foundations",
        )
        segments = SegmentRepository(db)
        segments.add_many(
            advanced.id,
            [
                Segment(
                    id="seg_advanced",
                    source_id=advanced.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text=(
                        "alpha-marker advanced consensus protocol requires careful "
                        "ordering and safety proofs."
                    ),
                    locator=Locator(start_s=0.0, end_s=30.0),
                )
            ],
        )
        segments.add_many(
            foundations.id,
            [
                Segment(
                    id="seg_foundations",
                    source_id=foundations.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text=(
                        "beta-marker foundations distributed systems introduce nodes, "
                        "messages, and failure models."
                    ),
                    locator=Locator(start_s=0.0, end_s=30.0),
                )
            ],
        )
        extractor = LessonExtractor(
            TopicRepository(db),
            _PrerequisiteLLM(),
            segments=segments,
            sources=SourceRepository(db),
        )

        extracted = extractor._extract_topics(course.id)

        assert [topic.title for topic in extracted] == ["Consensus", "Foundations"]
        assert extracted[0].learning_objectives == ("Explain consensus", "Compare protocols")
        assert extracted[0].prerequisites == ("Foundations", "Unknown Concept")

        repo = TopicRepository(db)
        merge_extracted_topics(
            repo,
            StubLLM(),
            course.id,
            extracted,
            ground_refs=extractor._ground_ref,
        )
        order_topics(repo, course.id)

        topics = repo.course_topics(course.id)
        assert [topic.title for topic in topics] == ["Foundations", "Consensus"]
        by_title = {topic.title: topic for topic in topics}
        assert by_title["Consensus"].learning_objectives == (
            "Explain consensus",
            "Compare protocols",
        )
        assert by_title["Consensus"].prerequisites == ("Foundations", "Unknown Concept")
        assert by_title["Foundations"].learning_objectives == ("Define distributed systems",)
    finally:
        db.close()


def test_late_pdf_chapter_topic_stays_last_in_outline(tmp_path: Path) -> None:
    """A three-chunk PDF with a late zero-overlap claim keeps chapter order."""
    db = Database(tmp_path / "pdf_order.db")
    try:
        course = CourseRepository(db).create("Distributed Systems")
        source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
        segments: list[Segment] = []
        for page in range(1, 121):
            if page == 5:
                text = "alpha-marker foundations variables chapter"
            elif page == 60:
                text = "beta-marker inheritance polymorphism chapter"
            elif page == 110:
                text = "gamma-marker traversal graph chapter"
            else:
                text = "generic filler page prose"
            segments.append(
                Segment(
                    id=f"seg_{page}",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=text,
                    locator=Locator(page_start=page, page_end=page),
                )
            )
        SegmentRepository(db).add_many(source.id, segments)
        llm = _ChunkTopicsLLM()
        extractor = LessonExtractor(
            TopicRepository(db),
            llm,
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
        )

        extracted = extractor._extract_topics(course.id)
        assert [topic.title for topic in extracted] == [
            "Foundations",
            "Inheritance",
            "Graph Traversal",
        ]
        # Each claim carries the page bounds of its source chunk.
        assert extracted[2].subtopics[0].page_start == 101
        assert extracted[2].subtopics[0].page_end == 120

        repo = TopicRepository(db)
        merge_extracted_topics(
            repo,
            StubLLM(),
            course.id,
            extracted,
            ground_refs=extractor._ground_ref,
        )
        order_topics(repo, course.id)

        topics = repo.course_topics(course.id)
        assert [topic.title for topic in topics] == [
            "Foundations",
            "Inheritance",
            "Graph Traversal",
        ]
        page_by_title = {
            topic.title: sorted({ref.page for subtopic in topic.subtopics for ref in subtopic.refs})
            for topic in topics
        }
        assert page_by_title == {
            "Foundations": [5],
            "Inheritance": [60],
            "Graph Traversal": [101],
        }
    finally:
        db.close()
