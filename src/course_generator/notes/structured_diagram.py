"""Validated structured diagram contract for optional note visuals.

Responsibilities:
- Define the versioned discriminated diagram payload (flow, step_trace, ring,
  sequence) embedded in a note visual block and validated on model output/
  import/edit.
- Provide deterministic plain-text equivalents from the same data for search,
  accessibility, and non-HTML exports.
- Keep diagram layout/HTML/SVG rendering out of this module.

Boundaries: pure Pydantic validation and text helpers; no I/O, database, or
renderer dependencies.
"""

from __future__ import annotations

import math
import re
from typing import Any, Literal

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$")
MAX_FLOW_NODES = 20
MAX_FLOW_EDGES = 40
MAX_FLOW_GROUPS = 8
MAX_TRACE_EVENTS = 12
MAX_RING_SERVERS = 18
MAX_RING_KEYS = 30
MAX_SEQUENCE_PARTICIPANTS = 12
MAX_SEQUENCE_MESSAGES = 40
MAX_LABEL_CHARS = 160

# Canonical semantic tones shared by flow nodes and sequence messages.
SEMANTIC_TONES: frozenset[str] = frozenset(
    {"normal", "active", "success", "failure", "warning", "alternative", "inactive"}
)
_TONE_ALIASES: dict[str, str] = {
    "default": "normal",
    "neutral": "normal",
    "normal": "normal",
    "active": "active",
    "current": "active",
    "selected": "active",
    "focus": "active",
    "success": "success",
    "ok": "success",
    "okay": "success",
    "pass": "success",
    "passed": "success",
    "failure": "failure",
    "fail": "failure",
    "failed": "failure",
    "error": "failure",
    "danger": "failure",
    "warning": "warning",
    "warn": "warning",
    "caution": "warning",
    "alternative": "alternative",
    "alt": "alternative",
    "alternative_path": "alternative",
    "inactive": "inactive",
    "muted": "inactive",
    "offline": "inactive",
    "disabled": "inactive",
}
_MESSAGE_KIND_ALIASES: dict[str, str] = {
    "request": "request",
    "call": "request",
    "sync": "request",
    "command": "request",
    "send": "request",
    "ask": "request",
    "response": "response",
    "reply": "response",
    "return": "response",
    "result": "response",
    "respond": "response",
}


def _clean(value: str) -> str:
    """Collapse whitespace and strip a text field."""
    return " ".join(str(value or "").split())


def _validate_text(value: str, *, label: str, required: bool = True) -> str:
    """Validate and trim one label/text field."""
    cleaned = _clean(value)
    if required and not cleaned:
        raise ValueError(f"{label} must not be empty")
    if len(cleaned) > MAX_LABEL_CHARS:
        raise ValueError(f"{label} must be at most {MAX_LABEL_CHARS} characters")
    return cleaned


def _check_id(value: str, *, label: str) -> str:
    """Validate a diagram identifier."""
    cleaned = value.strip()
    if not _ID_RE.fullmatch(cleaned):
        raise ValueError(f"{label} must be a short id (letters, digits, _, -)")
    return cleaned


def _normalize_tone(value: object) -> str:
    """Map a semantic tone alias to its canonical name, or raise."""
    if value is None:
        return ""
    key = _clean(str(value)).casefold().replace("-", "_").replace(" ", "_")
    if not key:
        return ""
    canonical = _TONE_ALIASES.get(key)
    if canonical is None:
        allowed = ", ".join(sorted(SEMANTIC_TONES))
        raise ValueError(f"invalid tone {value!r}; expected one of {allowed}")
    return canonical


def _normalize_message_kind(value: object) -> str:
    """Map a sequence message kind alias to ``request`` or ``response``."""
    if value is None:
        return "request"
    key = _clean(str(value or "request")).casefold().replace("-", "_").replace(" ", "_")
    canonical = _MESSAGE_KIND_ALIASES.get(key)
    if canonical is None:
        raise ValueError(f"invalid message kind {value!r}; expected request or response")
    return canonical


