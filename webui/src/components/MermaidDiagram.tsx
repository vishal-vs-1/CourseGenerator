/* Inline Mermaid diagram renderer with a hover toolbar, zoom lightbox,
 * fullscreen toggle, SVG download, and a graceful raw-source fallback. Mermaid
 * is loaded lazily through a dynamic import so the initial SPA bundle stays
 * small; rendering is locked down with securityLevel "strict" and re-runs with
 * CSS-token themes whenever the app's [data-theme] attribute changes. Parse
 * failures never crash the reader. */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Maximize2, Minimize2 } from "lucide-react";

import { useCopyFeedback } from "./clipboard";

type MermaidModule = typeof import("mermaid");
type MermaidApi = MermaidModule["default"];

let mermaidPromise: Promise<MermaidApi> | null = null;

/** Load mermaid once on first use so Vite emits it as a separate async chunk. */
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((module) => module.default);
  }
  return mermaidPromise;
}

function readDocumentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/**
 * Build Mermaid themeVariables from the app's live CSS design tokens so
 * diagrams match the warm-paper light and charcoal dark themes.
 */
function buildThemeVariables(isDark: boolean): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const fallback = isDark
    ? {
        surface: "#1a1816",
        surface2: "#211f1c",
        ink: "#f4f1ec",
        ink2: "#d8d3c9",
        lineStrong: "#403c34",
        accent: "#818cf8",
        muted: "#b2ac9f",
        amberInk: "#f0c169",
      }
    : {
        surface: "#ffffff",
        surface2: "#f2f0ea",
        ink: "#1d1b16",
        ink2: "#45423a",
        lineStrong: "#c7c1b5",
        accent: "#4f46e5",
        muted: "#686258",
        amberInk: "#8a5a12",
      };
  const token = (name: string, value: string) =>
    styles.getPropertyValue(name).trim() || value;

  const surface = token("--surface", fallback.surface);
  const surface2 = token("--surface-2", fallback.surface2);
  const ink = token("--ink", fallback.ink);
  const ink2 = token("--ink-2", fallback.ink2);
  const lineStrong = token("--line-strong", fallback.lineStrong);
  const accent = token("--accent", fallback.accent);
  const muted = token("--muted", fallback.muted);
  const amberInk = token("--amber-ink", fallback.amberInk);
  const fontFamily = token(
    "--font-sans",
    '"Inter Variable", "Inter", "Segoe UI", sans-serif',
  );

  return {
    fontFamily,
    fontSize: "14px",
    background: surface,
    primaryColor: surface2,
    primaryTextColor: ink,
    primaryBorderColor: accent,
    secondaryColor: surface2,
    secondaryTextColor: ink2,
    secondaryBorderColor: lineStrong,
    tertiaryColor: surface2,
    tertiaryTextColor: ink2,
    tertiaryBorderColor: lineStrong,
    mainBkg: surface2,
    nodeBorder: accent,
    lineColor: muted,
    textColor: ink2,
    titleColor: ink,
    edgeLabelBackground: surface,
    clusterBkg: surface2,
    clusterBorder: lineStrong,
    actorBkg: surface2,
    actorBorder: accent,
    actorTextColor: ink,
    actorLineColor: lineStrong,
    signalColor: muted,
    signalTextColor: ink2,
    labelBoxBkgColor: surface2,
    labelBoxBorderColor: lineStrong,
    labelTextColor: ink2,
    loopTextColor: ink2,
    activationBkgColor: surface2,
    activationBorderColor: accent,
    sequenceNumberColor: ink,
    noteBkgColor: surface2,
    noteBorderColor: amberInk,
    noteTextColor: ink2,
    classText: ink2,
    sectionBkgColor: surface2,
    altSectionBkgColor: surface,
    taskBkgColor: surface2,
    taskBorderColor: accent,
    taskTextColor: ink2,
    taskTextDarkColor: ink,
    doneTaskBkgColor: surface2,
    doneTaskBorderColor: lineStrong,
    critBkgColor: surface2,
    critBorderColor: amberInk,
    todayLineColor: accent,
    gridColor: lineStrong,
  };
}

