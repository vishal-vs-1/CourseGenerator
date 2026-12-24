"""A course backup must not leak quiz history from other courses."""

from __future__ import annotations

import json
from pathlib import Path

from course_generator.exporter import dump_course
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, SessionRepository


def test_backup_contains_only_its_own_sessions(tmp_path: Path) -> None:
    """Sessions of another course stay out of the file."""
    db = Database(tmp_path / "dump.db")
    try:
        mine = CourseRepository(db).create("Mine")
        other = CourseRepository(db).create("Other")
        sessions = SessionRepository(db)
        own = sessions.create(json.dumps({"course_id": mine.id}), 1, ["q1"], {})
        sessions.create(json.dumps({"course_id": other.id}), 1, ["q2"], {})

        snapshot = dump_course(db, mine.id)
    finally:
        db.close()

    assert [session["id"] for session in snapshot["sessions"]] == [own.id]
