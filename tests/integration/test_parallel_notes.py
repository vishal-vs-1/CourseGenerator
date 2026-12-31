"""Per-topic note calls overlap in time and stop when the build is cancelled."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.domain.errors import BuildCancelled
from course_generator.domain.models import Subtopic
from course_generator.llm.schemas import NotesSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, TopicRepository
from tests.integration.test_build import BuildLLM, add_source, make_builder


class SlowNotesLLM(BuildLLM):
    """Takes a moment per note call and records how many run at once."""

    def __init__(self, gate_count: int = 1) -> None:
        self.lock = threading.Lock()
        self.running = 0
        self.most = 0
        self.calls = 0
        self.gate_count = gate_count
        self.all_started = threading.Event()

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is not NotesSchema:
            return super().complete(**kwargs)
        with self.lock:
            self.calls += 1
            self.running += 1
            self.most = max(self.most, self.running)
            if self.running >= self.gate_count:
                self.all_started.set()
        try:
            # Hold every call until the expected wave is in flight so overlap
            # is proven deterministically rather than by sleep timing.
            self.all_started.wait(timeout=5)
            time.sleep(0.05)
            return super().complete(**kwargs)  # type: ignore[arg-type]
        finally:
            with self.lock:
                self.running -= 1


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def _course_with_topics(db: Database, count: int) -> str:
    """Course with ``count`` topics that still need notes; returns its id."""
    course = CourseRepository(db).create("Rust")
    source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    topics = TopicRepository(db)
    for index in range(count):
        topic_id = topics.create_topic(course.id, f"Topic {index}", "Summary text here.")
        topics.replace_subtopics(
            topic_id,
            [
                Subtopic(
                    text=f"Ownership moves value number {index} between scopes.",
                    covered_by=(source_id,),
                    refs=(),
                )
            ],
        )
    return course.id


def test_topic_note_calls_run_at_the_same_time(db: Database) -> None:
    """Twelve topics need twelve per-topic calls; all overlap in the pool."""
    llm = SlowNotesLLM(gate_count=12)

    report = make_builder(db, llm).regenerate(_course_with_topics(db, 12))

    assert report.notes == 12
    assert llm.calls == 12
    assert llm.most == 12


def test_cancel_drops_topic_calls_that_have_not_started(db: Database) -> None:
    """Cancelling during the first wave caps in-flight work at 50 and drops the rest."""
    llm = SlowNotesLLM()

    with pytest.raises(BuildCancelled):
        make_builder(db, llm).regenerate(
            _course_with_topics(db, 220), cancelled=lambda: llm.calls > 0
        )

    # Each topic is its own task; the pool cap allows at most 50 to start.
    assert llm.most <= 50
    assert llm.calls < 220
