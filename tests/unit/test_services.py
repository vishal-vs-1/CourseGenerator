"""Unit tests for the extracted notes and quiz services."""

from collections.abc import Sequence
from typing import TypeVar

from pydantic import BaseModel

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
    NoteSection,
    Question,
    Subtopic,
)
from course_generator.notes.generator import compute_gaps, generate_note
from course_generator.ports.llm import Message
from course_generator.quiz.generator import (
    coverage_gaps,
    generate_questions,
    note_to_lesson_text,
    question_target,
)
from tests.support.stub_llm import StubLLM

T = TypeVar("T", bound=BaseModel)

EXCERPTS = {
    "src_1": (
        "Ownership moves values between scopes and prevents double frees in programs. "
        "Borrowing shares values without copying the underlying data structures."
    ),
    "src_2": (
        "Lifetimes describe how long references stay valid in memory at runtime. "
        "The compiler tracks reference lifetimes to reject dangling references."
    ),
}


def course_topic() -> CourseTopic:
    """One merged topic with two subtopics from different sources."""
    return CourseTopic(
        id="t1",
        course_id="c1",
        title="Ownership",
        summary="",
        position=0,
        subtopics=(
            Subtopic("moves transfer ownership", ("src_1",), ()),
            Subtopic("lifetimes bound references", ("src_2",), ()),
        ),
    )


def test_gaps_are_computed_per_source() -> None:
    gaps = compute_gaps(course_topic())

    assert gaps["src_1"] == ["lifetimes bound references"]
    assert gaps["src_2"] == ["moves transfer ownership"]


def test_generate_note_keeps_computed_gaps() -> None:
    note = generate_note(course_topic(), StubLLM(), excerpts=EXCERPTS)

    assert note.topic_id == "t1"
    assert note.summary
    assert note.gaps["src_1"] == ["lifetimes bound references"]


def test_generate_note_includes_deep_sections_and_examples() -> None:
    """Notes carry one labeled section per subtopic with inline examples."""
    note = generate_note(course_topic(), StubLLM(), excerpts=EXCERPTS)

    assert len(note.sections) == 2
    assert [section.subtopic for section in note.sections] == [
        "moves transfer ownership",
        "lifetimes bound references",
    ]
    assert note.sections[0].heading
    assert note.sections[0].body
    assert note.sections[0].examples
    assert note.sections[0].examples[0].body
    # New notes render examples inline, not as a duplicated legacy tail block.
    assert note.examples == ()
    assert note.timestamps == ()


def test_generated_questions_keep_mcq_invariants() -> None:
    questions = generate_questions("c1", course_topic(), StubLLM(), 2, excerpts=EXCERPTS)

    assert questions
    for question in questions:
        assert question.answer in question.options
        assert question.source_ref is None


