/* Viewport-aware vertical placement for anchored dropdown menus.
 *
 * Responsibilities:
 * - Choose whether a dropdown should open below ("down") or above ("up") its
 *   trigger based on available viewport space and the menu's rendered height.
 * - Re-measure on open and window resize while open.
 *
 * Boundaries:
 * - Placement logic only; callers still own the anchor/panel refs, portal or
 *   absolute positioning, and visual classes for each placement.
 */

import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

/** Vertical side on which a dropdown opens relative to its trigger. */
export type VerticalPlacement = "up" | "down";

/**
 * Resolve a viewport-safe vertical placement for an anchored menu.
 *
 * Args:
 *   open: Whether the menu is currently mounted/open.
 *   anchorRef: Ref to the trigger or its relative wrapper.
 *   panelRef: Ref to the menu panel whose scrollHeight indicates needed space.
 *   fallback: Placement used before measurement (defaults to "down").
 *
 * Returns:
 *   "down" when the panel fits below or below has at least as much room as
 *   above; otherwise "up".
 */
export function useViewportPlacement(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  fallback: VerticalPlacement = "down",
): VerticalPlacement {
  const [placement, setPlacement] = useState<VerticalPlacement>(fallback);

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const rect = anchor.getBoundingClientRect();
      const viewportHeight = window.innerHeight || 768;
      const gap = 8;
      const availableHeight = Math.max(0, viewportHeight - gap * 2);
      const needed = Math.min(panel.scrollHeight || 320, availableHeight);
      const spaceBelow = viewportHeight - rect.bottom - gap;
      const spaceAbove = rect.top - gap;
      setPlacement(spaceBelow >= needed || spaceBelow >= spaceAbove ? "down" : "up");
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [anchorRef, open, panelRef]);

  return placement;
}
