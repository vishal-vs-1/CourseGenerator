"""Tests for per-session file logging setup."""

import logging
from pathlib import Path

from course_generator.logging_setup import configure_logging


def test_configure_logging_writes_session_file(tmp_path: Path) -> None:
    path = configure_logging(tmp_path, "INFO")

    logging.getLogger("course_generator.test").info("hello session log")
    for handler in logging.getLogger().handlers:
        handler.flush()

    assert path.exists()
    assert path.parent == tmp_path / "logs"
    assert "hello session log" in path.read_text(encoding="utf-8")


def test_reconfigure_replaces_previous_session_file(tmp_path: Path) -> None:
    first = configure_logging(tmp_path, "INFO")
    second = configure_logging(tmp_path, "INFO")

    # Only our session handlers count (pytest attaches its own capture handler).
    file_handlers = [
        handler
        for handler in logging.getLogger().handlers
        if isinstance(handler, logging.FileHandler)
        and "session-" in getattr(handler, "baseFilename", "")
    ]
    assert len(file_handlers) == 1  # not accumulating across app creations
    assert second.exists()
    assert first.exists()


def test_invalid_level_name_falls_back_to_info(tmp_path: Path) -> None:
    configure_logging(tmp_path, "SHOUTING")

    assert logging.getLogger().level == logging.INFO
