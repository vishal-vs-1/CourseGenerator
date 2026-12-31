"""Integration tests for per-subtopic note sections through API/import."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from course_generator.config import Settings
from course_generator.domain.models import Note, NoteBlock, NoteExample, NoteSection
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.storage.repositories import (
    NotesRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Web app with a throwaway database and no worker threads."""
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "notes_sections.db",
        workers_enabled=False,
    )
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _seed_note(client: TestClient) -> tuple[str, str, Note]:
    """Seed a course/topic with one new-format note and return ids + note."""
    db = client.app.state.db
    course_id = client.post("/api/courses", json={"title": "JavaScript"}).json()["id"]
    topic_id = TopicRepository(db).create_topic(course_id, "Closures", "Scope summary.")
    note = Note(
        topic_id=topic_id,
        summary="Closures retain lexical bindings.",
        key_points=("A closure captures its environment.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(
            NoteSection(
                heading="Captured bindings",
                body="A closure keeps the binding alive.",
                subtopic="Lexical Scope and Free Variables",
                examples=(NoteExample("Counter", "const next = makeCounter();"),),
                diagram={
                    "kind": "flowchart",
                    "mermaid": "flowchart LR\n  A[Scope] --> B[Closure]",
                    "caption": "Closure capture",
                },
                visual_html='<div class="flow">Scope -&gt; Closure</div>',
                visual_caption="Closure capture visual",
            ),
            NoteSection(
                heading="Per-iteration bindings",
                body="let creates a fresh binding each iteration.",
                subtopic="Closures in Loops and Memory Retention",
                examples=(),
                diagram=None,
            ),
        ),
    )
    NotesRepository(db).upsert(note)
    return course_id, topic_id, note


def test_notes_api_and_backup_round_trip_per_section_fields(client: TestClient) -> None:
    """New section fields survive persistence, API, JSON export, and import."""
    course_id, topic_id, _note = _seed_note(client)

    payload = client.get(f"/api/courses/{course_id}/notes").json()
    section = payload["notes"][topic_id]["sections"][0]
    assert section["subtopic"] == "Lexical Scope and Free Variables"
    assert section["examples"] == [{"title": "Counter", "body": "const next = makeCounter();"}]
    assert section["diagram"] == {
        "kind": "flowchart",
        "mermaid": "flowchart LR\n  A[Scope] --> B[Closure]",
        "caption": "Closure capture",
    }
    assert section["visual_html"] == '<div class="flow">Scope -&gt; Closure</div>'
    assert section["visual_caption"] == "Closure capture visual"

    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    snapshot: dict[str, Any] = exported.json()
    exported_section = snapshot["topics"][0]["note"]["sections"][0]
    assert exported_section["subtopic"] == "Lexical Scope and Free Variables"
    assert exported_section["examples"][0]["title"] == "Counter"
    assert exported_section["diagram"]["mermaid"].startswith("flowchart LR")
    assert exported_section["visual_html"] == '<div class="flow">Scope -&gt; Closure</div>'

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_course_id = imported.json()["id"]
    detail = client.get(f"/api/courses/{new_course_id}").json()
    new_topic_id = detail["topics"][0]["id"]
    new_notes = client.get(f"/api/courses/{new_course_id}/notes").json()
    restored = new_notes["notes"][new_topic_id]
    assert restored["sections"][0]["subtopic"] == "Lexical Scope and Free Variables"
    assert restored["sections"][0]["examples"][0]["body"] == "const next = makeCounter();"
    assert restored["sections"][0]["diagram"]["caption"] == "Closure capture"
    assert restored["sections"][0]["visual_html"] == '<div class="flow">Scope -&gt; Closure</div>'
    assert restored["sections"][0]["visual_caption"] == "Closure capture visual"
    assert restored["sections"][1]["subtopic"] == "Closures in Loops and Memory Retention"


