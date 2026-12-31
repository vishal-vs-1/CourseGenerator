/* Theme-aware HTML/CSS visual shell rules and render-time normalization.
 *
 * Stored fragments remain untouched; this module prepares a display copy for
 * the sandboxed iframe: opaque light/dark diagram tokens, paired surface/ink
 * helpers, targeted fixes for known incompatible stored color pairs, minimum
 * label sizes, and unicode escape decoding outside code/pre/style.
 */

export type VisualColorScheme = "light" | "dark";

/** Opaque paired diagram tokens mirrored by render/diagram.py and index.css. */
export const DIAGRAM_TOKENS: Record<VisualColorScheme, Record<string, string>> = {
  light: {
    surface: "#ffffff",
    "surface-2": "#f0f2f5",
    ink: "#171a20",
    "ink-2": "#2b303a",
    muted: "#586170",
    line: "#cdd2da",
    accent: "#285ab5",
    "accent-ink": "#ffffff",
    "emphasis-surface": "#eaf0fb",
    "emphasis-ink": "#1f4692",
    "emphasis-line": "#c5d6f2",
    "warning-surface": "#fdf5e8",
    "warning-ink": "#7a4a08",
    "warning-line": "#eed8b0",
    "failure-surface": "#fdf0f0",
    "failure-ink": "#b22d2d",
    "failure-line": "#f1cccc",
    "success-surface": "#edf7f1",
    "success-ink": "#18754a",
    "success-line": "#c9e4d5",
  },
  dark: {
    surface: "#1c1c1c",
    "surface-2": "#252525",
    ink: "#f4f2ee",
    "ink-2": "#b8b5af",
    muted: "#969696",
    line: "#4a4a4a",
    accent: "#f4ba65",
    "accent-ink": "#121212",
    "emphasis-surface": "#2a2f36",
    "emphasis-ink": "#92b7f5",
    "emphasis-line": "#4b5a6e",
    "warning-surface": "#362f25",
    "warning-ink": "#f4ba65",
    "warning-line": "#6b5524",
    "failure-surface": "#352828",
    "failure-ink": "#f08080",
    "failure-line": "#7a3a3a",
    "success-surface": "#25322c",
    "success-ink": "#67d6a0",
    "success-line": "#2e5e43",
  },
};

const APP_FALLBACK_TOKENS: Record<VisualColorScheme, Record<string, string>> = {
  light: {
    surface: "#ffffff",
    "surface-2": "#f0f2f5",
    ink: "#171a20",
    "ink-2": "#2b303a",
    "line": "#e2e5ea",
    "line-strong": "#cdd2da",
    accent: "#285ab5",
    "accent-ink": "#1f4692",
    "accent-contrast": "#ffffff",
    muted: "#586170",
    "font-sans": "'Inter', 'Segoe UI', sans-serif",
  },
  dark: {
    surface: "#1c1c1c",
    "surface-2": "#252525",
    ink: "#f4f2ee",
    "ink-2": "#b8b5af",
    "line": "#363636",
    "line-strong": "#4a4a4a",
    accent: "#f4ba65",
    "accent-ink": "#f4ba65",
    "accent-contrast": "#121212",
    muted: "#969696",
    "font-sans": "'Inter', 'Segoe UI', sans-serif",
  },
};

const DIAGRAM_VARIABLE_NAMES = Object.keys(DIAGRAM_TOKENS.light).map(
  (name) => `--diagram-${name}`,
);

/** CSS custom properties copied from the live app root into the iframe shell. */
export const VISUAL_THEME_VARIABLES = [
  "--surface",
  "--surface-2",
  "--ink",
  "--ink-2",
  "--line",
  "--line-strong",
  "--accent",
  "--accent-ink",
  "--accent-contrast",
  "--muted",
  "--font-sans",
  ...DIAGRAM_VARIABLE_NAMES,
] as const;

/** Shared small diagram stylesheet (paired classes, connectors, labels, captions). */
export const DIAGRAM_BASE_CSS = `
svg { max-width: 100%; height: auto; }
svg text:not([fill]) { fill: currentColor; }
small { font-size: max(12px, 0.85em); }
.diagram-node { background: var(--diagram-surface); color: var(--diagram-ink); border: 1px solid var(--diagram-line); border-radius: 8px; padding: 8px 10px; font-size: 14px; line-height: 1.35; }
.diagram-node--emphasis { background: var(--diagram-emphasis-surface); color: var(--diagram-emphasis-ink); border-color: var(--diagram-emphasis-line); }
.diagram-node--warning { background: var(--diagram-warning-surface); color: var(--diagram-warning-ink); border-color: var(--diagram-warning-line); }
.diagram-node--failure { background: var(--diagram-failure-surface); color: var(--diagram-failure-ink); border-color: var(--diagram-failure-line); }
.diagram-node--success { background: var(--diagram-success-surface); color: var(--diagram-success-ink); border-color: var(--diagram-success-line); }
.diagram-connector { color: var(--diagram-accent); stroke: var(--diagram-accent); fill: var(--diagram-accent); }
.diagram-label { color: var(--diagram-ink); font-size: 14px; }
.diagram-muted, .diagram-caption { color: var(--diagram-muted); font-size: 13px; }
`.trim();

