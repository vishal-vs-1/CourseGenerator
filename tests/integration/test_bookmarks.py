"""Integration tests for bookmark persistence and backup round-trip."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.exporter import dump_course, import_course
from course_generator.storage.db import Database
from course_generator.storage.repos.bookmarks import BookmarkRepository
from course_generator.storage.repositories import CourseRepository, TopicRepository


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "bookmarks.db")
    yield database
    database.close()


def test_bookmark_toggle_list_remove_and_validation(db: Database) -> None:
    """Bookmarks are unique per course/topic and reject foreign topics."""
    course = CourseRepository(db).create("Bookmarked")
    topics = TopicRepository(db)
    first = topics.create_topic(course.id, "One", "First")
    second = topics.create_topic(course.id, "Two", "Second")
    other_course = CourseRepository(db).create("Other")
    foreign = topics.create_topic(other_course.id, "Foreign", "No")
    repo = BookmarkRepository(db)
    assert repo.toggle(course.id, first) is True
    assert repo.toggle(course.id, second) is True
    assert repo.list_for_course(course.id) == [first, second]
    assert repo.toggle(course.id, first) is False
    assert repo.list_for_course(course.id) == [second]
    with pytest.raises(LookupError):
        repo.add(course.id, foreign)


def test_bookmarks_round_trip_through_backup_v2_and_v1_compat(db: Database) -> None:
    """Dump format v2 includes bookmarks; v1 snapshots still import cleanly."""
    course = CourseRepository(db).create("Backup")
    topic_id = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    BookmarkRepository(db).add(course.id, topic_id)
    snapshot = dump_course(db, course.id)
    assert snapshot["format"] == "course-generator-dump/2"
    assert snapshot["bookmarks"][0]["topic_id"] == topic_id

    imported_id = import_course(db, snapshot)
    imported_topics = TopicRepository(db).course_topics(imported_id)
    assert len(imported_topics) == 1
    assert BookmarkRepository(db).list_for_course(imported_id) == [imported_topics[0].id]

    # Legacy /1 snapshots have no bookmarks key and still import.
    legacy = dict(snapshot)
    legacy["format"] = "course-generator-dump/1"
    legacy.pop("bookmarks", None)
    legacy_id = import_course(db, legacy)
    assert BookmarkRepository(db).list_for_course(legacy_id) == []
    bad = dict(snapshot)
    bad["format"] = "course-generator-dump/9"
    with pytest.raises(ValueError, match="unsupported"):
        import_course(db, bad)
