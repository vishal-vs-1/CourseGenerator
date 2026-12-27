/* Pointer-tracking helpers for liquid-glass surfaces.
 *
 * Responsibilities:
 * - Translate pointer coordinates into normalized flow offsets consumed by
 *   the `.liquid-glass::before` water-like color wash (--glass-x, --glass-y,
 *   --glass-glow).
 * - Provide shared React pointer handlers so the subtle color flow follows the
 *   mouse only while it is over the element and fades out on leave/cancel.
 *
 * Boundaries:
 * - DOM/CSS variable updates only; surfaces own their tint variables and
 *   visual styling in `index.css`. Non-Dark-Glass themes hide the pointer flow.
 */

import type { PointerEvent as ReactPointerEvent } from "react";

/** React pointer handlers spread onto a `.liquid-glass` element. */
export interface GlassPointerHandlers {
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/**
 * Move the water-like color flow toward a viewport pointer coordinate.
 *
 * Args:
 *   element: Glass surface receiving the CSS variables.
 *   clientX: Pointer X in viewport coordinates.
 *   clientY: Pointer Y in viewport coordinates.
 */
export function updateGlassPointer(
  element: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  // Clamp to the box and map to a subtle -10%..10% flow offset so the soft
  // gradient layers drift rather than forming a spotlight at the cursor.
  const ratioX = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const ratioY = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const flowX = Math.round((ratioX - 0.5) * 200) / 10;
  const flowY = Math.round((ratioY - 0.5) * 200) / 10;
  element.style.setProperty("--glass-x", `${flowX}%`);
  element.style.setProperty("--glass-y", `${flowY}%`);
  element.style.setProperty("--glass-glow", "1");
}

/**
 * Hide the glass spotlight, returning the surface to its dark transparent base.
 *
 * Args:
 *   element: Glass surface whose glow should be cleared.
 */
export function clearGlassPointer(element: HTMLElement): void {
  element.style.setProperty("--glass-glow", "0");
}

/** Shared pointer handlers for cards and floating reader actions. */
export const glassPointerHandlers: GlassPointerHandlers = {
  onPointerMove(event) {
    // Touch scrolling should not leave a spotlight stuck at the last touch point.
    if (event.pointerType === "touch") return;
    updateGlassPointer(event.currentTarget, event.clientX, event.clientY);
  },
  onPointerLeave(event) {
    clearGlassPointer(event.currentTarget);
  },
  onPointerCancel(event) {
    clearGlassPointer(event.currentTarget);
  },
};

/**
 * Document-level delegation so every Dark Glass `.panel`/`.liquid-glass`
 * surface gets the same pointer flow without adding handlers to each caller.
 *
 * Returns:
 *   Cleanup function removing the document listeners.
 */
export function installGlassPointerDelegation(): () => void {
  function resolveSurface(target: EventTarget | null): HTMLElement | null {
    if (document.documentElement.dataset.glass !== "true") return null;
    if (!(target instanceof Element)) return null;
    return target.closest<HTMLElement>(".liquid-glass, .panel");
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerType === "touch") return;
    const surface = resolveSurface(event.target);
    if (!surface) return;
    updateGlassPointer(surface, event.clientX, event.clientY);
  }

  function onPointerOut(event: PointerEvent): void {
    const surface = resolveSurface(event.target);
    if (!surface) return;
    const next = event.relatedTarget;
    if (next instanceof Node && surface.contains(next)) return;
    clearGlassPointer(surface);
  }

  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("pointerout", onPointerOut, { passive: true });
  return () => {
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerout", onPointerOut);
  };
}
