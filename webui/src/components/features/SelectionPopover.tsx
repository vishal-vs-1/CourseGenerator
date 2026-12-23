/* Floating selection toolbar for turning selected note text into a highlight,
 * study action, flashcard, copy, or grounded Ask handoff (P4-03 + reader UX).
 *
 * Actions (in order): Highlight (color + optional personal note), Explain,
 * Simplify, Ask, Card, Copy. Explain/Simplify call `api.askCourse` with the
 * selected quote and render the answer (loading/error/citations) inline in an
 * expanded panel; Card opens an inline flashcard form that saves through
 * `api.createCustomFlashcard`; Copy uses the shared clipboard feedback hook;
 * Ask hands the quote to the host's AskDrawer callback and closes.
 *
 * Rendered in a portal and fixed near the selection, clamped to the viewport
 * (and re-measured when panels expand) so it stays usable on mobile. Touch and
 * pointer events stop propagation so the reader's selection handlers do not
 * dismiss the text before a button can be used. */

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  Highlighter,
  Layers,
  MessageCircle,
  Scissors,
  Sparkles,
  X,
} from "lucide-react";

import { api } from "../../api";
import type { AskCitation } from "../../types";
import { useCopyFeedback } from "../clipboard";
import { HIGHLIGHT_COLORS, highlightColorOption } from "../reader/highlightColors";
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
  /** Dismiss the popover without saving. */
  onClose: () => void;
  /** Called after a successful highlight save so the host refreshes lists. */
  onSaved: () => void;
  /** Open the host's grounded Ask drawer with the selected quote. */
  onAsk?: (quote: string) => void;
  /** Optional handler for opening a citation from an Explain/Simplify result. */
  onOpenCitation?: (citation: AskCitation) => void;
  /** Optional transient feedback callback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

/** Inline panel currently expanded under the toolbar. */
type ToolPanel = "explain" | "simplify" | "card" | null;

/** State of the last Explain/Simplify request rendered in the inline panel. */
interface AskToolState {
  kind: "explain" | "simplify";
  status: "loading" | "ready" | "error";
  answer: string;
  citations: AskCitation[];
  grounded: boolean;
  error: string | null;
}

/** Convert an unknown failure into display text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Human label for a citation chip: title plus timestamp or page when present. */
function citationLabel(citation: AskCitation): string {
  if (citation.ts) return `${citation.title} · ${citation.ts}`;
  if (citation.page !== null && citation.page !== undefined) {
    return `${citation.title} · p. ${citation.page}`;
  }
  return citation.title;
}

