"""Integration tests for merge preview, safe merge modes, undo, and session-safe deletes."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    Locator,
    Note,
    NoteSection,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repos.curation import CurationRepository
from course_generator.storage.repositories import (
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SessionRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Build an isolated app with a temporary SQLite database and stub LLM."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "merge_v2.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _seed_merge_pair(client: TestClient) -> dict[str, Any]:
    """Create two rich topics with notes, questions, and learner history."""
    course_id = client.post("/api/courses", json={"title": "Merge safety"}).json()["id"]
    db = client.app.state.db
    source = SourceRepository(db).add(course_id, SourceKind.PDF, "Book", "upload:merge-v2")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_merge_1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text="Classes group state. Objects are instances of classes.",
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    topics = TopicRepository(db)
    target = topics.create_topic(course_id, "Classes", "Target topic summary.")
    source_topic = topics.create_topic(course_id, "Objects", "Source topic summary.")
    ref = SourceCitation(
        source_id=source.id, kind=SourceKind.PDF, page=1, excerpt="Classes group state."
    )
    topics.replace_subtopics(
        target,
        [
            Subtopic(text="Shared", covered_by=(source.id,), refs=(ref,)),
            Subtopic(text="Target only", covered_by=(), refs=()),
        ],
    )
    topics.replace_subtopics(
        source_topic,
        [
            Subtopic(text="Shared", covered_by=(source.id,), refs=()),
            Subtopic(text="Source only", covered_by=(), refs=()),
        ],
    )

    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{target}/note",
            json={
                "summary": "Target lesson summary.",
                "key_points": ["Target point"],
                "sections": [
                    {"heading": "Target heading", "body": "Target body"},
                    {"heading": "Shared heading", "body": "Same body"},
                ],
                "examples": [{"title": "Target example", "body": "let a = 1;"}],
            },
        ).status_code
        == 200
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{source_topic}/note",
            json={
                "summary": "Source lesson summary.",
                "key_points": ["Source point", "Target point"],
                "sections": [
                    {"heading": "Source heading", "body": "Source body"},
                    {"heading": "Shared heading", "body": "Same body"},
                ],
                "examples": [{"title": "Source example", "body": "fn f() {}"}],
            },
        ).status_code
        == 200
    )

    questions = [
        Question(
            id="q_merge_src_1",
            course_id=course_id,
            topic_id=source_topic,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Source question one?",
            options=("a", "b"),
            answer="a",
            explanation="",
            difficulty=2,
            source_ref=None,
        ),
        Question(
            id="q_merge_src_2",
            course_id=course_id,
            topic_id=source_topic,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Source question two?",
            options=("a", "b"),
            answer="b",
            explanation="",
            difficulty=2,
            source_ref=None,
        ),
        Question(
            id="q_merge_tgt_1",
            course_id=course_id,
            topic_id=target,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Target question?",
            options=("a", "b"),
            answer="a",
            explanation="",
            difficulty=2,
            source_ref=None,
        ),
    ]
    QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    QuestionRepository(db).record_answer("q_merge_src_1", True)

    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{target}/personal-note",
            json={"content": "Target personal."},
        ).status_code
        == 200
    )
    assert (
        client.put(
            f"/api/courses/{course_id}/topics/{source_topic}/personal-note",
            json={"content": "Source personal."},
        ).status_code
        == 200
    )
    for topic_id in (target, source_topic):
        assert client.post(f"/api/courses/{course_id}/topics/{topic_id}/view").status_code == 200
        assert (
            client.put(
                f"/api/courses/{course_id}/topics/{topic_id}/read",
                json={"completed": True},
            ).status_code
            == 200
        )
    db.execute(
        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ? WHERE topic_id = ?",
        ("2026-01-01T00:00:00+00:00", "2026-01-04T00:00:00+00:00", target),
    )
    db.execute(
        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ? WHERE topic_id = ?",
        ("2026-01-02T00:00:00+00:00", "2026-01-09T00:00:00+00:00", source_topic),
    )
    db.execute(
        "UPDATE topic_completions SET completed_at = ? WHERE topic_id = ?",
        ("2026-01-06T00:00:00+00:00", target),
    )
    db.execute(
        "UPDATE topic_completions SET completed_at = ? WHERE topic_id = ?",
        ("2026-01-03T00:00:00+00:00", source_topic),
    )

    source_highlight = client.post(
        f"/api/courses/{course_id}/highlights",
        json={"topic_id": source_topic, "quote": "Source quote"},
    ).json()["highlight"]["id"]
    target_highlight = client.post(
        f"/api/courses/{course_id}/highlights",
        json={"topic_id": target, "quote": "Target quote"},
    ).json()["highlight"]["id"]
    source_sticky = client.post(
        f"/api/courses/{course_id}/sticky-notes",
        json={"topic_id": source_topic, "quote": "Source quote", "note_text": "Source note"},
    ).json()["sticky_note"]["id"]
    target_sticky = client.post(
        f"/api/courses/{course_id}/sticky-notes",
        json={"topic_id": target, "quote": "Target quote", "note_text": "Target note"},
    ).json()["sticky_note"]["id"]
    assert client.put(f"/api/courses/{course_id}/bookmarks/{source_topic}").status_code == 200
    card = client.post(
        f"/api/courses/{course_id}/flashcards/custom",
        json={"front": "Source card", "back": "Answer", "topic_id": source_topic},
    )
    assert card.status_code == 201
    custom_card_id = card.json()["card"]["id"].removeprefix("custom:")
    topics.add_pending_work([source_topic, target])
    return {
        "course_id": course_id,
        "source_id": source.id,
        "source_topic_id": source_topic,
        "target_topic_id": target,
        "source_highlight_id": source_highlight,
        "target_highlight_id": target_highlight,
        "source_sticky_id": source_sticky,
        "target_sticky_id": target_sticky,
        "custom_card_id": custom_card_id,
    }


def test_merge_preview_counts_are_read_only_and_validate_ownership(client: TestClient) -> None:
    """Preview returns per-topic impact counts without mutating any table."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db
    before_topics = db.query("SELECT * FROM topics ORDER BY position")
    before_notes = db.query("SELECT * FROM notes ORDER BY topic_id")
    before_snapshots = db.query("SELECT COUNT(*) AS n FROM topic_merge_snapshots")[0]["n"]

    preview = client.post(
        f"/api/courses/{course_id}/topics/merge/preview",
        json={"source_topic_id": source_id, "target_topic_id": target_id},
    )
    assert preview.status_code == 200
    payload = preview.json()
    assert payload["source"] == {
        "id": source_id,
        "title": "Objects",
        "note_summary": "Source lesson summary.",
        "note_section_count": 2,
        "personal_note": "Source personal.",
        "questions_count": 2,
        "bookmarks_count": 1,
        "highlights_count": 1,
        "sticky_notes_count": 1,
        "views_count": 1,
    }
    assert payload["target"] == {
        "id": target_id,
        "title": "Classes",
        "note_summary": "Target lesson summary.",
        "note_section_count": 2,
        "personal_note": "Target personal.",
        "questions_count": 1,
        "bookmarks_count": 0,
        "highlights_count": 1,
        "sticky_notes_count": 1,
        "views_count": 1,
    }
    assert db.query("SELECT * FROM topics ORDER BY position") == before_topics
    assert db.query("SELECT * FROM notes ORDER BY topic_id") == before_notes
    assert db.query("SELECT COUNT(*) AS n FROM topic_merge_snapshots")[0]["n"] == before_snapshots

    self_merge = client.post(
        f"/api/courses/{course_id}/topics/merge/preview",
        json={"source_topic_id": source_id, "target_topic_id": source_id},
    )
    assert self_merge.status_code == 400
    missing = client.post(
        f"/api/courses/{course_id}/topics/merge/preview",
        json={"source_topic_id": "topic_missing", "target_topic_id": target_id},
    )
    assert missing.status_code == 404
    other_course = client.post("/api/courses", json={"title": "Other"}).json()["id"]
    other_topic = TopicRepository(db).create_topic(other_course, "Foreign", "Foreign topic.")
    foreign = client.post(
        f"/api/courses/{course_id}/topics/merge/preview",
        json={"source_topic_id": other_topic, "target_topic_id": target_id},
    )
    assert foreign.status_code == 404


