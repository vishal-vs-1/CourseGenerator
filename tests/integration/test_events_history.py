"""Integration tests for SSE streaming, build history, telemetry, and stale cleanup."""

from __future__ import annotations

import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.courses.build import BuildReport
from course_generator.domain.enums import SourceKind
from course_generator.storage.db import Database
from course_generator.storage.repos.build_runs import BuildRunRepository
from course_generator.storage.repositories import (
    CourseRepository,
    SourceRepository,
)
from course_generator.web.app import create_app
from course_generator.web.builds import BuildManager
from course_generator.web.events import EventBroker
from tests.support.stub_llm import StubLLM


class _UsageLLM:
    """Minimal LLM stub exposing per-task token usage like GatewayLLM."""

    def __init__(self) -> None:
        self.usage_by_task = {
            "notes": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            "quiz": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
        }


class _FakeBuilder:
    """Builder stub that emits one progress callback and returns fixed counts."""

    def build(self, course_id: str, progress: Any = None, cancelled: Any = None) -> BuildReport:
        if progress is not None:
            progress("notes", 1, 1, "Writing notes (1/1)")
        return BuildReport(topics=1, notes=1, questions=2)

    def regenerate(
        self, course_id: str, progress: Any = None, cancelled: Any = None
    ) -> BuildReport:
        return self.build(course_id, progress, cancelled)

    def build_in_batches(
        self, course_id: str, batch_size: int, progress: Any = None, cancelled: Any = None
    ) -> BuildReport:
        return self.build(course_id, progress, cancelled)


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with isolated DB, workers disabled, and offline stub LLM."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as test_client:
        yield test_client


def test_sse_route_streams_connected_and_published_events(client: TestClient) -> None:
    """GET /api/events yields a connected frame then broker events as SSE frames."""
    with client.stream("GET", "/api/events") as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        lines = response.iter_lines()
        assert next(lines) == "event: connected"
        connected_data = next(lines)
        assert connected_data.startswith("data: ")
        assert '"ok": true' in connected_data
        client.app.state.events.publish("build.started", {"course_id": "c1"}, course_id="c1")
        # Drain blank line after connected frame, then read the published frame.
        for line in lines:
            if line == "event: build.started":
                break
        for line in lines:
            if line.startswith("data: "):
                assert '"course_id": "c1"' in line
                break


def test_build_history_and_telemetry_endpoints(client: TestClient) -> None:
    """Persisted run history and aggregate usage are served over HTTP."""
    course_id = client.post("/api/courses", json={"title": "Runs"}).json()["id"]
    repo = BuildRunRepository(client.app.state.db)
    run_id = repo.create(course_id, "build", model="model-a")
    repo.finish(
        run_id,
        "complete",
        message="Build complete",
        steps=[{"key": "notes", "state": "complete"}],
        usage={"notes": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}},
        topics_count=1,
        notes_count=1,
        questions_count=2,
    )
    history = client.get(f"/api/courses/{course_id}/builds")
    assert history.status_code == 200
    payload = history.json()
    assert payload["total"] == 1
    assert payload["runs"][0]["id"] == run_id
    assert payload["runs"][0]["usage"]["notes"]["total_tokens"] == 15
    assert payload["runs"][0]["topics_count"] == 1

    assert client.get("/api/courses/c_missing/builds").status_code == 404
    telemetry = client.get("/api/telemetry/usage")
    assert telemetry.status_code == 200
    summary = telemetry.json()
    assert summary["by_model"] == [
        {
            "model": "model-a",
            "prompt_tokens": 10,
            "completion_tokens": 5,
            "total_tokens": 15,
        }
    ]
    assert summary["runs_counted"] == 1


def test_stale_running_runs_are_failed_on_app_startup(tmp_path: Path) -> None:
    """Runs left running by a crashed server are marked failed when the app boots."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "web.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=StubLLM())
    db: Database = app.state.db
    course_id = CourseRepository(db).create("Crash").id
    repo = BuildRunRepository(db)
    run_id = repo.create(course_id, "build", model="m")
    assert repo.get(run_id)["status"] == "running"
    with TestClient(app):
        row = BuildRunRepository(app.state.db).get(run_id)
    assert row["status"] == "failed"
    assert row["error"] == "Server restarted during build."


def test_build_manager_persists_run_usage_and_counts(tmp_path: Path) -> None:
    """BuildManager records a run row, progress steps, usage, and final counts."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "runs.db", workers_enabled=False)
    db = Database(settings.db_path)
    try:
        courses = CourseRepository(db)
        sources = SourceRepository(db)
        course = courses.create("Telemetry")
        sources.add(course.id, SourceKind.TEXT_FILE, "notes.md", "upload:notes")
        build_runs = BuildRunRepository(db)
        llm = _UsageLLM()
        broker = EventBroker()
        subscriber = broker.subscribe(course.id)
        manager = BuildManager(
            settings=settings,
            courses=courses,
            sources=sources,
            gateway_models=app_gateway_repo(db),
            llm=llm,
            new_llm=lambda model, thinking: llm,
            new_builder=lambda run_llm: _FakeBuilder(),
            sync_models=lambda: None,
            events=broker,
            build_runs=build_runs,
            course_topics=None,
            notes=None,
            questions=None,
        )
        assert manager.start_build(course.id, model="model-a", thinking="medium") is True
        manager.wait_for_build(course.id, timeout=10)
        deadline = time.monotonic() + 5
        history: dict[str, Any] = {}
        while time.monotonic() < deadline:
            history = build_runs.list_for_course(course.id)
            if history["runs"] and history["runs"][0]["status"] == "complete":
                break
            time.sleep(0.05)
        run = history["runs"][0]
        assert run["status"] == "complete"
        assert run["mode"] == "build"
        assert run["model"] == "model-a"
        assert run["thinking_mode"] == "medium"
        assert run["usage"]["notes"]["total_tokens"] == 15
        assert run["usage"]["quiz"]["total_tokens"] == 30
        assert any(step["key"] == "notes" for step in run["steps"])
        event_names: list[str] = []
        while not subscriber.queue.empty():
            event_names.append(str(subscriber.queue.get_nowait()["event"]))
        assert "build.started" in event_names
        assert "build.progress" in event_names
        assert "build.finished" in event_names
    finally:
        db.close()


def app_gateway_repo(db: Database) -> Any:
    """Construct a gateway-model repository for BuildManager validation."""
    from course_generator.storage.repositories import GatewayModelRepository

    return GatewayModelRepository(db)
