"""Pin persisted enum values.

These values are stored in SQLite. If one changes, existing databases silently
misread rows, so a failing test here should be treated as a migration warning.
"""

from course_generator.domain.enums import (
    JobState,
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)


def test_source_kind_values_are_stable() -> None:
    assert {kind.value for kind in SourceKind} == {
        "youtube_video",
        "local_video",
        "pdf",
        "audio",
        "web_article",
        "text_file",
    }


def test_job_state_values_are_stable() -> None:
    assert {state.value for state in JobState} == {
        "pending",
        "media_pending",
        "ingested",
        "extracted",
        "enriched",
        "ocr_pending",
        "topics_done",
        "dead",
    }


def test_segment_kind_values_are_stable() -> None:
    assert {kind.value for kind in SegmentKind} == {
        "transcript",
        "ocr",
        "vision",
        "chapter",
        "pdf_text",
        "text",
    }


def test_question_origin_values_are_stable() -> None:
    assert {origin.value for origin in QuestionOrigin} == {"video", "extension", "gapfill"}


def test_question_type_values_are_stable() -> None:
    assert {kind.value for kind in QuestionType} == {"mcq", "short", "truefalse"}
