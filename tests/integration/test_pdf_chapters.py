"""Several page ranges of one PDF become separate sources."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.web.app import create_app
from tests.integration.test_learning_flow import make_course
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with a throwaway database and no background workers."""
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _upload(client: TestClient, course_id: str, start: int, end: int) -> None:
    """Upload the same fake book with one page range."""
    response = client.post(
        f"/api/courses/{course_id}/pdf",
        files={"file": ("book.pdf", b"%PDF-1.4 fake", "application/pdf")},
        data={"page_start": str(start), "page_end": str(end)},
    )
    assert response.status_code in (200, 201)


def test_each_chapter_is_stored_once(client: TestClient) -> None:
    """Three ranges give three sources; repeating one adds nothing."""
    course_id = make_course(client, "Book")
    for start, end in ((1, 10), (11, 20), (21, 30), (11, 20)):
        _upload(client, course_id, start, end)

    sources = client.app.state.sources.list(course_id)

    assert [(source.page_start, source.page_end) for source in sources] == [
        (1, 10),
        (11, 20),
        (21, 30),
    ]
