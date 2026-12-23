/* Reading comfort controls for NoteBody: S/M/L text size and a Sans/Serif
 * typeface toggle persisted in localStorage under "cg-reader-prefs".
 * NoteBody applies reader-{sm,md,lg} and reader-{sans,serif} classes to its
 * root so the TOC, prose, examples, and takeaways all scale together. */

import { useEffect, useRef, useState } from "react";

/** Supported reader text sizes, mapped to .reader-{size} in index.css. */
export type ReaderSize = "sm" | "md" | "lg";
/** Supported reading typefaces, mapped to .reader-{font} in index.css. */
export type ReaderFont = "sans" | "serif";

export interface ReaderPrefs {
  size: ReaderSize;
  font: ReaderFont;
}

export const READER_PREFS_KEY = "cg-reader-prefs";

const DEFAULT_READER_PREFS: ReaderPrefs = { size: "md", font: "sans" };

const SIZE_OPTIONS: ReadonlyArray<{ value: ReaderSize; label: string; ariaLabel: string }> = [
  { value: "sm", label: "S", ariaLabel: "Small text" },
  { value: "md", label: "M", ariaLabel: "Medium text" },
  { value: "lg", label: "L", ariaLabel: "Large text" },
];

const FONT_OPTIONS: ReadonlyArray<{ value: ReaderFont; label: string; ariaLabel: string }> = [
  { value: "sans", label: "Sans", ariaLabel: "Sans-serif typeface" },
  { value: "serif", label: "Serif", ariaLabel: "Serif typeface" },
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
 * Compact "Aa" reading display menu: S/M/L text size and Sans/Serif typeface.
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
        className="border-line bg-surface/80 text-ink2 hover:bg-hover hover:text-ink inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-semibold tracking-tight transition"
      >
        Aa
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Reading display settings"
          className="border-line bg-surface absolute top-full right-0 z-30 mt-1.5 w-56 rounded-xl border p-3 shadow-[var(--shadow-pop)]"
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
        </div>
      ) : null}
    </div>
  );
}
