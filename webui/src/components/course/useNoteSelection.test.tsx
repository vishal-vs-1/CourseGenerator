/* Tests for selection capture on mouse, touch, and selectionchange.
 *
 * `captureSelection` is exercised directly with fake selection objects, and the
 * hook is rendered in a small harness to verify the selectionchange/touchend
 * and scroll/outside-dismiss listeners without real touch hardware. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  captureSelection,
  useNoteSelection,
} from "./useNoteSelection";
import type { SelectionLike } from "./useNoteSelection";

/** Build a DOMRect-like object for the mocked range measurement. */
function makeRect(left = 10, right = 110, top = 20, bottom = 40): DOMRect {
  return {
    left,
    right,
    top,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Build a fake selection anchored on `anchor` with the given text/range. */
function makeSelection(
  anchor: Node,
  range: Range,
  text: string,
  overrides: Partial<SelectionLike> = {},
): SelectionLike {
  // jsdom's Range lacks getBoundingClientRect/getClientRects, so define them.
  Object.defineProperty(range, "getBoundingClientRect", {
    configurable: true,
    value: () => makeRect(),
  });
  Object.defineProperty(range, "getClientRects", {
    configurable: true,
    value: () => [makeRect()],
  });
  return {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: anchor,
    focusNode: anchor,
    focusOffset: range.endOffset,
    toString: () => text,
    getRangeAt: () => range,
    ...overrides,
  };
}

/** Harness exposing hook output as text for assertions. */
function Harness({ topicId }: { topicId: string }) {
  const selection = useNoteSelection(topicId);
  return (
    <div>
      <div ref={selection.containerRef} onMouseUp={selection.onMouseUp}>
        <p>Outside any numbered section</p>
        <section id="note-section-0">
          <p id="p0">Alpha beta gamma delta</p>
        </section>
        <section id="note-section-1">
          <p id="p1">Second section text</p>
          <textarea id="inner-input" defaultValue="editable" />
        </section>
      </div>
      <output data-testid="selection">
        {selection.selection
          ? `${selection.selection.quote}|${selection.selection.sectionIndex}|${selection.selection.position.x},${selection.selection.position.y}`
          : "none"}
      </output>
      <button type="button" onClick={selection.clearSelection}>
        clear
      </button>
      <div data-testid="outside">outside</div>
    </div>
  );
}

describe("captureSelection helper", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    container.innerHTML = `
      <p id="intro">Intro paragraph text</p>
      <section id="note-section-0"><p id="p0">Alpha beta gamma</p></section>
      <section id="note-section-1"><p id="p1">Delta epsilon zeta</p><textarea id="ta">x</textarea></section>
    `;
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  function selectionOn(selector: string, text: string, overrides: Partial<SelectionLike> = {}) {
    const node = container.querySelector(selector) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    return makeSelection(node, range, text, overrides);
  }

  it("captures valid in-section selections with collapsed whitespace and viewport anchor", () => {
    const result = captureSelection(
      container,
      selectionOn("#p1", "  Delta\n  epsilon   zeta "),
    );
    expect(result).toMatchObject({
      quote: "Delta epsilon zeta",
      sectionIndex: 1,
      position: { x: 110, y: 40 },
    });
    expect(result?.range.toString()).toBe("Delta epsilon zeta");
  });

  it("falls back to section 0 for intro or unnumbered text", () => {
    const result = captureSelection(container, selectionOn("#intro", "Intro paragraph"));
    expect(result?.sectionIndex).toBe(0);
  });

  it("rejects collapsed, empty, short, or missing selections", () => {
    const range = document.createRange();
    const node = container.querySelector("#p0") as HTMLElement;
    expect(captureSelection(container, null)).toBeNull();
    expect(
      captureSelection(container, makeSelection(node, range, "Alpha beta", { isCollapsed: true })),
    ).toBeNull();
    expect(
      captureSelection(container, makeSelection(node, range, "Alpha beta", { rangeCount: 0 })),
    ).toBeNull();
    expect(captureSelection(container, selectionOn("#p0", " a "))).toBeNull();
  });

  it("rejects selections that start or end outside the note container", () => {
    const outside = document.createElement("p");
    outside.textContent = "outside text";
    document.body.appendChild(outside);
    const range = document.createRange();
    const node = container.querySelector("#p0") as HTMLElement;
    const mixed = makeSelection(node, range, "Alpha beta gamma", { focusNode: outside });
    expect(captureSelection(container, mixed)).toBeNull();
    outside.remove();
  });

  it("ignores selections anchored in inputs or dialogs", () => {
    const textarea = container.querySelector("#ta") as HTMLTextAreaElement;
    const range = document.createRange();
    range.selectNodeContents(container.querySelector("#p1") as HTMLElement);
    const inInput = makeSelection(textarea, range, "editable");
    expect(captureSelection(container, inInput)).toBeNull();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogText = document.createElement("p");
    dialogText.textContent = "dialog text";
    dialog.appendChild(dialogText);
    container.appendChild(dialog);
    const dialogRange = document.createRange();
    dialogRange.selectNodeContents(dialogText);
    const inDialog = makeSelection(dialogText, dialogRange, "dialog text");
    expect(captureSelection(container, inDialog)).toBeNull();
  });

  it("bounds long quotes to 500 characters", () => {
    const longText = "x".repeat(700);
    const result = captureSelection(container, selectionOn("#p0", longText));
    expect(result?.quote).toHaveLength(500);
  });

  it("anchors multiline forward selections at the last selected line endpoint", () => {
    const node = container.querySelector("#p1") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = makeSelection(node, range, "Delta epsilon zeta");
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => makeRect(10, 300, 20, 70),
    });
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [makeRect(10, 200, 20, 40), makeRect(10, 140, 50, 70)],
    });
    const result = captureSelection(container, selection);
    // Not the union box right edge (300); uses the real last-line end (140,70).
    expect(result?.position).toEqual({ x: 140, y: 70 });
  });

  it("anchors backward selections at the first selected line near the focus", () => {
    const node = container.querySelector("#p1") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = makeSelection(node, range, "Delta epsilon zeta", {
      focusOffset: range.startOffset,
    });
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => makeRect(10, 300, 20, 70),
    });
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [makeRect(40, 200, 20, 40), makeRect(10, 140, 50, 70)],
    });
    const result = captureSelection(container, selection);
    expect(result?.position).toEqual({ x: 40, y: 40 });
  });
});

