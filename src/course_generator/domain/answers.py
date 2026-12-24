"""Fair comparison of typed short answers.

Responsibilities:
- Decide whether a typed answer means the same as the expected one, ignoring
  case, punctuation around the answer, a leading article, hyphens between
  letters, simple plurals, and spacing.
- Accept either half of ``Long name (ABBR)``.

Boundaries:
- Pure text rules without I/O or a model call. ``webui/src/components/quiz/
  quizLogic.ts`` mirrors these rules for instant feedback: change both together
  and keep the shared examples in both test files.
"""

from __future__ import annotations

import re

_EDGE = " .!?,;:\"'`"
_ARTICLES = ("the ", "an ", "a ")
_LETTER_HYPHEN = re.compile(r"(?<=[^\W\d_])[-_](?=[^\W\d_])")
# "Java Virtual Machine (JVM)"; the space keeps "O(n)" and "f(x)" whole.
_WITH_ALIAS = re.compile(r"^(.+\S)\s+\(([^()]+)\)$")


def _singular(word: str) -> str:
    """Drop a simple English plural ending from a longer plain word."""
    if len(word) <= 3 or not word.isalpha() or not word.endswith("s"):
        return word
    if word.endswith("ies") and len(word) > 4:
        return word[:-3] + "y"
    if word.endswith(("sses", "xes", "ches", "shes")):
        return word[:-2]
    if word.endswith(("ss", "us", "is")):
        return word
    return word[:-1]


def normalize_answer(value: str) -> str:
    """Reduce an answer to the form used for comparison.

    Args:
        value: Raw typed or expected answer.

    Returns:
        Lowercase text without spacing, edge punctuation, a leading article,
        letter hyphens, or simple plurals.
    """
    text = " ".join(value.casefold().split()).strip(_EDGE)
    for article in _ARTICLES:
        if text.startswith(article):
            text = text[len(article) :]
            break
    text = _LETTER_HYPHEN.sub(" ", text)
    return "".join(_singular(word) for word in text.split())


def short_answer_matches(expected: str, chosen: str) -> bool:
    """Tell whether a typed answer is acceptable.

    Args:
        expected: Answer stored with the question.
        chosen: What the learner typed.

    Returns:
        True when both mean the same under the rules of this module.
    """
    given = normalize_answer(chosen)
    if not given:
        return False
    accepted = [expected]
    alias = _WITH_ALIAS.match(expected.strip())
    if alias:
        accepted.extend(alias.groups())
    return given in {normalize_answer(item) for item in accepted}
