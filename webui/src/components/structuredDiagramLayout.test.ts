/* Unit tests for pure structured-diagram layout and ring/sequence helpers. */

import { describe, expect, it } from "vitest";

import {
  FLOW_LABEL_MAX_CHARS,
  FLOW_NODE_MAX_WIDTH,
  FLOW_NODE_MIN_WIDTH,
  layoutFlowDiagram,
  layoutSequenceDiagram,
  ringLabelOffsets,
  ringMarkerText,
  wrapText,
  type FlowLayout,
  type LayoutPoint,
  type LayoutRect,
  type SequenceDiagramData,
} from "./structuredDiagramLayout";
import { normalizeStructuredDiagram } from "./structuredDiagramModel";
import type { StructuredDiagram } from "../types";

function valid(raw: unknown): StructuredDiagram {
  const diagram = normalizeStructuredDiagram(raw);
  if (!diagram) throw new Error("fixture did not normalize");
  return diagram;
}

function flow(raw: unknown): Extract<StructuredDiagram, { kind: "flow" }> {
  const diagram = valid(raw);
  if (diagram.kind !== "flow") throw new Error("expected flow");
  return diagram;
}

function sequence(raw: unknown): SequenceDiagramData {
  const diagram = valid(raw);
  if (diagram.kind !== "sequence") throw new Error("expected sequence");
  return diagram;
}

const BRANCH_FLOW = {
  version: 1,
  kind: "flow",
  nodes: [
    { id: "request", label: "Request", group: "ingress", description: "Client sends one request" },
    { id: "check", label: "Token available?", description: "Inspect the bucket" },
    { id: "allow", label: "Consume token", tone: "success" },
    { id: "reject", label: "Return HTTP 429", tone: "failure" },
  ],
  edges: [
    { from: "request", to: "check" },
    { from: "check", to: "allow", label: "Yes" },
    { from: "check", to: "reject", label: "No" },
  ],
  groups: [{ id: "ingress", label: "Ingress" }],
};

const CYCLE_FLOW = {
  version: 1,
  kind: "flow",
  nodes: [
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "c", label: "Gamma" },
  ],
  edges: [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
    { from: "c", to: "a", label: "retry" },
  ],
};

const SEQUENCE = {
  version: 1,
  kind: "sequence",
  participants: [
    { id: "client", label: "Client" },
    { id: "api", label: "API Server" },
  ],
  messages: [
    { from: "client", to: "api", label: "GET /user" },
    { from: "api", to: "client", label: "200 OK", kind: "response" },
  ],
};

function overlaps(left: LayoutRect, right: LayoutRect): boolean {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  );
}

function insideBounds(rect: LayoutRect, layout: FlowLayout, epsilon = 0.01): boolean {
  return (
    rect.x >= -epsilon &&
    rect.y >= -epsilon &&
    rect.x + rect.width <= layout.width + epsilon &&
    rect.y + rect.height <= layout.height + epsilon
  );
}

function pointsText(path: string): LayoutPoint[] {
  const matches = [...path.matchAll(/[ML]\s+(-?[\d.]+)\s+(-?[\d.]+)/g)];
  return matches.map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
}

function near(left: number, right: number): boolean {
  return Math.abs(left - right) < 0.011;
}

function onBoundary(point: LayoutPoint, rect: LayoutRect): boolean {
  const withinX = point.x >= rect.x - 0.01 && point.x <= rect.x + rect.width + 0.01;
  const withinY = point.y >= rect.y - 0.01 && point.y <= rect.y + rect.height + 0.01;
  const onVerticalEdge =
    (near(point.x, rect.x) || near(point.x, rect.x + rect.width)) && withinY;
  const onHorizontalEdge =
    (near(point.y, rect.y) || near(point.y, rect.y + rect.height)) && withinX;
  return onVerticalEdge || onHorizontalEdge;
}

describe("wrapText", () => {
  it("wraps words and breaks overlong words without dropping characters", () => {
    const lines = wrapText("One two three four five six seven", 10);
    expect(lines.every((line) => line.length <= 10)).toBe(true);
    expect(lines.join(" ")).toBe("One two three four five six seven");

    const longWord = wrapText("abcdefghijklmnopqrstuvwxyz", 8);
    expect(longWord).toEqual(["abcdefgh", "ijklmnop", "qrstuvwx", "yz"]);
    expect(wrapText("   ", 10)).toEqual([]);
  });
});

