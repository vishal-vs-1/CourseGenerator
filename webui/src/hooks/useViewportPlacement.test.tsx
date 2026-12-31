/* Regression tests for viewport-aware menu placement: flip only when the
 * opposite side fits, cap height to available space otherwise, and remeasure
 * when a menu's sub-view content changes. */

import { renderHook } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { computeViewportPlacement, useViewportPlacement } from "./useViewportPlacement";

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

function makePanel(getHeight: () => number): HTMLDivElement {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: getHeight });
  return el;
}

describe("computeViewportPlacement", () => {
  it("stays downward and reports available height when the menu fits below", () => {
    expect(
      computeViewportPlacement({
        anchorTop: 100,
        anchorBottom: 132,
        viewportHeight: 670,
        panelHeight: 200,
      }),
    ).toEqual({ placement: "down", maxHeight: 522 });
  });

  it("flips upward when only the space above fits the full menu", () => {
    expect(
      computeViewportPlacement({
        anchorTop: 540,
        anchorBottom: 572,
        viewportHeight: 670,
        panelHeight: 348,
      }),
    ).toEqual({ placement: "up", maxHeight: 524 });
  });

  it("keeps the preferred side and caps height when neither side fits", () => {
    expect(
      computeViewportPlacement({
        anchorTop: 319,
        anchorBottom: 351,
        viewportHeight: 670,
        panelHeight: 348,
      }),
    ).toEqual({ placement: "down", maxHeight: 303 });
  });

  it("keeps the preferred side for sub-pixel near-ties", () => {
    expect(
      computeViewportPlacement({
        anchorTop: 319.175,
        anchorBottom: 351.175,
        viewportHeight: 670,
        panelHeight: 372,
      }),
    ).toEqual({ placement: "down", maxHeight: 302 });
  });

  it("uses the larger side when neither fits and caps height for scrolling", () => {
    expect(
      computeViewportPlacement({
        anchorTop: 400,
        anchorBottom: 432,
        viewportHeight: 670,
        panelHeight: 600,
      }),
    ).toEqual({ placement: "up", maxHeight: 384 });
  });
});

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
    const panel = makePanel(() => 348);
    const { result } = renderHook(() => {
      const anchorRef = useRef<HTMLElement | null>(anchor);
      const panelRef = useRef<HTMLElement | null>(panel);
      return useViewportPlacement(true, anchorRef, panelRef);
    });
    expect(result.current).toEqual({ placement: "up", maxHeight: 524 });
  });

  it("stays downward and caps height when neither side has enough room", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 670 });
    const anchor = makeAnchor(319, 351);
    const panel = makePanel(() => 348);
    const { result } = renderHook(() => {
      const anchorRef = useRef<HTMLElement | null>(anchor);
      const panelRef = useRef<HTMLElement | null>(panel);
      return useViewportPlacement(true, anchorRef, panelRef);
    });
    expect(result.current).toEqual({ placement: "down", maxHeight: 303 });
  });

  it("remeasures when the menu content shrinks for a sub-view", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 670 });
    const anchor = makeAnchor(400, 432);
    let panelHeight = 600;
    const panel = makePanel(() => panelHeight);
    const { result, rerender } = renderHook(
      ({ measureKey }: { measureKey: number }) => {
        const anchorRef = useRef<HTMLElement | null>(anchor);
        const panelRef = useRef<HTMLElement | null>(panel);
        return useViewportPlacement(true, anchorRef, panelRef, "down", measureKey);
      },
      { initialProps: { measureKey: 0 } },
    );
    expect(result.current).toEqual({ placement: "up", maxHeight: 384 });

    panelHeight = 150;
    rerender({ measureKey: 1 });
    expect(result.current).toEqual({ placement: "down", maxHeight: 222 });
  });
});