/**
 * Floating selection toolbar with highlight, study tools, flashcard, copy, and ask.
 *
 * Args:
 *   courseId: Course that owns the highlight/flashcard/answer.
 *   topicId: Topic that owns the highlight/flashcard/answer.
 *   sectionIndex: Section index stored with the highlight.
 *   quote: Selected text; whitespace is trimmed before use.
 *   position: Viewport anchor point for the popover.
 *   onClose: Close handler.
 *   onSaved: Refresh callback after a successful highlight create.
 *   onAsk: Opens the Ask drawer with the quote; Ask is disabled when omitted.
 *   onOpenCitation: Optional callback turning answer citations into buttons.
 *   onToast: Optional toast callback ("Highlight saved", "Flashcard saved").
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
  onAsk,
  onOpenCitation,
  onToast,
}: SelectionPopoverProps) {
  const idPrefix = useId();
  const [color, setColor] = useState<HighlightColorName>("yellow");
  const [note, setNote] = useState("");
  const [savingHighlight, setSavingHighlight] = useState(false);
  const [highlightError, setHighlightError] = useState<string | null>(null);

  const [toolPanel, setToolPanel] = useState<ToolPanel>(null);
  const [askState, setAskState] = useState<AskToolState | null>(null);

  const [cardFront, setCardFront] = useState(quote.trim());
  const [cardBack, setCardBack] = useState("");
  const [cardSaving, setCardSaving] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardSaved, setCardSaved] = useState(false);

  const [copyState, copy] = useCopyFeedback();

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const [measureTick, setMeasureTick] = useState(0);

  const trimmedQuote = quote.trim();
  const askLoading = askState?.status === "loading";
  const busy = savingHighlight || cardSaving || Boolean(askLoading);

  // A new selection (or topic) always starts with fresh toolbar state.
  useEffect(() => {
    setColor("yellow");
    setNote("");
    setHighlightError(null);
    setToolPanel(null);
    setAskState(null);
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
    askState,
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

  async function saveHighlight() {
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
        color,
        note_text: note.trim(),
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

  async function runAskTool(kind: "explain" | "simplify") {
    if (busy || !trimmedQuote) return;
    // Clicking the active tool again collapses its result panel.
    if (toolPanel === kind && askState?.status === "ready") {
      setToolPanel(null);
      setAskState(null);
      return;
    }
    const question =
      kind === "explain"
        ? `Explain this passage simply: "${trimmedQuote}"`
        : `Simplify this passage: "${trimmedQuote}"`;
    setToolPanel(kind);
    setCardSaved(false);
    setAskState({
      kind,
      status: "loading",
      answer: "",
      citations: [],
      grounded: true,
      error: null,
    });
    try {
      const response = await api.askCourse(courseId, { question, topic_id: topicId });
      setAskState({
        kind,
        status: "ready",
        answer: response.answer ?? "",
        citations: response.citations ?? [],
        grounded: response.grounded !== false,
        error: null,
      });
    } catch (err: unknown) {
      setAskState({
        kind,
        status: "error",
        answer: "",
        citations: [],
        grounded: true,
        error: errorMessage(err),
      });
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
    setAskState(null);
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

  const activeHighlightColor = highlightColorOption(color);

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Selection actions"
      className="border-line bg-surface shadow-pop fixed z-[80] max-h-[calc(100vh-1rem)] w-[min(23rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border p-3"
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
          className="btn-quiet h-9 w-9 shrink-0 touch-manipulation items-center justify-center !p-0"
          onClick={onClose}
          aria-label="Close selection toolbar"
          title="Close (Esc)"
        >
          <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div
        className="mt-2.5 flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Highlight color"
      >
        {HIGHLIGHT_COLORS.map((entry) => {
          const selected = color === entry.name;
          return (
            <button
              key={entry.name}
              type="button"
              className={`touch-manipulation flex h-9 w-9 items-center justify-center rounded-full border transition ${
                selected
                  ? "border-accent ring-accentline ring-2"
                  : "border-line hover:border-linestrong"
              }`}
              onClick={() => setColor(entry.name)}
              disabled={busy}
              aria-label={`Highlight color ${entry.label}`}
              aria-pressed={selected}
              title={entry.label}
            >
              <span className={`h-4 w-4 rounded-full ${entry.dot}`} aria-hidden="true" />
            </button>
          );
        })}
        <span className="text-muted ml-auto text-[11px] font-medium">
          {activeHighlightColor.label}
        </span>
      </div>

      <label htmlFor={`${idPrefix}-note`} className="sr-only">
        Personal note
      </label>
      <textarea
        id={`${idPrefix}-note`}
        className="input mt-2.5 min-h-16 text-sm"
        rows={2}
        placeholder="Add a personal note (optional)…"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        disabled={busy}
      />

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
          className="btn-primary min-h-9 touch-manipulation !px-3 !py-1.5 text-xs"
          onClick={() => void saveHighlight()}
          disabled={busy || !trimmedQuote}
          title="Save highlight with the chosen color and optional note"
        >
          {savingHighlight ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <Highlighter className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          Highlight
        </button>
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={() => void runAskTool("explain")}
          disabled={busy || !trimmedQuote}
          aria-pressed={toolPanel === "explain" && askState?.status === "ready"}
          title="Explain this passage simply"
        >
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Explain
        </button>
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={() => void runAskTool("simplify")}
          disabled={busy || !trimmedQuote}
          aria-pressed={toolPanel === "simplify" && askState?.status === "ready"}
          title="Simplify this passage"
        >
          <Scissors className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Simplify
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
        <button
          type="button"
          className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
          onClick={() => copy(trimmedQuote)}
          disabled={busy || !trimmedQuote}
          title="Copy the selected quote to the clipboard"
          aria-live="polite"
        >
          {copyState === "copied" ? (
            <Check className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          {copyState === "copied" ? "Copied ✓" : copyState === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>

      {toolPanel === "explain" || toolPanel === "simplify" ? (
        <div className="border-line bg-surface2/60 mt-2.5 rounded-lg border p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="eyebrow">
              {toolPanel === "explain" ? "Explanation" : "Simplified"}
            </p>
            {askState?.status === "ready" && askState.citations.length > 0 ? (
              <span className="text-muted text-[11px] tabular-nums">
                {askState.citations.length}{" "}
                {askState.citations.length === 1 ? "citation" : "citations"}
              </span>
            ) : null}
          </div>
          {askState?.status === "loading" ? (
            <p className="text-muted mt-1.5 flex items-center gap-2 text-xs" role="status">
              <Spinner className="h-3.5 w-3.5" />
              {toolPanel === "explain" ? "Explaining…" : "Simplifying…"}
            </p>
          ) : askState?.status === "error" ? (
            <p
              role="alert"
              className="tint-rose mt-1.5 rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
            >
              {askState.error}
            </p>
          ) : askState?.status === "ready" ? (
            <>
              <p className="text-ink2 mt-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap">
                {askState.answer}
              </p>
              {!askState.grounded ? (
                <p className="text-amberink mt-1.5 text-[11px] leading-relaxed">
                  Not grounded in this course's sources — treat this as general knowledge.
                </p>
              ) : null}
              {askState.citations.length > 0 ? (
                <ul className="mt-2 flex flex-wrap gap-1" aria-label="Citations">
                  {askState.citations.map((citation, index) => {
                    const label = citationLabel(citation);
                    const chipClass =
                      "chip tint-neutral !py-0 text-[10px] max-w-full truncate";
                    return (
                      <li
                        key={`${citation.source_id}-${citation.segment_id}-${index}`}
                        className="min-w-0 max-w-full"
                      >
                        {onOpenCitation ? (
                          <button
                            type="button"
                            className={`${chipClass} hover:border-accentline`}
                            onClick={() => onOpenCitation(citation)}
                            title={`Open citation: ${label}`}
                          >
                            {label}
                          </button>
                        ) : (
                          <span className={chipClass} title={citation.excerpt || label}>
                            {label}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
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
              className="text-muted block text-[11px] font-medium"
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
              className="text-muted block text-[11px] font-medium"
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
