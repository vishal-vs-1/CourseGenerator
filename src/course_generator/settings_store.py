"""Local LLM settings entered from the web UI.

Stored under ``data/`` (gitignored) for a single-user local app. The key is
plaintext on disk by necessity, but it is never committed, rendered back, or
logged. Writes are atomic (temp file + rename) so a concurrent reader can
never observe a truncated file, and a malformed file degrades to "not
configured" instead of failing every settings page load.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

_FILE = "llm_settings.json"


@dataclass(frozen=True)
class StoredLLMSettings:
    """What the settings page persisted, if anything."""

    api_key: str | None = None
    model: str | None = None
    thinking: str | None = None


def load_stored_llm(data_dir: Path) -> StoredLLMSettings:
    """Read saved settings; missing or malformed file means nothing configured."""
    path = data_dir / _FILE
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError:
        return StoredLLMSettings()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        logger.warning("stored LLM settings in %s are malformed; ignoring them", path)
        return StoredLLMSettings()
    if not isinstance(data, dict):
        logger.warning("stored LLM settings in %s have an unexpected shape; ignoring", path)
        return StoredLLMSettings()
    api_key = data.get("api_key")
    model = data.get("model")
    thinking = data.get("thinking")
    return StoredLLMSettings(
        api_key=api_key if isinstance(api_key, str) and api_key else None,
        model=model if isinstance(model, str) and model else None,
        thinking=thinking if isinstance(thinking, str) and thinking else None,
    )


def save_stored_llm(
    data_dir: Path, api_key: str | None, model: str | None, thinking: str | None = None
) -> None:
    """Persist the key/model/thinking (None keeps the stored value) atomically."""
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / _FILE
    if thinking is None:
        thinking = load_stored_llm(data_dir).thinking
    payload = json.dumps({"api_key": api_key, "model": model, "thinking": thinking})
    # Write beside the target, then rename: readers see either the old complete
    # file or the new complete file, never a half-written one.
    fd, tmp_name = tempfile.mkstemp(dir=data_dir, prefix=".llm_settings.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise
