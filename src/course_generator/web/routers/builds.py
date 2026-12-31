"""Course build routes: start, status, cancel, and global active-build dock.

Thin HTTP layer over ``BuildManager``: validates explicit model selection,
refreshes the gateway catalog before a build when no adapter was injected,
and serializes live progress snapshots.

Boundaries:
- Build execution, threading, cancellation markers, and TTL pruning live in
  ``builds.BuildManager``.
"""

from __future__ import annotations

import logging
from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ...domain.errors import ConfigError
from ..deps import AppContainer
from ..serializers import _note_json, _question_json

logger = logging.getLogger(__name__)


class _RetryReviewRequest(BaseModel):
    """POST /api/courses/{id}/topics/{topic_id}/retry-review optional body."""

    model: str = ""
    review_mode: str = ""
    reviewer_model: str = ""
    reviewer_thinking: str = ""


class _BuildRequest(BaseModel):
    """POST /api/courses/{id}/build body; model must be explicit."""

    model: str = ""
    thinking: str = ""
    # Incremental mode: process sources in batches of this size (0/absent = one-shot build).
    batch_size: int | None = Field(default=None, ge=0)
    # "regenerate" rewrites notes/quiz for existing topics without re-extracting.
    mode: Literal["build", "regenerate"] = "build"
    # Content review overrides for this run only ("" falls back to stored
    # settings, and builds with no stored mode keep review disabled).
    review_mode: str = ""
    reviewer_model: str = ""
    reviewer_thinking: str = ""


def build_builds_router(container: AppContainer) -> APIRouter:
    """Create the build lifecycle route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with build start/status/cancel/active routes registered.
    """
    router = APIRouter()

    @router.post("/api/courses/{course_id}/build")
    def api_build(course_id: str, body: _BuildRequest | None = None) -> dict[str, Any]:
        """Start a background build (idempotent while one is running).

        The JSON body must include an explicit ``model`` chosen by the caller;
        a missing model is rejected instead of silently falling back to the
        saved global default. Optional ``thinking``, ``batch_size``, ``mode``
        (``build`` or ``regenerate``), and review overrides (``review_mode``,
        ``reviewer_model``, ``reviewer_thinking``) apply to this run only.
        """
        container.courses.get(course_id)
        model = body.model.strip() if body else ""
        if not model:
            raise ConfigError(
                "select a model to build with in Course Settings; builds do "
                "not fall back to the saved global model automatically"
            )
        if container.llm_override is None:
            # A model may expire between page load and confirm. Refresh the
            # catalog before validating so that is a clear 400 here instead
            # of failing the background build on its first LLM call. A failed
            # refresh falls back to the stored catalog (gateway itself may
            # still be reachable for chat calls).
            try:
                container.sync_gateway_models(None)
            except Exception:
                logger.exception("pre-build model catalog refresh failed; using stored catalog")
        started = container.builds.start_build(
            course_id,
            model=model,
            thinking=(body.thinking.strip().lower() or None) if body else None,
            batch_size=body.batch_size if body else None,
            mode=body.mode if body else "build",
            review_mode=(body.review_mode.strip() if body else ""),
            reviewer_model=(body.reviewer_model.strip() if body else ""),
            reviewer_thinking=(body.reviewer_thinking.strip().lower() if body else ""),
        )
        return {
            "started": started,
            "building": True,
            "progress": container.builds.snapshot(course_id),
        }

    @router.get("/api/courses/{course_id}/build/status")
    def api_build_status(course_id: str) -> dict[str, Any]:
        """Whether a build is currently running for the course + progress."""
        container.courses.get(course_id)
        return {
            "building": container.builds.is_building(course_id),
            "progress": container.builds.snapshot(course_id),
        }

    @router.post("/api/courses/{course_id}/build/cancel")
    def api_cancel_build(course_id: str) -> dict[str, Any]:
        """Request cooperative cancellation of a running course build."""
        container.courses.get(course_id)
        running = container.builds.request_cancel(course_id)
        return {"cancelling": running, "building": running}

    @router.get("/api/builds/active")
    def api_active_builds() -> dict[str, Any]:
        """Running builds plus recently completed/failed ones for the global dock."""
        return {"builds": container.builds.active_builds()}

    @router.get("/api/courses/{course_id}/builds")
    def api_build_history(
        course_id: str,
        limit: int = Query(default=20, ge=1, le=100),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        """Paginated persisted build history for one course (newest first)."""
        container.courses.get(course_id)
        return container.build_runs.list_for_course(course_id, limit=limit, offset=offset)

    @router.get("/api/telemetry/usage")
    def api_telemetry_usage() -> dict[str, Any]:
        """Aggregate token usage by model/task and average build duration."""
        return container.build_runs.usage_summary()

    @router.get("/api/courses/{course_id}/review-drafts")
    def api_review_drafts(course_id: str) -> dict[str, Any]:
        """List saved unpublished review drafts for one course."""
        container.courses.get(course_id)
        drafts = container.review_drafts.list_for_course(course_id)
        return {
            "drafts": [
                {
                    "topic_id": draft.topic_id,
                    "course_id": draft.course_id,
                    "status": (draft.review or {}).get("status"),
                    "review": draft.review,
                    "updated_at": draft.updated_at,
                }
                for draft in drafts
            ]
        }

    @router.post("/api/courses/{course_id}/topics/{topic_id}/retry-review")
    def api_retry_review(
        course_id: str,
        topic_id: str,
        body: _RetryReviewRequest | None = None,
    ) -> dict[str, Any]:
        """Synchronously re-review a saved draft and promote it when it passes.

        Optional body fields override the primary model and review settings for
        this retry only; omitted values fall back to stored settings. Returns
        404 for unknown courses/topics or a missing draft, 400 when review is
        disabled or configuration is invalid, and 200 with the builder result
        (``ok``/``blocked``/``error``) otherwise.
        """
        container.courses.get(course_id)
        if not any(
            topic.id == topic_id for topic in container.course_topics.course_topics(course_id)
        ):
            raise LookupError(f"topic not found in course: {topic_id}")
        if container.llm_override is None:
            try:
                container.sync_gateway_models(None)
            except Exception:
                logger.exception("pre-retry model catalog refresh failed; using stored catalog")
        result = container.builds.retry_review_topic(
            course_id,
            topic_id,
            model=(body.model.strip() if body else ""),
            review_mode=(body.review_mode.strip() if body else ""),
            reviewer_model=(body.reviewer_model.strip() if body else ""),
            reviewer_thinking=(body.reviewer_thinking.strip().lower() if body else ""),
        )
        payload = {key: value for key, value in result.items() if key not in {"note", "questions"}}
        note = result.get("note")
        if note is not None:
            payload["note"] = _note_json(note)
            payload["questions"] = [
                _question_json(question) for question in result.get("questions", [])
            ]
        return payload

    return router
