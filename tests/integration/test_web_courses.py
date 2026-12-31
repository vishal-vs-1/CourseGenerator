"""Integration tests for the SPA-only web app (JSON API under /api/)."""

import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import BuildReport
from course_generator.domain.enums import QuestionOrigin, QuestionType, SegmentKind, SourceKind
from course_generator.domain.errors import ConfigError, TransientError
from course_generator.domain.models import (
    Locator,
    PlaylistItem,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.settings_store import load_stored_llm, save_stored_llm
from course_generator.sources.ytdlp import VideoInfo
from course_generator.storage.repositories import (
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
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
    """Offline stand-in for the yt-dlp adapter used by the web tests."""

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
    """A web app backed by a throwaway database, with no background workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=BuildLLM())
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def youtube_client(tmp_path: Path) -> Iterator[TestClient]:
    """A web app with a two-video fake playlist and no workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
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
    """Create a course through the API; returns its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return response.json()["id"]


def test_healthz(client: TestClient) -> None:
    """Liveness probes answer OK under both paths."""
    response = client.get("/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    # /health is an alias for probes that use the shorter name.
    assert client.get("/health").json() == {"status": "ok"}


def test_index_redirects_to_spa(client: TestClient) -> None:
    """Root lands in the SPA shell, which owns all client routing."""
    response = client.get("/", follow_redirects=False)

    assert response.status_code == 302
    assert response.headers["location"] == "/app"
    # Inline SVG favicon, so browsers never 404 /favicon.ico.
    assert client.get("/favicon.ico").text.startswith("<svg")


def test_unknown_api_route_is_json_404(client: TestClient) -> None:
    """Unknown API paths get JSON errors; unknown pages serve the SPA with 404."""
    response = client.get("/api/no-such-endpoint")

    assert response.status_code == 404
    assert "detail" in response.json()

    page = client.get("/no-such-page", follow_redirects=False)
    assert page.status_code == 404
    assert "text/html" in page.headers["content-type"]
    assert '<div id="root">' in page.text or "<script" in page.text


def test_legacy_deep_links_redirect_into_spa(client: TestClient) -> None:
    """Old /settings and entity URLs keep their destination inside /app."""
    settings = client.get("/settings", follow_redirects=False)
    assert settings.status_code == 302
    assert settings.headers["location"] == "/app/settings"

    course = client.get("/courses/c_123?tab=settings", follow_redirects=False)
    assert course.status_code == 302
    assert course.headers["location"] == "/app/courses/c_123?tab=settings"

    session = client.get("/sessions/s_1/results", follow_redirects=False)
    assert session.status_code == 302
    assert session.headers["location"] == "/app/sessions/s_1/results"


def test_favicon_is_served(client: TestClient) -> None:
    """The inline SVG favicon keeps old bookmarks quiet."""
    response = client.get("/favicon.ico")

    assert response.status_code == 200
    assert "image/svg" in response.headers["content-type"]


def test_create_course_returns_json_and_lists(client: TestClient) -> None:
    """Courses are created and listed through the API."""
    course_id = make_course(client, "Compression")

    payload = client.get("/api/courses").json()
    assert [course["title"] for course in payload["courses"]] == ["Compression"]
    assert payload["courses"][0]["id"] == course_id


def test_missing_course_returns_404(client: TestClient) -> None:
    """Unknown course ids fail as JSON, not a template page."""
    assert client.get("/api/courses/c_missing").status_code == 404
    assert "course not found" in client.get("/api/courses/c_missing").json()["detail"]


def test_settings_save_keeps_key_and_lists_models(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The key is stored but never rendered back; no model is auto-selected."""
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [
            {"id": "model-a", "type": "chat"},
            {"id": "model-b", "type": "chat"},
        ],
    )

    saved = client.post("/api/settings", json={"api_key": "oc_sk_test"})

    assert saved.status_code == 200
    stored = client.app.state.settings.data_dir / "llm_settings.json"
    text = stored.read_text(encoding="utf-8")
    assert "oc_sk_test" in text
    assert saved.json()["stored_model"] is None  # omitted model: never auto-picked
    status = client.get("/api/settings").json()
    assert status["key_configured"] is True
    assert "oc_sk_test" not in client.get("/api/settings").text
    assert "model-a" in status["models"]


def test_settings_can_clear_model_and_omitted_model_keeps_it(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Explicit empty model clears the default; omitting model keeps it."""
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [
            {"id": "model-a", "type": "chat"},
            {"id": "model-b", "type": "chat"},
        ],
    )
    client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "model-a"})
    kept = client.post("/api/settings", json={"api_key": "", "thinking": "high"})
    assert kept.json()["stored_model"] == "model-a"
    cleared = client.post("/api/settings", json={"api_key": "", "model": ""})
    assert cleared.status_code == 200
    assert cleared.json()["stored_model"] is None
    assert cleared.json()["configured"] is False


def test_settings_cache_clears_only_when_key_or_model_changes(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Thinking-only or unchanged saves keep cached explanations."""
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [
            {"id": "model-a", "type": "chat"},
            {"id": "model-b", "type": "chat"},
        ],
    )
    db = client.app.state.db
    course_id = make_course(client, "Cache course")
    topic_id = TopicRepository(db).create_topic(course_id, "Topic", "Summary")
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_cache",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Cache question?",
                options=("a", "b", "c"),
                answer="a",
                explanation="Because a.",
                difficulty=1,
                source_ref=None,
            )
        ],
        PROMPT_VERSION,
    )
    client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "model-a"})

    def insert_explanation() -> None:
        db.execute(
            "INSERT OR REPLACE INTO explanations"
            " (question_id, style, answer_hash, prompt_version, text, created_at)"
            " VALUES ('q_cache', 'simple', 'h', 'v', 'cached', '2026-01-01T00:00:00+00:00')"
        )

    def explanation_count() -> int:
        row = db.query_one("SELECT COUNT(*) AS n FROM explanations")
        return int(row["n"]) if row else 0

    insert_explanation()
    client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "model-a"})
    assert explanation_count() == 1
    client.post("/api/settings", json={"api_key": "", "model": "model-a", "thinking": "high"})
    assert explanation_count() == 1
    # Model change clears cached explanations.
    client.post("/api/settings", json={"api_key": "", "model": "model-b"})
    assert explanation_count() == 0
    # Key change also clears them.
    insert_explanation()
    client.post("/api/settings", json={"api_key": "oc_sk_new", "model": "model-b"})
    assert explanation_count() == 0


