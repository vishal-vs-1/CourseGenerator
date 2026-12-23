"""Playlist batch queue: register a playlist in chunks, one batch at a time.

Motivation (measured): timedtext allows roughly 45 caption requests per
~15-minute window per IP. Registering a whole playlist at once spends that
budget in minutes and latches everything else to ASR. Registering in
batches of e.g. 10 means each batch drains through the ML stages in about
the window length, so the next batch can secure real captions again.

This module owns only the queue row and the advance rule; *registering*
sources/jobs and *checking* job states stay with the caller's callbacks
(the web layer), keeping storage free of pipeline knowledge.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from .db import Database
from .repositories import new_id


@dataclass(frozen=True)
class PlaylistBatch:
    """One queued playlist selection being registered in chunks."""

    id: str
    course_id: str
    playlist_url: str
    batch_size: int
    next_index: int
    total: int
    items: tuple[dict[str, str], ...]
    current_source_ids: tuple[str, ...]


class PlaylistBatchRepository:
    """Persist playlist batch queues and advance them chunk by chunk."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def create(
        self,
        course_id: str,
        playlist_url: str,
        batch_size: int,
        items: Sequence[dict[str, str]],
    ) -> PlaylistBatch:
        """Queue ``items`` (selected playlist entries, in order) in chunks.

        Raises:
            ValueError: ``batch_size`` or ``items`` is empty/invalid.
        """
        if batch_size < 1:
            raise ValueError("batch_size must be >= 1")
        if not items:
            raise ValueError("cannot batch an empty selection")
        now = datetime.now(UTC).isoformat()
        batch = PlaylistBatch(
            id=new_id("batch"),
            course_id=course_id,
            playlist_url=playlist_url,
            batch_size=batch_size,
            next_index=0,
            total=len(items),
            items=tuple(items),
            current_source_ids=(),
        )
        self._db.execute(
            "INSERT INTO playlist_batches (id, course_id, playlist_url, batch_size,"
            " next_index, total, items_json, current_source_ids_json, created_at,"
            " updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, '[]', ?, ?)",
            (
                batch.id,
                batch.course_id,
                batch.playlist_url,
                batch.batch_size,
                batch.total,
                json.dumps(list(batch.items)),
                now,
                now,
            ),
        )
        return batch

    def list_incomplete(self) -> list[PlaylistBatch]:
        """Batches with items left to register or a chunk still running."""
        rows = self._db.query(
            "SELECT * FROM playlist_batches "
            "WHERE next_index < total OR current_source_ids_json != '[]' "
            "ORDER BY created_at"
        )
        return [self._from_row(row) for row in rows]

    def list_for_course(self, course_id: str) -> list[PlaylistBatch]:
        """Incomplete batches of one course, for course-page progress.

        Uses the same incomplete predicate as :meth:`list_incomplete` (the
        feeder's view) so the UI never shows a queue the feeder dropped, or
        hides one it is still feeding. Completed batches are omitted: their
        videos are ordinary sources by then.
        """
        rows = self._db.query(
            "SELECT * FROM playlist_batches "
            "WHERE course_id = ? AND (next_index < total OR current_source_ids_json != '[]') "
            "ORDER BY created_at",
            (course_id,),
        )
        return [self._from_row(row) for row in rows]

    def advance(
        self,
        batch: PlaylistBatch,
        *,
        register_chunk: Callable[[Sequence[dict[str, str]]], Sequence[str]],
        chunk_finished: Callable[[Sequence[str]], bool],
    ) -> bool:
        """Register the next chunk when the current chunk has finished.

        Args:
            batch: The queue row snapshot to advance.
            register_chunk: Creates sources/jobs for the next items and
                returns their source ids.
            chunk_finished: True when every source id in the current chunk
                reached a terminal job state.

        Returns:
            True when a new chunk was registered (or the finished chunk was
            cleared with nothing left), False when still waiting.
        """
        if batch.current_source_ids and not chunk_finished(batch.current_source_ids):
            return False
        if batch.next_index >= batch.total:
            self._save_chunk(batch, next_index=batch.next_index, current_source_ids=())
            return True
        chunk = batch.items[batch.next_index : batch.next_index + batch.batch_size]
        source_ids = tuple(register_chunk(chunk))
        self._save_chunk(
            batch,
            next_index=batch.next_index + len(chunk),
            current_source_ids=source_ids,
        )
        return True

    def _save_chunk(
        self, batch: PlaylistBatch, *, next_index: int, current_source_ids: Sequence[str]
    ) -> None:
        """Persist the chunk cursor after a successful advance."""
        self._db.execute(
            "UPDATE playlist_batches SET next_index = ?, current_source_ids_json = ?,"
            " updated_at = ? WHERE id = ?",
            (
                next_index,
                json.dumps(list(current_source_ids)),
                datetime.now(UTC).isoformat(),
                batch.id,
            ),
        )

    @staticmethod
    def _from_row(row: object) -> PlaylistBatch:
        """Build a batch from a database row."""
        return PlaylistBatch(
            id=str(row["id"]),  # type: ignore[index]
            course_id=str(row["course_id"]),  # type: ignore[index]
            playlist_url=str(row["playlist_url"]),  # type: ignore[index]
            batch_size=int(row["batch_size"]),  # type: ignore[index]
            next_index=int(row["next_index"]),  # type: ignore[index]
            total=int(row["total"]),  # type: ignore[index]
            items=tuple(json.loads(str(row["items_json"]))),  # type: ignore[index]
            current_source_ids=tuple(json.loads(str(row["current_source_ids_json"]))),  # type: ignore[index]
        )
