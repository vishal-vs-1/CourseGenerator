"""Unit tests for the extracted notes and quiz services."""

from course_generator.domain.models import CourseTopic, Subtopic
from course_generator.notes.generator import compute_gaps, generate_note
from course_generator.quiz.generator import generate_questions
from tests.support.stub_llm import StubLLM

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
    """Notes carry explanation sections and worked examples, not just points."""
    note = generate_note(course_topic(), StubLLM(), excerpts=EXCERPTS)

    assert note.sections
    assert note.sections[0].heading
    assert note.sections[0].body
    assert note.examples
    assert note.examples[0].body
    assert note.timestamps == ()


def test_generated_questions_keep_mcq_invariants() -> None:
    questions = generate_questions("c1", course_topic(), StubLLM(), 2, excerpts=EXCERPTS)

    assert questions
    for question in questions:
        assert question.answer in question.options
        assert question.source_ref is None
