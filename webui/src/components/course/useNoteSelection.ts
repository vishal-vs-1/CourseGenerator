/* Text-selection capture for the Learn note reader (P4-03; mouse + touch).
 *
 * Responsibilities:
 * - Turn a valid non-collapsed selection inside the note container into a
 *   trimmed quote, viewport anchor, and nearest section index for the floating
 *   SelectionPopover.
 * - Support mouse selection (wrapper `onMouseUp`) and touch/pen selection
 *   (document `selectionchange`, `touchend`, and non-mouse `pointerup` with a
 *   short settle delay because mobile selection handles update asynchronously).
 * - Ignore selections inside inputs/textareas/editable regions or dialogs, and
 *   dismiss the popover on scroll, outside mouse/touch, topic switch, or when
 *   the selection collapses on a new touch inside the note.
 *
 * Boundaries:
 * - Presentation-adjacent only: performs no network calls and does not render.
 * - `captureSelection` is exported as a pure DOM helper so tests can exercise
 *   selection rules without real browser selection handles. */

import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

/** Captured selection details handed to the highlight popover. */
export interface NoteSelection {
  /** Trimmed, whitespace-collapsed selected text (bounded for storage). */
  quote: string;
  /** Zero-based nearest note section index; falls back to 0. */
  sectionIndex: number;
  /** Viewport anchor at the selection focus endpoint (last-line end / backward start). */
  position: { x: number; y: number };
  /** Cloned DOM range snapshot used to find intersecting saved highlights. */
  range: Range;
}

/**
 * Minimal DOM Selection surface consumed by {@link captureSelection}.
 * Tests can pass a plain fake instead of constructing a browser Selection.
 */
export interface SelectionLike {
  isCollapsed: boolean;
  rangeCount: number;
  anchorNode: Node | null;
  focusNode: Node | null;
  /** Caret offset at the selection focus when available (direction detection). */
  focusOffset?: number;
  toString(): string;
  getRangeAt(index: number): Range;
}

/** Maximum characters persisted from one selection. */
const MAX_QUOTE_LENGTH = 500;

/** Minimum trimmed selection length that opens the highlight popover. */
const MIN_QUOTE_LENGTH = 3;

/** Delay after touchend/pointerup so mobile selection handles settle first. */
const TOUCH_CAPTURE_DELAY_MS = 60;

/** Debounce while dragging selection handles emits rapid selectionchange events. */
const SELECTION_CHANGE_DELAY_MS = 220;

/** Typing controls whose text selection must never open the highlight popover. */
const INTERACTIVE_SELECTOR = "input, textarea, select, [contenteditable='true']";

/** Overlays that own their own interactions and must be ignored as selection sources. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [aria-modal="true"]';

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
 * True when an element lives inside a typing control or an open dialog/menu.
 *
 * Args:
 *   element: Element to test, or null.
 *
 * Returns:
 *   True when selection capture should ignore this location.
 */
function isBlockedElement(element: Element | null | undefined): boolean {
  if (!element) return false;
  return Boolean(element.closest(`${INTERACTIVE_SELECTOR}, ${OVERLAY_SELECTOR}`));
}

/**
 * True when an event target belongs to a typing control or dialog/menu.
 *
 * Args:
 *   target: DOM event target to test.
 *
 * Returns:
 *   True when the event should not trigger selection capture.
 */
export function isSelectionBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return isBlockedElement(target);
}

/**
 * Validate a DOM selection and convert it into popover state.
 *
 * Args:
 *   container: The note wrapper element that must contain both selection ends.
 *   current: Live Selection (or a test double implementing {@link SelectionLike}).
 *
 * Returns:
 *   Captured selection details, or null when the selection is collapsed, too
 *   short, outside the container, or anchored in a control/dialog.
 */
export function captureSelection(
  container: HTMLElement,
  current: SelectionLike | null | undefined,
): NoteSelection | null {
  if (!current || current.isCollapsed || current.rangeCount === 0) return null;
  const quote = current.toString().replace(/\s+/g, " ").trim();
  if (quote.length < MIN_QUOTE_LENGTH) return null;
  const anchorNode = current.anchorNode;
  const focusNode = current.focusNode;
  if (
    !anchorNode ||
    !focusNode ||
    !container.contains(anchorNode) ||
    !container.contains(focusNode)
  ) {
    return null;
  }
  const anchorElement =
    anchorNode.nodeType === Node.ELEMENT_NODE
      ? (anchorNode as Element)
      : anchorNode.parentElement;
  // Selecting text inside a form control or dialog must never open the toolbar.
  if (isBlockedElement(anchorElement)) return null;
  const range = current.getRangeAt(0);
  const bounding = range.getBoundingClientRect();
  const rects =
    typeof range.getClientRects === "function"
      ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0)
      : [];
  // Anchor at the actual focus end of the selection instead of the union
  // bounding box: backward selections open near the first line and multiline
  // forward selections open at the real last-line endpoint rather than the
  // longest line's right edge.
  const backward =
    typeof current.focusOffset === "number" &&
    current.focusNode === range.startContainer &&
    current.focusOffset === range.startOffset &&
    !(current.focusNode === range.endContainer && current.focusOffset === range.endOffset);
  const firstRect = rects[0];
  const lastRect = rects[rects.length - 1];
  const anchor = backward
    ? firstRect
      ? { x: firstRect.left, y: firstRect.bottom }
      : { x: bounding.left, y: bounding.top }
    : lastRect
      ? { x: lastRect.right, y: lastRect.bottom }
      : { x: bounding.right || bounding.left, y: bounding.bottom };
  return {
    quote: quote.slice(0, MAX_QUOTE_LENGTH),
    sectionIndex: resolveSectionIndex(container, range.startContainer),
    position: anchor,
    range: range.cloneRange(),
  };
}

