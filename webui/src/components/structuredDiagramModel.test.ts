/* Unit tests for structured diagram validation, plain text, and search words. */

import { describe, expect, it } from "vitest";

import { blockPlainText } from "./noteBlocks";
import {
  normalizeStructuredDiagram,
  ringOwner,
  ringPoint,
  structuredDiagramPlainText,
} from "./structuredDiagramModel";

const FLOW = {
  version: 1,
  kind: "flow",
  nodes: [
    { id: "request", label: "Request" },
    { id: "check", label: "Token available?" },
    { id: "allow", label: "Consume token" },
    { id: "reject", label: "Return 429" },
  ],
  edges: [
    { from: "request", to: "check" },
    { from: "check", to: "allow", label: "Yes" },
    { from: "check", to: "reject", label: "No" },
  ],
};

const TRACE = {
  version: 1,
  kind: "step_trace",
  initial_state: "Bucket has 4 tokens",
  events: [
    { label: "Refill", state: "Bucket has 5 tokens" },
    { label: "Request", state: "Bucket has 4 tokens" },
  ],
  resulting_state: "Bucket has 4 tokens",
  outcome: "Request passes",
};

const RING = {
  version: 1,
  kind: "ring",
  direction: "clockwise",
  servers: [
    { id: "s1", label: "Server A", position: 40 },
    { id: "s2", label: "Server B", position: 200 },
  ],
  keys: [
    { id: "k1", label: "Key 25", position: 25 },
    { id: "k2", label: "Key 100", position: 100 },
  ],
};

describe("structuredDiagram", () => {
  it("normalizes flow, step trace, and ring payloads with accessible text", () => {
    const flow = normalizeStructuredDiagram(FLOW);
    expect(flow?.kind).toBe("flow");
    const flowText = structuredDiagramPlainText(flow!);
    expect(flowText).toContain("Flow: Request; Token available?");
    expect(flowText).toContain("Token available? to Consume token (Yes)");

    const trace = normalizeStructuredDiagram(TRACE);
    expect(trace?.kind).toBe("step_trace");
    expect(structuredDiagramPlainText(trace!)).toContain(
      "Initial state: Bucket has 4 tokens.",
    );

    const ring = normalizeStructuredDiagram(RING);
    expect(ring?.kind).toBe("ring");
    if (ring?.kind === "ring") {
      expect(ring.keys[0].owner).toBe("s1");
      expect(ring.keys[1].owner).toBe("s2");
    }
    expect(structuredDiagramPlainText(ring!)).toContain(
      "Key 25 at 25 degrees is owned by Server A",
    );
  });

  it("derives ring ownership after failure and validates ownership claims", () => {
    const afterFailure = normalizeStructuredDiagram({ ...RING, unavailable: "s1" });
    expect(afterFailure?.kind).toBe("ring");
    if (afterFailure?.kind === "ring") {
      expect(afterFailure.keys[0].owner).toBe("s2");
      expect(afterFailure.keys[1].owner).toBe("s2");
    }
    expect(
      structuredDiagramPlainText(afterFailure!),
    ).toContain("Server A at 40 degrees (unavailable)");

    expect(
      normalizeStructuredDiagram({
        ...RING,
        keys: [{ id: "k1", label: "Key 25", position: 25, owner: "s2" }],
      }),
    ).toBeNull();
    expect(normalizeStructuredDiagram({ ...RING, unavailable: "s1", keys: [] })).toBeNull();
  });

  it("rejects malformed and out-of-bounds structured data", () => {
    expect(normalizeStructuredDiagram(null)).toBeNull();
    expect(normalizeStructuredDiagram({ ...FLOW, version: 2 })).toBeNull();
    expect(normalizeStructuredDiagram({ ...FLOW, nodes: [] })).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...FLOW,
        edges: [{ from: "request", to: "missing" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...TRACE,
        resulting_state: "Bucket has 0 tokens",
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...RING,
        servers: [{ id: "s1", label: "Server A", position: 360 }],
      }),
    ).toBeNull();
  });

  it("includes structured diagram text in block plain text and word count", () => {
    const text = blockPlainText({
      type: "visual",
      visual_caption: "Hash ring",
      diagram: normalizeStructuredDiagram(RING) ?? undefined,
      visual_html: "<div>ignored markup</div>",
    });
    expect(text).toContain("Hash ring");
    expect(text).toContain("Hash ring (clockwise): servers Server A at 40 degrees");
    expect(text).not.toContain("ignored markup");
  });

  it("computes SVG ring points from clockwise degrees", () => {
    expect(ringPoint(0, 100)).toEqual({ x: 180, y: 80 });
    expect(ringPoint(90, 100)).toEqual({ x: 280, y: 180 });
  });

  it("exports ringOwner and honors unavailable/all-up modes", () => {
    const servers = RING.servers;
    expect(ringOwner(servers, 25, "clockwise")).toBe("s1");
    expect(ringOwner(servers, 25, "clockwise", "s1")).toBe("s2");
    expect(ringOwner(servers, 25, "counterclockwise")).toBe("s2");
  });
});

