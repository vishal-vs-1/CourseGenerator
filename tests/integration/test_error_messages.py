"""Expected failures reach the browser with their real message."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.errors import (
    CourseGeneratorError,
    PermanentError,
    TransientError,
    ValidationError,
)
from course_generator.domain.models import PlaylistItem
from course_generator.web.app import create_app
from tests.integration.test_learning_flow import make_course
from tests.integration.test_web_courses import FakeYouTube
from tests.support.stub_llm import StubLLM


class BrokenYouTube(FakeYouTube):
    """YouTube adapter that fails with a chosen error."""

    def __init__(self, error: CourseGeneratorError) -> None:
        super().__init__([])
        self.error = error

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        raise self.error


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (PermanentError("yt-dlp is not installed"), 400),
        (TransientError("YouTube is busy"), 503),
        (ValidationError("unusable model output"), 502),
    ],
)
def test_app_errors_are_not_a_bare_500(
    tmp_path: Path, error: CourseGeneratorError, status: int
) -> None:
    """Each error class maps to its own status and keeps its text."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    app = create_app(settings, llm=StubLLM(), youtube=BrokenYouTube(error))  # type: ignore[arg-type]
    with TestClient(app) as client:
        course_id = make_course(client)
        response = client.post(
            f"/api/courses/{course_id}/youtube",
            json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
        )

    assert response.status_code == status
    assert response.json()["detail"] == str(error)
