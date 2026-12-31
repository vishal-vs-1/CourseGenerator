/* Anchored sticky-note markers and inline editor for one rendered note.
 *
 * Responsibilities:
 * - Locate each sticky note's stored quote in the rendered note DOM and place
 *   a tiny superscript sticky-note marker above the end of that text.
 * - Keep marker positions in sync with scroll, resize, layout changes, and
 *   note content updates without mutating React's markdown DOM.
 * - Open a compact editor card from a marker to edit or delete the note,
 *   reporting successful mutations through `onChanged` for host refresh.
 *
 * Boundaries:
 * - Pure presentation/interaction for topic sticky notes; fetching and state
 *   ownership live in TopicReader, persistence goes through `api` helpers. */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Info, StickyNote as StickyNoteIcon, Trash2, X } from "lucide-react";

import { api } from "../../api";
import type { Note, StickyNote } from "../../types";
import { Spinner } from "../ui";
import { findSavedHighlightRange } from "./noteHighlights";

type ToastTone = "success" | "info" | "error";

/** One positioned sticky-note marker. */
interface NoteMarker {
  note: StickyNote;
  left: number;
  top: number;
}

/** Props for {@link StickyNoteAnchors}. */
export interface StickyNoteAnchorsProps {
  /** Active topic id. */
  topicId: string;
  /** Current rendered note; changing references trigger a re-measure. */
  note: Note;
  /** Wrapper ref containing the rendered note DOM. */
  rootRef: RefObject<HTMLElement | null>;
  /** Sticky notes loaded for the active topic. */
  stickyNotes: readonly StickyNote[];
  /** Ask the host to reload highlights/sticky notes after a mutation. */
  onChanged: () => void;
  /** Optional toast callback for save/delete feedback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

/** Convert an unknown thrown value into readable text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Render sticky-note markers at the end of their quoted text plus one compact
 * note editor when a marker is opened.
 *
 * Args:
 *   props: Course/topic identity, note DOM ref, notes, and refresh/toast hooks.
 *
 * Returns:
 *   A portal containing the positioned markers and optional editor card.
 */
export function StickyNoteAnchors({
  topicId,
  note,
  rootRef,
  stickyNotes,
  onChanged,
  onToast,
}: StickyNoteAnchorsProps) {
  const idPrefix = useId();
  const [markers, setMarkers] = useState<NoteMarker[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const activeNote = useMemo(
    () => stickyNotes.find((entry) => entry.id === openId) ?? null,
    [openId, stickyNotes],
  );
  const activeMarker = useMemo(
    () => markers.find((entry) => entry.note.id === openId) ?? null,
    [markers, openId],
  );

  // Switching topics closes any open editor and resets transient state.
  useEffect(() => {
    setOpenId(null);
    setDraft("");
    setError(null);
    setSaving(false);
    setDeleting(false);
  }, [topicId]);

  // Position a tiny superscript marker above the end of each matched quote.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      setMarkers([]);
      return undefined;
    }
    const measure = () => {
      const scrollX = window.scrollX || 0;
      const scrollY = window.scrollY || 0;
      const next: NoteMarker[] = [];
      for (const entry of stickyNotes) {
        const range = findSavedHighlightRange(root, entry);
        if (!range) continue;
        const rects =
          typeof range.getClientRects === "function"
            ? Array.from(range.getClientRects()).filter(
                (rect) => rect.width > 0 || rect.height > 0,
              )
            : [];
        const rect =
          rects.length > 0
            ? rects[rects.length - 1]
            : typeof range.getBoundingClientRect === "function"
              ? range.getBoundingClientRect()
              : { top: 0, right: 0, height: 0 };
        // Tuck the 12px badge above the quote's final letters like a footnote
        // superscript. Use document coordinates so CSS absolute positioning
        // keeps it glued to the text during fast scrolling without JS updates.
        next.push({
          note: entry,
          left: rect.right + scrollX - 2,
          top: rect.top + scrollY - 3,
        });
      }
      setMarkers((previous) => {
        const unchanged =
          previous.length === next.length &&
          previous.every(
            (item, index) =>
              item.note.id === next[index].note.id &&
              Math.abs(item.left - next[index].left) < 0.5 &&
              Math.abs(item.top - next[index].top) < 0.5,
          );
        return unchanged ? previous : next;
      });
    };

    measure();
    window.addEventListener("resize", measure);
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resizeObserver?.observe(root);
    const mutationObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(measure);
    mutationObserver?.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      window.removeEventListener("resize", measure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [note, rootRef, stickyNotes, topicId]);

  // Escape closes the compact note editor.
  useEffect(() => {
    if (!openId) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        setOpenId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openId]);

  // Outside pointer presses dismiss the editor unless they hit a marker.
  useEffect(() => {
    if (!openId) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest("[data-sticky-note-marker]")) return;
      setOpenId(null);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openId]);

