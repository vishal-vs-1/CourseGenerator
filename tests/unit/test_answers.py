"""Rules for accepting typed short answers.

The two tables are repeated in ``quizLogic.test.ts``; keep them equal.
"""

from __future__ import annotations

import pytest

from course_generator.domain.answers import (
    accepted_answer_forms,
    is_rubric_answer,
    short_answer_matches,
)

ACCEPTED = [
    ("ready queue", "the ready queue"),
    ("ready queue", "Ready Queues."),
    ("ready queue", "ready-queue"),
    ("O(n log n)", "O(nlogn)"),
    ("Java Virtual Machine (JVM)", "JVM"),
    ("Java Virtual Machine (JVM)", "java virtual machine"),
    ("processes", "process"),
    ("dictionary", "dictionaries"),
    ("gzip", "  GZIP! "),
]
REJECTED = [
    ("ready queue", "ready"),
    ("ready queue", ""),
    ("ready queue", "wait queue"),
    ("O(n log n)", "O(n)"),
    ("-1", "1"),
    ("C++", "C"),
    ("class", "clas"),
]


@pytest.mark.parametrize(("expected", "chosen"), ACCEPTED)
def test_equivalent_answers_are_accepted(expected: str, chosen: str) -> None:
    """Wording differences that do not change the meaning still count."""
    assert short_answer_matches(expected, chosen)


@pytest.mark.parametrize(("expected", "chosen"), REJECTED)
def test_different_answers_are_rejected(expected: str, chosen: str) -> None:
    """Being kind must not accept a wrong or missing answer."""
    assert not short_answer_matches(expected, chosen)


ACCEPTED_WITH_ALTERNATIVES = [
    ("gzip", "GNU zip", ("GNU zip",)),
    ("gzip", "GNU zip!", ("gunzip", "GNU zip")),
    ("gzip", "the gzip", ("gunzip",)),
    ("Java Virtual Machine (JVM)", "virtual machine", ("Virtual Machine (VM)",)),
    ("429", "HTTP 429", ("HTTP 429",)),
    ("429 Too Many Requests", "429", ()),
    ("HTTP 429", "429 Too Many Requests", ()),
    ("HTTP 429", "http 429 too many requests", ()),
]
REJECTED_WITH_ALTERNATIVES = [
    ("gzip", "brotli", ("GNU zip", "gunzip")),
    ("gzip", "", ("GNU zip",)),
    ("HTTP 429", "HTTP 404", ()),
    ("429", "404 Not Found", ()),
]


@pytest.mark.parametrize(("expected", "chosen", "accepted"), ACCEPTED_WITH_ALTERNATIVES)
def test_accepted_answers_and_http_status_wording(
    expected: str, chosen: str, accepted: tuple[str, ...]
) -> None:
    """Stored alternatives and HTTP status phrasing all count as the same answer."""
    assert short_answer_matches(expected, chosen, accepted_answers=accepted)


@pytest.mark.parametrize(("expected", "chosen", "accepted"), REJECTED_WITH_ALTERNATIVES)
def test_wrong_alternatives_and_status_codes_are_rejected(
    expected: str, chosen: str, accepted: tuple[str, ...]
) -> None:
    """Alternatives loosen wording matching without accepting a different code."""
    assert not short_answer_matches(expected, chosen, accepted_answers=accepted)


def test_accepted_answer_forms_expand_aliases_and_dedupe() -> None:
    """Both halves of ``Long name (ABBR)`` and explicit alternatives are listed."""
    forms = accepted_answer_forms("Java Virtual Machine (JVM)", ["JVM", " virtual machine ", ""])

    assert forms == ["Java Virtual Machine (JVM)", "Java Virtual Machine", "JVM", "virtual machine"]
    assert accepted_answer_forms("gzip", None) == ["gzip"]


def test_rubric_grading_is_detected() -> None:
    """Rubric mode is identified regardless of case/whitespace; others are exact."""
    assert is_rubric_answer("rubric")
    assert is_rubric_answer("  RUBRIC ")
    assert not is_rubric_answer("exact")
    assert not is_rubric_answer("")
    assert not is_rubric_answer(None)
