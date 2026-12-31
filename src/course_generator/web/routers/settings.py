"""Settings routes: LLM key/model/thinking, catalog refresh, ASR model status.

Reads/writes the stored LLM settings file, reconciles the persisted gateway
catalog on save/refresh, exposes enriched model metadata for the combobox,
and manages the background Parakeet ASR model download with byte progress/ETA.

Boundaries:
- Never returns the API key; only ``key_configured``/``env_key`` flags.
- ASR download state is per-app in-memory state held on ``AppContainer``.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import asdict
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from ...pipeline.asr import asr_model_installed
from ...settings_store import load_stored_llm, save_stored_llm
from ...setup_check import check_setup
from ..deps import AppContainer

logger = logging.getLogger(__name__)


class _SettingsSave(BaseModel):
    """POST /api/settings body.

    Blank ``api_key``/``thinking`` keep the stored values. ``model`` omitted
    (``None``) keeps the stored model; an explicit empty string clears it; a
    non-empty string replaces it. The same omission/clear semantics apply to
    ``reviewer_model`` and ``reviewer_thinking``; ``review_mode`` omitted
    keeps the stored mode, an explicit empty string disables review (``off``),
    and an explicit mode must be ``off``, ``standard``, or ``thorough``.
    """

    api_key: str = ""
    model: str | None = None
    thinking: str = ""
    review_mode: str | None = None
    reviewer_model: str | None = None
    reviewer_thinking: str | None = None


def _model_catalog_view(container: AppContainer) -> list[dict[str, Any]]:
    """Enriched catalog metadata for the searchable model combobox."""
    items: list[dict[str, Any]] = []
    for raw in container.gateway_models.catalog():
        if not isinstance(raw, dict) or not raw.get("id"):
            continue
        if str(raw.get("type") or "chat").lower() != "chat":
            continue
        caps = raw.get("capabilities") if isinstance(raw.get("capabilities"), dict) else {}
        reasoning_caps = caps.get("reasoning") if isinstance(caps, dict) else None
        reasoning = bool(isinstance(reasoning_caps, dict) and reasoning_caps.get("supported"))
        efforts = (
            [str(effort) for effort in reasoning_caps.get("effort", [])]
            if isinstance(reasoning_caps, dict) and isinstance(reasoning_caps.get("effort"), list)
            else []
        )
        modalities = raw.get("modalities") if isinstance(raw.get("modalities"), dict) else {}
        inputs = modalities.get("input") if isinstance(modalities, dict) else []
        vision = bool(
            isinstance(inputs, list)
            and any(str(m).startswith(("image/", "video/", "application/pdf")) for m in inputs)
        )
        limit = raw.get("limit") if isinstance(raw.get("limit"), dict) else {}
        context = limit.get("context") if isinstance(limit, dict) else None
        cost = raw.get("cost") if isinstance(raw.get("cost"), dict) else {}
        text_cost = cost.get("text") if isinstance(cost, dict) else None
        input_cost = text_cost.get("input") if isinstance(text_cost, dict) else None
        input_price = input_cost.get("price") if isinstance(input_cost, dict) else None
        model_id = str(raw["id"])
        free = model_id.lower().endswith("-free") or input_price == 0
        items.append(
            {
                "id": model_id,
                "label": str(raw.get("name") or model_id),
                "reasoning": reasoning,
                "efforts": efforts,
                "vision": vision,
                "free": free,
                "context": int(context) if isinstance(context, (int, float)) else None,
            }
        )
    return items


def _load_settings_view(
    container: AppContainer,
) -> tuple[Any, bool, list[str], str, bool, str]:
    """Settings state: stored values, model list, configured flag, thinking.

    The model list comes from the persisted gateway catalog (reconciled
    at startup and on refresh) — rendering the page never hits
    the network.
    """
    settings = container.settings
    stored = load_stored_llm(settings.data_dir)
    key = stored.api_key or settings.llm.api_key
    models = container.gateway_models.model_ids() if key else []
    model_error = ""
    effective_model = stored.model or settings.llm.model
    effective_thinking = stored.thinking or settings.llm.thinking_mode
    # A saved model that is no longer in the gateway catalog is not usable:
    # report configured=False while still exposing stored_model as-is so the
    # UI can show "No model selected" and require an explicit replacement.
    model_listed = not models or effective_model in models
    configured = bool(key) and bool(effective_model) and effective_model != "stub" and model_listed
    return (stored, bool(key), models, model_error, configured, effective_thinking)


def _settings_payload(container: AppContainer) -> dict[str, Any]:
    """Assemble the GET/POST /api/settings JSON response body."""
    settings = container.settings
    stored, key_configured, models, model_error, configured, thinking_mode = _load_settings_view(
        container
    )
    return {
        "key_configured": key_configured,
        "env_key": bool(settings.llm.api_key),
        "stored_model": stored.model,
        "env_model": settings.llm.model,
        "thinking_mode": thinking_mode,
        "models": models,
        "model_catalog": _model_catalog_view(container) if key_configured else [],
        "model_error": model_error,
        "configured": configured,
        # Review defaults keep the settings form enabled for new installs;
        # builds only enable review when the mode is explicitly saved or sent.
        "review_mode": stored.review_mode or "standard",
        "reviewer_model": stored.reviewer_model,
        "reviewer_thinking": stored.reviewer_thinking or "off",
    }


_VALID_REVIEW_MODES = frozenset({"off", "standard", "thorough"})
_VALID_REVIEW_THINKING = frozenset({"off", "low", "medium", "high", "xhigh"})


def _persist_settings(
    container: AppContainer,
    api_key_raw: str,
    model_raw: str | None,
    thinking_raw: str = "",
    *,
    review_mode_raw: str | None = None,
    reviewer_model_raw: str | None = None,
    reviewer_thinking_raw: str | None = None,
) -> None:
    """Save key/model/thinking/review settings; clear explanations on model change.

    ``model_raw is None`` keeps the stored model, an explicit blank string
    clears it, and a non-empty string replaces it. There is no automatic
    fallback to the first discovered model. Review fields use the same
    omit/keep and empty/clear semantics, except ``review_mode_raw=""`` which
    explicitly disables review so it cannot silently revert to the form's
    standard default.

    Raises:
        ValueError: An explicit review mode or reviewer thinking level is not
            one of the supported choices.
    """
    settings = container.settings
    stored = load_stored_llm(settings.data_dir)
    key = api_key_raw.strip() or stored.api_key
    chosen_model = stored.model if model_raw is None else model_raw.strip() or None
    chosen_thinking = thinking_raw.strip().lower() or stored.thinking
    chosen_review_mode = stored.review_mode
    if review_mode_raw is not None:
        clean_mode = review_mode_raw.strip().lower()
        if not clean_mode:
            chosen_review_mode = "off"
        elif clean_mode in _VALID_REVIEW_MODES:
            chosen_review_mode = clean_mode
        else:
            raise ValueError("review_mode must be one of: off, standard, thorough")
    chosen_reviewer_model = stored.reviewer_model
    if reviewer_model_raw is not None:
        chosen_reviewer_model = reviewer_model_raw.strip() or None
    chosen_reviewer_thinking = stored.reviewer_thinking
    if reviewer_thinking_raw is not None:
        clean_reviewer_thinking = reviewer_thinking_raw.strip().lower()
        if not clean_reviewer_thinking:
            chosen_reviewer_thinking = None
        elif clean_reviewer_thinking in _VALID_REVIEW_THINKING:
            chosen_reviewer_thinking = clean_reviewer_thinking
        else:
            raise ValueError("reviewer_thinking must be one of: off, low, medium, high, xhigh")
    if key:
        # Reconcile the persisted catalog now (insert new ids, delete
        # removed ones); a failed fetch keeps the stored list.
        try:
            container.sync_gateway_models(key)
        except Exception:
            logger.exception("model sync failed while saving settings")
    save_stored_llm(
        settings.data_dir,
        key,
        chosen_model,
        thinking=chosen_thinking,
        review_mode=chosen_review_mode,
        # Empty string (not None) clears the stored override; None would mean
        # "keep what was stored" to the settings store.
        reviewer_model=chosen_reviewer_model or "",
        reviewer_thinking=chosen_reviewer_thinking or "",
    )
    logger.info(
        "settings saved: model=%s thinking=%s review_mode=%s key_configured=%s",
        chosen_model or "(none)",
        chosen_thinking or "(off)",
        chosen_review_mode or "(unset)",
        bool(key),
    )
    container.runtime_llm.invalidate()
    # Explanations are keyed by question/style/answer/prompt version, so
    # unchanged settings or thinking-only changes keep them cached.
    if key != stored.api_key or chosen_model != stored.model:
        container.db.execute("DELETE FROM explanations")


def _asr_model_status(container: AppContainer) -> dict[str, Any]:
    """Download/install status with byte progress, percentage, and ETA."""
    settings = container.settings
    with container.asr_download_lock:
        installed = asr_model_installed(container.asr_model_dir, settings.asr_provider)
        running = bool(container.asr_download_state["running"])
        downloaded = int(container.asr_download_state["bytes_downloaded"])
        total = int(container.asr_download_state["total_bytes"])
        started = container.asr_download_state["started_ts"]
        error = container.asr_download_state["error"]
    if installed:
        percent = 100
    elif total > 0:
        percent = max(0, min(100, round(100 * downloaded / total)))
    else:
        percent = 0
    eta_seconds: int | None = None
    if running and started is not None and downloaded > 0 and total > downloaded:
        elapsed = max(0.001, time.time() - float(started))
        rate = downloaded / elapsed
        if rate > 0:
            eta_seconds = round((total - downloaded) / rate)
    return {
        "provider": settings.asr_provider,
        "model_dir": str(container.asr_model_dir),
        "installed": installed,
        "downloading": running,
        "error": error,
        "bytes_downloaded": downloaded,
        "total_bytes": total,
        "percent": percent,
        "eta_seconds": eta_seconds,
    }


def _on_asr_progress(container: AppContainer, downloaded: int, total: int) -> None:
    """Record streamed ASR download byte progress for status polling."""
    with container.asr_download_lock:
        container.asr_download_state["bytes_downloaded"] = max(0, int(downloaded))
        container.asr_download_state["total_bytes"] = max(0, int(total))


def _run_asr_download(container: AppContainer) -> None:
    """Fetch the ASR model in the background; failures surface via status."""
    try:
        container.asr_downloader(
            container.asr_model_dir,
            progress_callback=lambda downloaded, total: _on_asr_progress(
                container, downloaded, total
            ),
        )
    except Exception as exc:  # surfaced to the user via the status endpoint
        logger.exception("ASR model download failed")
        with container.asr_download_lock:
            container.asr_download_state["error"] = str(exc)
    finally:
        with container.asr_download_lock:
            container.asr_download_state["running"] = False


def build_settings_router(container: AppContainer) -> APIRouter:
    """Create the settings/model-refresh/ASR route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with settings and ASR model routes registered.
    """
    router = APIRouter()

    @router.get("/api/settings")
    def api_settings() -> dict[str, Any]:
        """Settings status for the form; the key itself is never returned."""
        return _settings_payload(container)

    @router.post("/api/settings")
    def api_save_settings(body: _SettingsSave) -> dict[str, Any]:
        """Persist key/model/thinking/review settings; omitted keeps, empty clears."""
        _persist_settings(
            container,
            body.api_key,
            body.model,
            body.thinking,
            review_mode_raw=body.review_mode,
            reviewer_model_raw=body.reviewer_model,
            reviewer_thinking_raw=body.reviewer_thinking,
        )
        return _settings_payload(container)

    @router.post("/api/settings/models/refresh")
    def api_refresh_models() -> dict[str, Any]:
        """Re-fetch the gateway catalog now and reconcile the stored list.

        Returns the fresh status plus how many models were added/removed.
        A failed fetch is a 502 — the stored list is left untouched.
        """
        try:
            synced = container.sync_gateway_models(None)
        except Exception as exc:
            raise StarletteHTTPException(
                status_code=502, detail=f"model refresh failed: {exc}"
            ) from exc
        if synced is None:
            raise StarletteHTTPException(
                status_code=400, detail="no gateway key configured; save a key first"
            )
        added, removed = synced
        return {"added": added, "removed": removed, **_settings_payload(container)}

    @router.get("/api/setup")
    def api_setup() -> dict[str, Any]:
        """Optional tools, whether each is installed, and how to install it."""
        model_ready = bool(_asr_model_status(container)["installed"])
        return {"items": [asdict(item) for item in check_setup(model_ready)]}

    @router.get("/api/asr/model/status")
    def api_asr_model_status() -> dict[str, Any]:
        """Whether the configured ASR model is downloaded, and download state."""
        return _asr_model_status(container)

    @router.post("/api/asr/model/download", status_code=202)
    def api_asr_model_download() -> dict[str, Any]:
        """Start downloading the ASR model in the background (idempotent).

        Returns current status immediately; poll ``/api/asr/model/status``
        for completion. Caption-less videos fail with download instructions
        until this finishes.
        """
        if _asr_model_status(container)["installed"]:
            return _asr_model_status(container)
        with container.asr_download_lock:
            if container.asr_download_state["running"]:
                return _asr_model_status(container)
            container.asr_download_state["running"] = True
            container.asr_download_state["error"] = None
            container.asr_download_state["bytes_downloaded"] = 0
            container.asr_download_state["total_bytes"] = 0
            container.asr_download_state["started_ts"] = time.time()
        threading.Thread(
            target=_run_asr_download,
            args=(container,),
            name="asr-model-download",
            daemon=True,
        ).start()
        logger.info("ASR model download started -> %s", container.asr_model_dir)
        return _asr_model_status(container)

    return router
