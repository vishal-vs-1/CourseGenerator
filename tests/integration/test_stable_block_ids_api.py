"""Integration tests for stable note block and section ids through API edits."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.models import NoteBlock
from course_generator.storage.repositories import NotesRepository, TopicRepository
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Test app with a throwaway database and no worker threads."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "stable_ids.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _seed_topic(client: TestClient) -> tuple[str, str]:
    """Create a course and topic, returning their ids."""
    db = client.app.state.db
    course_id = client.post("/api/courses", json={"title": "Stable IDs"}).json()["id"]
    topic_id = TopicRepository(db).create_topic(course_id, "Closures", "Scope summary.")
    return course_id, topic_id


def test_put_note_preserves_supplied_ids_assigns_unique_fallbacks_and_keeps_section_id(
    client: TestClient,
) -> None:
    """Manual note PUT keeps supplied block ids, fills missing ones, and preserves section id."""
    course_id, topic_id = _seed_topic(client)
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Manual note.",
            "sections": [
                {
                    "id": "sec_custom",
                    "heading": "Mixed ids",
                    "blocks": [
                        {"id": "b1", "type": "paragraph", "text": "First."},
                        {"type": "paragraph", "text": "Second."},
                        {"id": "custom-3", "type": "code", "language": "js", "code": "x();"},
                        {"type": "paragraph", "text": "Fourth."},
                    ],
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    section = response.json()["note"]["sections"][0]
    assert section["id"] == "sec_custom"
    assert [block["id"] for block in section["blocks"]] == ["b1", "b2", "custom-3", "b4"]

    stored = NotesRepository(client.app.state.db).get(topic_id)
    assert stored is not None
    assert stored.sections[0].id == "sec_custom"
    assert [block.id for block in stored.sections[0].blocks] == ["b1", "b2", "custom-3", "b4"]

    # A summary-only edit goes through curation.update_note and must keep ids.
    summary_only = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={"summary": "Edited summary only."},
    )
    assert summary_only.status_code == 200, summary_only.text
    kept = summary_only.json()["note"]["sections"][0]
    assert kept["id"] == "sec_custom"
    assert [block["id"] for block in kept["blocks"]] == ["b1", "b2", "custom-3", "b4"]

    # Missing and duplicate ids still resolve to unique deterministic fallbacks.
    collision = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Collisions.",
            "sections": [
                {
                    "id": "sec_custom",
                    "heading": "Collisions",
                    "blocks": [
                        {"type": "paragraph", "text": "No id first."},
                        {"id": "b1", "type": "paragraph", "text": "Explicit b1."},
                        {"id": "b1", "type": "paragraph", "text": "Duplicate b1."},
                    ],
                }
            ],
        },
    )
    assert collision.status_code == 200, collision.text
    blocks = collision.json()["note"]["sections"][0]["blocks"]
    ids = [block["id"] for block in blocks]
    assert ids == ["b2", "b1", "b3"]
    assert len(set(ids)) == len(ids)


def test_accept_regeneration_persists_block_ids_and_section_id(client: TestClient) -> None:
    """replace_note_and_questions keeps ids from the accepted proposal and fills blanks."""
    course_id, topic_id = _seed_topic(client)
    response = client.post(
        f"/api/courses/{course_id}/topics/{topic_id}/regenerate/accept",
        json={
            "note": {
                "summary": "Accepted note.",
                "key_points": ["Closures capture bindings."],
                "sections": [
                    {
                        "id": "sec_keep",
                        "heading": "Accepted heading",
                        "blocks": [
                            {"id": "b7", "type": "paragraph", "text": "Supplied id."},
                            {"type": "paragraph", "text": "Fallback id."},
                        ],
                    }
                ],
            },
            "questions": [],
        },
    )
    assert response.status_code == 200, response.text
    section = response.json()["note"]["sections"][0]
    assert section["id"] == "sec_keep"
    assert [block["id"] for block in section["blocks"]] == ["b7", "b2"]

    stored = NotesRepository(client.app.state.db).get(topic_id)
    assert stored is not None
    assert stored.sections[0].id == "sec_keep"
    assert stored.sections[0].blocks == (
        NoteBlock(id="b7", type="paragraph", text="Supplied id."),
        NoteBlock(id="b2", type="paragraph", text="Fallback id."),
    )
