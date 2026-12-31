"""A backup must restore everything the learner added to a course."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment
from course_generator.exporter import dump_course, import_course
from course_generator.storage.db import Database
from course_generator.storage.repos.annotations import HighlightRepository, StickyNoteRepository
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.integration.test_build import BuildLLM, add_source, make_builder


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def _count(db: Database, sql: str, *params: object) -> int:
    """First column of a one-row count query."""
    row = db.query_one(sql, params)
    assert row is not None
    return int(row[0])


def test_learner_data_survives_backup_and_import(db: Database) -> None:
    """Highlights, notes, ticks, cards, ratings, marks and settings come back."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    make_builder(db, BuildLLM()).build(course.id)
    topics = TopicRepository(db)
    topic_id = topics.course_topics(course.id)[0].id
    questions = QuestionRepository(db)
    question_id = questions.list_for_course(course.id)[0].id
    HighlightRepository(db).create(course.id, topic_id, "moves values")
    StickyNoteRepository(db).create(course.id, topic_id, "moves values", "remember this")
    topics.save_personal_note(course.id, topic_id, "my own words")
    topics.set_completed(course.id, topic_id, True)
    questions.record_answer(question_id, False)
    questions.record_answer(question_id, True)
    db.execute("UPDATE questions SET flagged = 1 WHERE id = ?", (question_id,))
    db.execute("UPDATE notes SET edited_at = '2026-01-01' WHERE topic_id = ?", (topic_id,))
    db.execute(
        "INSERT INTO custom_flashcards (id, course_id, topic_id, front, back, created_at)"
        " VALUES ('cf_old', ?, ?, 'front', 'back', '2026-01-01')",
        (course.id, topic_id),
    )
    for card_id in ("custom:cf_old", f"question:{question_id}", f"note:{topic_id}:kp:1"):
        db.execute(
            "INSERT INTO flashcard_stats (card_id, course_id, last_rating, updated_at)"
            " VALUES (?, ?, 4, '2026-01-01')",
            (card_id, course.id),
        )
    CourseRepository(db).update_metadata(course.id, favorite=True, folder="Languages")

    snapshot = json.loads(json.dumps(dump_course(db, course.id)))
    new_course = import_course(db, snapshot)

    new_topic = topics.course_topics(new_course)[0].id
    assert new_topic != topic_id
    [highlight] = HighlightRepository(db).list_for_course(new_course)
    assert (highlight.quote, highlight.topic_id) == ("moves values", new_topic)
    [sticky] = StickyNoteRepository(db).list_for_course(new_course)
    assert (sticky.quote, sticky.note_text, sticky.topic_id) == (
        "moves values",
        "remember this",
        new_topic,
    )
    assert topics.get_personal_note(new_course, new_topic)[0] == "my own words"
    assert topics.completed_topic_ids(new_course) == {new_topic}
    assert NotesRepository(db).manual_topic_ids(new_course) == {new_topic}
    # Missed once, then answered correctly: restored as mastered, not missed.
    assert [state for state, _seen in questions.mastery_for_course(new_course).values()] == [True]
    restored = CourseRepository(db).get(new_course)
    assert (restored.favorite, restored.folder) == (True, "Languages")
    assert _count(db, "SELECT COUNT(*) FROM questions WHERE course_id = ? AND flagged", new_course)
    ratings = _count(db, "SELECT COUNT(*) FROM flashcard_stats WHERE course_id = ?", new_course)
    assert ratings == 3


def test_legacy_highlight_note_imports_as_sticky_note(db: Database) -> None:
    """Older backups storing note_text on highlights restore it as a sticky note."""
    course = CourseRepository(db).create("Legacy")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    make_builder(db, BuildLLM()).build(course.id)
    topic_id = TopicRepository(db).course_topics(course.id)[0].id
    snapshot = json.loads(json.dumps(dump_course(db, course.id)))
    snapshot["learner"]["highlights"] = [
        {
            "topic_id": topic_id,
            "section_index": 0,
            "quote": "moves values",
            "note_text": "remember this",
            "color": "yellow",
            "created_at": "2026-01-01T00:00:00+00:00",
        }
    ]
    snapshot["learner"].pop("sticky_notes", None)

    new_course = import_course(db, snapshot)

    new_topic = TopicRepository(db).course_topics(new_course)[0].id
    [sticky] = StickyNoteRepository(db).list_for_course(new_course)
    assert (sticky.quote, sticky.note_text, sticky.topic_id) == (
        "moves values",
        "remember this",
        new_topic,
    )


def test_backup_without_learner_section_still_imports(db: Database) -> None:
    """Files written before this section existed keep working."""
    course = CourseRepository(db).create("Rust")
    snapshot = dump_course(db, course.id)
    del snapshot["learner"]

    assert import_course(db, snapshot) != course.id

    snapshot["learner"] = ["wrong"]
    with pytest.raises(ValueError, match="learner"):
        import_course(db, snapshot)


def test_text_segments_keep_their_page(db: Database) -> None:
    """Page positions of non-PDF text are restored as pages, not seconds."""
    course = CourseRepository(db).create("Notes")
    source = SourceRepository(db).add(course.id, SourceKind.TEXT_FILE, "notes.md", "upload:x")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_page",
                source_id=source.id,
                kind=SegmentKind.TEXT,
                text="Plain text on page three.",
                locator=Locator(page_start=3, page_end=3),
            )
        ],
    )

    new_course = import_course(db, dump_course(db, course.id))

    [new_source] = SourceRepository(db).list(new_course)
    [segment] = SegmentRepository(db).list(new_source.id)
    assert segment.locator.page_start == 3
