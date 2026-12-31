/* Every text colour stays readable on every surface, in both themes. */

import { describe, expect, it } from "vitest";

import { COVER_PRESETS } from "./components/dashboard/coverPresets";
import { COURSE_PALETTES } from "./courseTheme";
import css from "./index.css?raw";

const [lightCss, darkCss] = css.split('[data-theme="dark"] {', 2);
const darkTokenBlock = darkCss.slice(0, darkCss.indexOf("}") + 1);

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

  const diagramPairs: Array<[string, string]> = [
    ["diagram-ink", "diagram-surface"],
    ["diagram-ink", "diagram-surface-2"],
    ["diagram-ink-2", "diagram-surface"],
    ["diagram-muted", "diagram-surface"],
    ["diagram-accent-ink", "diagram-accent"],
    ["diagram-emphasis-ink", "diagram-emphasis-surface"],
    ["diagram-warning-ink", "diagram-warning-surface"],
    ["diagram-failure-ink", "diagram-failure-surface"],
    ["diagram-success-ink", "diagram-success-surface"],
  ];
  it.each(diagramPairs)("diagram %s is readable on %s", (ink, surface) => {
    expect(contrast(token(block, ink), token(block, surface))).toBeGreaterThanOrEqual(4.5);
  });

  // Success, error, and warning/status inks must stay readable when used as
  // small text directly on any of the three page surfaces.
  const semanticInks = [
    "success",
    "error",
    "green-ink",
    "rose-ink",
    "amber-ink",
    "sky-ink",
    "violet-ink",
    "cyan-ink",
    "fuchsia-ink",
  ];
  it.each(semanticInks.flatMap((text) => surfaces.map((surface) => [text, surface])))(
    "%s semantic ink is readable on %s",
    (text, surface) => {
      expect(contrast(token(block, text), token(block, surface))).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe("dark palette", () => {
  // Warm neutral charcoal surfaces with an amber primary accent and dark
  // button labels instead of the old cool blue-grey scheme.
  const expected: Record<string, string> = {
    canvas: "#121212",
    surface: "#1c1c1c",
    "surface-2": "#252525",
    "surface-elevated": "#252525",
    hover: "#2b2b2b",
    line: "#363636",
    ink: "#f4f2ee",
    "ink-2": "#b8b5af",
    muted: "#969696",
    accent: "#f4ba65",
    "accent-contrast": "#121212",
    success: "#67d6a0",
    error: "#f08080",
    "sky-ink": "#92b7f5",
    "violet-ink": "#b6a0f5",
  };

  it.each(Object.entries(expected))("sets --%s to %s", (name, value) => {
    expect(token(darkTokenBlock, name)).toBe(value);
  });

  it("uses dark text on the amber primary button with AA contrast", () => {
    const ratio = contrast(
      token(darkTokenBlock, "accent-contrast"),
      token(darkTokenBlock, "accent"),
    );
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the dark accent as a warm amber rather than blue", () => {
    const accent = token(darkTokenBlock, "accent");
    const red = parseInt(accent.slice(1, 3), 16);
    const blue = parseInt(accent.slice(5, 7), 16);
    expect(red).toBeGreaterThan(blue);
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
      [`fallback ${index} to`, palette.to] as [string, string],
    ]),
    ...COVER_PRESETS.flatMap((preset) => [
      [`preset ${preset.key} from`, preset.from] as [string, string],
      [`preset ${preset.key} mid`, preset.mid] as [string, string],
      [`preset ${preset.key} to`, preset.to] as [string, string],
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
      expect(COURSE_PALETTES).toContainEqual({
        from: preset.from,
        mid: preset.mid,
        to: preset.to,
      });
    }
  });

  it("gives every fallback palette and preset a distinct identity mid", () => {
    const fallbackMids = COURSE_PALETTES.map((palette) => palette.mid);
    expect(new Set(fallbackMids).size).toBe(COURSE_PALETTES.length);
    const presetMids = COVER_PRESETS.map((preset) => preset.mid);
    expect(new Set(presetMids).size).toBe(COVER_PRESETS.length);
    expect(new Set(COVER_PRESETS.map((preset) => preset.label)).size).toBe(
      COVER_PRESETS.length,
    );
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

  it("supports normal and wide reader measures via html[data-reader-width]", () => {
    expect(css).toMatch(
      /html\[data-reader-width="wide"\]\s+\.reader-measure[\s\S]*?max-width:\s*88ch;/,
    );
    expect(css).toMatch(
      /html\[data-reader-width="normal"\]\s+\.reader-measure\s*\{[^}]*max-width:\s*68ch;/s,
    );
  });

  it("adds purposeful press, progress, card, and checkbox motion", () => {
    expect(css).toMatch(/button:active:not\(:disabled\)[\s\S]*?transform:\s*scale\(0\.97\)/);
    expect(css).toMatch(/\[role="button"\]:active[\s\S]*?transform:\s*scale\(0\.97\)/);
    expect(css).toMatch(/\.progress-fill,\s*\[role="progressbar"\]\s*>\s*\*\s*\{[^}]*width\s+300ms/s);
    expect(css).toMatch(/\.course-card:hover\s*\{[^}]*transform:\s*translateY\(-2px\)/s);
    expect(css).toMatch(/\.check-pop\s*\{[^}]*animation:\s*check-pop\s+160ms/s);
    expect(css).toContain("white-space: nowrap;");
  });

  it("scopes tinted liquid-glass to the Dark Glass appearance switch", () => {
    expect(css).toMatch(/\.liquid-glass:not\(\.panel\)\s*\{[\s\S]*var\(--surface\) 95%/);
    expect(css).toMatch(
      /html\[data-glass="true"\]\s+\.liquid-glass[\s\S]*html\[data-glass="true"\]\s+\.panel[\s\S]*html\[data-glass="true"\]\s+\.reader-paper\s*\{[\s\S]*backdrop-filter:\s*blur\(18px\)\s*saturate\(150%\)/,
    );
    expect(css).toMatch(
      /html\[data-glass="true"\]\s+\.liquid-glass::before,\s*html\[data-glass="true"\]\s+\.panel::before\s*\{[\s\S]*var\(--glass-x/,
    );
    expect(css).toMatch(
      /html\[data-glass="true"\]\s+\.panel::before\s*\{[\s\S]*var\(--glass-tint[\s\S]*var\(--glass-glow/,
    );
    expect(css).toMatch(/html\[data-glass="true"\]\s+\.liquid-glass\.liquid-glass-clear\s*\{/);
    expect(css).not.toMatch(/\[data-theme="dark"\]\s+\.liquid-glass/);

    const noteGlow = /::highlight\(note-proximity\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(noteGlow).toMatch(/color:\s*#fff4dc/);
    expect(noteGlow).toMatch(/text-shadow:/);
    expect(noteGlow).not.toContain("background-color");
  });

  it("styles all five saved text-highlight pseudo names with theme variables", () => {
    for (const color of ["yellow", "green", "blue", "pink", "purple"]) {
      expect(css).toContain(`::highlight(note-highlight-${color})`);
      expect(css).toContain(`var(--highlight-${color})`);
      expect(css).toContain(`--highlight-${color}:`);
    }
  });

  it("renders the sticky-note marker with dark yellow fill and light outline", () => {
    expect(css).toMatch(/\.sticky-note-marker\s*\{[^}]*color:\s*var\(--ink\);/s);
    expect(css).toMatch(/\.sticky-note-marker svg\s*\{[^}]*fill:\s*transparent;/s);
    expect(css).toMatch(
      /html\[data-theme="dark"\]\s+\.sticky-note-marker svg\s*\{[^}]*fill:\s*var\(--amber-ink\);/s,
    );
    expect(css).not.toMatch(
      /html\[data-theme="dark"\]\s+\.sticky-note-marker\s*\{[^}]*color:\s*var\(--amber-ink\)/s,
    );
  });

  it("disables hover transforms under prefers-reduced-motion", () => {
    const reduceBlock = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduceBlock).toMatch(/\.panel-hover:hover[\s\S]*transform:\s*none\s*!important/);
    expect(reduceBlock).toMatch(/\.course-card:hover[\s\S]*transform:\s*none\s*!important/);
    expect(reduceBlock).toContain('[class*=" hover:-translate"]:hover');
    expect(reduceBlock).toContain('[class*=" hover:translate"]:hover');
    expect(reduceBlock).toContain('[class*=" hover:scale"]:hover');
    expect(reduceBlock).not.toContain('[class*="hover:scale"]');
    expect(reduceBlock).toMatch(/\.tooltip::after\s*\{[^}]*transform:\s*translate\(-50%,\s*0\)/s);
    expect(reduceBlock).toMatch(/\.slideover-panel[\s\S]*animation:\s*none\s*!important/);
  });

  it("has no in-app reduced-motion attribute override", () => {
    expect(css).not.toContain("data-reduce-motion");
  });
});