describe("layoutFlowDiagram", () => {
  it("assigns longest-path layers and keeps deterministic input ordering", () => {
    const layout = layoutFlowDiagram(flow(BRANCH_FLOW));
    expect(layout.layers).toEqual([["request"], ["check"], ["allow", "reject"]]);

    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(byId.get("request")?.layer).toBe(0);
    expect(byId.get("check")?.layer).toBe(1);
    expect(byId.get("allow")?.layer).toBe(2);
    expect(byId.get("reject")?.layer).toBe(2);
    expect(byId.get("request")?.indexInLayer).toBe(0);

    // Same-layer nodes are ordered by input order and separated horizontally.
    const allow = byId.get("allow")!;
    const reject = byId.get("reject")!;
    expect(allow.x).toBeLessThan(reject.x);
    expect(allow.y).toBeCloseTo(reject.y, 5);
    expect(allow.x + allow.width).toBeLessThanOrEqual(reject.x + 0.001);
    expect(byId.get("request")!.y).toBeLessThan(byId.get("check")!.y);
    expect(byId.get("check")!.y).toBeLessThan(byId.get("allow")!.y);

    expect(layoutFlowDiagram(flow(BRANCH_FLOW))).toEqual(layout);
  });

  it("layers cycles via back edges without breaking geometry", () => {
    const layout = layoutFlowDiagram(flow(CYCLE_FLOW));
    expect(layout.layers).toEqual([["a"], ["b"], ["c"]]);
    const backEdges = layout.edges.filter((edge) => edge.isBackEdge);
    expect(backEdges).toHaveLength(1);
    expect(backEdges[0].from).toBe("c");
    expect(backEdges[0].to).toBe("a");
    expect(backEdges[0].points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
    expect(backEdges[0].labelLines).toEqual(["retry"]);
    expect(backEdges[0].labelBox).toBeDefined();

    for (const node of layout.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(node.width).toBeGreaterThanOrEqual(FLOW_NODE_MIN_WIDTH);
      expect(node.width).toBeLessThanOrEqual(FLOW_NODE_MAX_WIDTH);
      expect(node.height).toBeGreaterThan(0);
      expect(insideBounds(node, layout)).toBe(true);
    }
  });

  it("never overlaps flow nodes and wraps long labels/descriptions", () => {
    const longLabel =
      "A very long node label that keeps going across several wrapped lines to verify every word survives layout".slice(
        0,
        160,
      );
    const longDescription = "Detailed explanation ".repeat(12).slice(0, 160);
    const diagram = flow({
      version: 1,
      kind: "flow",
      nodes: [
        { id: "first", label: longLabel, description: longDescription },
        { id: "second", label: "Short", tone: "warning" },
      ],
      edges: [{ from: "first", to: "second", label: "a long edge label that should wrap nicely" }],
    });
    const layout = layoutFlowDiagram(diagram);
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        expect(overlaps(layout.nodes[i], layout.nodes[j])).toBe(false);
      }
    }
    for (const node of layout.nodes) {
      expect(node.width).toBeGreaterThanOrEqual(FLOW_NODE_MIN_WIDTH);
      expect(node.width).toBeLessThanOrEqual(FLOW_NODE_MAX_WIDTH);
      expect(insideBounds(node, layout)).toBe(true);
      expect(node.labelLines.length).toBeGreaterThan(0);
      expect(node.labelLines.every((line) => line.length <= FLOW_LABEL_MAX_CHARS)).toBe(true);
    }
    const first = layout.nodes.find((node) => node.id === "first")!;
    expect(first.labelLines.join(" ")).toContain(longLabel);
    expect(first.descriptionLines.length).toBeGreaterThan(1);
    expect(first.description).toBe(diagram.nodes[0].description);
    expect(layout.edges[0].labelLines.every((line) => line.length <= 24)).toBe(true);
    expect(layout.edges[0].labelBox).toBeDefined();
  });

  it("renders group boxes that enclose grouped nodes and include labels", () => {
    const layout = layoutFlowDiagram(flow(BRANCH_FLOW));
    expect(layout.groups).toHaveLength(1);
    const group = layout.groups[0];
    expect(group.id).toBe("ingress");
    expect(group.label).toBe("Ingress");
    expect(group.nodeIds).toEqual(["request"]);
    const request = layout.nodes.find((node) => node.id === "request")!;
    expect(group.x).toBeLessThanOrEqual(request.x);
    expect(group.y).toBeLessThanOrEqual(request.y);
    expect(group.x + group.width).toBeGreaterThanOrEqual(request.x + request.width);
    expect(group.y + group.height).toBeGreaterThanOrEqual(request.y + request.height);
    expect(group.labelX).toBeGreaterThanOrEqual(0);
    expect(group.labelY).toBeGreaterThanOrEqual(0);
  });

  it("routes every edge from a source boundary to a target boundary with labels clear of nodes", () => {
    const layout = layoutFlowDiagram(flow(BRANCH_FLOW));
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    const labelBoxes: LayoutRect[] = [];
    for (const edge of layout.edges) {
      const from = byId.get(edge.from)!;
      const to = byId.get(edge.to)!;
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
      expect(onBoundary(edge.points[0], from)).toBe(true);
      expect(onBoundary(edge.points[edge.points.length - 1], to)).toBe(true);
      if (!edge.isBackEdge) {
        // Forward edges leave the source bottom and enter the target top.
        expect(near(edge.points[0].y, from.y + from.height)).toBe(true);
        expect(near(edge.points[edge.points.length - 1].y, to.y)).toBe(true);
      }
      expect(pointsText(edge.path)).toEqual(edge.points);
      for (const point of edge.points) {
        expect(point.x).toBeGreaterThanOrEqual(-0.01);
        expect(point.x).toBeLessThanOrEqual(layout.width + 0.01);
        expect(point.y).toBeGreaterThanOrEqual(-0.01);
        expect(point.y).toBeLessThanOrEqual(layout.height + 0.01);
      }
      if (edge.label) {
        expect(edge.labelBox).toBeDefined();
        const box = edge.labelBox!;
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        expect(insideBounds(box, layout)).toBe(true);
        for (const node of layout.nodes) {
          expect(overlaps(box, node)).toBe(false);
        }
        for (const other of labelBoxes) {
          expect(overlaps(box, other)).toBe(false);
        }
        labelBoxes.push(box);
      }
    }
  });

  it("handles a single-node flow with a positive padded viewBox", () => {
    const layout = layoutFlowDiagram(
      flow({ version: 1, kind: "flow", nodes: [{ id: "only", label: "Only node" }] }),
    );
    expect(layout.nodes).toHaveLength(1);
    expect(layout.edges).toHaveLength(0);
    expect(layout.groups).toEqual([]);
    expect(layout.width).toBeGreaterThanOrEqual(560);
    expect(layout.height).toBeGreaterThan(0);
    expect(layout.viewBox).toBe(`0 0 ${layout.width} ${layout.height}`);
    expect(insideBounds(layout.nodes[0], layout)).toBe(true);
    const [width, height] = layout.viewBox.split(" ").slice(2).map(Number);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
  });

  it("keeps back-edge routing and labels inside the computed viewBox", () => {
    const layout = layoutFlowDiagram(flow(CYCLE_FLOW));
    for (const edge of layout.edges) {
      for (const point of edge.points) {
        expect(point.x).toBeGreaterThanOrEqual(0);
        expect(point.x).toBeLessThanOrEqual(layout.width);
        expect(point.y).toBeGreaterThanOrEqual(0);
        expect(point.y).toBeLessThanOrEqual(layout.height);
      }
      if (edge.labelBox) {
        expect(insideBounds(edge.labelBox, layout)).toBe(true);
      }
    }
  });
});

