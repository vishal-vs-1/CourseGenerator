"""Persistence for YouTube playlist URLs saved on a course."""

from __future__ import annotations

from typing import Any

from ..db import Database
from ..repositories import new_id, utcnow


class PlaylistRepository:
    """CRUD for course playlists used by the "check for new videos" feature."""

    def __init__(self, db: Database) -> None:
        self._db = db

    @staticmethod
    def _from_row(row: Any) -> dict[str, Any]:
        return {
            "id": str(row["id"]),
            "course_id": str(row["course_id"]),
            "url": str(row["url"]),
            "title": str(row["title"] or ""),
            "last_checked_at": row["last_checked_at"],
            "created_at": str(row["created_at"]),
        }

    def upsert(self, course_id: str, url: str, title: str = "") -> dict[str, Any]:
        """Remember one playlist URL for a course (idempotent per URL).

        Args:
            course_id: Owning course.
            url: Playlist URL as entered/selected by the learner.
            title: Display title; existing non-empty titles are kept when blank.

        Returns:
            Stored playlist dictionary.
        """
        clean = url.strip()
        if not clean:
            raise ValueError("playlist URL must not be empty")
        existing = self._db.query_one(
            "SELECT * FROM source_playlists WHERE course_id = ? AND url = ?",
            (course_id, clean),
        )
        if existing is not None:
            if title.strip() and not str(existing["title"] or "").strip():
                self._db.execute(
                    "UPDATE source_playlists SET title = ? WHERE id = ?",
                    (title.strip(), str(existing["id"])),
                )
            return self.get(str(existing["id"]))
        playlist_id = new_id("pl")
        self._db.execute(
            "INSERT INTO source_playlists"
            " (id, course_id, url, title, last_checked_at, created_at)"
            " VALUES (?, ?, ?, ?, NULL, ?)",
            (playlist_id, course_id, clean, title.strip(), utcnow()),
        )
        return self.get(playlist_id)

    def get(self, playlist_id: str) -> dict[str, Any]:
        """Fetch one saved playlist or raise LookupError."""
        row = self._db.query_one("SELECT * FROM source_playlists WHERE id = ?", (playlist_id,))
        if row is None:
            raise LookupError(f"playlist not found: {playlist_id}")
        return self._from_row(row)

    def list_for_course(self, course_id: str) -> list[dict[str, Any]]:
        """Saved playlist rows in creation order."""
        rows = self._db.query(
            "SELECT * FROM source_playlists WHERE course_id = ? ORDER BY created_at, rowid",
            (course_id,),
        )
        return [self._from_row(row) for row in rows]

    def touch(self, playlist_id: str, *, checked_at: str | None = None) -> None:
        """Update ``last_checked_at`` after a sync check."""
        self.get(playlist_id)
        self._db.execute(
            "UPDATE source_playlists SET last_checked_at = ? WHERE id = ?",
            (checked_at or utcnow(), playlist_id),
        )
