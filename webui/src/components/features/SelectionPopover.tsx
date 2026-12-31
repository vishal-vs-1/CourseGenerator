/* Floating selection toolbar for turning selected note text into a highlight,
 * sticky note, flashcard, or grounded Ask handoff (P4-03 + reader UX).
 *
 * Clicking any color swatch applies a highlight immediately (no separate
 * Highlight button); the transparent slashed swatch erases overlapping
 * highlights over the selected range. Note opens a sticky-note form saved
 * separately via `api.createStickyNote`; Ask hands the quote to the host's
 * AskDrawer callback and closes; Card opens an inline flashcard form that
 * saves through `api.createCustomFlashcard`.
 *
 * Rendered in a portal and fixed near the selection, clamped to the viewport
 * (and re-measured when panels expand) so it stays usable on mobile. Touch and
 * pointer events stop propagation so the reader's selection handlers do not
 * dismiss the text before a button can be used. */

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Highlighter, Layers, MessageCircle, StickyNote, X } from "lucide-react";

import { api } from "../../api";
import { HIGHLIGHT_COLORS } from "../reader/highlightColors";
import type { HighlightColorName } from "../reader/highlightColors";
import { Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

/** Props for {@link SelectionPopover}. */
export interface SelectionPopoverProps {
  /** Owning course id. */
  courseId: string;
  /** Topic the highlight/flashcard/answer belongs to. */
  topicId: string;
  /** Zero-based note section index the selection came from. */
  sectionIndex: number;
  /** Selected text to save as the quote. */
  quote: string;
  /** Viewport coordinates (clientX/clientY) where the selection ended. */
  position: { x: number; y: number };
  /** Saved highlights whose rendered ranges intersect the selection. */
  highlightIds?: readonly string[];
  /** Dismiss the popover without saving. */
  onClose: () => void;
  /** Called after a successful highlight or sticky-note save so the host refreshes. */
  onSaved: () => void;
  /** Open the host's grounded Ask drawer with the selected quote. */
  onAsk?: (quote: string) => void;
  /** Optional transient feedback callback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

/** Inline panel currently expanded under the toolbar. */
type ToolPanel = "note" | "card" | null;

/** Convert an unknown failure into display text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Floating selection toolbar with color-swatch highlights, sticky note, Ask,
 * and flashcard.
 *
 * Args:
 *   courseId: Course that owns the highlight/flashcard/answer.
 *   topicId: Topic that owns the highlight/flashcard/answer.
 *   sectionIndex: Section index stored with the highlight.
 *   quote: Selected text; whitespace is trimmed before use.
 *   position: Viewport anchor point for the popover.
 *   highlightIds: Saved highlights whose rendered ranges intersect the selection.
 *   onClose: Close handler.
 *   onSaved: Refresh callback after a successful highlight or sticky-note create.
 *   onAsk: Opens the Ask drawer with the quote; Ask is disabled when omitted.
 *   onToast: Optional toast callback ("Highlight saved", "Sticky note added", "Flashcard saved").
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
  highlightIds,
  onClose,
  onSaved,
  onAsk,
  onToast,
}: SelectionPopoverProps) {
  const idPrefix = useId();
  const [savingHighlight, setSavingHighlight] = useState(false);
  const [highlightError, setHighlightError] = useState<string | null>(null);

  const [toolPanel, setToolPanel] = useState<ToolPanel>(null);
  const [stickyNoteText, setStickyNoteText] = useState("");
  const [savingStickyNote, setSavingStickyNote] = useState(false);
  const [stickyNoteError, setStickyNoteError] = useState<string | null>(null);

  const [cardFront, setCardFront] = useState(quote.trim());
  const [cardBack, setCardBack] = useState("");
  const [cardSaving, setCardSaving] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardSaved, setCardSaved] = useState(false);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const [measureTick, setMeasureTick] = useState(0);

  const trimmedQuote = quote.trim();
  const busy = savingHighlight || savingStickyNote || cardSaving;

  // A new selection (or topic) always starts with fresh toolbar state.
  useEffect(() => {
    setHighlightError(null);
    setToolPanel(null);
    setStickyNoteText("");
    setStickyNoteError(null);
    setCardFront(quote.trim());
    setCardBack("");
    setCardError(null);
    setCardSaved(false);
  }, [quote, topicId]);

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
    const width = rect.width || Math.min(352, viewportWidth - margin * 2);
    const height = rect.height || 240;

    let left = position.x - width / 2;
    left = Math.min(Math.max(margin, left), Math.max(margin, viewportWidth - width - margin));

    let top = position.y + 12;
    if (top + height > viewportHeight - margin) {
      top = position.y - height - 12;
    }
    top = Math.min(Math.max(margin, top), Math.max(margin, viewportHeight - height - margin));

    setCoords({ left, top });
  }, [
    position.x,
    position.y,
    highlightError,
    savingHighlight,
    toolPanel,
    stickyNoteError,
    savingStickyNote,
    cardError,
    cardSaved,
    cardSaving,
    measureTick,
  ]);

  // Escape dismisses the popover (and unmounting resets all inline panels).
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  async function saveHighlight(chosenColor: HighlightColorName) {
    if (busy) return;
    if (!trimmedQuote) {
      setHighlightError("Select some text before saving a highlight.");
      return;
    }
    setSavingHighlight(true);
    setHighlightError(null);
    try {
      await api.createHighlight(courseId, {
        topic_id: topicId,
        quote: trimmedQuote,
        section_index: sectionIndex,
        color: chosenColor,
      });
      onToast?.("Highlight saved", "success");
      onSaved();
      onClose();
    } catch (err: unknown) {
      setHighlightError(errorMessage(err));
    } finally {
      setSavingHighlight(false);
    }
  }

  async function removeHighlight() {
    if (busy) return;
    if (!trimmedQuote) {
      setHighlightError("Select some text before removing a highlight.");
      return;
    }
    setSavingHighlight(true);
    setHighlightError(null);
    try {
      const result = await api.removeHighlight(courseId, {
        topic_id: topicId,
        quote: trimmedQuote,
        section_index: sectionIndex,
        ...(highlightIds !== undefined ? { highlight_ids: [...highlightIds] } : {}),
      });
      onToast?.(
        result.removed > 0 ? "Highlight removed" : "No highlight to remove",
        result.removed > 0 ? "success" : "info",
      );
      onSaved();
      onClose();
    } catch (err: unknown) {
      setHighlightError(errorMessage(err));
    } finally {
      setSavingHighlight(false);
    }
  }

  function toggleNotePanel() {
    if (busy) return;
    if (toolPanel === "note") {
      setToolPanel(null);
      setStickyNoteError(null);
      return;
    }
    setToolPanel("note");
    setStickyNoteText("");
    setStickyNoteError(null);
  }

  async function saveStickyNote() {
    if (busy) return;
    if (!trimmedQuote) {
      setStickyNoteError("Select some text before adding a note.");
      return;
    }
    const text = stickyNoteText.trim();
    if (!text) {
      setStickyNoteError("Add a note before saving.");
      return;
    }
    setSavingStickyNote(true);
    setStickyNoteError(null);
    try {
      await api.createStickyNote(courseId, {
        topic_id: topicId,
        quote: trimmedQuote,
        section_index: sectionIndex,
        note_text: text,
      });
      onToast?.("Sticky note added", "success");
      onSaved();
      onClose();
    } catch (err: unknown) {
      setStickyNoteError(errorMessage(err));
    } finally {
      setSavingStickyNote(false);
    }
  }

  function toggleCardPanel() {
    if (busy) return;
    if (toolPanel === "card") {
      setToolPanel(null);
      setCardError(null);
      setCardSaved(false);
      return;
    }
    setToolPanel("card");
    setCardFront(trimmedQuote);
    setCardBack("");
    setCardError(null);
    setCardSaved(false);
  }

  async function saveCard() {
    if (busy) return;
    const front = cardFront.trim();
    if (!front) {
      setCardError("Add a front for the flashcard before saving.");
      return;
    }
    setCardSaving(true);
    setCardError(null);
    try {
      await api.createCustomFlashcard(courseId, {
        front,
        back: cardBack.trim(),
        topic_id: topicId,
      });
      // Keep the confirmation visible and reset inputs for another card.
      setCardSaved(true);
      setCardFront(trimmedQuote);
      setCardBack("");
      onToast?.("Flashcard saved", "success");
    } catch (err: unknown) {
      setCardError(errorMessage(err));
    } finally {
      setCardSaving(false);
    }
  }

  function handleAsk() {
    if (busy || !onAsk) return;
    onAsk(trimmedQuote);
    onClose();
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Selection actions"
      className="border-line bg-surface shadow-pop fixed z-[80] max-h-[calc(100dvh-1rem)] w-[min(23rem,calc(100vw-1rem))] touch-manipulation overflow-y-auto overscroll-contain rounded-xl border p-3"
      style={{
        left: coords?.left ?? position.x,
        top: coords?.top ?? position.y,
        visibility: coords ? "visible" : "hidden",
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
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
          className="btn-quiet h-10 w-10 shrink-0 touch-manipulation items-center justify-center !p-0 sm:h-9 sm:w-9"
          onClick={onClose}
          aria-label="Close selection toolbar"
          title="Close"
        >
          <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div
        className="mt-2.5 flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Highlight color"
      >
        {HIGHLIGHT_COLORS.map((entry) => (
          <button
            key={entry.name}
            type="button"
            className="bg-surface border-line hover:border-linestrong flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 sm:w-9"
            onClick={() => void saveHighlight(entry.name)}
            disabled={busy || !trimmedQuote}
            aria-label={`Highlight ${entry.label}`}
            title={`Highlight ${entry.label}`}
          >
            <span className={`h-4 w-4 rounded-full ${entry.dot}`} aria-hidden="true" />
          </button>
        ))}
        <button
          type="button"
          className="bg-surface border-line hover:border-linestrong flex h-10 w-10 touch-manipulation items-center justify-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-45 sm:h-9 sm:w-9"
          onClick={() => void removeHighlight()}
          disabled={busy || !trimmedQuote}
          aria-label="Remove highlight"
          title="Remove highlight"
        >
          <span
            className="border-linestrong relative h-4 w-4 overflow-hidden rounded-full border bg-transparent"
            aria-hidden="true"
          >
            <span className="bg-roseink absolute top-1/2 left-0 h-0.5 w-full -translate-y-1/2 rotate-45" />
          </span>
        </button>
        <span className="text-muted ml-auto inline-flex items-center gap-1 text-xs font-medium">
          {savingHighlight ? (
            <>
              <Spinner className="h-3 w-3" /> Saving…
            </>
          ) : (
            <>
              <Highlighter className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Highlight
            </>
          )}
        </span>
      </div>

      {highlightError ? (
        <p
          role="alert"
          className="tint-rose mt-2 rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
        >
          {highlightError}
        </p>
      ) : null}

      <div
        className="mt-2.5 flex flex-wrap items-center gap-1.5"
        role="toolbar"
        aria-label="Selection actions"
      >
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={toggleNotePanel}
          disabled={busy || !trimmedQuote}
          aria-pressed={toolPanel === "note"}
          title="Add a sticky note to this passage"
        >
          <StickyNote className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Note
        </button>
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={handleAsk}
          disabled={busy || !trimmedQuote || !onAsk}
          title={onAsk ? "Ask this course about the selected passage" : "Ask is unavailable"}
        >
          <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Ask
        </button>
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={toggleCardPanel}
          disabled={busy || !trimmedQuote}
          aria-pressed={toolPanel === "card"}
          title="Create a flashcard from this passage"
        >
          <Layers className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Card
        </button>
      </div>

      {toolPanel === "note" ? (
        <form
          className="border-amberline bg-amberbg mt-2.5 space-y-2 rounded-lg border p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void saveStickyNote();
          }}
        >
          <p className="eyebrow">New sticky note</p>
          <label htmlFor={`${idPrefix}-sticky-note`} className="sr-only">
            Sticky note
          </label>
          <textarea
            id={`${idPrefix}-sticky-note`}
            className="input min-h-20 text-sm"
            rows={3}
            placeholder="Write a note for this passage…"
            value={stickyNoteText}
            onChange={(event) => {
              setStickyNoteText(event.target.value);
              setStickyNoteError(null);
            }}
            disabled={busy}
            autoFocus
          />
          {stickyNoteError ? (
            <p
              role="alert"
              className="tint-rose rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
            >
              {stickyNoteError}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              className="btn-quiet min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
              onClick={() => {
                setToolPanel(null);
                setStickyNoteError(null);
              }}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary min-h-9 touch-manipulation !px-3 !py-1.5 text-xs"
              disabled={busy}
            >
              {savingStickyNote ? <Spinner className="h-3.5 w-3.5" /> : null}
              Save note
            </button>
          </div>
        </form>
      ) : null}

      {toolPanel === "card" ? (
        <form
          className="border-line bg-surface2/60 mt-2.5 space-y-2 rounded-lg border p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void saveCard();
          }}
        >
          <p className="eyebrow">New flashcard</p>
          {cardSaved ? (
            <p
              role="status"
              className="tint-green rounded-md border px-2.5 py-1.5 text-xs"
            >
              Flashcard saved ✓
            </p>
          ) : null}
          <div>
            <label
              htmlFor={`${idPrefix}-card-front`}
              className="text-muted block text-xs font-medium"
            >
              Front
            </label>
            <textarea
              id={`${idPrefix}-card-front`}
              className="input mt-1 min-h-14 text-xs"
              rows={2}
              value={cardFront}
              onChange={(event) => {
                setCardFront(event.target.value);
                setCardError(null);
                setCardSaved(false);
              }}
              disabled={busy}
            />
          </div>
          <div>
            <label
              htmlFor={`${idPrefix}-card-back`}
              className="text-muted block text-xs font-medium"
            >
              Back
            </label>
            <textarea
              id={`${idPrefix}-card-back`}
              className="input mt-1 min-h-16 text-xs"
              rows={3}
              placeholder="Answer or explanation…"
              value={cardBack}
              onChange={(event) => {
                setCardBack(event.target.value);
                setCardError(null);
                setCardSaved(false);
              }}
              disabled={busy}
            />
          </div>
          {cardError ? (
            <p
              role="alert"
              className="tint-rose rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
            >
              {cardError}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              className="btn-quiet min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
              onClick={() => {
                setToolPanel(null);
                setCardError(null);
                setCardSaved(false);
              }}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary min-h-9 touch-manipulation !px-3 !py-1.5 text-xs"
              disabled={busy}
            >
              {cardSaving ? <Spinner className="h-3.5 w-3.5" /> : null}
              Save card
            </button>
          </div>
        </form>
      ) : null}
    </div>,
    document.body,
  );
}

export default SelectionPopover;
