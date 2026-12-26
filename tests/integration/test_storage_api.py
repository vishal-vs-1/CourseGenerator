"""Integration tests for the storage inspection, open-folder, and cleanup API."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import course_generator.web.routers.storage as storage_routes
from course_generator.config import Settings
from course_generator.domain.enums import SourceKind
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


def _write(path: Path, content: bytes) -> Path:
    """Create parents and write exact bytes; returns the path."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return path


@pytest.fixture()
def storage_env(tmp_path: Path) -> Iterator[tuple[TestClient, Path, Path]]:
    """App with a data directory and database inside a throwaway root."""
    data_dir = tmp_path / "data"
    db_path = data_dir / "storage.db"
    settings = Settings(data_dir=data_dir, db_path=db_path, workers_enabled=False)
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as client:
        yield client, data_dir, db_path


def _make_course(client: TestClient, title: str = "Storage Demo") -> str:
    """Create a course through the API and return its id."""
    response = client.post("/api/courses", json={"title": title})
    assert response.status_code == 201
    return str(response.json()["id"])


def test_storage_paths_breakdown_and_course_usage(
    storage_env: tuple[TestClient, Path, Path],
) -> None:
    """Resolved paths and disjoint size buckets match files on disk."""
    client, data_dir, db_path = storage_env
    course_id = _make_course(client)

    youtube_source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/abc"
    )
    source_dir = data_dir / youtube_source.id
    _write(source_dir / "video.mp4", b"v" * 100)
    _write(source_dir / "audio.m4a", b"a" * 50)
    _write(source_dir / "captions.vtt", b"c" * 20)
    _write(source_dir / "frames" / "frame1.jpg", b"f" * 5)

    upload_blob = _write(data_dir / "uploads" / "blob.mp4", b"u" * 30)
    client.app.state.sources.add(course_id, SourceKind.LOCAL_VIDEO, "Upload", str(upload_blob))
    _write(data_dir / "uploads" / "sidecar.vtt", b"s" * 10)

    models_dir = data_dir / "models" / "parakeet-tdt-0.6b-v2"
    _write(models_dir / "encoder.onnx", b"m" * 70)
    settings_file = _write(data_dir / "llm_settings.json", b'{"api_key": "secret"}')
    _write(data_dir / "logs" / "custom.log", b"l" * 40)

    response = client.get("/api/storage")
    assert response.status_code == 200
    payload = response.json()

    paths = payload["paths"]
    assert paths == {
        "data_dir": str(data_dir.resolve()),
        "db_path": str(db_path.resolve()),
        "llm_settings_path": str(settings_file.resolve()),
        "logs_dir": str((data_dir / "logs").resolve()),
        "models_dir": str(models_dir.resolve()),
    }
    for value in paths.values():
        assert Path(value).is_absolute()

    breakdown = payload["breakdown"]
    assert breakdown["media_bytes"] == 100 + 50 + 30
    assert breakdown["artifacts_bytes"] == 20 + 5 + 10
    assert breakdown["models_bytes"] == 70
    assert breakdown["database_bytes"] > 0
    # The active session log grows as the request itself is logged.
    assert breakdown["logs_bytes"] >= 40
    assert breakdown["logs_bytes"] <= sum(
        item.stat().st_size
        for item in (data_dir / "logs").rglob("*")
        if item.is_file() and not item.is_symlink()
    )
    assert breakdown["total_bytes"] == sum(
        breakdown[key]
        for key in (
            "database_bytes",
            "media_bytes",
            "models_bytes",
            "artifacts_bytes",
            "logs_bytes",
        )
    )

    assert len(payload["courses"]) == 1
    course = payload["courses"][0]
    assert course["course_id"] == course_id
    assert course["title"] == "Storage Demo"
    assert course["bytes"] == 100 + 50 + 20 + 5 + 30
    assert course["media_bytes"] == 100 + 50 + 30


def test_storage_paths_honor_custom_asr_model_dir(tmp_path: Path) -> None:
    """COURSE_ASR_MODEL_DIR override is reflected in paths and model bytes."""
    data_dir = tmp_path / "data"
    db_path = data_dir / "custom.db"
    custom_models = tmp_path / "custom-models"
    _write(custom_models / "model.onnx", b"m" * 55)
    _write(data_dir / "models" / "unused" / "old.onnx", b"o" * 99)
    settings = Settings(
        data_dir=data_dir,
        db_path=db_path,
        workers_enabled=False,
        asr_model_dir=str(custom_models),
    )
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as client:
        response = client.get("/api/storage")
    assert response.status_code == 200
    payload = response.json()
    assert payload["paths"]["models_dir"] == str(custom_models.resolve())
    assert payload["breakdown"]["models_bytes"] == 55
    assert payload["breakdown"]["artifacts_bytes"] == 0