const SURFACE_LITERALS: Record<string, string> = {
  "#fee2e2": "failure",
  "#fdf0ef": "failure",
  "#fdf0f0": "failure",
  "#fecaca": "failure",
  "#dcfce7": "success",
  "#eaf7ef": "success",
  "#dbeafe": "emphasis",
  "#eef2ff": "emphasis",
  "#eaf2ff": "emphasis",
  "#fef3c7": "warning",
  "#fdf6e9": "warning",
  "#fff7e6": "warning",
};
const LINE_LITERALS: Record<string, string> = {
  "#c0392b": "failure",
  "#dc2626": "failure",
  "#b91c1c": "failure",
  "#b22d2d": "failure",
  "#f87171": "failure",
  "#fca5a5": "failure",
  "#1e8449": "success",
  "#16a34a": "success",
  "#4ade80": "success",
  "#86efac": "success",
  "#d97706": "warning",
  "#f59e0b": "warning",
  "#fcd34d": "warning",
};
const INK_LITERALS: Record<string, string> = {
  "#c0392b": "failure",
  "#dc2626": "failure",
  "#b91c1c": "failure",
  "#b22d2d": "failure",
  "#1e8449": "success",
  "#16a34a": "success",
  "#18754a": "success",
  "#d97706": "warning",
  "#b45309": "warning",
  "#945c0b": "warning",
};
const ACCENT_LITERALS = new Set([
  "#2563eb",
  "#0b6e99",
  "#3366cc",
  "#4f46e5",
  "#1d4ed8",
  "#1e40af",
]);
// White labels on this gold literal were below AA; darker gold keeps them
// readable while preserving the bit-field color cue.
const FIXED_BACKGROUNDS: Record<string, string> = {
  "#b7950b": "#7a5b00",
  "#1e8449": "#18754a",
};

const SURFACE_MAP: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(SURFACE_LITERALS).map(([key, tone]) => [
      key,
      `var(--diagram-${tone}-surface)`,
    ]),
  ),
  ...FIXED_BACKGROUNDS,
  ...Object.fromEntries([...ACCENT_LITERALS].map((literal) => [literal, "var(--diagram-accent)"])),
};
const LINE_MAP: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(LINE_LITERALS).map(([key, tone]) => [key, `var(--diagram-${tone}-line)`]),
  ),
  ...Object.fromEntries([...ACCENT_LITERALS].map((literal) => [literal, "var(--diagram-accent)"])),
};
const INK_MAP: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(INK_LITERALS).map(([key, tone]) => [key, `var(--diagram-${tone}-ink)`]),
  ),
  ...Object.fromEntries([...ACCENT_LITERALS].map((literal) => [literal, "var(--diagram-accent)"])),
};

