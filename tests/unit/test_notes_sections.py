"""Unit tests for per-subtopic note sections, inline examples, and diagrams."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar, cast

from pydantic import BaseModel

from course_generator.domain.models import CourseTopic, NoteExample, NoteSection, Subtopic
from course_generator.llm.schemas import (
    NoteExampleSchema,
    NoteSectionSchema,
    NotesSchema,
    VisualSchema,
)
from course_generator.notes.generator import generate_note
from course_generator.ports.llm import Message

T = TypeVar("T", bound=BaseModel)

VALID_MERMAID = "flowchart LR\n  A[Scope] --> B[Closure]"


class RecordingLLM:
    """Fake LLM returning a configured NotesSchema and recording messages."""

    def __init__(self, result: NotesSchema) -> None:
        self.result = result
        self.calls: list[tuple[str, str, list[Message], type[BaseModel]]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Record one completion call and return the configured notes."""
        self.calls.append((task, prompt_version, list(messages), schema))
        if schema is not NotesSchema:
            raise AssertionError(f"unexpected schema {schema.__name__}")
        return cast(T, self.result)


def _topic() -> CourseTopic:
    """One merged topic with two distinct major subtopics."""
    return CourseTopic(
        id="t1",
        course_id="c1",
        title="Closures",
        summary="",
        position=0,
        subtopics=(
            Subtopic("Lexical Scope and Free Variables", ("src_1",), ()),
            Subtopic("Closures in Loops and Memory Retention", ("src_1",), ()),
        ),
    )


def _two_subtopic_schema() -> NotesSchema:
    """New-format notes with one labeled section and inline content per subtopic."""
    return NotesSchema(
        summary="Closures retain lexical bindings after their outer function returns.",
        sections=[
            NoteSectionSchema(
                subtopic="Lexical Scope and Free Variables",
                heading="Captured bindings",
                body="A closure keeps the binding alive.",
                visual_html='<div class="flow">Scope -&gt; Closure</div>',
                visual_caption="How lexical scope becomes captured",
                examples=[NoteExampleSchema(title="Counter", body="const next = makeCounter();")],
            ),
            NoteSectionSchema(
                subtopic="Closures in Loops and Memory Retention",
                heading="Per-iteration bindings",
                body="let creates a fresh binding each iteration.",
                examples=[],
                diagram=None,
            ),
        ],
        key_points=["Closures capture lexical environments."],
    )


def test_generate_note_builds_per_subtopic_sections_with_inline_examples_and_diagram() -> None:
    """Each subtopic becomes one labeled section with inline example/diagram fields."""
    llm = RecordingLLM(_two_subtopic_schema())

    note = generate_note(_topic(), llm, excerpts={"src_1": "Closures capture variables."})

    assert len(note.sections) == 2
    first, second = note.sections
    assert first.id.startswith("sec_")
    assert second.id.startswith("sec_")
    assert first.id != second.id
    assert NoteSection(
        heading=first.heading,
        body=first.body,
        subtopic=first.subtopic,
        examples=first.examples,
        visual_html=first.visual_html,
        visual_caption=first.visual_caption,
        blocks=first.blocks,
        diagram=first.diagram,
    ) == NoteSection(
        heading="Captured bindings",
        body="A closure keeps the binding alive.",
        subtopic="Lexical Scope and Free Variables",
        examples=(NoteExample(title="Counter", body="const next = makeCounter();"),),
        visual_html='<div class="flow">Scope -&gt; Closure</div>',
        visual_caption="How lexical scope becomes captured",
    )
    assert second.subtopic == "Closures in Loops and Memory Retention"
    assert second.examples == ()
    assert second.diagram is None
    assert second.visual_html == ""
    # New-format notes keep examples/diagrams inline, not duplicated at the tail.
    assert note.examples == ()
    assert note.diagram is None
    # Evidence carries full source content and a numbered subtopic checklist.
    user = llm.calls[0][2][-1].content
    assert "SOURCE CONTENT:\nClosures capture variables." in user
    assert "MAJOR SUBTOPICS" in user
    assert "1. Lexical Scope and Free Variables" in user
    assert "2. Closures in Loops and Memory Retention" in user


