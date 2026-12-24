"""The setup check says what is missing and how to install it."""

from __future__ import annotations

import importlib.util
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.setup_check import check_setup
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.mark.parametrize("found", [True, False])
def test_tools_are_found_or_reported_missing(monkeypatch: pytest.MonkeyPatch, found: bool) -> None:
    """Every item follows what is really on the computer."""
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: object() if found else None)
    monkeypatch.setattr(shutil, "which", lambda name: f"/bin/{name}" if found else None)

    items = check_setup(speech_model_installed=found, platform="linux")

    assert [item.installed for item in items] == [found] * 6
    assert all(item.fix and item.needed_for for item in items)


@pytest.mark.parametrize(
    ("platform", "command"),
    [("win32", "winget"), ("darwin", "brew"), ("linux", "apt")],
)
def test_commands_match_the_system(platform: str, command: str) -> None:
    """A Windows user must not be told to run apt."""
    fixes = {item.key: item.fix for item in check_setup(False, platform)}

    assert command in fixes["ffmpeg"]
    assert command in fixes["ocr"]


def test_setup_route_returns_the_list(tmp_path: Path) -> None:
    """The Settings page reads this route."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "app.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as client:
        body = client.get("/api/setup").json()

    keys = [item["key"] for item in body["items"]]
    assert keys == ["youtube", "pdf", "ffmpeg", "speech_engine", "speech_model", "ocr"]
