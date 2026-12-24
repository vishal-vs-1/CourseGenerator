"""Add pictures must queue video sources only."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.enums import SourceKind
from course_generator.web.app import create_app
from tests.integration.test_learning_flow import make_course
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with a throwaway database and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def test_only_videos_are_queued_for_ocr(client: TestClient) -> None:
    """PDF, audio, text, and article sources keep their finished job."""
    course_id = make_course(client)
    sources = client.app.state.sources
    video = sources.add(course_id, SourceKind.YOUTUBE_VIDEO, "Video", "https://example.com/v")
    others = [
        sources.add(course_id, kind, kind.value, f"upload:{kind.value}")
        for kind in (
            SourceKind.PDF,
            SourceKind.AUDIO,
            SourceKind.TEXT_FILE,
            SourceKind.WEB_ARTICLE,
        )
    ]

    response = client.post(f"/api/courses/{course_id}/visual", json={})

    assert response.json() == {"queued": 1}
    jobs = client.app.state.jobs
    assert jobs.latest_for_source(video.id) is not None
    assert all(jobs.latest_for_source(source.id) is None for source in others)
