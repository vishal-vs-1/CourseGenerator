"""Legacy spaced-repetition review routes: due queue and explicit rating writes.

Retained for API compatibility and optional internal use; the SPA is self-paced
and no longer calls these routes from the Dashboard or quizzes. Session
submission records mastery only and does not schedule reviews automatically.

Boundaries:
- Scheduling math lives in ``quiz.scheduler``; persistence in
  ``storage.repos.spaced_repetition.ReviewRepository``.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ...quiz.scheduler import ReviewRating
from ...storage.repos.spaced_repetition import ReviewRepository
from ..deps import AppContainer
from ..serializers import _review_state_json


class _RatingBody(BaseModel):
    """POST /api/reviews/{question_id}/rate body (0 again .. 3 easy)."""

    rating: ReviewRating


def build_reviews_router(
    container: AppContainer, *, clock: Callable[[], datetime] | None = None
) -> APIRouter:
    """Create the spaced-repetition review route group.

    Args:
        container: App dependency container.
        clock: Optional UTC clock override used by tests.

    Returns:
        APIRouter exposing the due queue and explicit rating endpoint.
    """
    router = APIRouter()
    now_utc = clock or (lambda: datetime.now(UTC))

    def _now() -> datetime:
        current = now_utc()
        return current if current.tzinfo is not None else current.replace(tzinfo=UTC)

    @router.get("/api/reviews/due")
    def api_due_reviews(course_id: str | None = None) -> dict[str, Any]:
        """Questions due for review across courses (optionally one course)."""
        repo = ReviewRepository(container.db)
        now = _now()
        due = repo.due_questions(course_id, now=now)
        return {
            "due": due,
            "count": len(due),
            "by_course": repo.due_counts_by_course(now=now),
            "streak": repo.streak_days(now=now),
            "today_reviews": repo.today_reviews_count(now=now),
        }

    @router.post("/api/reviews/{question_id}/rate")
    def api_rate_review(question_id: str, body: _RatingBody) -> dict[str, Any]:
        """Explicitly rate one question and schedule its next review."""
        container.questions.get(question_id)  # LookupError -> 404
        repo = ReviewRepository(container.db)
        state = repo.apply_review(question_id, body.rating, now=_now())
        return {
            "question_id": question_id,
            "rating": int(body.rating),
            "state": _review_state_json(state),
        }

    return router
