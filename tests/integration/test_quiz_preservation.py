"""Regenerating a quiz keeps answered questions and never empties the bank."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.llm.schemas import BatchQuizSchema, QuizSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, QuestionRepository
from tests.integration.test_build import BuildLLM, add_source, make_builder


class NoQuizLLM(BuildLLM):
    """Writes notes normally but never returns a usable question."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is QuizSchema:
            return QuizSchema(questions=[])
        if kwargs.get("schema") is BatchQuizSchema:
            return BatchQuizSchema(topics=[])
        return super().complete(**kwargs)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def _built_course(db: Database) -> str:
    """Create and build a one-video course; returns its id."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    make_builder(db, BuildLLM()).build(course.id)
    return course.id


def test_regenerate_keeps_answered_questions(db: Database) -> None:
    """Answers given before Regenerate still count afterwards."""
    course_id = _built_course(db)
    questions = QuestionRepository(db)
    answered = questions.list_for_course(course_id)[0]
    questions.record_answer(answered.id, True)

    make_builder(db, BuildLLM()).regenerate(course_id)

    assert questions.mastery_for_course(course_id)[answered.id] == (True, 1)


def test_regenerate_without_new_questions_keeps_the_old_bank(db: Database) -> None:
    """An empty model answer leaves the previous quiz in place."""
    course_id = _built_course(db)
    questions = QuestionRepository(db)
    before = {question.id for question in questions.list_for_course(course_id)}
    assert before

    make_builder(db, NoQuizLLM()).regenerate(course_id)

    assert {question.id for question in questions.list_for_course(course_id)} == before