class FlowNodeSchema(BaseModel):
    """One node in a flow/architecture diagram."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    label: str
    group: str = ""
    description: str = ""
    tone: str = ""

    @field_validator("tone", mode="before")
    @classmethod
    def _normalize_tone_field(cls, value: object) -> str:
        """Canonicalize the optional semantic tone."""
        return _normalize_tone(value)


class FlowEdgeSchema(BaseModel):
    """One directed, optionally labelled edge between flow nodes."""

    model_config = ConfigDict(populate_by_name=True)

    source: str = Field(
        validation_alias=AliasChoices("from", "source", "from_id"),
        serialization_alias="from",
    )
    target: str = Field(
        validation_alias=AliasChoices("to", "target", "to_id"),
        serialization_alias="to",
    )
    label: str = ""


class FlowGroupSchema(BaseModel):
    """Optional named grouping of flow nodes."""

    id: str
    label: str


class SequenceParticipantSchema(BaseModel):
    """One participant/lifeline in a sequence diagram."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    label: str = ""


class SequenceMessageSchema(BaseModel):
    """One ordered message between two sequence participants."""

    model_config = ConfigDict(populate_by_name=True)

    source: str = Field(
        validation_alias=AliasChoices("from", "source"),
        serialization_alias="from",
    )
    target: str = Field(
        validation_alias=AliasChoices("to", "target"),
        serialization_alias="to",
    )
    label: str = Field(validation_alias=AliasChoices("label", "message", "text"))
    kind: str = "request"
    tone: str = ""

    @field_validator("kind", mode="before")
    @classmethod
    def _normalize_kind_field(cls, value: object) -> str:
        """Canonicalize request/response message kinds."""
        return _normalize_message_kind(value)

    @field_validator("tone", mode="before")
    @classmethod
    def _normalize_tone_field(cls, value: object) -> str:
        """Canonicalize the optional semantic tone."""
        return _normalize_tone(value)


class StepTraceEventSchema(BaseModel):
    """One ordered event and the state after it."""

    label: str = Field(validation_alias=AliasChoices("label", "event", "name", "title"))
    state: str = Field(validation_alias=AliasChoices("state", "result", "after"))


class RingServerSchema(BaseModel):
    """One server position on a hash ring (position 0-359 degrees clockwise)."""

    id: str
    label: str = ""
    position: int


class RingKeySchema(BaseModel):
    """One key position on a hash ring with optional owner id."""

    id: str
    label: str = ""
    position: int
    owner: str = ""


