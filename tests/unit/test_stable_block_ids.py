"""Unit tests for stable note block identifiers across codecs, generation, and storage."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import TypeVar, cast

from pydantic import BaseModel

from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
    NoteSection,
    Subtopic,
)
from course_generator.domain.note_blocks import (
    MAX_BLOCK_ID_LENGTH,
    block_from_dict,
    block_to_dict,
    normalize_block_id,
    section_blocks,
)
from course_generator.llm.schemas import NotesSchema
from course_generator.notes.generator import generate_note
from course_generator.ports.llm import Message
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    TopicRepository,
)

T = TypeVar("T", bound=BaseModel)


class _RecordingLLM:
    """Fake notes model returning one configured NotesSchema result."""

    def __init__(self, result: NotesSchema) -> None:
        self.result = result

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Return the configured notes schema for notes calls."""
        if schema is not NotesSchema:
            raise AssertionError(f"unexpected schema {schema.__name__}")
        return cast(T, self.result)


def _topic() -> CourseTopic:
    """Topic with two planned subtopics used by generator id tests."""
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


def _notes_schema() -> NotesSchema:
    """Valid new-format notes with one empty block to be filtered and model ids."""
    return NotesSchema.model_validate(
        {
            "summary": "Closures retain lexical bindings after their outer function returns.",
            "key_points": ["Closures capture variables from enclosing scopes."],
            "sections": [
                {
                    "subtopic": "Lexical Scope and Free Variables",
                    "heading": "Captured bindings",
                    "blocks": [
                        {
                            "id": "model-claimed",
                            "type": "paragraph",
                            "text": "A closure keeps captured bindings alive.",
                        },
                        {"type": "paragraph", "text": "   "},
                        {"type": "code", "language": "js", "code": "const x = 1;"},
                        {
                            "type": "self_check",
                            "question": "What is captured?",
                            "answer": "Bindings.",
                        },
                    ],
                },
                {
                    "subtopic": "Closures in Loops and Memory Retention",
                    "heading": "Per-iteration bindings",
                    "blocks": [
                        {
                            "type": "paragraph",
                            "text": "Each loop iteration can create a fresh binding.",
                        }
                    ],
                },
            ],
        }
    )


def test_note_block_id_defaults_to_empty() -> None:
    """Existing constructors without id stay valid and leave the id empty."""
    block = NoteBlock(type="paragraph", text="Legacy block.")
    assert block.id == ""


def test_block_codec_omits_empty_id_and_round_trips_present_ids() -> None:
    """Legacy payloads stay compact; non-empty ids survive serialization."""
    legacy = NoteBlock(type="paragraph", text="Legacy block.")
    assert "id" not in block_to_dict(legacy)
    assert block_from_dict(block_to_dict(legacy)).id == ""
    assert block_from_dict({"type": "paragraph", "text": "No id."}).id == ""

    identified = NoteBlock(id="b2", type="callout", variant="tip", text="Keep ids.")
    payload = block_to_dict(identified)
    assert payload["id"] == "b2"
    restored = block_from_dict(payload)
    assert restored == identified
    assert restored.id == "b2"


def test_block_id_is_trimmed_capped_and_ignores_non_strings() -> None:
    """Block ids are normalized defensively without changing other fields."""
    assert normalize_block_id("  custom-1  ") == "custom-1"
    assert normalize_block_id("x" * 200) == "x" * MAX_BLOCK_ID_LENGTH
    assert normalize_block_id(None) == ""
    assert normalize_block_id(7) == ""

    trimmed = block_from_dict({"id": "  b7  ", "type": "paragraph", "text": "Hi."})
    assert trimmed.id == "b7"
    capped = block_from_dict({"id": "z" * 100, "type": "paragraph", "text": "Hi."})
    assert capped.id == "z" * MAX_BLOCK_ID_LENGTH
    non_string = block_from_dict({"id": 12, "type": "paragraph", "text": "Hi."})
    assert non_string.id == ""


def test_generator_assigns_b1_to_bn_ignoring_model_ids_and_filtered_blocks() -> None:
    """Each generated section numbers kept blocks b1..bn uniquely server-side."""
    note = generate_note(_topic(), _RecordingLLM(_notes_schema()))

    assert len(note.sections) == 2
    first, second = note.sections
    assert [block.id for block in first.blocks] == ["b1", "b2", "b3"]
    assert [block.type for block in first.blocks] == ["paragraph", "code", "self_check"]
    assert [block.id for block in second.blocks] == ["b1"]
    assert len({block.id for block in first.blocks}) == 3
    assert first.blocks[0].text == "A closure keeps captured bindings alive."


def test_legacy_section_projection_leaves_block_ids_empty() -> None:
    """Legacy body/example projections keep empty ids as documented fallback."""
    section = NoteSection(heading="Old", body="Old body.")
    blocks = section_blocks(section)
    assert blocks
    assert all(block.id == "" for block in blocks)


def test_generated_block_ids_survive_persistence_and_repository_delete(tmp_path: Path) -> None:
    """Block ids round-trip through SQLite and NotesRepository.delete reports deletions."""
    db = Database(tmp_path / "ids.db")
    course = CourseRepository(db).create("Closures")
    topic_id = TopicRepository(db).create_topic(course.id, "Closures", "Summary.")
    generated = generate_note(_topic(), _RecordingLLM(_notes_schema()))
    note = Note(
        topic_id=topic_id,
        summary=generated.summary,
        key_points=generated.key_points,
        diagram=generated.diagram,
        gaps=generated.gaps,
        timestamps=generated.timestamps,
        prompt_version=generated.prompt_version,
        sections=generated.sections,
        examples=generated.examples,
    )
    notes = NotesRepository(db)
    notes.upsert(note)

    loaded = notes.get(topic_id)
    assert loaded is not None
    assert [[block.id for block in section.blocks] for section in loaded.sections] == [
        ["b1", "b2", "b3"],
        ["b1"],
    ]
    assert notes.delete(topic_id) is True
    assert notes.get(topic_id) is None
    assert notes.delete(topic_id) is False
    db.close()
