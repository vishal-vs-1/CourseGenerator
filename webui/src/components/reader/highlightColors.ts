/* Shared highlight color palette for SelectionPopover and HighlightsPanel.
 *
 * Responsibilities:
 * - Define the five selectable highlight colors (yellow, green, blue, pink,
 *   purple) with their labels and theme-aware token classes.
 * - Normalize legacy or unknown stored color names ("rose" -> "pink") so old
 *   highlights keep rendering and editing correctly.
 *
 * Boundaries:
 * - Presentation metadata only; backend stores the color name string. */

/** Canonical highlight color names offered by the reader. */
export type HighlightColorName = "yellow" | "green" | "blue" | "pink" | "purple";

/** Display metadata for one highlight color option. */
export interface HighlightColorOption {
  /** Value persisted through the highlights API. */
  name: HighlightColorName;
  /** Human label used for aria-label/title text. */
  label: string;
  /** Tailwind background utility for the color dot/swatch. */
  dot: string;
  /** Tint classes for colored surfaces (semantic bg/ink/border tokens). */
  tint: string;
}

/** Ordered palette shared by the selection popover and saved-highlights list. */
export const HIGHLIGHT_COLORS: readonly HighlightColorOption[] = [
  { name: "yellow", label: "Yellow", dot: "bg-amberink", tint: "tint-amber" },
  { name: "green", label: "Green", dot: "bg-greenink", tint: "tint-green" },
  { name: "blue", label: "Blue", dot: "bg-skyink", tint: "tint-sky" },
  { name: "pink", label: "Pink", dot: "bg-roseink", tint: "tint-rose" },
  { name: "purple", label: "Purple", dot: "bg-violetink", tint: "tint-violet" },
];

/** Older/alternative stored names mapped onto the canonical palette. */
const LEGACY_COLOR_ALIASES: Record<string, HighlightColorName> = {
  rose: "pink",
  violet: "purple",
  amber: "yellow",
  sky: "blue",
};

/**
 * Normalize any stored color string to a canonical palette name.
 *
 * Args:
 *   color: Stored color name, or null/undefined when missing.
 *
 * Returns:
 *   A canonical {@link HighlightColorName}; unknown values fall back to yellow.
 */
export function normalizeHighlightColor(color: string | null | undefined): HighlightColorName {
  const token = (color ?? "").trim().toLowerCase();
  const known = HIGHLIGHT_COLORS.find((entry) => entry.name === token);
  if (known) return known.name;
  return LEGACY_COLOR_ALIASES[token] ?? "yellow";
}

/**
 * Look up the full display metadata for a stored highlight color.
 *
 * Args:
 *   color: Stored color name, or null/undefined when missing.
 *
 * Returns:
 *   The matching palette option (yellow when unknown).
 */
export function highlightColorOption(color: string | null | undefined): HighlightColorOption {
  const name = normalizeHighlightColor(color);
  return HIGHLIGHT_COLORS.find((entry) => entry.name === name) ?? HIGHLIGHT_COLORS[0];
}

/**
 * Resolve the Tailwind dot/swatch background class for a stored color.
 *
 * Args:
 *   color: Stored color name, or null/undefined when missing.
 *
 * Returns:
 *   A Tailwind `bg-*` token class.
 */
export function highlightColorDot(color: string | null | undefined): string {
  return highlightColorOption(color).dot;
}