def _settings_app(tmp_path: Path) -> Any:
    """API app with a throwaway database and no background workers."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    return create_app(settings, llm=BuildLLM())


def test_settings_model_list_comes_from_startup_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Startup reconciles the catalog once; settings views read the stored list."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    calls: list[int] = []

    def counting_catalog(self, timeout_s: float | None = None) -> list[dict]:
        calls.append(1)
        return [{"id": "model-a", "type": "chat"}]

    monkeypatch.setattr("course_generator.web.app.GatewayLLM.catalog", counting_catalog)

    # Lifespan runs the one startup sync when the test client opens.
    with TestClient(_settings_app(tmp_path)) as live:
        assert len(calls) == 1
        for _ in range(3):
            assert live.get("/api/settings").json()["models"] == ["model-a"]
        assert len(calls) == 1  # views read the DB; no refetch


def test_refresh_catalog_does_not_rewrite_stale_saved_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A catalog refresh updates the list but leaves the saved default untouched."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    catalog = [
        {"id": "muse-ember-1.1-free", "type": "chat"},
        {"id": "muse-ember-1.1", "type": "chat"},
    ]
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [dict(item) for item in catalog],
    )
    save_stored_llm(tmp_path, "test-key", "muse-ember-1.1-free")

    with TestClient(_settings_app(tmp_path)) as live:
        assert live.get("/api/settings").json()["stored_model"] == "muse-ember-1.1-free"
        catalog[:] = [{"id": "muse-ember-1.1", "type": "chat"}, {"id": "other", "type": "chat"}]
        assert live.get("/api/settings").json()["configured"] is True
        refreshed = live.post("/api/settings/models/refresh").json()
        assert refreshed["stored_model"] == "muse-ember-1.1-free"
        assert refreshed["models"] == ["muse-ember-1.1", "other"]
        # The stale saved model stays stored but is no longer considered usable.
        assert refreshed["configured"] is False
        assert load_stored_llm(tmp_path).model == "muse-ember-1.1-free"


def _add_pdf_source(client: TestClient, course_id: str, source_id: str) -> None:
    """Register one PDF source with enough text for extraction tests."""
    source = client.app.state.sources.add(
        course_id, SourceKind.PDF, source_id, f"upload:{source_id}"
    )
    SegmentRepository(client.app.state.db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{source_id}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )


def test_build_in_batches_reports_scaled_progress_with_batch_messages(
    client: TestClient,
) -> None:
    """Batched builds emit progress for every batch and reach 100%."""
    course_id = make_course(client, "Batch progress")
    _add_pdf_source(client, course_id, "batch_a")
    _add_pdf_source(client, course_id, "batch_b")
    events: list[tuple[str, int, int, str]] = []

    client.app.state.builder.build_in_batches(
        course_id,
        batch_size=1,
        progress=lambda stage, done, total, message: events.append((stage, done, total, message)),
    )

    messages = [message for _stage, _done, _total, message in events]
    assert any("Batch 1/2:" in message for message in messages)
    assert any("Batch 2/2:" in message for message in messages)
    # Final batch reaches full scaled units for the last notes/quiz emissions.
    assert any(done == total and total == 200 for _s, done, total, _m in events)
    final_notes = [e for e in events if e[0] == "notes"][-1]
    final_quiz = [e for e in events if e[0] == "quiz"][-1]
    assert final_notes[1] == final_notes[2] == 200
    assert final_quiz[1] == final_quiz[2] == 200


def test_regenerate_progress_ignores_non_regenerate_stage_keys(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regenerate progress accepts only notes/quiz stage keys."""

    def fake_regenerate(
        self: Any, course_id: str, progress: Any = None, cancelled: Any = None
    ) -> BuildReport:
        assert progress is not None
        progress("extract", 1, 1, "should be ignored")
        progress("notes", 1, 1, "Rewriting notes")
        progress("quiz", 1, 1, "Rewriting quiz")
        return BuildReport(topics=1, notes=1, questions=1)

    monkeypatch.setattr("course_generator.courses.build.CourseBuilder.regenerate", fake_regenerate)
    course_id = make_course(client, "Regenerate gate")
    response = client.post(
        f"/api/courses/{course_id}/build", json={"model": "test-model", "mode": "regenerate"}
    )
    assert response.status_code == 200
    client.app.state.wait_for_build(course_id)
    progress = client.get(f"/api/courses/{course_id}").json()["build_progress"]
    assert progress["status"] == "complete"
    assert progress["percent"] == 100
    assert [step["key"] for step in progress["steps"]] == ["notes", "quiz"]
    assert all(step["state"] == "complete" for step in progress["steps"])
    # No extract stage was recorded for a regenerate run.
    assert all(step["key"] != "extract" for step in progress["steps"])


