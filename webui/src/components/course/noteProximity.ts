/* Mouse-proximity text highlighting for the main note in Dark Glass mode.
 *
 * Responsibilities:
 * - Collect word-sized text ranges inside the rendered note without changing
 *   React's DOM tree.
 * - Use the CSS Custom Highlight API (`::highlight(note-proximity)`) to
 *   highlight words near the pointer, throttled with requestAnimationFrame and
 *   cleared on pointer leave or when Dark Glass is turned off.
 *
 * Boundaries:
 * - DOM/highlight API only; note rendering and base reader styles stay in
 *   NoteBody/TopicReader/index.css. Degrades silently where CSS Custom
 *   Highlight is unavailable.
 */

/** Registered CSS Custom Highlight name. */
export const NOTE_PROXIMITY_HIGHLIGHT = "note-proximity";
/** Words whose boxes are within this pixel distance of the pointer highlight. */
export const NOTE_PROXIMITY_RADIUS_PX = 72;

/** One word range and its cached viewport rectangle. */
export interface ProximityWord {
  range: Range;
  rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  };
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

type HighlightConstructor = new (...ranges: Range[]) => unknown;

/** Read the browser's CSS Custom Highlight registry, if available. */
function getHighlightRegistry(): HighlightRegistryLike | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  return css?.highlights ?? null;
}

/** Read the browser's Highlight constructor, if available. */
function getHighlightConstructor(): HighlightConstructor | null {
  return (globalThis as { Highlight?: HighlightConstructor }).Highlight ?? null;
}

/**
 * Collect visible word ranges under a note container, caching their boxes.
 *
 * Args:
 *   root: Note content wrapper (typically around NoteBody).
 *
 * Returns:
 *   Word ranges with viewport rectangles, skipping controls/hidden text and
 *   zero-size ranges.
 */
export function collectNoteWords(root: HTMLElement): ProximityWord[] {
  const words: ProximityWord[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (
        parent.closest(
          "button, script, style, noscript, svg, [aria-hidden='true'], .sr-only, a[aria-label^='Permalink']",
        )
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue ?? "";
    const pattern = /\S+/g;
    let match = pattern.exec(text);
    while (match) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rect = range.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        words.push({
          range,
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
          },
        });
      }
      match = pattern.exec(text);
    }
    node = walker.nextNode();
  }
  return words;
}

/**
 * Pick word ranges whose boxes lie within a radius of a viewport point.
 *
 * Args:
 *   words: Cached word ranges with rectangles.
 *   clientX: Pointer X in viewport coordinates.
 *   clientY: Pointer Y in viewport coordinates.
 *   radius: Proximity radius in CSS pixels.
 *
 * Returns:
 *   Ranges for words intersecting the pointer's proximity radius.
 */
export function rangesNearPoint(
  words: readonly ProximityWord[],
  clientX: number,
  clientY: number,
  radius: number,
): Range[] {
  const radiusSq = radius * radius;
  const picked: Range[] = [];
  for (const { range, rect } of words) {
    // Distance to the nearest point on the word's bounding box.
    const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
    const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
    if (dx * dx + dy * dy <= radiusSq) picked.push(range);
  }
  return picked;
}

/**
 * Install pointer-proximity highlighting for one note container.
 *
 * Args:
 *   root: Note content wrapper to watch and scan for word ranges.
 *
 * Returns:
 *   Cleanup function removing listeners, observers, and the active highlight.
 */
export function installNoteProximityHighlight(root: HTMLElement): () => void {
  const registry = getHighlightRegistry();
  const HighlightClass = getHighlightConstructor();
  if (!registry || !HighlightClass) return () => undefined;

  let words: ProximityWord[] | null = null;
  let frame: number | null = null;
  let pointerX = 0;
  let pointerY = 0;

  const clear = (): void => {
    registry.delete(NOTE_PROXIMITY_HIGHLIGHT);
  };

  const apply = (): void => {
    frame = null;
    if (document.documentElement.dataset.glass !== "true") {
      clear();
      return;
    }
    const entries = words ?? (words = collectNoteWords(root));
    const ranges = rangesNearPoint(entries, pointerX, pointerY, NOTE_PROXIMITY_RADIUS_PX);
    if (ranges.length === 0) {
      clear();
      return;
    }
    registry.set(NOTE_PROXIMITY_HIGHLIGHT, new HighlightClass(...ranges));
  };

  const schedule = (): void => {
    if (frame !== null) return;
    if (typeof requestAnimationFrame === "function") {
      frame = requestAnimationFrame(apply);
    } else {
      apply();
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") return;
    if (document.documentElement.dataset.glass !== "true") {
      clear();
      return;
    }
    pointerX = event.clientX;
    pointerY = event.clientY;
    schedule();
  };

  const onPointerLeave = (): void => {
    clear();
  };

  const invalidateGeometry = (): void => {
    words = null;
    schedule();
  };

  root.addEventListener("pointermove", onPointerMove, { passive: true });
  root.addEventListener("pointerleave", onPointerLeave);
  root.addEventListener("pointercancel", onPointerLeave);
  window.addEventListener("scroll", invalidateGeometry, { passive: true, capture: true });
  window.addEventListener("resize", invalidateGeometry);
  window.addEventListener("blur", onPointerLeave);

  const observer = new MutationObserver(() => {
    words = null;
    if (document.documentElement.dataset.glass !== "true") clear();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-glass"],
  });

  return () => {
    if (frame !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frame);
    }
    clear();
    root.removeEventListener("pointermove", onPointerMove);
    root.removeEventListener("pointerleave", onPointerLeave);
    root.removeEventListener("pointercancel", onPointerLeave);
    window.removeEventListener("scroll", invalidateGeometry, true);
    window.removeEventListener("resize", invalidateGeometry);
    window.removeEventListener("blur", onPointerLeave);
    observer.disconnect();
  };
}
