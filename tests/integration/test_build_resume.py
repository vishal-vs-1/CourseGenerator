"""An interrupted build resumes and never touches finished topics or mastery."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import ContentTopicsSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SourceRepository,
    TopicRepository,
)
from tests.integration.test_build import BuildLLM, add_source, make_builder


class SwitchLLM(BuildLLM):
    """Works like BuildLLM until ``broken`` is set; counts extraction calls."""

    def __init__(self) -> None:
        self.broken = False
        self.extractions = 0

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            self.extractions += 1
        elif self.broken:
            raise RuntimeError("model stopped answering")
        return super().complete(**kwargs)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def test_failed_notes_resume_without_extracting_again(db: Database) -> None:
    """The second build only writes what the first one did not finish."""
    course = CourseRepository(db).create("Rust")
    source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    llm = SwitchLLM()
    llm.broken = True
    with pytest.raises(RuntimeError, match="stopped answering"):
        make_builder(db, llm).build(course.id)

    topics = TopicRepository(db)
    assert len(topics.course_topics(course.id)) == 1
    assert SourceRepository(db).extracted_source_ids(course.id, PROMPT_VERSION) == {source_id}
    assert len(topics.pending_topic_ids(course.id, "notes")) == 1

    llm.broken = False
    report = make_builder(db, llm).build(course.id)

    assert llm.extractions == 1
    assert report.notes == 1 and report.questions > 0
    assert topics.pending_topic_ids(course.id, "notes") == set()
    assert topics.pending_topic_ids(course.id, "quiz") == set()


def test_failed_build_keeps_answers_of_finished_topics(db: Database) -> None:
    """A later failure leaves old questions and their statistics alone."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    llm = SwitchLLM()
    make_builder(db, llm).build(course.id)
    questions = QuestionRepository(db)
    for question in questions.list_for_course(course.id):
        questions.record_answer(question.id, True)
    before = questions.mastery_for_course(course.id)
    assert before

    add_source(db, course.id, SourceKind.PDF, "Book")
    llm.broken = True
    with pytest.raises(RuntimeError):
        make_builder(db, llm).build(course.id)

    assert questions.mastery_for_course(course.id) == before


def test_crash_before_merge_leaves_the_source_unmarked(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Topics that were never stored must be extracted again next time."""
    import course_generator.courses.build as build_module

    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")

    def crash(*_args: object, **_kwargs: object) -> set[str]:
        raise RuntimeError("merge crashed")

    with monkeypatch.context() as patch:
        patch.setattr(build_module, "merge_extracted_topics", crash)
        with pytest.raises(RuntimeError, match="merge crashed"):
            make_builder(db, BuildLLM()).build(course.id)
    assert SourceRepository(db).extracted_source_ids(course.id) == set()

    make_builder(db, BuildLLM()).build(course.id)
    assert NotesRepository(db).list_for_course(course.id)