def test_build_requires_explicit_model(client: TestClient) -> None:
    """POST /build never falls back to the saved global model on its own."""
    course_id = make_course(client, "Explicit model required")

    response = client.post(f"/api/courses/{course_id}/build", json={})

    assert response.status_code == 400
    assert "do not fall back" in response.json()["detail"]
    assert client.app.state.is_building(course_id) is False


def test_settings_exposes_enriched_model_catalog(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /api/settings adds model_catalog metadata while keeping models list."""
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [
            {
                "id": "thinker-pro",
                "type": "chat",
                "name": "Thinker Pro",
                "capabilities": {"reasoning": {"supported": True, "effort": ["low", "high"]}},
                "modalities": {"input": ["text", "image/png"], "output": ["text"]},
                "limit": {"context": 1_000_000},
                "cost": {"text": {"input": {"price": 0.5}}},
            },
            {
                "id": "quick-free",
                "type": "chat",
                "name": "Quick Free",
                "capabilities": {"reasoning": {"supported": False}},
                "modalities": {"input": ["text"], "output": ["text"]},
                "limit": {"context": 128_000},
                "cost": {"text": {"input": {"price": 0}}},
            },
        ],
    )
    saved = client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "thinker-pro"})
    assert saved.status_code == 200
    payload = client.get("/api/settings").json()
    assert payload["models"] == ["thinker-pro", "quick-free"]
    catalog = {item["id"]: item for item in payload["model_catalog"]}
    assert catalog["thinker-pro"]["reasoning"] is True
    assert catalog["thinker-pro"]["efforts"] == ["low", "high"]
    assert catalog["thinker-pro"]["vision"] is True
    assert catalog["thinker-pro"]["context"] == 1_000_000
    assert catalog["thinker-pro"]["free"] is False
    assert catalog["quick-free"]["reasoning"] is False
    assert catalog["quick-free"]["vision"] is False
    assert catalog["quick-free"]["free"] is True


def test_asr_download_status_reports_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ASR status exposes byte progress, percent, and ETA while downloading."""
    from course_generator.web.app import create_app as make_app

    release = threading.Event()
    reported = threading.Event()

    def fake_download(model_dir: Any, progress_callback: Any = None) -> Any:
        assert progress_callback is not None
        progress_callback(50, 100)
        reported.set()
        release.wait(timeout=5)
        progress_callback(100, 100)
        return model_dir

    monkeypatch.setattr("course_generator.web.app.download_asr_model", fake_download)
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "asr.db", workers_enabled=False)
    with TestClient(make_app(settings)) as live:
        started = live.post("/api/asr/model/download")
        assert started.status_code == 202
        assert reported.wait(timeout=3)
        status = live.get("/api/asr/model/status").json()
        assert status["downloading"] is True
        assert status["bytes_downloaded"] == 50
        assert status["total_bytes"] == 100
        assert status["percent"] == 50
        assert "eta_seconds" in status
        release.set()
        for _ in range(30):
            current = live.get("/api/asr/model/status").json()
            if not current["downloading"]:
                break
            time.sleep(0.05)
        assert current["downloading"] is False
        assert current["bytes_downloaded"] == 100


def test_settings_refresh_reconciles_add_and_remove(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Refresh inserts new ids, deletes removed ones, and never wipes on failure."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    catalog = [
        {"id": "model-a", "type": "chat"},
        {"id": "model-b", "type": "chat"},
        {"id": "emb", "type": "embedding"},
    ]
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [dict(item) for item in catalog],
    )

    with TestClient(_settings_app(tmp_path)) as live:
        assert live.get("/api/settings").json()["models"] == ["model-a", "model-b"]

        catalog[:] = [{"id": "model-b", "type": "chat"}, {"id": "model-c", "type": "chat"}]
        refreshed = live.post("/api/settings/models/refresh").json()
        # "emb" (embedding entry) was tracked too, and now it is gone as well.
        assert (refreshed["added"], refreshed["removed"]) == (1, 2)
        assert live.get("/api/settings").json()["models"] == ["model-b", "model-c"]

        def failing_catalog(self, timeout_s: float | None = None) -> list[dict]:
            raise TransientError("gateway down")

        monkeypatch.setattr("course_generator.web.app.GatewayLLM.catalog", failing_catalog)
        response = live.post("/api/settings/models/refresh")
        assert response.status_code == 502
        assert "gateway down" in response.json()["detail"]
        # A failed fetch never wipes the stored truth.
        assert live.get("/api/settings").json()["models"] == ["model-b", "model-c"]


def test_settings_refresh_needs_a_key(client: TestClient) -> None:
    """Without any key there is nothing to refresh against."""
    response = client.post("/api/settings/models/refresh")
    assert response.status_code == 400
    assert "no gateway key configured" in response.json()["detail"]


def test_cross_site_post_is_rejected(client: TestClient) -> None:
    """CSRF guard: a cross-origin API POST (evil Origin) gets 403, no row written."""
    response = client.post(
        "/api/courses",
        json={"title": "Pwned"},
        headers={"Origin": "https://evil.example"},
    )

    assert response.status_code == 403
    assert client.app.state.courses.list() == []


def test_non_pdf_upload_is_rejected(client: TestClient) -> None:
    """Only PDFs are accepted as books."""
    course_id = make_course(client)

    upload = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("evil.exe", b"MZ", "application/octet-stream")},
    )

    assert upload.status_code == 400


