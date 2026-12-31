"""Unit tests for validated structured note diagrams and their renderers."""

from __future__ import annotations

import io
import zipfile
from collections.abc import Sequence
from typing import Any, TypeVar, cast

import pytest
from pydantic import BaseModel, ValidationError

from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
    NoteSection,
    Subtopic,
)
from course_generator.domain.note_blocks import (
    block_from_dict,
    block_plain_text,
    block_to_dict,
)
from course_generator.llm.schemas import (
    NoteBlockSchema,
    NotesSchema,
    StructuredDiagramSchema,
)
from course_generator.notes.generator import generate_note
from course_generator.notes.structured_diagram import (
    normalize_structured_diagram,
    ring_point,
    structured_diagram_error,
    structured_diagram_plain_text,
)
from course_generator.ports.llm import Message
from course_generator.render.docx import render_docx
from course_generator.render.html import render_html
from course_generator.render.markdown import render_notes
from course_generator.render.obsidian import render_obsidian_zip
from course_generator.render.structured_diagram import render_structured_diagram

T = TypeVar("T", bound=BaseModel)

FLOW = {
    "version": 1,
    "kind": "flow",
    "nodes": [
        {"id": "request", "label": "Request"},
        {"id": "check", "label": "Token available?"},
        {"id": "allow", "label": "Consume one token and forward"},
        {"id": "reject", "label": "Return HTTP 429"},
    ],
    "edges": [
        {"from": "request", "to": "check"},
        {"from": "check", "to": "allow", "label": "Yes"},
        {"from": "check", "to": "reject", "label": "No"},
    ],
}

STEP_TRACE = {
    "version": 1,
    "kind": "step_trace",
    "initial_state": "Bucket has 4 of 4 tokens",
    "events": [
        {"label": "Refill", "state": "Bucket has 5 tokens"},
        {"label": "Request at second 16", "state": "Bucket has 4 tokens"},
    ],
    "resulting_state": "Bucket has 4 tokens",
    "outcome": "The sixth request passes.",
}

RING = {
    "version": 1,
    "kind": "ring",
    "direction": "clockwise",
    "servers": [
        {"id": "s1", "label": "Server A (physical 10.0.0.1)", "position": 40},
        {"id": "s2", "label": "Server B (physical 10.0.0.2)", "position": 200},
    ],
    "keys": [
        {"id": "k1", "label": "Key 25", "position": 25},
        {"id": "k2", "label": "Key 100", "position": 100},
    ],
}


def test_flow_normalizes_and_builds_accessible_text() -> None:
    normalized = normalize_structured_diagram(FLOW)
    assert normalized is not None
    assert normalized["kind"] == "flow"
    assert normalized["edges"][1] == {"from": "check", "to": "allow", "label": "Yes"}

    text = structured_diagram_plain_text(normalized)
    assert "Flow: Request; Token available?" in text
    assert "Token available? to allow" not in text
    assert "Token available? to Consume one token and forward (Yes)" in text
    assert "Token available? to Return HTTP 429 (No)" in text


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"nodes": []}, "at least one node"),
        ({"edges": [{"from": "request", "to": "missing"}]}, "edge to unknown node"),
        ({"edges": [{"from": "request", "to": "request"}]}, "cannot connect node"),
        (
            {
                "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                "edges": [],
            },
            "needs directed edges",
        ),
        (
            {
                "nodes": [
                    {"id": "a", "label": "A"},
                    {"id": "b", "label": "B"},
                    {"id": "c", "label": "C"},
                ],
                "edges": [{"from": "a", "to": "b"}],
            },
            "unconnected node",
        ),
        ({"nodes": [{"id": "a", "label": ""}]}, "label must not be empty"),
        (
            {
                "nodes": [{"id": "a", "label": "A", "group": "missing"}],
                "groups": [{"id": "g", "label": "G"}],
                "edges": [],
            },
            "references unknown group",
        ),
        ({"nodes": [{"id": "bad id!", "label": "A"}]}, "short id"),
    ],
)
def test_flow_validation_rejects_bad_shapes(patch: dict[str, Any], message: str) -> None:
    payload = {**FLOW, **patch}
    error = structured_diagram_error(payload)
    assert error is not None
    assert message in error


def test_step_trace_validates_resulting_state_transition() -> None:
    normalized = normalize_structured_diagram(STEP_TRACE)
    assert normalized is not None
    text = structured_diagram_plain_text(normalized)
    assert "Initial state: Bucket has 4 of 4 tokens." in text
    assert "Request at second 16: Bucket has 4 tokens" in text
    assert "Outcome: The sixth request passes." in text

    bad = {**STEP_TRACE, "resulting_state": "Bucket has 3 tokens"}
    assert "must match the last event's state" in (structured_diagram_error(bad) or "")


