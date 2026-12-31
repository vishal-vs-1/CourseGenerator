"""Unit tests for sequence diagrams and semantic tones in the diagram schema."""

from __future__ import annotations

from typing import Any

import pytest

from course_generator.notes.structured_diagram import (
    MAX_SEQUENCE_MESSAGES,
    MAX_SEQUENCE_PARTICIPANTS,
    SEMANTIC_TONES,
    normalize_structured_diagram,
    structured_diagram_error,
    structured_diagram_plain_text,
)

SEQUENCE = {
    "version": 1,
    "kind": "sequence",
    "participants": [
        {"id": "client", "label": "Client"},
        {"id": "api"},
        {"id": "db", "label": "Database"},
    ],
    "messages": [
        {"from": "client", "to": "api", "label": "Request"},
        {"from": "api", "to": "client", "label": "Response", "kind": "response"},
        {"from": "api", "to": "db", "label": "Query"},
    ],
}


def test_sequence_normalizes_aliases_and_defaults() -> None:
    """Kind/from/to/kind/tone aliases collapse to the compact sequence shape."""
    payload = {
        "version": 1,
        "kind": "message-flow",
        "participants": [
            {"id": "client", "label": "Client"},
            {"id": "api"},
            {"id": "db", "label": "  Database  "},
        ],
        "messages": [
            {
                "from": "client",
                "to": "api",
                "label": " Request ",
                "kind": "call",
                "tone": "selected",
            },
            {
                "source": "api",
                "target": "client",
                "label": "Response",
                "kind": "return",
                "tone": "ok",
            },
            {
                "from": "api",
                "to": "db",
                "label": "Query",
                "kind": "sync",
                "tone": "normal",
            },
        ],
    }
    normalized = normalize_structured_diagram(payload)
    assert normalized == {
        "version": 1,
        "kind": "sequence",
        "participants": [
            {"id": "client", "label": "Client"},
            {"id": "api", "label": "api"},
            {"id": "db", "label": "Database"},
        ],
        "messages": [
            {"from": "client", "to": "api", "label": "Request", "tone": "active"},
            {
                "from": "api",
                "to": "client",
                "label": "Response",
                "kind": "response",
                "tone": "success",
            },
            {"from": "api", "to": "db", "label": "Query"},
        ],
    }


def test_sequence_plain_text_format() -> None:
    """Plain text mirrors the shared contract sentence format."""
    assert structured_diagram_plain_text(SEQUENCE) == (
        "Sequence: Client, api, Database. Messages: "
        "Client to api: Request; api to Client (response): Response; "
        "api to Database: Query."
    )


@pytest.mark.parametrize(
    "kind",
    [
        "sequence",
        "sequence_diagram",
        "sequence-diagram",
        "Sequence Diagram",
        "interaction",
        "message_flow",
        "message-flow",
    ],
)
def test_sequence_kind_aliases(kind: str) -> None:
    """All contracted sequence kind spellings validate as sequence."""
    normalized = normalize_structured_diagram({**SEQUENCE, "kind": kind})
    assert normalized is not None
    assert normalized["kind"] == "sequence"


def test_sequence_accepts_bounds_and_message_aliases() -> None:
    """Exactly max participants/messages validate; reply aliases normalize."""
    participants = [
        {"id": f"p{index}", "label": f"Participant {index}"}
        for index in range(MAX_SEQUENCE_PARTICIPANTS)
    ]
    messages = [
        {
            "source": "p0",
            "target": "p1",
            "label": f"Message {index}",
            "kind": "reply" if index % 2 else "request",
        }
        for index in range(MAX_SEQUENCE_MESSAGES)
    ]
    normalized = normalize_structured_diagram(
        {
            "version": 1,
            "kind": "sequence",
            "participants": participants,
            "messages": messages,
        }
    )
    assert normalized is not None
    assert len(normalized["participants"]) == MAX_SEQUENCE_PARTICIPANTS
    assert len(normalized["messages"]) == MAX_SEQUENCE_MESSAGES
    assert "kind" not in normalized["messages"][0]
    assert normalized["messages"][1]["kind"] == "response"


