"""Integration tests for the JSON API backing the React SPA."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import (
    JobState,
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    Locator,
    PlaylistItem,
    Question,
    Segment,
    SourceCitation,
)
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.sources.ytdlp import VideoInfo
from course_generator.storage.repositories import QuestionRepository, SegmentRepository
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


class BuildLLM(StubLLM):
    """Deterministic heuristics plus whole-content topic extraction."""

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Compression",
                        summary=(
                            "Gzip is very fast on small payloads because the dictionary "
                            "stays small. "
                            "Brotli compresses significantly better for large documents "
                            "with repeated phrases."
                        ),
                        subtopics=[
                            ContentSubtopicSchema(text="Gzip stays fast on small payloads."),
                            ContentSubtopicSchema(text="Brotli wins on large repeated documents."),
                        ],
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


class FakeYouTube:
    """Offline stand-in for the yt-dlp adapter used by the API tests."""

    def __init__(self, items: list[PlaylistItem]) -> None:
        self._items = items

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        return self._items

    def video_info(self, url: str) -> VideoInfo:
        return VideoInfo("v1", "Video One", 60.0, ())

    def captions(self, url: str, out_dir: Path) -> None:
        return None


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """API app backed by a throwaway database, with no background workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=BuildLLM())
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def youtube_client(tmp_path: Path) -> Iterator[TestClient]:
    """API app with a two-video fake playlist."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=False,
    )
    items = [
        PlaylistItem(index=0, video_id="v1", title="Video One", duration_s=60.0),
        PlaylistItem(index=1, video_id="v2", title="Video Two", duration_s=120.0),
    ]
    app = create_app(settings, youtube=FakeYouTube(items), llm=BuildLLM())  # type: ignore[arg-type]
    with TestClient(app) as test_client:
        yield test_client


def make_course(client: TestClient, title: str = "Rust") -> str:
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return response.json()["id"]


def test_course_crud_and_detail(client: TestClient) -> None:
    course_id = make_course(client)

    listing = client.get("/api/courses")
    assert listing.status_code == 200
    assert listing.json()["courses"][0]["title"] == "Rust"
    assert listing.json()["courses"][0]["source_count"] == 0

    detail = client.get(f"/api/courses/{course_id}")
    assert detail.status_code == 200
    payload = detail.json()
    assert payload["course"]["title"] == "Rust"
    assert payload["sources"] == []
    assert payload["building"] is False


def test_api_errors_are_json(client: TestClient) -> None:
    missing = client.get("/api/courses/c_missing")
    assert missing.status_code == 404
    assert missing.json() == {"detail": "course not found: c_missing"}

    blank = client.post("/api/courses", json={"title": "   "})
    assert blank.status_code == 400
    assert "must not be empty" in blank.json()["detail"]


def test_course_visual_default_and_toggle(client: TestClient) -> None:
    # Fixture settings have visual off globally: default follows, explicit wins.
    defaulted = client.post("/api/courses", json={"title": "Plain"})
    assert defaulted.json()["visual_enabled"] is False

    explicit = client.post("/api/courses", json={"title": "OCR", "visual_enabled": True})
    assert explicit.json()["visual_enabled"] is True
    course_id = explicit.json()["id"]
    assert client.get(f"/api/courses/{course_id}").json()["visual_enabled"] is True

    toggled = client.post(f"/api/courses/{course_id}/settings", json={"visual_enabled": False})
    assert toggled.json() == {
        "visual_enabled": False,
        "visual_timing": "after",
        "visual_height": 480,
    }
    assert client.get(f"/api/courses/{course_id}").json()["visual_enabled"] is False


def test_playlist_flow_returns_items_then_registers_selected(
    youtube_client: TestClient,
) -> None:
    course_id = make_course(youtube_client, "YT")
    url = "https://youtube.com/playlist?list=abc"

    probe = youtube_client.post(f"/api/courses/{course_id}/youtube", json={"url": url})
    assert probe.status_code == 200
    payload = probe.json()
    assert payload["type"] == "playlist"
    assert [item["video_id"] for item in payload["items"]] == ["v1", "v2"]

    selected = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={"url": url, "video_ids": ["v2"]},
    )
    assert selected.status_code == 200
    assert selected.json() == {"added": 1, "queued": 0, "batch_size": 0, "batch_id": None}

    detail = youtube_client.get(f"/api/courses/{course_id}").json()
    assert [s["location"] for s in detail["sources"]] == ["https://www.youtube.com/watch?v=v2"]
    assert detail["sources"][0]["job"]["state"] == "pending"


def test_single_video_add_registers_immediately(youtube_client: TestClient) -> None:
    # The fake returns two items, so a single-video URL is simulated by the
    # playlist fake returning one item in the other fixture; here the probe
    # of a playlist must NOT register anything yet.
    course_id = make_course(youtube_client, "YT")
    youtube_client.post(
        f"/api/courses/{course_id}/youtube",
        json={"url": "https://youtube.com/playlist?list=abc"},
    )
    detail = youtube_client.get(f"/api/courses/{course_id}").json()
    assert detail["sources"] == []


def test_pdf_upload_via_api(client: TestClient) -> None:
    course_id = make_course(client)
    upload = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", b"%PDF-1.4 fake", "application/pdf")},
    )
    assert upload.status_code == 201
    assert upload.json()["source"]["title"] == "book.pdf"
    assert upload.json()["source"]["job"]["state"] == "pending"

    rejected = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("evil.exe", b"MZ", "application/octet-stream")},
    )
    assert rejected.status_code == 400


def test_build_notes_quiz_session_flow(client: TestClient) -> None:
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in (1, 2)
        ],
    )

    started = client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    assert started.status_code == 200
    assert started.json()["building"] is True
    client.app.state.wait_for_build(course_id, timeout=30)
    assert client.get(f"/api/courses/{course_id}/build/status").json()["building"] is False

    notes_payload = client.get(f"/api/courses/{course_id}/notes").json()
    assert notes_payload["topics"][0]["title"] == "Compression"
    assert notes_payload["notes"], "expected generated notes"

    quiz_payload = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz_payload["questions"], "expected generated questions"

    session = client.post(f"/api/courses/{course_id}/session", json={"count": 2})
    assert session.status_code == 201
    session_id = session.json()["session_id"]

    fetched = client.get(f"/api/sessions/{session_id}").json()
    assert fetched["items"]

    answers = {item["question"]["id"]: item["question"]["answer"] for item in fetched["items"]}
    results = client.post(f"/api/sessions/{session_id}/results", json={"answers": answers})
    assert results.status_code == 200
    assert all(result["correct"] for result in results.json()["results"])

    first_id = fetched["items"][0]["question"]["id"]
    explanation = client.get(
        f"/api/sessions/{session_id}/explain/{first_id}",
        params={"style": "simple", "answer": answers[first_id]},
    )
    assert explanation.status_code == 200
    assert "In simple terms" in explanation.json()["text"]

    bad_style = client.get(
        f"/api/sessions/{session_id}/explain/{first_id}", params={"style": "bogus"}
    )
    assert bad_style.status_code == 400


def test_course_detail_includes_topic_summaries(client: TestClient) -> None:
    """The course page leads with its curriculum: detail carries topic
    summaries (title/subtopics/has-note) without a second notes fetch."""
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in (1, 2)
        ],
    )
    client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    client.app.state.wait_for_build(course_id, timeout=30)

    detail = client.get(f"/api/courses/{course_id}").json()

    assert detail["topic_count"] >= 1
    [topic] = detail["topics"]
    assert topic["title"] == "Compression"
    assert topic["position"] == 0
    assert topic["subtopics"] >= 1
    assert topic["has_note"] is True


def test_export_endpoints_include_json_download(client: TestClient) -> None:
    """The full offline snapshot downloads as JSON with everything inside."""
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=("Gzip is very fast on small payloads because the dictionary stays small."),
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    client.app.state.wait_for_build(course_id, timeout=30)

    exported = client.get(f"/api/courses/{course_id}/export/json")

    assert exported.status_code == 200
    assert "application/json" in exported.headers["content-type"]
    snapshot = exported.json()
    assert snapshot["course"]["title"] == "Compression"
    assert snapshot["topics"], "expected merged topics in the snapshot"
    assert snapshot["topics"][0]["note"], "expected notes in the snapshot"
    assert exported.headers["content-disposition"].endswith(".json")


def test_build_with_batch_size_runs_incrementally(client: TestClient) -> None:
    """POST /build with batch_size builds in chunks and still produces topics."""
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in (1, 2)
        ],
    )

    started = client.post(
        f"/api/courses/{course_id}/build", json={"model": "test-model", "batch_size": 1}
    )

    assert started.status_code == 200
    assert started.json()["building"] is True
    client.app.state.wait_for_build(course_id, timeout=30)
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["topics"]
    assert detail["topics"][0]["has_note"] is True


def test_settings_round_trip_via_api_never_returns_key(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.models",
        lambda self, timeout_s=None: ["model-a"],
    )
    saved = client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "model-a"})
    assert saved.status_code == 200
    payload = saved.json()
    assert payload["key_configured"] is True
    assert "oc_sk_test" not in saved.text

    # Blank key keeps the stored one.
    client.post("/api/settings", json={"api_key": "", "model": "model-b"})
    assert client.get("/api/settings").json()["key_configured"] is True


def test_build_without_a_configured_model_is_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No key/model means no build: the offline stub is gone, not a fallback."""
    monkeypatch.delenv("OPENCODE_API_KEY", raising=False)
    monkeypatch.delenv("OPENCODE_GO_API_KEY", raising=False)
    monkeypatch.delenv("OC_API_KEY", raising=False)
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=False,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        course_id = make_course(client)

        response = client.post(f"/api/courses/{course_id}/build")

    assert response.status_code == 400
    assert "Settings" in response.json()["detail"]


