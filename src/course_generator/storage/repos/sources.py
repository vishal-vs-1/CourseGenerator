"""Source registration and cached-artifact persistence."""

from __future__ import annotations

import json
import sqlite3

from ...domain.enums import SourceKind
from ...domain.models import Source
from ..db import Database
from .common import new_id, utcnow


class SourceRepository:
    """Register videos and PDFs, and track their cached artifacts."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def add(
        self,
        course_id: str,
        kind: SourceKind,
        title: str,
        location: str,
        *,
        external_id: str | None = None,
        duration_s: float | None = None,
        page_count: int | None = None,
        page_start: int | None = None,
        page_end: int | None = None,
        metadata: dict[str, object] | None = None,
    ) -> Source:
        """Register a source; re-adding the same location returns the existing row."""
        source = Source(
            id=new_id("src"),
            course_id=course_id,
            kind=kind,
            title=title,
            location=location,
            duration_s=duration_s,
            page_count=page_count,
            page_start=page_start,
            page_end=page_end,
        )
        try:
            self._db.execute(
                "INSERT INTO sources"
                " (id, course_id, kind, external_id, title, location, duration_s,"
                "  page_count, page_start, page_end, metadata_json, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    source.id,
                    course_id,
                    kind.value,
                    external_id,
                    title,
                    location,
                    duration_s,
                    page_count,
                    page_start,
                    page_end,
                    json.dumps(metadata) if metadata else None,
                    utcnow(),
                ),
            )
        except sqlite3.IntegrityError:
            # UNIQUE (course_id, kind, location): the content is already registered.
            row = self._db.query_one(
                "SELECT * FROM sources WHERE course_id = ? AND kind = ? AND location = ?",
                (course_id, kind.value, location),
            )
            if row is None:  # pragma: no cover - defensive, constraint fired without a row
                raise
            return self._source_from_row(row)
        return source

    def get(self, source_id: str) -> Source:
        """Fetch one source or raise LookupError."""
        row = self._db.query_one("SELECT * FROM sources WHERE id = ?", (source_id,))
        if row is None:
            raise LookupError(f"source not found: {source_id}")
        return self._source_from_row(row)

    def delete(self, source_id: str) -> Source:
        """Delete a source; jobs/segments/topics-links cascade in SQLite.

        Merged topics, notes, and questions survive (they may draw on other
        sources); the next build regenerates what changed. Returns the
        deleted source so callers can clean its artifact directory.

        Raises:
            LookupError: No such source.
        """
        source = self.get(source_id)
        self._db.execute("DELETE FROM sources WHERE id = ?", (source_id,))
        return source

    def list(self, course_id: str) -> list[Source]:
        """All sources of a course in insertion order."""
        rows = self._db.query(
            "SELECT * FROM sources WHERE course_id = ? ORDER BY created_at", (course_id,)
        )
        return [self._source_from_row(row) for row in rows]

    def add_artifact(self, source_id: str, kind: str, path: str, sha256: str) -> None:
        """Record (or replace) a cached file for a source."""
        self._db.execute(
            "INSERT INTO artifacts (source_id, kind, path, sha256, created_at)"
            " VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT(source_id, kind) DO UPDATE SET"
            "  path = excluded.path, sha256 = excluded.sha256, created_at = excluded.created_at",
            (source_id, kind, path, sha256, utcnow()),
        )

    def artifact(self, source_id: str, kind: str) -> str | None:
        """Path of a cached artifact, if it exists."""
        row = self._db.query_one(
            "SELECT path FROM artifacts WHERE source_id = ? AND kind = ?", (source_id, kind)
        )
        return row["path"] if row else None

    def mark_topics_extracted(self, source_id: str, version: str = "") -> None:
        """Record that this source's topics were model-extracted.

        The prompt version is stored alongside the flag so a later extraction
        prompt change can detect legacy output and rebuild the course instead
        of keeping stale topics forever. An empty version keeps the legacy
        unversioned marker (used only by old data/tests).
        """
        metadata: dict[str, object] = {"topics_extracted": True}
        if version:
            metadata["prompt_version"] = version
        self._db.execute(
            "UPDATE sources SET metadata_json = ? WHERE id = ?",
            (json.dumps(metadata), source_id),
        )

    def clear_extraction_markers(self, course_id: str, *, keep_version: str | None = None) -> None:
        """Remove topic-extraction markers from sources of a course.

        Used when a rebuild replaces legacy extraction output: after clearing,
        each batch/chunk extractions run fresh and merge into the new
        curriculum instead of treating old sources as done. When
        ``keep_version`` is given, markers already written by that prompt
        version are kept (so a failed source becomes unmarked and retries on
        the next build without resetting the whole course again). Other
        metadata keys are preserved.
        """
        rows = self._db.query(
            "SELECT id, metadata_json FROM sources WHERE course_id = ?", (course_id,)
        )
        for row in rows:
            raw = row["metadata_json"]
            if not raw:
                continue
            try:
                parsed = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(parsed, dict) or "topics_extracted" not in parsed:
                continue
            if keep_version is not None and parsed.get("prompt_version") == keep_version:
                continue
            parsed.pop("topics_extracted", None)
            parsed.pop("prompt_version", None)
            self._db.execute(
                "UPDATE sources SET metadata_json = ? WHERE id = ?",
                (json.dumps(parsed) if parsed else None, row["id"]),
            )

    def extracted_source_ids(self, course_id: str, version: str | None = None) -> set[str]:
        """Sources of this course whose topics were model-extracted.

        When ``version`` is given, only markers written by that prompt version
        count; unversioned legacy markers and older versions are stale.
        """
        rows = self._db.query(
            "SELECT id, metadata_json FROM sources WHERE course_id = ?", (course_id,)
        )
        marked: set[str] = set()
        for row in rows:
            raw = row["metadata_json"]
            if not raw:
                continue
            try:
                parsed = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(parsed, dict) or parsed.get("topics_extracted") is not True:
                continue
            if version is not None and parsed.get("prompt_version") != version:
                continue
            marked.add(str(row["id"]))
        return marked

    @staticmethod
    def _source_from_row(row: sqlite3.Row) -> Source:
        return Source(
            id=row["id"],
            course_id=row["course_id"],
            kind=SourceKind(row["kind"]),
            title=row["title"],
            location=row["location"],
            duration_s=row["duration_s"],
            page_count=row["page_count"],
            page_start=row["page_start"],
            page_end=row["page_end"],
        )
