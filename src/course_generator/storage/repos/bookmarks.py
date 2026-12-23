"""Per-course topic bookmark persistence (included in JSON backups)."""

from __future__ import annotations

from typing import Any

from ..db import Database
from ..repositories import utcnow


class BookmarkRepository:
    """CRUD for topic bookmarks keyed by ``(course_id, topic_id)``."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def list_for_course(self, course_id: str) -> list[str]:
        """Bookmarked topic ids in bookmark creation order."""
        rows = self._db.query(
            "SELECT topic_id FROM bookmarks WHERE course_id = ? ORDER BY created_at, rowid",
            (course_id,),
        )
        return [str(row["topic_id"]) for row in rows]

    def list_rows(self, course_id: str) -> list[dict[str, Any]]:
        """Bookmark rows with timestamps (used by full-course dump)."""
        rows = self._db.query(
            "SELECT topic_id, created_at FROM bookmarks WHERE course_id = ?"
            " ORDER BY created_at, rowid",
            (course_id,),
        )
        return [
            {"topic_id": str(row["topic_id"]), "created_at": str(row["created_at"])} for row in rows
        ]

    def add(self, course_id: str, topic_id: str) -> None:
        """Idempotently bookmark a topic belonging to the course."""
        exists = self._db.query_one(
            "SELECT 1 FROM topics WHERE id = ? AND course_id = ?", (topic_id, course_id)
        )
        if exists is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        self._db.execute(
            "INSERT OR IGNORE INTO bookmarks (course_id, topic_id, created_at) VALUES (?, ?, ?)",
            (course_id, topic_id, utcnow()),
        )

    def remove(self, course_id: str, topic_id: str) -> bool:
        """Remove a bookmark; returns whether a row was deleted."""
        cursor = self._db.execute(
            "DELETE FROM bookmarks WHERE course_id = ? AND topic_id = ?",
            (course_id, topic_id),
        )
        return bool(cursor.rowcount)

    def toggle(self, course_id: str, topic_id: str) -> bool:
        """Toggle a bookmark and return its new bookmarked state."""
        if topic_id in self.list_for_course(course_id):
            self.remove(course_id, topic_id)
            return False
        self.add(course_id, topic_id)
        return True
