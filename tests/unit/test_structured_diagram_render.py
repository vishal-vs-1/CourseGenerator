"""Unit tests for static HTML/SVG structured diagram rendering."""

from __future__ import annotations

from typing import cast

import pytest

from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
    NoteSection,
)
from course_generator.notes.structured_diagram import normalize_structured_diagram
from course_generator.render.html import render_html
from course_generator.render.structured_diagram import render_structured_diagram

FLOW_WITH_TONES = {
    "version": 1,
    "kind": "flow",
    "nodes": [
        {
            "id": "request",
            "label": "Client request handler",
            "group": "edge",
            "description": "Validates incoming requests",
            "tone": "active",
        },
        {"id": "check", "label": "Token available?", "tone": "success"},
        {"id": "allow", "label": "Consume one token and forward"},
        {"id": "reject", "label": "Return HTTP 429", "tone": "failure"},
        {"id": "idle", "label": "Idle", "tone": "inactive"},
    ],
    "edges": [
        {"from": "request", "to": "check", "label": "start"},
        {"from": "check", "to": "allow", "label": "Yes"},
        {"from": "check", "to": "reject", "label": "No"},
        {"from": "allow", "to": "request"},
        {"from": "reject", "to": "idle"},
    ],
    "groups": [{"id": "edge", "label": "Edge layer"}],
}

SEQUENCE = {
    "version": 1,
    "kind": "sequence",
    "participants": [
        {"id": "client", "label": "Client"},
        {"id": "api", "label": "API service"},
        {"id": "db", "label": "Database"},
    ],
    "messages": [
        {"from": "client", "to": "api", "label": "POST /orders", "tone": "active"},
        {"from": "api", "to": "client", "label": "201 Created", "kind": "response"},
        {"from": "api", "to": "db", "label": "INSERT order", "tone": "success"},
        {"from": "db", "to": "api", "label": "Write failed", "kind": "reply", "tone": "failure"},
    ],
}

TRACE = {
    "version": 1,
    "kind": "step_trace",
    "initial_state": "Bucket has 4 tokens",
    "events": [
        {"label": "Refill", "state": "Bucket has 5 tokens"},
        {"label": "Request at second 16", "state": "Bucket has 4 tokens"},
    ],
    "resulting_state": "Bucket has 4 tokens",
    "outcome": "The sixth request is allowed.",
}

RING = {
    "version": 1,
    "kind": "ring",
    "direction": "clockwise",
    "servers": [
        {"id": "s0", "label": "s0", "position": 10},
        {"id": "s1", "label": "Server B", "position": 12},
        {"id": "s2", "label": "Server C", "position": 220},
    ],
    "keys": [
        {"id": "k0", "label": "k0", "position": 2},
        {"id": "k1", "label": "Key 230", "position": 230},
    ],
    "unavailable": "s0",
}


def test_flow_renders_connected_svg_with_labels_and_tones() -> None:
    """Flow renders one inline SVG with markers, labels, groups, and tones."""
    rendered = render_structured_diagram(FLOW_WITH_TONES)
    assert "<svg" in rendered
    assert "<marker" in rendered
    assert rendered.count("marker-end=") == 5
    assert "<ul" not in rendered
    assert 'class="structured-edges"' not in rendered
    assert 'role="img"' in rendered and "aria-label=" in rendered
    assert "<title>" in rendered
    for label in [
        "Client request handler",
        "Token available?",
        "Consume one token and forward",
        "Return HTTP 429",
        "Validates incoming requests",
        "Edge layer",
        "start",
        "Yes",
        "No",
    ]:
        assert label in rendered
    for tone in ["tone-active", "tone-success", "tone-failure", "tone-inactive"]:
        assert tone in rendered
    assert rendered == render_structured_diagram(FLOW_WITH_TONES)