def test_oversized_session_count_is_rejected(client: TestClient) -> None:
    """Session size limits are enforced by the API schema."""
    course_id = make_course(client)

    response = client.post(f"/api/courses/{course_id}/session", json={"count": 100000})

    assert response.status_code == 422


def test_saving_model_alone_keeps_the_stored_key(client: TestClient) -> None:
    """Blank key on save keeps the stored one; blank model keeps the stored one."""
    client.post("/api/settings", json={"api_key": "oc_sk_test", "model": "free-model"})

    # Blank key field on the follow-up save must keep the stored key.
    client.post("/api/settings", json={"api_key": "", "model": "other-model"})

    saved = client.app.state.settings.data_dir / "llm_settings.json"
    text = saved.read_text(encoding="utf-8")
    assert "oc_sk_test" in text
    assert "other-model" in text


def test_dead_source_can_be_retried_via_api(client: TestClient) -> None:
    """A dead job is re-queued through the retry endpoint."""
    course_id = make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Arrays", "https://youtu.be/arrays"
    )
    job_id = client.app.state.jobs.enqueue(source.id)
    client.app.state.jobs.kill(job_id, "yt-dlp exited with 3221225786")

    response = client.post(f"/api/courses/{course_id}/sources/{source.id}/retry")

    assert response.status_code == 200
    latest = client.app.state.jobs.latest_for_source(source.id)
    assert latest is not None and latest.id != job_id
    assert latest.state.value == "pending"


def test_blank_course_title_is_rejected(client: TestClient) -> None:
    """Empty titles fail validation instead of creating ghost courses."""
    assert client.post("/api/courses", json={"title": "   "}).status_code == 400


def test_pdf_upload_registers_source_and_runs_first_stage(client: TestClient) -> None:
    """Uploads queue a job; workers advance it one stage per claim."""
    course_id = make_course(client)

    upload = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", b"%PDF-1.4 fake", "application/pdf")},
    )

    assert upload.status_code == 201
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["sources"][0]["job"]["state"] == "pending"
    # Workers are disabled in tests, so drive stages by hand.
    assert client.app.state.worker.run_once()
    states = [s["job"]["state"] for s in client.get(f"/api/courses/{course_id}").json()["sources"]]
    assert "media_pending" in states
    assert client.app.state.worker.run_once()
    states = [s["job"]["state"] for s in client.get(f"/api/courses/{course_id}").json()["sources"]]
    assert "ingested" in states


def test_reuploading_same_pdf_does_not_duplicate_jobs(client: TestClient) -> None:
    """The (course, kind, location) unique key makes re-uploads a no-op."""
    course_id = make_course(client)
    files = {"file": ("book.pdf", b"%PDF-1.4 fake", "application/pdf")}

    client.post(f"/api/courses/{course_id}/pdf", files=files)
    client.post(f"/api/courses/{course_id}/pdf", files=files)

    row = client.app.state.db.query_one("SELECT COUNT(*) AS n FROM jobs")
    assert row["n"] == 1


@pytest.mark.integration
def test_uploaded_pdf_reaches_topics_done(client: TestClient) -> None:
    """A real PDF flows through ingestion to topic-ready segments."""
    fitz = pytest.importorskip("fitz")
    course_id = make_course(client, "Book course")

    doc = fitz.open()
    for index in range(3):
        page = doc.new_page()
        page.insert_text((72, 72), f"Page {index + 1} " + "content words " * 40)
    doc.set_toc([[1, "Intro", 1], [1, "Body", 3]])
    pdf_bytes = doc.tobytes()
    doc.close()

    upload = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", pdf_bytes, "application/pdf")},
    )
    assert upload.status_code == 201

    for _ in range(5):
        assert client.app.state.worker.run_once()

    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["sources"][0]["job"]["state"] == "topics_done"
    # Topics are model-decided at build time; ingestion only stores page text.
    rows = client.app.state.db.query("SELECT page_start FROM segments ORDER BY page_start")
    assert [row["page_start"] for row in rows] == [1, 2, 3]
    assert client.app.state.db.query("SELECT COUNT(*) AS n FROM topics")[0]["n"] == 0


def test_only_checked_videos_are_registered(youtube_client: TestClient) -> None:
    """The selection endpoint registers exactly the checked videos."""
    course_id = make_course(youtube_client, "YT")
    playlist = "https://youtube.com/playlist?list=abc"
    probe = youtube_client.post(f"/api/courses/{course_id}/youtube", json={"url": playlist})
    assert [item["video_id"] for item in probe.json()["items"]] == ["v1", "v2"]

    response = youtube_client.post(
        f"/api/courses/{course_id}/youtube/select",
        json={"url": playlist, "video_ids": ["v1"]},
    )

    assert response.status_code == 200
    rows = youtube_client.app.state.db.query("SELECT location FROM sources ORDER BY location")
    assert [row["location"] for row in rows] == ["https://www.youtube.com/watch?v=v1"]


def test_video_upload_with_captions_reaches_topics(client: TestClient) -> None:
    """Local video + VTT sidecar flows through extraction to topics_done."""
    course_id = make_course(client)
    vtt = (
        "WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nfirst caption line\n\n"
        "00:00:06.000 --> 00:00:09.000\nsecond caption line\n"
    )

    upload = client.post(
        f"/api/courses/{course_id}/video",
        files={
            "file": ("lecture.mp4", b"fake video", "video/mp4"),
            "captions": ("lecture.vtt", vtt.encode(), "text/vtt"),
        },
    )

    assert upload.status_code == 201
    for _ in range(5):
        assert client.app.state.worker.run_once()
    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["sources"][0]["job"]["state"] == "topics_done"


