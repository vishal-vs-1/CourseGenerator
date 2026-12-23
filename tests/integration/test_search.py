"""Unit/integration tests for FTS5 query sanitizing and global search."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Note, NoteExample, NoteSection, Segment
from course_generator.storage.db import Database
from course_generator.storage.repos.search import SearchRepository, sanitize_fts_query
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("ownership", '"ownership"'),
        ("C++", '"C++"'),
        ('"foo', '"foo"'),
        ("a-b", '"a" AND "b"'),
        ("", None),
        ('" - * ()', None),
        ("  ", None),
    ],
)
def test_sanitize_fts_query_handles_special_characters(raw: str, expected: str | None) -> None:
    """Special FTS syntax characters cannot leak into MATCH expressions."""
    assert sanitize_fts_query(raw) == expected


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "search.db")
    yield database
    database.close()


def test_triggers_index_and_search_courses_topics_notes_questions_segments(
    db: Database,
) -> None:
    """Trigger-maintained FTS index finds content across entities and filters."""
    course = CourseRepository(db).create("Rust Ownership")
    topic_id = TopicRepository(db).create_topic(
        course.id, "Borrow Checker", "Lifetimes track references."
    )
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Ownership prevents double frees with unique owners.",
            key_points=("Moves transfer ownership.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="v1",
            sections=(NoteSection("Lifetime elision", "Compiler infers lifetimes."),),
            examples=(NoteExample("Move", "let b = a;"),),
        )
    )
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "upload:book")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_search",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text="Ownership lets exactly one binding free a value.",
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    repo = SearchRepository(db)

    topic_hits = repo.search("lifetimes")
    segment_hits = repo.search("binding free")
    assert any(hit["entity_type"] == "segment" for hit in segment_hits)
    assert any(hit["entity_type"] == "note" and hit["entity_id"] for hit in topic_hits)
    assert any(hit["entity_type"] == "topic" for hit in topic_hits)
    question_like = repo.search("unique owners")
    assert any(hit["entity_type"] == "note" for hit in question_like)
    course_hits = repo.search("rust")
    assert any(hit["entity_type"] == "course" for hit in course_hits)

    # Special characters and filters never raise OperationalError.
    assert repo.search("C++") == []
    assert repo.search('"foo') == []
    filtered = repo.search_grouped("ownership", types={"course"})
    assert filtered["results"] and all(
        hit["entity_type"] == "course" for hit in filtered["results"]
    )
    assert repo.search("ownership", course_id="c_missing") == []


def test_search_api_groups_hits_and_filters_types(tmp_path: Path) -> None:
    """GET /api/search returns grouped hits and never errors on FTS syntax."""
    from fastapi.testclient import TestClient

    from course_generator.config import Settings
    from course_generator.web.app import create_app
    from tests.support.stub_llm import StubLLM

    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as client:
        course = client.post("/api/courses", json={"title": "Rust Ownership"}).json()
        db = client.app.state.db
        topic_id = TopicRepository(db).create_topic(
            course["id"], "Borrow Checker", "Lifetimes track references."
        )
        response = client.get("/api/search", params={"q": "lifetimes"})
        assert response.status_code == 200
        payload = response.json()
        assert payload["groups"]["topics"]
        assert any(hit["topic_id"] == topic_id for hit in payload["results"])

        filtered = client.get("/api/search", params={"q": "rust", "types": "course"}).json()
        assert all(hit["entity_type"] == "course" for hit in filtered["results"])
        assert client.get("/api/search", params={"q": '" - C++'}).json()["results"] == []


def test_search_index_updates_on_topic_rename_and_delete(db: Database) -> None:
    """Update/delete triggers keep the index in sync."""
    course = CourseRepository(db).create("Sync Course")
    topic_id = TopicRepository(db).create_topic(course.id, "Old Title", "Alpha body")
    repo = SearchRepository(db)
    assert repo.search("Alpha")
    TopicRepository(db).update_topic(topic_id, "New Title", "Beta body")
    assert repo.search("Alpha") == []
    assert any(hit["entity_id"] == topic_id for hit in repo.search("Beta"))
    CourseRepository(db).delete(course.id)
    assert repo.search("Beta") == []
    assert repo.rebuild() == 0


def test_search_lookup_tracks_index_and_bulk_delete_is_fast(db: Database) -> None:
    """FTS delete uses the rowid lookup so deleting many segments stays fast."""
    import time

    course = CourseRepository(db).create("Delete Performance")
    source = SourceRepository(db).add(
        course.id,
        SourceKind.YOUTUBE_VIDEO,
        "Video",
        "https://www.youtube.com/watch?v=deleteperf",
    )
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_delete_{i}",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=f"obsolete performance token {i}",
                locator=Locator(start_s=i, end_s=i + 1),
            )
            for i in range(400)
        ],
    )
    repo = SearchRepository(db)
    assert repo.search("obsolete performance")
    size = db.query_one("SELECT COUNT(*) AS n FROM search_index")
    lookup = db.query_one("SELECT COUNT(*) AS n FROM search_index_lookup")
    assert size and lookup and lookup["n"] == size["n"]

    started = time.perf_counter()
    CourseRepository(db).delete(course.id)
    elapsed = time.perf_counter() - started
    assert repo.search("obsolete performance") == []
    assert db.query_one("SELECT COUNT(*) AS n FROM search_index")["n"] == 0
    assert db.query_one("SELECT COUNT(*) AS n FROM search_index_lookup")["n"] == 0
    # The old trigger scanned the entire FTS table once per deleted segment
    # (~30 ms each); the indexed lookup keeps 400 cascades well under this cap.
    assert elapsed < 3.0
