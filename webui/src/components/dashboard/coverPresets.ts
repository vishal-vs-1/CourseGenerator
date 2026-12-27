/* Curated course cover color presets and cover-style helpers.
 *
 * Responsibilities:
 * - Define the fixed preset keys/colors stored in `CourseSummary.cover_color`
 *   (indigo, emerald, rose, amber, violet, teal, slate) and the menu swatches.
 * - Resolve a course's cover palette/gradient from its chosen preset, falling
 *   back to the deterministic title palette from `courseTheme` for "Auto"
 *   (`null`) or unknown values.
 *
 * Boundaries:
 * - Purely presentational constants/helpers; no API calls and no React state.
 */

import type { CSSProperties } from "react";

import { coursePalette, type CoursePalette } from "../../courseTheme";

/** Preset keys accepted by the backend `cover_color` field. */
export type CoverPresetKey =
  | "indigo"
  | "emerald"
  | "rose"
  | "amber"
  | "violet"
  | "teal"
  | "slate";

/** One selectable cover color preset. */
export interface CoverPreset {
  key: CoverPresetKey;
  /** Human label shown in accessible names and tooltips. */
  label: string;
  /** Gradient start stop. */
  from: string;
  /** Gradient middle stop for richness. */
  mid: string;
  /** Gradient end stop. */
  to: string;
  /** Representative swatch color for the menu dot. */
  swatch: string;
}

/* Distinct muted-but-personal identity presets: indigo, sage, rose, amber,
 * violet, teal, and slate. From/mid/to/swatch stay dark enough for AA white
 * glyphs; keep values aligned with the fallback palettes in courseTheme.ts. */
export const COVER_PRESETS: readonly CoverPreset[] = [
  { key: "indigo", label: "Indigo", from: "#41456f", mid: "#505584", to: "#5f6494", swatch: "#505584" },
  { key: "emerald", label: "Sage", from: "#486450", mid: "#527659", to: "#587d5e", swatch: "#527659" },
  { key: "rose", label: "Rose", from: "#7a3f4d", mid: "#8e4b5a", to: "#a15b6b", swatch: "#8e4b5a" },
  { key: "amber", label: "Amber", from: "#7a5920", mid: "#876526", to: "#92702a", swatch: "#876526" },
  { key: "violet", label: "Violet", from: "#5e4478", mid: "#70528c", to: "#8262a0", swatch: "#70528c" },
  { key: "teal", label: "Teal", from: "#2f5559", mid: "#3c686d", to: "#4b7c82", swatch: "#3c686d" },
  { key: "slate", label: "Slate", from: "#46536b", mid: "#55647e", to: "#64738d", swatch: "#55647e" },
];

/** Lookup map kept private so callers use the validated helper below. */
const PRESET_BY_KEY = new Map<string, CoverPreset>(
  COVER_PRESETS.map((preset) => [preset.key, preset]),
);

/**
 * Resolve a stored `cover_color` value to a preset.
 *
 * Args:
 *   key: Stored preset key or null/undefined/unknown value.
 *
 * Returns:
 *   The matching preset, or null when the value is "auto"/absent/unknown.
 */
export function getCoverPreset(key: string | null | undefined): CoverPreset | null {
  if (!key) return null;
  return PRESET_BY_KEY.get(key) ?? null;
}

/**
 * Build the cover palette for a course, preferring its chosen preset.
 *
 * Args:
 *   title: Course title used for the deterministic fallback palette.
 *   coverColor: Stored `cover_color` preset key or null for Auto.
 *
 * Returns:
 *   A fresh `{ from, mid, to }` palette; falls back to `coursePalette(title)`.
 */
export function coverPaletteFor(
  title: string,
  coverColor: string | null | undefined,
): CoursePalette {
  const preset = getCoverPreset(coverColor);
  if (preset) return { from: preset.from, mid: preset.mid, to: preset.to };
  return coursePalette(title);
}

/**
 * Build the full CSS cover background (lighting + 3-stop gradient).
 *
 * Args:
 *   title: Course title for deterministic Auto colors.
 *   coverColor: Stored `cover_color` preset key or null for Auto.
 *
 * Returns:
 *   A CSS `background-image` value shared by cards, rows, and Continue banner.
 */
export function coverGradientFor(
  title: string,
  coverColor: string | null | undefined,
): string {
  // Flat muted fill: no decorative gradient stops.
  return coverSolidFor(title, coverColor);
}

/** Flat muted identity colour for small course icons (consistent across screens). */
export function coverSolidFor(
  title: string,
  coverColor: string | null | undefined,
): string {
  const palette = coverPaletteFor(title, coverColor);
  return palette.mid;
}

/** Inline CSS variables that tint a liquid-glass surface with a cover palette. */
export type CoverGlassStyle = CSSProperties & {
  "--glass-tint": string;
  "--glass-tint-2": string;
};

/**
 * Build the liquid-glass tint variables for a course's current cover color.
 *
 * Args:
 *   title: Course title for deterministic Auto palette fallback.
 *   coverColor: Selected `cover_color` preset key or null for Auto.
 *
 * Returns:
 *   Inline style with `--glass-tint` (mid) and `--glass-tint-2` (to) stops.
 */
export function coverGlassStyle(
  title: string,
  coverColor: string | null | undefined,
): CoverGlassStyle {
  const palette = coverPaletteFor(title, coverColor);
  return {
    "--glass-tint": palette.mid,
    "--glass-tint-2": palette.to,
  };
}

/**
 * Resolve the data attribute value describing the active cover source.
 *
 * Args:
 *   coverColor: Stored `cover_color` preset key or null for Auto.
 *
 * Returns:
 *   The preset key when valid, otherwise `"auto"`.
 */
export function coverPresetKey(coverColor: string | null | undefined): string {
  return getCoverPreset(coverColor)?.key ?? "auto";
}
