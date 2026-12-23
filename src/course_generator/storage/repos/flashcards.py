"""Spaced-repetition persistence for deterministic flashcards."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from ...quiz.scheduler import ReviewRating, ReviewState, schedule_review
from ..db import Database


class FlashcardRepository:
    """Persist SM-2 review state for flashcard ids (note/question-derived)."""

    def __init__(self, db: Database) -> None:
        self._db = db

    @staticmethod
    def _from_row(row: Any) -> ReviewState:
        return ReviewState(
            ease_factor=float(row["ease_factor"]),
            interval_days=float(row["interval_days"]),
            repetitions=int(row["repetitions"]),
            next_review_at=row["next_review_at"],
            last_rating=(int(row["last_rating"]) if row["last_rating"] is not None else None),
        )

    def get_state(self, card_id: str) -> ReviewState:
        """Return stored review state for one card (default new state)."""
        row = self._db.query_one(
            "SELECT ease_factor, interval_days, repetitions, next_review_at, last_rating"
            " FROM flashcard_stats WHERE card_id = ?",
            (card_id,),
        )
        return ReviewState() if row is None else self._from_row(row)

    def states_for_course(self, course_id: str) -> dict[str, ReviewState]:
        """All stored card states for a course keyed by card id."""
        rows = self._db.query(
            "SELECT card_id, ease_factor, interval_days, repetitions, next_review_at,"
            " last_rating FROM flashcard_stats WHERE course_id = ?",
            (course_id,),
        )
        return {str(row["card_id"]): self._from_row(row) for row in rows}

    def rate(
        self,
        course_id: str,
        card_id: str,
        rating: ReviewRating,
        *,
        now: datetime | None = None,
    ) -> ReviewState:
        """Schedule the next review for a flashcard and persist it.

        Args:
            course_id: Owning course (deleting the course cascades stats).
            card_id: Stable deck card id such as ``question:q1``.
            rating: Learner rating.
            now: Optional clock (defaults to current UTC).

        Returns:
            The updated review state.
        """
        moment = now or datetime.now(UTC)
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        updated = schedule_review(self.get_state(card_id), rating, moment)
        self._db.execute(
            "INSERT INTO flashcard_stats"
            " (card_id, course_id, ease_factor, interval_days, repetitions,"
            "  next_review_at, last_rating, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(card_id) DO UPDATE SET"
            "  course_id = excluded.course_id,"
            "  ease_factor = excluded.ease_factor,"
            "  interval_days = excluded.interval_days,"
            "  repetitions = excluded.repetitions,"
            "  next_review_at = excluded.next_review_at,"
            "  last_rating = excluded.last_rating,"
            "  updated_at = excluded.updated_at",
            (
                card_id,
                course_id,
                updated.ease_factor,
                updated.interval_days,
                updated.repetitions,
                updated.next_review_at,
                updated.last_rating,
                moment.isoformat(timespec="seconds"),
            ),
        )
        return updated
