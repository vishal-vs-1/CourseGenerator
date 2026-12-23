"""Timeline segment persistence for transcripts, OCR, vision, and PDF text."""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence

from ...domain.enums import SegmentKind
from ...domain.models import Locator, Segment
from ..db import Database


class SegmentRepository:
    """Timeline evidence for a source: transcripts, OCR, vision, and PDF text."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def add_many(self, source_id: str, segments: Sequence[Segment]) -> None:
        """Insert segments, ignoring exact locator duplicates.

        The unique locator index (migration 002) plus INSERT OR IGNORE makes
        a doubly-claimed job's second insert a no-op instead of a duplicate
        timeline.
        """
        self._db.executemany(
            "INSERT OR IGNORE INTO segments"
            " (id, source_id, kind, text, start_s, end_s, page_start, page_end, confidence)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    segment.id,
                    source_id,
                    segment.kind.value,
                    segment.text,
                    segment.locator.start_s,
                    segment.locator.end_s,
                    segment.locator.page_start,
                    segment.locator.page_end,
                    segment.confidence,
                )
                for segment in segments
            ],
        )

    def list(self, source_id: str) -> list[Segment]:
        """Segments in document order (pages first, then media time)."""
        rows = self._db.query(
            "SELECT * FROM segments WHERE source_id = ? ORDER BY page_start, start_s, rowid",
            (source_id,),
        )
        return [self._segment_from_row(row) for row in rows]

    def source_ids_with_text(self, course_id: str) -> Sequence[str]:
        """Sources in a course that have transcript, OCR, or page text to segment."""
        rows = self._db.query(
            "SELECT DISTINCT g.source_id FROM segments g"
            " JOIN sources s ON s.id = g.source_id"
            " WHERE s.course_id = ? AND g.kind IN ('transcript', 'ocr', 'pdf_text', 'text')"
            " ORDER BY g.source_id",
            (course_id,),
        )
        return [str(row["source_id"]) for row in rows]

    def count(self, source_id: str) -> int:
        """Number of stored segments, used by the UI and tests."""
        row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM segments WHERE source_id = ?", (source_id,)
        )
        return int(row["n"]) if row else 0

    def has_kind(self, source_id: str, kind: SegmentKind) -> bool:
        """Whether any segment of a kind exists; cheaper than loading the timeline
        just to answer an idempotency check during retries."""
        row = self._db.query_one(
            "SELECT 1 FROM segments WHERE source_id = ? AND kind = ? LIMIT 1",
            (source_id, kind.value),
        )
        return row is not None

    @staticmethod
    def _segment_from_row(row: sqlite3.Row) -> Segment:
        return Segment(
            id=row["id"],
            source_id=row["source_id"],
            kind=SegmentKind(row["kind"]),
            text=row["text"],
            locator=Locator(
                start_s=row["start_s"],
                end_s=row["end_s"],
                page_start=row["page_start"],
                page_end=row["page_end"],
            ),
            confidence=float(row["confidence"]),
        )
