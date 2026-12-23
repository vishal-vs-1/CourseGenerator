"""Playlist sync routes: list saved playlists and check for new videos."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...sources.playlist_sync import new_playlist_items
from ...storage.repos.playlists import PlaylistRepository
from ..deps import AppContainer


def _item_json(item: Any) -> dict[str, Any]:
    """Serialize one playlist item for selection/sync payloads."""
    return {
        "index": item.index,
        "video_id": item.video_id,
        "title": item.title,
        "duration_s": item.duration_s,
        "thumbnail_url": item.thumbnail_url,
    }


def build_playlists_router(container: AppContainer) -> APIRouter:
    """Create the playlist sync route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing saved playlist list and sync-check endpoints.
    """
    router = APIRouter()

    @router.get("/api/courses/{course_id}/playlists")
    def api_list_playlists(course_id: str) -> dict[str, Any]:
        """List YouTube playlist URLs remembered for this course."""
        container.courses.get(course_id)
        return {"playlists": PlaylistRepository(container.db).list_for_course(course_id)}

    def _check_one(
        course_id: str, playlist: dict[str, Any], existing_sources: list[Any]
    ) -> dict[str, Any]:
        """Re-enumerate one playlist and return only unregistered videos."""
        repo = PlaylistRepository(container.db)
        items = container.youtube.playlist_items(playlist["url"])
        fresh = new_playlist_items(items, existing_sources)
        repo.touch(playlist["id"])
        updated = repo.get(playlist["id"])
        return {
            **updated,
            "new_items": [_item_json(item) for item in fresh],
            "count": len(fresh),
        }

    @router.post("/api/courses/{course_id}/playlists/check")
    def api_check_all_playlists(course_id: str) -> dict[str, Any]:
        """Check every saved playlist for newly added videos."""
        course = container.courses.get(course_id)
        repo = PlaylistRepository(container.db)
        existing_sources = container.sources.list(course_id)
        results: list[dict[str, Any]] = []
        for playlist in repo.list_for_course(course_id):
            try:
                results.append(_check_one(course_id, playlist, existing_sources))
            except Exception as exc:  # one broken URL must not hide the rest
                results.append(
                    {
                        **playlist,
                        "new_items": [],
                        "count": 0,
                        "error": str(exc),
                    }
                )
        return {
            "course": {"id": course.id, "title": course.title},
            "playlists": results,
            "count": sum(int(item["count"]) for item in results),
        }

    @router.post("/api/courses/{course_id}/playlists/{playlist_id}/check")
    def api_check_playlist(course_id: str, playlist_id: str) -> dict[str, Any]:
        """Check one saved playlist for newly added videos."""
        container.courses.get(course_id)
        repo = PlaylistRepository(container.db)
        playlist = repo.get(playlist_id)
        if playlist["course_id"] != course_id:
            raise LookupError(f"playlist not found in course: {playlist_id}")
        try:
            return _check_one(course_id, playlist, container.sources.list(course_id))
        except Exception as exc:
            raise ValueError(f"playlist check failed: {exc}") from exc

    return router