const BASE_SEQUENCE = {
  version: 1,
  kind: "sequence",
  participants: [
    { id: "client", label: "Client" },
    { id: "api", label: "API Server" },
  ],
  messages: [
    { from: "client", to: "api", label: "GET /user" },
    { from: "api", to: "client", label: "Response", kind: "response" },
  ],
};

/** Build a sequence fixture with a valid participant list and many messages. */
function sequenceWithMessages(count: number): Record<string, unknown> {
  return {
    ...BASE_SEQUENCE,
    messages: Array.from({ length: count }, (_unused, index) => ({
      from: index % 2 === 0 ? "client" : "api",
      to: index % 2 === 0 ? "api" : "client",
      label: `message ${index}`,
    })),
  };
}

describe("structuredDiagram sequence and tone support", () => {
  it("normalizes sequence payloads and builds the backend plain-text contract", () => {
    const sequence = normalizeStructuredDiagram(BASE_SEQUENCE);
    expect(sequence?.kind).toBe("sequence");
    if (sequence?.kind !== "sequence") throw new Error("expected sequence");
    expect(sequence.participants).toEqual([
      { id: "client", label: "Client" },
      { id: "api", label: "API Server" },
    ]);
    expect(sequence.messages[0]).toEqual({
      from: "client",
      to: "api",
      label: "GET /user",
    });
    expect(sequence.messages[1]).toEqual({
      from: "api",
      to: "client",
      label: "Response",
      kind: "response",
    });
    expect(structuredDiagramPlainText(sequence)).toBe(
      "Sequence: Client, API Server. Messages: Client to API Server: GET /user; API Server to Client (response): Response.",
    );
  });

  it("accepts sequence kind aliases and cleans labels with id fallbacks", () => {
    for (const kind of ["sequence_diagram", "interaction", "message_flow", "sequence-diagram"]) {
      const normalized = normalizeStructuredDiagram({
        ...BASE_SEQUENCE,
        kind,
        participants: [
          { id: "client" },
          { id: "api", label: "  API   Server " },
        ],
      });
      expect(normalized?.kind).toBe("sequence");
      if (normalized?.kind !== "sequence") throw new Error("expected sequence");
      expect(normalized.participants).toEqual([
        { id: "client", label: "client" },
        { id: "api", label: "API Server" },
      ]);
    }
  });

  it("normalizes sequence message kinds, aliases, tones, and source aliases", () => {
    const normalized = normalizeStructuredDiagram({
      ...BASE_SEQUENCE,
      messages: [
        { source: "client", target: "api", label: "one", kind: "call" },
        { from: "api", to: "client", label: "two", kind: "sync", tone: "ok" },
        { from: "client", to: "api", label: "three", kind: "reply", tone: "error" },
        { from: "api", to: "client", label: "four", kind: "return", tone: "normal" },
        { from: "client", to: "api", label: "five", tone: "warn" },
        { from: "api", to: "client", label: "six", tone: "current" },
      ],
    });
    expect(normalized?.kind).toBe("sequence");
    if (normalized?.kind !== "sequence") throw new Error("expected sequence");
    expect(normalized.messages).toEqual([
      { from: "client", to: "api", label: "one" },
      { from: "api", to: "client", label: "two", tone: "success" },
      { from: "client", to: "api", label: "three", kind: "response", tone: "failure" },
      { from: "api", to: "client", label: "four", kind: "response" },
      { from: "client", to: "api", label: "five", tone: "warning" },
      { from: "api", to: "client", label: "six", tone: "active" },
    ]);
    expect("kind" in normalized.messages[0]).toBe(false);
    expect("tone" in normalized.messages[3]).toBe(false);
  });

  it("rejects malformed sequence payloads", () => {
    const base = BASE_SEQUENCE;
    expect(
      normalizeStructuredDiagram({
        ...base,
        participants: [{ id: "client", label: "Client" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        participants: Array.from({ length: 13 }, (_unused, index) => ({
          id: `p${index}`,
          label: `P${index}`,
        })),
      }),
    ).toBeNull();
    expect(normalizeStructuredDiagram({ ...base, messages: [] })).toBeNull();
    expect(normalizeStructuredDiagram(sequenceWithMessages(40))?.kind).toBe("sequence");
    expect(normalizeStructuredDiagram(sequenceWithMessages(41))).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        participants: [
          { id: "client", label: "Client" },
          { id: "client", label: "Duplicate" },
        ],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        participants: [{ id: "bad id!", label: "Bad" }, base.participants[1]],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        messages: [{ from: "client", to: "missing", label: "x" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        messages: [{ from: "client", to: "client", label: "self" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        messages: [{ from: "client", to: "api", label: "   " }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        messages: [{ from: "client", to: "api", label: "x", kind: "broadcast" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        messages: [{ from: "client", to: "api", label: "x", tone: "loud" }],
      }),
    ).toBeNull();
    expect(
      normalizeStructuredDiagram({
        ...base,
        participants: [
          { id: "client", label: "x".repeat(161) },
          { id: "api", label: "API" },
        ],
      }),
    ).toBeNull();
  });

  it("normalizes flow node tones via aliases and omits normal", () => {
    const flowWithTone = (tone: unknown) => ({
      ...FLOW,
      nodes: FLOW.nodes.map((node, index) =>
        index === 0 ? { ...node, tone } : node,
      ),
    });
    const aliases: Array<[string, string]> = [
      ["current", "active"],
      ["selected", "active"],
      ["error", "failure"],
      ["failed", "failure"],
      ["warn", "warning"],
      ["muted", "inactive"],
      ["offline", "inactive"],
      ["alt", "alternative"],
      ["ok", "success"],
      ["pass", "success"],
      [" Pass ", "success"],
    ];
    for (const [raw, expected] of aliases) {
      const normalized = normalizeStructuredDiagram(flowWithTone(raw));
      expect(normalized?.kind).toBe("flow");
      if (normalized?.kind !== "flow") throw new Error("expected flow");
      expect(normalized.nodes[0].tone).toBe(expected);
    }
    const normal = normalizeStructuredDiagram(flowWithTone("normal"));
    expect(normal?.kind).toBe("flow");
    if (normal?.kind !== "flow") throw new Error("expected flow");
    expect("tone" in normal.nodes[0]).toBe(false);
    const omitted = normalizeStructuredDiagram(flowWithTone(undefined));
    if (omitted?.kind !== "flow") throw new Error("expected flow");
    expect("tone" in omitted.nodes[0]).toBe(false);

    expect(normalizeStructuredDiagram(flowWithTone("loud"))).toBeNull();
    expect(normalizeStructuredDiagram(flowWithTone("emergency"))).toBeNull();
  });

  it("keeps all four supported kinds in the block plain text fallback", () => {
    const sequence = normalizeStructuredDiagram(BASE_SEQUENCE);
    expect(sequence).not.toBeNull();
    const text = blockPlainText({
      type: "visual",
      diagram: sequence ?? undefined,
    });
    expect(text).toContain("Sequence: Client, API Server.");
    expect(text).toContain("API Server to Client (response): Response");
  });
});
