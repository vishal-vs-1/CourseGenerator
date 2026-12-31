"""Unit tests for strict new-generation note validation and repair retries."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar, cast

import pytest
from pydantic import BaseModel

from course_generator.domain.errors import ValidationError
from course_generator.domain.models import CourseTopic, Note, NoteBlock, NoteSection, Subtopic
from course_generator.llm.schemas import NoteBlockSchema, NoteSectionSchema, NotesSchema
from course_generator.notes.generator import generate_note
from course_generator.notes.validation import validate_generated_note
from course_generator.ports.llm import Message

T = TypeVar("T", bound=BaseModel)


def _topic() -> CourseTopic:
    """Topic with two planned subtopics."""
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


def _valid_note() -> Note:
    """A complete note satisfying every strict new-generation check."""
    return Note(
        topic_id="t1",
        summary="Closures retain lexical bindings after their outer function returns.",
        key_points=("Closures capture variables from enclosing scopes.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v",
        sections=(
            NoteSection(
                heading="Captured bindings",
                body="",
                subtopic="Lexical Scope and Free Variables",
                blocks=(
                    NoteBlock(type="paragraph", text="A closure keeps captured bindings alive."),
                ),
            ),
            NoteSection(
                heading="Per-iteration bindings",
                body="",
                subtopic="Closures in Loops and Memory Retention",
                blocks=(
                    NoteBlock(
                        type="paragraph",
                        text="Each loop iteration can create a fresh binding.",
                    ),
                ),
            ),
        ),
    )


def _replace_section(note: Note, index: int, section: NoteSection) -> Note:
    """Return a copy of ``note`` with one section replaced."""
    sections = list(note.sections)
    sections[index] = section
    return Note(
        topic_id=note.topic_id,
        summary=note.summary,
        key_points=note.key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=tuple(sections),
        examples=note.examples,
    )


def _with_summary(note: Note, summary: str) -> Note:
    """Return a copy of ``note`` with a different summary."""
    return Note(
        topic_id=note.topic_id,
        summary=summary,
        key_points=note.key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=note.sections,
        examples=note.examples,
    )


def _with_key_points(note: Note, key_points: tuple[str, ...]) -> Note:
    """Return a copy of ``note`` with different takeaways."""
    return Note(
        topic_id=note.topic_id,
        summary=note.summary,
        key_points=key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=note.sections,
        examples=note.examples,
    )


def test_valid_note_passes_validation() -> None:
    """A complete, ordered, meaningful note has no validation errors."""
    assert validate_generated_note(_topic(), _valid_note()) == []


def test_placeholder_summary_and_takeaways_are_rejected() -> None:
    """Observed sentinel artifacts are rejected in summary and key points."""
    bad_summary = _with_summary(_valid_note(), "PLACEHOLDER_SUMMARY_WILL_BE_REPLACED")
    errors = validate_generated_note(_topic(), bad_summary)
    assert any("summary contains a known placeholder artifact" in error for error in errors)

    bad_points = _with_key_points(
        _valid_note(), ("key_pointsshuffleuFFFDmentioned_placeholder_never",)
    )
    errors = validate_generated_note(_topic(), bad_points)
    assert any("key_points[1]" in error and "placeholder artifact" in error for error in errors)


def test_missing_takeaways_and_boilerplate_summary_are_rejected() -> None:
    """Empty takeaways and contentless summaries cannot pass."""
    note = _with_key_points(_with_summary(_valid_note(), "Summary."), ())
    errors = validate_generated_note(_topic(), note)
    assert "summary is not meaningful" in errors
    assert any("key_points is empty" in error for error in errors)


def test_legitimate_placeholder_discussion_is_preserved() -> None:
    """Ordinary programming discussion of placeholders is not sentinel corruption."""
    note = _replace_section(
        _valid_note(),
        0,
        NoteSection(
            heading="URL templates",
            body="",
            subtopic="Lexical Scope and Free Variables",
            blocks=(
                NoteBlock(
                    type="paragraph",
                    text="Use a placeholder such as {id} in the URL template before substitution.",
                ),
                NoteBlock(
                    type="code",
                    language="js",
                    code='const placeholder = "TODO";',
                ),
            ),
        ),
    )
    assert validate_generated_note(_topic(), note) == []


def test_unexpected_overview_section_and_omitted_subtopic_are_rejected() -> None:
    """Extra phantom Overview sections and omitted subtopics cannot pass."""
    note = _valid_note()
    extra = Note(
        topic_id=note.topic_id,
        summary=note.summary,
        key_points=note.key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=(
            *note.sections,
            NoteSection(heading="Overview", body="phantom overview section"),
        ),
    )
    errors = validate_generated_note(_topic(), extra)
    assert any("expected 2 sections" in error for error in errors)
    assert any("missing its subtopic label" in error for error in errors)


def test_duplicate_subtopic_section_is_rejected() -> None:
    """Two sections claiming the same planned subtopic are rejected."""
    note = _valid_note()
    first = note.sections[0]
    duplicated = Note(
        topic_id=note.topic_id,
        summary=note.summary,
        key_points=note.key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=(first, first),
    )
    errors = validate_generated_note(_topic(), duplicated)
    assert any("duplicate section for subtopic" in error for error in errors)


def test_out_of_order_sections_are_rejected() -> None:
    """All intended subtopics present in the wrong order are rejected."""
    note = _valid_note()
    swapped = Note(
        topic_id=note.topic_id,
        summary=note.summary,
        key_points=note.key_points,
        diagram=note.diagram,
        gaps=note.gaps,
        timestamps=note.timestamps,
        prompt_version=note.prompt_version,
        sections=(note.sections[1], note.sections[0]),
    )
    errors = validate_generated_note(_topic(), swapped)
    assert any("not in the planned subtopic order" in error for error in errors)


def test_visual_only_section_is_rejected_but_visual_removal_with_prose_passes() -> None:
    """A section must keep teaching content after optional visuals are dropped."""
    visual = NoteBlock(
        type="visual",
        visual_html="<div>Diagram</div>",
        visual_caption="Flow diagram",
    )
    visual_only = _replace_section(
        _valid_note(),
        0,
        NoteSection(
            heading="Captured bindings",
            body="",
            subtopic="Lexical Scope and Free Variables",
            blocks=(visual,),
        ),
    )
    errors = validate_generated_note(_topic(), visual_only)
    assert any("no teaching content beyond visual" in error for error in errors)

    with_prose = _replace_section(
        _valid_note(),
        0,
        NoteSection(
            heading="Captured bindings",
            body="",
            subtopic="Lexical Scope and Free Variables",
            blocks=(
                NoteBlock(type="paragraph", text="A closure keeps captured bindings alive."),
                visual,
            ),
        ),
    )
    assert validate_generated_note(_topic(), with_prose) == []


class _RepairingNotesLLM:
    """Fake LLM returning a queue of NotesSchema results and recording prompts."""

    def __init__(self, results: Sequence[NotesSchema]) -> None:
        self.results = list(results)
        self.calls: list[list[Message]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Serve the next configured notes schema and capture the prompt."""
        assert schema is NotesSchema
        self.calls.append(list(messages))
        return cast(T, self.results[min(len(self.calls) - 1, len(self.results) - 1)])


