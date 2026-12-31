"""Content review package: AI review, multi-target repair, verification, routing.

Responsibilities:
- Expose the public review service contract (``review_topic``,
  ``TopicReviewOutcome``, ``build_review_report``), repair/verification budget
  constants, and the review task routing adapter (``RoutedReviewLLM``,
  ``REVIEW_TASKS``).

Boundaries:
- No persistence, HTTP, or configuration access; callers inject an ``LLMPort``.
- Reviewer prompts and schemas live in ``llm/prompts.py`` and
  ``llm/schemas.py``; deterministic content checks were removed (see
  ``docs/DECISION_HISTORY.md``).
"""

from .routing import REVIEW_TASKS, RoutedReviewLLM
from .service import (
    MAX_REPAIR_ROUNDS,
    MAX_TOPIC_REPAIRS,
    MAX_TOTAL_TARGET_PATCHES,
    MAX_VERIFICATION_ROUNDS,
    TopicReviewOutcome,
    build_review_report,
    review_topic,
    serialize_lesson,
    serialize_quiz,
)

__all__ = [
    "MAX_REPAIR_ROUNDS",
    "MAX_TOPIC_REPAIRS",
    "MAX_TOTAL_TARGET_PATCHES",
    "MAX_VERIFICATION_ROUNDS",
    "REVIEW_TASKS",
    "RoutedReviewLLM",
    "TopicReviewOutcome",
    "build_review_report",
    "review_topic",
    "serialize_lesson",
    "serialize_quiz",
]
