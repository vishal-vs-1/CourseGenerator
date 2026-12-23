"""Integration tests for highlight annotations and chat persistence."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.quiz.scheduler import ReviewRating
from course_generator.storage.db import Database
from course_generator.storage.repos.annotations import ChatRepository, HighlightRepository
from course_generator.storage.repos.bookmarks import BookmarkRepository
from course_generator.storage.repos.flashcards import FlashcardRepository
from course_generator.storage.repos.playlists import PlaylistRepository
from course_generator.storage.repositories import CourseRepository, TopicRepository


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "annotations.db")
    yield database
    database.close()


def test_highlight_crud_and_course_filter(db: Database) -> None:
    """Highlights can be created, listed, updated, and deleted per course/topic."""
    course = CourseRepository(db).create("Annotated")
    topic = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    repo = HighlightRepository(db)
    created = repo.create(
        course.id,
        topic,
        "Ownership prevents double frees.",
        section_index=2,
        note_text="Remember this.",
    )
    assert created.color == "yellow"
    assert repo.list_for_course(course.id) == [created]
    assert repo.list_for_course(course.id, topic_id=topic) == [created]
    assert repo.list_for_course("c_other") == []

    updated = repo.update(created.id, note_text="Updated note", color="green")
    assert updated.note_text == "Updated note"
    assert updated.color == "green"
    repo.delete(created.id)
    assert repo.list_for_course(course.id) == []
    with pytest.raises(LookupError):
        repo.get(created.id)


def test_highlight_rejects_empty_quote(db: Database) -> None:
    """Blank quote text is rejected."""
    course = CourseRepository(db).create("Annotated")
    topic = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    with pytest.raises(ValueError, match="quote"):
        HighlightRepository(db).create(course.id, topic, "   ")


def test_chat_thread_and_messages_round_trip(db: Database) -> None:
    """Chat threads persist messages with JSON citations."""
    course = CourseRepository(db).create("Chat course")
    repo = ChatRepository(db)
    thread = repo.create_thread(course.id, "Explain ownership")
    message = repo.add_message(
        thread["id"],
        "user",
        "What is ownership?",
    )
    reply = repo.add_message(
        thread["id"],
        "assistant",
        "Ownership ties values to one owner.",
        citations=[{"source_id": "s1", "ts": "1:00"}],
    )
    assert message["role"] == "user"
    assert reply["citations"] == [{"source_id": "s1", "ts": "1:00"}]
    assert repo.list_threads(course.id)[0]["id"] == thread["id"]
    messages = repo.list_messages(thread["id"])
    assert [m["content"] for m in messages] == [
        "What is ownership?",
        "Ownership ties values to one owner.",
    ]
    with pytest.raises(LookupError):
        repo.add_message("chat_missing", "user", "hi")


def test_deleting_course_cascades_new_phase4_tables(db: Database) -> None:
    """Course deletion clears highlights, chat, bookmarks, flashcards, and playlists."""
    courses = CourseRepository(db)
    course = courses.create("Cascade")
    topic = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    HighlightRepository(db).create(course.id, topic, "Quote")
    chat = ChatRepository(db)
    thread = chat.create_thread(course.id, "Chat")
    chat.add_message(thread["id"], "user", "Question?")
    BookmarkRepository(db).add(course.id, topic)
    FlashcardRepository(db).rate(course.id, "question:q1", ReviewRating.GOOD)
    PlaylistRepository(db).upsert(course.id, "https://www.youtube.com/playlist?list=PL1")

    courses.delete(course.id)

    for table in (
        "highlights",
        "chat_threads",
        "chat_messages",
        "bookmarks",
        "flashcard_stats",
        "source_playlists",
    ):
        row = db.query_one(f"SELECT COUNT(*) AS n FROM {table}")
        assert row["n"] == 0, table