describe("layoutSequenceDiagram", () => {
  it("orders messages vertically between participant lifelines", () => {
    const layout = layoutSequenceDiagram(sequence(SEQUENCE));
    expect(layout.participants).toHaveLength(2);
    expect(layout.messages).toHaveLength(2);
    const [client, api] = layout.participants;
    expect(client.centerX).toBeLessThan(api.centerX);
    expect(client.y).toBe(api.y);
    expect(client.y).toBeGreaterThan(0);
    expect(layout.width).toBeGreaterThanOrEqual(560);
    expect(layout.viewBox).toBe(`0 0 ${layout.width} ${layout.height}`);
    expect(layout.lifelineBottom).toBeGreaterThan(layout.lifelineTop);

    const [request, response] = layout.messages;
    expect(request.kind).toBe("request");
    expect(response.kind).toBe("response");
    expect(request.x1).toBe(client.centerX);
    expect(request.x2).toBe(api.centerX);
    expect(response.x1).toBe(api.centerX);
    expect(response.x2).toBe(client.centerX);
    expect(response.arrowY).toBeGreaterThan(request.arrowY);
    expect(request.indexBadge.cx).toBeLessThan(request.labelX);
    for (const message of layout.messages) {
      expect(message.labelLines.length).toBeGreaterThan(0);
      expect(message.labelBox.x).toBeGreaterThanOrEqual(0);
      expect(message.labelBox.x + message.labelBox.width).toBeLessThanOrEqual(layout.width);
      expect(message.labelBox.y).toBeGreaterThanOrEqual(0);
      expect(message.labelBox.y + message.labelBox.height).toBeLessThanOrEqual(layout.height);
      expect(message.path.startsWith("M ")).toBe(true);
    }
  });

  it("defensively lays out self messages as a loop path", () => {
    const selfSequence = {
      version: 1,
      kind: "sequence",
      participants: [
        { id: "client", label: "Client" },
        { id: "api", label: "API Server" },
      ],
      messages: [{ from: "client", to: "client", label: "local retry" }],
    } as unknown as SequenceDiagramData;
    const layout = layoutSequenceDiagram(selfSequence);
    expect(layout.messages).toHaveLength(1);
    const message = layout.messages[0];
    expect(message.isSelf).toBe(true);
    expect(message.x1).toBe(message.x2);
    expect(pointsText(message.path)).toHaveLength(4);
    expect(message.labelBox.x).toBeGreaterThanOrEqual(0);
    expect(message.labelBox.x + message.labelBox.width).toBeLessThanOrEqual(layout.width);
  });

  it("keeps sequence labels/lines within bounds for long labels", () => {
    const long = "Long message label ".repeat(10).trim().slice(0, 160);
    const layout = layoutSequenceDiagram(
      sequence({
        ...SEQUENCE,
        messages: [{ from: "client", to: "api", label: long, kind: "response" }],
      }),
    );
    const message = layout.messages[0];
    expect(message.labelLines.length).toBeGreaterThan(1);
    expect(message.labelLines.join(" ")).toBe(long);
    expect(message.labelBox.x).toBeGreaterThanOrEqual(0);
    expect(message.labelBox.x + message.labelBox.width).toBeLessThanOrEqual(layout.width);
    expect(message.labelBox.y + message.labelBox.height).toBeLessThanOrEqual(layout.height);
    expect(layout.height).toBeGreaterThan(layout.lifelineTop);
  });
});