def test_generate_note_keeps_legacy_note_level_examples_when_sections_have_none() -> None:
    """Old model output with flat examples still builds a usable note fallback."""
    legacy = NotesSchema(
        summary="Closures retain lexical bindings after their outer function returns.",
        sections=[
            NoteSectionSchema(
                subtopic="Lexical Scope and Free Variables",
                heading="Old scope section",
                body="A closure keeps the captured binding alive.",
            ),
            NoteSectionSchema(
                subtopic="Closures in Loops and Memory Retention",
                heading="Old loop section",
                body="Each iteration can create a fresh binding.",
            ),
        ],
        examples=[NoteExampleSchema(title="Old example", body="Old example body.")],
        key_points=["Closures keep captured bindings alive."],
    )
    note = generate_note(_topic(), RecordingLLM(legacy))

    assert [section.heading for section in note.sections] == [
        "Old scope section",
        "Old loop section",
    ]
    assert [section.subtopic for section in note.sections] == [
        "Lexical Scope and Free Variables",
        "Closures in Loops and Memory Retention",
    ]
    assert all(section.id.startswith("sec_") for section in note.sections)
    assert note.examples == (NoteExample(title="Old example", body="Old example body."),)


def test_invalid_visual_html_is_repaired_once_without_touching_prose() -> None:
    """Scripts/external visuals trigger one focused VisualSchema repair call."""
    invalid_notes = NotesSchema(
        summary="Closures retain lexical bindings after their outer function returns.",
        sections=[
            NoteSectionSchema(
                subtopic="Lexical Scope and Free Variables",
                heading="Captured bindings",
                body="A closure keeps the binding alive.",
                visual_html="<script>alert(1)</script>",
                visual_caption="Bad visual",
                examples=[NoteExampleSchema(title="Counter", body="makeCounter()")],
            ),
            NoteSectionSchema(
                subtopic="Closures in Loops and Memory Retention",
                heading="Per-iteration bindings",
                body="Each loop iteration gets a fresh binding.",
            ),
        ],
        key_points=["Closures keep captured variables alive."],
    )
    repaired = VisualSchema(
        visual_html='<div class="flow">Scope -&gt; Closure</div>',
        visual_caption="How scope becomes a closure",
    )

    class RepairVisualLLM:
        """Fake LLM returning invalid visual HTML then a repaired visual."""

        def __init__(self) -> None:
            self.schemas: list[type[BaseModel]] = []

        def complete(
            self,
            *,
            task: str,
            prompt_version: str,
            messages: Sequence[Message],
            schema: type[T],
        ) -> T:
            """Serve notes or the configured visual repair."""
            self.schemas.append(schema)
            if schema is NotesSchema:
                return cast(T, invalid_notes)
            if schema is VisualSchema:
                return cast(T, repaired)
            raise AssertionError(f"unexpected schema {schema.__name__}")

    llm = RepairVisualLLM()
    note = generate_note(_topic(), llm)

    assert llm.schemas == [NotesSchema, VisualSchema]
    section, second = note.sections
    assert section.visual_html == '<div class="flow">Scope -&gt; Closure</div>'
    assert section.visual_caption == "How scope becomes a closure"
    assert section.body == "A closure keeps the binding alive."
    assert section.examples == (NoteExample(title="Counter", body="makeCounter()"),)
    assert second.subtopic == "Closures in Loops and Memory Retention"


def test_still_unsafe_visual_html_is_dropped_without_touching_prose() -> None:
    """An invalid visual that stays unsafe after repair is dropped safely."""
    invalid_notes = NotesSchema(
        summary="Closures retain lexical bindings after their outer function returns.",
        sections=[
            NoteSectionSchema(
                subtopic="Lexical Scope and Free Variables",
                heading="Captured bindings",
                body="A closure keeps captured variables alive.",
                visual_html='<img src="https://example.com/x.png">',
                visual_caption="External image",
            ),
            NoteSectionSchema(
                subtopic="Closures in Loops and Memory Retention",
                heading="Per-iteration bindings",
                body="Each loop iteration gets a fresh binding.",
            ),
        ],
        key_points=["Closures keep captured variables alive."],
    )

    class StillBadVisualLLM:
        """Fake LLM whose visual repair still contains an external URL."""

        def complete(
            self,
            *,
            task: str,
            prompt_version: str,
            messages: Sequence[Message],
            schema: type[T],
        ) -> T:
            """Serve invalid notes then an equally invalid repair."""
            if schema is NotesSchema:
                return cast(T, invalid_notes)
            if schema is VisualSchema:
                return cast(
                    T,
                    VisualSchema(
                        visual_html='<img src="https://example.com/y.png">',
                        visual_caption="Still external",
                    ),
                )
            raise AssertionError(f"unexpected schema {schema.__name__}")

    note = generate_note(_topic(), StillBadVisualLLM())

    section = note.sections[0]
    assert section.visual_html == ""
    assert section.visual_caption == ""
    assert section.body == "A closure keeps captured variables alive."
