/* Pure in-note search helpers used by the Learn reader's NoteSearch control.
 *
 * Responsibilities:
 * - Search one generated note (summary, section headings/bodies, key points,
 *   and worked examples) case-insensitively and return ordered matches with
 *   their type, section index, heading, and a short context snippet.
 * - Map each match to the DOM id the reader scrolls to when clicked.
 *
 * Boundaries:
 * - Pure string/data logic only; no React, DOM scrolling, or network calls. */

import type { Note } from "../../types";

/** Kinds of locations a note search can match. */
export type NoteSearchMatchType = "summary" | "section" | "key_point" | "example";

/** One search hit returned by {@link searchNote}. */
export interface NoteSearchMatch {
  /** Where in the note the query matched. */
  type: NoteSearchMatchType;
  /** Zero-based section index for section matches; -1 for other types. */
  sectionIndex: number;
  /** Zero-based index within key_points/examples; -1 for other types. */
  itemIndex: number;
  /** Section heading, example title, or human label for the matched region. */
  heading: string;
  /** Short context window around the first match inside the region. */
  snippet: string;
}

/** Characters of context kept on each side of the matched term in snippets. */
const SNIPPET_RADIUS = 70;

/**
 * Collapse whitespace so markdown line breaks do not break substring matching.
 *
 * Args:
 *   text: Raw note text.
 *
 * Returns:
 *   Single-spaced trimmed text.
 */
export function normalizeSearchText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Build a short context snippet around the first case-insensitive match.
 *
 * Args:
 *   text: Source text to extract from.
 *   query: Search text (already trimmed or not; matching is case-insensitive).
 *   radius: Characters of context kept before and after the match.
 *
 * Returns:
 *   A whitespace-collapsed snippet with ellipses when clipped.
 */
export function buildMatchSnippet(text: string, query: string, radius = SNIPPET_RADIUS): string {
  const normalized = normalizeSearchText(text);
  const needle = normalizeSearchText(query).toLowerCase();
  const index = needle ? normalized.toLowerCase().indexOf(needle) : -1;
  if (index < 0) {
    // Defensive fallback: callers only ask for snippets of hits, but keep it bounded.
    const limit = radius * 2;
    return normalized.length > limit ? `${normalized.slice(0, limit).trimEnd()}…` : normalized;
  }
  const start = Math.max(0, index - radius);
  const end = Math.min(normalized.length, index + needle.length + radius);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end).trim()}${end < normalized.length ? "…" : ""}`;
}

/** True when haystack contains needle case-insensitively after normalization. */
function containsMatch(text: string, needle: string): boolean {
  return normalizeSearchText(text).toLowerCase().includes(needle);
}

/**
 * Search one note for a case-insensitive query.
 *
 * Args:
 *   note: Note to search, or null before notes load.
 *   query: User query; blank/whitespace returns no matches.
 *
 * Returns:
 *   Matches in reading order: summary, sections, key points, examples.
 */
export function searchNote(note: Note | null | undefined, query: string): NoteSearchMatch[] {
  if (!note) return [];
  const needle = normalizeSearchText(query).toLowerCase();
  if (!needle) return [];

  const matches: NoteSearchMatch[] = [];

  const summary = note.summary ?? "";
  if (containsMatch(summary, needle)) {
    matches.push({
      type: "summary",
      sectionIndex: -1,
      itemIndex: -1,
      heading: "Summary",
      snippet: buildMatchSnippet(summary, needle),
    });
  }

  (note.sections ?? []).forEach((section, index) => {
    const headingText = section.heading ?? "";
    const bodyText = section.body ?? "";
    const headingHit = containsMatch(headingText, needle);
    const bodyHit = containsMatch(bodyText, needle);
    if (!headingHit && !bodyHit) return;
    matches.push({
      type: "section",
      sectionIndex: index,
      itemIndex: -1,
      heading: headingText || `Section ${index + 1}`,
      // Prefer the body excerpt when the body matched; otherwise the heading itself.
      snippet: buildMatchSnippet(bodyHit ? bodyText : headingText, needle),
    });
  });

  (note.key_points ?? []).forEach((point, index) => {
    if (!containsMatch(point, needle)) return;
    matches.push({
      type: "key_point",
      sectionIndex: -1,
      itemIndex: index,
      heading: "Key takeaways",
      snippet: buildMatchSnippet(point, needle),
    });
  });

  (note.examples ?? []).forEach((example, index) => {
    const title = example.title ?? "";
    const body = example.body ?? "";
    const titleHit = containsMatch(title, needle);
    const bodyHit = containsMatch(body, needle);
    if (!titleHit && !bodyHit) return;
    matches.push({
      type: "example",
      sectionIndex: -1,
      itemIndex: index,
      heading: title || `Example ${index + 1}`,
      snippet: buildMatchSnippet(bodyHit ? body : title, needle),
    });
  });

  return matches;
}

/**
 * Resolve the DOM element id a match should scroll to when selected.
 *
 * Args:
 *   match: Match returned by {@link searchNote}.
 *
 * Returns:
 *   A stable element id rendered by NoteBody/NoteProse (`note-summary`,
 *   `note-section-{i}`, `note-key-takeaways`, or `note-examples`).
 */
export function noteMatchTargetId(match: NoteSearchMatch): string {
  if (match.type === "section" && match.sectionIndex >= 0) {
    return `note-section-${match.sectionIndex}`;
  }
  if (match.type === "key_point") return "note-key-takeaways";
  if (match.type === "example") return "note-examples";
  return "note-summary";
}
