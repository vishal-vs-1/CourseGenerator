/* Visual saved-highlight rendering for note text.
 *
 * Responsibilities:
 * - Match stored highlight quotes against the rendered note DOM, honoring the
 *   stored section index when the same quote appears more than once.
 * - Register ranges with the CSS Custom Highlight API under one name per
 *   palette color so saved highlights visibly mark the original text without
 *   mutating React's markdown DOM.
 * - Clean up all registered highlight names on topic change or unmount.
 *
 * Boundaries:
 * - DOM/highlight API only; no React state, fetching, or persistence.
 * - Degrades silently when CSS Custom Highlight is unavailable.
 */

import type { HighlightColorName } from "../reader/highlightColors";
import { HIGHLIGHT_COLORS, normalizeHighlightColor } from "../reader/highlightColors";

/** Prefix used for CSS Custom Highlight registry names. */
export const SAVED_HIGHLIGHT_PREFIX = "note-highlight";

/** Minimal highlight fields needed to locate quote text in the note DOM. */
export interface SavedHighlightLike {
  /** Stored highlight id when present, used to target range removals. */
  id?: string;
  /** Rendered text captured when the highlight was created. */
  quote: string;
  /** Stored color token or legacy alias (optional for note-only anchors). */
  color?: string | null;
  /** Zero-based section index where the selection started. */
  section_index?: number | null;
}

/** One point inside a rendered text node. */
interface TextPoint {
  node: Text;
  offset: number;
}

/** Normalized text together with original-text mappings for every character. */
interface NormalizedNoteText {
  text: string;
  starts: TextPoint[];
  ends: TextPoint[];
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

type HighlightConstructor = new (...ranges: Range[]) => unknown;

/** Non-note controls and decorative text that highlights must ignore. */
const EXCLUDED_TEXT_SELECTOR =
  "button, script, style, noscript, svg, textarea, input, select, " +
  "[aria-hidden='true'], .sr-only, a[aria-label^='Permalink']";

/** Elements that form block boundaries for whitespace normalization. */
const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "SECTION",
  "ARTICLE",
  "BLOCKQUOTE",
  "PRE",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TD",
  "TH",
  "FIGURE",
  "FIGCAPTION",
  "ASIDE",
  "DETAILS",
  "SUMMARY",
  "DL",
  "DT",
  "DD",
]);

/** Read the CSS Custom Highlight registry when the browser supports it. */
function getHighlightRegistry(): HighlightRegistryLike | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS;
  return css?.highlights ?? null;
}

/** Read the Highlight constructor when the browser supports it. */
function getHighlightConstructor(): HighlightConstructor | null {
  return (globalThis as { Highlight?: HighlightConstructor }).Highlight ?? null;
}

/**
 * Build the CSS Custom Highlight registration name for one color token.
 *
 * Args:
 *   color: Stored color token or legacy alias.
 *
 * Returns:
 *   Registry/pseudo name such as `note-highlight-yellow`.
 */
export function savedHighlightName(color: string | null | undefined): string {
  return `${SAVED_HIGHLIGHT_PREFIX}-${normalizeHighlightColor(color)}`;
}

/** All registry names reserved for saved highlights (one per palette color). */
export const SAVED_HIGHLIGHT_NAMES: readonly string[] = HIGHLIGHT_COLORS.map((entry) =>
  savedHighlightName(entry.name),
);

/** Collapse whitespace the same way selection capture stores quotes. */
function normalizeQuote(quote: string): string {
  return quote.replace(/\s+/g, " ").trim();
}

/** Find the nearest block-level ancestor inside the scope, if any. */
function nearestBlock(node: Text, scope: HTMLElement): Element | null {
  let element = node.parentElement;
  while (element && element !== scope) {
    if (BLOCK_TAGS.has(element.tagName)) return element;
    element = element.parentElement;
  }
  return scope;
}

/**
 * Flatten accepted rendered text into a normalized string with source points.
 *
 * Args:
 *   scope: Element whose descendant text nodes are read in DOM order.
 *
 * Returns:
 *   Whitespace-collapsed text plus start/end points for each character.
 */
