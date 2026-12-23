"""Spaced-repetition persistence and due/streak queries."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from ...quiz.scheduler import ReviewRating, ReviewState, is_due, schedule_review
from ..db import Database


def _utc(moment: datetime | None = None) -> datetime:
    """Return an aware UTC datetime."""
    value = moment or datetime.now(UTC)
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


class ReviewRepository:
    """Persists SM-2 review state on ``question_stats`` and study activity."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def get_state(self, question_id: str) -> ReviewState:
        """Return stored review state for a question (defaults when unseen)."""
        row = self._db.query_one(
            "SELECT ease_factor, interval_days, repetitions, next_review_at,"
            " last_rating FROM question_stats WHERE question_id = ?",
            (question_id,),
        )
        if row is None:
            return ReviewState()
        return ReviewState(
            ease_factor=float(row["ease_factor"]),
            interval_days=float(row["interval_days"]),
            repetitions=int(row["repetitions"]),
            next_review_at=row["next_review_at"],
            last_rating=int(row["last_rating"]) if row["last_rating"] is not None else None,
        )

    def save_state(self, question_id: str, state: ReviewState) -> None:
        """Persist review state, creating the stats row if needed."""
        self._db.execute(
            "INSERT INTO question_stats"
            " (question_id, ease_factor, interval_days, repetitions, next_review_at,"
            "  last_rating)"
            " VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(question_id) DO UPDATE SET"
            "  ease_factor = excluded.ease_factor,"
            "  interval_days = excluded.interval_days,"
            "  repetitions = excluded.repetitions,"
            "  next_review_at = excluded.next_review_at,"
            "  last_rating = excluded.last_rating",
            (
                question_id,
                state.ease_factor,
                state.interval_days,
                state.repetitions,
                state.next_review_at,
                state.last_rating,
            ),
        )

    def record_activity(self, *, correct: bool, now: datetime | None = None) -> None:
        """Upsert today's review counter for streak tracking."""
        day = _utc(now).date().isoformat()
        self._db.execute(
            "INSERT INTO study_activity (day, reviews, correct) VALUES (?, 1, ?)"
            " ON CONFLICT(day) DO UPDATE SET"
            "  reviews = reviews + 1,"
            "  correct = correct + excluded.correct",
            (day, 1 if correct else 0),
        )

    def apply_review(
        self,
        question_id: str,
        rating: ReviewRating,
        *,
        correct: bool | None = None,
        now: datetime | None = None,
    ) -> ReviewState:
        """Schedule the next review for a question and record daily activity."""
        moment = _utc(now)
        previous = self.get_state(question_id)
        updated = schedule_review(previous, rating, moment)
        self.save_state(question_id, updated)
        self.record_activity(
            correct=(rating is not ReviewRating.AGAIN) if correct is None else correct,
            now=moment,
        )
        return updated

    def due_questions(
        self, course_id: str | None = None, *, now: datetime | None = None
    ) -> list[dict[str, object]]:
        """Scheduled questions whose ``next_review_at <= now``.

        Unseen questions (no stored ``next_review_at``) are never reported as
        due: in this self-paced tool, "due" means previously reviewed and
        scheduled for recall, not brand-new material.
        """
        moment = _utc(now).isoformat(timespec="seconds")
        params: list[object] = []
        course_clause = ""
        if course_id is not None:
            course_clause = " AND q.course_id = ?"
            params.append(course_id)
        rows = self._db.query(
            "SELECT q.id, q.course_id, q.topic_id, q.prompt,"
            " s.next_review_at, s.repetitions, s.ease_factor, s.interval_days"
            " FROM questions q LEFT JOIN question_stats s ON s.question_id = q.id"
            " WHERE s.next_review_at IS NOT NULL AND s.next_review_at <= ?"
            f"{course_clause}"
            " ORDER BY s.next_review_at, q.id",
            (moment, *params),
        )
        return [
            {
                "id": str(row["id"]),
                "course_id": str(row["course_id"]),
                "topic_id": row["topic_id"],
                "prompt": str(row["prompt"]),
                "next_review_at": row["next_review_at"],
                "repetitions": int(row["repetitions"] or 0),
            }
            for row in rows
        ]

    def due_counts_by_course(self, *, now: datetime | None = None) -> dict[str, int]:
        """Due-question counts keyed by course id."""
        counts: dict[str, int] = {}
        for item in self.due_questions(now=now):
            cid = str(item["course_id"])
            counts[cid] = counts.get(cid, 0) + 1
        return counts

    def streak_days(self, *, now: datetime | None = None) -> int:
        """Consecutive days with review activity ending today or yesterday."""
        rows = self._db.query("SELECT day FROM study_activity WHERE reviews > 0 ORDER BY day DESC")
        days = {str(row["day"]) for row in rows}
        today = _utc(now).date()
        cursor = today if today.isoformat() in days else today - timedelta(days=1)
        streak = 0
        while cursor.isoformat() in days:
            streak += 1
            cursor -= timedelta(days=1)
        return streak

    def due_in(self, state: ReviewState, now: datetime | None = None) -> bool:
        """Convenience wrapper exposing due-check for a state."""
        return is_due(state, now)

    def today_reviews_count(self, *, now: datetime | None = None) -> int:
        """Number of reviews recorded for today's UTC date."""
        day = _utc(now).date().isoformat()
        row = self._db.query_one("SELECT reviews FROM study_activity WHERE day = ?", (day,))
        return int(row["reviews"]) if row is not None else 0

    def recent_review_ratings(self, question_ids: Sequence[str]) -> dict[str, int]:
        """Map question id -> last_rating for questions with a stored rating."""
        if not question_ids:
            return {}
        placeholders = ",".join("?" for _ in question_ids)
        rows = self._db.query(
            "SELECT question_id, last_rating FROM question_stats"
            f" WHERE question_id IN ({placeholders}) AND last_rating IS NOT NULL",
            tuple(question_ids),
        )
        return {str(row["question_id"]): int(row["last_rating"]) for row in rows}