describe("ring helpers", () => {
  it("uses original labels or ids for markers and never invents S1/K1 numbers", () => {
    expect(ringMarkerText("Server A", "s1")).toBe("Server A");
    expect(ringMarkerText("Server A (10.0.0.1)", "s1")).toBe("s1");
    expect(ringMarkerText("Key 100", "k1")).toBe("Key 100");
    const truncated = ringMarkerText("VeryLongDescriptiveLabel", "also-long-id-here");
    expect(truncated).toBe("VeryLon…");
    expect(truncated.length).toBeLessThanOrEqual(8);
    expect(truncated).not.toMatch(/^[SK]\d+$/);
  });

  it("offsets crowded ring labels radially and leaves isolated markers alone", () => {
    expect(ringLabelOffsets([])).toEqual([]);
    expect(ringLabelOffsets([0, 180])).toEqual([
      { position: 0, offset: 0, crowded: false },
      { position: 180, offset: 0, crowded: false },
    ]);
    const pair = ringLabelOffsets([0, 5]);
    expect(pair.map((entry) => entry.crowded)).toEqual([true, true]);
    expect(pair.every((entry) => entry.offset !== 0)).toBe(true);
    expect(pair[0].offset).not.toBe(pair[1].offset);
    expect(pair.map((entry) => entry.position)).toEqual([0, 5]);

    const triple = ringLabelOffsets([0, 5, 10]);
    expect(new Set(triple.map((entry) => entry.offset)).size).toBe(3);
    expect(triple.every((entry) => entry.crowded)).toBe(true);

    const wrapped = ringLabelOffsets([355, 5]);
    expect(wrapped.map((entry) => entry.crowded)).toEqual([true, true]);
    expect(new Set(wrapped.map((entry) => entry.offset)).size).toBe(2);

    const sparse = ringLabelOffsets([0, 20, 40]);
    expect(sparse.every((entry) => entry.offset === 0 && !entry.crowded)).toBe(true);
  });
});