def test_build_generates_notes_and_quiz(client: TestClient) -> None:
    """A build extracts topics from content, then generates notes and quiz."""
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

    response = client.post(f"/api/courses/{course_id}/build", json={"model": "muse-ember-1.1"})

    assert response.status_code == 200
    assert response.json()["progress"]["model"] == "muse-ember-1.1"
    # Builds run in the background now; wait for the thread, then read notes.
    client.app.state.wait_for_build(course_id)
    notes_payload = client.get(f"/api/courses/{course_id}/notes").json()
    assert notes_payload["topics"][0]["title"] == "Compression"
    assert notes_payload["notes"], "expected generated notes"
    note = notes_payload["notes"][notes_payload["topics"][0]["id"]]
    assert note["sections"]
    assert note["sections"][0]["subtopic"]
    assert note["sections"][0]["examples"]
    assert note["examples"] == []
    assert "gaps" not in note and "timestamps" not in note
    assert notes_payload["topics"][0]["subtopics"] == [
        {"text": sub["text"]} for sub in notes_payload["topics"][0]["subtopics"]
    ]
    detail = client.get(f"/api/courses/{course_id}").json()
    assert "note" not in detail["topics"][0]
    assert "subtopic_items" not in detail["topics"][0]
    assert detail["topics"][0]["has_note"] is True
    quiz_payload = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz_payload["questions"], "expected generated questions"
    progress = detail["build_progress"]
    assert progress is not None
    assert progress["status"] == "complete"
    assert progress["percent"] == 100
    assert progress["model"] == "muse-ember-1.1"
    assert {step["key"] for step in progress["steps"]} == {
        "extract",
        "merge",
        "outline",
        "notes",
        "quiz",
    }
    assert all(step["state"] == "complete" for step in progress["steps"])
    active = client.get("/api/builds/active").json()["builds"]
    assert any(
        build["course_id"] == course_id
        and build["status"] == "complete"
        and build["model"] == "muse-ember-1.1"
        for build in active
    )


def test_source_file_endpoint_serves_local_downloads_and_reference_links(
    client: TestClient,
) -> None:
    """Downloaded video/PDF files open in a tab; references link locally."""
    course_id = make_course(client, "Local media")
    db = client.app.state.db
    data_dir = client.app.state.settings.data_dir
    youtube = SourceRepository(db).add(
        course_id,
        SourceKind.YOUTUBE_VIDEO,
        "Lesson",
        "https://www.youtube.com/watch?v=abc123",
    )
    video = data_dir / youtube.id / "abc123.mp4"
    video.parent.mkdir(parents=True, exist_ok=True)
    video.write_bytes(b"fake mp4 bytes")
    SourceRepository(db).add_artifact(youtube.id, "video", str(video), "sha-video")
    pdf = SourceRepository(db).add(course_id, SourceKind.PDF, "Book", "upload:book")
    book = data_dir / pdf.id / "book.pdf"
    book.parent.mkdir(parents=True, exist_ok=True)
    book.write_bytes(b"%PDF-1.4 fake")
    topic_id = TopicRepository(db).create_topic(course_id, "Strings", "Types.")
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Immutability",
                covered_by=(youtube.id,),
                refs=(
                    SourceCitation(source_id=youtube.id, kind=SourceKind.YOUTUBE_VIDEO, ts="1:05"),
                ),
            ),
            Subtopic(
                text="StringBuilder",
                covered_by=(pdf.id,),
                refs=(SourceCitation(source_id=pdf.id, kind=SourceKind.PDF, page=14),),
            ),
        ],
    )

    detail = client.get(f"/api/courses/{course_id}").json()
    by_id = {source["id"]: source for source in detail["sources"]}
    assert by_id[youtube.id]["file_url"] == f"/api/courses/{course_id}/sources/{youtube.id}/file"
    assert by_id[pdf.id]["file_url"] == f"/api/courses/{course_id}/sources/{pdf.id}/file"

    video_response = client.get(by_id[youtube.id]["file_url"])
    assert video_response.status_code == 200
    assert video_response.headers["content-type"].startswith("video/mp4")
    assert video_response.headers["content-disposition"].startswith("inline")
    assert video_response.content == b"fake mp4 bytes"

    pdf_response = client.get(by_id[pdf.id]["file_url"])
    assert pdf_response.status_code == 200
    assert pdf_response.headers["content-type"].startswith("application/pdf")
    assert pdf_response.content.startswith(b"%PDF")

    refs = client.get(f"/api/courses/{course_id}/topics/{topic_id}/references").json()["items"]
    assert refs[0]["refs"][0]["url"] == (f"/api/courses/{course_id}/sources/{youtube.id}/file#t=65")
    assert refs[1]["refs"][0]["url"] == (f"/api/courses/{course_id}/sources/{pdf.id}/file#page=14")

    missing = client.get(f"/api/courses/{course_id}/sources/src_missing/file")
    assert missing.status_code == 404


