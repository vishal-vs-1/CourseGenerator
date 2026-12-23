"""Course CRUD, library metadata, and per-course visual (OCR) persistence."""

from __future__ import annotations

import re
import sqlite3
from typing import Any

from ...domain.models import Course
from ...domain.titles import capitalize_title
from ..db import Database
from .common import new_id, utcnow

# Supported per-course video download heights for the visual pass.
VISUAL_HEIGHTS = (240, 360, 480, 720, 1080)

# Sentinel distinguishing "field omitted" from an explicit None (clear value).
_UNSET = object()

# Allowed cover-color tokens; validated before persistence so the SPA can use
# them as CSS-safe theme identifiers.
_COVER_COLOR_RE = re.compile(r"^[a-z0-9_-]{1,24}$")

# Columns read back into ``Course``; shared by get/list to avoid drift.
_COURSE_COLUMNS = (
    "id, title, visual_enabled, visual_timing, visual_height,"
    " favorite, pinned, archived_at, folder, cover_color"
)


class CourseRepository:
    """Create, fetch, list, update metadata for, and delete courses."""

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
            " visual_height, favorite, pinned, archived_at, folder, cover_color,"
            " created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                course.id,
                course.title,
                int(course.visual_enabled),
                course.visual_timing,
                course.visual_height,
                int(course.favorite),
                int(course.pinned),
                course.archived_at,
                course.folder,
                course.cover_color,
                utcnow(),
            ),
        )
        return course

    def get(self, course_id: str) -> Course:
        """Fetch one course or raise LookupError (mapped to HTTP 404)."""
        row = self._db.query_one(
            f"SELECT {_COURSE_COLUMNS} FROM courses WHERE id = ?",
            (course_id,),
        )
        if row is None:
            raise LookupError(f"course not found: {course_id}")
        return self._course_from_row(row)

    def list(self) -> list[Course]:
        """All courses, newest first."""
        rows = self._db.query(f"SELECT {_COURSE_COLUMNS} FROM courses ORDER BY created_at DESC")
        return [self._course_from_row(row) for row in rows]

    def update_metadata(
        self,
        course_id: str,
        *,
        title: Any = _UNSET,
        favorite: Any = _UNSET,
        pinned: Any = _UNSET,
        archived: Any = _UNSET,
        folder: Any = _UNSET,
        cover_color: Any = _UNSET,
    ) -> Course:
        """Update course title/library metadata; omitted fields stay unchanged.

        Args:
            course_id: Course to update.
            title: New title; title-cased via ``capitalize_title``.
            favorite: Favorite flag.
            pinned: Pinned flag.
            archived: When true, stamps ``archived_at``; false clears it.
            folder: Folder label; trimmed, with blank/None clearing it.
            cover_color: Color token matching ``^[a-z0-9_-]{1,24}$`` or None.

        Returns:
            The refreshed course.

        Raises:
            LookupError: No such course.
            ValueError: Empty title, non-string folder, or invalid cover color.
        """
        assignments: list[str] = []
        params: list[Any] = []
        if title is not _UNSET:
            if not isinstance(title, str):
                raise ValueError("course title must not be empty")
            clean_title = capitalize_title(title)
            if not clean_title:
                raise ValueError("course title must not be empty")
            assignments.append("title = ?")
            params.append(clean_title)
        if favorite is not _UNSET:
            assignments.append("favorite = ?")
            params.append(int(bool(favorite)))
        if pinned is not _UNSET:
            assignments.append("pinned = ?")
            params.append(int(bool(pinned)))
        if archived is not _UNSET:
            assignments.append("archived_at = ?")
            params.append(utcnow() if bool(archived) else None)
        if folder is not _UNSET:
            if folder is None:
                clean_folder: str | None = None
            elif isinstance(folder, str):
                clean_folder = folder.strip() or None
            else:
                raise ValueError("folder must be a string")
            assignments.append("folder = ?")
            params.append(clean_folder)
        if cover_color is not _UNSET:
            if cover_color is None:
                clean_color: str | None = None
            elif isinstance(cover_color, str) and _COVER_COLOR_RE.fullmatch(cover_color):
                clean_color = cover_color
            else:
                raise ValueError("cover_color must match ^[a-z0-9_-]{1,24}$")
            assignments.append("cover_color = ?")
            params.append(clean_color)
        if not assignments:
            # An empty patch still validates existence and returns the row.
            return self.get(course_id)
        params.append(course_id)
        cursor = self._db.execute(
            f"UPDATE courses SET {', '.join(assignments)} WHERE id = ?",
            tuple(params),
        )
        if cursor.rowcount == 0:
            raise LookupError(f"course not found: {course_id}")
        return self.get(course_id)

    def update_course(
        self,
        course_id: str,
        *,
        title: Any = _UNSET,
        favorite: Any = _UNSET,
        pinned: Any = _UNSET,
        archived: Any = _UNSET,
        folder: Any = _UNSET,
        cover_color: Any = _UNSET,
    ) -> Course:
        """Alias for :meth:`update_metadata` used by course patch callers."""
        return self.update_metadata(
            course_id,
            title=title,
            favorite=favorite,
            pinned=pinned,
            archived=archived,
            folder=folder,
            cover_color=cover_color,
        )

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

        ``quiz_sessions`` has no course foreign key (it stores the course in
        ``scope_json``), so scoped sessions are deleted explicitly; otherwise
        deleted courses leave orphan quiz history behind. ``playlist_batches``
        also cascades since migration 013, but the explicit queue-row delete is
        retained as defensive cleanup for databases without that migration.

        Raises:
            LookupError: No such course.
        """
        self._db.execute(
            "DELETE FROM quiz_sessions WHERE json_extract(scope_json, '$.course_id') = ?",
            (course_id,),
        )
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
            favorite=bool(row["favorite"]),
            pinned=bool(row["pinned"]),
            archived_at=row["archived_at"],
            folder=row["folder"],
            cover_color=row["cover_color"],
        )
