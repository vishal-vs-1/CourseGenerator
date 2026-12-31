"""Parallel build calls: ordered extraction commits and per-topic notes/quiz.

Extraction chunks still commit in input order; notes and quiz make one LLM call
per topic and commit each topic as soon as it finishes.
"""

from __future__ import annotations

import re
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Note, NoteSection, Segment, Subtopic
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.integration.test_build import add_source, make_builder
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def _course_with_topics(db: Database, count: int) -> str:
    """Course with ``count`` topics that still need notes/quiz; returns its id."""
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


def _topic_from_prompt(text: str) -> str:
    """Extract the ``TOPIC: Topic N`` label from a prompt."""
    match = re.search(r"TOPIC: (Topic \d+)", text)
    return match.group(1) if match else ""


class GatedChunkLLM(StubLLM):
    """Extraction calls wait on gates so later chunks finish first."""

    def __init__(self, markers: dict[str, str]) -> None:
        self.markers = markers
        self.started = {label: threading.Event() for label in markers.values()}
        self.release = {label: threading.Event() for label in markers.values()}
        self.finished = {label: threading.Event() for label in markers.values()}
        self.finish_order: list[str] = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            messages = kwargs.get("messages", [])
            text = "\n".join(
                str(getattr(message, "content", ""))
                for message in messages  # type: ignore[union-attr]
            )
            label = next(label for marker, label in self.markers.items() if marker in text)
            with self._lock:
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            self.started[label].set()
            try:
                assert self.release[label].wait(timeout=5)
                return ContentTopicsSchema(
                    topics=[
                        ContentTopicSchema(
                            title=f"Topic {label}",
                            summary=f"{label} summary.",
                            subtopics=[ContentSubtopicSchema(text=f"{label} claim.")],
                        )
                    ]
                )
            finally:
                with self._lock:
                    self.active -= 1
                    self.finish_order.append(label)
                self.finished[label].set()
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_extraction_chunks_run_parallel_but_commit_in_chunk_order(db: Database) -> None:
    """Three PDF chunks overlap; finish order is reversed but result order is not."""
    course = CourseRepository(db).create("Long book")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Long Book", "long.pdf")
    markers = {1: "one", 51: "two", 101: "three"}
    segments: list[Segment] = []
    for page in range(1, 121):
        marker = next(
            (f"chunk-{label} " for start, label in markers.items() if page == start),
            "",
        )
        segments.append(
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=marker + ("ownership borrowing lifetimes design patterns " * 4),
                locator=Locator(page_start=page, page_end=page),
            )
        )
    SegmentRepository(db).add_many(source.id, segments)
    llm = GatedChunkLLM({f"chunk-{label}": label for label in ("one", "two", "three")})
    builder = make_builder(db, llm)
    progress: list[tuple[str, int, int, str]] = []
    errors: list[BaseException] = []

    def controller() -> None:
        try:
            assert all(llm.started[label].wait(timeout=5) for label in ("one", "two", "three"))
            for label in ("three", "two", "one"):
                llm.release[label].set()
                assert llm.finished[label].wait(timeout=5)
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        with builder._run_scope(
            lambda stage, done, total, message: progress.append((stage, done, total, message)),
            None,
        ):
            topics = builder._extract_topics(course.id)
    finally:
        thread.join(timeout=5)

    assert not errors
    assert llm.max_active == 3
    assert llm.finish_order == ["three", "two", "one"]
    assert [topic.title for topic in topics] == [
        "Topic one",
        "Topic two",
        "Topic three",
    ]
    extract_progress = [
        (done, total) for stage, done, total, _message in progress if stage == "extract"
    ]
    assert extract_progress == [(0, 3), (1, 3), (2, 3), (3, 3)]


