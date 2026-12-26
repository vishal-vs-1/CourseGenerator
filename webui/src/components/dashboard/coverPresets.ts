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

/* Muted, desaturated identity presets (no bright gradients). From/mid/swatch
 * stay dark enough for AA white glyphs; keep values aligned with the fallback
 * palettes in courseTheme.ts. */
export const COVER_PRESETS: readonly CoverPreset[] = [
  { key: "indigo", label: "Slate blue", from: "#55657f", mid: "#62748f", to: "#7083a0", swatch: "#62748f" },
  { key: "emerald", label: "Sage", from: "#4f7268", mid: "#597b70", to: "#6c9083", swatch: "#597b70" },
  { key: "rose", label: "Clay", from: "#7b625a", mid: "#8b7168", to: "#9a8076", swatch: "#8b7168" },
  { key: "amber", label: "Sand", from: "#7c6a57", mid: "#83715d", to: "#9a8771", swatch: "#83715d" },
  { key: "violet", label: "Mauve", from: "#74607a", mid: "#846f8a", to: "#947f9a", swatch: "#846f8a" },
  { key: "teal", label: "Steel", from: "#576f7b", mid: "#617883", to: "#768e99", swatch: "#617883" },
  { key: "slate", label: "Slate", from: "#5d6884", mid: "#687491", to: "#7c88a5", swatch: "#687491" },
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
