"""Unit tests for diagram-only repair in notes generation.

Invalid Mermaid used to trigger a whole-note regeneration, risking prose
degradation; these tests pin the focused ``DiagramSchema`` repair call and the
guarantee that already-validated prose survives every repair outcome.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar, cast

import pytest
from pydantic import BaseModel

from course_generator.domain.errors import ValidationError
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteExample,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION, diagram_repair_messages
from course_generator.llm.schemas import (
    DiagramSchema,
    NoteExampleSchema,
    NoteSectionSchema,
    NotesSchema,
)
from course_generator.notes.generator import generate_note
from course_generator.ports.llm import Message

T = TypeVar("T", bound=BaseModel)

INVALID_MERMAID = "definitely not a mermaid diagram"
VALID_MERMAID = "flowchart LR\n  A[Input] --> B[Output]"
INVALID_NOTES = NotesSchema(
    summary="Ownership keeps exactly one owner for each value.",
    sections=[
        NoteSectionSchema(
            subtopic="moves transfer ownership",
            heading="Moves",
            body="A move transfers ownership.",
        ),
    ],
    examples=[
        NoteExampleSchema(title="Move", body="let y = x;"),
        NoteExampleSchema(title="Borrow", body="let r = &x;"),
    ],
    key_points=["Each value has a single owner.", "Moves invalidate the source."],
    diagram=DiagramSchema(kind="flowchart", mermaid=INVALID_MERMAID, caption="Ownership"),
)


class FakeRepairLLM:
    """Fake ``LLMPort`` returning fixed notes then a fixed repair outcome."""

    def __init__(
        self,
        repair_result: DiagramSchema | None = None,
        repair_error: Exception | None = None,
    ) -> None:
        self.calls: list[tuple[str, str, list[Message], type[BaseModel]]] = []
        self._repair_result = repair_result
        self._repair_error = repair_error

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Record each call and serve notes or the configured repair outcome."""
        self.calls.append((task, prompt_version, list(messages), schema))
        if schema is NotesSchema:
            return cast(T, INVALID_NOTES)
        if schema is DiagramSchema:
            if self._repair_error is not None:
                raise self._repair_error
            if self._repair_result is None:
                raise AssertionError("repair fake expected a result or an error")
            return cast(T, self._repair_result)
        raise AssertionError(f"unexpected schema {schema.__name__}")


def _topic() -> CourseTopic:
    """One merged topic with a single subtopic."""
    return CourseTopic(
        id="t1",
        course_id="c1",
        title="Ownership",
        summary="",
        position=0,
        subtopics=(Subtopic("moves transfer ownership", ("src_1",), ()),),
    )


def _assert_prose_preserved(note: Note) -> None:
    """Summary, sections, examples, and key points match the input verbatim."""
    assert note.summary == INVALID_NOTES.summary
    assert len(note.sections) == 1
    section = note.sections[0]
    assert section.id.startswith("sec_")
    assert (
        section.heading,
        section.body,
        section.subtopic,
        section.examples,
        section.diagram,
        section.blocks,
    ) == ("Moves", "A move transfers ownership.", "moves transfer ownership", (), None, ())
    assert note.examples == (
        NoteExample(title="Move", body="let y = x;"),
        NoteExample(title="Borrow", body="let r = &x;"),
    )
    assert note.key_points == tuple(INVALID_NOTES.key_points)
    assert note.timestamps == ()


def test_diagram_repair_uses_diagram_schema_and_preserves_prose() -> None:
    """An invalid diagram triggers one DiagramSchema call; prose stays intact."""
    llm = FakeRepairLLM(
        repair_result=DiagramSchema(
            kind="flowchart",
            mermaid=VALID_MERMAID,
            caption="Ownership flow",
        )
    )

    note = generate_note(_topic(), llm)

    assert len(llm.calls) == 2
    task, prompt_version, messages, schema = llm.calls[1]
    assert task == "notes"
    assert prompt_version == PROMPT_VERSION
    assert schema is DiagramSchema
    user = messages[-1].content
    assert "Ownership" in user
    assert INVALID_MERMAID in user
    assert "known type" in user
    _assert_prose_preserved(note)
    assert note.diagram == {
        "kind": "flowchart",
        "mermaid": VALID_MERMAID,
        "caption": "Ownership flow",
    }


def test_still_invalid_repaired_diagram_drops_only_the_diagram() -> None:
    """A repair that stays invalid drops the diagram and keeps the prose."""
    llm = FakeRepairLLM(
        repair_result=DiagramSchema(
            kind="flowchart",
            mermaid="flowchart LR\n  A[a --> B[b",
            caption="Broken",
        )
    )

    note = generate_note(_topic(), llm)

    assert len(llm.calls) == 2
    assert llm.calls[1][3] is DiagramSchema
    assert note.diagram is None
    _assert_prose_preserved(note)


