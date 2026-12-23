/* Text-selection capture for the Learn note reader (P4-03).
 *
 * Owns the DOM selection range check for the note container and turns a valid
 * in-note selection into a quote, viewport anchor, and nearest section index
 * for the floating SelectionPopover. The hook is presentation-adjacent only:
 * it performs no network calls and does not render. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

/** Captured selection details handed to the highlight popover. */
export interface NoteSelection {
  /** Trimmed, whitespace-collapsed selected text (bounded for storage). */
  quote: string;
  /** Zero-based nearest note section index; falls back to 0. */
  sectionIndex: number;
  /** Viewport anchor point (right/bottom of the selection range). */
  position: { x: number; y: number };
}

/** Maximum characters persisted from one selection. */
const MAX_QUOTE_LENGTH = 500;

/** Minimum trimmed selection length that opens the highlight popover. */
const MIN_QUOTE_LENGTH = 3;

/**
 * Resolve which numbered note section contains a DOM node.
 *
 * Args:
 *   container: The note wrapper element.
 *   node: The selection's start node.
 *
 * Returns:
 *   The zero-based `note-section-{i}` index, or 0 for the intro/unknown.
 */
function resolveSectionIndex(container: HTMLElement, node: Node): number {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!element) return 0;
  const section = element.closest("section[id^='note-section-']");
  if (!section || !container.contains(section)) return 0;
  const match = section.id.match(/^note-section-(\d+)$/);
  if (!match) return 0;
  const index = Number(match[1]);
  return Number.isInteger(index) && index >= 0 ? index : 0;
}

/**
 * Capture text selections made inside the note reading container.
 *
 * Args:
 *   topicId: Active topic id; changing it dismisses any open popover.
 *
 * Returns:
 *   A container ref, the captured selection (or null), a mouse-up handler for
 *   the note wrapper, and a clear helper that also drops the browser range.
 */
export function useNoteSelection(topicId: string | null) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selection, setSelection] = useState<NoteSelection | null>(null);

  const clearSelection = useCallback(() => {
    setSelection(null);
    const current = window.getSelection();
    if (current && !current.isCollapsed) current.removeAllRanges();
  }, []);

  // Switching topics must never leave a popover anchored to the old note.
  useEffect(() => {
    setSelection(null);
  }, [topicId]);

  // Scrolling moves the selection rect away from the fixed popover anchor;
  // dismiss instead of letting the popover float over unrelated text.
  useEffect(() => {
    if (!selection) return;
    const onScroll = () => setSelection(null);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [selection]);

  // Clicking outside the note or the popover dismisses the popover without
  // disturbing interactions inside its portal (role="dialog").
  useEffect(() => {
    if (!selection) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (target.closest('[role="dialog"], [role="menu"]')) return;
      setSelection(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [selection]);

  const onMouseUp = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    if (!container) return;
    const current = window.getSelection();
    if (!current || current.isCollapsed || current.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const quote = current.toString().replace(/\s+/g, " ").trim();
    if (quote.length < MIN_QUOTE_LENGTH) {
      setSelection(null);
      return;
    }
    const anchorNode = current.anchorNode;
    const focusNode = current.focusNode;
    if (
      !anchorNode ||
      !focusNode ||
      !container.contains(anchorNode) ||
      !container.contains(focusNode)
    ) {
      setSelection(null);
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) {
      setSelection(null);
      return;
    }
    const range = current.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    setSelection({
      quote: quote.slice(0, MAX_QUOTE_LENGTH),
      sectionIndex: resolveSectionIndex(container, range.startContainer),
      position: {
        // Anchor under the right edge of the selection; the popover clamps
        // itself to the viewport and flips above when space is tight.
        x: rect.right || rect.left,
        y: rect.bottom,
      },
    });
  }, []);

  return { containerRef, selection, onMouseUp, clearSelection };
}
