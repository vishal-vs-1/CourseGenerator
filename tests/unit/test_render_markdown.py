"""Golden-file tests for Markdown rendering."""

from pathlib import Path

from course_generator.domain.enums import QuestionOrigin, QuestionType, SourceKind
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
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


def test_section_inline_examples_and_diagram_render_in_place() -> None:
    """Per-subtopic examples/diagrams render inside their section before the next one."""
    topic = CourseTopic("t1", "c1", "Closures", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Closures retain lexical bindings.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v2",
        sections=(
            NoteSection(
                heading="Captured bindings",
                body="A closure keeps the binding alive.",
                subtopic="Lexical Scope and Free Variables",
                examples=(NoteExample(title="Counter", body="const next = makeCounter();"),),
                visual_html='<div class="flow">Scope -&gt; Closure</div>',
                visual_caption="Closure capture visual",
                diagram={
                    "kind": "flowchart",
                    "mermaid": "flowchart LR\n  A[Scope] --> B[Closure]",
                    "caption": "Closure capture",
                },
            ),
            NoteSection(
                heading="Per-iteration bindings",
                body="let creates a fresh binding each iteration.",
                subtopic="Closures in Loops and Memory Retention",
                examples=(
                    NoteExample(title="Loop closure", body="for (let i = 0; i < 3; i++) {}"),
                ),
            ),
        ),
    )

    rendered = render_notes("JavaScript", [topic], {"t1": note})

    assert "**Subtopic:** Lexical Scope and Free Variables" in rendered
    assert "#### Example: Counter" in rendered
    assert "#### Example: Loop closure" in rendered
    assert "```mermaid\nflowchart LR\n  A[Scope] --> B[Closure]\n```" in rendered
    assert '<div class="flow">Scope -&gt; Closure</div>' in rendered
    assert "_Closure capture visual_" in rendered
    assert "### Examples" not in rendered
    first_section = rendered.index("### Captured bindings")
    first_visual = rendered.index('<div class="flow">Scope -&gt; Closure</div>')
    first_example = rendered.index("#### Example: Counter")
    second_section = rendered.index("### Per-iteration bindings")
    second_example = rendered.index("#### Example: Loop closure")
    assert first_section < first_visual < first_example < second_section < second_example


def test_ordered_note_blocks_render_in_place_with_legacy_diagram_fallback() -> None:
    """New sections render every block type in order, ignoring derived legacy fields."""
    topic = CourseTopic("t1", "c1", "Java Classes", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Classes describe objects.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v3",
        sections=(
            NoteSection(
                heading="From class to object",
                body="Derived legacy body that must not duplicate blocks.",
                subtopic="Creating Objects",
                examples=(NoteExample(title="Derived example", body="duplicate body"),),
                blocks=(
                    NoteBlock(type="paragraph", text="A class is the blueprint."),
                    NoteBlock(type="code", language="java", code="Cat first = new Cat();"),
                    NoteBlock(type="output", text="first.name == null"),
                    NoteBlock(
                        type="callout",
                        variant="common_mistake",
                        title="Class vs object",
                        text="`new Cat()` creates an object.",
                    ),
                    NoteBlock(
                        type="example",
                        title="Pet shop cats",
                        text="Milo and Luna share fields but hold different values.",
                    ),
                    NoteBlock(
                        type="table",
                        headers=("Name", "Age"),
                        rows=(("Milo", "3"), ("Luna", "2")),
                    ),
                    NoteBlock(
                        type="visual",
                        visual_html='<div class="flow">Class -&gt; Object</div>',
                        visual_caption="Class to object flow",
                    ),
                    NoteBlock(
                        type="self_check",
                        question="How many objects were created?",
                        answer="Two.",
                    ),
                ),
                diagram={
                    "kind": "flowchart",
                    "mermaid": "flowchart LR\n  A[Class] --> B[Object]",
                    "caption": "Legacy section diagram",
                },
            ),
        ),
    )

    rendered = render_notes("Java", [topic], {"t1": note})

    markers = [
        "A class is the blueprint.",
        "```java\nCat first = new Cat();\n```",
        "**Output:**",
        "first.name == null",
        "> **Common mistake: Class vs object**",
        "`new Cat()` creates an object.",
        "#### Example: Pet shop cats",
        "Milo and Luna share fields but hold different values.",
        "| Name | Age |",
        "| --- | --- |",
        "| Milo | 3 |",
        "| Luna | 2 |",
        '<div class="flow">Class -&gt; Object</div>',
        "_Class to object flow_",
        "<details>",
        "How many objects were created?",
        "Two.",
        "flowchart LR\n  A[Class] --> B[Object]",
        "_Legacy section diagram_",
    ]
    positions = [rendered.index(marker) for marker in markers]
    assert positions == sorted(positions)
    assert "Derived legacy body" not in rendered
    assert "Derived example" not in rendered


def test_quiz_markdown_includes_accepted_answers_rubric_and_option_feedback() -> None:
    """New assessment metadata appears only when present in quiz Markdown."""
    question = Question(
        id="q1",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.SHORT,
        prompt="Explain ownership.",
        options=(),
        answer="One owner at a time.",
        explanation="Moves transfer ownership.",
        difficulty=2,
        source_ref=None,
        accepted_answers=("Single owner",),
        rubric=("Mentions one owner", "Mentions moves"),
        option_feedback={"Move": "Transfers ownership."},
    )

    rendered = render_quiz("Rust", [question])

    assert "Also accepted: Single owner" in rendered
    assert "Rubric:" in rendered
    assert "- Mentions one owner" in rendered
    assert "**Move:** Transfers ownership." in rendered