type RenderState =
  | { status: "loading" }
  | { status: "ready"; svg: string }
  | { status: "error"; message: string };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.2;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

/** First line of an error message, trimmed to keep the inline notice compact. */
function firstLine(message: string): string {
  const line = message.split("\n")[0]?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

/**
 * Build a filesystem-safe `.svg` filename from an optional diagram caption.
 *
 * Args:
 *   caption: Diagram caption text, if any.
 *
 * Returns:
 *   `diagram-<slug>.svg` when the caption has usable characters, else `diagram.svg`.
 */
export function svgFilename(caption?: string): string {
  const slug = (caption ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug ? `diagram-${slug}.svg` : "diagram.svg";
}

/**
 * Trigger a browser download of a rendered Mermaid SVG through a Blob URL.
 *
 * Args:
 *   svg: Rendered SVG markup (already sanitized by Mermaid strict mode).
 *   filename: Download filename, usually from {@link svgFilename}.
 */
export function downloadSvgFile(svg: string, filename: string): void {
  try {
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoke on the next tick so the browser can start the download first.
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch {
    // Download is a convenience action; a blocked Blob URL must not break reading.
  }
}

/** Fullscreen zoom lightbox with +/-, reset, fullscreen toggle, download, and Esc close. */
function MermaidZoomModal({
  svg,
  caption,
  onClose,
}: {
  svg: string;
  caption?: string;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const lightboxRef = useRef<HTMLDivElement>(null);

  // Lock page scroll, focus the close button, and wire keyboard zoom/close.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        // In browser fullscreen, Esc first leaves fullscreen, then closes.
        if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
          void document.exitFullscreen().catch(() => undefined);
        } else {
          onClose();
        }
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoom((value) => clampZoom(value * ZOOM_STEP));
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        setZoom((value) => clampZoom(value / ZOOM_STEP));
      } else if (event.key === "0") {
        event.preventDefault();
        setZoom(1);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  // Track native fullscreen state and leave fullscreen if the modal unmounts.
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === lightboxRef.current);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms; plain wheel keeps scrolling.
  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((value) => clampZoom(value * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  function toggleFullscreen() {
    const element = lightboxRef.current;
    if (!element) return;
    if (document.fullscreenElement) {
      if (typeof document.exitFullscreen === "function") {
        void document.exitFullscreen().catch(() => undefined);
      }
      return;
    }
    // jsdom and older browsers may not implement the Fullscreen API.
    if (typeof element.requestFullscreen === "function") {
      void element.requestFullscreen().catch(() => undefined);
    }
  }

  const label = caption ? `Diagram zoom: ${caption}` : "Diagram zoom";

  // Mermaid renders with securityLevel "strict", which escapes labels and
  // strips unsafe links; its SVG string is the only way to embed the diagram.
  return createPortal(
    <div
      ref={lightboxRef}
      className="mermaid-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={label}
    >
      <div className="mermaid-lightbox-bar flex-wrap">
        <span className="text-ink shrink-0 text-xs font-semibold tracking-tight">Diagram</span>
        {caption ? (
          <span className="text-muted min-w-0 max-w-full flex-1 truncate text-xs italic">
            {caption}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
          <button
            type="button"
            className="btn-ghost min-h-9 !px-2 !py-1 text-xs"
            onClick={() => setZoom((value) => clampZoom(value / ZOOM_STEP))}
            aria-label="Zoom out"
            title="Zoom out (-)"
          >
            −
          </button>
          <span
            className="text-muted w-12 text-center text-xs tabular-nums"
            aria-live="polite"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn-ghost min-h-9 !px-2 !py-1 text-xs"
            onClick={() => setZoom((value) => clampZoom(value * ZOOM_STEP))}
            aria-label="Zoom in"
            title="Zoom in (+)"
          >
            +
          </button>
          <button
            type="button"
            className="btn-quiet min-h-9 text-xs"
            onClick={() => setZoom(1)}
            aria-label="Reset zoom"
            title="Reset zoom (0)"
          >
            Reset
          </button>
          <button
            type="button"
            className="btn-ghost min-h-9 !px-2 !py-1 text-xs"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            aria-pressed={isFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{isFullscreen ? "Exit full" : "Fullscreen"}</span>
          </button>
          <button
            type="button"
            className="btn-ghost min-h-9 !px-2 !py-1 text-xs"
            onClick={() => downloadSvgFile(svg, svgFilename(caption))}
            aria-label="Download SVG"
            title="Download diagram as SVG"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span className="hidden sm:inline">SVG</span>
          </button>
          <button
            ref={closeRef}
            type="button"
            className="btn-ghost min-h-9 !px-2.5 !py-1 text-xs"
            onClick={onClose}
            aria-label="Close zoom view"
            title="Close (Esc)"
          >
            Close
          </button>
        </div>
      </div>
      <div
        ref={viewportRef}
        className="mermaid-lightbox-viewport"
        onDoubleClick={() => setZoom((value) => (value === 1 ? 1.6 : 1))}
      >
        <div
          className="mermaid-lightbox-canvas motion-reduce:transition-none"
          style={{ transform: `scale(${zoom})` }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
      <p className="text-muted px-4 pb-2 text-center text-[11px]">
        Ctrl/Cmd + scroll or pinch to zoom · +/- keys · double-click to toggle · Esc to close
      </p>
    </div>,
    document.body,
  );
}

/**
 * Render a Mermaid diagram inline with a hover toolbar and source fallback.
 *
 * Args:
 *   code: Mermaid source from the note's diagram field.
 *   caption: Optional diagram caption shown below and in the zoom lightbox.
 */
export function MermaidDiagram({ code, caption }: { code: string; caption?: string }) {
  const [theme, setTheme] = useState<"light" | "dark">(readDocumentTheme);
  const [state, setState] = useState<RenderState>({ status: "loading" });
  const [showSource, setShowSource] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [svgCopyState, copySvg] = useCopyFeedback();
  const [sourceCopyState, copySource] = useCopyFeedback();
  const closeZoom = useCallback(() => setZoomOpen(false), []);

  // React useId can contain characters that are awkward in SVG ids; sanitize.
  const idFragment = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const diagramId = `cg-mermaid-${idFragment}`;
  const isDark = theme === "dark";

  // Follow app theme switches ([data-theme] on <html>) and re-render the diagram.
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      setTheme(readDocumentTheme());
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  // Render/update the SVG whenever the source or theme changes.
  useEffect(() => {
    let cancelled = false;
    // Keep an already-rendered diagram visible while a theme refresh runs.
    setState((current) => (current.status === "ready" ? current : { status: "loading" }));

    void (async () => {
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        const themeVariables = buildThemeVariables(isDark);
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: isDark ? "dark" : "neutral",
          fontFamily: themeVariables.fontFamily,
          themeVariables,
        });
        const result = await mermaid.render(diagramId, code);
        if (cancelled) return;
        setState({ status: "ready", svg: result.svg });
      } catch (error) {
        if (cancelled) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [code, diagramId, isDark]);

  if (state.status === "loading") {
    return (
      <figure className="mermaid-diagram border-line bg-surface overflow-hidden rounded-xl border">
        <div className="border-line bg-surface2/60 flex items-center border-b px-3 py-1.5">
          <span className="eyebrow">Diagram</span>
        </div>
        <div className="flex items-center gap-3 px-4 py-8" role="status" aria-live="polite">
          <span className="skeleton h-3 w-32" aria-hidden="true" />
          <span className="text-muted text-xs">Rendering diagram…</span>
        </div>
        {caption ? (
          <figcaption className="text-muted border-line border-t px-3.5 py-2 text-xs italic">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    );
  }

  if (state.status === "error") {
    return (
      <figure className="mermaid-diagram border-roseline bg-rosebg overflow-hidden rounded-xl border">
        <div className="border-roseline flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
          <p role="status" className="text-roseink min-w-0 flex-1 text-xs font-medium">
            Diagram could not be rendered — showing its Mermaid source instead.
            <span
              className="block truncate text-[11px] font-normal opacity-80"
              title={state.message}
            >
              {firstLine(state.message)}
            </span>
          </p>
          <button
            type="button"
            className="btn-quiet !px-2 !py-0.5 text-[11px]"
            onClick={() => copySource(code)}
            title="Copy Mermaid source"
          >
            {sourceCopyState === "copied"
              ? "Copied ✓"
              : sourceCopyState === "failed"
                ? "Copy failed"
                : "Copy Source"}
          </button>
        </div>
        <pre className="text-ink2 bg-surface overflow-x-auto p-4 font-mono text-xs leading-relaxed">
          {code}
        </pre>
        {caption ? (
          <figcaption className="text-muted border-line border-t px-3.5 py-2 text-xs italic">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    );
  }

  // Mermaid's sanitized SVG string is the only way to embed the diagram.
  return (
    <figure className="mermaid-diagram border-line bg-surface overflow-hidden rounded-xl border">
      <div className="border-line bg-surface2/60 flex min-h-9 flex-wrap items-center justify-between gap-2 border-b px-3 py-1">
        <span className="eyebrow">Diagram</span>
        <div className="mermaid-toolbar flex flex-wrap items-center justify-end gap-0.5">
          <button
            type="button"
            className="btn-quiet min-h-8 !px-2 !py-0.5 text-[11px]"
            onClick={() => setZoomOpen(true)}
            aria-label="Expand diagram"
            title="Open fullscreen zoom view"
          >
            Expand
          </button>
          <button
            type="button"
            className="btn-quiet min-h-8 !px-2 !py-0.5 text-[11px]"
            onClick={() => downloadSvgFile(state.svg, svgFilename(caption))}
            title="Download diagram as SVG"
          >
            Download SVG
          </button>
          <button
            type="button"
            className="btn-quiet min-h-8 !px-2 !py-0.5 text-[11px]"
            onClick={() => copySvg(state.svg)}
            title="Copy diagram as SVG"
          >
            {svgCopyState === "copied"
              ? "Copied ✓"
              : svgCopyState === "failed"
                ? "Copy failed"
                : "Copy SVG"}
          </button>
          <button
            type="button"
            className="btn-quiet min-h-8 !px-2 !py-0.5 text-[11px]"
            onClick={() => copySource(code)}
            title="Copy Mermaid source"
          >
            {sourceCopyState === "copied"
              ? "Copied ✓"
              : sourceCopyState === "failed"
                ? "Copy failed"
                : "Copy Source"}
          </button>
          <button
            type="button"
            className="btn-quiet min-h-8 !px-2 !py-0.5 text-[11px]"
            aria-pressed={showSource}
            onClick={() => setShowSource((value) => !value)}
            title="Toggle Mermaid source"
          >
            {showSource ? "Show diagram" : "Show source"}
          </button>
        </div>
      </div>
      {showSource ? (
        <pre className="text-ink2 overflow-x-auto p-4 font-mono text-xs leading-relaxed">
          {code}
        </pre>
      ) : (
        <div
          className="mermaid-stage overflow-x-auto p-4"
          role="img"
          aria-label={caption ? `Diagram: ${caption}` : "Mermaid diagram"}
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
      )}
      {caption ? (
        <figcaption className="text-muted border-line border-t px-3.5 py-2 text-xs italic">
          {caption}
        </figcaption>
      ) : null}
      {zoomOpen ? (
        <MermaidZoomModal svg={state.svg} caption={caption} onClose={closeZoom} />
      ) : null}
    </figure>
  );
}