def test_ring_derives_owner_and_honors_unavailable_server() -> None:
    normalized = normalize_structured_diagram(RING)
    assert normalized is not None
    assert normalized["keys"][0]["owner"] == "s1"
    assert normalized["keys"][1]["owner"] == "s2"

    after_failure = normalize_structured_diagram({**RING, "unavailable": "s1"})
    assert after_failure is not None
    # Key 25 previously moved to s1; after s1 fails it belongs to s2.
    assert after_failure["keys"][0]["owner"] == "s2"
    assert after_failure["keys"][1]["owner"] == "s2"
    text = structured_diagram_plain_text(after_failure)
    assert "Server A (physical 10.0.0.1) at 40 degrees (unavailable)" in text
    assert "Key 25 at 25 degrees is owned by Server B" in text

    counterclockwise = normalize_structured_diagram({**RING, "direction": "counterclockwise"})
    assert counterclockwise is not None
    assert counterclockwise["keys"][0]["owner"] == "s2"
    assert counterclockwise["keys"][1]["owner"] == "s1"


def test_ring_validation_rejects_bad_positions_and_ownership() -> None:
    bad_owner = {
        **RING,
        "keys": [{"id": "k1", "label": "Key 25", "position": 25, "owner": "s2"}],
    }
    assert "does not match ring ownership" in (structured_diagram_error(bad_owner) or "")

    duplicate_server = {
        **RING,
        "servers": [
            {"id": "s1", "label": "A", "position": 40},
            {"id": "s2", "label": "B", "position": 40},
        ],
    }
    assert "duplicate server position" in (structured_diagram_error(duplicate_server) or "")

    out_of_range = {
        **RING,
        "keys": [{"id": "k1", "label": "Key", "position": 360}],
    }
    assert "between 0 and 359" in (structured_diagram_error(out_of_range) or "")

    unavailable_owner = {
        **RING,
        "unavailable": "s1",
        "keys": [{"id": "k1", "label": "Key 25", "position": 25, "owner": "s1"}],
    }
    assert "unavailable" in (structured_diagram_error(unavailable_owner) or "")

    all_down = {
        **RING,
        "servers": [{"id": "s1", "label": "A", "position": 40}],
        "unavailable": "s1",
        "keys": [{"id": "k1", "label": "Key", "position": 25}],
    }
    assert "available server" in (structured_diagram_error(all_down) or "")


def test_kind_aliases_are_accepted_by_schema() -> None:
    schema = StructuredDiagramSchema.model_validate({**FLOW, "kind": "architecture"})
    assert schema.kind == "flow"
    schema = StructuredDiagramSchema.model_validate({**STEP_TRACE, "kind": "state-trace"})
    assert schema.kind == "step_trace"
    schema = StructuredDiagramSchema.model_validate({**RING, "kind": "hash ring"})
    assert schema.kind == "ring"

    with pytest.raises(ValidationError):
        StructuredDiagramSchema.model_validate({**FLOW, "version": 2})


def test_ring_point_matches_clock_angles() -> None:
    assert ring_point(0, 100) == (180.0, 80.0)
    assert ring_point(90, 100) == (280.0, 180.0)
    assert ring_point(180, 100) == (180.0, 280.0)


def test_renderer_escapes_labels_and_renders_all_three_kinds() -> None:
    flow = render_structured_diagram(
        {
            **FLOW,
            "nodes": [
                {"id": "a", "label": "<script>alert(1)</script> & A"},
                {"id": "b", "label": "B"},
            ],
            "edges": [{"from": "a", "to": "b", "label": "<No>"}],
        }
    )
    assert "&lt;script&gt;alert(1)&lt;/script&gt; &amp; A" in flow
    assert "&lt;No&gt;" in flow
    assert "<script" not in flow
    assert 'role="img"' in flow
    assert "aria-label=" in flow

    trace = render_structured_diagram(STEP_TRACE)
    assert "structured-trace" in trace
    assert "Initial state:" in trace and "Outcome:" in trace

    ring = render_structured_diagram(RING)
    assert "<svg" in ring
    assert "structured-ring-server" in ring
    assert "Key 25 at 25 degrees" in ring
    assert render_structured_diagram({"kind": "flow"}) == ""


def test_block_codec_round_trips_structured_diagram_and_prefers_it() -> None:
    block = NoteBlock(
        type="visual",
        visual_caption="Token bucket decision",
        diagram=cast(dict[str, object], normalize_structured_diagram(FLOW)),
    )
    payload = block_to_dict(block)
    assert payload["diagram"] == normalize_structured_diagram(FLOW)

    restored = block_from_dict(payload, validate_visual=True)
    assert restored.diagram == normalize_structured_diagram(FLOW)
    assert "Token available?" in block_plain_text(restored)

    # Invalid structured data drops cleanly while legacy visual data survives.
    mixed = block_from_dict(
        {
            "type": "visual",
            "visual_html": "<div>Legacy</div>",
            "visual_caption": "Legacy",
            "diagram": {"version": 1, "kind": "flow", "nodes": []},
        },
        validate_visual=True,
    )
    assert mixed.diagram is None
    assert mixed.visual_html == "<div>Legacy</div>"

    preferred = block_from_dict(
        {
            "type": "visual",
            "visual_html": "<div>Legacy</div>",
            "diagram": FLOW,
        },
        validate_visual=True,
    )
    assert preferred.diagram is not None
    assert preferred.visual_html == ""


