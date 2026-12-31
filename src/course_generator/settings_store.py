"""Local LLM settings entered from the web UI.

Stored under ``data/`` (gitignored) for a single-user local app. The key is
plaintext on disk by necessity, but it is never committed, rendered back, or
logged. Writes are atomic (temp file + rename) so a concurrent reader can
never observe a truncated file, and a malformed file degrades to "not
configured" instead of failing every settings page load.

Review settings (``review_mode``, ``reviewer_model``, ``reviewer_thinking``)
live in the same payload so the settings page can persist the content-review
preferences alongside the primary model selection. Omitted review fields on a
save keep the previously stored values; explicit empty strings clear them.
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
_REVIEW_MODES = frozenset({"off", "standard", "thorough"})
_REVIEW_THINKING_LEVELS = frozenset({"off", "low", "medium", "high", "xhigh"})


class _KeepSetting:
    """Sentinel type distinguishing an omitted review field from a clear."""


_KEEP = _KeepSetting()


@dataclass(frozen=True)
class StoredLLMSettings:
    """What the settings page persisted, if anything."""

    api_key: str | None = None
    model: str | None = None
    thinking: str | None = None
    review_mode: str | None = None
    reviewer_model: str | None = None
    reviewer_thinking: str | None = None


def _clean_text(raw: object) -> str | None:
    """Return a stripped non-empty string from JSON, else None."""
    return raw.strip() or None if isinstance(raw, str) else None


def _clean_choice(raw: object, allowed: frozenset[str]) -> str | None:
    """Normalize a stored enumerated setting, ignoring unknown values."""
    if not isinstance(raw, str):
        return None
    value = raw.strip().lower()
    return value if value in allowed else None


def load_stored_llm(data_dir: Path) -> StoredLLMSettings:
    """Read saved settings; missing or malformed file means nothing configured.

    Args:
        data_dir: Directory holding ``llm_settings.json``.

    Returns:
        Stored settings with absent or malformed fields defaulted to None.
    """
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
        review_mode=_clean_choice(data.get("review_mode"), _REVIEW_MODES),
        reviewer_model=_clean_text(data.get("reviewer_model")),
        reviewer_thinking=_clean_choice(data.get("reviewer_thinking"), _REVIEW_THINKING_LEVELS),
    )


def _resolve_review_mode(value: str | _KeepSetting | None, existing: str | None) -> str | None:
    """Apply save semantics for the review mode field."""
    if isinstance(value, _KeepSetting) or value is None:
        return existing
    cleaned = value.strip().lower()
    return cleaned if cleaned in _REVIEW_MODES else None


def _resolve_reviewer_model(value: str | _KeepSetting | None, existing: str | None) -> str | None:
    """Apply save semantics for the optional reviewer model override."""
    if isinstance(value, _KeepSetting) or value is None:
        return existing
    return value.strip() or None


def _resolve_reviewer_thinking(
    value: str | _KeepSetting | None, existing: str | None
) -> str | None:
    """Apply save semantics for the optional reviewer thinking override."""
    if isinstance(value, _KeepSetting) or value is None:
        return existing
    cleaned = value.strip().lower()
    return cleaned if cleaned in _REVIEW_THINKING_LEVELS else None


def save_stored_llm(
    data_dir: Path,
    api_key: str | None,
    model: str | None,
    thinking: str | None = None,
    *,
    review_mode: str | _KeepSetting | None = _KEEP,
    reviewer_model: str | _KeepSetting | None = _KEEP,
    reviewer_thinking: str | _KeepSetting | None = _KEEP,
) -> None:
    """Persist key/model/thinking/review settings atomically.

    Args:
        data_dir: Directory holding ``llm_settings.json``.
        api_key: Gateway API key (may be None when cleared/absent).
        model: Primary generation model id (may be None).
        thinking: Thinking mode; None keeps the stored value.
        review_mode: ``off``, ``standard``, or ``thorough``; omitted/None keeps
            the stored value, an empty/invalid string clears it.
        reviewer_model: Reviewer model override; omitted/None keeps stored,
            an empty string clears it.
        reviewer_thinking: Reviewer thinking level; omitted/None keeps stored,
            an empty/invalid string clears it.
    """
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / _FILE
    stored = load_stored_llm(data_dir)
    if thinking is None:
        thinking = stored.thinking
    next_review_mode = _resolve_review_mode(review_mode, stored.review_mode)
    next_reviewer_model = _resolve_reviewer_model(reviewer_model, stored.reviewer_model)
    next_reviewer_thinking = _resolve_reviewer_thinking(reviewer_thinking, stored.reviewer_thinking)
    payload = json.dumps(
        {
            "api_key": api_key,
            "model": model,
            "thinking": thinking,
            "review_mode": next_review_mode,
            "reviewer_model": next_reviewer_model,
            "reviewer_thinking": next_reviewer_thinking,
        }
    )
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
