/* Cross-theme, cross-width visual matrix for all structured diagram kinds.
 *
 * jsdom cannot compute real layout, so width cases verify the responsive
 * wrapper/scroll class contract while each kind checks accessible text,
 * escaping, long-label preservation, SVG/text presence, and tone classes. */

import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StructuredDiagram } from "./StructuredDiagram";
import { normalizeStructuredDiagram } from "./structuredDiagramModel";
import type { StructuredDiagram as StructuredDiagramData } from "../types";

const INJECTION = "<script>alert(1)</script><img src=x onerror=alert(1)> & ";

/** Build a whitespace-clean label of exactly 160 characters with markup. */
function longLabel(seed: string): string {
  const base = `${INJECTION}${seed} `;
  return `${base}${"x".repeat(160 - base.length)}`;
}

function valid(raw: unknown): StructuredDiagramData {
  const diagram = normalizeStructuredDiagram(raw);
  if (!diagram) throw new Error("matrix fixture did not normalize");
  return diagram;
}

const THEMES = [
  { name: "light", props: { "data-theme": "light" } as Record<string, string> },
  { name: "dark", props: { "data-theme": "dark" } as Record<string, string> },
  {
    name: "glass",
    props: { "data-theme": "dark", "data-glass": "true", className: "glass" } as Record<
      string,
      string
    >,
  },
];

const WIDTHS = [
  { name: "mobile-320", className: "w-[320px]" },
  { name: "mobile-390", className: "w-[390px]" },
  { name: "desktop", className: "w-full" },
];

const FLOW_LONG = longLabel("flow-start");
const SEQUENCE_LONG = longLabel("sequence-client");
const TRACE_LONG = longLabel("trace-step");
const RING_SERVER_LONG = longLabel("ring-server");
const RING_KEY_LONG = longLabel("ring-key");

const FIXTURES: Record<
  "flow" | "sequence" | "step_trace" | "ring",
  { build: () => StructuredDiagramData; longLabel: string; toneSelector: string; hasSvg: boolean }
> = {
  flow: {
    build: () =>
      valid({
        version: 1,
        kind: "flow",
        nodes: [
          {
            id: "start",
            label: FLOW_LONG,
            group: "g",
            description: longLabel("flow-description"),
            tone: "selected",
          },
          { id: "ok", label: "Done", tone: "ok" },
          { id: "warn", label: "Warn", tone: "warn" },
          { id: "fail", label: "Fail", tone: "failed" },
          { id: "alt", label: "Alt", tone: "alt" },
          { id: "off", label: "Off", tone: "offline" },
        ],
        edges: [
          { from: "start", to: "ok", label: longLabel("flow-edge") },
          { from: "start", to: "warn" },
          { from: "start", to: "fail" },
          { from: "start", to: "alt" },
          { from: "start", to: "off" },
        ],
        groups: [{ id: "g", label: "<b>Group</b>" }],
      }),
    longLabel: FLOW_LONG,
    toneSelector: ".tone-active, .tone-success, .tone-failure, .tone-warning, .tone-alternative, .tone-inactive",
    hasSvg: true,
  },
  sequence: {
    build: () =>
      valid({
        version: 1,
        kind: "sequence",
        participants: [
          { id: "client", label: SEQUENCE_LONG },
          { id: "api", label: "API Server" },
        ],
        messages: [
          { from: "client", to: "api", label: longLabel("sequence-request"), tone: "ok" },
          { from: "api", to: "client", label: "200 OK", kind: "reply", tone: "error" },
          { from: "client", to: "api", label: "retry", kind: "call", tone: "warn" },
          { from: "client", to: "api", label: "fallback", tone: "alt" },
          { from: "api", to: "client", label: "offline", kind: "return", tone: "offline" },
          { from: "client", to: "api", label: "active", tone: "current" },
        ],
      }),
    longLabel: SEQUENCE_LONG,
    toneSelector: ".tone-active, .tone-success, .tone-failure, .tone-warning, .tone-alternative, .tone-inactive",
    hasSvg: true,
  },
  step_trace: {
    build: () =>
      valid({
        version: 1,
        kind: "step_trace",
        initial_state: "Bucket has 2 tokens",
        events: [{ label: TRACE_LONG, state: "Bucket has 1 tokens" }],
        resulting_state: "Bucket has 1 tokens",
        outcome: "Request passes",
      }),
    longLabel: TRACE_LONG,
    toneSelector: ".structured-outcome-badge.tone-success",
    hasSvg: false,
  },
  ring: {
    build: () =>
      valid({
        version: 1,
        kind: "ring",
        direction: "counterclockwise",
        servers: [
          { id: "s0", label: RING_SERVER_LONG, position: 40 },
          { id: "s1", label: "Server B", position: 200 },
        ],
        keys: [
          { id: "k0", label: RING_KEY_LONG, position: 25 },
          { id: "k1", label: "Key 100", position: 100 },
        ],
        unavailable: "s0",
      }),
    longLabel: RING_SERVER_LONG,
    toneSelector: ".structured-ring-ownership",
    hasSvg: true,
  },
};

