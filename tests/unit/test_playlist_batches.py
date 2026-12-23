"""Unit tests for the playlist batch queue (one chunk registering at a time)."""

from collections.abc import Sequence
from pathlib import Path

import pytest

from course_generator.storage.db import Database
from course_generator.storage.playlist_batches import (
    PlaylistBatch,
    PlaylistBatchRepository,
)
from course_generator.storage.repositories import CourseRepository

ITEMS = [{"video_id": f"v{i}", "title": f"Video {i}"} for i in range(5)]


def _setup(tmp_path: Path) -> tuple[Database, PlaylistBatchRepository, str]:
    """Database with one course; returns (db, batch repo, course id)."""
    db = Database(tmp_path / "batches.db")
    course_id = CourseRepository(db).create("Rust").id
    return db, PlaylistBatchRepository(db), course_id


class FakeRegistrar:
    """Records registered chunks and hands out sequential source ids."""

    def __init__(self) -> None:
        self.chunks: list[list[dict[str, str]]] = []
        self._counter = 0

    def __call__(self, items: Sequence[dict[str, str]]) -> list[str]:
        self.chunks.append([dict(item) for item in items])
        self._counter += 1
        return [f"src_{self._counter}_{i}" for i in range(len(items))]


def _current(repo: PlaylistBatchRepository, batch_id: str) -> PlaylistBatch | None:
    """Freshest snapshot of one batch, straight from the database."""
    for batch in repo.list_incomplete():
        if batch.id == batch_id:
            return batch
    return None


def test_advance_registers_chunks_sequentially(tmp_path: Path) -> None:
    """Chunks register one at a time, only once the previous chunk finished."""
    _db, repo, course_id = _setup(tmp_path)
    batch = repo.create(course_id, "https://youtu.be/pl", 2, ITEMS)
    registrar = FakeRegistrar()
    finished = False

    def chunk_finished(_ids: Sequence[str]) -> bool:
        return finished

    # First advance: current chunk empty -> registers chunk 1 immediately.
    assert repo.advance(batch, register_chunk=registrar, chunk_finished=chunk_finished)
    assert [item["video_id"] for item in registrar.chunks[0]] == ["v0", "v1"]
    current = _current(repo, batch.id)
    assert current is not None
    assert current.next_index == 2
    assert len(current.current_source_ids) == 2

    # Still running: no advance, no new registration.
    assert not repo.advance(current, register_chunk=registrar, chunk_finished=chunk_finished)
    assert len(registrar.chunks) == 1

    # Finished: next chunk registers.
    finished = True
    assert repo.advance(current, register_chunk=registrar, chunk_finished=chunk_finished)
    assert [item["video_id"] for item in registrar.chunks[1]] == ["v2", "v3"]

    # Last partial chunk, then completion clears the queue row.
    current = _current(repo, batch.id)
    assert current is not None and current.next_index == 4
    assert repo.advance(current, register_chunk=registrar, chunk_finished=chunk_finished)
    assert [item["video_id"] for item in registrar.chunks[2]] == ["v4"]

    current = _current(repo, batch.id)
    assert current is not None and current.next_index == 5
    assert repo.advance(current, register_chunk=registrar, chunk_finished=chunk_finished)
    assert _current(repo, batch.id) is None
    assert [len(chunk) for chunk in registrar.chunks] == [2, 2, 1]


def test_list_for_course_returns_only_that_courses_incomplete_batches(
    tmp_path: Path,
) -> None:
    """Course pages show queued batches; other courses' queues stay out."""
    db, repo, course_id = _setup(tmp_path)
    other_id = CourseRepository(db).create("Go").id
    repo.create(course_id, "https://youtu.be/pl", 2, ITEMS)
    repo.create(other_id, "https://youtu.be/pl2", 2, ITEMS[:2])

    listed = repo.list_for_course(course_id)

    assert len(listed) == 1
    assert listed[0].course_id == course_id
    assert listed[0].total == 5
    assert listed[0].next_index == 0


def test_create_rejects_empty_selection(tmp_path: Path) -> None:
    """An empty batch queue is a caller bug, not a completed batch."""
    _db, repo, course_id = _setup(tmp_path)

    with pytest.raises(ValueError, match="empty"):
        repo.create(course_id, "https://youtu.be/pl", 2, [])
