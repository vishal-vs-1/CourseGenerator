/* Viewport-aware placement and sizing for anchored dropdown menus.
 *
 * Responsibilities:
 * - Choose whether a dropdown should open below ("down") or above ("up") its
 *   trigger, flipping only when the opposite side can contain the full menu.
 * - Return a max-height capped to the available space on the chosen side so a
 *   long menu scrolls inside the viewport instead of overflowing off-screen.
 * - Re-measure on open, viewport resize/scroll, panel size changes, and when a
 *   caller-supplied content key changes (for example a menu sub-view).
 *
 * Boundaries:
 * - Placement and size math only; callers still own the anchor/panel refs,
 *   visual classes, and rendering.
 */

import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

/** Vertical side on which a dropdown opens relative to its trigger. */
export type VerticalPlacement = "up" | "down";

/** Distance kept between the menu and its trigger (and the viewport edge). */
export const VIEWPORT_MENU_GAP = 8;

/** Sub-pixel tolerance so near-equal sides keep the preferred placement. */
const PLACEMENT_TIE_TOLERANCE = 1;

/** Resolved placement plus the maximum pixel height available on that side. */
export interface ViewportPlacement {
  /** Side chosen for the panel. */
  placement: VerticalPlacement;
  /** Upper bound for the panel height in CSS pixels (always >= 0). */
  maxHeight: number;
}

/** Inputs for pure viewport placement calculation. */
export interface ViewportPlacementInput {
  /** Trigger viewport top edge in CSS pixels. */
  anchorTop: number;
  /** Trigger viewport bottom edge in CSS pixels. */
  anchorBottom: number;
  /** Current viewport height in CSS pixels. */
  viewportHeight: number;
  /** Natural content height of the menu in CSS pixels. */
  panelHeight: number;
  /** Preferred side when both fit; defaults to "down". */
  preferred?: VerticalPlacement;
  /** Gap between trigger and menu plus viewport edge margin; defaults to 8. */
  gap?: number;
  /** Minimum margin kept from the viewport top/bottom; defaults to gap. */
  margin?: number;
}

/**
 * Choose a menu side and cap its height so it stays inside the viewport.
 *
 * A side is selected only when it fully fits the menu. When neither side fits,
 * the side with more available space wins and the menu receives a max-height
 * so it can scroll internally instead of overflowing the viewport. Ties keep
 * the preferred side, which avoids needless upward flips around mid-screen.
 *
 * Args:
 *   input: Trigger geometry, viewport height, and natural panel height.
 *
 * Returns:
 *   The chosen vertical placement and its available pixel height.
 */
export function computeViewportPlacement(input: ViewportPlacementInput): ViewportPlacement {
  const gap = input.gap ?? VIEWPORT_MENU_GAP;
  const margin = input.margin ?? gap;
  const preferred = input.preferred ?? "down";
  const panelHeight = Math.max(0, input.panelHeight);
  const spaceBelow = Math.max(
    0,
    input.viewportHeight - margin - (input.anchorBottom + gap),
  );
  const spaceAbove = Math.max(0, input.anchorTop - gap - margin);
  const fitsBelow = panelHeight <= spaceBelow;
  const fitsAbove = panelHeight <= spaceAbove;

  let placement: VerticalPlacement;
  if (preferred === "up") {
    placement = fitsAbove
      ? "up"
      : fitsBelow
        ? "down"
        : spaceAbove + PLACEMENT_TIE_TOLERANCE >= spaceBelow
          ? "up"
          : "down";
  } else {
    placement = fitsBelow
      ? "down"
      : fitsAbove
        ? "up"
        : spaceBelow + PLACEMENT_TIE_TOLERANCE >= spaceAbove
          ? "down"
          : "up";
  }
  const available = placement === "down" ? spaceBelow : spaceAbove;
  return { placement, maxHeight: Math.max(0, Math.floor(available)) };
}

/**
 * Resolve a viewport-safe placement and max-height for an anchored menu.
 *
 * Args:
 *   open: Whether the menu is currently mounted/open.
 *   anchorRef: Ref to the trigger whose rect anchors the menu.
 *   panelRef: Ref to the menu panel measured for natural content height.
 *   fallback: Preferred placement before/without measurement (default "down").
 *   measureKey: Optional content discriminator; changing it forces a
 *     re-measure even when the panel element itself stays mounted.
 *
 * Returns:
 *   The chosen placement and available pixel height for the current viewport.
 */
export function useViewportPlacement(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  fallback: VerticalPlacement = "down",
  measureKey?: unknown,
): ViewportPlacement {
  const [result, setResult] = useState<ViewportPlacement>(() => ({
    placement: fallback,
    maxHeight: 320,
  }));

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const rect = anchor.getBoundingClientRect();
      const rectHeight = panel.getBoundingClientRect().height;
      const panelHeight = panel.scrollHeight || rectHeight;
      const next = computeViewportPlacement({
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
        viewportHeight: window.innerHeight || 768,
        panelHeight,
        preferred: fallback,
      });
      setResult((previous) =>
        previous.placement === next.placement && previous.maxHeight === next.maxHeight
          ? previous
          : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    // Capture scroll from ancestors so an open menu keeps tracking viewport
    // room while the page scrolls under it.
    window.addEventListener("scroll", measure, true);
    const observer =
      typeof ResizeObserver !== "undefined" && panelRef.current
        ? new ResizeObserver(measure)
        : null;
    if (observer && panelRef.current) observer.observe(panelRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      observer?.disconnect();
    };
  }, [anchorRef, panelRef, open, fallback, measureKey]);

  return result;
}
