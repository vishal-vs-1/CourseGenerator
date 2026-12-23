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
