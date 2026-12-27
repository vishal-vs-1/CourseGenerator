"""Ordered parallelism for extraction, notes, and quiz build calls.

Each test makes a later chunk/batch finish before an earlier one and verifies
that visible results, progress, and persistence still commit in input order.
"""

from __future__ import annotations

import re
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment, Subtopic
from course_generator.llm.schemas import (
    BatchNotesSchema,
    BatchQuizSchema,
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


class GatedNotesBatchLLM(StubLLM):
    """Batch notes calls wait so the later batch finishes first."""

    def __init__(self) -> None:
        self.started = {"first": threading.Event(), "second": threading.Event()}
        self.release_first = threading.Event()
        self.finished = {"first": threading.Event(), "second": threading.Event()}
        self.finish_order: list[str] = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is BatchNotesSchema:
            messages = kwargs.get("messages", [])
            text = "\n".join(
                str(getattr(message, "content", ""))
                for message in messages  # type: ignore[union-attr]
            )
            batch = "first" if "Topic 0" in text else "second"
            aliases = re.findall(r"TOPIC (T\d+):", text)
            with self._lock:
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            self.started[batch].set()
            try:
                if batch == "first":
                    assert self.release_first.wait(timeout=5)
                return BatchNotesSchema.model_validate(
                    {
                        "notes": [
                            {
                                "topic_id": alias,
                                "summary": f"Summary {alias}.",
                                "sections": [{"heading": "Overview", "body": "Body."}],
                                "examples": [{"title": "Example", "body": "Example body."}],
                            }
                            for alias in aliases
                        ]
                    }
                )
            finally:
                with self._lock:
                    self.active -= 1
                    self.finish_order.append(batch)
                self.finished[batch].set()
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_note_batches_finish_out_of_order_but_commit_in_topic_order(db: Database) -> None:
    """The fast second note batch waits for the first batch before committing."""
    course_id = _course_with_topics(db, 5)
    llm = GatedNotesBatchLLM()
    builder = make_builder(db, llm)
    progress: list[tuple[str, int, int, str]] = []
    errors: list[BaseException] = []

    def controller() -> None:
        try:
            assert llm.started["first"].wait(timeout=5)
            assert llm.started["second"].wait(timeout=5)
            assert llm.finished["second"].wait(timeout=5)
            llm.release_first.set()
            assert llm.finished["first"].wait(timeout=5)
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        with builder._run_scope(
            lambda stage, done, total, message: progress.append((stage, done, total, message)),
            None,
        ):
            count = builder._generate_notes(course_id, set())
    finally:
        thread.join(timeout=5)

    assert not errors
    assert llm.max_active == 2
    assert llm.finish_order == ["second", "first"]
    assert count == 5
    notes_messages = [message for stage, _done, _total, message in progress if stage == "notes"]
    assert notes_messages == [
        "Writing notes (0/5)",
        "Writing notes (4/5)",
        "Writing notes (5/5)",
    ]
    assert len(NotesRepository(db).list_for_course(course_id)) == 5


class GatedQuizBatchLLM(StubLLM):
    """Batch quiz calls wait so the later batch finishes first."""

    def __init__(self) -> None:
        self.started = {"first": threading.Event(), "second": threading.Event()}
        self.release_first = threading.Event()
        self.finished = {"first": threading.Event(), "second": threading.Event()}
        self.finish_order: list[str] = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is BatchQuizSchema:
            messages = kwargs.get("messages", [])
            text = "\n".join(
                str(getattr(message, "content", ""))
                for message in messages  # type: ignore[union-attr]
            )
            labels = dict(re.findall(r"TOPIC (T\d+): (Topic \d+)", text))
            batch = "second" if "Topic 10" in labels.values() else "first"
            with self._lock:
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            self.started[batch].set()
            try:
                if batch == "first":
                    assert self.release_first.wait(timeout=5)
                return BatchQuizSchema.model_validate(
                    {
                        "topics": [
                            {
                                "topic_id": alias,
                                "questions": [
                                    {
                                        "type": "mcq",
                                        "prompt": f"Question about {title}?",
                                        "options": [f"{title} answer", "Other option"],
                                        "answer": f"{title} answer",
                                        "explanation": f"Because {title}.",
                                    }
                                ],
                            }
                            for alias, title in labels.items()
                        ]
                    }
                )
            finally:
                with self._lock:
                    self.active -= 1
                    self.finish_order.append(batch)
                self.finished[batch].set()
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_quiz_batches_finish_out_of_order_but_commit_in_topic_order(db: Database) -> None:
    """The fast second quiz batch waits for the first batch before writing questions."""
    course_id = _course_with_topics(db, 11)
    llm = GatedQuizBatchLLM()
    builder = make_builder(db, llm)
    progress: list[tuple[str, int, int, str]] = []
    errors: list[BaseException] = []

    def controller() -> None:
        try:
            assert llm.started["first"].wait(timeout=5)
            assert llm.started["second"].wait(timeout=5)
            assert llm.finished["second"].wait(timeout=5)
            llm.release_first.set()
            assert llm.finished["first"].wait(timeout=5)
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        with builder._run_scope(
            lambda stage, done, total, message: progress.append((stage, done, total, message)),
            None,
        ):
            count = builder._generate_quiz(course_id, set())
    finally:
        thread.join(timeout=5)

    assert not errors
    assert llm.max_active == 2
    assert llm.finish_order == ["second", "first"]
    quiz_messages = [message for stage, _done, _total, message in progress if stage == "quiz"]
    assert quiz_messages == [
        "Writing quiz questions (0/11)",
        "Writing quiz questions (10/11)",
        "Writing quiz questions (11/11)",
    ]
    assert count == 11
    assert len(QuestionRepository(db).list_for_course(course_id)) == 11