/**
 * Capture text selections made inside the note reading container on mouse,
 * touch, and pen input.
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
  const touchTimerRef = useRef<number | null>(null);
  const changeTimerRef = useRef<number | null>(null);

  const clearSelection = useCallback(() => {
    setSelection(null);
    const current = window.getSelection();
    if (current && !current.isCollapsed) current.removeAllRanges();
  }, []);

  // Switching topics must never leave a popover anchored to the old note.
  useEffect(() => {
    setSelection(null);
  }, [topicId]);

  // Drop any pending touch/selectionchange timers when the hook unmounts.
  useEffect(
    () => () => {
      if (touchTimerRef.current !== null) window.clearTimeout(touchTimerRef.current);
      if (changeTimerRef.current !== null) window.clearTimeout(changeTimerRef.current);
    },
    [],
  );

  /** Read the live DOM selection and update popover state when it is valid. */
  const captureFromDom = useCallback((closeOnMiss: boolean) => {
    const container = containerRef.current;
    if (!container) return;
    const current = window.getSelection();
    const captured = captureSelection(container, current as SelectionLike | null);
    if (captured) setSelection(captured);
    else if (closeOnMiss) setSelection(null);
  }, []);

  /** Detect touch/pen selection changes without breaking mouse `onMouseUp`. */
  useEffect(() => {
    function scheduleTouchCapture() {
      if (touchTimerRef.current !== null) window.clearTimeout(touchTimerRef.current);
      touchTimerRef.current = window.setTimeout(() => {
        touchTimerRef.current = null;
        captureFromDom(true);
      }, TOUCH_CAPTURE_DELAY_MS);
    }

    function onSelectionChange() {
      // Ignore selections owned by typing controls or dialogs (for example the
      // personal-note textarea or an open highlight editor).
      if (isBlockedElement(document.activeElement)) return;
      const current = window.getSelection();
      // Only non-collapsed selections open the popover; collapsing is handled
      // by explicit outside clicks/touches so tapping popover buttons is safe.
      if (!current || current.isCollapsed) return;
      const container = containerRef.current;
      if (!container || !current.anchorNode || !container.contains(current.anchorNode)) {
        return;
      }
      if (changeTimerRef.current !== null) window.clearTimeout(changeTimerRef.current);
      changeTimerRef.current = window.setTimeout(() => {
        changeTimerRef.current = null;
        // Only close on miss for explicit touch/pointer endings; a transient
        // collapsed state mid-drag must not dismiss an open popover.
        captureFromDom(false);
      }, SELECTION_CHANGE_DELAY_MS);
    }

    function onTouchEnd(event: TouchEvent) {
      if (isSelectionBlockedTarget(event.target)) return;
      // Mobile browsers finalize selection handles just after touchend.
      scheduleTouchCapture();
    }

    function onPointerUp(event: PointerEvent) {
      // Mouse selections are captured by the note wrapper's onMouseUp handler.
      if (event.pointerType === "mouse") return;
      if (isSelectionBlockedTarget(event.target)) return;
      scheduleTouchCapture();
    }

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("pointerup", onPointerUp);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("pointerup", onPointerUp);
    };
  }, [captureFromDom]);

  // Scrolling moves the selection rect away from the fixed popover anchor;
  // dismiss instead of letting the popover float over unrelated text.
  useEffect(() => {
    if (!selection) return;
    const onScroll = () => setSelection(null);
    function dismissIfOutside(target: EventTarget | null) {
      const element = target instanceof Element ? target : null;
      if (!element) return;
      if (containerRef.current?.contains(element)) return;
      if (element.closest(OVERLAY_SELECTOR)) return;
      setSelection(null);
    }
    const onMouseDown = (event: MouseEvent) => dismissIfOutside(event.target);
    const onTouchStart = (event: TouchEvent) => dismissIfOutside(event.target);
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("touchstart", onTouchStart, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("touchstart", onTouchStart);
    };
  }, [selection]);

  const onMouseUp = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    if (!container) return;
    if (isSelectionBlockedTarget(event.target)) {
      setSelection(null);
      return;
    }
    const current = window.getSelection();
    // Mouse-up with a collapsed or too-short selection closes the popover.
    setSelection(captureSelection(container, current as SelectionLike | null));
  }, []);

  return { containerRef, selection, onMouseUp, clearSelection };
}
