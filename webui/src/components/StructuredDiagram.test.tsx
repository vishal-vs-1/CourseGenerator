/* Render tests for validated structured diagrams (flow, sequence, trace, ring). */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StructuredDiagram } from "./StructuredDiagram";
import { normalizeStructuredDiagram } from "./structuredDiagramModel";
import type { StructuredDiagram as StructuredDiagramData } from "../types";

function valid(raw: unknown): StructuredDiagramData {
  const diagram = normalizeStructuredDiagram(raw);
  if (!diagram) throw new Error("fixture did not normalize");
  return diagram;
}

const FLOW = {
  version: 1,
  kind: "flow",
  nodes: [
    { id: "request", label: "Request", group: "g1", tone: "active" },
    { id: "check", label: "Token available?" },
    { id: "allow", label: "Consume token", tone: "success" },
    { id: "reject", label: "Return HTTP 429", tone: "failure" },
    { id: "later", label: "Deferred", tone: "inactive" },
  ],
  edges: [
    { from: "request", to: "check" },
    { from: "check", to: "allow", label: "Yes" },
    { from: "check", to: "reject", label: "No" },
    { from: "reject", to: "later" },
  ],
  groups: [{ id: "g1", label: "Ingress" }],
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
    { from: "api", to: "client", label: "200 OK", kind: "response", tone: "success" },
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

const RING_FAILURE = {
  version: 1,
  kind: "ring",
  direction: "clockwise",
  servers: [
    { id: "s0", label: "Server A (10.0.0.1)", position: 40 },
    { id: "s1", label: "Server B", position: 200 },
  ],
  keys: [
    { id: "k0", label: "Key 25", position: 25 },
    { id: "k1", label: "Key 100", position: 100 },
  ],
  unavailable: "s0",
};

const RING_INTERACTIVE = {
  version: 1,
  kind: "ring",
  direction: "clockwise",
  servers: [
    { id: "s0", label: "Server A", position: 40 },
    { id: "s1", label: "Server B", position: 200 },
  ],
  keys: [
    { id: "k0", label: "Key 25", position: 25 },
    { id: "k1", label: "Key 100", position: 100 },
  ],
};

describe("StructuredDiagram", () => {
  it("renders a connected flow SVG with markers, groups, labels, and tones", () => {
    const diagram = valid(FLOW);
    const { container } = render(
      <StructuredDiagram diagram={diagram} caption="Request flow \u2192 decision" />,
    );

    const visual = screen.getByRole("img");
    expect(visual).toHaveAttribute("aria-label");
    expect(visual.getAttribute("aria-label")).toContain("Token available?");
    expect(visual.getAttribute("aria-label")).toContain("Flow: Request; Token available?");
    expect(visual.tagName.toLowerCase()).toBe("svg");
    expect(visual).toHaveClass("structured-flow-svg");
    expect(visual.querySelector("title")?.textContent).toContain("Token available?");
    expect(container.querySelector(".structured-diagram-scroll")).not.toBeNull();
    expect(container.querySelector("ul.structured-edges")).toBeNull();

    const consumeLabels = within(visual).getAllByText("Consume token");
    expect(consumeLabels.length).toBeGreaterThan(0);
    expect(consumeLabels.some((node) => node.tagName.toLowerCase() === "tspan")).toBe(true);
    expect(within(visual).getByText("Ingress")).toBeInTheDocument();
    expect(within(visual).getByText("Yes")).toBeInTheDocument();
    expect(within(visual).getByText("No")).toBeInTheDocument();
    expect(screen.getByText("Request flow → decision")).toBeInTheDocument();

    const edgeLines = visual.querySelectorAll("path.structured-edge-line");
    expect(edgeLines).toHaveLength(4);
    for (const edge of edgeLines) {
      const markerEnd = edge.getAttribute("marker-end") ?? "";
      expect(markerEnd).toMatch(/^url\(#.+\)$/);
      const id = markerEnd.slice(5, -1);
      expect(visual.querySelector(`marker[id="${id}"]`)).not.toBeNull();
      expect(edge.getAttribute("d")).toMatch(/^M /);
    }
    expect(visual.querySelectorAll(".structured-flow-node")).toHaveLength(5);
    expect(visual.querySelector(".structured-flow-node.tone-active")).not.toBeNull();
    expect(visual.querySelector(".structured-flow-node.tone-success")).not.toBeNull();
    expect(visual.querySelector(".structured-flow-node.tone-failure")).not.toBeNull();
    expect(visual.querySelector(".structured-flow-node.tone-inactive")).not.toBeNull();
    expect(visual.querySelector(".structured-group-box")).not.toBeNull();
  });

  it("renders a sequence diagram with lifelines, ordered arrows, and dashed responses", () => {
    const diagram = valid(SEQUENCE);
    const { container } = render(<StructuredDiagram diagram={diagram} />);

    const visual = screen.getByRole("img");
    expect(visual).toHaveClass("structured-sequence-svg");
    expect(visual.getAttribute("aria-label")).toBe(
      "Sequence: Client, API Server. Messages: Client to API Server: GET /user; API Server to Client (response): 200 OK.",
    );
    expect(container.querySelector(".structured-diagram-scroll")).not.toBeNull();
    expect(within(visual).getAllByText("Client").length).toBeGreaterThan(0);
    expect(within(visual).getAllByText("API Server").length).toBeGreaterThan(0);
    expect(within(visual).getByText("GET /user")).toBeInTheDocument();
    expect(within(visual).getByText("200 OK")).toBeInTheDocument();

    const lifelines = visual.querySelectorAll("line.structured-lifeline");
    expect(lifelines).toHaveLength(2);
    for (const lifeline of lifelines) {
      expect(lifeline.getAttribute("stroke-dasharray")).toBeTruthy();
    }

    const messages = visual.querySelectorAll(".structured-message");
    expect(messages).toHaveLength(2);
    const request = messages[0];
    const response = messages[1];
    expect(request.classList.contains("is-response")).toBe(false);
    expect(response.classList.contains("is-response")).toBe(true);
    expect(response.classList.contains("tone-success")).toBe(true);

    const requestLine = request.querySelector(".structured-message-line")!;
    const responseLine = response.querySelector(".structured-message-line")!;
    expect(Number(requestLine.getAttribute("x1"))).toBeLessThan(
      Number(requestLine.getAttribute("x2")),
    );
    expect(Number(responseLine.getAttribute("x1"))).toBeGreaterThan(
      Number(responseLine.getAttribute("x2")),
    );
    expect(requestLine.getAttribute("stroke-dasharray")).toBeNull();
    expect(responseLine.getAttribute("stroke-dasharray")).toBe("6 4");
    for (const message of messages) {
      const markerEnd = message.querySelector(".structured-message-line")!.getAttribute("marker-end") ?? "";
      expect(markerEnd).toMatch(/^url\(#.+\)$/);
      const id = markerEnd.slice(5, -1);
      expect(visual.querySelector(`marker[id="${id}"]`)).not.toBeNull();
    }
    const indices = [...visual.querySelectorAll(".structured-message-index-text")].map(
      (node) => node.textContent,
    );
    expect(indices).toEqual(["1", "2"]);
    expect(visual.querySelector(".structured-message-label-bg")).not.toBeNull();
  });

  it("defensively draws self messages as a loop with an arrow", () => {
    const selfDiagram = {
      version: 1,
      kind: "sequence",
      participants: [
        { id: "client", label: "Client" },
        { id: "api", label: "API Server" },
      ],
      messages: [{ from: "client", to: "client", label: "local retry" }],
    } as unknown as StructuredDiagramData;
    const { container } = render(<StructuredDiagram diagram={selfDiagram} />);
    const message = container.querySelector(".structured-message")!;
    expect(message).not.toBeNull();
    const loop = message.querySelector("path.structured-message-line")!;
    expect(loop).not.toBeNull();
    expect(loop.getAttribute("d")).toMatch(/^M .* L .* L .* L /);
    expect(loop.getAttribute("marker-end")).toMatch(/^url\(#/);
    expect(within(message as HTMLElement).getByText("local retry")).toBeInTheDocument();
  });

  it("renders a step trace with state cards, timeline, dots, deltas, and outcome badge", () => {
    const diagram = valid(TRACE);
    const { container } = render(<StructuredDiagram diagram={diagram} />);

    const text = container.textContent ?? "";
    expect(text).toContain("Initial state:");
    expect(text).toContain("Bucket has 4 tokens");
    expect(text).toContain("Refill");
    expect(text).toContain("Bucket has 5 tokens");
    expect(text).toContain("Final state:");
    expect(text).toContain("Outcome:");
    expect(text).toContain("Request passes");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain(
      "Initial state: Bucket has 4 tokens.",
    );

    expect(container.querySelectorAll(".structured-trace-event")).toHaveLength(2);
    expect(container.querySelectorAll(".structured-meter").length).toBeGreaterThanOrEqual(3);
    for (const meter of container.querySelectorAll(".structured-meter")) {
      expect(meter.querySelectorAll(".structured-meter-dot").length).toBeLessThanOrEqual(8);
    }
    expect(container.querySelectorAll(".structured-meter-dot.is-filled").length).toBeGreaterThan(0);
    expect(container.querySelector(".structured-delta.is-up")?.textContent).toContain("+1");
    expect(container.querySelector(".structured-delta.is-down")?.textContent).toContain("-1");
    expect(container.querySelector(".structured-outcome-badge.tone-success")).not.toBeNull();
  });

  it("infers failure, warning, and neutral outcome tones", () => {
    const outcomeDiagram = (outcome: string) =>
      ({
        version: 1,
        kind: "step_trace",
        initial_state: "Bucket has 2 tokens",
        events: [{ label: "Use", state: "Bucket has 1 tokens" }],
        resulting_state: "Bucket has 1 tokens",
        outcome,
      }) as const;
    const { container, rerender } = render(
      <StructuredDiagram diagram={valid(outcomeDiagram("Request denied"))} />,
    );
    expect(container.querySelector(".structured-outcome-badge.tone-failure")).not.toBeNull();
    rerender(
      <StructuredDiagram diagram={valid(outcomeDiagram("Throttled with warning"))} />,
    );
    expect(container.querySelector(".structured-outcome-badge.tone-warning")).not.toBeNull();
    rerender(<StructuredDiagram diagram={valid(outcomeDiagram("Recorded"))} />);
    const neutral = container.querySelector(".structured-outcome-badge")!;
    expect(neutral.getAttribute("class") ?? "").not.toMatch(/tone-/);
  });

  it("renders ring originals, direction arrows, unavailable marker, and ownership stripping", () => {
    const diagram = valid(RING_FAILURE);
    const { container } = render(
      <StructuredDiagram diagram={diagram} caption="Ring after failure" />,
    );

    const svg = container.querySelector("svg.structured-ring")!;
    expect(svg).not.toBeNull();
    expect(screen.getByRole("img")).toBe(svg);
    expect(container.querySelector(".structured-diagram-scroll")).not.toBeNull();
    expect(container.querySelectorAll(".structured-ring-direction-arrow")).toHaveLength(2);
    for (const arrow of container.querySelectorAll(".structured-ring-direction-arrow")) {
      expect(arrow.getAttribute("marker-end")).toMatch(/^url\(#/);
    }
    expect(container.querySelector(".structured-ring-direction")?.textContent).toBe("clockwise");
    expect(container.querySelector(".structured-ring-ownership")).not.toBeNull();
    expect(container.querySelector(".structured-ring-server.is-unavailable")).not.toBeNull();
    expect(container.querySelector(".structured-ring-unavailable-slash")).not.toBeNull();
    expect(container.querySelector(".structured-ring-unavailable-label")?.textContent).toBe(
      "unavailable",
    );
    expect(container.querySelectorAll(".structured-ring-server.is-owner")).toHaveLength(1);

    // Original ids and labels appear directly; invented S1/K1 markers do not.
    expect(screen.getByText(/s0: Server A \(10\.0\.0\.1\) at 40°/)).toBeInTheDocument();
    expect(screen.getAllByText(/\(unavailable\)/).length).toBeGreaterThan(0);
    expect(screen.getByText(/k0: Key 25 at 25° → owned by Server B/)).toBeInTheDocument();
    expect(screen.getByText(/k1: Key 100 at 100° → owned by Server B/)).toBeInTheDocument();
    expect(screen.getByText(/was Server A \(10\.0\.0\.1\) → now Server B/)).toBeInTheDocument();
    expect(within(svg as unknown as HTMLElement).getByText("s0")).toBeInTheDocument();
    expect(
      within(svg as unknown as HTMLElement).getAllByText("Server B").length,
    ).toBeGreaterThan(0);
    expect(within(svg as unknown as HTMLElement).getByText("Key 25")).toBeInTheDocument();
    expect(container.textContent ?? "").not.toMatch(/\bS[12]\b/);
    expect(container.textContent ?? "").not.toMatch(/\bK[12]\b/);
    expect(screen.getByText("Ring after failure")).toBeInTheDocument();
  });

  it("selects keys by click and keyboard, highlighting the owner server and ownership arc", () => {
    const { container } = render(<StructuredDiagram diagram={valid(RING_INTERACTIVE)} />);
    const keys = [...container.querySelectorAll<SVGGElement>(".structured-ring-key")];
    expect(keys).toHaveLength(2);
    const initialSelected = container.querySelector(".structured-ring-key.is-selected")!;
    expect(initialSelected.getAttribute("data-key-id")).toBe("k0");
    expect(initialSelected.getAttribute("aria-pressed")).toBe("true");
    expect(initialSelected.getAttribute("tabindex")).toBe("0");
    expect(initialSelected.getAttribute("role")).toBe("button");
    expect(
      container.querySelector(".structured-ring-server.is-owner")?.getAttribute("data-server-id"),
    ).toBe("s0");
    const firstPath = container.querySelector(".structured-ring-ownership")?.getAttribute("d");
    expect(firstPath).toBeTruthy();

    const secondKey = keys.find((key) => key.getAttribute("data-key-id") === "k1")!;
    fireEvent.click(secondKey);
    expect(container.querySelector(".structured-ring-key.is-selected")?.getAttribute("data-key-id")).toBe(
      "k1",
    );
    expect(
      container.querySelector(".structured-ring-server.is-owner")?.getAttribute("data-server-id"),
    ).toBe("s1");
    const secondPath = container.querySelector(".structured-ring-ownership")?.getAttribute("d");
    expect(secondPath).toBeTruthy();
    expect(secondPath).not.toBe(firstPath);

    // Keyboard activation with Enter returns selection to the first key.
    fireEvent.keyDown(secondKey, { key: "Enter" });
    const firstKey = keys.find((key) => key.getAttribute("data-key-id") === "k0")!;
    fireEvent.keyDown(firstKey, { key: " " });
    expect(container.querySelector(".structured-ring-key.is-selected")?.getAttribute("data-key-id")).toBe(
      "k0",
    );
    expect(
      container.querySelector(".structured-ring-server.is-owner")?.getAttribute("data-server-id"),
    ).toBe("s0");
  });

  it("renders counterclockwise direction arrows and marker text fallbacks", () => {
    const diagram = valid({
      ...RING_INTERACTIVE,
      direction: "counterclockwise",
      keys: [{ id: "very-long-key-id", label: "An extremely long key label", position: 25 }],
    });
    const { container } = render(<StructuredDiagram diagram={diagram} />);
    expect(container.querySelector(".structured-ring-direction")?.textContent).toBe(
      "counterclockwise",
    );
    expect(container.querySelectorAll(".structured-ring-direction-arrow")).toHaveLength(2);
    const keyGroup = container.querySelector(".structured-ring-key")!;
    const text = keyGroup.querySelector("text")?.textContent ?? "";
    expect(text.length).toBeLessThanOrEqual(8);
    expect(text).not.toMatch(/^K1$/);
    expect(keyGroup.querySelector("title")?.textContent).toContain("An extremely long key label");
  });
});
