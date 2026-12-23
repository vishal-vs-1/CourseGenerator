"""Unit tests for title capitalization."""

from __future__ import annotations

from pathlib import Path

from course_generator.domain.titles import capitalize_title


def test_capitalize_title_first_letter_and_after_spaces() -> None:
    """First letter and every word after a space are capitalized."""
    assert capitalize_title("java") == "Java"
    assert capitalize_title("core java") == "Core Java"
    assert capitalize_title("  java   streams  ") == "Java   Streams"
    assert capitalize_title("java 17 basics") == "Java 17 Basics"
    assert capitalize_title("SQL and JDBC") == "SQL And JDBC"
    assert capitalize_title("   ") == ""


def test_course_repository_stores_capitalized_title(tmp_path: Path) -> None:
    """Creating a course normalizes its stored title."""
    from course_generator.storage.db import Database
    from course_generator.storage.repositories import CourseRepository

    db = Database(tmp_path / "titles.db")
    try:
        repo = CourseRepository(db)
        course = repo.create("core java streams")
        assert course.title == "Core Java Streams"
        assert repo.get(course.id).title == "Core Java Streams"
    finally:
        db.close()
