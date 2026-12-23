"""Global SQLite FTS5 search route for the Ctrl+K command palette."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query

from ...storage.repos.search import SearchRepository
from ..deps import AppContainer


def build_search_router(container: AppContainer) -> APIRouter:
    """Create the global search route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing ``GET /api/search``.
    """
    router = APIRouter()

    @router.get("/api/search")
    def api_search(
        q: str = "",
        course_id: str | None = None,
        types: str | None = None,
        limit: int = Query(default=25, ge=1, le=100),
    ) -> dict[str, Any]:
        """Search courses, topics/notes, questions, and transcripts grouped by type."""
        allowed: list[str] | None = None
        if types:
            allowed = [token.strip().lower() for token in types.split(",") if token.strip()]
        return SearchRepository(container.db).search_grouped(
            q,
            course_id=course_id or None,
            types=allowed,
            limit=limit,
        )

    return router