@pytest.mark.parametrize(
    ("patch", "message"),
    [
        ({"participants": [{"id": "a"}]}, "at least 2 participants"),
        (
            {
                "participants": [
                    {"id": f"p{index}"} for index in range(MAX_SEQUENCE_PARTICIPANTS + 1)
                ]
            },
            "at most 12 participants",
        ),
        ({"messages": []}, "at least one message"),
        (
            {
                "messages": [
                    {"from": "client", "to": "api", "label": f"m{index}"}
                    for index in range(MAX_SEQUENCE_MESSAGES + 1)
                ]
            },
            "at most 40 messages",
        ),
        (
            {
                "participants": [
                    {"id": "client", "label": "Client"},
                    {"id": "client", "label": "Duplicate"},
                ]
            },
            "duplicate participant id",
        ),
        (
            {"participants": [{"id": "bad id!", "label": "Bad"}, {"id": "b"}]},
            "short id",
        ),
        (
            {
                "messages": [
                    {"from": "client", "to": "missing", "label": "Lost"},
                ]
            },
            "message to unknown participant",
        ),
        (
            {
                "messages": [
                    {"from": "missing", "to": "client", "label": "Lost"},
                ]
            },
            "message from unknown participant",
        ),
        (
            {
                "messages": [
                    {"from": "client", "to": "client", "label": "Self"},
                ]
            },
            "cannot connect participant",
        ),
        (
            {
                "messages": [
                    {"from": "client", "to": "api", "label": "   "},
                ]
            },
            "label must not be empty",
        ),
        (
            {
                "messages": [
                    {"from": "client", "to": "api", "label": "Hi", "kind": "gossip"},
                ]
            },
            "invalid message kind",
        ),
        (
            {
                "messages": [
                    {"from": "client", "to": "api", "label": "Hi", "tone": "rainbow"},
                ]
            },
            "invalid tone",
        ),
        (
            {
                "participants": [
                    {"id": "a", "label": "A" * 161},
                    {"id": "b"},
                ]
            },
            "at most 160 characters",
        ),
    ],
)
def test_sequence_validation_rejects_bad_shapes(patch: dict[str, Any], message: str) -> None:
    """Invalid sequence payloads report clear validation errors."""
    payload = {**SEQUENCE, **patch}
    error = structured_diagram_error(payload)
    assert error is not None
    assert message in error


@pytest.mark.parametrize(
    ("tone", "expected"),
    [
        ("normal", None),
        ("default", None),
        ("active", "active"),
        ("current", "active"),
        ("selected", "active"),
        ("success", "success"),
        ("ok", "success"),
        ("pass", "success"),
        ("failure", "failure"),
        ("failed", "failure"),
        ("error", "failure"),
        ("warn", "warning"),
        ("warning", "warning"),
        ("alt", "alternative"),
        ("alternative", "alternative"),
        ("inactive", "inactive"),
        ("muted", "inactive"),
        ("offline", "inactive"),
    ],
)
def test_flow_node_tone_aliases_and_normalization(tone: str, expected: str | None) -> None:
    """Flow node tones normalize and omit empty/normal values."""
    normalized = normalize_structured_diagram(
        {
            "version": 1,
            "kind": "flow",
            "nodes": [{"id": "n", "label": "Node", "tone": tone}],
        }
    )
    assert normalized is not None
    node = normalized["nodes"][0]
    if expected is None:
        assert "tone" not in node
    else:
        assert node["tone"] == expected


def test_flow_and_sequence_reject_invalid_tones() -> None:
    """Unknown tones are validation errors so model output can be retried."""
    flow_error = structured_diagram_error(
        {
            "version": 1,
            "kind": "flow",
            "nodes": [{"id": "n", "label": "Node", "tone": "rainbow"}],
        }
    )
    assert flow_error is not None and "invalid tone" in flow_error
    assert {
        "normal",
        "active",
        "success",
        "failure",
        "warning",
        "alternative",
        "inactive",
    } == SEMANTIC_TONES


def test_sequence_message_canonical_tones_are_kept() -> None:
    """Every allowed non-normal sequence message tone round-trips."""
    for tone in sorted(SEMANTIC_TONES - {"normal"}):
        normalized = normalize_structured_diagram(
            {
                **SEQUENCE,
                "messages": [{"from": "client", "to": "api", "label": "Hi", "tone": tone}],
            }
        )
        assert normalized is not None
        assert normalized["messages"][0]["tone"] == tone
