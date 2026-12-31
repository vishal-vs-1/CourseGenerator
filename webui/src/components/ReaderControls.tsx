/* Reading comfort controls for NoteBody: S/M/L text size, a Sans/Serif
 * typeface toggle persisted in localStorage under "cg-reader-prefs", and a
 * Normal/Wide reading width persisted under "cg-reader-width" that also mirrors
 * html[data-reader-width] for shared settings and styling.
 * NoteBody applies reader-{sm,md,lg} and reader-{sans,serif} classes to its
 * root so the TOC, prose, examples, and takeaways all scale together. */

import { useCallback, useEffect, useRef, useState } from "react";

import { DropdownPanel } from "./motion";

/** Supported reader text sizes, mapped to .reader-{size} in index.css. */
export type ReaderSize = "sm" | "md" | "lg";
/** Supported reading typefaces, mapped to .reader-{font} in index.css. */
export type ReaderFont = "sans" | "serif";
/** Supported reading column widths; wide relaxes the prose measure. */
export type ReaderWidth = "normal" | "wide";

export interface ReaderPrefs {
  size: ReaderSize;
  font: ReaderFont;
}

export const READER_PREFS_KEY = "cg-reader-prefs";
export const READER_WIDTH_KEY = "cg-reader-width";
/** Same-tab notification shared with Settings/App for width changes. */
export const READER_WIDTH_EVENT = "cg-reader-width-change";

const DEFAULT_READER_PREFS: ReaderPrefs = { size: "md", font: "sans" };
const DEFAULT_READER_WIDTH: ReaderWidth = "normal";

const SIZE_OPTIONS: ReadonlyArray<{ value: ReaderSize; label: string; ariaLabel: string }> = [
  { value: "sm", label: "S", ariaLabel: "Small text" },
  { value: "md", label: "M", ariaLabel: "Medium text" },
  { value: "lg", label: "L", ariaLabel: "Large text" },
];

const FONT_OPTIONS: ReadonlyArray<{ value: ReaderFont; label: string; ariaLabel: string }> = [
  { value: "sans", label: "Sans", ariaLabel: "Sans-serif typeface" },
  { value: "serif", label: "Serif", ariaLabel: "Serif typeface" },
];

const WIDTH_OPTIONS: ReadonlyArray<{ value: ReaderWidth; label: string; ariaLabel: string }> = [
  { value: "normal", label: "Normal", ariaLabel: "Normal reading width" },
  { value: "wide", label: "Wide", ariaLabel: "Wide reading width" },
];

function isReaderSize(value: unknown): value is ReaderSize {
  return value === "sm" || value === "md" || value === "lg";
}

function isReaderFont(value: unknown): value is ReaderFont {
  return value === "sans" || value === "serif";
}

/**
 * Read reader preferences from localStorage, falling back to S/M sans for
 * missing, malformed, or unavailable storage.
 *
 * Returns:
 *   The validated reader preferences.
 */
export function loadReaderPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(READER_PREFS_KEY);
    if (!raw) return DEFAULT_READER_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_READER_PREFS;
    const record = parsed as Record<string, unknown>;
    return {
      size: isReaderSize(record.size) ? record.size : DEFAULT_READER_PREFS.size,
      font: isReaderFont(record.font) ? record.font : DEFAULT_READER_PREFS.font,
    };
  } catch {
    // Private mode or blocked storage: keep the default reading experience.
    return DEFAULT_READER_PREFS;
  }
}

/**
 * Persist reader preferences; storage failures are ignored so reading still works.
 *
 * Args:
 *   prefs: Validated reader preferences to store.
 */
export function saveReaderPrefs(prefs: ReaderPrefs): void {
  try {
    localStorage.setItem(READER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable (private mode / quota); preferences stay in memory.
  }
}

/**
 * Reader preferences state synchronized with localStorage and other tabs.
 *
 * Returns:
 *   Current preferences and a setter that persists them.
 */
export function useReaderPrefs(): [ReaderPrefs, (next: ReaderPrefs) => void] {
  const [prefs, setPrefsState] = useState<ReaderPrefs>(loadReaderPrefs);

  useEffect(() => {
    saveReaderPrefs(prefs);
  }, [prefs]);

  // Keep a second open tab in sync when the reader changes size/typeface.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === READER_PREFS_KEY) setPrefsState(loadReaderPrefs());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return [prefs, setPrefsState];
}

/**
 * Validate a stored reading width value.
 *
 * Args:
 *   value: Candidate persisted width.
 *
 * Returns:
 *   The validated width; defaults to "normal".
 */
export function parseReaderWidth(value: string | null | undefined): ReaderWidth {
  const normalized = (value ?? "").replace(/^"|"$/g, "").trim().toLowerCase();
  return normalized === "wide" ? "wide" : DEFAULT_READER_WIDTH;
}

/**
 * Read the persisted reading width from localStorage.
 *
 * Returns:
 *   The stored width, or "normal" when missing/invalid/storage fails.
 */
export function loadReaderWidth(): ReaderWidth {
  try {
    return parseReaderWidth(localStorage.getItem(READER_WIDTH_KEY));
  } catch {
    // Blocked storage keeps the default width without interrupting reading.
    return DEFAULT_READER_WIDTH;
  }
}

/**
 * Mirror the active reading width onto <html data-reader-width> so CSS and
 * other readers can react to the preference.
 *
 * Args:
 *   width: Width to apply.
 */
export function applyReaderWidth(width: ReaderWidth): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.readerWidth = width;
}