describe("useNoteSelection listeners", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Create a fake live selection on the rendered paragraph. */
  function mockDomSelection(text: string, selector = "#p0") {
    const node = document.querySelector(selector) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    const fake = makeSelection(node, range, text);
    // clearSelection calls removeAllRanges on the live browser selection.
    (fake as unknown as { removeAllRanges: () => void }).removeAllRanges = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue(fake as unknown as Selection);
    return fake;
  }

  it("opens from selectionchange after the debounce delay", () => {
    render(<Harness topicId="t1" />);
    mockDomSelection("Alpha beta gamma");

    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(250);
    });

    expect(screen.getByTestId("selection")).toHaveTextContent("Alpha beta gamma|0|110,40");
  });

  it("opens from touchend and non-mouse pointerup after the short settle delay", () => {
    render(<Harness topicId="t1" />);
    mockDomSelection("Alpha beta gamma");

    act(() => {
      document.dispatchEvent(new Event("touchend"));
      vi.advanceTimersByTime(70);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("Alpha beta gamma|0");

    // Collapse the fake selection and clear, then simulate a pen pointerup.
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "clear" }));
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");

    mockDomSelection("Second section text", "#p1");
    act(() => {
      const event = new Event("pointerup", { bubbles: true });
      Object.defineProperty(event, "pointerType", { value: "touch" });
      document.dispatchEvent(event);
      vi.advanceTimersByTime(70);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("Second section text|1");
  });

  it("ignores mouse pointerup (mouse selections stay on the wrapper handler)", () => {
    render(<Harness topicId="t1" />);
    mockDomSelection("Alpha beta gamma");
    act(() => {
      const event = new Event("pointerup", { bubbles: true });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      document.dispatchEvent(event);
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");
  });

  it("does not open for collapsed selections or selections inside a textarea", () => {
    render(<Harness topicId="t1" />);
    const node = document.querySelector("#p0") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    vi.spyOn(window, "getSelection").mockReturnValue(
      makeSelection(node, range, "Alpha beta", { isCollapsed: true }) as unknown as Selection,
    );
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");

    const textarea = document.querySelector("#inner-input") as HTMLTextAreaElement;
    const inputRange = document.createRange();
    inputRange.selectNodeContents(node);
    vi.spyOn(window, "getSelection").mockReturnValue(
      makeSelection(textarea, inputRange, "editable value here") as unknown as Selection,
    );
    textarea.focus();
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");
  });

  it("closes on scroll, outside touchstart, and topic change", () => {
    const { rerender } = render(<Harness topicId="t1" />);
    const openPopover = () => {
      mockDomSelection("Alpha beta gamma");
      act(() => {
        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByTestId("selection")).toHaveTextContent("Alpha beta gamma");
    };

    openPopover();
    act(() => {
      fireEvent.scroll(window);
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");

    openPopover();
    act(() => {
      fireEvent.touchStart(screen.getByTestId("outside"));
    });
    expect(screen.getByTestId("selection")).toHaveTextContent("none");

    openPopover();
    rerender(<Harness topicId="t2" />);
    expect(screen.getByTestId("selection")).toHaveTextContent("none");
  });

  it("keeps mouse-up selection capture working on the note wrapper", () => {
    render(<Harness topicId="t1" />);
    mockDomSelection("Alpha beta gamma");
    const paragraph = document.querySelector("#p0") as HTMLElement;
    fireEvent.mouseUp(paragraph);
    expect(screen.getByTestId("selection")).toHaveTextContent("Alpha beta gamma|0|110,40");
  });
});