/** Render literal `\uXXXX` escapes in a visual caption as real text. */
export function decodeVisualCaption(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

function mapColor(value: string, mapping: Record<string, string>): string {
  return value.replace(
    /var\([^()]*(?:\([^()]*\)[^()]*)*\)|#[0-9a-fA-F]{3,8}\b/gi,
    (token) => (token.toLowerCase().startsWith("var(") ? token : (mapping[token.toLowerCase()] ?? token)),
  );
}

function normalizeDeclarations(declarations: string): string {
  const parsed: Array<[string, string]> = [];
  for (const part of declarations.split(";")) {
    if (!part.trim()) continue;
    const colon = part.indexOf(":");
    if (colon < 0) {
      parsed.push(["", part.trim()]);
    } else {
      parsed.push([part.slice(0, colon).trim(), part.slice(colon + 1).trim()]);
    }
  }
  const hasAccentBackground = parsed.some(([prop, value]) => {
    const lower = prop.toLowerCase();
    if (lower !== "background" && lower !== "background-color") return false;
    const mapped = mapColor(value, SURFACE_MAP);
    return (
      mapped === "var(--diagram-accent)" ||
      /var\(\s*--(?:diagram-)?accent(?:\s*[,)])/i.test(value) ||
      [...ACCENT_LITERALS].some((literal) => value.toLowerCase().includes(literal))
    );
  });
  const out: string[] = [];
  for (const [prop, value] of parsed) {
    if (!prop) {
      out.push(value);
      continue;
    }
    const lower = prop.toLowerCase();
    let updated = value;
    if (lower === "background" || lower === "background-color") {
      updated = mapColor(updated, SURFACE_MAP);
    } else if (lower === "border" || lower.startsWith("border-")) {
      updated = mapColor(updated, LINE_MAP);
    } else if (lower === "color") {
      updated = mapColor(updated, INK_MAP);
    } else if (lower === "stroke") {
      updated = mapColor(updated, LINE_MAP);
    } else if (lower === "fill") {
      updated = mapColor(updated, INK_MAP);
    } else if (lower === "font-size") {
      const match = /^(\d+(?:\.\d+)?)px$/.exec(updated);
      if (match && Number(match[1]) < 12) updated = "12px";
    } else if (lower === "opacity") {
      const numeric = Number(updated);
      if (Number.isFinite(numeric) && numeric < 0.7) updated = "0.7";
    }
    if (lower === "color" && hasAccentBackground) {
      updated = "var(--diagram-accent-ink)";
    }
    out.push(`${prop}:${updated}`);
  }
  if (hasAccentBackground && !parsed.some(([prop]) => prop.toLowerCase() === "color")) {
    out.push("color:var(--diagram-accent-ink)");
  }
  return out.join(";");
}

function normalizeCss(css: string): string {
  return css.replace(/([^{}]+)\{([^{}]*)\}/g, (_match, selector: string, declarations: string) =>
    `${selector}{${normalizeDeclarations(declarations)}}`,
  );
}

function decodeTextEscapes(html: string): string {
  const parts = html.split(/(<[^>]+>)/g);
  const skipStack: string[] = [];
  const tagRe = /^<\s*(\/?)\s*([a-zA-Z0-9-]+)/;
  return parts
    .map((part) => {
      if (part.startsWith("<") && part.endsWith(">")) {
        const match = tagRe.exec(part);
        if (match) {
          const closing = match[1];
          const name = match[2].toLowerCase();
          if (name === "code" || name === "pre" || name === "style") {
            const selfClosing = part.trimEnd().endsWith("/>");
            if (closing) {
              if (skipStack[skipStack.length - 1] === name) skipStack.pop();
            } else if (!selfClosing) {
              skipStack.push(name);
            }
          }
        }
        return part;
      }
      if (skipStack.length > 0) return part;
      return decodeVisualCaption(part);
    })
    .join("");
}

/**
 * Normalize a display copy of a stored/generated visual fragment.
 *
 * Original stored HTML is never mutated. Only CSS declarations in `<style>`
 * and inline `style` attributes, SVG fill/stroke/font-size presentation
 * attributes, and text unicode escapes outside code/pre/style are rewritten.
 */
export function normalizeVisualHtml(html: string): string {
  if (!html.trim()) return "";
  let result = html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_match, open: string, css: string, close: string) =>
      `${open}${normalizeCss(css)}${close}`,
  );
  result = result.replace(
    /(\bstyle\s*=\s*)(["'])([\s\S]*?)\2/gi,
    (_match, prefix: string, quote: string, declarations: string) =>
      `${prefix}${quote}${normalizeDeclarations(declarations)}${quote}`,
  );
  result = result.replace(
    /\b(fill|stroke|font-size)\s*=\s*(["'])([\s\S]*?)\2/gi,
    (match, name: string, quote: string, value: string) => {
      const lower = name.toLowerCase();
      let updated = value;
      if (lower === "font-size") {
        const numeric = Number(value.trim());
        if (Number.isFinite(numeric) && numeric < 12) updated = "12";
      } else if (lower === "stroke") {
        updated = mapColor(value, LINE_MAP);
      } else {
        const mappedSurface = mapColor(value, SURFACE_MAP);
        updated = mappedSurface !== value ? mappedSurface : mapColor(value, LINE_MAP);
      }
      return updated === value ? match : `${name}=${quote}${updated}${quote}`;
    },
  );
  return decodeTextEscapes(result);
}

/** Build the light/dark fallback custom-property block for the iframe shell. */
export function visualFallbackVariables(colorScheme: VisualColorScheme): string {
  const app = APP_FALLBACK_TOKENS[colorScheme];
  const diagram: Record<string, string> = DIAGRAM_TOKENS[colorScheme];
  const declarations = [
    ...Object.entries(app).map(([name, value]) => `--${name}: ${value};`),
    ...Object.entries(diagram).map(([name, value]) => `--diagram-${name}: ${value};`),
  ];
  return `:root { color-scheme: ${colorScheme}; ${declarations.join(" ")} }`;
}

/** Build the complete sandboxed iframe document for one visual fragment. */
export function buildVisualSrcDoc(
  html: string,
  themeVariables: string,
  colorScheme: VisualColorScheme,
): string {
  const fallback = visualFallbackVariables(colorScheme);
  const live = themeVariables ? `\n:root { ${themeVariables} }` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fallback}${live}
html, body { margin: 0; padding: 0; background: transparent; color: var(--diagram-ink); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
*, *::before, *::after { box-sizing: border-box; }
body > :first-child { margin-top: 0; }
body > :last-child { margin-bottom: 0; }
${DIAGRAM_BASE_CSS}
</style></head><body>${normalizeVisualHtml(html)}</body></html>`;
}