const KINDS = Object.keys(FIXTURES) as Array<keyof typeof FIXTURES>;

describe("structured diagram visual matrix", () => {
  it("covers all four supported kinds", () => {
    expect(new Set(KINDS)).toEqual(new Set(["flow", "sequence", "step_trace", "ring"]));
  });

  it.each(KINDS)("%s renders safely across themes and widths", (kind) => {
    const fixture = FIXTURES[kind];
    const diagram = fixture.build();
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const view = render(
          <div {...theme.props} className={`${theme.props.className ?? ""} ${width.className}`.trim()}>
            <StructuredDiagram diagram={diagram} caption={"Caption <b>safe</b> \u2192"} />
          </div>,
        );
        const wrapper = view.container.firstElementChild as HTMLElement;
        expect(wrapper.className).toContain(width.className);
        if (theme.name === "glass") expect(wrapper.getAttribute("data-glass")).toBe("true");
        if (theme.name === "dark") expect(wrapper.getAttribute("data-theme")).toBe("dark");

        const scroll = wrapper.querySelector(".structured-diagram-scroll");
        expect(scroll).not.toBeNull();
        expect(wrapper.querySelector("figure.structured-diagram")).not.toBeNull();

        const visual = within(wrapper).getByRole("img");
        const accessible = visual.getAttribute("aria-label") ?? "";
        expect(accessible.length).toBeGreaterThan(80);
        expect(accessible).toContain(fixture.longLabel);
        expect(accessible).toContain("<script>alert(1)</script>");
        expect(accessible).not.toContain("<b>safe</b>"); // caption markup is separate text
        expect(within(wrapper).getByText("Caption <b>safe</b> →")).toBeInTheDocument();

        // Raw HTML in labels must stay text, never element nodes.
        expect(wrapper.querySelectorAll("script, img, b").length).toBe(0);
        expect(wrapper.textContent ?? "").not.toContain("Visual unavailable");

        if (fixture.hasSvg) {
          expect(visual.tagName.toLowerCase()).toBe("svg");
          expect(visual.querySelector("title")?.textContent).toBe(accessible);
          expect(visual.querySelectorAll("text").length).toBeGreaterThan(0);
        } else {
          expect(visual.textContent ?? "").toContain("Initial state:");
          expect(visual.querySelector("ol.structured-events")).not.toBeNull();
        }
        expect(wrapper.querySelector(fixture.toneSelector)).not.toBeNull();
        if (kind === "ring") {
          expect(wrapper.querySelector(".structured-ring-key.is-selected")).not.toBeNull();
          expect(wrapper.querySelector(".structured-ring-server.is-owner")).not.toBeNull();
          expect(wrapper.querySelector(".structured-ring-server.is-unavailable")).not.toBeNull();
          expect(wrapper.querySelector(".structured-ring-direction-arrow")).not.toBeNull();
        }
        if (kind === "flow") {
          expect(wrapper.querySelector("path.structured-edge-line[marker-end]")).not.toBeNull();
          expect(wrapper.querySelector(".structured-group-box")).not.toBeNull();
        }
        if (kind === "sequence") {
          expect(wrapper.querySelector("line.structured-lifeline")).not.toBeNull();
          expect(wrapper.querySelector(".structured-message.is-response")).not.toBeNull();
        }
        view.unmount();
      }
    }
  });
});
