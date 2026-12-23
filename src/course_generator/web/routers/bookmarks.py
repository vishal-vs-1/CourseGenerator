"""Per-course topic bookmark routes persisted in SQLite (also in JSON backups)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...storage.repos.bookmarks import BookmarkRepository
from ..deps import AppContainer


def build_bookmarks_router(container: AppContainer) -> APIRouter:
    """Create the bookmark route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing list/add/remove bookmark routes.
    """
    router = APIRouter()

    @router.get("/api/courses/{course_id}/bookmarks")
    def api_list_bookmarks(course_id: str) -> dict[str, Any]:
        """List bookmarked topic ids (and timestamps) for a course."""
        container.courses.get(course_id)
        rows = BookmarkRepository(container.db).list_rows(course_id)
        return {"bookmarks": [row["topic_id"] for row in rows], "items": rows}

    @router.put("/api/courses/{course_id}/bookmarks/{topic_id}")
    def api_add_bookmark(course_id: str, topic_id: str) -> dict[str, Any]:
        """Idempotently bookmark a topic."""
        container.courses.get(course_id)
        BookmarkRepository(container.db).add(course_id, topic_id)
        return {"topic_id": topic_id, "bookmarked": True}

    @router.delete("/api/courses/{course_id}/bookmarks/{topic_id}")
    def api_remove_bookmark(course_id: str, topic_id: str) -> dict[str, Any]:
        """Remove a topic bookmark (idempotent)."""
        container.courses.get(course_id)
        removed = BookmarkRepository(container.db).remove(course_id, topic_id)
        return {"topic_id": topic_id, "bookmarked": False, "removed": removed}

    return router
