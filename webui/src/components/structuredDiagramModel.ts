/* Pure validation and text helpers for structured note diagrams.
 *
 * Responsibilities:
 * - Defensively normalize the versioned structured diagram payload emitted by
 *   the backend (kinds: flow, sequence, step_trace, ring) before rendering or
 *   search, including semantic tone aliases and omission of normal defaults.
 * - Derive ring ownership and an accessible plain-text equivalent from the
 *   same data, mirroring `notes/structured_diagram.py`.
 *
 * Boundaries:
 * - No React, DOM, API, or storage access. Legacy visual HTML/Mermaid is not
 *   handled here. */

import type {
  StructuredDiagram,
  StructuredFlowEdge,
  StructuredFlowGroup,
  StructuredFlowNode,
  StructuredRingKey,
  StructuredRingServer,
  StructuredSequenceMessage,
  StructuredSequenceParticipant,
  StructuredStepTraceEvent,
  StructuredTone,
} from "../types";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const MAX_FLOW_NODES = 20;
const MAX_FLOW_EDGES = 40;
const MAX_FLOW_GROUPS = 8;
const MAX_TRACE_EVENTS = 12;
const MAX_RING_SERVERS = 18;
const MAX_RING_KEYS = 30;
const MAX_SEQUENCE_PARTICIPANTS = 12;
const MAX_SEQUENCE_MESSAGES = 40;
const MAX_LABEL_CHARS = 160;

/** Canonical semantic tones plus accepted aliases; unknown values fail validation. */
const TONE_ALIASES: Record<string, StructuredTone> = {
  normal: "normal",
  active: "active",
  current: "active",
  selected: "active",
  success: "success",
  ok: "success",
  pass: "success",
  failure: "failure",
  error: "failure",
  failed: "failure",
  warning: "warning",
  warn: "warning",
  alternative: "alternative",
  alt: "alternative",
  inactive: "inactive",
  muted: "inactive",
  offline: "inactive",
};

/** Collapse whitespace and trim a text field. */
function clean(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Return cleaned text or null when a required/overlong label is invalid. */
function textField(value: unknown, required: boolean): string | null {
  const cleaned = clean(value);
  if (required && !cleaned) return null;
  if (cleaned.length > MAX_LABEL_CHARS) return null;
  return cleaned;
}

/** Return a trimmed id, or null when it fails the short-id contract. */
function idField(value: unknown): string | null {
  const cleaned = String(value ?? "").trim();
  return ID_PATTERN.test(cleaned) ? cleaned : null;
}

/**
 * Normalize one optional semantic tone field.
 *
 * Args:
 *   value: Raw tone value from untrusted payload data.
 *
 * Returns:
 *   A canonical `StructuredTone`, `"normal"` when omitted/blank, or null when
 *   the value is not a known tone or alias.
 */
function normalizeTone(value: unknown): StructuredTone | null {
  const key = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
  if (!key) return "normal";
  return TONE_ALIASES[key] ?? null;
}

/** Return the compact tone field or omit it when the tone is the normal default. */
function toneFields(tone: StructuredTone): { tone?: StructuredTone } {
  return tone === "normal" ? {} : { tone };
}

/**
 * Normalize a sequence message kind and its common aliases.
 *
 * Args:
 *   value: Raw message kind from untrusted payload data.
 *
 * Returns:
 *   `"request"` (also the default), `"response"`, or null when unknown.
 */
function normalizeMessageKind(value: unknown): "request" | "response" | null {
  const key = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
  if (!key || key === "request" || key === "call" || key === "sync") return "request";
  if (key === "response" || key === "reply" || key === "return") return "response";
  return null;
}

/** Validate/normalize a flow/architecture diagram, or return null. */
function normalizeFlow(raw: Record<string, unknown>): StructuredDiagram | null {
  if (!Array.isArray(raw.nodes)) return null;
  if (raw.nodes.length === 0 || raw.nodes.length > MAX_FLOW_NODES) return null;
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : [];
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
  if (rawEdges.length > MAX_FLOW_EDGES || rawGroups.length > MAX_FLOW_GROUPS) return null;

  const groups: StructuredFlowGroup[] = [];
  const groupIds = new Set<string>();
  for (const item of rawGroups) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const id = idField(record.id);
    const label = textField(record.label, true);
    if (!id || !label || groupIds.has(id)) return null;
    groupIds.add(id);
    groups.push({ id, label });
  }

  const nodes: StructuredFlowNode[] = [];
  const nodeIds = new Set<string>();
  for (const item of raw.nodes) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const id = idField(record.id);
    const label = textField(record.label, true);
    if (!id || !label || nodeIds.has(id)) return null;
    const group = String(record.group ?? "").trim();
    if (group && !groupIds.has(group)) return null;
    const description = textField(record.description, false);
    if (description === null) return null;
    const tone = normalizeTone(record.tone);
    if (tone === null) return null;
    nodeIds.add(id);
    nodes.push({
      id,
      label,
      ...(group ? { group } : {}),
      ...(description ? { description } : {}),
      ...toneFields(tone),
    });
  }

  const edges: StructuredFlowEdge[] = [];
  const connected = new Set<string>();
  for (const item of rawEdges) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const from = String(record.from ?? record.source ?? record.from_id ?? "").trim();
    const to = String(record.to ?? record.target ?? record.to_id ?? "").trim();
    const label = textField(record.label, false);
    if (label === null) return null;
    if (!nodeIds.has(from) || !nodeIds.has(to) || from === to) return null;
    connected.add(from);
    connected.add(to);
    edges.push({ from, to, ...(label ? { label } : {}) });
  }
  if (nodeIds.size > 1) {
    if (edges.length === 0) return null;
    for (const id of nodeIds) {
      if (!connected.has(id)) return null;
    }
  }
  return {
    version: 1,
    kind: "flow",
    nodes,
    edges,
    ...(groups.length ? { groups } : {}),
  };
}

