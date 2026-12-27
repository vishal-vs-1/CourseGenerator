"""Note batches overlap in time and stop when the build is cancelled."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.domain.errors import BuildCancelled
from course_generator.domain.models import Subtopic
from course_generator.llm.schemas import BatchNotesSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, TopicRepository
from tests.integration.test_build import BuildLLM, add_source, make_builder


class SlowNotesLLM(BuildLLM):
    """Takes a moment per notes batch and records how many run at once."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running = 0
        self.most = 0
        self.batches = 0

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is not BatchNotesSchema:
            return super().complete(**kwargs)
        with self.lock:
            self.batches += 1
            self.running += 1
            self.most = max(self.most, self.running)
        time.sleep(0.1)
        with self.lock:
            self.running -= 1
        # Unusable on purpose: every topic is then written by its own call.
        return BatchNotesSchema(topics=[])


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


def test_note_batches_run_at_the_same_time(db: Database) -> None:
    """Twelve topics need three batches; all three overlap."""
    llm = SlowNotesLLM()

    report = make_builder(db, llm).regenerate(_course_with_topics(db, 12))

    assert report.notes == 12
    assert llm.batches == 3
    assert llm.most == 3


def test_cancel_drops_batches_that_have_not_started(db: Database) -> None:
    """Cancelling during the first wave caps in-flight work at 50 and drops the rest."""
    llm = SlowNotesLLM()

    with pytest.raises(BuildCancelled):
        make_builder(db, llm).regenerate(
            _course_with_topics(db, 220), cancelled=lambda: llm.batches > 0
        )

    # 220 topics => 55 batches; the cap allows 50 to start, 5 stay queued.
    assert llm.most <= 50
    assert llm.batches < 55
