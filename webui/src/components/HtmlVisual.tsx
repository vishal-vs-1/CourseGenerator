/* Sandboxed renderer for generated per-section HTML/CSS visuals.
 *
 * Model HTML is untrusted: it is validated with the same safety contract as
 * the backend and rendered inside an iframe with no script execution
 * (`sandbox="allow-same-origin"` only so the parent can auto-size the frame).
 * Scripts, forms, iframes, event handlers, CSS urls, and external URLs are
 * rejected; the parent injects theme/diagram CSS variables and a normalized
 * display copy (stored HTML stays untouched) so visuals stay readable across
 * light/dark/system/glass themes.
 */

import { useEffect, useRef, useState } from "react";

import {
  buildVisualSrcDoc,
  decodeVisualCaption,
  VISUAL_THEME_VARIABLES,
  type VisualColorScheme,
} from "./diagramVisual";

/** Mirrors backend `MAX_VISUAL_HTML_CHARS`. */
export const MAX_VISUAL_HTML_CHARS = 12_000;

const FORBIDDEN_PATTERNS: RegExp[] = [
  /<\s*\/?\s*(script|iframe|object|embed|link|meta|base|form|input|button|select|textarea|option|audio|video|source|track|canvas|html|head|body|foreignobject)\b/i,
  /[\s"']on[a-z]+\s*=/i,
  /(?:@import|url\s*\(|expression\s*\(|behavior\s*:|javascript:|vbscript:|data:)/i,
  /\bhttps?:\/\//i,
  /\b(?:src|href|action|poster|xlink:href)\s*=\s*["']?\s*\/\//i,
  /<!doctype/i,
];

/**
 * Return true when a visual HTML fragment fails the safety policy.
 *
 * Args:
 *   html: Candidate HTML/CSS visual fragment.
 *
 * Returns:
 *   True when forbidden content, external URLs, or excessive length is found.
 */
export function isUnsafeVisualHtml(html: string): boolean {
  const cleaned = html.trim();
  if (!cleaned || cleaned.length > MAX_VISUAL_HTML_CHARS) return true;
  return FORBIDDEN_PATTERNS.some((pattern) => pattern.test(cleaned));
}

/** Read live app CSS custom properties (including diagram tokens) for the iframe. */
function readThemeVariables(): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return "";
  }
  const styles = getComputedStyle(document.documentElement);
  return VISUAL_THEME_VARIABLES.map((name) => {
    const value = styles.getPropertyValue(name).trim();
    return value ? `${name}: ${value};` : "";
  })
    .filter(Boolean)
    .join(" ");
}

/** Resolve the active concrete theme (System/Dark Glass already set data-theme). */
function readColorScheme(): VisualColorScheme {
  if (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark") {
    return "dark";
  }
  return "light";
}

export interface HtmlVisualProps {
  html: string;
  caption?: string;
}

/**
 * Render one validated HTML/CSS visual in a sandboxed, auto-sized iframe.
 *
 * Args:
 *   html: Self-contained HTML/CSS fragment.
 *   caption: Optional one-sentence caption shown below the visual.
 *
 * Returns:
 *   A figure with the sandboxed iframe and caption, a caption/fallback figure
 *   when unsafe HTML cannot render, or null for empty HTML.
 */
export function HtmlVisual({ html, caption }: HtmlVisualProps) {
  const captionText = caption ? decodeVisualCaption(caption.trim()) : "";
  const [srcDoc, setSrcDoc] = useState(() => buildVisualSrcDoc(html, "", "light"));
  const [height, setHeight] = useState(120);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const empty = !html.trim();
  const unsafe = !empty && isUnsafeVisualHtml(html);

  // Re-theme the srcdoc when the app theme switches without remounting.
  useEffect(() => {
    if (empty || unsafe) return;
    const update = () => {
      setSrcDoc(buildVisualSrcDoc(html, readThemeVariables(), readColorScheme()));
    };
    update();
    const disposers: Array<() => void> = [];
    if (typeof MutationObserver !== "undefined") {
      const observer = new MutationObserver(update);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-glass"],
      });
      disposers.push(() => observer.disconnect());
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      media.addEventListener?.("change", update);
      disposers.push(() => media.removeEventListener?.("change", update));
    }
    if (typeof window !== "undefined") {
      window.addEventListener("cg-theme-change", update);
      disposers.push(() => window.removeEventListener("cg-theme-change", update));
    }
    return () => disposers.forEach((dispose) => dispose());
  }, [html, unsafe, empty]);

  // Release observers/listeners attached to the previous iframe document.
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [srcDoc]);

  if (empty) return null;
  if (unsafe) {
    return (
      <figure className="note-visual border-line bg-surface overflow-hidden rounded-xl border">
        <figcaption className="text-muted px-4 py-3 text-xs leading-relaxed">
          {captionText || "Visual unavailable."}
        </figcaption>
      </figure>
    );
  }

  function onLoad() {
    cleanupRef.current?.();
    cleanupRef.current = null;
    const frame = iframeRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc || !doc.documentElement) return;
    const updateHeight = () => {
      const next = Math.max(
        56,
        Math.ceil(doc.documentElement.scrollHeight || doc.body?.scrollHeight || 0),
      );
      setHeight(next);
    };
    updateHeight();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && doc.body) {
      observer = new ResizeObserver(updateHeight);
      observer.observe(doc.body);
      observer.observe(doc.documentElement);
    }
    window.addEventListener("resize", updateHeight);
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
    let disposed = false;
    fonts?.ready
      .then(() => {
        if (!disposed && iframeRef.current === frame) updateHeight();
      })
      .catch(() => undefined);
    const onFontsDone = () => updateHeight();
    fonts?.addEventListener?.("loadingdone", onFontsDone);
    cleanupRef.current = () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener("resize", updateHeight);
      fonts?.removeEventListener?.("loadingdone", onFontsDone);
    };
  }

  return (
    <figure className="note-visual border-line bg-surface overflow-hidden rounded-xl border">
      <iframe
        ref={iframeRef}
        title={captionText || "Visual explanation"}
        srcDoc={srcDoc}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={onLoad}
        className="block w-full border-0 bg-transparent"
        style={{ height: `${height}px` }}
      />
      {captionText ? (
        <figcaption className="text-muted border-line border-t px-4 py-2 text-xs leading-relaxed">
          {captionText}
        </figcaption>
      ) : null}
    </figure>
  );
}