def _note_with_sections(sections: tuple[NoteSection, ...]) -> Note:
    """Build a minimal note carrying the given sections."""
    return Note(
        topic_id="t1",
        summary="Summary text.",
        key_points=("Point one.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v",
        sections=sections,
    )


def test_note_to_lesson_text_serializes_ordered_blocks_and_captions() -> None:
    """The lesson text carries every block type but never raw visual HTML."""
    note = _note_with_sections(
        (
            NoteSection(
                heading="Ownership Rules",
                body="",
                subtopic="Moves",
                blocks=(
                    NoteBlock(type="paragraph", text="Ownership transfers values."),
                    NoteBlock(type="code", language="rust", code="let b = a;"),
                    NoteBlock(type="output", text="moved"),
                    NoteBlock(
                        type="callout",
                        variant="common_mistake",
                        title="Double free",
                        text="Using the old binding after a move fails.",
                    ),
                    NoteBlock(
                        type="table",
                        text="Modes",
                        headers=("Mode", "Copies"),
                        rows=(("Move", "No"), ("Copy", "Yes")),
                    ),
                    NoteBlock(
                        type="example",
                        variant="worked",
                        title="Move example",
                        text="let b = a;",
                    ),
                    NoteBlock(
                        type="visual",
                        visual_html="<div class='secret-markup'>x</div>",
                        visual_caption="Ownership transfer diagram",
                    ),
                    NoteBlock(
                        type="self_check",
                        question="Who owns the value?",
                        answer="The new binding",
                    ),
                ),
            ),
            NoteSection(heading="Legacy heading", body="Legacy body text."),
        )
    )

    text = note_to_lesson_text(note)

    assert text == note_to_lesson_text(note)
    assert "Summary: Summary text." in text
    assert "## Ownership Rules (subtopic: Moves)" in text
    assert "Ownership transfers values." in text
    assert "Code (rust):\nlet b = a;" in text
    assert "Output:\nmoved" in text
    assert "[common mistake: Double free] Using the old binding" in text
    assert "Mode | Copies" in text
    assert "Move | No" in text
    assert "Example (worked): Move example" in text
    assert "[Visual: Ownership transfer diagram]" in text
    assert "Self-check: Who owns the value?\nAnswer: The new binding" in text
    assert "secret-markup" not in text
    assert "## Legacy heading" in text
    assert "Legacy body text." in text
    assert "Point one." in text
    assert note_to_lesson_text(None) == ""


def test_question_target_adapts_to_note_sections_and_objectives() -> None:
    """Targets scale with concepts and clamp between 3 and 20."""
    topic = course_topic()
    assert question_target(topic) == 6

    empty = CourseTopic(
        id="t2", course_id="c1", title="Empty", summary="", position=0, subtopics=()
    )
    assert question_target(empty) == 3

    note = _note_with_sections(
        tuple(NoteSection(heading=f"H{index}", body="B") for index in range(5))
    )
    assert question_target(topic, note) == 15

    many_objectives = CourseTopic(
        id="t3",
        course_id="c1",
        title="Many",
        summary="",
        position=0,
        subtopics=(),
        learning_objectives=tuple(f"Objective {index}" for index in range(8)),
    )
    assert question_target(many_objectives) == 20


def _question_with_refs(section: str, objective: str = "") -> Question:
    """Minimal question carrying section/objective coverage metadata."""
    return Question(
        id="q",
        course_id="c1",
        topic_id="t1",
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Q?",
        options=("a", "b", "c", "d"),
        answer="a",
        explanation="Because.",
        difficulty=2,
        source_ref=None,
        section=section,
        objective=objective,
    )


def test_coverage_gaps_match_subtopic_heading_and_objective_case_insensitively() -> None:
    """Sections are covered by matching section or objective labels."""
    note = _note_with_sections(
        (
            NoteSection(heading="Ownership Rules", body="", subtopic="Moves"),
            NoteSection(heading="Borrowing", body="", subtopic="Shared references"),
            NoteSection(heading="Lifetimes", body="", subtopic="Dangling references"),
        )
    )
    questions = [
        _question_with_refs("  moves "),
        _question_with_refs("BORROWING"),
    ]

    assert coverage_gaps(note, questions) == ["Dangling references"]

    covered = [*questions, _question_with_refs("", objective="lifetimes")]
    assert coverage_gaps(note, covered) == []

    missing_first = [_question_with_refs("Borrowing")]
    assert coverage_gaps(note, missing_first) == ["Moves", "Dangling references"]


class _RecordingLLM(StubLLM):
    """LLM double capturing quiz prompts and returning valid four-option items."""

    def __init__(self) -> None:
        self.seen: list[list[Message]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Record messages then return a valid quiz payload for either schema."""
        self.seen.append(list(messages))
        question = {
            "type": "mcq",
            "prompt": "Which option is correct?",
            "options": [
                {"text": "alpha", "feedback": "Alpha feedback"},
                {"text": "beta", "feedback": "Beta feedback"},
                {"text": "gamma", "feedback": "Gamma feedback"},
                {"text": "delta", "feedback": "Delta feedback"},
            ],
            "answer": "alpha",
            "explanation": "Alpha is correct.",
            "difficulty": 2,
            "category": "recall",
            "section": "Moves",
            "objective": "Explain moves",
        }
        return schema.model_validate({"questions": [question]})


def test_generate_questions_passes_lesson_objectives_and_adaptive_count() -> None:
    """Single-topic generation includes lesson, objectives, and adaptive count."""
    topic = CourseTopic(
        id="t1",
        course_id="c1",
        title="Ownership",
        summary="",
        position=0,
        subtopics=(
            Subtopic("moves transfer ownership", ("src_1",), ()),
            Subtopic("lifetimes bound references", ("src_2",), ()),
        ),
        learning_objectives=("Explain ownership moves",),
        prerequisites=("Stack vs heap",),
    )
    llm = _RecordingLLM()

    questions = generate_questions(
        "c1",
        topic,
        llm,
        2,
        excerpts=EXCERPTS,
        lesson="## Moves\nOwnership moves values.",
    )

    assert len(questions) == 1
    assert questions[0].category == "recall"
    assert questions[0].section == "Moves"
    assert questions[0].accepted_answers == ()
    user = llm.seen[0][-1].content
    assert "LESSON:\n## Moves\nOwnership moves values." in user
    assert "Learning objectives:\n- Explain ownership moves [objective_id: " in user
    assert "Prerequisites:\n- Stack vs heap" in user

    generate_questions("c1", topic, llm, None, excerpts=EXCERPTS)
    assert "COUNT: 6" in llm.seen[-1][-1].content
