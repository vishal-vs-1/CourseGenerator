"""Integration tests for highlight annotations and chat persistence."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.quiz.scheduler import ReviewRating
from course_generator.storage.db import Database
from course_generator.storage.repos.annotations import (
    ChatRepository,
    HighlightRepository,
    StickyNoteRepository,
)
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
    )
    assert created.color == "yellow"
    assert repo.list_for_course(course.id) == [created]
    assert repo.list_for_course(course.id, topic_id=topic) == [created]
    assert repo.list_for_course("c_other") == []

    updated = repo.update(created.id, color="green")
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


def test_highlight_create_recolors_exact_match_without_duplicate(db: Database) -> None:
    """Re-highlighting the same quote updates its color in place."""
    course = CourseRepository(db).create("Annotated")
    topic = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    repo = HighlightRepository(db)
    original = repo.create(course.id, topic, "Alpha beta gamma delta epsilon", color="yellow")
    updated = repo.create(course.id, topic, "  Alpha beta gamma delta epsilon  ", color="green")
    assert updated.id == original.id
    assert updated.color == "green"
    assert repo.list_for_course(course.id, topic_id=topic) == [updated]


def test_highlight_create_replaces_overlapping_quotes(db: Database) -> None:
    """New highlights trim/delete overlapping ranges instead of layering rows."""
    course = CourseRepository(db).create("Annotated")
    repo = HighlightRepository(db)

    contained_topic = TopicRepository(db).create_topic(course.id, "Contained", "Summary")
    original = repo.create(
        course.id, contained_topic, "Alpha beta gamma delta epsilon", color="yellow"
    )
    inner = repo.create(course.id, contained_topic, "beta gamma delta", color="purple")
    contained = {
        item.quote: item for item in repo.list_for_course(course.id, topic_id=contained_topic)
    }
    assert set(contained) == {"Alpha", "epsilon", "beta gamma delta"}
    assert contained["Alpha"].id == original.id
    assert contained["Alpha"].color == "yellow"
    assert contained["epsilon"].color == "yellow"
    assert contained["beta gamma delta"].id == inner.id
    assert contained["beta gamma delta"].color == "purple"

    partial_topic = TopicRepository(db).create_topic(course.id, "Partial", "Summary")
    partial_old = repo.create(
        course.id, partial_topic, "Alpha beta gamma delta epsilon", color="yellow"
    )
    partial_new = repo.create(
        course.id, partial_topic, "delta epsilon zeta eta theta", color="blue"
    )
    partial = {item.quote: item for item in repo.list_for_course(course.id, topic_id=partial_topic)}
    assert set(partial) == {"Alpha beta gamma", "delta epsilon zeta eta theta"}
    assert partial["Alpha beta gamma"].id == partial_old.id
    assert partial["Alpha beta gamma"].color == "yellow"
    assert partial["delta epsilon zeta eta theta"].id == partial_new.id
    assert partial["delta epsilon zeta eta theta"].color == "blue"

    covered_topic = TopicRepository(db).create_topic(course.id, "Covered", "Summary")
    repo.create(course.id, covered_topic, "alpha beta gamma", color="yellow")
    covering = repo.create(course.id, covered_topic, "xx alpha beta gamma yy", color="pink")
    assert repo.list_for_course(course.id, topic_id=covered_topic) == [covering]

    tiny_topic = TopicRepository(db).create_topic(course.id, "Tiny", "Summary")
    repo.create(course.id, tiny_topic, "x beta gamma", color="yellow")
    replacement = repo.create(course.id, tiny_topic, "beta gamma", color="green")
    assert repo.list_for_course(course.id, topic_id=tiny_topic) == [replacement]

    section_topic = TopicRepository(db).create_topic(course.id, "Sections", "Summary")
    section_zero = repo.create(
        course.id, section_topic, "same text", section_index=0, color="yellow"
    )
    section_one = repo.create(course.id, section_topic, "same text", section_index=1, color="pink")
    assert {item.id for item in repo.list_for_course(course.id, topic_id=section_topic)} == {
        section_zero.id,
        section_one.id,
    }


def test_highlight_remove_erases_range_and_splits_remaining_text(db: Database) -> None:
    """Removing a selection clears/trims/splits highlights without adding new rows."""
    course = CourseRepository(db).create("Annotated")
    repo = HighlightRepository(db)

    split_topic = TopicRepository(db).create_topic(course.id, "Split", "Summary")
    original = repo.create(course.id, split_topic, "Alpha beta gamma delta epsilon", color="green")
    assert repo.remove(course.id, split_topic, "beta gamma delta") == 1
    split_rows = {
        item.quote: item for item in repo.list_for_course(course.id, topic_id=split_topic)
    }
    assert set(split_rows) == {"Alpha", "epsilon"}
    assert split_rows["Alpha"].id == original.id
    assert split_rows["Alpha"].color == "green"
    assert split_rows["epsilon"].color == "green"

    partial_topic = TopicRepository(db).create_topic(course.id, "Partial", "Summary")
    partial_old = repo.create(
        course.id, partial_topic, "Alpha beta gamma delta epsilon", color="blue"
    )
    assert repo.remove(course.id, partial_topic, "delta epsilon zeta eta theta") == 1
    partial_rows = repo.list_for_course(course.id, topic_id=partial_topic)
    assert [item.quote for item in partial_rows] == ["Alpha beta gamma"]
    assert partial_rows[0].id == partial_old.id
    assert partial_rows[0].color == "blue"
    assert repo.remove(course.id, partial_topic, "Alpha beta gamma") == 1
    assert repo.list_for_course(course.id, topic_id=partial_topic) == []

    covered_topic = TopicRepository(db).create_topic(course.id, "Covered", "Summary")
    repo.create(course.id, covered_topic, "alpha beta gamma", color="pink")
    assert repo.remove(course.id, covered_topic, "xx alpha beta gamma yy") == 1
    assert repo.list_for_course(course.id, topic_id=covered_topic) == []

    tiny_topic = TopicRepository(db).create_topic(course.id, "Tiny", "Summary")
    repo.create(course.id, tiny_topic, "x beta gamma", color="yellow")
    assert repo.remove(course.id, tiny_topic, "beta gamma") == 1
    assert repo.list_for_course(course.id, topic_id=tiny_topic) == []

    short_topic = TopicRepository(db).create_topic(course.id, "ShortOverlap", "Summary")
    short_highlight = repo.create(course.id, short_topic, "Alpha beta gamma", color="yellow")
    # Untargeted removal keeps the conservative overlap floor.
    assert repo.remove(course.id, short_topic, "gamma delta") == 0
    # DOM-targeted removal trims even a short edge overlap across sections.
    assert (
        repo.remove(
            course.id,
            short_topic,
            "gamma delta",
            section_index=1,
            highlight_ids=[short_highlight.id],
        )
        == 1
    )
    short_rows = repo.list_for_course(course.id, topic_id=short_topic)
    assert [item.quote for item in short_rows] == ["Alpha beta"]
    assert short_rows[0].section_index == 0
    assert repo.remove(course.id, short_topic, "Alpha beta", highlight_ids=[]) == 0
    assert [item.quote for item in repo.list_for_course(course.id, topic_id=short_topic)] == [
        "Alpha beta"
    ]

    false_positive_topic = TopicRepository(db).create_topic(course.id, "NoFalsePositive", "Summary")
    repo.create(course.id, false_positive_topic, "epsilon", color="yellow")
    assert repo.remove(course.id, false_positive_topic, "not highlighted") == 0
    assert [
        item.quote for item in repo.list_for_course(course.id, topic_id=false_positive_topic)
    ] == ["epsilon"]

    section_topic = TopicRepository(db).create_topic(course.id, "Sections", "Summary")
    section_zero = repo.create(
        course.id, section_topic, "same highlighted text", section_index=0, color="yellow"
    )
    section_one = repo.create(
        course.id, section_topic, "same highlighted text", section_index=1, color="pink"
    )
    assert repo.remove(course.id, section_topic, "highlighted text", section_index=0) == 1
    remaining_sections = repo.list_for_course(course.id, topic_id=section_topic)
    assert {item.id for item in remaining_sections} == {section_zero.id, section_one.id}
    assert next(item for item in remaining_sections if item.id == section_zero.id).quote == ("same")
    assert next(item for item in remaining_sections if item.id == section_one.id).quote == (
        "same highlighted text"
    )

    assert repo.remove(course.id, tiny_topic, "not present") == 0
    with pytest.raises(ValueError, match="quote"):
        repo.remove(course.id, tiny_topic, "   ")


def test_sticky_note_crud_and_validation(db: Database) -> None:
    """Sticky notes are separate from highlights and support editing/deleting."""
    course = CourseRepository(db).create("Annotated")
    topic = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    repo = StickyNoteRepository(db)
    created = repo.create(
        course.id,
        topic,
        "Ownership prevents double frees.",
        "  Remember this.  ",
        section_index=2,
    )
    assert created.note_text == "Remember this."
    assert repo.list_for_course(course.id) == [created]
    assert repo.list_for_course(course.id, topic_id=topic) == [created]
    updated = repo.update(created.id, note_text="Updated note")
    assert updated.note_text == "Updated note"
    assert updated.updated_at >= created.updated_at
    repo.delete(created.id)
    assert repo.list_for_course(course.id) == []
    with pytest.raises(LookupError):
        repo.get(created.id)
    with pytest.raises(ValueError, match="quote"):
        repo.create(course.id, topic, "   ", "note")
    with pytest.raises(ValueError, match="text"):
        repo.create(course.id, topic, "quote", "   ")
    existing = repo.create(course.id, topic, "quote", "note")
    with pytest.raises(ValueError, match="text"):
        repo.update(existing.id, note_text="  ")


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
    StickyNoteRepository(db).create(course.id, topic, "Quote", "Sticky note")
    chat = ChatRepository(db)
    thread = chat.create_thread(course.id, "Chat")
    chat.add_message(thread["id"], "user", "Question?")
    BookmarkRepository(db).add(course.id, topic)
    FlashcardRepository(db).rate(course.id, "question:q1", ReviewRating.GOOD)
    PlaylistRepository(db).upsert(course.id, "https://www.youtube.com/playlist?list=PL1")

    courses.delete(course.id)

    for table in (
        "highlights",
        "sticky_notes",
        "chat_threads",
        "chat_messages",
        "bookmarks",
        "flashcard_stats",
        "source_playlists",
    ):
        row = db.query_one(f"SELECT COUNT(*) AS n FROM {table}")
        assert row["n"] == 0, table
