"""Unit tests for whole-content extraction grounding.

The model sees one lesson's full text and returns plain-text subtopics; the
app locates each claim in the transcript or page text to cite it.
"""

from course_generator.courses.build import _mmss
from course_generator.courses.merger import (
    ExtractedSubtopic,
    ExtractedTopic,
    _evidence_lines,
    _validated_subtopics,
    titles_look_same,
)
from course_generator.llm.schemas import SubtopicSchema, TopicMergeSchema


def test_mmss_formats_media_timestamps() -> None:
    """Seconds render as m:ss, rolling into h:mm:ss past the hour."""
    assert _mmss(0.0) == "0:00"
    assert _mmss(75.0) == "1:15"
    assert _mmss(3723.0) == "1:02:03"


def test_evidence_lines_expand_subtopics_one_line_each() -> None:
    """Subtopic merge works claim-by-claim, not span-by-span."""
    extracted = ExtractedTopic(
        key="x1",
        title="Compression",
        summary="Fast codecs.",
        source_id="src_vid",
        subtopics=(
            ExtractedSubtopic("Gzip stays fast.", "src_vid"),
            ExtractedSubtopic("Brotli wins on repeats.", "src_vid"),
        ),
        excerpt="gzip brotli",
    )

    assert _evidence_lines(None, [extracted]) == [
        ("src_vid", "Compression: Gzip stays fast."),
        ("src_vid", "Compression: Brotli wins on repeats."),
    ]


def test_evidence_lines_fall_back_to_summary_without_subtopics() -> None:
    """A topic with no subtopics still contributes its summary line."""
    extracted = ExtractedTopic(
        key="x1",
        title="Compression",
        summary="Fast codecs.",
        source_id="src_vid",
        excerpt="gzip",
    )

    assert _evidence_lines(None, [extracted]) == [("src_vid", "Compression: Fast codecs.")]


def test_evidence_lines_use_each_subtopic_source() -> None:
    """A fused topic keeps the lesson each major subtopic came from."""
    extracted = ExtractedTopic(
        key="x1",
        title="Java Modules",
        summary="Modules and services.",
        source_id="src_a",
        subtopics=(
            ExtractedSubtopic("Exports and requires", "src_a"),
            ExtractedSubtopic("ServiceLoader", "src_b"),
        ),
    )

    assert _evidence_lines(None, [extracted]) == [
        ("src_a", "Java Modules: Exports and requires"),
        ("src_b", "Java Modules: ServiceLoader"),
    ]


def test_merge_keeps_all_distinct_subtopics_and_dedupes_overlaps() -> None:
    """Non-clashing subtopics from different sources are all kept after merge.

    Three subtopics from one lesson + three from another give six; only an
    identical/synonymous text is merged (coverage unioned, not dropped).
    """
    merged = TopicMergeSchema(
        title="Java Modules",
        summary="Modules and services.",
        subtopics=[
            SubtopicSchema(text=f"Lesson 1 theme {index}", covered_by=["src_a"])
            for index in range(3)
        ]
        + [
            SubtopicSchema(text=f"Lesson 2 theme {index}", covered_by=["src_b"])
            for index in range(3)
        ]
        + [SubtopicSchema(text="Lesson 1 theme 0", covered_by=["src_b"])],
    )

    result = _validated_subtopics(merged, {"src_a", "src_b"})

    assert len(result) == 6
    assert [subtopic.text for subtopic in result] == [
        "Lesson 1 theme 0",
        "Lesson 1 theme 1",
        "Lesson 1 theme 2",
        "Lesson 2 theme 0",
        "Lesson 2 theme 1",
        "Lesson 2 theme 2",
    ]
    assert result[0].covered_by == ("src_a", "src_b")


def test_titles_look_same_handles_exact_and_near_duplicates() -> None:
    assert titles_look_same("Java Modules (JPMS)", "Java Modules")
    assert titles_look_same("NIO Path Operations", "NIO Path and Files")
    assert not titles_look_same("Java Operators", "Java Modules")
    assert not titles_look_same("Java Threads", "Java Streams")
