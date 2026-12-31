"""Builds reject corrupted notes per topic while valid siblings still commit."""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import TypeVar, cast

import pytest
from pydantic import BaseModel

from course_generator.domain.enums import SourceKind
from course_generator.domain.models import Subtopic
from course_generator.llm.schemas import (
    NoteSectionSchema,
    NotesSchema,
    QuizSchema,
)
from course_generator.ports.llm import Message
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    TopicRepository,
)
from tests.integration.test_build import add_source, make_builder
from tests.support.stub_llm import StubLLM

T = TypeVar("T", bound=BaseModel)


class FailingTopicNotesLLM(StubLLM):
    """Stub that emits corrupted notes for one selected topic title."""

    def __init__(self, bad_title: str, *, fail_enabled: bool = True) -> None:
        self.bad_title = bad_title
        self.fail_enabled = fail_enabled
        self.note_calls: dict[str, int] = {}
        self.quiz_topics: list[str] = []

    @staticmethod
    def _topic_from_prompt(messages: Sequence[Message]) -> str:
        text = "\n".join(message.content for message in messages)
        match = re.search(r"^TOPIC: (.+)$", text, re.MULTILINE)
        return match.group(1).strip() if match else ""

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        topic = self._topic_from_prompt(messages)
        if schema is NotesSchema:
            self.note_calls[topic] = self.note_calls.get(topic, 0) + 1
            if self.fail_enabled and topic == self.bad_title:
                corrupted = NotesSchema(
                    summary="PLACEHOLDER_SUMMARY_WILL_BE_REPLACED",
                    key_points=[],
                    sections=[
                        NoteSectionSchema(
                            heading="Overview",
                            body="key_pointsshuffleuFFFDmentioned_placeholder_never",
                        )
                    ],
                )
                return cast(T, corrupted)
        if schema is QuizSchema:
            self.quiz_topics.append(topic)
        return super().complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def _course_with_topics(db: Database, items: list[tuple[str, str]]) -> tuple[str, list[str]]:
    """Seed a course with topics that already have subtopics and evidence."""
    course = CourseRepository(db).create("Rust")
    source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    topics = TopicRepository(db)
    ids: list[str] = []
    for title, subtopic in items:
        topic_id = topics.create_topic(course.id, title, "Summary text here.")
        topics.replace_subtopics(
            topic_id,
            [Subtopic(text=subtopic, covered_by=(source_id,), refs=())],
        )
        ids.append(topic_id)
    return course.id, ids


def test_failed_topic_validation_keeps_sibling_and_surfaces_reason(db: Database) -> None:
    """One corrupted topic fails after retries; a valid sibling still saves."""
    course_id, topic_ids = _course_with_topics(
        db,
        [
            ("Good Topic", "Ownership moves values between scopes."),
            ("Bad Topic", "Borrowing shares access without copying."),
        ],
    )
    good_id, bad_id = topic_ids
    llm = FailingTopicNotesLLM("Bad Topic")

    report = make_builder(db, llm).regenerate(course_id)

    assert report.notes == 1
    assert report.questions > 0
    assert llm.note_calls == {"Good Topic": 1, "Bad Topic": 3}
    assert report.failures
    assert "Bad Topic" in report.failures[0]
    assert "placeholder" in report.failures[0].lower()

    notes = NotesRepository(db).list_for_course(course_id)
    assert set(notes) == {good_id}
    assert NotesRepository(db).get(bad_id) is None

    questions = QuestionRepository(db).list_for_course(course_id)
    assert questions and {question.topic_id for question in questions} == {good_id}
    assert llm.quiz_topics == ["Good Topic"]

    topics = TopicRepository(db)
    assert topics.pending_topic_ids(course_id, "notes") == {bad_id}
    assert topics.pending_topic_ids(course_id, "quiz") == {bad_id}


def test_failed_regeneration_retains_last_good_note_and_quiz(db: Database) -> None:
    """Existing notes/questions survive failed validation and remain retryable."""
    course_id, [topic_id] = _course_with_topics(
        db, [("Bad Topic", "Borrowing shares access without copying.")]
    )
    llm = FailingTopicNotesLLM("Bad Topic", fail_enabled=False)
    builder = make_builder(db, llm)

    first = builder.regenerate(course_id)
    assert first.failures == ()
    old_note = NotesRepository(db).get(topic_id)
    old_questions = QuestionRepository(db).list_for_course(course_id)
    assert old_note is not None and old_questions

    llm.fail_enabled = True
    llm.note_calls.clear()
    llm.quiz_topics.clear()

    second = builder.regenerate(course_id)

    assert second.notes == 0
    assert second.failures
    assert "Bad Topic" in second.failures[0]
    assert llm.note_calls == {"Bad Topic": 3}
    assert llm.quiz_topics == []
    kept_note = NotesRepository(db).get(topic_id)
    assert kept_note == old_note
    kept_questions = QuestionRepository(db).list_for_course(course_id)
    assert [question.id for question in kept_questions] == [q.id for q in old_questions]

    topics = TopicRepository(db)
    assert topics.pending_topic_ids(course_id, "notes") == {topic_id}
    assert topics.pending_topic_ids(course_id, "quiz") == {topic_id}
