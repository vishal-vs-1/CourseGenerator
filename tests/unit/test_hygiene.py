"""Repository hygiene and migration 013 regression tests.

Migration 013 rebuilds ``playlist_batches`` so ``course_id`` references
``courses(id) ON DELETE CASCADE``. These tests pin that the rebuild preserves
existing queue rows and that deleting a course removes its batches through the
database foreign key, independent of the repository's explicit cleanup.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from course_generator.storage.db import Database
from course_generator.storage.playlist_batches import PlaylistBatchRepository
from course_generator.storage.repositories import CourseRepository

_MIGRATIONS_DIR = Path(__file__).parents[2] / "src" / "course_generator" / "storage" / "migrations"


def _create_pre_013_database(path: Path) -> None:
    """Build a database at schema 012 with one queued playlist batch row."""
    conn = sqlite3.connect(str(path))
    try:
        conn.execute(
            "CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)"
        )
        for migration in sorted(_MIGRATIONS_DIR.glob("*.sql")):
            if migration.name >= "013":
                break
            conn.executescript(migration.read_text(encoding="utf-8"))
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?, datetime('now'))",
                (migration.name,),
            )
        conn.execute(
            "INSERT INTO courses (id, title, created_at) VALUES ('c1', 'Rust', '2026-01-01')"
        )
        conn.execute(
            "INSERT INTO playlist_batches"
            " (id, course_id, playlist_url, batch_size, next_index, total,"
            "  items_json, current_source_ids_json, created_at, updated_at)"
            " VALUES ('b1', 'c1', 'https://youtu.be/pl', 2, 1, 3, ?, '[\"src_1\"]',"
            " '2026-01-01', '2026-01-02')",
            (json.dumps([{"video_id": "v1", "title": "Video 1"}]),),
        )
        conn.commit()
    finally:
        conn.close()


def test_migration_013_preserves_rows_and_adds_cascade_fk(tmp_path: Path) -> None:
    """Upgrading a 012 database keeps queued rows and activates the cascade."""
    path = tmp_path / "upgrade.db"
    _create_pre_013_database(path)

    db = Database(path)
    try:
        assert db.query_one("PRAGMA foreign_keys")[0] == 1
        assert (
            db.query_one(
                "SELECT version FROM schema_migrations WHERE version = ?",
                ("013_playlist_batches_cascade.sql",),
            )
            is not None
        )

        fks = db.query("PRAGMA foreign_key_list(playlist_batches)")
        assert any(
            row["table"] == "courses"
            and row["from"] == "course_id"
            and row["on_delete"] == "CASCADE"
            for row in fks
        )

        [batch] = PlaylistBatchRepository(db).list_for_course("c1")
        assert batch.id == "b1"
        assert batch.playlist_url == "https://youtu.be/pl"
        assert batch.batch_size == 2
        assert batch.next_index == 1
        assert batch.total == 3
        assert batch.items == ({"video_id": "v1", "title": "Video 1"},)
        assert batch.current_source_ids == ("src_1",)

        db.execute("DELETE FROM courses WHERE id = ?", ("c1",))
        count = db.query_one("SELECT COUNT(*) AS n FROM playlist_batches")[0]
        assert count == 0
    finally:
        db.close()


def test_deleting_course_cascades_playlist_batches(tmp_path: Path) -> None:
    """Both raw SQL and CourseRepository.delete remove a course's batch rows."""
    db = Database(tmp_path / "fresh.db")
    try:
        assert db.query_one("PRAGMA foreign_keys")[0] == 1
        batches = PlaylistBatchRepository(db)
        items = [{"video_id": "v1", "title": "Video 1"}]

        raw_course = CourseRepository(db).create("Raw")
        batches.create(raw_course.id, "https://youtu.be/pl1", 1, items)
        # Bypass the repository's explicit DELETE cleanup so only the FK acts.
        db.execute("DELETE FROM courses WHERE id = ?", (raw_course.id,))
        remaining = db.query_one(
            "SELECT COUNT(*) AS n FROM playlist_batches WHERE course_id = ?",
            (raw_course.id,),
        )[0]
        assert remaining == 0

        repo_course = CourseRepository(db).create("Repo")
        batches.create(repo_course.id, "https://youtu.be/pl2", 1, items)
        CourseRepository(db).delete(repo_course.id)
        remaining = db.query_one(
            "SELECT COUNT(*) AS n FROM playlist_batches WHERE course_id = ?",
            (repo_course.id,),
        )[0]
        assert remaining == 0
    finally:
        db.close()


def test_repository_has_no_stray_legacy_assets() -> None:
    """Legacy template stylesheet and stray root caption file stay deleted."""
    root = Path(__file__).parents[2]
    assert not (root / "video.en.vtt").exists()
    assert not (root / "src" / "course_generator" / "web" / "static" / "app.css").exists()