/** Validate/normalize a sequence diagram, or return null. */
function normalizeSequence(raw: Record<string, unknown>): StructuredDiagram | null {
  if (!Array.isArray(raw.participants) || !Array.isArray(raw.messages)) return null;
  if (
    raw.participants.length < 2 ||
    raw.participants.length > MAX_SEQUENCE_PARTICIPANTS ||
    raw.messages.length < 1 ||
    raw.messages.length > MAX_SEQUENCE_MESSAGES
  ) {
    return null;
  }

  const participants: StructuredSequenceParticipant[] = [];
  const participantIds = new Set<string>();
  for (const item of raw.participants) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const id = idField(record.id);
    const label = textField(record.label || id, true);
    if (!id || !label || participantIds.has(id)) return null;
    participantIds.add(id);
    participants.push({ id, label });
  }

  const messages: StructuredSequenceMessage[] = [];
  for (const item of raw.messages) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const from = String(record.from ?? record.source ?? record.from_id ?? "").trim();
    const to = String(record.to ?? record.target ?? record.to_id ?? "").trim();
    const label = textField(record.label, true);
    if (!label) return null;
    if (!participantIds.has(from) || !participantIds.has(to) || from === to) return null;
    const kind = normalizeMessageKind(record.kind);
    if (kind === null) return null;
    const tone = normalizeTone(record.tone);
    if (tone === null) return null;
    messages.push({
      from,
      to,
      label,
      ...(kind === "response" ? { kind: "response" as const } : {}),
      ...toneFields(tone),
    });
  }

  return { version: 1, kind: "sequence", participants, messages };
}

/** Validate/normalize a step trace, or return null. */
function normalizeStepTrace(raw: Record<string, unknown>): StructuredDiagram | null {
  const initial = textField(raw.initial_state, true);
  const resulting = textField(raw.resulting_state, true);
  const outcome = textField(raw.outcome, true);
  if (!initial || !resulting || !outcome || !Array.isArray(raw.events)) return null;
  if (raw.events.length === 0 || raw.events.length > MAX_TRACE_EVENTS) return null;
  const events: StructuredStepTraceEvent[] = [];
  for (const item of raw.events) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const label = textField(record.label ?? record.event ?? record.name ?? record.title, true);
    const state = textField(record.state ?? record.result ?? record.after, true);
    if (!label || !state) return null;
    events.push({ label, state });
  }
  if (clean(events[events.length - 1].state).toLowerCase() !== resulting.toLowerCase()) {
    return null;
  }
  return {
    version: 1,
    kind: "step_trace",
    initial_state: initial,
    events,
    resulting_state: resulting,
    outcome,
  };
}