def test_merge_combine_preserves_both_notes_and_all_history(client: TestClient) -> None:
    """Default combine/preserve_both keeps authored notes, dedupes, moves history."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db

    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": source_id, "target_topic_id": target_id},
    )
    assert merged.status_code == 200
    body = merged.json()
    assert body["topic_id"] == target_id
    assert body["merge_id"]

    topics = TopicRepository(db).course_topics(course_id)
    assert [topic.id for topic in topics] == [target_id]
    assert [sub.text for sub in topics[0].subtopics] == [
        "Shared",
        "Target only",
        "Source only",
    ]
    shared = topics[0].subtopics[0]
    assert shared.covered_by == (seeded["source_id"],)
    assert len(shared.refs) == 1

    note = NotesRepository(db).get(target_id)
    assert note is not None
    assert "Target lesson summary." in note.summary
    assert "Source lesson summary." in note.summary
    assert [(section.heading, section.body) for section in note.sections] == [
        ("Target heading", "Target body"),
        ("Shared heading", "Same body"),
        ("Source heading", "Source body"),
    ]
    assert all(section.id.startswith("sec_") for section in note.sections)
    assert len({section.id for section in note.sections}) == 3
    assert [example.title for example in note.examples] == [
        "Target example",
        "Source example",
    ]
    assert note.key_points == ("Target point", "Source point")
    assert note.edited_at is not None
    assert NotesRepository(db).get(source_id) is None

    personal = client.get(f"/api/courses/{course_id}/topics/{target_id}/personal-note").json()
    assert personal["content"] == "Target personal.\n\n---\n\nSource personal."

    assert QuestionRepository(db).get("q_merge_src_1").topic_id == target_id
    assert QuestionRepository(db).get("q_merge_src_2").topic_id == target_id
    stats = db.query_one(
        "SELECT times_seen, correct, wrong FROM question_stats WHERE question_id = ?",
        ("q_merge_src_1",),
    )
    assert stats is not None and (stats["times_seen"], stats["correct"]) == (1, 1)
    highlights = db.query(
        "SELECT id, topic_id FROM highlights WHERE course_id = ? ORDER BY quote", (course_id,)
    )
    assert {row["id"] for row in highlights} == {
        seeded["source_highlight_id"],
        seeded["target_highlight_id"],
    }
    assert {row["topic_id"] for row in highlights} == {target_id}
    sticky_notes = db.query(
        "SELECT id, topic_id FROM sticky_notes WHERE course_id = ? ORDER BY quote", (course_id,)
    )
    assert {row["id"] for row in sticky_notes} == {
        seeded["source_sticky_id"],
        seeded["target_sticky_id"],
    }
    assert {row["topic_id"] for row in sticky_notes} == {target_id}
    assert (
        db.query_one(
            "SELECT 1 FROM bookmarks WHERE course_id = ? AND topic_id = ?", (course_id, target_id)
        )
        is not None
    )
    assert (
        db.query_one(
            "SELECT 1 FROM bookmarks WHERE course_id = ? AND topic_id = ?", (course_id, source_id)
        )
        is None
    )
    view = db.query_one(
        "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?", (target_id,)
    )
    assert view is not None
    assert view["viewed_at"] == "2026-01-01T00:00:00+00:00"
    assert view["last_viewed_at"] == "2026-01-09T00:00:00+00:00"
    completion = db.query_one(
        "SELECT completed_at FROM topic_completions WHERE topic_id = ?", (target_id,)
    )
    assert completion is not None and completion["completed_at"] == "2026-01-06T00:00:00+00:00"
    card = db.query_one(
        "SELECT topic_id FROM custom_flashcards WHERE id = ?", (seeded["custom_card_id"],)
    )
    assert card is not None and card["topic_id"] == target_id


@pytest.mark.parametrize(
    ("content_mode", "personal_mode", "expected_summary", "expected_personal"),
    [
        ("keep_source", "keep_source", "Source lesson summary.", "Source personal."),
        ("keep_target", "keep_target", "Target lesson summary.", "Target personal."),
    ],
)
def test_merge_keep_modes_choose_requested_side(
    client: TestClient,
    content_mode: str,
    personal_mode: str,
    expected_summary: str,
    expected_personal: str,
) -> None:
    """keep_source/keep_target select the requested note and personal note."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db

    response = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={
            "source_topic_id": source_id,
            "target_topic_id": target_id,
            "content_mode": content_mode,
            "personal_notes_mode": personal_mode,
        },
    )
    assert response.status_code == 200
    note = NotesRepository(db).get(target_id)
    assert note is not None
    assert note.summary == expected_summary
    if content_mode == "keep_source":
        assert note.examples[0].title == "Source example"
        assert len(note.examples) == 1
    else:
        assert note.examples[0].title == "Target example"
        assert len(note.examples) == 1
    personal = client.get(f"/api/courses/{course_id}/topics/{target_id}/personal-note").json()
    assert personal["content"] == expected_personal


