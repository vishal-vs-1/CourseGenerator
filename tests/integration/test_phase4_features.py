"""Integration tests for Phase 4 backend features and API contracts."""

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
    PlaylistItem,
    Question,
    Segment,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import AskCitationSchema, AskCourseSchema
from course_generator.storage.repositories import (
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from course_generator.web.routers import sources as sources_routes
from tests.support.stub_llm import StubLLM


class _FakeYouTube:
    """Mutable playlist source: tests append a third video before syncing."""

    def __init__(self) -> None:
        self.items = [
            PlaylistItem(0, "v1", "One", 60.0),
            PlaylistItem(1, "v2", "Two", 90.0),
        ]

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        return list(self.items)


class _AskLLM:
    """Fake LLM returning one real and one hallucinated citation."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def complete(self, **kwargs: Any) -> AskCourseSchema:
        self.calls.append(kwargs)
        schema = kwargs["schema"]
        if schema is AskCourseSchema:
            chunks = kwargs["messages"][-1].content
            source_id = ""
            segment_id = ""
            for line in chunks.splitlines():
                if line.startswith("[1] SEGMENT_ID: "):
                    parts = line.split(" | ")
                    segment_id = parts[0].split("SEGMENT_ID: ")[1]
                    source_id = parts[1].split("SOURCE_ID: ")[1]
                    break
            return AskCourseSchema(
                answer="Ownership prevents data races using unique owners.",
                citations=[
                    AskCitationSchema(source_id=source_id, segment_id=segment_id, page=4),
                    AskCitationSchema(source_id="src_hallucinated", segment_id="seg_fake"),
                ],
            )
        raise AssertionError(f"unexpected schema: {schema!r}")


def _make_client(
    tmp_path: Path,
    *,
    llm: Any | None = None,
    youtube: Any | None = None,
) -> TestClient:
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=llm or StubLLM(), youtube=youtube)
    return TestClient(app)


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    with _make_client(tmp_path) as test_client:
        yield test_client


def _create_course(client: TestClient, title: str = "Rust") -> str:
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def _seed_questions(db: Any, course_id: str, topic_id: str, count: int = 2) -> list[str]:
    questions = [
        Question(
            id=f"q_p4_{index}",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt=f"Question {index}?",
            options=("yes", "no"),
            answer="yes",
            explanation="Because yes.",
            difficulty=2,
            source_ref=None,
        )
        for index in range(count)
    ]
    QuestionRepository(db).add_many(questions, PROMPT_VERSION)
    return [question.id for question in questions]


def _seed_note(db: Any, topic_id: str) -> None:
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Ownership summary.",
            key_points=("Unique owner frees memory.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(NoteSection("Move semantics", "Moves transfer ownership."),),
        )
    )


def _seed_source_with_segment(
    db: Any, course_id: str, text: str, *, page: int = 4
) -> tuple[Any, Any]:
    source = SourceRepository(db).add(course_id, SourceKind.PDF, "Rust Book", "upload:rust")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_owner",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=text,
                locator=Locator(page_start=page, page_end=page),
            )
        ],
    )
    return source, None


# ---------------------------------------------------------------------------
# P4-01 spaced repetition
# ---------------------------------------------------------------------------


def test_reviews_due_rating_and_quiz_submission_decoupling(client: TestClient) -> None:
    """Unseen questions are never due; quiz submission only updates mastery."""
    course_id = _create_course(client)
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
    qids = _seed_questions(db, course_id, topic_id, 2)

    due = client.get("/api/reviews/due").json()
    assert due["count"] == 0
    assert due["by_course"] == {}
    assert due["streak"] == 0
    assert due["today_reviews"] == 0

    # Legacy due mode has nothing to draw because unseen questions are not due.
    legacy_due = client.post(f"/api/courses/{course_id}/session", json={"mode": "due"})
    assert legacy_due.status_code == 400
    assert "no due questions" in legacy_due.json()["detail"]

    session = client.post(f"/api/courses/{course_id}/session", json={"mode": "all"})
    assert session.status_code == 201
    session_id = session.json()["session_id"]
    assert set(session.json()["question_ids"]) == set(qids)

    # Old clients may still send confidence/ratings; they are ignored and no
    # SM-2 state or streak activity is written on submit.
    submitted = client.post(
        f"/api/sessions/{session_id}/results",
        json={
            "answers": {qids[0]: "yes", qids[1]: "no"},
            "confidence": {qids[0]: "sure", qids[1]: "guessed"},
            "ratings": {qids[0]: 0, qids[1]: 3},
        },
    )
    assert submitted.status_code == 200
    stats_rows = db.query("SELECT * FROM question_stats ORDER BY question_id")
    assert len(stats_rows) == 2
    assert all(row["next_review_at"] is None for row in stats_rows)
    assert all(row["last_rating"] is None for row in stats_rows)
    activity = db.query_one("SELECT COUNT(*) AS n FROM study_activity")
    assert activity["n"] == 0
    after = client.get("/api/reviews/due").json()
    assert after["count"] == 0
    assert after["streak"] == 0
    assert after["today_reviews"] == 0

    # Idempotent resubmit does not double-record mastery stats either.
    resubmit = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {qids[0]: "yes", qids[1]: "yes"}},
    )
    assert resubmit.status_code == 200
    seen_rows = db.query("SELECT question_id, times_seen FROM question_stats ORDER BY question_id")
    assert {row["question_id"]: row["times_seen"] for row in seen_rows} == {
        qids[0]: 1,
        qids[1]: 1,
    }

    # Explicit rating remains available and schedules a next review.
    rated = client.post(f"/api/reviews/{qids[0]}/rate", json={"rating": 3})
    assert rated.status_code == 200
    assert rated.json()["state"]["last_rating"] == 3
    assert rated.json()["state"]["repetitions"] >= 1
    assert rated.json()["state"]["next_review_at"] is not None
    assert client.post("/api/reviews/q_missing/rate", json={"rating": 2}).status_code == 404
    assert client.post(f"/api/reviews/{qids[0]}/rate", json={"rating": 9}).status_code == 422


def test_due_session_empty_error_is_clear(client: TestClient) -> None:
    """Legacy due mode with no scheduled questions returns a 400 explaining why."""
    course_id = _create_course(client)
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
    _seed_questions(db, course_id, topic_id, 1)
    response = client.post(f"/api/courses/{course_id}/session", json={"mode": "due"})
    assert response.status_code == 400
    assert "no due questions" in response.json()["detail"]


# ---------------------------------------------------------------------------
# P4-02 flashcards
# ---------------------------------------------------------------------------


def test_flashcards_deck_and_rating_persistence(client: TestClient) -> None:
    """Deterministic deck includes note sections/key points + questions and rates."""
    course_id = _create_course(client)
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
    _seed_note(db, topic_id)
    _seed_questions(db, course_id, topic_id, 1)

    response = client.get(f"/api/courses/{course_id}/flashcards")
    assert response.status_code == 200
    payload = response.json()
    assert payload["count"] == 3
    # Unseen/never-rated cards are never reported as due.
    assert payload["due_count"] == 0
    assert all(card["due"] is False for card in payload["cards"])
    assert all(card["last_rating"] is None for card in payload["cards"])
    assert all(card["times_reviewed"] == 0 for card in payload["cards"])
    ids = [card["id"] for card in payload["cards"]]
    assert any(card_id.startswith("note:") for card_id in ids)
    assert "question:q_p4_0" in ids

    card_id = "question:q_p4_0"
    rated = client.post(
        f"/api/courses/{course_id}/flashcards/rate",
        json={"card_id": card_id, "rating": 2},
    )
    assert rated.status_code == 200
    assert rated.json()["state"]["repetitions"] == 1
    assert rated.json()["due"] is False
    after = client.get(f"/api/courses/{course_id}/flashcards").json()
    assert after["due_count"] == 0
    rated_card = next(card for card in after["cards"] if card["id"] == card_id)
    assert rated_card["last_rating"] == 2
    assert rated_card["times_reviewed"] == 1

    missing = client.post(
        f"/api/courses/{course_id}/flashcards/rate",
        json={"card_id": "question:missing", "rating": 2},
    )
    assert missing.status_code == 404
    assert client.get("/api/courses/c_missing/flashcards").status_code == 404


# ---------------------------------------------------------------------------
# P4-03 highlights + grounded ask
# ---------------------------------------------------------------------------


def test_highlights_crud_and_ask_grounded_citations(tmp_path: Path) -> None:
    """Highlights CRUD works; ask verifies citations and persists thread history."""
    llm = _AskLLM()
    with _make_client(tmp_path, llm=llm) as client:
        course_id = _create_course(client)
        db = client.app.state.db
        topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
        source, _ = _seed_source_with_segment(
            db, course_id, "Ownership allows one owner and prevents data races."
        )
        TopicRepository(db).replace_subtopics(
            topic_id,
            [Subtopic(text="Rules", covered_by=(source.id,), refs=())],
        )

        created = client.post(
            f"/api/courses/{course_id}/highlights",
            json={
                "topic_id": topic_id,
                "quote": "one owner",
                "section_index": 1,
            },
        )
        assert created.status_code == 201
        highlight = created.json()["highlight"]
        assert highlight["color"] == "yellow"
        assert "note_text" not in highlight
        listed = client.get(
            f"/api/courses/{course_id}/highlights", params={"topic_id": topic_id}
        ).json()
        assert [item["id"] for item in listed["highlights"]] == [highlight["id"]]
        updated = client.patch(
            f"/api/highlights/{highlight['id']}",
            json={"color": "green"},
        )
        assert updated.json()["highlight"]["color"] == "green"
        assert client.delete(f"/api/highlights/{highlight['id']}").status_code == 200
        assert client.get(f"/api/courses/{course_id}/highlights").json()["highlights"] == []
        removable = client.post(
            f"/api/courses/{course_id}/highlights",
            json={
                "topic_id": topic_id,
                "quote": "Alpha beta gamma delta epsilon",
                "color": "blue",
            },
        )
        assert removable.status_code == 201
        removed = client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={"topic_id": topic_id, "quote": "beta gamma delta"},
        )
        assert removed.status_code == 200
        assert removed.json() == {"removed": 1}
        remaining = client.get(
            f"/api/courses/{course_id}/highlights", params={"topic_id": topic_id}
        ).json()["highlights"]
        assert {item["quote"]: item["color"] for item in remaining} == {
            "Alpha": "blue",
            "epsilon": "blue",
        }
        assert client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={"topic_id": topic_id, "quote": "not highlighted"},
        ).json() == {"removed": 0}
        for fragment in ("Alpha", "epsilon"):
            assert client.post(
                f"/api/courses/{course_id}/highlights/remove",
                json={"topic_id": topic_id, "quote": fragment},
            ).json() == {"removed": 1}
        assert (
            client.get(
                f"/api/courses/{course_id}/highlights", params={"topic_id": topic_id}
            ).json()["highlights"]
            == []
        )
        overlap_created = client.post(
            f"/api/courses/{course_id}/highlights",
            json={
                "topic_id": topic_id,
                "quote": "Alpha beta gamma",
                "color": "yellow",
            },
        )
        assert overlap_created.status_code == 201
        overlap_id = overlap_created.json()["highlight"]["id"]
        targeted_removed = client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={
                "topic_id": topic_id,
                "quote": "gamma delta",
                "section_index": 1,
                "highlight_ids": [overlap_id],
            },
        )
        assert targeted_removed.status_code == 200
        assert targeted_removed.json() == {"removed": 1}
        trimmed = client.get(
            f"/api/courses/{course_id}/highlights", params={"topic_id": topic_id}
        ).json()["highlights"]
        assert [(item["quote"], item["section_index"]) for item in trimmed] == [("Alpha beta", 0)]
        assert client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={
                "topic_id": topic_id,
                "quote": "Alpha beta",
                "highlight_ids": [],
            },
        ).json() == {"removed": 0}
        assert client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={"topic_id": topic_id, "quote": "Alpha beta"},
        ).json() == {"removed": 1}
        assert (
            client.get(
                f"/api/courses/{course_id}/highlights", params={"topic_id": topic_id}
            ).json()["highlights"]
            == []
        )
        bad_remove = client.post(
            f"/api/courses/{course_id}/highlights/remove",
            json={"topic_id": "t_missing", "quote": "x"},
        )
        assert bad_remove.status_code == 404
        bad_topic = client.post(
            f"/api/courses/{course_id}/highlights",
            json={"topic_id": "t_missing", "quote": "x"},
        )
        assert bad_topic.status_code == 404

        sticky = client.post(
            f"/api/courses/{course_id}/sticky-notes",
            json={
                "topic_id": topic_id,
                "quote": "one owner",
                "section_index": 1,
                "note_text": "Remember this",
            },
        )
        assert sticky.status_code == 201
        sticky_note = sticky.json()["sticky_note"]
        assert sticky_note["note_text"] == "Remember this"
        listed_notes = client.get(
            f"/api/courses/{course_id}/sticky-notes", params={"topic_id": topic_id}
        ).json()
        assert [item["id"] for item in listed_notes["sticky_notes"]] == [sticky_note["id"]]
        updated_note = client.patch(
            f"/api/sticky-notes/{sticky_note['id']}",
            json={"note_text": "Updated sticky"},
        )
        assert updated_note.status_code == 200
        assert updated_note.json()["sticky_note"]["note_text"] == "Updated sticky"
        assert client.delete(f"/api/sticky-notes/{sticky_note['id']}").status_code == 200
        assert client.get(f"/api/courses/{course_id}/sticky-notes").json()["sticky_notes"] == []
        bad_sticky_topic = client.post(
            f"/api/courses/{course_id}/sticky-notes",
            json={"topic_id": "t_missing", "quote": "x", "note_text": "note"},
        )
        assert bad_sticky_topic.status_code == 404
        blank_sticky = client.post(
            f"/api/courses/{course_id}/sticky-notes",
            json={"topic_id": topic_id, "quote": "x", "note_text": "   "},
        )
        assert blank_sticky.status_code == 400

        ask = client.post(
            f"/api/courses/{course_id}/ask",
            json={"question": "How does ownership prevent data races?", "topic_id": topic_id},
        )
        assert ask.status_code == 200
        result = ask.json()
        assert result["grounded"] is True
        assert result["citations"][0]["segment_id"] == "seg_owner"
        assert result["citations"][0]["page"] == 4
        assert all(c["source_id"] != "src_hallucinated" for c in result["citations"])
        assert result["thread_id"].startswith("chat")
        assert llm.calls and llm.calls[0]["task"] == "ask"

        threads = client.get(f"/api/courses/{course_id}/ask/threads").json()["threads"]
        assert [thread["id"] for thread in threads] == [result["thread_id"]]
        detail = client.get(f"/api/ask/threads/{result['thread_id']}").json()
        assert [message["role"] for message in detail["messages"]] == [
            "user",
            "assistant",
        ]
        follow_up = client.post(
            f"/api/courses/{course_id}/ask",
            json={
                "question": "And borrowing?",
                "thread_id": result["thread_id"],
            },
        )
        assert follow_up.status_code == 200
        assert follow_up.json()["thread_id"] == result["thread_id"]

        # No matching segments -> honest ungrounded answer without calling the model.
        calls_before = len(llm.calls)
        no_match = client.post(
            f"/api/courses/{course_id}/ask",
            json={"question": "quantum chromodynamics"},
        )
        assert no_match.json()["grounded"] is False
        assert no_match.json()["citations"] == []
        assert len(llm.calls) == calls_before
        assert (
            client.post(f"/api/courses/{course_id}/ask", json={"question": "  "}).status_code == 400
        )


# ---------------------------------------------------------------------------
# P4-04 coverage matrix
# ---------------------------------------------------------------------------


def test_coverage_matrix_endpoint_reports_gaps_and_single_source_ideas(
    client: TestClient,
) -> None:
    """Coverage summary is cheap; missing-source arrays load per topic on demand."""
    course_id = _create_course(client)
    db = client.app.state.db
    first = SourceRepository(db).add(course_id, SourceKind.PDF, "Book A", "upload:a")
    second = SourceRepository(db).add(course_id, SourceKind.PDF, "Book B", "upload:b")
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(text="Shared idea", covered_by=(first.id, second.id), refs=()),
            Subtopic(text="Only A", covered_by=(first.id,), refs=()),
        ],
    )
    response = client.get(f"/api/courses/{course_id}/coverage")
    assert response.status_code == 200
    payload = response.json()
    assert payload["topic_count"] == 1
    assert payload["subtopic_count"] == 2
    assert payload["supported_subtopic_count"] == 2
    assert payload["topics"][0]["source_count"] == 2
    assert "sources" not in payload
    detail = client.get(f"/api/courses/{course_id}/coverage/topic/{topic_id}").json()
    assert [source["title"] for source in detail["sources"]] == ["Book A", "Book B"]
    subtopics = detail["subtopics"]
    assert subtopics[0]["covered_by"] == [first.id, second.id]
    assert subtopics[1]["missing"] == [second.id]
    assert client.get("/api/courses/c_missing/coverage").status_code == 404


# ---------------------------------------------------------------------------
# P4-08 PDF inspect + Range streaming
# ---------------------------------------------------------------------------


def test_pdf_inspect_endpoint_reads_toc_and_cleans_temp_file(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """PDF inspect returns page count/TOC without storing a source or temp file."""
    course_id = _create_course(client)
    monkeypatch.setattr(sources_routes, "pdf_page_count", lambda path: 12)
    monkeypatch.setattr(
        sources_routes,
        "read_toc",
        lambda path: [{"level": 1, "title": "Chapter 1", "page": 2}],
    )
    response = client.post(
        f"/api/courses/{course_id}/pdf/inspect",
        files={"file": ("book.pdf", b"%PDF-1.4 fake", "application/pdf")},
    )
    assert response.status_code == 200
    assert response.json() == {
        "page_count": 12,
        "toc": [{"level": 1, "title": "Chapter 1", "page": 2}],
    }
    tmp_dir = tmp_path / "tmp"
    assert not tmp_dir.exists() or list(tmp_dir.iterdir()) == []
    assert (
        client.post(
            f"/api/courses/{course_id}/pdf/inspect",
            files={"file": ("not.pdf", b"hello", "text/plain")},
        ).status_code
        == 400
    )
    assert client.post("/api/courses/c_missing/pdf/inspect").status_code in {404, 422}


def test_source_file_endpoint_supports_range_requests(client: TestClient) -> None:
    """Local media FileResponse honours Range for in-app audio/video seeking."""
    course_id = _create_course(client)
    settings = client.app.state.settings
    uploads = settings.data_dir / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    media_path = uploads / "clip.mp3"
    media_path.write_bytes(b"0123456789")
    source = SourceRepository(client.app.state.db).add(
        course_id, SourceKind.AUDIO, "Clip", str(media_path)
    )
    response = client.get(
        f"/api/courses/{course_id}/sources/{source.id}/file",
        headers={"Range": "bytes=2-5"},
    )
    assert response.status_code == 206
    assert response.content == b"2345"
    assert response.headers["content-range"].startswith("bytes 2-5/")


# ---------------------------------------------------------------------------
# P4-09 playlist sync
# ---------------------------------------------------------------------------


def test_playlist_sync_check_returns_only_new_videos(tmp_path: Path) -> None:
    """Saved playlist URL re-enumeration reports only the newly added video."""
    youtube = _FakeYouTube()
    with _make_client(tmp_path, youtube=youtube) as client:
        course_id = _create_course(client)
        selected = client.post(
            f"/api/courses/{course_id}/youtube/select",
            json={
                "url": "https://www.youtube.com/playlist?list=PL1",
                "video_ids": ["v1", "v2"],
                "batch_size": 0,
            },
        )
        assert selected.status_code == 200
        playlists = client.get(f"/api/courses/{course_id}/playlists").json()["playlists"]
        assert len(playlists) == 1
        assert playlists[0]["url"] == "https://www.youtube.com/playlist?list=PL1"

        youtube.items.append(PlaylistItem(2, "v3", "Three", 120.0))
        checked = client.post(f"/api/courses/{course_id}/playlists/check")
        assert checked.status_code == 200
        payload = checked.json()
        assert payload["count"] == 1
        assert [item["video_id"] for item in payload["playlists"][0]["new_items"]] == ["v3"]
        single = client.post(f"/api/courses/{course_id}/playlists/{playlists[0]['id']}/check")
        assert single.status_code == 200
        assert single.json()["count"] == 1
        assert single.json()["new_items"][0]["video_id"] == "v3"


# ---------------------------------------------------------------------------
# P4-10 export endpoints
# ---------------------------------------------------------------------------


def test_export_endpoints_serve_html_docx_anki_and_obsidian(client: TestClient) -> None:
    """All non-JSON export endpoints return downloadable content with safe names."""
    course_id = _create_course(client, "Rust <Ownership>")
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
    _seed_note(db, topic_id)
    _seed_questions(db, course_id, topic_id, 1)

    html = client.get(f"/api/courses/{course_id}/export/html")
    assert html.status_code == 200
    assert html.headers["content-type"].startswith("text/html")
    assert "inline" in html.headers["content-disposition"]
    assert "Rust &lt;Ownership&gt;" in html.text
    assert "<title>" in html.text

    docx = client.get(f"/api/courses/{course_id}/export/docx")
    assert docx.status_code == 200
    assert docx.content[:2] == b"PK"
    assert "wordprocessingml" in docx.headers["content-type"]

    tsv = client.get(f"/api/courses/{course_id}/export/anki")
    assert tsv.status_code == 200
    assert "\t" in tsv.text and "flashcard" in tsv.text
    csv = client.get(f"/api/courses/{course_id}/export/anki", params={"format": "csv"})
    assert csv.status_code == 200
    assert "text/csv" in csv.headers["content-type"]
    assert (
        client.get(f"/api/courses/{course_id}/export/anki", params={"format": "xml"}).status_code
        == 400
    )

    obsidian = client.get(f"/api/courses/{course_id}/export/obsidian")
    assert obsidian.status_code == 200
    assert obsidian.content[:2] == b"PK"
    assert "application/zip" in obsidian.headers["content-type"]
    assert client.get("/api/courses/c_missing/export/html").status_code == 404


def test_quiz_extension_and_gapfill_missing_model_errors_are_clear(tmp_path: Path) -> None:
    """Extension and gap-fill surface a clear 400 when no gateway model is configured."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings)) as client:
        course_id = _create_course(client)
        db = client.app.state.db
        source = SourceRepository(db).add(course_id, SourceKind.PDF, "Book", "upload:gap")
        topic_id = TopicRepository(db).create_topic(course_id, "Ownership", "Memory.")
        TopicRepository(db).replace_subtopics(
            topic_id,
            [Subtopic(text="Owner rules", covered_by=(source.id,), refs=())],
        )
        NotesRepository(db).upsert(
            Note(
                topic_id=topic_id,
                summary="Ownership summary.",
                key_points=("One owner.",),
                diagram=None,
                gaps={source.id: ["Missing idea"]},
                timestamps=(),
                prompt_version=PROMPT_VERSION,
            )
        )
        for path, body in (
            (f"/api/courses/{course_id}/quiz/extension", {"focus": "ownership", "count": 3}),
            (f"/api/courses/{course_id}/quiz/gapfill", {"count": 2}),
        ):
            response = client.post(path, json=body)
            assert response.status_code == 400
            detail = response.json()["detail"]
            assert "gateway key/model" in detail
            assert "Settings" in detail


def test_audio_text_and_web_article_upload_routes(client: TestClient) -> None:
    """New source endpoints validate/store audio, Markdown/text, and web articles."""
    course_id = _create_course(client)
    audio = client.post(
        f"/api/courses/{course_id}/audio",
        files={"file": ("lesson.mp3", b"ID3fake-audio", "audio/mpeg")},
    )
    assert audio.status_code == 201
    assert audio.json()["source"]["kind"] == "audio"
    assert audio.json()["source"]["job"] is not None

    text = client.post(
        f"/api/courses/{course_id}/text",
        files={"file": ("notes.md", b"# Heading\n\nBody text here.", "text/markdown")},
    )
    assert text.status_code == 201
    assert text.json()["source"]["kind"] == "text_file"

    article = client.post(
        f"/api/courses/{course_id}/article",
        json={"url": "https://example.com/public-article"},
    )
    assert article.status_code == 201
    assert article.json()["source"]["kind"] == "web_article"
    blocked = client.post(
        f"/api/courses/{course_id}/article",
        json={"url": "http://127.0.0.1:8081/healthz"},
    )
    assert blocked.status_code == 400
    detail = blocked.json()["detail"].lower()
    assert "private" in detail or "local" in detail
    bad_audio = client.post(
        f"/api/courses/{course_id}/audio",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )
    assert bad_audio.status_code == 400


def test_bookmark_routes_persist_and_validate_topics(client: TestClient) -> None:
    """Bookmark HTTP routes add/list/remove topic ids with ownership checks."""
    course_id = _create_course(client)
    topic_id = TopicRepository(client.app.state.db).create_topic(course_id, "T", "S")
    added = client.put(f"/api/courses/{course_id}/bookmarks/{topic_id}")
    assert added.json()["bookmarked"] is True
    listed = client.get(f"/api/courses/{course_id}/bookmarks").json()
    assert listed["bookmarks"] == [topic_id]
    removed = client.delete(f"/api/courses/{course_id}/bookmarks/{topic_id}")
    assert removed.json()["bookmarked"] is False
    assert client.get(f"/api/courses/{course_id}/bookmarks").json()["bookmarks"] == []
    assert client.put(f"/api/courses/{course_id}/bookmarks/t_missing").status_code == 404