class GatedTopicLLM(StubLLM):
    """One topic's LLM call waits; all topics run in parallel as separate calls."""

    def __init__(self, schema_name: str, slow_topic: str, expected: int = 5) -> None:
        self.schema_name = schema_name
        self.slow_topic = slow_topic
        self.expected = expected
        self.slow_started = threading.Event()
        self.release_slow = threading.Event()
        self.all_started = threading.Event()
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        if getattr(schema, "__name__", "") != self.schema_name:
            return super().complete(**kwargs)  # type: ignore[arg-type]
        messages = kwargs.get("messages", [])
        text = "\n".join(
            str(getattr(message, "content", ""))
            for message in messages  # type: ignore[union-attr]
        )
        topic = _topic_from_prompt(text)
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            if self.active >= self.expected:
                self.all_started.set()
        try:
            if topic == self.slow_topic:
                self.slow_started.set()
                assert self.release_slow.wait(timeout=5)
            else:
                # Hold fast calls until the whole wave is in flight so peak
                # concurrency is deterministic instead of sleep-dependent.
                assert self.all_started.wait(timeout=5)
            return super().complete(**kwargs)  # type: ignore[arg-type]
        finally:
            with self._lock:
                self.active -= 1


def test_note_calls_are_per_topic_and_fast_topics_commit_while_one_waits(
    db: Database,
) -> None:
    """Five topics make five calls; four notes persist while the slow call waits."""
    course_id = _course_with_topics(db, 5)
    llm = GatedTopicLLM("NotesSchema", "Topic 0")
    builder = make_builder(db, llm)
    progress: list[tuple[str, int, int, str]] = []
    four_committed = threading.Event()
    errors: list[BaseException] = []

    def on_progress(stage: str, done: int, total: int, message: str) -> None:
        progress.append((stage, done, total, message))
        if stage == "notes" and done == 4:
            four_committed.set()

    def controller() -> None:
        try:
            assert llm.slow_started.wait(timeout=5)
            assert four_committed.wait(timeout=5)
            assert len(NotesRepository(db).list_for_course(course_id)) == 4
            llm.release_slow.set()
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)
            llm.release_slow.set()

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        with builder._run_scope(on_progress, None):
            count = builder._generate_notes(course_id, set())
    finally:
        thread.join(timeout=5)

    assert not errors
    assert count == 5
    assert llm.max_active == 5
    assert len(NotesRepository(db).list_for_course(course_id)) == 5
    assert progress[-1][3] == "Writing notes (5/5)"


def test_quiz_calls_are_per_topic_and_commit_as_each_finishes(db: Database) -> None:
    """Five quiz topics make five parallel calls; fast topics write before the slow one."""
    course_id = _course_with_topics(db, 5)
    for topic in TopicRepository(db).course_topics(course_id):
        NotesRepository(db).upsert(
            Note(
                topic_id=topic.id,
                summary=f"{topic.title} summary.",
                key_points=(),
                diagram=None,
                gaps={},
                timestamps=(),
                prompt_version=PROMPT_VERSION,
                sections=(NoteSection(topic.title, f"Lesson text for {topic.title}."),),
            )
        )
    llm = GatedTopicLLM("QuizSchema", "Topic 0")
    builder = make_builder(db, llm)
    progress: list[tuple[str, int, int, str]] = []
    four_committed = threading.Event()
    errors: list[BaseException] = []

    def on_progress(stage: str, done: int, total: int, message: str) -> None:
        progress.append((stage, done, total, message))
        if stage == "quiz" and done == 4:
            four_committed.set()

    def controller() -> None:
        try:
            assert llm.slow_started.wait(timeout=5)
            assert four_committed.wait(timeout=5)
            questions = QuestionRepository(db).list_for_course(course_id)
            assert len({q.topic_id for q in questions}) == 4
            llm.release_slow.set()
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)
            llm.release_slow.set()

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        with builder._run_scope(on_progress, None):
            count = builder._generate_quiz(course_id, set())
    finally:
        thread.join(timeout=5)

    assert not errors
    assert count > 0
    assert llm.max_active == 5
    assert len({q.topic_id for q in QuestionRepository(db).list_for_course(course_id)}) == 5
    assert progress[-1][3].startswith("Writing quiz questions (5/5)")