def test_deleting_source_keeps_notes_quizzes_and_drops_dead_references(
    client: TestClient,
) -> None:
    """Removing a source deletes its files/rows but leaves generated content."""
    course_id = make_course(client, "Keep generated")
    db = client.app.state.db
    source = client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "upload:book")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    "Gzip is very fast on small payloads because the dictionary stays small. "
                    "Brotli compresses significantly better for large documents "
                    "with repeated phrases."
                ),
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    build = client.post(f"/api/courses/{course_id}/build", json={"model": "test-model"})
    assert build.status_code == 200
    client.app.state.wait_for_build(course_id)
    notes_before = client.get(f"/api/courses/{course_id}/notes").json()
    quiz_before = client.get(f"/api/courses/{course_id}/quiz").json()
    assert notes_before["topics"] and notes_before["notes"]
    assert quiz_before["questions"]
    topic_id = notes_before["topics"][0]["id"]
    TopicRepository(db).replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Compression",
                covered_by=(source.id,),
                refs=(SourceCitation(source_id=source.id, kind=SourceKind.PDF, page=1),),
            )
        ],
    )
    refs_before = client.get(f"/api/courses/{course_id}/topics/{topic_id}/references").json()
    assert refs_before["items"][0]["refs"][0]["source_id"] == source.id
    artifact_dir = client.app.state.settings.data_dir / source.id
    artifact_dir.mkdir(parents=True, exist_ok=True)
    (artifact_dir / "book.pdf").write_bytes(b"%PDF fake")

    deleted = client.delete(f"/api/courses/{course_id}/sources/{source.id}")
    assert deleted.status_code == 200
    assert not artifact_dir.exists()

    detail = client.get(f"/api/courses/{course_id}").json()
    assert detail["sources"] == []
    notes_after = client.get(f"/api/courses/{course_id}/notes").json()
    quiz_after = client.get(f"/api/courses/{course_id}/quiz").json()
    assert [topic["id"] for topic in notes_after["topics"]] == [
        topic["id"] for topic in notes_before["topics"]
    ]
    assert notes_after["notes"], "notes should survive source removal"
    assert [q["id"] for q in quiz_after["questions"]] == [q["id"] for q in quiz_before["questions"]]
    refs_after = client.get(f"/api/courses/{course_id}/topics/{topic_id}/references").json()
    assert refs_after["items"] == []


def test_regenerate_build_rewrites_notes_and_quiz_without_re_extracting(
    tmp_path: Path,
) -> None:
    """Regenerate rewrites notes/quiz for existing topics and skips extraction."""

    class CountingBuildLLM(BuildLLM):
        def __init__(self) -> None:
            self.extraction_calls = 0

        def complete(self, **kwargs: object) -> object:
            if kwargs.get("schema") is ContentTopicsSchema:
                self.extraction_calls += 1
            return super().complete(**kwargs)  # type: ignore[arg-type]

    llm = CountingBuildLLM()
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "regen.db", workers_enabled=False)
    app = create_app(settings, llm=llm)
    with TestClient(app) as live:
        course_id = make_course(live, "Regenerate course")
        source = live.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(live.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_1",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=(
                        "Gzip is very fast on small payloads because the dictionary stays small. "
                        "Brotli compresses significantly better for large documents "
                        "with repeated phrases."
                    ),
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )
        live.post(f"/api/courses/{course_id}/build", json={"model": "model-a"})
        live.app.state.wait_for_build(course_id)
        before_notes = live.get(f"/api/courses/{course_id}/notes").json()
        before_quiz = live.get(f"/api/courses/{course_id}/quiz").json()
        before_topic_ids = [topic["id"] for topic in before_notes["topics"]]
        before_question_ids = [question["id"] for question in before_quiz["questions"]]
        assert before_topic_ids and before_question_ids
        extractions_before = llm.extraction_calls
        assert extractions_before >= 1

        response = live.post(
            f"/api/courses/{course_id}/build",
            json={"model": "model-b", "mode": "regenerate"},
        )

        assert response.status_code == 200
        assert response.json()["progress"]["mode"] == "regenerate"
        live.app.state.wait_for_build(course_id)
        detail = live.get(f"/api/courses/{course_id}").json()
        progress = detail["build_progress"]
        assert progress["status"] == "complete"
        assert progress["mode"] == "regenerate"
        assert progress["percent"] == 100
        assert [step["key"] for step in progress["steps"]] == ["notes", "quiz"]
        assert all(step["state"] == "complete" for step in progress["steps"])
        assert progress["model"] == "model-b"
        assert "Regenerate complete" in progress["message"]
        # No extraction ran during regenerate and topic ids stayed stable.
        assert llm.extraction_calls == extractions_before
        after_notes = live.get(f"/api/courses/{course_id}/notes").json()
        after_quiz = live.get(f"/api/courses/{course_id}/quiz").json()
        assert [topic["id"] for topic in after_notes["topics"]] == before_topic_ids
        assert after_notes["notes"], "expected rewritten notes"
        assert after_quiz["questions"], "expected rewritten questions"
        assert [question["id"] for question in after_quiz["questions"]] != before_question_ids
        active = live.get("/api/builds/active").json()["builds"]
        assert any(
            build["course_id"] == course_id
            and build["mode"] == "regenerate"
            and build["status"] == "complete"
            for build in active
        )


def test_build_refreshes_catalog_and_rejects_model_expired_before_confirm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A model that left the gateway after page load is rejected before build."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    catalog = [{"id": "model-a", "type": "chat"}, {"id": "model-b", "type": "chat"}]
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [dict(item) for item in catalog],
    )
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "expiry.db", workers_enabled=False)
    with TestClient(create_app(settings)) as live:
        course_id = make_course(live, "Expiry")
        assert live.get("/api/settings").json()["models"] == ["model-a", "model-b"]
        catalog[:] = [{"id": "model-b", "type": "chat"}]

        response = live.post(f"/api/courses/{course_id}/build", json={"model": "model-a"})

        assert response.status_code == 400
        assert "model-a" in response.json()["detail"]
        assert live.app.state.is_building(course_id) is False
        # The pre-build refresh stored the new list so the UI drops model-a.
        assert live.get("/api/settings").json()["models"] == ["model-b"]