@pytest.mark.parametrize("empty_mermaid", ["", "   \n  "])
def test_empty_repaired_diagram_drops_only_the_diagram(empty_mermaid: str) -> None:
    """An empty repaired mermaid drops the diagram without touching prose."""
    llm = FakeRepairLLM(
        repair_result=DiagramSchema(kind="flowchart", mermaid=empty_mermaid, caption="Empty")
    )

    note = generate_note(_topic(), llm)

    assert len(llm.calls) == 2
    assert llm.calls[1][3] is DiagramSchema
    assert note.diagram is None
    _assert_prose_preserved(note)


def test_repair_validation_error_drops_only_the_diagram() -> None:
    """A failed repair call keeps the already-validated note prose."""
    llm = FakeRepairLLM(repair_error=ValidationError("invalid DiagramSchema after retries"))

    note = generate_note(_topic(), llm)

    assert len(llm.calls) == 2
    assert llm.calls[1][3] is DiagramSchema
    assert note.diagram is None
    _assert_prose_preserved(note)


def test_valid_diagram_skips_repair_call() -> None:
    """A structurally valid diagram is kept with no extra model call."""
    valid_notes = INVALID_NOTES.model_copy(
        update={"diagram": DiagramSchema(mermaid=VALID_MERMAID, caption="Valid")}
    )

    class ValidDiagramLLM:
        """Fake LLM returning notes with an already-valid diagram."""

        def __init__(self) -> None:
            self.calls: list[type[BaseModel]] = []

        def complete(
            self,
            *,
            task: str,
            prompt_version: str,
            messages: Sequence[Message],
            schema: type[T],
        ) -> T:
            """Record the schema and return the valid notes fixture."""
            self.calls.append(schema)
            return cast(T, valid_notes)

    llm = ValidDiagramLLM()
    note = generate_note(_topic(), llm)

    assert llm.calls == [NotesSchema]
    assert note.diagram == {"kind": "flowchart", "mermaid": VALID_MERMAID, "caption": "Valid"}
    _assert_prose_preserved(note)


def test_section_diagram_repair_keeps_section_examples_and_subtopic() -> None:
    """An invalid per-section diagram is repaired without touching inline content."""
    notes_with_section_diagram = NotesSchema(
        summary="Moves transfer ownership while borrowing shares access safely.",
        sections=[
            NoteSectionSchema(
                subtopic="moves transfer ownership",
                heading="Move semantics",
                body="A move transfers ownership.",
                examples=[NoteExampleSchema(title="Move", body="let y = x;")],
                diagram=DiagramSchema(mermaid=INVALID_MERMAID, caption="Move flow"),
            )
        ],
        key_points=["Each value has a single owner."],
    )

    class SectionDiagramLLM:
        """Fake LLM returning one section diagram then a valid repair."""

        def __init__(self) -> None:
            self.calls: list[type[BaseModel]] = []

        def complete(
            self,
            *,
            task: str,
            prompt_version: str,
            messages: Sequence[Message],
            schema: type[T],
        ) -> T:
            """Serve notes or the configured diagram repair."""
            self.calls.append(schema)
            if schema is NotesSchema:
                return cast(T, notes_with_section_diagram)
            if schema is DiagramSchema:
                return cast(
                    T,
                    DiagramSchema(
                        kind="flowchart",
                        mermaid=VALID_MERMAID,
                        caption="Move flow repaired",
                    ),
                )
            raise AssertionError(f"unexpected schema {schema.__name__}")

    llm = SectionDiagramLLM()
    note = generate_note(_topic(), llm)

    assert llm.calls == [NotesSchema, DiagramSchema]
    assert note.diagram is None
    [section] = note.sections
    assert section.subtopic == "moves transfer ownership"
    assert section.examples == (NoteExample(title="Move", body="let y = x;"),)
    assert section.diagram == {
        "kind": "flowchart",
        "mermaid": VALID_MERMAID,
        "caption": "Move flow repaired",
    }


def test_diagram_repair_prompt_asks_only_for_the_diagram() -> None:
    """Repair prompt carries topic, bad diagram, and error, and forbids prose."""
    messages = diagram_repair_messages("Ownership", INVALID_MERMAID, "unbalanced brackets")

    assert [message.role for message in messages] == ["system", "user"]
    assert "ONLY" in messages[0].content
    assert "note prose" in messages[0].content
    user = messages[1].content
    assert "TOPIC: Ownership" in user
    assert f"PREVIOUS DIAGRAM:\n{INVALID_MERMAID}" in user
    assert "VALIDATION ERROR: unbalanced brackets" in user
    assert "kind, mermaid, and caption" in user
