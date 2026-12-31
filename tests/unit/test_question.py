"""Unit tests for Question invariants."""

import pytest

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question


def make_question(**overrides: object) -> Question:
    """Build a valid MCQ and let each test override one field."""
    defaults: dict[str, object] = {
        "id": "q1",
        "course_id": "c1",
        "topic_id": None,
        "origin": QuestionOrigin.VIDEO,
        "type": QuestionType.MCQ,
        "prompt": "Which is faster on small payloads?",
        "options": ("gzip", "brotli"),
        "answer": "gzip",
        "explanation": "CPU cost dominates for tiny payloads.",
        "difficulty": 2,
        "source_ref": None,
    }
    defaults.update(overrides)
    return Question(**defaults)  # type: ignore[arg-type]


def test_valid_mcq_is_accepted() -> None:
    question = make_question()

    assert question.answer in question.options


def test_mcq_rejects_answer_outside_options() -> None:
    with pytest.raises(ValueError, match="one of the options"):
        make_question(answer="zstd")


def test_mcq_rejects_fewer_than_two_options() -> None:
    with pytest.raises(ValueError, match="at least two options"):
        make_question(options=("gzip",), answer="gzip")


def test_short_answer_may_have_no_options() -> None:
    question = make_question(type=QuestionType.SHORT, options=(), answer="gzip")

    assert question.options == ()


def test_assessment_metadata_defaults_keep_legacy_questions_valid() -> None:
    """Legacy construction stays valid with safe empty assessment defaults."""
    question = make_question()

    assert question.category == ""
    assert question.objective == ""
    assert question.section == ""
    assert question.accepted_answers == ()
    assert question.grading == "exact"
    assert question.rubric == ()
    assert question.option_feedback == {}


def test_assessment_metadata_accepts_new_fields() -> None:
    """Generated questions carry category, objective, section, and grading data."""
    question = make_question(
        type=QuestionType.SHORT,
        options=(),
        answer="gzip",
        category="recall",
        objective="Name the fastest codec for tiny payloads",
        section="Compression basics",
        accepted_answers=("gzip", "GNU zip"),
        grading="exact",
        rubric=(),
        option_feedback={"gzip": "Fastest on tiny payloads."},
    )

    assert question.category == "recall"
    assert question.objective == "Name the fastest codec for tiny payloads"
    assert question.section == "Compression basics"
    assert question.accepted_answers == ("gzip", "GNU zip")
    assert question.option_feedback == {"gzip": "Fastest on tiny payloads."}


def test_short_answer_may_use_rubric_grading() -> None:
    """Rubric short answers carry model-answer criteria without options."""
    question = make_question(
        type=QuestionType.SHORT,
        options=(),
        answer="A move transfers ownership and invalidates the source.",
        grading="rubric",
        rubric=("Mentions transfer", "Mentions source invalidation"),
    )

    assert question.grading == "rubric"
    assert question.rubric == ("Mentions transfer", "Mentions source invalidation")