def test_flow_escapes_all_user_text() -> None:
    """Script tags and markup in node/group/edge labels stay escaped."""
    rendered = render_structured_diagram(
        {
            "version": 1,
            "kind": "flow",
            "nodes": [
                {
                    "id": "a",
                    "label": "<script>alert(1)</script> & A",
                    "description": "<img src=x onerror=boom>",
                    "group": "g",
                },
                {"id": "b", "label": "B"},
            ],
            "edges": [{"from": "a", "to": "b", "label": "<No>"}],
            "groups": [{"id": "g", "label": "<b>Group</b>"}],
        }
    )
    assert "<script" not in rendered
    assert "<img" not in rendered
    assert "&lt;script&gt;" in rendered
    assert "&lt;No&gt;" in rendered
    assert "&lt;b&gt;Group&lt;/b&gt;" in rendered


def test_sequence_renders_lifelines_arrows_order_and_response_dashes() -> None:
    """Sequence renders headers, dashed lifelines, ordered arrows, and labels."""
    rendered = render_structured_diagram(SEQUENCE)
    assert "<svg" in rendered
    assert 'role="img"' in rendered and "aria-label=" in rendered
    assert "<title>" in rendered
    assert rendered.count('class="structured-lifeline"') == 3
    assert 'stroke-dasharray="5 5"' in rendered
    assert "marker-end=" in rendered
    assert 'class="structured-message is-response"' in rendered
    assert 'class="structured-message-arrow is-response"' in rendered
    assert 'stroke-dasharray="6 4"' in rendered
    assert 'class="structured-message tone-active"' in rendered
    assert "tone-success" in rendered
    assert "tone-failure" in rendered
    for label in ["Client", "API service", "Database", "POST /orders", "201 Created"]:
        assert label in rendered
    for order in (1, 2, 3, 4):
        assert f">{order}</text>" in rendered
    assert 'data-from="client" data-to="api"' in rendered
    assert 'data-from="api" data-to="client"' in rendered


def test_sequence_escapes_labels_and_rejects_invalid_payload() -> None:
    """Sequence labels are escaped and invalid payloads render empty."""
    rendered = render_structured_diagram(
        {
            "version": 1,
            "kind": "sequence",
            "participants": [
                {"id": "a", "label": "<script>A</script>"},
                {"id": "b", "label": "B"},
            ],
            "messages": [{"from": "a", "to": "b", "label": "<img src=x onerror=1>"}],
        }
    )
    assert "<script" not in rendered
    assert "<img" not in rendered
    assert "&lt;script&gt;A&lt;/script&gt;" in rendered
    assert "&lt;img src=x onerror=1&gt;" in rendered
    assert (
        render_structured_diagram({"version": 1, "kind": "sequence", "participants": [{"id": "a"}]})
        == ""
    )


def test_step_trace_renders_table_meter_delta_and_tone_badges() -> None:
    """Step trace shows states, table rows, state meters, deltas, and outcome."""
    rendered = render_structured_diagram(TRACE)
    assert 'class="structured-diagram-visual structured-trace"' in rendered
    assert 'role="img"' in rendered and "aria-label=" in rendered
    assert "Initial state:" in rendered
    assert "Final state:" in rendered
    assert "Outcome:" in rendered
    assert "<table" in rendered
    assert rendered.count('class="structured-event-row"') == 2
    assert "structured-meter-dot is-filled" in rendered
    assert "structured-meter-dot" in rendered
    assert "↑ +1" in rendered
    assert "↓ -1" in rendered
    assert "4 → 5" in rendered
    assert "tone-success" in rendered
    assert ">Success<" in rendered

    failed = render_structured_diagram({**TRACE, "outcome": "The request is rejected."})
    assert "tone-failure" in failed
    assert ">Failure<" in failed
    neutral = render_structured_diagram({**TRACE, "outcome": "Depends on context."})
    assert "structured-outcome-badge" not in neutral


def test_step_trace_escapes_event_text() -> None:
    """Event labels and states escape markup."""
    rendered = render_structured_diagram(
        {
            **TRACE,
            "events": [{"label": "<script>x</script>", "state": "<b>4</b>"}],
            "resulting_state": "<b>4</b>",
        }
    )
    assert "<script" not in rendered
    assert "<b>4</b>" not in rendered
    assert "&lt;script&gt;" in rendered


