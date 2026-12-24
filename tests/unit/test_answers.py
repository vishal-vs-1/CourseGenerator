"""Rules for accepting typed short answers.

The two tables are repeated in ``quizLogic.test.ts``; keep them equal.
"""

from __future__ import annotations

import pytest

from course_generator.domain.answers import short_answer_matches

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