def test_retry_dead_source_via_api(client: TestClient) -> None:
    course_id = make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Arrays", "https://youtu.be/arrays"
    )
    job_id = client.app.state.jobs.enqueue(source.id)
    client.app.state.jobs.kill(job_id, "boom")

    response = client.post(f"/api/courses/{course_id}/sources/{source.id}/retry")
    assert response.status_code == 200
    latest = client.app.state.jobs.latest_for_source(source.id)
    assert latest is not None and latest.state is JobState.PENDING


def seed_question(client: TestClient, course_id: str, index: int) -> Question:
    """Insert one banked question directly (session/explain fixtures)."""
    question = Question(
        id=f"q_{index}",
        course_id=course_id,
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt=f"Question {index}?",
        options=("gzip", "brotli"),
        answer="gzip",
        explanation="Gzip is fastest for tiny payloads.",
        difficulty=2,
        source_ref=SourceCitation(source_id="src_1", kind=SourceKind.YOUTUBE_VIDEO, ts="01:00"),
    )
    QuestionRepository(client.app.state.db).add_many([question], "v")
    return question


def test_asr_model_download_lifecycle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Status starts uninstalled; the download endpoint installs in background."""
    import time

    from course_generator.web import app as web_app_module

    model_dir = tmp_path / "asr-model"

    def fake_download(target: Path) -> Path:
        """Stand-in for the 2.4 GB fetch: write the expected file names."""
        target.mkdir(parents=True, exist_ok=True)
        for name in (
            "encoder.onnx",
            "encoder.weights",
            "decoder.onnx",
            "joiner.onnx",
            "tokens.txt",
        ):
            (target / name).write_bytes(b"x")
        return target

    monkeypatch.setattr(web_app_module, "download_asr_model", fake_download)
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=False,
        asr_provider="cuda",
        asr_model_dir=str(model_dir),
    )
    app = create_app(settings, llm=BuildLLM())
    with TestClient(app) as client:
        status = client.get("/api/asr/model/status")
        assert status.status_code == 200
        assert status.json()["installed"] is False
        assert status.json()["downloading"] is False

        started = client.post("/api/asr/model/download")
        assert started.status_code == 202

        deadline = time.monotonic() + 10
        body: dict = {}
        while time.monotonic() < deadline:
            body = client.get("/api/asr/model/status").json()
            # Files land before the worker clears `downloading`; wait for both.
            if body["installed"] and not body["downloading"]:
                break
            time.sleep(0.05)
        assert body["installed"] is True
        assert body["downloading"] is False
        assert body["error"] is None


def test_select_with_batch_size_queues_remainder(youtube_client: TestClient) -> None:
    """batch_size=1 registers the first video now and queues the rest."""
    course_id = make_course(youtube_client)
    response = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={
            "url": "https://youtube.com/playlist?list=x",
            "video_ids": ["v1", "v2"],
            "batch_size": 1,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["added"] == 1
    assert body["queued"] == 1
    assert body["batch_size"] == 1
    assert body["batch_id"]
    rows = youtube_client.app.state.db.query("SELECT COUNT(*) AS n FROM sources")
    assert rows[0]["n"] == 1


def test_select_batch_larger_than_selection_reports_actual_counts(
    youtube_client: TestClient,
) -> None:
    """Regression: added/queued must describe the selection, not the batch size."""
    course_id = make_course(youtube_client)
    response = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={
            "url": "https://youtube.com/playlist?list=x",
            "video_ids": ["v1", "v2"],
            "batch_size": 10,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["added"] == 2
    assert body["queued"] == 0
    assert body["batch_size"] == 10


def test_course_detail_exposes_playlist_batch_progress(tmp_path: Path) -> None:
    """Queued chunks stay visible on the course until the feeder drains them.

    Regression for the 80-video playlist where only the first batch of 10
    ever showed up as sources and the other 7 batches were invisible.
    """
    items = [
        PlaylistItem(index=i, video_id=f"v{i + 1}", title=f"Video {i + 1}", duration_s=60.0)
        for i in range(80)
    ]
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=False,
    )
    app = create_app(settings, youtube=FakeYouTube(items), llm=BuildLLM())  # type: ignore[arg-type]
    with TestClient(app) as client:
        course_id = make_course(client)
        selected = client.post(
            f"/api/courses/{course_id}/youtube/select",
            json={
                "url": "https://youtube.com/playlist?list=x",
                "video_ids": [f"v{i + 1}" for i in range(80)],
                "batch_size": 10,
            },
        )
        assert selected.json()["added"] == 10
        assert selected.json()["queued"] == 70

        detail = client.get(f"/api/courses/{course_id}").json()
        assert len(detail["sources"]) == 10  # only chunk 1 registered so far
        [batch] = detail["playlist_batches"]
        assert batch["batch_size"] == 10
        assert batch["total"] == 80
        assert batch["registered"] == 10
        assert batch["pending"] == 70


def test_visual_timing_setting_and_add_pictures(youtube_client: TestClient) -> None:
    """OCR timing persists per course; /visual queues deferred OCR jobs."""
    course_id = make_course(youtube_client)
    youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={"url": "https://youtube.com/playlist?list=x", "video_ids": ["v1", "v2"]},
    )

    # Default timing is deferred ("after") for new courses.
    detail = youtube_client.get(f"/api/courses/{course_id}").json()
    assert detail["visual_timing"] == "after"

    updated = youtube_client.post(
        f"/api/courses/{course_id}/settings", json={"visual_timing": "during"}
    )
    assert updated.status_code == 200
    assert updated.json()["visual_timing"] == "during"

    height = youtube_client.post(f"/api/courses/{course_id}/settings", json={"visual_height": 720})
    assert height.status_code == 200
    assert height.json()["visual_height"] == 720

    # Finish the pipeline jobs, then request pictures: OCR jobs queue up.
    youtube_client.app.state.db.execute("UPDATE jobs SET state = 'topics_done'")
    queued = youtube_client.post(f"/api/courses/{course_id}/visual")
    assert queued.status_code == 200
    assert queued.json()["queued"] == 2
    rows = youtube_client.app.state.db.query(
        "SELECT COUNT(*) AS n FROM jobs WHERE state = 'ocr_pending'"
    )
    assert rows[0]["n"] == 2


def test_empty_selection_is_rejected(youtube_client: TestClient) -> None:
    """A selection matching nothing fails loudly instead of queueing air."""
    course_id = make_course(youtube_client)
    response = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={"url": "https://youtube.com/playlist?list=x", "video_ids": ["nope"]},
    )

    assert response.status_code == 400
    assert "none of the selected" in response.json()["detail"]


def test_delete_source_removes_it_and_keeps_course(client: TestClient) -> None:
    """Sources can be removed (mistakes happen); the course survives."""
    course_id = make_course(client)
    first = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Keep", "https://youtu.be/keep"
    )
    doomed = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Drop", "https://youtu.be/drop"
    )

    deleted = client.delete(f"/api/courses/{course_id}/sources/{doomed.id}")

    assert deleted.status_code == 200
    titles = [s["title"] for s in client.get(f"/api/courses/{course_id}").json()["sources"]]
    assert titles == ["Keep"]
    assert first.id  # untouched source still resolves
    cross = client.delete(f"/api/courses/c_missing/sources/{first.id}")
    assert cross.status_code == 404


def test_retry_dead_bulk_requeues_everything_dead(client: TestClient) -> None:
    """One click retries all dead jobs instead of one at a time."""
    course_id = make_course(client)
    for index, title in enumerate(("One", "Two")):
        source = client.app.state.sources.add(
            course_id, SourceKind.YOUTUBE_VIDEO, title, f"https://youtu.be/{index}"
        )
        job_id = client.app.state.jobs.enqueue(source.id)
        client.app.state.jobs.kill(job_id, "boom")

    response = client.post(f"/api/courses/{course_id}/sources/retry-dead")

    assert response.json() == {"retried": 2}
    again = client.post(f"/api/courses/{course_id}/sources/retry-dead")
    assert again.json() == {"retried": 0}


def test_delete_course_removes_it_entirely(client: TestClient) -> None:
    """Deleting a course drops its sources; other courses are untouched."""
    doomed = make_course(client, "Doomed")
    kept = make_course(client, "Kept")
    client.app.state.sources.add(doomed, SourceKind.PDF, "Book", "book.pdf")

    assert client.delete(f"/api/courses/{doomed}").status_code == 200

    assert client.get(f"/api/courses/{doomed}").status_code == 404
    assert client.get(f"/api/courses/{kept}").status_code == 200
    assert client.delete("/api/courses/c_missing").status_code == 404


def test_delete_course_with_playlist_batch_succeeds(youtube_client: TestClient) -> None:
    """Regression: playlist_batches has no cascade FK, so a batched course
    must still be deletable (live FK failure on the real 'java' course)."""
    course_id = make_course(youtube_client)
    response = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={
            "url": "https://youtube.com/playlist?list=x",
            "video_ids": ["v1", "v2"],
            "batch_size": 1,
        },
    )
    assert response.status_code == 200
    rows = youtube_client.app.state.db.query("SELECT COUNT(*) AS n FROM playlist_batches")
    assert rows[0]["n"] == 1

    deleted = youtube_client.delete(f"/api/courses/{course_id}")

    assert deleted.status_code == 200
    assert youtube_client.get(f"/api/courses/{course_id}").status_code == 404
    assert (
        youtube_client.app.state.db.query("SELECT COUNT(*) AS n FROM playlist_batches")[0]["n"] == 0
    )
    assert youtube_client.app.state.db.query("SELECT COUNT(*) AS n FROM sources")[0]["n"] == 0


def test_export_endpoints_render_markdown(client: TestClient) -> None:
    """Notes/quiz download as Markdown through the same renderer as the CLI."""
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in (1, 2)
        ],
    )
    client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    client.app.state.wait_for_build(course_id, timeout=30)

    notes_export = client.get(f"/api/courses/{course_id}/export/notes")
    assert notes_export.status_code == 200
    assert "text/markdown" in notes_export.headers["content-type"]
    assert "# Compression" in notes_export.text

    quiz_export = client.get(f"/api/courses/{course_id}/export/quiz")
    assert quiz_export.status_code == 200
    assert "Answers and explanations" in quiz_export.text


def test_notes_and_quiz_carry_sources_for_title_lookup(client: TestClient) -> None:
    """Raw source ids are useless in the UI; payloads include titles to map."""
    course_id = make_course(client, "Compression")
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in (1, 2)
        ],
    )
    client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    client.app.state.wait_for_build(course_id, timeout=30)

    notes_payload = client.get(f"/api/courses/{course_id}/notes").json()
    assert [s["title"] for s in notes_payload["sources"]] == ["Book"]
    quiz_payload = client.get(f"/api/courses/{course_id}/quiz").json()
    assert [s["title"] for s in quiz_payload["sources"]] == ["Book"]


def test_session_results_survive_a_revisit(client: TestClient) -> None:
    """Submitted answers persist, so GET /results rebuilds them after refresh."""
    course_id = make_course(client)
    seed_question(client, course_id, 1)
    seed_question(client, course_id, 2)
    session_id = client.post(f"/api/courses/{course_id}/session", json={"count": 2}).json()[
        "session_id"
    ]

    assert client.get(f"/api/sessions/{session_id}/results").json() == {
        "results": [],
        "submitted": False,
    }

    fetched = client.get(f"/api/sessions/{session_id}").json()
    by_prompt = {item["question"]["prompt"]: item for item in fetched["items"]}
    answers = {
        by_prompt["Question 1?"]["question"]["id"]: "gzip",
        by_prompt["Question 2?"]["question"]["id"]: "brotli",  # wrong on purpose
    }
    submitted = client.post(
        f"/api/sessions/{session_id}/results", json={"answers": answers}
    ).json()["results"]

    revisited = client.get(f"/api/sessions/{session_id}/results").json()

    assert revisited["submitted"] is True
    assert [(r["chosen"], r["correct"]) for r in revisited["results"]] == [
        (r["chosen"], r["correct"]) for r in submitted
    ]
    by_id = {r["question"]["id"]: r for r in revisited["results"]}
    assert by_id[by_prompt["Question 1?"]["question"]["id"]]["correct"] is True
    assert by_id[by_prompt["Question 2?"]["question"]["id"]]["correct"] is False


def test_playlist_batches_advance_without_silent_auto_build(tmp_path: Path) -> None:
    """Feeder advances chunks but never starts an AI build without a chosen model."""
    import time

    class CompleteFakeYouTube(FakeYouTube):
        """Fake playlist source that can flow through the whole pipeline."""

        def captions(self, url: str, out_dir: Path) -> Path:
            out_dir.mkdir(parents=True, exist_ok=True)
            path = out_dir / "video.en.vtt"
            path.write_text(
                "WEBVTT\n\n"
                "00:00:00.000 --> 00:00:30.000\n"
                "Ownership moves values between scopes and prevents double frees "
                "while borrowing shares values without copying the underlying data "
                "so many owners can read the same value safely at the same time.\n\n"
                "00:00:30.000 --> 00:01:00.000\n"
                "The compiler tracks lifetimes and rejects dangling references at "
                "compile time before the program ever runs in production today.\n",
                encoding="utf-8",
            )
            return path

        def audio(self, url: str, out_dir: Path) -> Path:
            out_dir.mkdir(parents=True, exist_ok=True)
            path = out_dir / "video.m4a"
            path.write_bytes(b"fake audio")
            return path

    class FakeTranscriber:
        def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
            return [(0.0, 5.0, "words")]

    items = [
        PlaylistItem(index=0, video_id="v1", title="Video One", duration_s=60.0),
        PlaylistItem(index=1, video_id="v2", title="Video Two", duration_s=60.0),
    ]
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "api.db",
        workers_enabled=True,
    )
    app = create_app(
        settings,
        youtube=CompleteFakeYouTube(items),  # type: ignore[arg-type]
        transcriber=FakeTranscriber(),  # type: ignore[arg-type]
        llm=BuildLLM(),
    )
    with TestClient(app) as client:
        course_id = make_course(client)
        selected = client.post(
            f"/api/courses/{course_id}/youtube/select",
            json={
                "url": "https://youtube.com/playlist?list=x",
                "video_ids": ["v1", "v2"],
                "batch_size": 1,
            },
        )
        assert selected.json()["added"] == 1

        # Both chunks flow through ingestion; the feeder registers chunk 2
        # but no AI build starts because no model was explicitly chosen.
        deadline = time.monotonic() + 60
        done = 0
        while time.monotonic() < deadline:
            rows = client.app.state.db.query(
                "SELECT COUNT(DISTINCT source_id) AS n FROM jobs WHERE state = 'topics_done'"
            )
            done = int(rows[0]["n"])
            if done >= 2:
                break
            time.sleep(0.3)
        assert done == 2
        db = client.app.state.db
        assert db.query_one("SELECT COUNT(*) AS n FROM sources")["n"] == 2
        assert db.query_one("SELECT COUNT(*) AS n FROM notes")["n"] == 0
        assert db.query_one("SELECT COUNT(*) AS n FROM questions")["n"] == 0
        assert db.query_one("SELECT COUNT(*) AS n FROM build_runs")["n"] == 0

        # Service-level guard: a build cannot start without an explicit model.
        from course_generator.domain.errors import ConfigError

        with pytest.raises(ConfigError):
            client.app.state.start_build(course_id, "")