function buildNormalizedText(scope: HTMLElement): NormalizedNoteText {
  const textParts: string[] = [];
  const starts: TextPoint[] = [];
  const ends: TextPoint[] = [];
  const text = {
    get length() {
      return textParts.length;
    },
    endsWithSpace() {
      return textParts.length > 0 && textParts[textParts.length - 1] === " ";
    },
    toString() {
      return textParts.join("");
    },
  };
  const push = (char: string, start: TextPoint, end: TextPoint): void => {
    textParts.push(char);
    starts.push(start);
    ends.push(end);
  };

  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const parent = (node as Text).parentElement;
      if (!parent || parent.closest(EXCLUDED_TEXT_SELECTOR)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let previousNode: Text | null = null;
  let previousBlock: Element | null = null;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const value = node.nodeValue ?? "";
    const block = nearestBlock(node, scope);
    if (
      previousNode &&
      block !== previousBlock &&
      text.length > 0 &&
      !text.endsWithSpace() &&
      !/^\s/.test(value)
    ) {
      // Selection.toString() separates adjacent block elements with
      // whitespace; mirror that virtual space so cross-paragraph quotes match.
      push(
        " ",
        { node: previousNode, offset: previousNode.nodeValue?.length ?? 0 },
        { node, offset: 0 },
      );
    }
    let inWhitespace = text.endsWithSpace();
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if (/\s/.test(char)) {
        if (inWhitespace) continue;
        push(" ", { node, offset: index }, { node, offset: index + 1 });
        inWhitespace = true;
      } else {
        push(char, { node, offset: index }, { node, offset: index + 1 });
        inWhitespace = false;
      }
    }
    previousNode = node;
    previousBlock = block;
    node = walker.nextNode() as Text | null;
  }

  return { text: text.toString(), starts, ends };
}

/** Find the first occurrence of a normalized quote inside one DOM scope. */
function findRangeInScope(
  scope: HTMLElement,
  normalizedQuote: string,
  cache: Map<Element, NormalizedNoteText>,
): Range | null {
  if (!normalizedQuote) return null;
  let normalized = cache.get(scope);
  if (!normalized) {
    normalized = buildNormalizedText(scope);
    cache.set(scope, normalized);
  }
  const index = normalized.text.indexOf(normalizedQuote);
  if (index < 0) return null;
  const start = normalized.starts[index];
  const end = normalized.ends[index + normalizedQuote.length - 1];
  if (!start || !end) return null;
  const range = scope.ownerDocument.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return null;
  }
  return range;
}

/**
 * Locate every saved highlight quote in the rendered note with its metadata.
 *
 * The stored `section_index` is tried first so duplicate quotes highlight the
 * original section; a whole-note fallback handles summary/intro selections or
 * stale section indexes.
 *
 * Args:
 *   root: Note content wrapper containing the rendered note.
 *   highlights: Saved highlights for the active topic.
 *
 * Returns:
 *   Found highlights paired with their DOM ranges in input order.
 */
export function collectSavedHighlightEntries<T extends SavedHighlightLike>(
  root: HTMLElement,
  highlights: readonly T[],
): Array<{ highlight: T; range: Range }> {
  const cache = new Map<Element, NormalizedNoteText>();
  const entries: Array<{ highlight: T; range: Range }> = [];
  for (const highlight of highlights) {
    const normalizedQuote = normalizeQuote(highlight.quote ?? "");
    if (!normalizedQuote) continue;
    let range: Range | null = null;
    const sectionIndex = highlight.section_index;
    if (
      typeof sectionIndex === "number" &&
      Number.isInteger(sectionIndex) &&
      sectionIndex >= 0
    ) {
      const section = root.querySelector<HTMLElement>(`#note-section-${sectionIndex}`);
      if (section) range = findRangeInScope(section, normalizedQuote, cache);
    }
    if (!range) range = findRangeInScope(root, normalizedQuote, cache);
    if (!range) continue;
    entries.push({ highlight, range });
  }
  return entries;
}

