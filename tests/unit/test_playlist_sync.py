"""Unit tests for playlist sync diffing."""

from __future__ import annotations

from course_generator.domain.enums import SourceKind
from course_generator.domain.models import Source
from course_generator.sources.playlist_sync import (
    new_playlist_items,
    youtube_video_id_from_source,
)
from course_generator.sources.ytdlp import PlaylistItem


def _source(video_id: str | None, location: str) -> Source:
    return Source(
        id=f"src_{video_id or 'x'}",
        course_id="c1",
        kind=SourceKind.YOUTUBE_VIDEO,
        title=video_id or "video",
        location=location,
    )


def test_new_playlist_items_returns_only_unregistered_videos() -> None:
    """Existing watch/youtu.be sources are excluded from the new list."""
    sources = [
        _source("v1", "https://www.youtube.com/watch?v=v1"),
        _source("v2", "https://youtu.be/v2"),
        _source(None, "https://example.com/not-youtube"),
    ]
    items = [
        PlaylistItem(index=0, video_id="v1", title="One", duration_s=60.0),
        PlaylistItem(index=1, video_id="v2", title="Two", duration_s=60.0),
        PlaylistItem(index=2, video_id="v3", title="Three", duration_s=90.0),
    ]
    assert [item.video_id for item in new_playlist_items(items, sources)] == ["v3"]
    assert youtube_video_id_from_source(sources[0]) == "v1"
    assert youtube_video_id_from_source(sources[1]) == "v2"
    assert youtube_video_id_from_source(sources[2]) is None
