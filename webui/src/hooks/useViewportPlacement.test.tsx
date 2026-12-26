/* Regression tests for useViewportPlacement: anchored menus flip upward when
 * there is not enough room below the trigger, and otherwise stay downward. */

import { renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useViewportPlacement } from "./useViewportPlacement";

function rect(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 32,
    width: 32,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function makeAnchor(top: number, bottom: number): HTMLButtonElement {
  const el = document.createElement("button");
  el.getBoundingClientRect = () => rect(top, bottom);
  return el;
}

function makePanel(height: number): HTMLDivElement {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: height });
  return el;
}

describe("useViewportPlacement", () => {
  const originalHeight = window.innerHeight;

  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: originalHeight,
    });
  });

  it("flips upward when the trigger is near the bottom of the viewport", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 670 });
    const anchor = makeAnchor(540, 572);
    const panel = makePanel(348);
    const { result } = renderHook(() => {
      const anchorRef = useRef<HTMLElement | null>(anchor);
      const panelRef = useRef<HTMLElement | null>(panel);
      return useViewportPlacement(true, anchorRef, panelRef);
    });
    expect(result.current).toBe("up");
  });

  it("stays downward when plenty of space remains below", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 670 });
    const anchor = makeAnchor(100, 132);
    const panel = makePanel(348);
    const { result } = renderHook(() => {
      const anchorRef = useRef<HTMLElement | null>(anchor);
      const panelRef = useRef<HTMLElement | null>(panel);
      return useViewportPlacement(true, anchorRef, panelRef);
    });
    expect(result.current).toBe("down");
  });
});
