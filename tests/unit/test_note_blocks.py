"""Unit tests for ordered note blocks and optional section visuals."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar, cast

from pydantic import BaseModel

from course_generator.domain.models import (
    CourseTopic,
    NoteBlock,
    NoteExample,
    NoteSection,
    Subtopic,
)
from course_generator.domain.note_blocks import (
    block_from_dict,
    block_to_dict,
    section_blocks,
    section_plain_text,
)
from course_generator.domain.teaching import detect_subject_strategy
from course_generator.llm.schemas import (
    NoteBlockSchema,
    NoteSectionSchema,
    NotesSchema,
    VisualSchema,
)
from course_generator.notes.generator import generate_note
from course_generator.ports.llm import Message

T = TypeVar("T", bound=BaseModel)


class RecordingLLM:
    """Configured notes model recording prompts and serving visual repairs."""

    def __init__(self, result: NotesSchema, repair: VisualSchema | None = None) -> None:
        self.result = result
        self.repair = repair
        self.messages: list[list[Message]] = []
        self.schemas: list[type[BaseModel]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Return the configured schema for notes/visual repair calls."""
        self.messages.append(list(messages))
        self.schemas.append(schema)
        if schema is NotesSchema:
            return cast(T, self.result)
        if schema is VisualSchema and self.repair is not None:
            return cast(T, self.repair)
        raise AssertionError(f"unexpected schema {schema.__name__}")


def _topic() -> CourseTopic:
    return CourseTopic(
        id="t1",
        course_id="c1",
        title="Classes and Objects",
        summary="",
        position=0,
        subtopics=(
            Subtopic("Creating Objects", ("src_1",), ()),
            Subtopic("Instance State", ("src_1",), ()),
        ),
        learning_objectives=("Create objects from a class.",),
        prerequisites=("Variables and Types",),
    )


def test_generate_note_preserves_model_block_order_and_optional_visual() -> None:
    schema = NotesSchema(
        summary="Classes describe state; objects hold values.",
        sections=[
            NoteSectionSchema(
                subtopic="Creating Objects",
                heading="From class to object",
                blocks=[
                    NoteBlockSchema(
                        type="example",
                        title="Pet shop cats",
                        variant="introductory",
                        text="Milo and Luna share the same fields but different values.",
                    ),
                    NoteBlockSchema(type="paragraph", text="A class is the blueprint."),
                    NoteBlockSchema(type="code", language="java", code="Cat first = new Cat();"),
                    NoteBlockSchema(type="output", text="first.name == null"),
                    NoteBlockSchema(
                        type="callout",
                        variant="common_mistake",
                        title="Class vs object",
                        text="`new Cat()` creates an object; `Cat` is the class.",
                    ),
                    NoteBlockSchema(
                        type="table",
                        headers=["Name", "Age"],
                        rows=[["Milo", "3"], ["Luna", "2"]],
                    ),
                    NoteBlockSchema(
                        type="self_check",
                        question="How many objects were created?",
                        answer="Two.",
                    ),
                ],
            ),
            NoteSectionSchema(
                subtopic="Instance State",
                heading="Each object owns its state",
                blocks=[
                    NoteBlockSchema(
                        type="paragraph", text="Changing one object leaves others alone."
                    )
                ],
            ),
        ],
        key_points=["A class is a blueprint for objects."],
    )
    llm = RecordingLLM(schema)

    note = generate_note(_topic(), llm, excerpts={"src_1": "Cat class."}, strategy="programming")

    assert len(note.sections) == 2
    first, second = note.sections
    assert [block.type for block in first.blocks] == [
        "example",
        "paragraph",
        "code",
        "output",
        "callout",
        "table",
        "self_check",
    ]
    assert first.blocks[0].variant == "introductory"
    assert first.blocks[2].language == "java"
    assert first.blocks[4].variant == "common_mistake"
    assert first.blocks[5].rows == (("Milo", "3"), ("Luna", "2"))
    assert first.blocks[6].answer == "Two."
    # No visual block in the schema -> no visual; visuals are optional.
    assert second.visual_html == ""
    assert second.blocks == (
        NoteBlock(
            id="b1",
            type="paragraph",
            text="Changing one object leaves others alone.",
        ),
    )
    # Derived legacy convenience fields keep older API consumers/tests happy.
    assert first.examples == (
        NoteExample(
            title="Pet shop cats", body="Milo and Luna share the same fields but different values."
        ),
    )
    assert "A class is the blueprint." in first.body
    assert note.examples == ()
    first_visual = [block for block in first.blocks if block.type == "visual"]
    assert first_visual == []
    # The strategy and objectives/prerequisites reach the model prompt.
    user = llm.messages[0][-1].content
    assert "TEACHING STRATEGY: programming" in user
    assert "LEARNING OBJECTIVES:" in user
    assert "Variables and Types" in user