class StructuredDiagramSchema(BaseModel):
    """Versioned discriminated visual-diagram payload stored in a visual block.

    Kinds:
    - ``flow``: nodes, directed labelled edges, optional groups.
    - ``step_trace``: initial state, ordered events with resulting states,
      resulting state, and outcome.
    - ``ring``: ordered server/key positions, direction, optional unavailable
      server, with validated key ownership.
    - ``sequence``: participant lifelines and ordered request/response messages.
    """

    model_config = ConfigDict(populate_by_name=True)

    version: int = 1
    kind: Literal["flow", "step_trace", "ring", "sequence"]

    # Flow fields.
    nodes: list[FlowNodeSchema] = Field(default_factory=list)
    edges: list[FlowEdgeSchema] = Field(default_factory=list)
    groups: list[FlowGroupSchema] = Field(default_factory=list)

    # Sequence fields.
    participants: list[SequenceParticipantSchema] = Field(default_factory=list)
    messages: list[SequenceMessageSchema] = Field(default_factory=list)

    # Step trace fields.
    initial_state: str = ""
    events: list[StepTraceEventSchema] = Field(default_factory=list)
    resulting_state: str = ""
    outcome: str = ""

    # Ring fields.
    direction: Literal["clockwise", "counterclockwise"] = "clockwise"
    servers: list[RingServerSchema] = Field(default_factory=list)
    keys: list[RingKeySchema] = Field(default_factory=list)
    unavailable: str = ""

    @field_validator("kind", mode="before")
    @classmethod
    def _normalize_kind(cls, value: object) -> object:
        """Accept common kind spellings and map them to canonical values."""
        if not isinstance(value, str):
            return value
        key = value.strip().casefold().replace("-", "_").replace(" ", "_")
        aliases = {
            "flow": "flow",
            "flowchart": "flow",
            "architecture": "flow",
            "flow_diagram": "flow",
            "step_trace": "step_trace",
            "steptrace": "step_trace",
            "state_trace": "step_trace",
            "trace": "step_trace",
            "step_by_step": "step_trace",
            "ring": "ring",
            "hash_ring": "ring",
            "consistent_hashing": "ring",
            "ring_diagram": "ring",
            "sequence": "sequence",
            "sequence_diagram": "sequence",
            "interaction": "sequence",
            "message_flow": "sequence",
        }
        return aliases.get(key, key)

    @model_validator(mode="after")
    def _validate_by_kind(self) -> StructuredDiagramSchema:
        """Validate required fields, references, bounds, and transitions."""
        if self.version != 1:
            raise ValueError("diagram version must be 1")
        if self.kind == "flow":
            self._validate_flow()
        elif self.kind == "sequence":
            self._validate_sequence()
        elif self.kind == "step_trace":
            self._validate_step_trace()
        else:
            self._validate_ring()
        return self

    def _validate_flow(self) -> None:
        """Validate unique node/group ids, edge endpoints, labels, and bounds."""
        if not self.nodes:
            raise ValueError("flow diagram needs at least one node")
        if len(self.nodes) > MAX_FLOW_NODES:
            raise ValueError(f"flow diagram supports at most {MAX_FLOW_NODES} nodes")
        if len(self.edges) > MAX_FLOW_EDGES:
            raise ValueError(f"flow diagram supports at most {MAX_FLOW_EDGES} edges")
        if len(self.groups) > MAX_FLOW_GROUPS:
            raise ValueError(f"flow diagram supports at most {MAX_FLOW_GROUPS} groups")
        node_ids: set[str] = set()
        for node in self.nodes:
            node.id = _check_id(node.id, label="node id")
            node.label = _validate_text(node.label, label=f"node {node.id} label")
            node.group = node.group.strip()
            node.description = _validate_text(
                node.description, label=f"node {node.id} description", required=False
            )
            if node.id in node_ids:
                raise ValueError(f"duplicate node id {node.id!r}")
            node_ids.add(node.id)
        group_ids: set[str] = set()
        for group in self.groups:
            group.id = _check_id(group.id, label="group id")
            group.label = _validate_text(group.label, label=f"group {group.id} label")
            if group.id in group_ids:
                raise ValueError(f"duplicate group id {group.id!r}")
            group_ids.add(group.id)
        for node in self.nodes:
            if node.group and node.group not in group_ids:
                raise ValueError(f"node {node.id!r} references unknown group {node.group!r}")
        connected: set[str] = set()
        for edge in self.edges:
            edge.source = edge.source.strip()
            edge.target = edge.target.strip()
            edge.label = _validate_text(edge.label, label="edge label", required=False)
            if edge.source not in node_ids:
                raise ValueError(f"edge from unknown node {edge.source!r}")
            if edge.target not in node_ids:
                raise ValueError(f"edge to unknown node {edge.target!r}")
            if edge.source == edge.target:
                raise ValueError(f"edge cannot connect node {edge.source!r} to itself")
            connected.update((edge.source, edge.target))
        if len(node_ids) > 1:
            if not self.edges:
                raise ValueError("flow diagram with multiple nodes needs directed edges")
            isolated = sorted(node_ids - connected)
            if isolated:
                raise ValueError("flow diagram has unconnected node(s): " + ", ".join(isolated))

    def _validate_sequence(self) -> None:
        """Validate participants, lifeline references, message bounds, and kinds."""
        if len(self.participants) < 2:
            raise ValueError("sequence diagram needs at least 2 participants")
        if len(self.participants) > MAX_SEQUENCE_PARTICIPANTS:
            raise ValueError(
                f"sequence diagram supports at most {MAX_SEQUENCE_PARTICIPANTS} participants"
            )
        if not self.messages:
            raise ValueError("sequence diagram needs at least one message")
        if len(self.messages) > MAX_SEQUENCE_MESSAGES:
            raise ValueError(f"sequence diagram supports at most {MAX_SEQUENCE_MESSAGES} messages")
        participant_ids: set[str] = set()
        for participant in self.participants:
            participant.id = _check_id(participant.id, label="participant id")
            default_label = _clean(participant.label) or participant.id
            participant.label = _validate_text(
                default_label, label=f"participant {participant.id} label"
            )
            if participant.id in participant_ids:
                raise ValueError(f"duplicate participant id {participant.id!r}")
            participant_ids.add(participant.id)
        for index, message in enumerate(self.messages, start=1):
            message.source = message.source.strip()
            message.target = message.target.strip()
            message.label = _validate_text(message.label, label=f"message {index} label")
            if message.source not in participant_ids:
                raise ValueError(f"message from unknown participant {message.source!r}")
            if message.target not in participant_ids:
                raise ValueError(f"message to unknown participant {message.target!r}")
            if message.source == message.target:
                raise ValueError(f"message cannot connect participant {message.source!r} to itself")

    def _validate_step_trace(self) -> None:
        """Validate nonempty states/events and the final state transition."""
        self.initial_state = _validate_text(self.initial_state, label="initial_state")
        self.resulting_state = _validate_text(self.resulting_state, label="resulting_state")
        self.outcome = _validate_text(self.outcome, label="outcome")
        if not self.events:
            raise ValueError("step_trace needs at least one event")
        if len(self.events) > MAX_TRACE_EVENTS:
            raise ValueError(f"step_trace supports at most {MAX_TRACE_EVENTS} events")
        for index, event in enumerate(self.events, start=1):
            event.label = _validate_text(event.label, label=f"event {index} label")
            event.state = _validate_text(event.state, label=f"event {index} state")
        if _clean(self.events[-1].state).casefold() != _clean(self.resulting_state).casefold():
            raise ValueError("resulting_state must match the last event's state")

    def _validate_ring(self) -> None:
        """Validate ring positions, uniqueness, unavailable server, and ownership."""
        if not self.servers:
            raise ValueError("ring needs at least one server")
        if len(self.servers) > MAX_RING_SERVERS:
            raise ValueError(f"ring supports at most {MAX_RING_SERVERS} servers")
        if not self.keys:
            raise ValueError("ring needs at least one key")
        if len(self.keys) > MAX_RING_KEYS:
            raise ValueError(f"ring supports at most {MAX_RING_KEYS} keys")
        self.unavailable = self.unavailable.strip()
        server_ids: set[str] = set()
        server_positions: set[int] = set()
        for server in self.servers:
            server.id = _check_id(server.id, label="server id")
            server.label = _validate_text(
                server.label or server.id, label=f"server {server.id} label"
            )
            if not 0 <= server.position <= 359:
                raise ValueError("server positions must be between 0 and 359")
            if server.id in server_ids:
                raise ValueError(f"duplicate server id {server.id!r}")
            if server.position in server_positions:
                raise ValueError(f"duplicate server position {server.position}")
            server_ids.add(server.id)
            server_positions.add(server.position)
        if self.unavailable and self.unavailable not in server_ids:
            raise ValueError(f"unavailable references unknown server {self.unavailable!r}")
        if self.unavailable and len(server_ids) == 1:
            raise ValueError("ring needs at least one available server")
        if self.unavailable and all(server.id == self.unavailable for server in self.servers):
            raise ValueError("ring needs at least one available server")
        key_ids: set[str] = set()
        key_positions: set[int] = set()
        for key in self.keys:
            key.id = _check_id(key.id, label="key id")
            key.label = _validate_text(key.label or key.id, label=f"key {key.id} label")
            if not 0 <= key.position <= 359:
                raise ValueError("key positions must be between 0 and 359")
            if key.id in server_ids or key.id in key_ids:
                raise ValueError(f"duplicate ring id {key.id!r}")
            if key.position in key_positions:
                raise ValueError(f"duplicate key position {key.position}")
            key_ids.add(key.id)
            key_positions.add(key.position)
            expected_owner = self.compute_owner(key.position)
            key.owner = key.owner.strip()
            if key.owner:
                if key.owner not in server_ids:
                    raise ValueError(f"key {key.id!r} references unknown owner {key.owner!r}")
                if key.owner == self.unavailable:
                    raise ValueError(f"key {key.id!r} cannot be owned by unavailable server")
                if key.owner != expected_owner:
                    raise ValueError(
                        f"key {key.id!r} owner {key.owner!r} does not match ring "
                        f"ownership {expected_owner!r}"
                    )
            else:
                key.owner = expected_owner

    def compute_owner(self, position: int) -> str:
        """Return the next available server clockwise/counterclockwise from a key."""
        if self.direction == "clockwise":
            candidates = sorted(
                (
                    server
                    for server in self.servers
                    if server.id != self.unavailable and server.position >= position
                ),
                key=lambda server: server.position,
            )
        else:
            candidates = sorted(
                (
                    server
                    for server in self.servers
                    if server.id != self.unavailable and server.position <= position
                ),
                key=lambda server: server.position,
                reverse=True,
            )
        if not candidates:
            available = sorted(
                (server for server in self.servers if server.id != self.unavailable),
                key=lambda server: server.position,
                reverse=self.direction == "counterclockwise",
            )
            return available[0].id
        return candidates[0].id

    def normalized(self) -> dict[str, Any]:
        """Return a compact, JSON-ready dict carrying only kind-relevant fields."""
        if self.kind == "flow":
            return {
                "version": 1,
                "kind": "flow",
                "nodes": [
                    {
                        "id": node.id,
                        "label": node.label,
                        **({"group": node.group} if node.group else {}),
                        **({"description": node.description} if node.description else {}),
                        **({"tone": node.tone} if node.tone and node.tone != "normal" else {}),
                    }
                    for node in self.nodes
                ],
                "edges": [
                    {
                        "from": edge.source,
                        "to": edge.target,
                        **({"label": edge.label} if edge.label else {}),
                    }
                    for edge in self.edges
                ],
                **(
                    {"groups": [{"id": group.id, "label": group.label} for group in self.groups]}
                    if self.groups
                    else {}
                ),
            }
        if self.kind == "sequence":
            return {
                "version": 1,
                "kind": "sequence",
                "participants": [
                    {"id": participant.id, "label": participant.label}
                    for participant in self.participants
                ],
                "messages": [
                    {
                        "from": message.source,
                        "to": message.target,
                        "label": message.label,
                        **({"kind": "response"} if message.kind == "response" else {}),
                        **(
                            {"tone": message.tone}
                            if message.tone and message.tone != "normal"
                            else {}
                        ),
                    }
                    for message in self.messages
                ],
            }
        if self.kind == "step_trace":
            return {
                "version": 1,
                "kind": "step_trace",
                "initial_state": self.initial_state,
                "events": [{"label": event.label, "state": event.state} for event in self.events],
                "resulting_state": self.resulting_state,
                "outcome": self.outcome,
            }
        return {
            "version": 1,
            "kind": "ring",
            "direction": self.direction,
            "servers": [
                {"id": server.id, "label": server.label, "position": server.position}
                for server in self.servers
            ],
            "keys": [
                {
                    "id": key.id,
                    "label": key.label,
                    "position": key.position,
                    "owner": key.owner,
                }
                for key in self.keys
            ],
            **({"unavailable": self.unavailable} if self.unavailable else {}),
        }