def test_ring_preserves_original_labels_and_highlights_ownership() -> None:
    """Ring shows original labels, direction arrows, owner link, and failure."""
    rendered = render_structured_diagram(RING)
    assert "<svg" in rendered and 'role="img"' in rendered
    assert "aria-label=" in rendered and "<title>" in rendered
    assert ">s0<" in rendered and ">k0<" in rendered
    assert "Server B" in rendered and "Key 230" in rendered
    assert "structured-ring-server" in rendered
    assert "structured-ring-direction-arc" in rendered
    assert ">clockwise<" in rendered
    assert 'data-direction="clockwise"' in rendered
    assert "structured-ring-owner-link" in rendered
    assert 'data-owner="s1"' in rendered
    assert "is-owner-highlight" in rendered
    assert "tone-" not in rendered
    assert "is-unavailable" in rendered
    assert "structured-ring-unavailable-slash" in rendered
    assert "unavailable</text>" in rendered
    assert "was s0 -> now Server B" in rendered
    assert 'data-previous-owner="s0"' in rendered
    assert "was s0 -> now Server B" in rendered.split("structured-ring-legend")[1]
    counter = render_structured_diagram({**RING, "direction": "counterclockwise"})
    assert "structured-ring-direction-arc" in counter
    assert ">counterclockwise<" in counter


def test_ring_offsets_nearby_labels_radially() -> None:
    """Angularly close server positions receive different radial label offsets."""
    rendered = render_structured_diagram(
        {
            "version": 1,
            "kind": "ring",
            "servers": [
                {"id": "a", "label": "A", "position": 0},
                {"id": "b", "label": "B", "position": 4},
            ],
            "keys": [{"id": "k", "label": "K", "position": 180}],
        }
    )
    assert 'data-label-offset="0"' in rendered
    assert 'data-label-offset="1"' in rendered


def test_ring_and_sequence_escape_markup() -> None:
    """Original labels containing markup stay escaped in SVG and legend."""
    ring = render_structured_diagram(
        {
            "version": 1,
            "kind": "ring",
            "servers": [
                {"id": "s0", "label": "<script>s0</script>", "position": 10},
                {"id": "s1", "label": "Server <b>B</b>", "position": 120},
            ],
            "keys": [{"id": "k0", "label": "<img src=x>", "position": 20}],
            "unavailable": "s0",
        }
    )
    assert "<script" not in ring
    assert "<img" not in ring
    assert "<b>" not in ring
    assert "&lt;script&gt;" in ring
    assert "&lt;b&gt;B&lt;/b&gt;" in ring


@pytest.mark.parametrize(
    "payload",
    [
        None,
        "not a diagram",
        {"version": 1, "kind": "flow"},
        {"version": 1, "kind": "step_trace"},
        {"version": 1, "kind": "ring"},
        {"version": 1, "kind": "sequence", "participants": []},
        {"version": 2, "kind": "flow", "nodes": [{"id": "a", "label": "A"}]},
    ],
)
def test_invalid_payloads_render_empty_string(payload: object) -> None:
    """Every invalid payload returns an empty string for safe fallback."""
    assert render_structured_diagram(payload) == ""


def test_html_export_surfaces_structured_sequence_css() -> None:
    """Standalone HTML export scopes the new structured diagram CSS rules."""
    topics = [
        CourseTopic("t1", "c1", "Messaging", "How messages flow.", 0, ()),
    ]
    diagram = cast(dict[str, object], normalize_structured_diagram(SEQUENCE))
    note = Note(
        topic_id="t1",
        summary="A client calls an API which writes to a database.",
        key_points=("Responses are dashed arrows.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v1",
        sections=(
            NoteSection(
                heading="Request flow",
                body="",
                blocks=(NoteBlock(type="visual", visual_caption="Order flow", diagram=diagram),),
            ),
        ),
    )
    html = render_html("Messaging", topics, {"t1": note})
    assert "structured-diagram-visual structured-sequence" in html
    assert ".note-visual .structured-sequence-svg" in html
    assert ".note-visual .structured-lifeline" in html
    assert ".note-visual .structured-message.tone-failure .structured-message-arrow" in html
    assert "--diagram-success-surface" in html
    assert "<script" not in html
