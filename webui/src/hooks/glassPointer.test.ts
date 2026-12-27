/* Pointer-flow helper tests: normalized offsets relative to the glass box and
 * document-level delegation for Dark Glass panels without per-panel handlers. */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installGlassPointerDelegation } from "./glassPointer";

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = "";
  delete document.documentElement.dataset.glass;
});

describe("installGlassPointerDelegation", () => {
  it("updates the nearest panel only while Dark Glass is active", () => {
    const panel = document.createElement("div");
    panel.className = "panel";
    const child = document.createElement("span");
    panel.appendChild(child);
    document.body.appendChild(panel);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 20,
      y: 100,
      left: 20,
      top: 100,
      width: 600,
      height: 100,
      right: 620,
      bottom: 200,
      toJSON: () => ({}),
    });
    cleanup = installGlassPointerDelegation();

    document.documentElement.dataset.glass = "false";
    fireEvent.pointerMove(child, { clientX: 260, clientY: 130, pointerType: "mouse" });
    expect(panel.style.getPropertyValue("--glass-glow")).toBe("");

    document.documentElement.dataset.glass = "true";
    fireEvent.pointerMove(child, { clientX: 260, clientY: 130, pointerType: "mouse" });
    expect(panel.style.getPropertyValue("--glass-x")).toBe("-2%");
    expect(panel.style.getPropertyValue("--glass-y")).toBe("-4%");
    expect(panel.style.getPropertyValue("--glass-glow")).toBe("1");

    fireEvent.pointerOut(child, { pointerType: "mouse", relatedTarget: document.body });
    expect(panel.style.getPropertyValue("--glass-glow")).toBe("0");
  });

  it("ignores touch pointer movement", () => {
    const panel = document.createElement("div");
    panel.className = "panel";
    document.body.appendChild(panel);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      toJSON: () => ({}),
    });
    cleanup = installGlassPointerDelegation();
    document.documentElement.dataset.glass = "true";

    fireEvent.pointerMove(panel, { clientX: 50, clientY: 50, pointerType: "touch" });
    expect(panel.style.getPropertyValue("--glass-glow")).toBe("");
  });
});
