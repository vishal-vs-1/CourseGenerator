/* Every text colour stays readable on every surface, in both themes. */

import { describe, expect, it } from "vitest";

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
