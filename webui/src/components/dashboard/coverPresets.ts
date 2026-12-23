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

/* Editorial, low-neon ranges matching the calm study-desk palette. */
export const COVER_PRESETS: readonly CoverPreset[] = [
  {
    key: "indigo",
    label: "Indigo",
    from: "#312e81",
    mid: "#4338ca",
    to: "#6d28d9",
    swatch: "#4f46e5",
  },
  {
    key: "emerald",
    label: "Emerald",
    from: "#064e3b",
    mid: "#047857",
    to: "#0f766e",
    swatch: "#059669",
  },
  {
    key: "rose",
    label: "Rose",
    from: "#881337",
    mid: "#be123c",
    to: "#e11d48",
    swatch: "#e11d48",
  },
  {
    key: "amber",
    label: "Amber",
    from: "#78350f",
    mid: "#b45309",
    to: "#d97706",
    swatch: "#d97706",
  },
  {
    key: "violet",
    label: "Violet",
    from: "#4c1d95",
    mid: "#6d28d9",
    to: "#a21caf",
    swatch: "#7c3aed",
  },
  {
    key: "teal",
    label: "Teal",
    from: "#134e4a",
    mid: "#0f766e",
    to: "#0891b2",
    swatch: "#0d9488",
  },
  {
    key: "slate",
    label: "Slate",
    from: "#1e293b",
    mid: "#334155",
    to: "#475569",
    swatch: "#475569",
  },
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
  const palette = coverPaletteFor(title, coverColor);
  return `radial-gradient(110% 130% at 10% 0%, rgb(255 255 255 / 0.22), transparent 55%), radial-gradient(90% 110% at 100% 100%, rgb(0 0 0 / 0.28), transparent 60%), linear-gradient(135deg, ${palette.from}, ${palette.mid}, ${palette.to})`;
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
