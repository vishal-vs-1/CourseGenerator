"""Fair comparison of typed short answers.

Responsibilities:
- Decide whether a typed answer means the same as the expected one or any
  stored ``accepted_answers`` alternative, ignoring case, punctuation around
  the answer, a leading article, hyphens between letters, simple plurals, and
  spacing.
- Accept either half of ``Long name (ABBR)`` and status-code wording such as
  ``HTTP 429`` / ``429 Too Many Requests``.
- Descriptive/rubric short answers are never passed here (their ``grading``
  is ``rubric`` and sessions show a model answer + rubric instead).

Boundaries:
- Pure text rules without I/O or a model call. ``webui/src/components/quiz/
  quizLogic.ts`` mirrors these rules for instant feedback: change both together
  and keep the shared examples in both test files.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

_EDGE = " .!?,;:\"'`"
_ARTICLES = ("the ", "an ", "a ")
_LETTER_HYPHEN = re.compile(r"(?<=[^\W\d_])[-_](?=[^\W\d_])")
# "Java Virtual Machine (JVM)"; the space keeps "O(n)" and "f(x)" whole.
_WITH_ALIAS = re.compile(r"^(.+\S)\s+\(([^()]+)\)$")
# "HTTP 429" / "429 Too Many Requests" both identify status code 429.
_HTTP_STATUS = re.compile(r"^(?:http\s+)?([1-5]\d{2})(?:\s+.*)?$")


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


def _status_code(value: str) -> str | None:
    """Extract a three-digit HTTP status code from an answer phrase, if any."""
    clean = " ".join(value.casefold().split()).strip(_EDGE)
    match = _HTTP_STATUS.match(clean)
    return match.group(1) if match else None


def is_rubric_answer(grading: str | None) -> bool:
    """Tell whether a short answer uses rubric (self-assessed) grading.

    Args:
        grading: Stored grading mode such as ``"exact"`` or ``"rubric"``.

    Returns:
        True when the question must never be graded by string matching.
    """
    return str(grading or "").strip().casefold() == "rubric"


def accepted_answer_forms(expected: str, accepted_answers: Sequence[str] | None = ()) -> list[str]:
    """Return every textual variant accepted for one short answer.

    Args:
        expected: Canonical answer stored with the question.
        accepted_answers: Optional model/author supplied alternatives; None
            and empty entries are ignored.

    Returns:
        Deduplicated accepted strings including each side of
        ``Long name (ABBR)`` and explicit alternatives.
    """
    forms: list[str] = []
    for raw in (expected, *(accepted_answers or ())):
        value = str(raw).strip()
        if not value:
            continue
        forms.append(value)
        alias = _WITH_ALIAS.match(value)
        if alias:
            forms.extend(alias.groups())
    return list(dict.fromkeys(forms))


def short_answer_matches(
    expected: str,
    chosen: str,
    accepted_answers: Sequence[str] | None = (),
) -> bool:
    """Tell whether a typed answer is acceptable.

    Args:
        expected: Answer stored with the question.
        chosen: What the learner typed.
        accepted_answers: Optional accepted alternative answers.

    Returns:
        True when both mean the same under the rules of this module.
    """
    given = normalize_answer(chosen)
    if not given:
        return False
    forms = accepted_answer_forms(expected, accepted_answers)
    if given in {normalize_answer(item) for item in forms}:
        return True
    # Accept the bare code or status line ("429", "HTTP 429",
    # "429 Too Many Requests") whenever any accepted form names an HTTP status.
    status_codes = {code for item in forms if (code := _status_code(item)) is not None}
    if status_codes:
        chosen_code = _status_code(chosen)
        return chosen_code is not None and chosen_code in status_codes
    return False
