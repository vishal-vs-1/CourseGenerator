"""Course CRUD and per-course visual (OCR) settings persistence."""

from __future__ import annotations

import sqlite3

from ...domain.models import Course
from ...domain.titles import capitalize_title
from ..db import Database
from .common import new_id, utcnow

# Supported per-course video download heights for the visual pass.
VISUAL_HEIGHTS = (240, 360, 480, 720, 1080)


class CourseRepository:
    """Create, fetch, and list courses."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def create(
        self,
        title: str,
        visual_enabled: bool = False,
        visual_timing: str = "after",
        visual_height: int = 480,
    ) -> Course:
        """Create a course; titles are trimmed and must not be empty.

        Args:
            title: Course title.
            visual_enabled: Initial per-course visual (OCR) switch; callers
                pass the server-level default when the user did not choose.
            visual_timing: "during" (OCR inline) or "after" (deferred until
                pictures are requested).
            visual_height: Video download height cap for the visual pass.

        Returns:
            The created course.

        Raises:
            ValueError: Title is empty after trimming, timing is invalid,
                or the height is not a supported option.
        """
        clean = capitalize_title(title)
        if not clean:
            raise ValueError("course title must not be empty")
        if visual_timing not in ("during", "after"):
            raise ValueError(f"invalid visual timing: {visual_timing!r}")
        if visual_height not in VISUAL_HEIGHTS:
            raise ValueError(f"invalid visual height: {visual_height!r}")
        course = Course(
            id=new_id("c"),
            title=clean,
            visual_enabled=visual_enabled,
            visual_timing=visual_timing,
            visual_height=visual_height,
        )
        self._db.execute(
            "INSERT INTO courses (id, title, visual_enabled, visual_timing,"
            " visual_height, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (
                course.id,
                course.title,
                int(course.visual_enabled),
                course.visual_timing,
                course.visual_height,
                utcnow(),
            ),
        )
        return course

    def get(self, course_id: str) -> Course:
        """Fetch one course or raise LookupError (mapped to HTTP 404)."""
        row = self._db.query_one(
            "SELECT id, title, visual_enabled, visual_timing, visual_height"
            " FROM courses WHERE id = ?",
            (course_id,),
        )
        if row is None:
            raise LookupError(f"course not found: {course_id}")
        return self._course_from_row(row)

    def list(self) -> list[Course]:
        """All courses, newest first."""
        rows = self._db.query(
            "SELECT id, title, visual_enabled, visual_timing, visual_height"
            " FROM courses ORDER BY created_at DESC"
        )
        return [self._course_from_row(row) for row in rows]

    def set_visual_enabled(self, course_id: str, enabled: bool) -> Course:
        """Persist the per-course visual (OCR) switch; returns the course.

        Raises:
            LookupError: No such course.
        """
        cursor = self._db.execute(
            "UPDATE courses SET visual_enabled = ? WHERE id = ?",
            (int(enabled), course_id),
        )
        if cursor.rowcount == 0:
            raise LookupError(f"course not found: {course_id}")
        return self.get(course_id)

    def set_visual_timing(self, course_id: str, timing: str) -> Course:
        """Persist when the per-course OCR pass runs ("during" or "after").

        Raises:
            LookupError: No such course.
            ValueError: Timing is not a supported value.
        """
        if timing not in ("during", "after"):
            raise ValueError(f"invalid visual timing: {timing!r}")
        cursor = self._db.execute(
            "UPDATE courses SET visual_timing = ? WHERE id = ?",
            (timing, course_id),
        )
        if cursor.rowcount == 0:
            raise LookupError(f"course not found: {course_id}")
        return self.get(course_id)

    def set_visual_height(self, course_id: str, height: int) -> Course:
        """Persist the per-course video download height cap.

        Raises:
            LookupError: No such course.
            ValueError: Height is not a supported option.
        """
        if height not in VISUAL_HEIGHTS:
            raise ValueError(f"invalid visual height: {height!r}")
        cursor = self._db.execute(
            "UPDATE courses SET visual_height = ? WHERE id = ?",
            (height, course_id),
        )
        if cursor.rowcount == 0:
            raise LookupError(f"course not found: {course_id}")
        return self.get(course_id)

    def delete(self, course_id: str) -> None:
        """Delete a course and everything under it (sources cascade).

        ``playlist_batches.course_id`` also cascades since migration 013, but
        the explicit queue-row delete is retained as defensive cleanup for
        databases that have not applied that migration yet.

        Raises:
            LookupError: No such course.
        """
        self._db.execute("DELETE FROM playlist_batches WHERE course_id = ?", (course_id,))
        cursor = self._db.execute("DELETE FROM courses WHERE id = ?", (course_id,))
        if cursor.rowcount == 0:
            raise LookupError(f"course not found: {course_id}")

    @staticmethod
    def _course_from_row(row: sqlite3.Row) -> Course:
        return Course(
            id=row["id"],
            title=row["title"],
            visual_enabled=bool(row["visual_enabled"]),
            visual_timing=str(row["visual_timing"]),
            visual_height=int(row["visual_height"]),
        )