def structured_diagram_error(raw: object) -> str | None:
    """Return a validation error for a structured diagram payload, or None."""
    try:
        StructuredDiagramSchema.model_validate(raw)
    except Exception as exc:
        return str(exc)
    return None


def normalize_structured_diagram(raw: object) -> dict[str, Any] | None:
    """Validate and compact a structured diagram payload, or return None."""
    try:
        return StructuredDiagramSchema.model_validate(raw).normalized()
    except Exception:
        return None


def structured_diagram_plain_text(raw: dict[str, Any] | StructuredDiagramSchema) -> str:
    """Build an accessible text equivalent from validated diagram data.

    Args:
        raw: Structured diagram dict or validated schema.

    Returns:
        Plain-language sentences describing every node/edge, sequence message,
        trace state, or ring ownership. Empty when the payload is invalid.
    """
    schema = raw if isinstance(raw, StructuredDiagramSchema) else None
    if schema is None:
        if not isinstance(raw, dict):
            return ""
        try:
            schema = StructuredDiagramSchema.model_validate(raw)
        except Exception:
            return ""
    if schema.kind == "flow":
        nodes = {node.id: node.label for node in schema.nodes}
        parts = ["Flow: " + "; ".join(node.label for node in schema.nodes) + "."]
        if schema.edges:
            edge_bits = []
            for edge in schema.edges:
                source = nodes.get(edge.source, edge.source)
                target = nodes.get(edge.target, edge.target)
                if edge.label:
                    edge_bits.append(f"{source} to {target} ({edge.label})")
                else:
                    edge_bits.append(f"{source} to {target}")
            parts.append("Connections: " + "; ".join(edge_bits) + ".")
        return " ".join(parts)
    if schema.kind == "sequence":
        labels = {participant.id: participant.label for participant in schema.participants}
        participant_text = ", ".join(participant.label for participant in schema.participants)
        message_bits = []
        for message in schema.messages:
            source = labels.get(message.source, message.source)
            target = labels.get(message.target, message.target)
            suffix = " (response)" if message.kind == "response" else ""
            message_bits.append(f"{source} to {target}{suffix}: {message.label}")
        return f"Sequence: {participant_text}. Messages: {'; '.join(message_bits)}."
    if schema.kind == "step_trace":
        steps = "; ".join(f"{event.label}: {event.state}" for event in schema.events)
        return (
            f"Initial state: {schema.initial_state}. Steps: {steps}. "
            f"Final state: {schema.resulting_state}. Outcome: {schema.outcome}."
        )
    direction = "clockwise" if schema.direction == "clockwise" else "counterclockwise"
    servers = {server.id: server.label for server in schema.servers}
    server_text = ", ".join(
        f"{server.label} at {server.position} degrees"
        + (" (unavailable)" if server.id == schema.unavailable else "")
        for server in schema.servers
    )
    key_bits = []
    for key in schema.keys:
        owner = servers.get(key.owner, key.owner)
        key_bits.append(f"{key.label} at {key.position} degrees is owned by {owner}")
    return f"Hash ring ({direction}): servers {server_text}. Keys: {'; '.join(key_bits)}."


def ring_point(position: int, radius: float, center: float = 180.0) -> tuple[float, float]:
    """Compute an SVG point for a 0-359 clockwise ring position.

    Args:
        position: Degrees clockwise from 12 o'clock (0-359).
        radius: Radius from the ring center.
        center: SVG center coordinate for both axes.

    Returns:
        ``(x, y)`` coordinates rounded to two decimals.
    """
    radians = math.radians(position)
    return (
        round(center + radius * math.sin(radians), 2),
        round(center - radius * math.cos(radians), 2),
    )
