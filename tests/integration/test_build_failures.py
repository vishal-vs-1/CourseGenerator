"""Builds that cannot reach the model must fail loudly, never "complete" empty."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.domain.errors import ConfigError, PermanentError, TransientError
from course_generator.llm.schemas import ContentTopicsSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, SourceRepository
from tests.integration.test_build import BuildLLM, add_source, make_builder


class FailingExtractionLLM(BuildLLM):
    """Raises a chosen error for every extraction call and counts the calls."""

    def __init__(self, error: Exception) -> None:
        self.error = error
        self.calls = 0

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            self.calls += 1
            raise self.error
        return super().complete(**kwargs)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def test_bad_key_stops_the_build_at_the_first_call(db: Database) -> None:
    """A rejected key raises ConfigError at once and marks nothing as done."""
    course = CourseRepository(db).create("Rust")
    for index in range(3):
        add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, f"Video{index}")
    llm = FailingExtractionLLM(ConfigError("gateway returned 401"))

    with pytest.raises(ConfigError, match="401"):
        make_builder(db, llm).build(course.id)

    assert llm.calls == 1
    assert SourceRepository(db).extracted_source_ids(course.id) == set()


def test_outage_fails_the_build_without_trying_every_lesson(db: Database) -> None:
    """One combined call plus two lesson calls are enough to detect an outage."""
    course = CourseRepository(db).create("Rust")
    for index in range(5):
        add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, f"Video{index}")
    llm = FailingExtractionLLM(TransientError("gateway down"))

    with pytest.raises(PermanentError, match="gateway down"):
        make_builder(db, llm).build(course.id)

    assert llm.calls == 3


def test_single_lesson_failure_is_reported(db: Database) -> None:
    """A one-lesson course fails too instead of completing with zero topics."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")

    with pytest.raises(PermanentError, match="no topics could be extracted"):
        make_builder(db, FailingExtractionLLM(TransientError("gateway down"))).build(course.id)
