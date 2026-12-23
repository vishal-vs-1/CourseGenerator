/* Floating selection popover for turning selected note text into a highlight
 * with an optional personal note (P4-03).
 *
 * Rendered in a portal and fixed near the selection, clamped to the viewport
 * so it stays usable on mobile. Mouse/pointer events stop propagation so the
 * host reader's selection-clearing handlers do not dismiss the text first.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Highlighter, Pencil, X } from "lucide-react";

import { api } from "../../api";
import { Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

/** Props for {@link SelectionPopover}. */
export interface SelectionPopoverProps {
  /** Owning course id. */
  courseId: string;
  /** Topic the highlight belongs to. */
  topicId: string;
  /** Zero-based note section index the selection came from. */
  sectionIndex: number;
  /** Selected text to save as the quote. */
  quote: string;
  /** Viewport coordinates (clientX/clientY) where the selection ended. */
  position: { x: number; y: number };
  /** Dismiss the popover without saving. */
  onClose: () => void;
  /** Called after a successful save so the host refreshes highlight lists. */
  onSaved: () => void;
  /** Optional transient feedback callback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

const HIGHLIGHT_COLORS = [
  { name: "yellow", label: "Yellow", dot: "bg-amberink" },
  { name: "green", label: "Green", dot: "bg-greenink" },
  { name: "blue", label: "Blue", dot: "bg-skyink" },
  { name: "rose", label: "Rose", dot: "bg-roseink" },
] as const;

type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]["name"];

/** Convert an unknown failure into display text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Floating highlight creation popover.
 *
 * Args:
 *   courseId: Course that owns the highlight.
 *   topicId: Topic that owns the highlight.
 *   sectionIndex: Section index stored with the highlight.
 *   quote: Selected text; whitespace is trimmed before saving.
 *   position: Viewport anchor point for the popover.
 *   onClose: Close handler.
 *   onSaved: Refresh callback after a successful create.
 *   onToast: Optional toast callback ("Highlight saved").
 *
 * Returns:
 *   A portal-rendered popover dialog.
 */
export function SelectionPopover({
  courseId,
  topicId,
  sectionIndex,
  quote,
  position,
  onClose,
  onSaved,
  onToast,
}: SelectionPopoverProps) {
  const [color, setColor] = useState<HighlightColor>("yellow");
  const [note, setNote] = useState("");
  const [busyAction, setBusyAction] = useState<"highlight" | "note" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const [measureTick, setMeasureTick] = useState(0);

  const busy = busyAction !== null;
  const trimmedQuote = quote.trim();

  // Re-clamp when the viewport changes (for example mobile rotation).
  useEffect(() => {
    function handleResize() {
      setMeasureTick((tick) => tick + 1);
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Measure the rendered popover and keep it fully inside the viewport;
  // flip above the selection when there is not enough room below.
  useLayoutEffect(() => {
    const element = popoverRef.current;
    if (!element) return;
    const margin = 8;
    const rect = element.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;
    const width = rect.width || Math.min(320, viewportWidth - margin * 2);
    const height = rect.height || 220;

    let left = position.x - width / 2;
    left = Math.min(Math.max(margin, left), Math.max(margin, viewportWidth - width - margin));

    let top = position.y + 12;
    if (top + height > viewportHeight - margin) {
      top = position.y - height - 12;
    }
    top = Math.min(Math.max(margin, top), Math.max(margin, viewportHeight - height - margin));

    setCoords({ left, top });
  }, [position.x, position.y, error, busy, measureTick]);

  // Escape dismisses the popover.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  async function save(noteText: string, action: "highlight" | "note") {
    if (busy) return;
    if (!trimmedQuote) {
      setError("Select some text before saving a highlight.");
      return;
    }
    setBusyAction(action);
    setError(null);
    try {
      await api.createHighlight(courseId, {
        topic_id: topicId,
        quote: trimmedQuote,
        section_index: sectionIndex,
        color,
        note_text: noteText.trim(),
      });
      onToast?.("Highlight saved", "success");
      onSaved();
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Save highlight"
      className="border-line bg-surface shadow-pop fixed z-[80] max-h-[calc(100vh-1rem)] w-[min(20rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border p-3"
      style={{
        left: coords?.left ?? position.x,
        top: coords?.top ?? position.y,
        visibility: coords ? "visible" : "hidden",
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-start gap-2">
        <p
          className="text-ink0 line-clamp-2 min-w-0 flex-1 text-xs leading-relaxed italic"
          title={trimmedQuote}
        >
          “{trimmedQuote}”
        </p>
        <button
          type="button"
          className="btn-quiet shrink-0 !p-1"
          onClick={onClose}
          aria-label="Close highlight popover"
          title="Close (Esc)"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2.5 flex items-center gap-1.5" role="group" aria-label="Highlight color">
        {HIGHLIGHT_COLORS.map((entry) => (
          <button
            key={entry.name}
            type="button"
            className={`border-line flex h-6 w-6 items-center justify-center rounded-full border transition ${
              color === entry.name
                ? "border-accent ring-accentline ring-2"
                : "hover:border-linestrong"
            }`}
            onClick={() => setColor(entry.name)}
            disabled={busy}
            aria-label={`Highlight color ${entry.label}`}
            aria-pressed={color === entry.name}
            title={entry.label}
          >
            <span className={`h-3.5 w-3.5 rounded-full ${entry.dot}`} />
          </button>
        ))}
      </div>

      <label htmlFor="selection-popover-note" className="sr-only">
        Personal note
      </label>
      <textarea
        id="selection-popover-note"
        className="input mt-2.5 min-h-16 text-sm"
        rows={2}
        placeholder="Add a personal note (optional)…"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        disabled={busy}
      />

      {error ? (
        <p
          role="alert"
          className="tint-rose mt-2 rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
        >
          {error}
        </p>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          className="btn-quiet !px-2 !py-1.5 text-xs"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn-ghost !px-2.5 !py-1.5 text-xs"
          onClick={() => void save(note, "note")}
          disabled={busy || !trimmedQuote}
          title={
            note.trim()
              ? "Save highlight with your personal note"
              : "Save highlight (empty note is treated as a plain highlight)"
          }
        >
          {busyAction === "note" ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Add note
        </button>
        <button
          type="button"
          className="btn-primary !px-3 !py-1.5 text-xs"
          onClick={() => void save("", "highlight")}
          disabled={busy || !trimmedQuote}
          title="Save highlight without a note"
        >
          {busyAction === "highlight" ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Highlighter className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Highlight
        </button>
      </div>
    </div>,
    document.body,
  );
}

export default SelectionPopover;