/**
 * Persist and broadcast the reading width.
 *
 * Args:
 *   width: Width to store.
 */
export function saveReaderWidth(width: ReaderWidth): void {
  const normalized = parseReaderWidth(width);
  try {
    localStorage.setItem(READER_WIDTH_KEY, normalized);
  } catch {
    // Storage can be unavailable; the in-memory state and DOM still update.
  }
  applyReaderWidth(normalized);
  if (typeof window !== "undefined") {
    // Matches App/Settings: listeners re-read localStorage on this event.
    window.dispatchEvent(new Event(READER_WIDTH_EVENT));
  }
}

/**
 * Reading width state synchronized with localStorage, html dataset, and tabs.
 *
 * Returns:
 *   Current reading width and a setter that persists/applies it.
 */
export function useReaderWidth(): [ReaderWidth, (next: ReaderWidth) => void] {
  const [width, setWidthState] = useState<ReaderWidth>(loadReaderWidth);

  // Apply the initial/stored width on mount so data-reader-width is always set.
  useEffect(() => {
    applyReaderWidth(width);
  }, [width]);

  useEffect(() => {
    const sync = (next: ReaderWidth) => {
      applyReaderWidth(next);
      setWidthState(next);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === READER_WIDTH_KEY) sync(loadReaderWidth());
    };
    const onCustom = () => sync(loadReaderWidth());
    window.addEventListener("storage", onStorage);
    window.addEventListener(READER_WIDTH_EVENT, onCustom);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(READER_WIDTH_EVENT, onCustom);
    };
  }, []);

  const setWidth = useCallback((next: ReaderWidth) => {
    const normalized = parseReaderWidth(next);
    saveReaderWidth(normalized);
    setWidthState(normalized);
  }, []);

  return [width, setWidth];
}

/**
 * Compact "Aa" reading display menu: S/M/L text size, Sans/Serif typeface,
 * and Normal/Wide reading width.
 *
 * Args:
 *   prefs: Current reader preferences.
 *   onChange: Called with the full updated preference object.
 */
export function ReaderControls({
  prefs,
  onChange,
}: {
  prefs: ReaderPrefs;
  onChange: (next: ReaderPrefs) => void;
}) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useReaderWidth();
  const rootRef = useRef<HTMLDivElement>(null);

  // Close the popover on outside click or Escape while it is open.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Reading display settings"
        title="Reading display settings"
        className="border-line bg-surface/80 text-ink2 hover:bg-hover hover:text-ink touch-target inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold tracking-tight transition"
      >
        Aa
      </button>
      <DropdownPanel
        open={open}
        role="dialog"
        aria-label="Reading display settings"
        className="border-line bg-surface absolute top-full right-0 z-30 mt-1.5 w-[min(14rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] origin-top-right rounded-xl border p-3 shadow-[var(--shadow-pop)]"
      >
          <p className="eyebrow">Text size</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1">
            {SIZE_OPTIONS.map((option) => {
              const active = prefs.size === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-label={option.ariaLabel}
                  aria-pressed={active}
                  onClick={() => onChange({ ...prefs, size: option.value })}
                  className={`rounded-md border px-2 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-accentline bg-accentsoft text-accentink"
                      : "border-line text-ink2 hover:bg-hover"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="eyebrow mt-3">Typeface</p>
          <div className="mt-1.5 grid grid-cols-2 gap-1">
            {FONT_OPTIONS.map((option) => {
              const active = prefs.font === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-label={option.ariaLabel}
                  aria-pressed={active}
                  onClick={() => onChange({ ...prefs, font: option.value })}
                  className={`rounded-md border px-2 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-accentline bg-accentsoft text-accentink"
                      : "border-line text-ink2 hover:bg-hover"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="eyebrow mt-3">Reading width</p>
          <div className="mt-1.5 grid grid-cols-2 gap-1">
            {WIDTH_OPTIONS.map((option) => {
              const active = width === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-label={option.ariaLabel}
                  aria-pressed={active}
                  onClick={() => setWidth(option.value)}
                  className={`rounded-md border px-2 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "border-accentline bg-accentsoft text-accentink"
                      : "border-line text-ink2 hover:bg-hover"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
      </DropdownPanel>
    </div>
  );
}
