"""Pure spaced-repetition scheduling (SM-2 style).

Keeps review math independent from persistence and HTTP so it can be unit and
property tested without a database. Ratings map to SM-2 quality scores:
Again=1, Hard=3, Good=4, Easy=5. An incorrect/lapsed review resets the
repetition count and schedules the item for tomorrow; the ease factor has a
1.3 floor and intervals grow monotonically for repeated Good ratings.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import IntEnum


class ReviewRating(IntEnum):
    """Learner self-rating (or mapped correctness/confidence) for one review."""

    AGAIN = 0
    HARD = 1
    GOOD = 2
    EASY = 3


@dataclass(frozen=True)
class ReviewState:
    """Spaced-repetition state for one question/card."""

    ease_factor: float = 2.5
    interval_days: float = 0.0
    repetitions: int = 0
    next_review_at: str | None = None
    last_rating: int | None = None


# Map app ratings onto SM-2 quality scores (0-5).
_QUALITY: dict[ReviewRating, int] = {
    ReviewRating.AGAIN: 1,
    ReviewRating.HARD: 3,
    ReviewRating.GOOD: 4,
    ReviewRating.EASY: 5,
}


def rating_from_result(correct: bool, confidence: str | None = None) -> ReviewRating:
    """Map correctness plus optional confidence to a review rating.

    Args:
        correct: Whether the learner answered correctly.
        confidence: Optional ``sure`` / ``guessed`` / ``unsure`` marker.

    Returns:
        ``AGAIN`` for incorrect answers, ``HARD`` for low-confidence correct
        answers, ``EASY`` for confident correct answers, otherwise ``GOOD``.
    """
    if not correct:
        return ReviewRating.AGAIN
    marker = (confidence or "").strip().lower()
    if marker in {"guessed", "unsure"}:
        return ReviewRating.HARD
    if marker == "sure":
        return ReviewRating.EASY
    return ReviewRating.GOOD


def schedule_review(
    state: ReviewState,
    rating: ReviewRating,
    now: datetime | None = None,
) -> ReviewState:
    """Compute the next spaced-repetition state for one rating.

    Args:
        state: Previous review state.
        rating: Learner rating for this review.
        now: Optional clock (defaults to current UTC time).

    Returns:
        New immutable review state with updated ease/interval/repetitions and
        ``next_review_at`` as a UTC ISO timestamp.
    """
    moment = now or datetime.now(UTC)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    quality = _QUALITY[rating]
    ease = state.ease_factor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))
    ease = max(1.3, round(ease, 4))
    if quality < 3:
        repetitions = 0
        interval = 1.0
    else:
        if state.repetitions == 0:
            interval = 1.0
        elif state.repetitions == 1:
            interval = 6.0
        else:
            interval = round(max(1.0, state.interval_days) * ease, 2)
        repetitions = state.repetitions + 1
    next_at = moment + timedelta(days=interval)
    return ReviewState(
        ease_factor=ease,
        interval_days=interval,
        repetitions=repetitions,
        next_review_at=next_at.astimezone(UTC).isoformat(timespec="seconds"),
        last_rating=int(rating),
    )


def is_due(state: ReviewState, now: datetime | None = None) -> bool:
    """True when a review is due (never reviewed or ``next_review_at`` <= now)."""
    if not state.next_review_at:
        return True
    moment = now or datetime.now(UTC)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    try:
        due_at = datetime.fromisoformat(state.next_review_at)
    except ValueError:
        return True
    if due_at.tzinfo is None:
        due_at = due_at.replace(tzinfo=UTC)
    return due_at <= moment
