"""Unit test for thumbnail URLs in the playlist probe API payload.

The app is wired with a fake YouTube adapter so the JSON serializer's
``thumbnail_url`` field is verified without touching the network.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.models import PlaylistItem
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


class _FakeYouTube:
    """Playlist stub with explicit and fallback thumbnail URLs."""

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        """Return two playlist entries with preview URLs for serialization."""
        return [
            PlaylistItem(
                index=0,
                video_id="v1",
                title="Video One",
                duration_s=60.0,
                thumbnail_url="https://i.ytimg.com/vi/v1/mqdefault.jpg",
            ),
            PlaylistItem(
                index=1,
                video_id="v2",
                title="Video Two",
                duration_s=120.0,
                thumbnail_url="https://example.test/v2.jpg",
            ),
        ]


def test_playlist_probe_includes_thumbnail_url(tmp_path: Path) -> None:
    """POST /youtube playlist items carry thumbnail_url for the selection UI."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "thumb.db",
        workers_enabled=False,
    )
    app = create_app(settings, youtube=_FakeYouTube(), llm=StubLLM())  # type: ignore[arg-type]
    with TestClient(app) as client:
        course_response = client.post("/api/courses", json={"title": "YT"})
        assert course_response.status_code == 201
        course_id = course_response.json()["id"]
        response = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://youtube.com/playlist?list=x"},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["type"] == "playlist"
    assert [item["thumbnail_url"] for item in payload["items"]] == [
        "https://i.ytimg.com/vi/v1/mqdefault.jpg",
        "https://example.test/v2.jpg",
    ]