def test_storage_missing_directories_report_zero(
    storage_env: tuple[TestClient, Path, Path],
) -> None:
    """Missing model/media folders do not fail and report zero bytes."""
    client, data_dir, _ = storage_env
    assert not (data_dir / "models").exists()
    response = client.get("/api/storage")
    assert response.status_code == 200
    breakdown = response.json()["breakdown"]
    assert breakdown["models_bytes"] == 0
    assert breakdown["media_bytes"] == 0
    assert breakdown["artifacts_bytes"] == 0
    assert breakdown["database_bytes"] > 0


def test_storage_open_uses_injected_opener(
    storage_env: tuple[TestClient, Path, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Open validates targets and delegates to the injectable OS opener."""
    client, data_dir, _ = storage_env
    opened: list[Path] = []
    monkeypatch.setattr(storage_routes, "open_in_file_manager", opened.append)

    course_id = _make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/abc"
    )
    source_dir = data_dir / source.id
    source_dir.mkdir(parents=True, exist_ok=True)

    for target, expected in (
        ("data", data_dir.resolve()),
        ("logs", (data_dir / "logs").resolve()),
        ("models", (data_dir / "models" / "parakeet-tdt-0.6b-v2").resolve()),
    ):
        response = client.post("/api/storage/open", json={"target": target})
        assert response.status_code == 200
        assert response.json() == {"ok": True, "path": str(expected)}
        assert opened[-1] == expected

    response = client.post("/api/storage/open", json={"target": "course", "course_id": course_id})
    assert response.status_code == 200
    assert response.json() == {"ok": True, "path": str(source_dir.resolve())}
    assert opened[-1] == source_dir.resolve()

    invalid = client.post("/api/storage/open", json={"target": "bogus"})
    assert invalid.status_code == 400
    missing_id = client.post("/api/storage/open", json={"target": "course"})
    assert missing_id.status_code == 400
    missing_course = client.post(
        "/api/storage/open", json={"target": "course", "course_id": "c_missing"}
    )
    assert missing_course.status_code == 404


def test_storage_cleanup_artifacts_preserves_personal_data(
    storage_env: tuple[TestClient, Path, Path],
) -> None:
    """Artifact cleanup removes cache files but never DB/settings/models/media."""
    client, data_dir, db_path = storage_env
    course_id = _make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/abc"
    )
    source_dir = data_dir / source.id
    video = _write(source_dir / "video.mp4", b"v" * 100)
    captions = _write(source_dir / "captions.vtt", b"c" * 20)
    manifest = _write(source_dir / "extracted.json", b"e" * 7)
    settings_file = _write(data_dir / "llm_settings.json", b'{"model": "test"}')
    model_file = _write(data_dir / "models" / "parakeet-tdt-0.6b-v2" / "encoder.onnx", b"m" * 70)
    upload_file = _write(data_dir / "uploads" / "source.md", b"t" * 11)

    response = client.post(
        "/api/storage/cleanup", json={"target": "artifacts", "course_id": course_id}
    )
    assert response.status_code == 200
    assert response.json() == {"freed_bytes": 20 + 7}
    assert not captions.exists()
    assert not manifest.exists()
    assert video.exists()
    assert settings_file.exists()
    assert model_file.exists()
    assert upload_file.exists()
    assert db_path.exists()
    assert client.get(f"/api/courses/{course_id}").status_code == 200


def test_storage_cleanup_media_preserves_db_settings_models_and_shared_uploads(
    storage_env: tuple[TestClient, Path, Path], tmp_path: Path
) -> None:
    """Media cleanup is course-scoped, shared-upload safe, and root-confined."""
    client, data_dir, db_path = storage_env
    course_a = _make_course(client, "Course A")
    course_b = _make_course(client, "Course B")

    source_a = client.app.state.sources.add(
        course_a, SourceKind.YOUTUBE_VIDEO, "Video A", "https://youtu.be/a"
    )
    video_a = _write(data_dir / source_a.id / "video.mp4", b"v" * 100)
    captions_a = _write(data_dir / source_a.id / "captions.vtt", b"c" * 20)

    shared_upload = _write(data_dir / "uploads" / "shared.mp4", b"s" * 30)
    client.app.state.sources.add(course_a, SourceKind.LOCAL_VIDEO, "Shared A", str(shared_upload))
    client.app.state.sources.add(course_b, SourceKind.LOCAL_VIDEO, "Shared B", str(shared_upload))
    own_upload = _write(data_dir / "uploads" / "own.mp4", b"o" * 40)
    client.app.state.sources.add(course_a, SourceKind.LOCAL_VIDEO, "Own A", str(own_upload))

    outside = _write(tmp_path / "outside.mp4", b"x" * 60)
    client.app.state.sources.add(course_a, SourceKind.LOCAL_VIDEO, "Outside", str(outside))
    settings_file = _write(data_dir / "llm_settings.json", b'{"model": "test"}')
    model_file = _write(data_dir / "models" / "parakeet-tdt-0.6b-v2" / "encoder.onnx", b"m" * 70)

    response = client.post("/api/storage/cleanup", json={"target": "media", "course_id": course_a})
    assert response.status_code == 200
    assert response.json() == {"freed_bytes": 100 + 40}
    assert not video_a.exists()
    assert not own_upload.exists()
    assert captions_a.exists()
    assert shared_upload.exists()
    assert outside.exists()
    assert db_path.exists()
    assert settings_file.exists()
    assert model_file.exists()

    # Global media cleanup removes remaining media under data dirs, never models.
    global_response = client.post("/api/storage/cleanup", json={"target": "media"})
    assert global_response.status_code == 200
    assert global_response.json() == {"freed_bytes": 30}
    assert not shared_upload.exists()
    assert outside.exists()
    assert model_file.exists()
    assert settings_file.exists()
    assert db_path.exists()


def test_storage_cleanup_artifacts_global_skips_uploads(
    storage_env: tuple[TestClient, Path, Path],
) -> None:
    """Global artifact cleanup removes source-dir cache, never uploaded blobs."""
    client, data_dir, _ = storage_env
    course_id = _make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/abc"
    )
    media = _write(data_dir / source.id / "video.mp4", b"v" * 10)
    captions = _write(data_dir / source.id / "captions.vtt", b"c" * 7)
    uploaded_sidecar = _write(data_dir / "uploads" / "sidecar.vtt", b"u" * 9)
    uploaded_doc = _write(data_dir / "uploads" / "notes.md", b"n" * 4)

    response = client.post("/api/storage/cleanup", json={"target": "artifacts"})
    assert response.status_code == 200
    assert response.json() == {"freed_bytes": 7}
    assert not captions.exists()
    assert media.exists()
    assert uploaded_sidecar.exists()
    assert uploaded_doc.exists()


def test_storage_cleanup_logs_and_validation(
    storage_env: tuple[TestClient, Path, Path],
) -> None:
    """Log cleanup clears log files; invalid targets and courses are rejected."""
    client, data_dir, _ = storage_env
    course_id = _make_course(client)
    source = client.app.state.sources.add(
        course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://youtu.be/abc"
    )
    artifact = _write(data_dir / source.id / "captions.vtt", b"c" * 12)
    extra_log = _write(data_dir / "logs" / "old-session.log", b"l" * 30)
    nested_log = _write(data_dir / "logs" / "archive" / "older.log", b"o" * 15)
    settings_file = _write(data_dir / "llm_settings.json", b'{"model": "test"}')
    model_file = _write(data_dir / "models" / "parakeet-tdt-0.6b-v2" / "encoder.onnx", b"m" * 70)

    response = client.post("/api/storage/cleanup", json={"target": "logs"})
    assert response.status_code == 200
    freed = response.json()["freed_bytes"]
    # On Windows the active session log stays open and may not be removable.
    assert freed >= 30 + 15
    assert not extra_log.exists()
    assert not nested_log.exists()
    assert (data_dir / "logs").is_dir()
    assert artifact.exists()
    assert settings_file.exists()
    assert model_file.exists()

    assert client.post("/api/storage/cleanup", json={"target": "nope"}).status_code == 400
    assert (
        client.post(
            "/api/storage/cleanup", json={"target": "media", "course_id": "c_missing"}
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/storage/cleanup", json={"target": "artifacts", "course_id": ""}
        ).status_code
        == 400
    )
    traversal = client.post(
        "/api/storage/cleanup", json={"target": "media", "course_id": "../escape"}
    )
    assert traversal.status_code == 404
    assert artifact.exists()