  // Load the selected note text when a marker opens.
  useEffect(() => {
    if (!activeNote) return;
    setDraft(activeNote.note_text);
    setError(null);
  }, [activeNote]);

  function toggleNote(noteId: string) {
    if (openId === noteId) {
      setOpenId(null);
      return;
    }
    setOpenId(noteId);
    setError(null);
  }

  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeNote || saving || deleting) return;
    const text = draft.trim();
    if (!text) {
      setError("Write something in the sticky note before saving.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = await api.updateStickyNote(activeNote.id, { note_text: text });
      setDraft(payload.sticky_note.note_text);
      onToast?.("Sticky note saved", "success");
      onChanged();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function deleteNote() {
    if (!activeNote || saving || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteStickyNote(activeNote.id);
      setOpenId(null);
      onToast?.("Sticky note deleted", "success");
      onChanged();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  }

  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth || 1024;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight || 768;
  const scrollX = typeof window === "undefined" ? 0 : window.scrollX || 0;
  const scrollY = typeof window === "undefined" ? 0 : window.scrollY || 0;
  const markerViewportLeft = activeMarker ? activeMarker.left - scrollX : 24;
  const markerViewportTop = activeMarker ? activeMarker.top - scrollY : 24;
  const panelLeft = Math.min(
    Math.max(8, markerViewportLeft + 26),
    Math.max(8, viewportWidth - 328),
  );
  const panelTop = Math.min(
    Math.max(8, markerViewportTop - 8),
    Math.max(8, viewportHeight - 280),
  );
  const busy = saving || deleting;

  if (typeof document === "undefined") return null;

  return createPortal(
    <>
      {markers.map(({ note: item, left, top }) => {
        const active = openId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            data-sticky-note-marker={item.id}
            aria-label={`Open sticky note for "${item.quote.slice(0, 40)}"`}
            aria-expanded={active}
            title="Open sticky note"
            className={`sticky-note-marker absolute z-[75] inline-flex h-3 w-3 items-center justify-center transition hover:scale-110 ${
              active ? "scale-110" : ""
            }`}
            style={{ left, top }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              toggleNote(item.id);
            }}
          >
            <StickyNoteIcon className="h-3 w-3" strokeWidth={2.4} aria-hidden="true" />
          </button>
        );
      })}

      {activeNote ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Sticky note"
          className="border-line bg-surface shadow-pop fixed z-[85] w-[min(19rem,calc(100vw-1rem))] rounded-xl border p-2.5"
          style={{ left: panelLeft, top: panelTop }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center gap-1.5">
            <span
              className="bg-amberbg text-amberink border-amberline inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border"
              aria-hidden="true"
            >
              <StickyNoteIcon className="h-3 w-3" strokeWidth={2} />
            </span>
            <p className="text-ink min-w-0 flex-1 truncate text-xs font-semibold">Sticky note</p>
            <div className="group relative">
              <button
                type="button"
                className="btn-quiet h-6 w-6 shrink-0 !p-0"
                aria-label="Show quoted passage"
                aria-describedby={`${idPrefix}-quote`}
              >
                <Info className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
              <span
                id={`${idPrefix}-quote`}
                role="tooltip"
                className="border-line bg-surface2 text-ink2 shadow-pop pointer-events-none absolute top-full right-0 z-[90] mt-1.5 hidden w-60 rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed break-words italic group-hover:block group-focus-within:block"
              >
                “{activeNote.quote}”
              </span>
            </div>
            <button
              type="button"
              className="btn-quiet h-6 w-6 shrink-0 !p-0"
              aria-label="Close sticky note"
              title="Close"
              onClick={() => setOpenId(null)}
              disabled={busy}
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <form className="mt-2" onSubmit={(event) => void saveNote(event)}>
            <label htmlFor={`${idPrefix}-text`} className="sr-only">
              Sticky note
            </label>
            <textarea
              id={`${idPrefix}-text`}
              className="input bg-surface2/50 min-h-20 resize-y !px-2.5 !py-2 text-sm leading-relaxed"
              rows={3}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
              disabled={busy}
              autoFocus
            />
            {error ? (
              <p
                role="alert"
                className="tint-rose mt-1.5 rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
              >
                {error}
              </p>
            ) : null}
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <button
                type="button"
                className="btn-danger-ghost h-7 w-7 shrink-0 !p-0"
                aria-label="Delete"
                title="Delete sticky note"
                onClick={() => void deleteNote()}
                disabled={busy}
              >
                {deleting ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
              <button
                type="submit"
                className="btn-primary h-7 !gap-1.5 !px-2.5 !py-0 text-xs"
                aria-label="Save note"
                disabled={busy}
              >
                {saving ? (
                  <Spinner className="h-3 w-3" />
                ) : (
                  <Check className="h-3 w-3" strokeWidth={2.25} aria-hidden="true" />
                )}
                Save
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </>,
    document.body,
  );
}
