"""Tests for persisted content-review settings and the settings API contract."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.settings_store import load_stored_llm, save_stored_llm
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


def test_review_settings_roundtrip_and_legacy_file_load(tmp_path: Path) -> None:
    """Review fields persist/round-trip while legacy files load with None defaults."""
    legacy = {"api_key": "oc_sk_old", "model": "model-a", "thinking": "high"}
    (tmp_path / "llm_settings.json").write_text(json.dumps(legacy), encoding="utf-8")

    loaded = load_stored_llm(tmp_path)
    assert loaded.model == "model-a"
    assert loaded.review_mode is None
    assert loaded.reviewer_model is None
    assert loaded.reviewer_thinking is None

    save_stored_llm(
        tmp_path,
        "oc_sk_old",
        "model-a",
        thinking="high",
        review_mode="thorough",
        reviewer_model="reviewer-x",
        reviewer_thinking="xhigh",
    )
    stored = load_stored_llm(tmp_path)
    assert stored.review_mode == "thorough"
    assert stored.reviewer_model == "reviewer-x"
    assert stored.reviewer_thinking == "xhigh"

    # Omitted review kwargs keep previously persisted review settings.
    save_stored_llm(tmp_path, "oc_sk_old", "model-a", thinking=None)
    kept = load_stored_llm(tmp_path)
    assert kept.thinking == "high"
    assert kept.review_mode == "thorough"
    assert kept.reviewer_model == "reviewer-x"
    assert kept.reviewer_thinking == "xhigh"

    # Explicit "off" is stored distinctly from "unset" (None).
    save_stored_llm(tmp_path, "oc_sk_old", "model-a", review_mode="off")
    assert load_stored_llm(tmp_path).review_mode == "off"

    # Empty strings clear reviewer overrides and unset the review mode.
    save_stored_llm(
        tmp_path,
        "oc_sk_old",
        "model-a",
        review_mode="",
        reviewer_model="",
        reviewer_thinking="",
    )
    cleared = load_stored_llm(tmp_path)
    assert cleared.review_mode is None
    assert cleared.reviewer_model is None
    assert cleared.reviewer_thinking is None


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """Settings API app with an offline catalog and no background workers."""
    monkeypatch.setattr(
        "course_generator.web.app.GatewayLLM.catalog",
        lambda self, timeout_s=None: [
            {"id": "model-a", "type": "chat"},
            {"id": "model-b", "type": "chat"},
        ],
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "review_settings.db",
        workers_enabled=False,
    )
    app = create_app(settings, llm=StubLLM())
    with TestClient(app) as test_client:
        yield test_client


def _payload(client: TestClient) -> dict[str, Any]:
    """GET /api/settings JSON payload."""
    response = client.get("/api/settings")
    assert response.status_code == 200
    data: dict[str, Any] = response.json()
    return data


def test_settings_api_review_defaults_and_save_clear_semantics(client: TestClient) -> None:
    """GET defaults review mode to standard; POST saves, keeps omitted, clears blank."""
    fresh = _payload(client)
    assert fresh["review_mode"] == "standard"
    assert fresh["reviewer_model"] is None
    assert fresh["reviewer_thinking"] == "off"

    saved = client.post(
        "/api/settings",
        json={
            "api_key": "oc_sk_test",
            "model": "model-a",
            "thinking": "medium",
            "review_mode": "off",
            "reviewer_model": "model-b",
            "reviewer_thinking": "high",
        },
    )
    assert saved.status_code == 200
    assert saved.json()["review_mode"] == "off"
    assert saved.json()["reviewer_model"] == "model-b"
    assert saved.json()["reviewer_thinking"] == "high"
    data_dir = client.app.state.settings.data_dir
    assert load_stored_llm(data_dir).review_mode == "off"

    # Reviewer-only saves (the frontend form) keep key, model, thinking, and
    # omitted review fields untouched.
    kept = client.post(
        "/api/settings",
        json={"api_key": "", "reviewer_model": "model-a"},
    )
    assert kept.status_code == 200
    body = kept.json()
    assert body["stored_model"] == "model-a"
    assert body["thinking_mode"] == "medium"
    assert body["review_mode"] == "off"
    assert body["reviewer_model"] == "model-a"
    assert body["reviewer_thinking"] == "high"
    assert load_stored_llm(data_dir).model == "model-a"
    assert load_stored_llm(data_dir).thinking == "medium"

    # Explicit empty reviewer fields clear overrides; GET reports the UI default.
    cleared = client.post(
        "/api/settings",
        json={"api_key": "", "reviewer_model": "", "reviewer_thinking": ""},
    )
    assert cleared.status_code == 200
    assert cleared.json()["reviewer_model"] is None
    assert cleared.json()["reviewer_thinking"] == "off"
    assert load_stored_llm(data_dir).reviewer_model is None
    assert load_stored_llm(data_dir).reviewer_thinking is None

    # Explicit mode values persist; blank disables review instead of reverting
    # to the form's standard default.
    thorough = client.post("/api/settings", json={"review_mode": "thorough"})
    assert thorough.status_code == 200
    assert thorough.json()["review_mode"] == "thorough"
    assert load_stored_llm(data_dir).review_mode == "thorough"

    disabled = client.post("/api/settings", json={"review_mode": ""})
    assert disabled.status_code == 200
    assert disabled.json()["review_mode"] == "off"
    assert load_stored_llm(data_dir).review_mode == "off"


def test_settings_api_rejects_invalid_review_choices(client: TestClient) -> None:
    """Unknown review mode or reviewer thinking values fail with HTTP 400."""
    bad_mode = client.post("/api/settings", json={"review_mode": "extreme"})
    assert bad_mode.status_code == 400
    assert "review_mode" in bad_mode.json()["detail"]

    bad_thinking = client.post("/api/settings", json={"reviewer_thinking": "turbo"})
    assert bad_thinking.status_code == 400
    assert "reviewer_thinking" in bad_thinking.json()["detail"]

    saved = client.post("/api/settings", json={"review_mode": "standard"})
    assert saved.status_code == 200
    data_dir = client.app.state.settings.data_dir
    assert load_stored_llm(data_dir).review_mode == "standard"
