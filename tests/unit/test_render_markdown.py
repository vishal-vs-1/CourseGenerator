"""Golden-file tests for Markdown rendering."""

from pathlib import Path

from course_generator.domain.enums import QuestionOrigin, QuestionType, SourceKind
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteExample,
    NoteSection,
    Question,
    SourceCitation,
)
from course_generator.render.markdown import render_notes, render_quiz

GOLDEN = Path(__file__).parent.parent / "golden"


def test_notes_markdown_matches_golden() -> None:
    topic = CourseTopic(
        id="t1",
        course_id="c1",
        title="Ownership",
        summary="",
        position=0,
        subtopics=(),
    )
    note = Note(
        topic_id="t1",
        summary="Ownership prevents double frees.",
        key_points=("Moves transfer ownership.",),
        diagram={
            "kind": "flowchart",
            "mermaid": "flowchart LR\n  A[value] --> B[owner]",
            "caption": "Ownership move",
        },
        gaps={"src_1": ["lifetimes"]},
        timestamps=(),
        prompt_version="v1",
        sections=(
            NoteSection(
                heading="How ownership works",
                body="Each value has exactly one owner at a time.",
            ),
        ),
        examples=(
            NoteExample(
                title="Moving a String",
                body='let a = String::from("hi"); let b = a; // a can no longer be used',
            ),
        ),
    )

    rendered = render_notes("Rust", [topic], {"t1": note})

    assert rendered == (GOLDEN / "notes.md").read_text(encoding="utf-8")


def test_unfenced_code_example_renders_as_code_block() -> None:
    """Model code examples without ``` fences still export as fenced code."""
    topic = CourseTopic("t1", "c1", "Java", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Summary.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v1",
        sections=(NoteSection("Classes", "A class describes objects."),),
        examples=(
            NoteExample(
                title="Cat",
                body="public class Cat {\n    String name;\n}",
            ),
            NoteExample(
                title="Analogy",
                body="Think of a class as a cookie cutter and objects as the cookies.",
            ),
        ),
    )

    rendered = render_notes("Java", [topic], {"t1": note})

    assert "```java\npublic class Cat {\n    String name;\n}\n```" in rendered
    assert "Think of a class as a cookie cutter" in rendered
    assert "```\nThink of a class" not in rendered


def test_quiz_markdown_matches_golden() -> None:
    question = Question(
        id="q1",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="What does ownership prevent?",
        options=("Double frees", "Copies"),
        answer="Double frees",
        explanation="Each value has one owner.",
        difficulty=2,
        source_ref=SourceCitation(source_id="src_1", kind=SourceKind.YOUTUBE_VIDEO, ts="12:34"),
    )

    rendered = render_quiz("Rust", [question])

    assert rendered == (GOLDEN / "quiz.md").read_text(encoding="utf-8")


def test_note_markdown_omits_timestamps_and_quiz_omits_source_refs() -> None:
    topic = CourseTopic("t1", "c1", "Ownership", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Summary.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=({"ref": "src_1 | youtube_video | 00:00", "note": "intro"},),
        prompt_version="v1",
        sections=(NoteSection("Concept", "Body."),),
        examples=(NoteExample("Example", "Prose example."),),
    )
    rendered_notes = render_notes("Rust", [topic], {"t1": note})
    assert "Key timestamps" not in rendered_notes
    assert "src_1" not in rendered_notes
    question = Question(
        id="q1",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="What does ownership prevent?",
        options=("Double frees", "Copies"),
        answer="Double frees",
        explanation="Each value has one owner.",
        difficulty=2,
        source_ref=SourceCitation(source_id="src_1", kind=SourceKind.YOUTUBE_VIDEO, ts="12:34"),
    )
    rendered_quiz = render_quiz("Rust", [question])
    assert "Source:" not in rendered_quiz
