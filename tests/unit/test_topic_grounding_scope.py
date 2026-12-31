"""Regression tests for provenance grounding scope and outline fallbacks.

Covers the bug where a claim from a later PDF chapter was cited to page 1
(no word overlap fell back to the first segment, and grounding searched the
whole document instead of the chunk the claim came from), which then sorted
that later topic first in the deterministic outline.
"""

from __future__ import annotations

from pathlib import Path

from course_generator.courses.extraction import LessonExtractor
from course_generator.courses.merger import _page_bounds_for_claim
from course_generator.courses.outline import order_topics
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment, SourceCitation, Subtopic
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM


def _pdf_segments(source_id: str) -> list[Segment]:
    """Two pages that share the same wording plus a trailing filler page."""
    return [
        Segment(
            id="seg_p1",
            source_id=source_id,
            kind=SegmentKind.PDF_TEXT,
            text="equilibrium stability chapter one",
            locator=Locator(page_start=1, page_end=1),
        ),
        Segment(
            id="seg_p10",
            source_id=source_id,
            kind=SegmentKind.PDF_TEXT,
            text="filler administrative notes",
            locator=Locator(page_start=10, page_end=10),
        ),
        Segment(
            id="seg_p55",
            source_id=source_id,
            kind=SegmentKind.PDF_TEXT,
            text="equilibrium stability chapter ten",
            locator=Locator(page_start=55, page_end=55),
        ),
    ]


def test_ground_ref_is_scoped_to_the_chunk_page_range(tmp_path: Path) -> None:
    """A later chapter phrase repeated on page 1 cites the chunk's page, not page 1."""
    db = Database(tmp_path / "ground.db")
    try:
        course = CourseRepository(db).create("Physics")
        source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(db).add_many(source.id, _pdf_segments(source.id))
        extractor = LessonExtractor(
            TopicRepository(db),
            StubLLM(),
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
        )

        scoped = extractor._ground_ref(
            source.id, "equilibrium stability", page_start=51, page_end=60
        )
        assert scoped is not None
        assert scoped.page == 55

        unscoped = extractor._ground_ref(source.id, "equilibrium stability")
        assert unscoped is not None
        assert unscoped.page == 1
    finally:
        db.close()


def test_ground_ref_never_fabricates_a_first_page_ref_for_unmatched_claims(
    tmp_path: Path,
) -> None:
    """Zero overlap without bounds returns None; with bounds it cites the chunk start."""
    db = Database(tmp_path / "ground_fallback.db")
    try:
        course = CourseRepository(db).create("Physics")
        source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(db).add_many(source.id, _pdf_segments(source.id))
        extractor = LessonExtractor(
            TopicRepository(db),
            StubLLM(),
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
        )

        assert extractor._ground_ref(source.id, "unmatched zebra phrase") is None

        fallback = extractor._ground_ref(
            source.id, "unmatched zebra phrase", page_start=51, page_end=60
        )
        assert fallback is not None
        assert fallback.page == 55  # first segment inside the chunk
        assert fallback.kind is SourceKind.PDF
        assert fallback.excerpt
    finally:
        db.close()


def test_ground_ref_media_uses_positive_overlap_only(tmp_path: Path) -> None:
    """Media grounding keeps the earliest matching timestamp and rejects unrelated claims."""
    db = Database(tmp_path / "ground_media.db")
    try:
        course = CourseRepository(db).create("Rust")
        source = SourceRepository(db).add(
            course.id, SourceKind.YOUTUBE_VIDEO, "Video", "https://example.test/v"
        )
        SegmentRepository(db).add_many(
            source.id,
            [
                Segment(
                    id="seg_t0",
                    source_id=source.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text="introduction motivation",
                    locator=Locator(start_s=0.0, end_s=10.0),
                ),
                Segment(
                    id="seg_t60",
                    source_id=source.id,
                    kind=SegmentKind.TRANSCRIPT,
                    text="ownership borrowing rules",
                    locator=Locator(start_s=60.0, end_s=70.0),
                ),
            ],
        )
        extractor = LessonExtractor(
            TopicRepository(db),
            StubLLM(),
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
        )

        grounded = extractor._ground_ref(source.id, "ownership borrowing")
        assert grounded is not None
        assert grounded.ts == "1:00"
        assert extractor._ground_ref(source.id, "unmatched zebra") is None
    finally:
        db.close()


def test_rewritten_claim_page_bounds_use_overlap_then_widest_range() -> None:
    """Merged/rewritten claims inherit the closest chunk bounds, else the source span."""
    hints = [
        ("src", "alpha beta", 10, 20),
        ("src", "gamma delta", 101, 120),
        ("other", "alpha beta", 1, 2),
    ]
    assert _page_bounds_for_claim("alpha rewritten", "src", hints) == (10, 20)
    assert _page_bounds_for_claim("totally different wording", "src", hints) == (10, 120)
    assert _page_bounds_for_claim("alpha", "missing", hints) == (None, None)


def test_outline_keeps_unreferenced_topics_after_referenced_ones(tmp_path: Path) -> None:
    """A topic without refs must not jump ahead of chapter-one references."""
    db = Database(tmp_path / "outline.db")
    try:
        course = CourseRepository(db).create("Physics")
        source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
        topics = TopicRepository(db)

        def add(title: str, page: int | None) -> None:
            topic_id = topics.create_topic(course.id, title, f"{title} summary")
            refs = (
                (
                    SourceCitation(
                        source_id=source.id,
                        kind=SourceKind.PDF,
                        page=page,
                        excerpt=title,
                    ),
                )
                if page is not None
                else ()
            )
            topics.replace_subtopics(
                topic_id,
                [
                    Subtopic(
                        text=f"{title} claim",
                        covered_by=(source.id,),
                        refs=refs,
                    )
                ],
            )

        add("Foundations", 5)
        add("Inheritance", 60)
        add("Unreferenced Later Topic", None)

        order_topics(topics, course.id)

        assert [topic.title for topic in topics.course_topics(course.id)] == [
            "Foundations",
            "Inheritance",
            "Unreferenced Later Topic",
        ]
    finally:
        db.close()
