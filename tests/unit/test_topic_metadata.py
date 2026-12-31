"""Unit tests for extraction and merge of curriculum objectives and prerequisites."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any

from course_generator.courses.extraction import LessonExtractor
from course_generator.courses.merger import (
    ExtractedSubtopic,
    ExtractedTopic,
    merge_extracted_topics,
)
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
    SubtopicSchema,
    TopicMergeSchema,
)
from course_generator.ports.llm import Message
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM


class _MetadataExtractionLLM(StubLLM):
    """Returns one topic carrying untrimmed duplicate metadata."""

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: Any,
    ) -> Any:
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Ownership",
                        summary="Ownership summary.",
                        subtopics=[
                            ContentSubtopicSchema(
                                text="ownership moves values between scopes",
                                source=1,
                            )
                        ],
                        learning_objectives=[
                            "  Explain ownership  ",
                            "",
                            "Explain ownership",
                            "Apply borrowing rules",
                        ],
                        prerequisites=[" Variables ", "Variables", ""],
                        source=1,
                    )
                ]
            )
        return super().complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )


class _MergeMetadataLLM(StubLLM):
    """Returns merge output with model-authored curriculum metadata."""

    def __init__(self, *, objectives: Sequence[str], prerequisites: Sequence[str]) -> None:
        self.objectives = tuple(objectives)
        self.prerequisites = tuple(prerequisites)

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: Any,
    ) -> Any:
        if schema is TopicMergeSchema:
            return TopicMergeSchema(
                title="Ownership",
                summary="Merged ownership summary.",
                subtopics=[
                    SubtopicSchema(
                        text="Ownership moves values.",
                        covered_by=["src_video"],
                    )
                ],
                learning_objectives=list(self.objectives),
                prerequisites=list(self.prerequisites),
            )
        return super().complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )


def test_parse_extracted_normalizes_objectives_and_prerequisites(tmp_path: Path) -> None:
    """Extraction maps trimmed/deduped objectives and prerequisites onto topics."""
    db = Database(tmp_path / "parse_metadata.db")
    try:
        extractor = LessonExtractor(TopicRepository(db), StubLLM())
        result = ContentTopicsSchema(
            topics=[
                ContentTopicSchema(
                    title=" Ownership ",
                    summary=" Ownership summary. ",
                    subtopics=[ContentSubtopicSchema(text="ownership moves values")],
                    learning_objectives=[
                        "  Explain ownership  ",
                        "",
                        "Explain ownership",
                        "Apply borrowing rules",
                    ],
                    prerequisites=[" Variables ", "Variables", " "],
                )
            ]
        )

        parsed = extractor._parse_extracted(
            result,
            [("src_a", "ownership moves values between scopes")],
            default_source=1,
        )

        assert len(parsed) == 1
        assert parsed[0].learning_objectives == (
            "Explain ownership",
            "Apply borrowing rules",
        )
        assert parsed[0].prerequisites == ("Variables",)
    finally:
        db.close()


def test_extract_topics_rekeys_and_preserves_metadata(tmp_path: Path) -> None:
    """The final extraction re-key loop keeps objectives and prerequisites."""
    db = Database(tmp_path / "extract_metadata.db")
    try:
        course = CourseRepository(db).create("Rust")
        source = SourceRepository(db).add(
            course.id, SourceKind.YOUTUBE_VIDEO, "Video", "https://example.test/v"
        )
        SegmentRepository(db).add_many(
            source.id,
            [
                Segment(
                    id="seg_a",
                    source_id=source.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text="ownership moves values between scopes and prevents double frees",
                    locator=Locator(start_s=0.0, end_s=30.0),
                )
            ],
        )
        extractor = LessonExtractor(
            TopicRepository(db),
            _MetadataExtractionLLM(),
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
        )

        extracted = extractor._extract_topics(course.id)

        assert [topic.key for topic in extracted] == ["x1"]
        assert extracted[0].learning_objectives == (
            "Explain ownership",
            "Apply borrowing rules",
        )
        assert extracted[0].prerequisites == ("Variables",)
    finally:
        db.close()


def test_direct_merge_persists_cleaned_objectives_and_prerequisites(tmp_path: Path) -> None:
    """Empty-course direct storage persists normalized curriculum metadata."""
    db = Database(tmp_path / "direct_metadata.db")
    try:
        course = CourseRepository(db).create("Rust")
        repo = TopicRepository(db)
        extracted = [
            ExtractedTopic(
                key="x1",
                title="Ownership",
                summary="Ownership summary.",
                source_id="src_a",
                subtopics=(ExtractedSubtopic("Ownership moves values.", "src_a"),),
                learning_objectives=("  Explain moves ", "Explain moves", ""),
                prerequisites=("Variables",),
            ),
            ExtractedTopic(
                key="x2",
                title="Borrowing",
                summary="Borrowing summary.",
                source_id="src_b",
                subtopics=(ExtractedSubtopic("Borrowing avoids copies.", "src_b"),),
                learning_objectives=("Explain borrowing",),
                prerequisites=("Ownership",),
            ),
        ]

        merge_extracted_topics(repo, StubLLM(), course.id, extracted)

        by_title = {topic.title: topic for topic in repo.course_topics(course.id)}
        assert by_title["Ownership"].learning_objectives == ("Explain moves",)
        assert by_title["Ownership"].prerequisites == ("Variables",)
        assert by_title["Borrowing"].learning_objectives == ("Explain borrowing",)
        assert by_title["Borrowing"].prerequisites == ("Ownership",)
    finally:
        db.close()


def test_duplicate_group_unions_extracted_and_model_metadata(tmp_path: Path) -> None:
    """Same-title first-build merge unions extracted and model metadata."""
    db = Database(tmp_path / "duplicate_metadata.db")
    try:
        course = CourseRepository(db).create("Rust")
        repo = TopicRepository(db)
        extracted = [
            ExtractedTopic(
                key="x1",
                title="Ownership",
                summary="Video ownership.",
                source_id="src_video",
                subtopics=(ExtractedSubtopic("Ownership moves values.", "src_video"),),
                learning_objectives=("Explain ownership",),
                prerequisites=("Variables",),
            ),
            ExtractedTopic(
                key="x2",
                title=" Ownership ",
                summary="Book ownership.",
                source_id="src_book",
                subtopics=(ExtractedSubtopic("Drop runs once.", "src_book"),),
                learning_objectives=("Apply ownership",),
                prerequisites=("Patterns",),
            ),
        ]
        llm = _MergeMetadataLLM(
            objectives=("Explain ownership", "Model objective"),
            prerequisites=("Variables", "Model prerequisite"),
        )

        merge_extracted_topics(repo, llm, course.id, extracted)

        (topic,) = repo.course_topics(course.id)
        assert topic.learning_objectives == (
            "Explain ownership",
            "Apply ownership",
            "Model objective",
        )
        assert topic.prerequisites == ("Variables", "Patterns", "Model prerequisite")
    finally:
        db.close()


def test_regenerated_topic_never_drops_existing_metadata(tmp_path: Path) -> None:
    """Regeneration unions existing, extracted, and model metadata."""
    db = Database(tmp_path / "regenerate_metadata.db")
    try:
        course = CourseRepository(db).create("Rust")
        repo = TopicRepository(db)
        existing_id = repo.create_topic(
            course.id,
            "Ownership",
            "Existing summary.",
            learning_objectives=("Existing objective",),
            prerequisites=("Existing prerequisite",),
        )
        extracted = [
            ExtractedTopic(
                key="x1",
                title="Ownership",
                summary="Extracted summary.",
                source_id="src_video",
                subtopics=(ExtractedSubtopic("Ownership moves values.", "src_video"),),
                learning_objectives=("Extracted objective",),
                prerequisites=("Extracted prerequisite",),
            )
        ]
        llm = _MergeMetadataLLM(
            objectives=("Model objective",),
            prerequisites=("Model prerequisite",),
        )

        merge_extracted_topics(repo, llm, course.id, extracted)

        (topic,) = repo.course_topics(course.id)
        assert topic.id == existing_id
        assert topic.learning_objectives == (
            "Existing objective",
            "Extracted objective",
            "Model objective",
        )
        assert topic.prerequisites == (
            "Existing prerequisite",
            "Extracted prerequisite",
            "Model prerequisite",
        )
    finally:
        db.close()


def test_new_topic_with_multiple_members_unions_metadata(tmp_path: Path) -> None:
    """A direct new topic created from several members unions their metadata."""
    db = Database(tmp_path / "multi_member_metadata.db")
    try:
        course = CourseRepository(db).create("Rust")
        repo = TopicRepository(db)
        repo.create_topic(course.id, "Cooking pasta", "Boiling salted water for pasta dishes.")
        extracted = [
            ExtractedTopic(
                key="x1",
                title="Ownership",
                summary="Ownership summary.",
                source_id="src_a",
                subtopics=(ExtractedSubtopic("Ownership moves values.", "src_a"),),
                learning_objectives=("Objective A",),
                prerequisites=("Prerequisite A",),
            ),
            ExtractedTopic(
                key="x1",
                title="Ownership",
                summary="Ownership summary two.",
                source_id="src_b",
                subtopics=(ExtractedSubtopic("Drop runs once.", "src_b"),),
                learning_objectives=("Objective B",),
                prerequisites=("Prerequisite B",),
            ),
        ]

        merge_extracted_topics(repo, StubLLM(), course.id, extracted)

        by_title = {topic.title: topic for topic in repo.course_topics(course.id)}
        assert by_title["Ownership"].learning_objectives == ("Objective A", "Objective B")
        assert by_title["Ownership"].prerequisites == (
            "Prerequisite A",
            "Prerequisite B",
        )
    finally:
        db.close()