/**
 * Compute the next available server in the ring direction.
 *
 * Args:
 *   servers: Ring servers with unique positions.
 *   position: Key position in degrees clockwise from 12 o'clock.
 *   direction: Ring traversal direction.
 *   unavailable: Optional unavailable server id to skip; empty means all up.
 *
 * Returns:
 *   The owning server id, or null when no server is available.
 */
export function ringOwner(
  servers: StructuredRingServer[],
  position: number,
  direction: "clockwise" | "counterclockwise",
  unavailable = "",
): string | null {
  const available = servers.filter((server) => server.id !== unavailable);
  if (available.length === 0) return null;
  if (direction === "clockwise") {
    const forward = available
      .filter((server) => server.position >= position)
      .sort((left, right) => left.position - right.position);
    return (forward[0] ?? [...available].sort((a, b) => a.position - b.position)[0]).id;
  }
  const backward = available
    .filter((server) => server.position <= position)
    .sort((left, right) => right.position - left.position);
  return (backward[0] ?? [...available].sort((a, b) => b.position - a.position)[0]).id;
}

/** Validate/normalize a hash ring, deriving missing key owners, or return null. */
function normalizeRing(raw: Record<string, unknown>): StructuredDiagram | null {
  if (!Array.isArray(raw.servers) || !Array.isArray(raw.keys)) return null;
  if (raw.servers.length === 0 || raw.servers.length > MAX_RING_SERVERS) return null;
  if (raw.keys.length === 0 || raw.keys.length > MAX_RING_KEYS) return null;
  const direction = raw.direction === "counterclockwise" ? "counterclockwise" : "clockwise";
  const unavailable = String(raw.unavailable ?? "").trim();

  const servers: StructuredRingServer[] = [];
  const serverIds = new Set<string>();
  const serverPositions = new Set<number>();
  for (const item of raw.servers) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const id = idField(record.id);
    const label = textField(record.label || record.id, true);
    const position = Number(record.position);
    if (!id || !label || !Number.isInteger(position) || position < 0 || position > 359) {
      return null;
    }
    if (serverIds.has(id) || serverPositions.has(position)) return null;
    serverIds.add(id);
    serverPositions.add(position);
    servers.push({ id, label, position });
  }
  if (unavailable && !serverIds.has(unavailable)) return null;
  if (unavailable && servers.every((server) => server.id === unavailable)) return null;

  const keys: StructuredRingKey[] = [];
  const keyIds = new Set<string>();
  const keyPositions = new Set<number>();
  for (const item of raw.keys) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    const id = idField(record.id);
    const label = textField(record.label || record.id, true);
    const position = Number(record.position);
    if (!id || !label || !Number.isInteger(position) || position < 0 || position > 359) {
      return null;
    }
    if (keyIds.has(id) || serverIds.has(id) || keyPositions.has(position)) return null;
    const expected = ringOwner(servers, position, direction, unavailable);
    if (!expected) return null;
    const given = String(record.owner ?? "").trim();
    if (given && (given === unavailable || given !== expected)) return null;
    keyIds.add(id);
    keyPositions.add(position);
    keys.push({ id, label, position, owner: given || expected });
  }
  return {
    version: 1,
    kind: "ring",
    direction,
    servers,
    keys,
    ...(unavailable ? { unavailable } : {}),
  };
}

/**
 * Validate and normalize a raw structured diagram payload.
 *
 * Args:
 *   raw: Untrusted decoded JSON payload from the API or a backup.
 *
 * Returns:
 *   A compact normalized `StructuredDiagram`, or null when invalid.
 */
