"""Unit and property tests for pure SM-2 spaced-repetition scheduling."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from course_generator.quiz.scheduler import (
    ReviewRating,
    ReviewState,
    is_due,
    rating_from_result,
    schedule_review,
)

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=UTC)


def test_good_ratings_grow_intervals_and_reset_on_lapse() -> None:
    """Repeated Good ratings grow the interval; Again resets repetitions."""
    first = schedule_review(ReviewState(), ReviewRating.GOOD, NOW)
    assert first.repetitions == 1
    assert first.interval_days == 1.0
    assert first.next_review_at == (NOW + timedelta(days=1)).isoformat(timespec="seconds")

    second = schedule_review(first, ReviewRating.GOOD, NOW)
    assert second.repetitions == 2
    assert second.interval_days == 6.0

    third = schedule_review(second, ReviewRating.GOOD, NOW)
    assert third.repetitions == 3
    assert third.interval_days > second.interval_days
    assert third.ease_factor >= 1.3

    lapsed = schedule_review(third, ReviewRating.AGAIN, NOW)
    assert lapsed.repetitions == 0
    assert lapsed.interval_days == 1.0
    assert lapsed.ease_factor >= 1.3
    assert lapsed.ease_factor < third.ease_factor


def test_ease_floor_and_rating_mapping() -> None:
    """Ease never drops below 1.3; confidence maps to ratings."""
    state = ReviewState(ease_factor=1.3)
    for _ in range(5):
        state = schedule_review(state, ReviewRating.AGAIN, NOW)
        assert state.ease_factor >= 1.3
    assert rating_from_result(False, "sure") is ReviewRating.AGAIN
    assert rating_from_result(True, "guessed") is ReviewRating.HARD
    assert rating_from_result(True, "sure") is ReviewRating.EASY
    assert rating_from_result(True) is ReviewRating.GOOD


def test_due_checks_next_review_timestamp() -> None:
    """New cards are due; future cards are not."""
    assert is_due(ReviewState(), NOW) is True
    scheduled = schedule_review(ReviewState(), ReviewRating.GOOD, NOW)
    assert is_due(scheduled, NOW) is False
    assert is_due(scheduled, NOW + timedelta(days=2)) is True


def test_hypothesis_interval_monotonic_and_bounded() -> None:
    """Property: Good chains grow intervals and ease stays >= 1.3."""
    try:
        from hypothesis import given, settings
        from hypothesis import strategies as st
    except ImportError:  # pragma: no cover - optional dev dependency
        return

    ratings = st.sampled_from(list(ReviewRating))

    @settings(max_examples=60, deadline=None)
    @given(st.lists(ratings, min_size=1, max_size=15))
    def prop(sequence: list[ReviewRating]) -> None:
        state = ReviewState()
        for rating in sequence:
            previous = state
            state = schedule_review(state, rating, NOW)
            assert state.ease_factor >= 1.3
            if rating is ReviewRating.AGAIN:
                assert state.repetitions == 0
                assert state.interval_days == 1.0
            elif rating is ReviewRating.GOOD and previous.repetitions >= 2:
                assert state.interval_days > previous.interval_days

    prop()