/**
 * Group matched highlight ranges by canonical color.
 *
 * Args:
 *   root: Note content wrapper containing the rendered note.
 *   highlights: Saved highlights for the active topic.
 *
 * Returns:
 *   Map from canonical color name to found DOM ranges.
 */
export function collectSavedHighlightRanges(
  root: HTMLElement,
  highlights: readonly SavedHighlightLike[],
): Map<HighlightColorName, Range[]> {
  const grouped = new Map<HighlightColorName, Range[]>();
  for (const { highlight, range } of collectSavedHighlightEntries(root, highlights)) {
    const color = normalizeHighlightColor(highlight.color);
    const ranges = grouped.get(color) ?? [];
    ranges.push(range);
    grouped.set(color, ranges);
  }
  return grouped;
}

/** True when two non-empty DOM ranges overlap by at least one character. */
function rangesOverlap(first: Range, second: Range): boolean {
  const firstStart = first.cloneRange();
  firstStart.collapse(true);
  const firstEnd = first.cloneRange();
  firstEnd.collapse(false);
  const secondStart = second.cloneRange();
  secondStart.collapse(true);
  const secondEnd = second.cloneRange();
  secondEnd.collapse(false);
  // 0 is Range.START_TO_START; collapsed ranges compare their single points.
  return (
    firstEnd.compareBoundaryPoints(0, secondStart) > 0 &&
    secondEnd.compareBoundaryPoints(0, firstStart) > 0
  );
}

/**
 * Find saved highlights whose rendered DOM ranges intersect a selection range.
 *
 * Args:
 *   root: Note content wrapper containing the rendered note.
 *   highlights: Saved highlights for the active topic.
 *   selectionRange: Selection range snapshot captured when the toolbar opened.
 *
 * Returns:
 *   Stored highlight ids that visibly overlap the selected text.
 */
export function findIntersectingHighlightIds<T extends SavedHighlightLike>(
  root: HTMLElement | null,
  highlights: readonly T[],
  selectionRange: Range | null | undefined,
): string[] {
  if (!root || !selectionRange || selectionRange.collapsed) return [];
  const ids: string[] = [];
  for (const { highlight, range } of collectSavedHighlightEntries(root, highlights)) {
    if (highlight.id && rangesOverlap(range, selectionRange)) ids.push(highlight.id);
  }
  return ids;
}

/**
 * Locate one saved highlight quote in the rendered note.
 *
 * Args:
 *   root: Note content wrapper containing the rendered note.
 *   highlight: Highlight whose quote/section should be located.
 *
 * Returns:
 *   Matching DOM range, or null when the quote is not rendered.
 */
export function findSavedHighlightRange(
  root: HTMLElement,
  highlight: SavedHighlightLike,
): Range | null {
  const grouped = collectSavedHighlightRanges(root, [highlight]);
  for (const ranges of grouped.values()) return ranges[0] ?? null;
  return null;
}

/**
 * Apply saved highlights to the rendered note through CSS Custom Highlight.
 *
 * Args:
 *   root: Note content wrapper containing the rendered note.
 *   highlights: Saved highlights for the active topic.
 *
 * Returns:
 *   Cleanup function that unregisters all saved-highlight names.
 */
export function applySavedNoteHighlights(
  root: HTMLElement,
  highlights: readonly SavedHighlightLike[],
): () => void {
  const registry = getHighlightRegistry();
  const HighlightClass = getHighlightConstructor();
  if (!registry || !HighlightClass) return () => undefined;

  const clearAll = (): void => {
    for (const name of SAVED_HIGHLIGHT_NAMES) registry.delete(name);
  };
  clearAll();

  const grouped = collectSavedHighlightRanges(root, highlights);
  for (const [color, ranges] of grouped) {
    if (ranges.length === 0) continue;
    registry.set(savedHighlightName(color), new HighlightClass(...ranges));
  }

  return clearAll;
}