export function normalizeStructuredDiagram(raw: unknown): StructuredDiagram | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.version !== undefined && Number(record.version) !== 1) return null;
  const kind = String(record.kind ?? "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
  if (
    kind === "flow" ||
    kind === "flowchart" ||
    kind === "architecture" ||
    kind === "flow_diagram"
  ) {
    return normalizeFlow(record);
  }
  if (
    kind === "sequence" ||
    kind === "sequence_diagram" ||
    kind === "interaction" ||
    kind === "message_flow"
  ) {
    return normalizeSequence(record);
  }
  if (
    kind === "step_trace" ||
    kind === "steptrace" ||
    kind === "state_trace" ||
    kind === "trace" ||
    kind === "step_by_step"
  ) {
    return normalizeStepTrace(record);
  }
  if (
    kind === "ring" ||
    kind === "hash_ring" ||
    kind === "consistent_hashing" ||
    kind === "ring_diagram"
  ) {
    return normalizeRing(record);
  }
  return null;
}

/**
 * Build an accessible plain-text equivalent from a normalized diagram.
 *
 * Args:
 *   diagram: Validated structured diagram.
 *
 * Returns:
 *   Plain-language sentences describing nodes/edges, trace states, or ring
 *   ownership (mirrors backend `structured_diagram_plain_text`).
 */
export function structuredDiagramPlainText(diagram: StructuredDiagram): string {
  if (diagram.kind === "flow") {
    const labels = new Map(diagram.nodes.map((node) => [node.id, node.label]));
    const parts = [`Flow: ${diagram.nodes.map((node) => node.label).join("; ")}.`];
    if (diagram.edges.length > 0) {
      const edges = diagram.edges.map((edge) => {
        const source = labels.get(edge.from) ?? edge.from;
        const target = labels.get(edge.to) ?? edge.to;
        return edge.label ? `${source} to ${target} (${edge.label})` : `${source} to ${target}`;
      });
      parts.push(`Connections: ${edges.join("; ")}.`);
    }
    return parts.join(" ");
  }
  if (diagram.kind === "sequence") {
    const labels = new Map(diagram.participants.map((participant) => [participant.id, participant.label]));
    const participantText = diagram.participants.map((participant) => participant.label).join(", ");
    const messageText = diagram.messages
      .map((message) => {
        const source = labels.get(message.from) ?? message.from;
        const target = labels.get(message.to) ?? message.to;
        const suffix = message.kind === "response" ? " (response)" : "";
        return `${source} to ${target}${suffix}: ${message.label}`;
      })
      .join("; ");
    return `Sequence: ${participantText}. Messages: ${messageText}.`;
  }
  if (diagram.kind === "step_trace") {
    const steps = diagram.events.map((event) => `${event.label}: ${event.state}`).join("; ");
    return (
      `Initial state: ${diagram.initial_state}. Steps: ${steps}. ` +
      `Final state: ${diagram.resulting_state}. Outcome: ${diagram.outcome}.`
    );
  }
  const serverLabels = new Map(diagram.servers.map((server) => [server.id, server.label]));
  const serverText = diagram.servers
    .map(
      (server) =>
        `${server.label} at ${server.position} degrees` +
        (server.id === diagram.unavailable ? " (unavailable)" : ""),
    )
    .join(", ");
  const keys = diagram.keys
    .map((key) => {
      const owner = serverLabels.get(key.owner) ?? key.owner;
      return `${key.label} at ${key.position} degrees is owned by ${owner}`;
    })
    .join("; ");
  return `Hash ring (${diagram.direction}): servers ${serverText}. Keys: ${keys}.`;
}

/**
 * Compute an SVG point for a 0-359 clockwise ring position.
 *
 * Args:
 *   position: Degrees clockwise from 12 o'clock.
 *   radius: Radius from the ring center.
 *   center: SVG center coordinate for both axes.
 *
 * Returns:
 *   `{x, y}` rounded to two decimals.
 */
export function ringPoint(
  position: number,
  radius: number,
  center = 180,
): { x: number; y: number } {
  const radians = (position * Math.PI) / 180;
  return {
    x: Math.round((center + radius * Math.sin(radians)) * 100) / 100,
    y: Math.round((center - radius * Math.cos(radians)) * 100) / 100,
  };
}
