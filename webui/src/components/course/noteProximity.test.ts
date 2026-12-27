/* Tests for Dark Glass note text proximity highlighting: pure range selection
 * and CSS Custom Highlight installation/cleanup with stubbed browser APIs. */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NOTE_PROXIMITY_HIGHLIGHT,
  collectNoteWords,
  installNoteProximityHighlight,
  rangesNearPoint,
} from "./noteProximity";

const originalGetRect = Object.getOwnPropertyDescriptor(
  Range.prototype,
  "getBoundingClientRect",
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete document.documentElement.dataset.glass;
  if (originalGetRect) {
    Object.defineProperty(Range.prototype, "getBoundingClientRect", originalGetRect);
  } else {
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
  }
});

describe("rangesNearPoint", () => {
  it("picks words whose boxes fall within the proximity radius", () => {
    const near = {} as Range;
    const edge = {} as Range;
    const far = {} as Range;
    const words = [
      { range: near, rect: { left: 100, top: 100, right: 120, bottom: 112 } },
      { range: edge, rect: { left: 150, top: 100, right: 170, bottom: 112 } },
      { range: far, rect: { left: 400, top: 100, right: 420, bottom: 112 } },
    ];

    expect(rangesNearPoint(words, 110, 106, 50)).toEqual([near, edge]);
    expect(rangesNearPoint(words, 110, 106, 10)).toEqual([near]);
  });
});

describe("collectNoteWords", () => {
  it("skips controls, hidden text, and permalink anchors", () => {
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        return {
          left: 0,
          top: 0,
          right: this.toString().length * 6 || 1,
          bottom: 14,
          width: this.toString().length * 6 || 1,
          height: 14,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    });
    const root = document.createElement("div");
    root.innerHTML = `
      <p>Alpha beta</p>
      <button>Ignore button</button>
      <a aria-label="Permalink to Heading">#</a>
      <span class="sr-only">Hidden text</span>
    `;
    const words = collectNoteWords(root).map((entry) => entry.range.toString());
    expect(words).toEqual(["Alpha", "beta"]);
  });
});

describe("installNoteProximityHighlight", () => {
  it("sets the CSS highlight near the pointer and clears on leave", () => {
    const registry = new Map<string, unknown>();
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal("CSS", { highlights: registry });
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
    });
    const root = document.createElement("div");
    root.textContent = "Alpha beta gamma";
    document.body.appendChild(root);
    document.documentElement.dataset.glass = "true";

    const cleanup = installNoteProximityHighlight(root);
    fireEvent.pointerMove(root, { clientX: 5, clientY: 5, pointerType: "mouse" });
    expect(registry.has(NOTE_PROXIMITY_HIGHLIGHT)).toBe(true);

    fireEvent.pointerLeave(root);
    expect(registry.has(NOTE_PROXIMITY_HIGHLIGHT)).toBe(false);
    cleanup();
  });
});
