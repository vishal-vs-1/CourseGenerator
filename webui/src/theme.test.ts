/* Every text colour stays readable on every surface, in both themes. */

import { describe, expect, it } from "vitest";

import { COVER_PRESETS } from "./components/dashboard/coverPresets";
import { COURSE_PALETTES } from "./courseTheme";
import css from "./index.css?raw";

const [lightCss, darkCss] = css.split('[data-theme="dark"] {', 2);

/** Read one six-digit hex token such as `--ink` from a theme block. */
function token(block: string, name: string): string {
  const match = new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block);
  if (!match) throw new Error(`--${name} is not a six-digit hex colour`);
  return match[1];
}

/** WCAG relative luminance of a hex colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours. */
function contrast(first: string, second: string): number {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

describe.each([
  ["light", lightCss],
  ["dark", darkCss],
])("%s theme", (_name, block) => {
  const surfaces = ["canvas", "surface", "surface-2"];
  const texts = ["ink", "ink-2", "ink-0", "muted", "faint", "accent", "accent-ink"];

  it.each(texts.flatMap((text) => surfaces.map((surface) => [text, surface])))(
    "%s is readable on %s",
    (text, surface) => {
      expect(contrast(token(block, text), token(block, surface))).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(["accent", "accent-2"])("button text is readable on %s", (fill) => {
    const ratio = contrast(token(block, "accent-contrast"), token(block, fill));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});

describe("course cover glyph contrast", () => {
  // Flat icon tiles use solid white glyphs (`text-white`) in both themes; the
  // fill is the palette mid (or from when a legacy caller omits mid).
  const glyph = "#ffffff";
  const coverStops: Array<[string, string]> = [
    ...COURSE_PALETTES.flatMap((palette, index) => [
      [`fallback ${index} from`, palette.from] as [string, string],
      [`fallback ${index} mid`, palette.mid] as [string, string],
    ]),
    ...COVER_PRESETS.flatMap((preset) => [
      [`preset ${preset.key} from`, preset.from] as [string, string],
      [`preset ${preset.key} mid`, preset.mid] as [string, string],
      [`preset ${preset.key} swatch`, preset.swatch] as [string, string],
    ]),
  ];

  it.each(coverStops)("%s passes AA with white glyphs", (_label, fill) => {
    expect(contrast(glyph, fill)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps preset mids and swatches aligned with the deterministic fallback", () => {
    const fallbackMids = new Set(COURSE_PALETTES.map((palette) => palette.mid));
    for (const preset of COVER_PRESETS) {
      expect(preset.swatch).toBe(preset.mid);
      expect(fallbackMids.has(preset.mid)).toBe(true);
    }
  });
});

describe("style contracts", () => {
  it("exposes the accent-contrast Tailwind colour token", () => {
    expect(css).toContain("--color-accent-contrast: var(--accent-contrast);");
  });

  it("hides the app header in reader focus mode", () => {
    expect(css).toMatch(
      /body\.reader-focus-mode\s+\.app-header\s*\{[^}]*display:\s*none;/s,
    );
  });

  it("disables hover transforms under prefers-reduced-motion", () => {
    const reduceBlock = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduceBlock).toMatch(/\.panel-hover:hover[\s\S]*transform:\s*none\s*!important/);
    expect(reduceBlock).toContain('[class*=" hover:-translate"]:hover');
    expect(reduceBlock).toContain('[class*=" hover:translate"]:hover');
    expect(reduceBlock).toContain('[class*=" hover:scale"]:hover');
    expect(reduceBlock).not.toContain('[class*="hover:scale"]');
    expect(reduceBlock).toMatch(/\.tooltip::after\s*\{[^}]*transform:\s*translate\(-50%,\s*0\)/s);
  });
});