def test_manual_note_edit_preserves_subtopic_examples_and_diagram(client: TestClient) -> None:
    """Editing note fields through curation keeps section metadata intact."""
    course_id, topic_id, _note = _seed_note(client)
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Edited summary.",
            "key_points": ["Edited point."],
            "sections": [
                {
                    "heading": "Edited heading",
                    "body": "Edited body.",
                    "subtopic": "Lexical Scope and Free Variables",
                    "examples": [{"title": "Edited example", "body": "x => x + 1"}],
                    "diagram": {
                        "kind": "flowchart",
                        "mermaid": "flowchart LR\n  A --> B",
                        "caption": "Edited diagram",
                    },
                    "visual_html": '<div class="flow">Edited visual</div>',
                    "visual_caption": "Edited visual caption",
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    section = response.json()["note"]["sections"][0]
    assert section["heading"] == "Edited heading"
    assert section["subtopic"] == "Lexical Scope and Free Variables"
    assert section["examples"] == [{"title": "Edited example", "body": "x => x + 1"}]
    assert section["diagram"]["caption"] == "Edited diagram"
    assert section["visual_html"] == '<div class="flow">Edited visual</div>'
    assert section["visual_caption"] == "Edited visual caption"

    stored = NotesRepository(client.app.state.db).get(topic_id)
    assert stored is not None
    assert stored.sections[0].subtopic == "Lexical Scope and Free Variables"
    assert stored.sections[0].examples[0].title == "Edited example"
    assert stored.sections[0].diagram is not None
    assert stored.sections[0].diagram["caption"] == "Edited diagram"
    assert stored.sections[0].visual_html == '<div class="flow">Edited visual</div>'
    assert stored.sections[0].visual_caption == "Edited visual caption"


def test_manual_blocks_persist_export_import_and_reject_unsafe_visuals(
    client: TestClient,
) -> None:
    """Ordered blocks survive PUT note, JSON backup export/import, and visual guards."""
    db = client.app.state.db
    course_id = client.post("/api/courses", json={"title": "Blocks"}).json()["id"]
    topic_id = TopicRepository(db).create_topic(course_id, "Classes", "Objects.")
    response = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Manual block note.",
            "sections": [
                {
                    "heading": "From class to object",
                    "blocks": [
                        {"type": "paragraph", "text": "A class is a blueprint."},
                        {"type": "code", "language": "java", "code": "Cat c = new Cat();"},
                        {
                            "type": "table",
                            "headers": ["Name", "Age"],
                            "rows": [["Milo", "3"]],
                        },
                        {
                            "type": "visual",
                            "visual_html": '<div class="flow">Class to object</div>',
                            "visual_caption": "Flow",
                        },
                        {
                            "type": "self_check",
                            "question": "How many objects?",
                            "answer": "One.",
                        },
                    ],
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    stored = NotesRepository(db).get(topic_id)
    assert stored is not None
    assert [block.type for block in stored.sections[0].blocks] == [
        "paragraph",
        "code",
        "table",
        "visual",
        "self_check",
    ]
    assert stored.sections[0].blocks[2].rows == (("Milo", "3"),)
    assert stored.sections[0].blocks[3].visual_html == '<div class="flow">Class to object</div>'
    assert stored.sections[0].blocks[4].answer == "One."

    exported = client.get(f"/api/courses/{course_id}/export/json")
    assert exported.status_code == 200
    snapshot: dict[str, Any] = exported.json()
    exported_blocks = snapshot["topics"][0]["note"]["sections"][0]["blocks"]
    assert [block["type"] for block in exported_blocks] == [
        "paragraph",
        "code",
        "table",
        "visual",
        "self_check",
    ]
    assert exported_blocks[2]["headers"] == ["Name", "Age"]

    imported = client.post(
        "/api/courses/import",
        files={"file": ("backup.json", exported.content, "application/json")},
    )
    assert imported.status_code == 201
    new_course_id = imported.json()["id"]
    new_topic_id = client.get(f"/api/courses/{new_course_id}").json()["topics"][0]["id"]
    restored = NotesRepository(db).get(new_topic_id)
    assert restored is not None
    assert [block.type for block in restored.sections[0].blocks] == [
        "paragraph",
        "code",
        "table",
        "visual",
        "self_check",
    ]
    assert restored.sections[0].blocks[1].language == "java"
    assert restored.sections[0].blocks[4].question == "How many objects?"

    invalid = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Unsafe visual block.",
            "sections": [
                {
                    "heading": "Bad",
                    "blocks": [
                        {
                            "type": "visual",
                            "visual_html": "<script>alert(1)</script>",
                            "visual_caption": "Bad visual",
                        }
                    ],
                }
            ],
        },
    )
    assert invalid.status_code in {400, 422}


def test_note_word_count_uses_block_text_and_ignores_visual_html_markup() -> None:
    """Progress word counts include block text/captions but not visual HTML/CSS."""
    from course_generator.web.progress import _note_word_count

    note = Note(
        topic_id="t1",
        summary="Summary.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v3",
        sections=(
            NoteSection(
                heading="Heading",
                body="",
                blocks=(
                    NoteBlock(type="paragraph", text="alpha beta"),
                    NoteBlock(
                        type="visual",
                        visual_html=(
                            '<div class="many markup words">ignored markup</div>'
                            "<style>.many{color:red;background:blue}</style>"
                        ),
                        visual_caption="gamma delta",
                    ),
                    NoteBlock(type="example", title="Title", text="epsilon"),
                ),
            ),
        ),
    )

    # summary(1) + heading(1) + paragraph(2) + caption(2) + example title/text(2)
    assert _note_word_count(note) == 8
