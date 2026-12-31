/* Tests for visual saved-highlight range matching and CSS Custom Highlight
 * registration: nested markdown text, section preference, cross-block quotes,
 * color registration/normalization, replacement, cleanup, and degradation. */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SAVED_HIGHLIGHT_NAMES,
  applySavedNoteHighlights,
  collectSavedHighlightRanges,
  findIntersectingHighlightIds,
  findSavedHighlightRange,
  savedHighlightName,
} from "./noteHighlights";

class FakeHighlight {
  ranges: Range[];

  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("saved note highlights", () => {
  it("matches whitespace-normalized quotes across inline markdown nodes", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <section id="note-section-0">
        <p>Some <strong>markdown</strong> body   text.</p>
        <button>Some markdown body text.</button>
      </section>
    `;
    document.body.appendChild(root);

    const range = findSavedHighlightRange(root, {
      quote: "Some markdown body text.",
      color: "yellow",
      section_index: 0,
    });

    expect(range).not.toBeNull();
    expect(range?.toString().replace(/\s+/g, " ")).toBe("Some markdown body text.");
    expect(range?.startContainer.parentElement?.closest("button")).toBeNull();
  });

  it("prefers the stored section when the same quote appears twice", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <section id="note-section-0"><p>Repeated quote.</p></section>
      <section id="note-section-1"><p>Repeated quote.</p></section>
    `;
    document.body.appendChild(root);

    const ranges = collectSavedHighlightRanges(root, [
      { quote: "Repeated quote.", color: "rose", section_index: 1 },
    ]);
    const range = ranges.get("pink")?.[0];

    expect(range).toBeDefined();
    expect(range?.startContainer.parentElement?.closest("section")?.id).toBe(
      "note-section-1",
    );
    expect(savedHighlightName("rose")).toBe("note-highlight-pink");
  });

  it("matches a quote spanning adjacent block elements", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <section id="note-section-0">
        <p>First paragraph text</p>
        <p>second paragraph text</p>
      </section>
    `;
    document.body.appendChild(root);

    const range = findSavedHighlightRange(root, {
      quote: "First paragraph text second paragraph text",
      color: "blue",
      section_index: 0,
    });

    expect(range).not.toBeNull();
    expect(range?.startContainer.textContent).toBe("First paragraph text");
    expect(range?.endContainer.textContent).toBe("second paragraph text");
  });

  it("finds saved highlights whose rendered ranges intersect a selection", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <section id="note-section-0">
        <p>Alpha beta gamma delta</p>
      </section>
    `;
    document.body.appendChild(root);
    const text = root.querySelector("p")?.firstChild as Text;
    const highlights = [
      { id: "h1", quote: "Alpha beta", color: "yellow", section_index: 0 },
      { id: "h2", quote: "gamma delta", color: "purple", section_index: 0 },
      { id: "h3", quote: "missing phrase", color: "blue", section_index: 0 },
    ];
    const select = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      return range;
    };

    expect(findIntersectingHighlightIds(root, highlights, select(6, 16))).toEqual([
      "h1",
      "h2",
    ]);
    expect(findIntersectingHighlightIds(root, highlights, select(0, 5))).toEqual(["h1"]);
    expect(findIntersectingHighlightIds(root, highlights, select(16, 16))).toEqual([]);
    expect(findIntersectingHighlightIds(root, highlights, select(11, 16))).toEqual(["h2"]);
    expect(findIntersectingHighlightIds(null, highlights, select(0, 5))).toEqual([]);
  });

  it("registers one Custom Highlight per color, replaces updates, and cleans up", () => {
    const registry = new Map<string, unknown>();
    vi.stubGlobal("CSS", { highlights: registry });
    vi.stubGlobal("Highlight", FakeHighlight);
    const root = document.createElement("div");
    root.innerHTML = `<section id="note-section-0"><p>Alpha beta gamma.</p></section>`;
    document.body.appendChild(root);

    const cleanup = applySavedNoteHighlights(root, [
      { quote: "Alpha beta", color: "yellow", section_index: 0 },
      { quote: "gamma", color: "purple", section_index: 0 },
    ]);

    expect(registry.get("note-highlight-yellow")).toBeInstanceOf(FakeHighlight);
    expect(registry.get("note-highlight-purple")).toBeInstanceOf(FakeHighlight);
    expect(registry.has("note-highlight-pink")).toBe(false);
    const yellow = registry.get("note-highlight-yellow") as FakeHighlight;
    expect(yellow.ranges.map((range) => range.toString())).toEqual(["Alpha beta"]);
    cleanup();
    for (const name of SAVED_HIGHLIGHT_NAMES) expect(registry.has(name)).toBe(false);

    const cleanupUpdated = applySavedNoteHighlights(root, [
      { quote: "Alpha beta", color: "pink", section_index: 0 },
    ]);
    expect(registry.has("note-highlight-yellow")).toBe(false);
    expect(registry.has("note-highlight-pink")).toBe(true);
    cleanupUpdated();
  });

  it("degrades silently when the CSS Custom Highlight API is unavailable", () => {
    vi.stubGlobal("CSS", {});
    const root = document.createElement("div");
    root.textContent = "Alpha beta";
    document.body.appendChild(root);

    const cleanup = applySavedNoteHighlights(root, [
      { quote: "Alpha", color: "yellow", section_index: 0 },
    ]);
    expect(() => cleanup()).not.toThrow();
  });
});