def test_note_block_schema_exposes_structured_diagram() -> None:
    parsed = NoteBlockSchema.model_validate(
        {"type": "visual", "visual_caption": "Bucket", "diagram": FLOW}
    )
    assert parsed.diagram is not None
    assert parsed.diagram.kind == "flow"

    with pytest.raises(ValidationError):
        NoteBlockSchema.model_validate({"type": "visual", "diagram": {"kind": "flow"}})


class _DiagramLLM:
    """Minimal fake returning one note with a structured visual block."""

    def __init__(self, result: NotesSchema) -> None:
        self.result = result
        self.calls: list[tuple[str, str, list[Message], type[BaseModel]]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Return the configured note schema."""
        self.calls.append((task, prompt_version, list(messages), schema))
        if schema is not NotesSchema:
            raise AssertionError(f"unexpected schema {schema.__name__}")
        return cast(T, self.result)


def test_generate_note_preserves_structured_diagram_in_visual_block() -> None:
    topic = CourseTopic(
        id="t1",
        course_id="c1",
        title="Rate Limiter Design",
        summary="",
        position=0,
        subtopics=(Subtopic("Token bucket", ("src_1",), ()),),
    )
    schema = NotesSchema(
        summary="A token bucket permits bursts while capping the long-run request rate.",
        sections=[
            {
                "subtopic": "Token bucket",
                "heading": "Token bucket refill and rejection",
                "blocks": [
                    {
                        "type": "paragraph",
                        "text": "Each request consumes one token when one is available.",
                    },
                    {
                        "type": "visual",
                        "visual_caption": "Request decision",
                        "diagram": FLOW,
                    },
                ],
            }
        ],
        key_points=["Requests fail with HTTP 429 when the bucket is empty."],
    )
    llm = _DiagramLLM(schema)

    note = generate_note(topic, llm, excerpts={"src_1": "Token bucket limits requests."})

    visual = note.sections[0].blocks[1]
    assert visual.type == "visual"
    assert visual.diagram == normalize_structured_diagram(FLOW)
    assert visual.visual_html == ""
    assert visual.visual_caption == "Request decision"


def _note_with_diagram() -> tuple[list[CourseTopic], dict[str, Note]]:
    topics = [
        CourseTopic("t1", "c1", "Rate Limiter Design", "Limit requests.", 0, ()),
    ]
    blocks = (
        NoteBlock(
            type="paragraph",
            text="A request consumes a token when available.",
        ),
        NoteBlock(
            type="visual",
            visual_caption="Request decision flow",
            diagram=cast(dict[str, object], normalize_structured_diagram(FLOW)),
        ),
        NoteBlock(
            type="visual",
            visual_caption="Token bucket refill trace",
            diagram=cast(dict[str, object], normalize_structured_diagram(STEP_TRACE)),
        ),
        NoteBlock(
            type="visual",
            visual_caption="Hash ring after failure",
            diagram=cast(
                dict[str, object],
                normalize_structured_diagram({**RING, "unavailable": "s1"}),
            ),
        ),
    )
    notes = {
        "t1": Note(
            topic_id="t1",
            summary="Token buckets allow bursts and reject excess requests.",
            key_points=("The bucket refills over time.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="v1",
            sections=(NoteSection(heading="Token bucket", body="", blocks=blocks),),
        )
    }
    return topics, notes


def test_exports_render_structured_diagrams_safely_in_all_formats() -> None:
    topics, notes = _note_with_diagram()

    html = render_html("Rate Limiter", topics, notes)
    assert "structured-diagram-visual structured-flow" in html
    assert "structured-trace" in html
    assert "<svg" in html and "structured-ring" in html
    assert "Consume one token and forward" in html
    assert "Initial state:" in html
    assert "Visual unavailable" not in html
    assert '<div class="note-visual"' in html

    markdown = render_notes("Rate Limiter", topics, notes)
    assert "structured-diagram-visual structured-flow" in markdown
    assert "Request decision flow" in markdown
    assert "<svg" in markdown

    docx = render_docx("Rate Limiter", topics, notes)
    with zipfile.ZipFile(io.BytesIO(docx)) as archive:
        document = archive.read("word/document.xml").decode("utf-8")
    assert "Token available?" in document
    assert "Initial state: Bucket has 4 of 4 tokens." in document
    assert "Hash ring (clockwise)" in document

    obsidian = render_obsidian_zip("Rate Limiter", topics, notes)
    with zipfile.ZipFile(io.BytesIO(obsidian)) as archive:
        note_names = [name for name in archive.namelist() if name.endswith(".md")]
        combined = "\n".join(archive.read(name).decode("utf-8") for name in note_names)
    assert "structured-diagram-visual structured-flow" in combined
    assert "Token bucket refill trace" in combined
