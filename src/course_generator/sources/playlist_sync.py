"""Pure helpers for checking a YouTube playlist for newly added videos."""

from __future__ import annotations

from collections.abc import Sequence
from urllib.parse import parse_qs, urlparse

from ..domain.models import PlaylistItem, Source


def youtube_video_id_from_source(source: Source) -> str | None:
    """Extract a YouTube video id from a source row's location or metadata.

    Args:
        source: Stored source row.

    Returns:
        Video id if the source looks like a YouTube video, else None.
    """
    location = source.location or ""
    parsed = urlparse(location)
    if parsed.netloc.endswith("youtu.be"):
        candidate = parsed.path.strip("/").split("/")[0]
        return candidate or None
    query = parse_qs(parsed.query)
    values = query.get("v")
    if values:
        return values[0] or None
    return None


def new_playlist_items(
    items: Sequence[PlaylistItem], sources: Sequence[Source]
) -> list[PlaylistItem]:
    """Return playlist items whose video id is not already a course source.

    Args:
        items: Freshly enumerated playlist items.
        sources: Existing course sources.

    Returns:
        Items not yet registered, preserving playlist order.
    """
    existing = {
        video_id
        for source in sources
        if (video_id := youtube_video_id_from_source(source)) is not None
    }
    return [item for item in items if item.video_id not in existing]