def test_failed_build_is_reported_in_progress_and_active_builds(tmp_path: Path) -> None:
    """A background build failure is visible to the course page and global dock."""

    class FailingBuildLLM(BuildLLM):
        def complete(self, **kwargs: object) -> object:
            if kwargs.get("schema") is ContentTopicsSchema:
                return super().complete(**kwargs)
            raise RuntimeError("gateway exploded")

    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "failure.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=FailingBuildLLM())
    with TestClient(app) as failing_client:
        course_id = make_course(failing_client, "Failure course")
        source = failing_client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(failing_client.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_1",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=(
                        "Compression is fast for small payloads and strong for repeated "
                        "documents because it reuses phrases."
                    ),
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )
        response = failing_client.post(
            f"/api/courses/{course_id}/build", json={"model": "test-model"}
        )
        assert response.status_code == 200
        failing_client.app.state.wait_for_build(course_id)

        detail = failing_client.get(f"/api/courses/{course_id}").json()
        progress = detail["build_progress"]
        assert progress is not None
        assert progress["status"] == "failed"
        assert "gateway exploded" in progress["error"]
        assert progress["message"].startswith("Build failed")
        active = failing_client.get("/api/builds/active").json()["builds"]
        assert any(
            build["course_id"] == course_id and build["status"] == "failed" for build in active
        )


def test_mid_build_model_expiry_failure_tells_user_to_pick_a_current_model(
    tmp_path: Path,
) -> None:
    """A model that expires after launch fails cleanly with an actionable hint."""

    class ExpiredModelLLM(BuildLLM):
        def complete(self, **kwargs: object) -> object:
            if kwargs.get("schema") is ContentTopicsSchema:
                return super().complete(**kwargs)  # type: ignore[arg-type]
            raise ConfigError("gateway returned 404 for POST /chat/completions: model not found")

    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "expired.db", workers_enabled=False)
    app = create_app(settings, llm=ExpiredModelLLM())
    with TestClient(app) as live:
        course_id = make_course(live, "Expired model")
        source = live.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(live.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_1",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=(
                        "Compression is fast for small payloads and strong for repeated "
                        "documents because it reuses phrases."
                    ),
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )

        response = live.post(f"/api/courses/{course_id}/build", json={"model": "model-a"})
        assert response.status_code == 200
        live.app.state.wait_for_build(course_id)

        progress = live.get(f"/api/courses/{course_id}").json()["build_progress"]
        assert progress["status"] == "failed"
        assert "Pick a current model in Course Settings" in progress["message"]
        assert "gateway returned 404" in progress["error"]
        active = live.get("/api/builds/active").json()["builds"]
        assert any(
            build["course_id"] == course_id
            and build["status"] == "failed"
            and "Pick a current model" in build["message"]
            for build in active
        )