def test_invalid_visual_block_is_repaired_or_dropped_without_losing_prose() -> None:
    invalid = NotesSchema(
        summary="Classes describe fields while each object holds its own values.",
        sections=[
            NoteSectionSchema(
                subtopic="Creating Objects",
                heading="Class",
                blocks=[
                    NoteBlockSchema(type="paragraph", text="A class describes fields."),
                    NoteBlockSchema(
                        type="visual",
                        visual_html="<script>alert(1)</script>",
                        visual_caption="Bad visual",
                    ),
                ],
            ),
            NoteSectionSchema(
                subtopic="Instance State",
                heading="Object state",
                blocks=[NoteBlockSchema(type="paragraph", text="Each object keeps its own state.")],
            ),
        ],
        key_points=["Classes define fields and objects hold state."],
    )
    repaired = VisualSchema(
        visual_html="<div class='flow'>Class to object</div>",
        visual_caption="Class to object flow",
    )
    llm = RecordingLLM(invalid, repair=repaired)
    note = generate_note(_topic(), llm)
    assert [schema.__name__ for schema in llm.schemas] == ["NotesSchema", "VisualSchema"]
    section = note.sections[0]
    assert [block.type for block in section.blocks] == ["paragraph", "visual"]
    assert section.blocks[1].visual_html == "<div class='flow'>Class to object</div>"

    # A still-unsafe repair drops only the visual block.
    still_bad = NotesSchema(
        summary="Classes describe fields while each object holds its own values.",
        sections=[
            NoteSectionSchema(
                subtopic="Creating Objects",
                heading="Class",
                blocks=[
                    NoteBlockSchema(type="paragraph", text="A class describes fields."),
                    NoteBlockSchema(
                        type="visual",
                        visual_html='<img src="https://example.com/x.png">',
                        visual_caption="Bad",
                    ),
                ],
            ),
            NoteSectionSchema(
                subtopic="Instance State",
                heading="Object state",
                blocks=[NoteBlockSchema(type="paragraph", text="Each object keeps its own state.")],
            ),
        ],
        key_points=["Classes define fields and objects hold state."],
    )
    llm2 = RecordingLLM(
        still_bad,
        repair=VisualSchema(
            visual_html='<img src="https://example.com/y.png">',
            visual_caption="Still bad",
        ),
    )
    note2 = generate_note(_topic(), llm2)
    section2 = note2.sections[0]
    assert [block.type for block in section2.blocks] == ["paragraph"]
    assert section2.visual_html == ""


def test_legacy_section_projection_keeps_existing_order() -> None:
    section = NoteSection(
        heading="Old",
        body="Old body.",
        examples=(NoteExample(title="Old example", body="let x = 1;"),),
        visual_html="<div>Visual</div>",
        visual_caption="Visual caption",
    )
    blocks = section_blocks(section)
    assert [block.type for block in blocks] == ["paragraph", "visual", "example"]
    assert "Old body." in section_plain_text(section)
    assert "Visual caption" in section_plain_text(section)
    assert "Old example" in section_plain_text(section)


def test_block_dict_round_trip_and_visual_validation() -> None:
    block = NoteBlock(
        type="table",
        headers=("A", "B"),
        rows=(("1", "2"),),
        title="Trace",
    )
    restored = block_from_dict(block_to_dict(block))
    assert restored == block
    unsafe = block_from_dict(
        {"type": "visual", "visual_html": "<script>x</script>", "visual_caption": "bad"},
        validate_visual=True,
    )
    assert unsafe.visual_html == ""
    assert unsafe.visual_caption == ""


def test_subject_strategy_detection() -> None:
    assert detect_subject_strategy("System Design Interview By Alex Xu") == "system_design"
    assert detect_subject_strategy("Java Programming") == "programming"
    assert detect_subject_strategy("Algorithms and Data Structures") == "algorithms"
    assert detect_subject_strategy("World History") == "history"
    assert detect_subject_strategy("Linear Algebra") == "mathematics"
    assert detect_subject_strategy("Physics 101") == "science"
    assert detect_subject_strategy("My Random Notes") == "general"
    # A specific algorithms topic overrides a programming course.
    assert detect_subject_strategy("Java Programming", "Sorting Algorithms") == "algorithms"