def test_merge_chosen_side_falls_back_when_missing(client: TestClient) -> None:
    """keep_source/keep_target fall back to the other side when chosen is missing."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db
    db.execute("DELETE FROM notes WHERE topic_id = ?", (source_id,))
    db.execute("DELETE FROM topic_personal_notes WHERE topic_id = ?", (source_id,))

    response = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={
            "source_topic_id": source_id,
            "target_topic_id": target_id,
            "content_mode": "keep_source",
            "personal_notes_mode": "keep_source",
        },
    )
    assert response.status_code == 200
    note = NotesRepository(db).get(target_id)
    assert note is not None and note.summary == "Target lesson summary."
    personal = client.get(f"/api/courses/{course_id}/topics/{target_id}/personal-note").json()
    assert personal["content"] == "Target personal."

    # Reverse direction: keep_target with no target note falls back to source.
    seeded2 = _seed_merge_pair(client)
    course2 = seeded2["course_id"]
    source2 = seeded2["source_topic_id"]
    target2 = seeded2["target_topic_id"]
    db.execute("DELETE FROM notes WHERE topic_id = ?", (target2,))
    db.execute("DELETE FROM topic_personal_notes WHERE topic_id = ?", (target2,))
    response2 = client.post(
        f"/api/courses/{course2}/topics/merge",
        json={
            "source_topic_id": source2,
            "target_topic_id": target2,
            "content_mode": "keep_target",
            "personal_notes_mode": "keep_target",
        },
    )
    assert response2.status_code == 200
    note2 = NotesRepository(db).get(target2)
    assert note2 is not None and note2.summary == "Source lesson summary."
    personal2 = client.get(f"/api/courses/{course2}/topics/{target2}/personal-note").json()
    assert personal2["content"] == "Source personal."


def test_merge_failure_midway_rolls_back_every_write(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An exception late in the merge rolls back topics, notes, and history."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db
    before_topics = db.query("SELECT * FROM topics ORDER BY position")
    before_notes = db.query("SELECT * FROM notes ORDER BY topic_id")
    before_questions = db.query("SELECT id, topic_id FROM questions ORDER BY id")
    before_personal = db.query("SELECT * FROM topic_personal_notes ORDER BY topic_id")
    before_highlights = db.query("SELECT id, topic_id FROM highlights ORDER BY id")
    before_sticky_notes = db.query("SELECT id, topic_id FROM sticky_notes ORDER BY id")
    before_cards = db.query("SELECT id, topic_id FROM custom_flashcards ORDER BY id")

    def _boom(
        self: CurationRepository,
        conn: Any,
        topic_id: str,
        subtopics: Any,
    ) -> None:
        raise RuntimeError("simulated merge failure")

    monkeypatch.setattr(CurationRepository, "_replace_topic_subtopics", _boom)
    repo = CurationRepository(db)
    with pytest.raises(RuntimeError, match="simulated merge failure"):
        repo.merge_topics_with_snapshot(course_id, source_id, target_id)

    assert db.query("SELECT * FROM topics ORDER BY position") == before_topics
    assert db.query("SELECT * FROM notes ORDER BY topic_id") == before_notes
    assert db.query("SELECT id, topic_id FROM questions ORDER BY id") == before_questions
    assert db.query("SELECT * FROM topic_personal_notes ORDER BY topic_id") == before_personal
    assert db.query("SELECT id, topic_id FROM highlights ORDER BY id") == before_highlights
    assert db.query("SELECT id, topic_id FROM sticky_notes ORDER BY id") == before_sticky_notes
    assert db.query("SELECT id, topic_id FROM custom_flashcards ORDER BY id") == before_cards
    assert db.query("SELECT COUNT(*) AS n FROM topic_merge_snapshots")[0]["n"] == 0


def test_merge_undo_restores_pre_merge_topics_content_and_history(client: TestClient) -> None:
    """Undo restores both topics, lesson/personal notes, and learner history."""
    seeded = _seed_merge_pair(client)
    course_id = seeded["course_id"]
    source_id = seeded["source_topic_id"]
    target_id = seeded["target_topic_id"]
    db = client.app.state.db
    before_topics = db.query(
        "SELECT id, course_id, title, summary, position FROM topics ORDER BY position"
    )
    before_subtopics = db.query(
        "SELECT id, topic_id, text, covered_by_json, refs_json FROM topic_subtopics ORDER BY id"
    )
    before_notes = db.query(
        "SELECT id, topic_id, summary, key_points_json, diagram_json, gaps_json,"
        " timestamps_json, sections_json, examples_json, prompt_version, created_at, edited_at"
        " FROM notes ORDER BY topic_id"
    )
    before_questions = db.query(
        "SELECT id, topic_id, prompt, flagged, edited_at FROM questions ORDER BY id"
    )
    before_stats = db.query(
        "SELECT question_id, times_seen, correct, wrong, last_seen_at, last_correct,"
        " ease_factor, interval_days, repetitions, next_review_at, last_rating"
        " FROM question_stats WHERE question_id = 'q_merge_src_1'"
    )
    before_personal = db.query("SELECT * FROM topic_personal_notes ORDER BY topic_id")
    before_views = db.query("SELECT * FROM topic_views ORDER BY topic_id")
    before_completions = db.query("SELECT * FROM topic_completions ORDER BY topic_id")
    before_bookmarks = db.query("SELECT * FROM bookmarks ORDER BY topic_id")
    before_highlights = db.query("SELECT id, topic_id, quote FROM highlights ORDER BY id")
    before_cards = db.query("SELECT id, topic_id FROM custom_flashcards ORDER BY id")
    before_pending = db.query("SELECT * FROM topic_pending_work ORDER BY topic_id, stage")

    merged = client.post(
        f"/api/courses/{course_id}/topics/merge",
        json={"source_topic_id": source_id, "target_topic_id": target_id},
    )
    assert merged.status_code == 200
    merge_id = merged.json()["merge_id"]
    assert TopicRepository(db).course_topics(course_id)[0].id == target_id
    assert TopicRepository(db).course_topics(course_id)[0].id != source_id

    undone = client.post(f"/api/courses/{course_id}/topics/merge/{merge_id}/undo")
    assert undone.status_code == 200
    assert undone.json() == {"ok": True, "topic_id": source_id}

    assert (
        db.query("SELECT id, course_id, title, summary, position FROM topics ORDER BY position")
        == before_topics
    )
    assert (
        db.query(
            "SELECT id, topic_id, text, covered_by_json, refs_json FROM topic_subtopics ORDER BY id"
        )
        == before_subtopics
    )
    assert (
        db.query(
            "SELECT id, topic_id, summary, key_points_json, diagram_json, gaps_json,"
            " timestamps_json, sections_json, examples_json, prompt_version, created_at, edited_at"
            " FROM notes ORDER BY topic_id"
        )
        == before_notes
    )
    assert (
        db.query("SELECT id, topic_id, prompt, flagged, edited_at FROM questions ORDER BY id")
        == before_questions
    )
    assert (
        db.query(
            "SELECT question_id, times_seen, correct, wrong, last_seen_at, last_correct,"
            " ease_factor, interval_days, repetitions, next_review_at, last_rating"
            " FROM question_stats WHERE question_id = 'q_merge_src_1'"
        )
        == before_stats
    )
    assert db.query("SELECT * FROM topic_personal_notes ORDER BY topic_id") == before_personal
    assert db.query("SELECT * FROM topic_views ORDER BY topic_id") == before_views
    assert db.query("SELECT * FROM topic_completions ORDER BY topic_id") == before_completions
    assert db.query("SELECT * FROM bookmarks ORDER BY topic_id") == before_bookmarks
    assert db.query("SELECT id, topic_id, quote FROM highlights ORDER BY id") == before_highlights
    assert db.query("SELECT id, topic_id FROM custom_flashcards ORDER BY id") == before_cards
    assert db.query("SELECT * FROM topic_pending_work ORDER BY topic_id, stage") == before_pending
    assert (
        db.query_one("SELECT 1 FROM topics WHERE id = ? AND course_id = ?", (source_id, course_id))
        is not None
    )

    assert (
        client.post(f"/api/courses/{course_id}/topics/merge/merge_missing/undo").status_code == 404
    )


def test_delete_question_preserves_drafts_and_reports_affected_sessions(
    client: TestClient,
) -> None:
    """Deleting a question keeps draft/submitted sessions and reports active drafts."""
    course_id = client.post("/api/courses", json={"title": "Deletes"}).json()["id"]
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Topic", "Summary.")
    questions = [
        Question(
            id="q_del_1",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Delete me?",
            options=("a", "b"),
            answer="a",
            explanation="",
            difficulty=2,
            source_ref=None,
        ),
        Question(
            id="q_del_2",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Keep me?",
            options=("a", "b"),
            answer="b",
            explanation="",
            difficulty=2,
            source_ref=None,
        ),
    ]
    QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    draft_session = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": ["q_del_1"]}
    ).json()["session_id"]
    submitted_session = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": ["q_del_1"]}
    ).json()["session_id"]
    assert (
        client.post(
            f"/api/sessions/{draft_session}/draft",
            json={"answers": {"q_del_1": "a"}, "current_index": 0, "flags": ["q_del_1"]},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/sessions/{submitted_session}/results",
            json={"answers": {"q_del_1": "a"}},
        ).status_code
        == 200
    )

    deleted = client.delete("/api/questions/q_del_1")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True, "affected_sessions": 1}
    sessions = SessionRepository(db)
    assert sessions.get(draft_session) is not None
    assert sessions.get_draft(draft_session) == {"q_del_1": "a"}
    assert sessions.get(submitted_session) is not None
    assert sessions.get_results_snapshot(submitted_session) is not None
    assert QuestionRepository(db).count_for_topic(topic_id) == 1


def test_regenerate_replace_keeps_sessions_and_drafts(client: TestClient) -> None:
    """Replacing a topic's questions does not delete referencing session rows."""
    course_id = client.post("/api/courses", json={"title": "Regenerate"}).json()["id"]
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Topic", "Summary.")
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_regen_old",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Old question?",
                options=("a", "b"),
                answer="a",
                explanation="",
                difficulty=2,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )
    draft_session = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": ["q_regen_old"]}
    ).json()["session_id"]
    assert (
        client.post(
            f"/api/sessions/{draft_session}/draft",
            json={"answers": {"q_regen_old": "a"}},
        ).status_code
        == 200
    )
    submitted_session = client.post(
        f"/api/courses/{course_id}/session", json={"question_ids": ["q_regen_old"]}
    ).json()["session_id"]
    assert (
        client.post(
            f"/api/sessions/{submitted_session}/results",
            json={"answers": {"q_regen_old": "a"}},
        ).status_code
        == 200
    )
    before_sessions = db.query("SELECT id FROM quiz_sessions ORDER BY id")

    repo = CurationRepository(db)
    note = Note(
        topic_id=topic_id,
        summary="Regenerated summary.",
        key_points=("Fresh point",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(NoteSection("Fresh", "Fresh body"),),
    )
    new_question = Question(
        id="q_regen_new",
        course_id=course_id,
        topic_id=topic_id,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="New question?",
        options=("a", "b"),
        answer="b",
        explanation="",
        difficulty=2,
        source_ref=None,
    )
    repo.replace_note_and_questions(course_id, topic_id, note, [new_question])

    assert db.query("SELECT id FROM quiz_sessions ORDER BY id") == before_sessions
    sessions = SessionRepository(db)
    assert sessions.get_draft(draft_session) == {"q_regen_old": "a"}
    assert sessions.get_results_snapshot(submitted_session) is not None
    assert QuestionRepository(db).get("q_regen_new").topic_id == topic_id