def _section_schema(subtopic: str, heading: str, text: str) -> NoteSectionSchema:
    """Build one notes section schema with a paragraph block."""
    return NoteSectionSchema(
        subtopic=subtopic,
        heading=heading,
        blocks=[NoteBlockSchema(type="paragraph", text=text)],
    )


def _notes_with(summary: str, *, key_points: list[str] | None = None) -> NotesSchema:
    """Schema output with valid ordered sections and configurable summary/takeaways."""
    return NotesSchema(
        summary=summary,
        sections=[
            _section_schema(
                "Lexical Scope and Free Variables",
                "Captured bindings",
                "A closure keeps captured bindings alive.",
            ),
            _section_schema(
                "Closures in Loops and Memory Retention",
                "Per-iteration bindings",
                "Each loop iteration can create a fresh binding.",
            ),
        ],
        key_points=key_points
        if key_points is not None
        else ["Closures capture variables from enclosing scopes."],
    )


def test_generate_note_retries_once_with_specific_validation_errors() -> None:
    """A defective response is re-requested with the exact rejection reasons."""
    llm = _RepairingNotesLLM(
        [
            _notes_with("PLACEHOLDER_SUMMARY_WILL_BE_REPLACED", key_points=[]),
            _notes_with("Closures retain lexical bindings after their outer function returns."),
        ]
    )

    note = generate_note(_topic(), llm)

    assert len(llm.calls) == 2
    assert "PREVIOUS ATTEMPT REJECTED VALIDATION:" in llm.calls[1][-1].content
    assert "summary contains a known placeholder artifact" in llm.calls[1][-1].content
    assert "key_points is empty" in llm.calls[1][-1].content
    assert note.summary.startswith("Closures retain")


def test_generate_note_raises_after_three_attempts_with_reason() -> None:
    """Semantic validation exhausts the two-retry budget and surfaces the cause."""
    llm = _RepairingNotesLLM([_notes_with("PLACEHOLDER_SUMMARY_WILL_BE_REPLACED")])

    with pytest.raises(ValidationError) as info:
        generate_note(_topic(), llm)

    assert len(llm.calls) == 3
    message = str(info.value)
    assert "Closures" in message
    assert "placeholder artifact" in message


def test_notes_schema_rejects_plain_string_section() -> None:
    """A bare string section is a schema error instead of becoming Overview."""
    from pydantic import ValidationError as PydanticValidationError

    with pytest.raises(PydanticValidationError):
        NotesSchema.model_validate(
            {
                "summary": "Closures retain lexical bindings after their outer function returns.",
                "sections": ["unexpected string section"],
            }
        )