def test_cancel_running_build_marks_cancelled_without_keeping_changes(
    tmp_path: Path,
) -> None:
    """Cancel stops a running background build at the next checkpoint."""

    started = threading.Event()
    release = threading.Event()

    class BlockingBuildLLM(BuildLLM):
        def complete(self, **kwargs: object) -> object:
            if kwargs.get("schema") is ContentTopicsSchema:
                started.set()
                release.wait(timeout=5)
                return super().complete(**kwargs)
            return super().complete(**kwargs)

    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "cancel.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=BlockingBuildLLM())
    with TestClient(app) as cancel_client:
        course_id = make_course(cancel_client, "Cancellation course")
        source = cancel_client.app.state.sources.add(course_id, SourceKind.PDF, "Book", "book.pdf")
        SegmentRepository(cancel_client.app.state.db).add_many(
            source.id,
            [
                Segment(
                    id="seg_1",
                    source_id=source.id,
                    kind=SegmentKind.PDF_TEXT,
                    text=(
                        "Compression is fast for small payloads and strong for repeated "
                        "documents because it reuses phrases."
                    ),
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )
        no_build = cancel_client.post(f"/api/courses/{course_id}/build/cancel")
        assert no_build.status_code == 200
        assert no_build.json() == {"cancelling": False, "building": False}

        response = cancel_client.post(
            f"/api/courses/{course_id}/build", json={"model": "test-model"}
        )
        assert response.status_code == 200
        assert started.wait(timeout=3)

        status = cancel_client.get(f"/api/courses/{course_id}/build/status").json()
        assert status["building"] is True
        assert status["progress"]["status"] == "running"

        cancel = cancel_client.post(f"/api/courses/{course_id}/build/cancel")
        assert cancel.status_code == 200
        assert cancel.json() == {"cancelling": True, "building": True}
        during = cancel_client.get(f"/api/courses/{course_id}").json()
        assert during["building"] is True
        assert during["build_progress"]["cancel_requested"] is True
        assert "Cancelling" in during["build_progress"]["message"]

        release.set()
        cancel_client.app.state.wait_for_build(course_id)

        detail = cancel_client.get(f"/api/courses/{course_id}").json()
        assert detail["building"] is False
        assert detail["build_progress"]["status"] == "cancelled"
        assert "cancelled" in detail["build_progress"]["message"].lower()
        assert detail["topic_count"] == 0
        # A cancelled extraction must be retried on the next build.
        assert cancel_client.app.state.sources.extracted_source_ids(course_id) == set()
        active = cancel_client.get("/api/builds/active").json()["builds"]
        assert any(
            build["course_id"] == course_id and build["status"] == "cancelled" for build in active
        )
        again = cancel_client.post(f"/api/courses/{course_id}/build/cancel")
        assert again.json() == {"cancelling": False, "building": False}


def test_quiz_session_flow_with_explanations(client: TestClient) -> None:
    """Sessions draw from the bank, grade answers, and explain on demand."""
    course_id = make_course(client, "Compression")
    bank = QuestionRepository(client.app.state.db)
    first, second = (
        Question(
            id=f"q_{index}",
            course_id=course_id,
            topic_id=None,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt=f"Question {index}?",
            options=("gzip", "brotli", "zstd"),
            answer="gzip",
            explanation="Gzip is the fastest for tiny payloads.",
            difficulty=2,
            source_ref=None,
        )
        for index in (1, 2)
    )
    bank.add_many([first, second], "v")

    session_response = client.post(f"/api/courses/{course_id}/session", json={"count": 2})
    assert session_response.status_code == 201
    session_id = session_response.json()["session_id"]
    fetched = client.get(f"/api/sessions/{session_id}").json()
    prompts = [item["question"]["prompt"] for item in fetched["items"]]
    assert "Question 1?" in prompts and "Question 2?" in prompts

    results = client.post(
        f"/api/sessions/{session_id}/results",
        json={"answers": {first.id: "gzip", second.id: "zstd"}},
    )
    outcomes = {(r["question"]["id"], r["correct"]) for r in results.json()["results"]}
    assert outcomes == {(first.id, True), (second.id, False)}

    explain = client.get(
        f"/api/sessions/{session_id}/explain/{first.id}",
        params={"style": "simple", "answer": "gzip"},
    )
    assert explain.status_code == 200
    assert "In simple terms" in explain.json()["text"]


def test_quiz_payload_lists_topics_and_session_respects_topic_selection(client: TestClient) -> None:
    """Choosing topics restricts the session pool to their questions."""
    course_id = make_course(client, "Compression")
    topics = TopicRepository(client.app.state.db)
    gzip_topic = topics.create_topic(course_id, "Gzip", "Fast on small payloads.")
    brotli_topic = topics.create_topic(course_id, "Brotli", "Dense for large documents.")
    bank = QuestionRepository(client.app.state.db)
    questions = [
        Question(
            id=f"q_{topic_name}",
            course_id=course_id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt=f"{topic_name} question?",
            options=("a", "b", "c"),
            answer="a",
            explanation="because",
            difficulty=2,
            source_ref=None,
        )
        for topic_name, topic_id in (
            ("gzip", gzip_topic),
            ("brotli", brotli_topic),
            ("brotli_2", brotli_topic),
        )
    ]
    bank.add_many(questions, "v")

    quiz = client.get(f"/api/courses/{course_id}/quiz").json()
    assert quiz["topics"] == [
        {"id": gzip_topic, "title": "Gzip"},
        {"id": brotli_topic, "title": "Brotli"},
    ]

    session = client.post(
        f"/api/courses/{course_id}/session",
        json={"topic_ids": [brotli_topic]},
    )
    assert session.status_code == 201
    fetched = client.get(f"/api/sessions/{session.json()['session_id']}").json()
    assert {item["question"]["id"] for item in fetched["items"]} == {"q_brotli", "q_brotli_2"}

    whole_bank = client.post(f"/api/courses/{course_id}/session", json={})
    assert whole_bank.status_code == 201
    whole_fetched = client.get(f"/api/sessions/{whole_bank.json()['session_id']}").json()
    assert {item["question"]["id"] for item in whole_fetched["items"]} == {
        "q_gzip",
        "q_brotli",
        "q_brotli_2",
    }


def test_session_rejects_topic_selection_with_no_questions(client: TestClient) -> None:
    """Selecting only topics that have no questions fails clearly."""
    course_id = make_course(client, "Compression")
    db = client.app.state.db
    topics = TopicRepository(db)
    empty_topic = topics.create_topic(course_id, "Empty", "Nothing yet.")
    other_topic = topics.create_topic(course_id, "Gzip", "Has questions.")
    # A second topic with a question keeps the empty selection a real subset
    # (selecting every course topic normalizes to the whole-bank scope).
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_gzip",
                course_id=course_id,
                topic_id=other_topic,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Gzip question?",
                options=("a", "b"),
                answer="a",
                explanation="because",
                difficulty=2,
                source_ref=None,
            )
        ],
        "v",
    )
    response = client.post(
        f"/api/courses/{course_id}/session",
        json={"count": 1, "topic_ids": [empty_topic]},
    )
    assert response.status_code == 400
    assert "selected topics" in response.json()["detail"]


def test_short_answer_grading_ignores_case_and_punctuation(client: TestClient) -> None:
    """Typed short answers are normalized before grading."""
    from course_generator.domain.models import Question

    course_id = make_course(client, "Compression")
    QuestionRepository(client.app.state.db).add_many(
        [
            Question(
                id="q_short",
                course_id=course_id,
                topic_id=None,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.SHORT,
                prompt="Which compressor is fastest for tiny payloads?",
                options=(),
                answer="gzip",
                explanation="CPU cost dominates.",
                difficulty=1,
                source_ref=None,
            )
        ],
        "v",
    )
    session = client.post(f"/api/courses/{course_id}/session", json={"count": 1}).json()
    results = client.post(
        f"/api/sessions/{session['session_id']}/results",
        json={"answers": {"q_short": "  GZIP! "}},
    )
    assert results.status_code == 200
    assert results.json()["results"][0]["correct"] is True
