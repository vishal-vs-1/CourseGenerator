"""Coverage matrix route exposing subtopic-by-source coverage and gaps."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...courses.coverage import build_coverage
from ..deps import AppContainer


def build_coverage_router(container: AppContainer) -> APIRouter:
    """Create the course coverage route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing ``GET /api/courses/{id}/coverage``.
    """
    router = APIRouter()

    @router.get("/api/courses/{course_id}/coverage")
    def api_coverage(course_id: str) -> dict[str, Any]:
        """Cross-source coverage matrix, gaps per source, and single-source ideas."""
        container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        sources = container.sources.list(course_id)
        return {
            "course_id": course_id,
            **build_coverage(topics, sources),
        }

    return router
