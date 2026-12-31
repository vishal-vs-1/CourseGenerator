/* Unit tests for diagram theme tokens, caption decoding, and visual normalization. */

import { describe, expect, it } from "vitest";

import {
  DIAGRAM_TOKENS,
  VISUAL_THEME_VARIABLES,
  buildVisualSrcDoc,
  decodeVisualCaption,
  normalizeVisualHtml,
  visualFallbackVariables,
} from "./diagramVisual";

describe("diagramVisual", () => {
  it("exposes accent-contrast and opaque diagram tokens for the iframe shell", () => {
    expect(VISUAL_THEME_VARIABLES).toContain("--accent-contrast");
    expect(VISUAL_THEME_VARIABLES).toContain("--diagram-surface");
    expect(VISUAL_THEME_VARIABLES).toContain("--diagram-accent-ink");
    expect(VISUAL_THEME_VARIABLES).toContain("--diagram-warning-surface");
    expect(VISUAL_THEME_VARIABLES).toContain("--diagram-failure-ink");
    for (const [scheme, tokens] of Object.entries(DIAGRAM_TOKENS)) {
      for (const value of Object.values(tokens)) {
        expect(value, `${scheme} token should be opaque six-digit hex`).toMatch(
          /^#[0-9a-f]{6}$/,
        );
      }
    }
  });

  it("decodes literal unicode escapes in captions only", () => {
    expect(decodeVisualCaption("K0\\u2192S1, K1\\u2192S2")).toBe("K0→S1, K1→S2");
    expect(decodeVisualCaption("Plain caption")).toBe("Plain caption");
  });

  it("normalizes known incompatible stored color pairs and font sizes", () => {
    const stored =
      "<style>" +
      ".shared{background:var(--accent,#2563eb);color:var(--accent-ink,#fff)}" +
      ".neutral{color:var(--accent-ink,#1e40af)}" +
      ".bad{background:#fee2e2;border-color:#f87171}" +
      ".pri{background:#dbeafe}" +
      ".miss{background:#fdf6e9;border-color:#d97706}" +
      ".cap .cut{color:#b91c1c}" +
      ".small{font-size:11px;opacity:.45}" +
      ".mc{background:#b7950b}" +
      ".dc{background:#1e8449}" +
      "</style><div class='shared'>A</div>";
    const normalized = normalizeVisualHtml(stored);

    expect(normalized).toContain(
      ".shared{background:var(--accent,#2563eb);color:var(--diagram-accent-ink)}",
    );
    expect(normalized).toContain(".neutral{color:var(--accent-ink,#1e40af)}");
    expect(normalized).toContain(
      ".bad{background:var(--diagram-failure-surface);border-color:var(--diagram-failure-line)}",
    );
    expect(normalized).toContain(".pri{background:var(--diagram-emphasis-surface)}");
    expect(normalized).toContain(
      ".miss{background:var(--diagram-warning-surface);border-color:var(--diagram-warning-line)}",
    );
    expect(normalized).toContain(".cap .cut{color:var(--diagram-failure-ink)}");
    expect(normalized).toContain(".small{font-size:12px;opacity:0.7}");
    expect(normalized).toContain(".mc{background:#7a5b00}");
    expect(normalized).toContain(".dc{background:#18754a}");
    expect(stored).toContain("color:var(--accent-ink,#fff)");
  });

  it("normalizes inline styles, SVG attributes, and text escapes outside code", () => {
    const stored =
      "<div style='background:#fdf0ef;color:#c0392b'>" +
      "<svg viewBox='0 0 10 10'>" +
      "<rect fill='#fee2e2' stroke='#dc2626' font-size='11'/>" +
      "<text>K0 \\u2192 S1</text>" +
      "</svg></div>" +
      "<pre><code>const arrow = '\\u2192'; const color = '#fee2e2';</code></pre>";
    const normalized = normalizeVisualHtml(stored);

    expect(normalized).toContain(
      "style='background:var(--diagram-failure-surface);color:var(--diagram-failure-ink)'",
    );
    expect(normalized).toContain("fill='var(--diagram-failure-surface)'");
    expect(normalized).toContain("stroke='var(--diagram-failure-line)'");
    expect(normalized).toContain("font-size='12'");
    expect(normalized).toContain("<text>K0 → S1</text>");
    expect(normalized).toContain(
      "<code>const arrow = '\\u2192'; const color = '#fee2e2';</code>",
    );
  });

  it("builds light/dark fallback shells with diagram tokens and shared styles", () => {
    const light = buildVisualSrcDoc(
      "<style>.shared{background:var(--accent);color:var(--accent-ink)}</style><div/>",
      "",
      "light",
    );
    expect(light).toContain("color-scheme: light");
    expect(light).toContain("--diagram-surface: #ffffff;");
    expect(light).toContain("--accent-contrast: #ffffff;");
    expect(light).toContain(".diagram-node--failure");
    expect(light).toContain(".diagram-connector");
    expect(light).toContain("color:var(--diagram-accent-ink)");
    expect(light).toContain("svg text:not([fill]) { fill: currentColor; }");

    const dark = buildVisualSrcDoc(
      "<div class='box'>K0 \\u2192 S1</div>",
      "--surface: #1c1c1c; --diagram-surface: #1c1c1c;",
      "dark",
    );
    expect(dark).toContain("color-scheme: dark");
    expect(dark).toContain("--diagram-surface: #1c1c1c;");
    expect(dark).toContain("--diagram-accent-ink: #121212;");
    expect(dark).toContain("K0 → S1");
    expect(visualFallbackVariables("dark")).toContain("--diagram-ink: #f4f2ee;");
  });
});
