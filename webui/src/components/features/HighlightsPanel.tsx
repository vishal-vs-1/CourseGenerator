/* Saved highlights and personal annotations list (P4-03).
 *
 * Lists highlights for a course or one topic, allows inline note editing,
 * color changes, deletion with inline confirmation, and handing a quote back
 * to the host to open the grounded "Ask this course" drawer.
 */

import { useEffect, useState } from "react";
import {
  Check,
  Highlighter,
  MessageCircle,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";

import { api } from "../../api";
import type { Highlight } from "../../types";
import { ErrorBanner, Skeleton, Spinner } from "../ui";

type ToastTone = "success" | "info" | "error";

/** Props for {@link HighlightsPanel}. */
export interface HighlightsPanelProps {
  /** Owning course id. */
  courseId: string;
  /** Optional topic scope; omitted lists highlights for the whole course. */
  topicId?: string | null;
  /** Host bump counter that forces a refetch (for example after a new save). */
  refreshKey?: number;
  /** Optional handler to ask the course about a saved quote. */
  onOpenAsk?: (quote: string) => void;
  /** Optional transient feedback callback. */
  onToast?: (message: string, tone?: ToastTone) => void;
}

const HIGHLIGHT_COLORS = [
  { name: "yellow", label: "Yellow", dot: "bg-amberink" },
  { name: "green", label: "Green", dot: "bg-greenink" },
  { name: "blue", label: "Blue", dot: "bg-skyink" },
  { name: "rose", label: "Rose", dot: "bg-roseink" },
] as const;

/** Map a stored color name to its token dot class (unknown colors fall back). */
function colorDot(color: string): string {
  return HIGHLIGHT_COLORS.find((entry) => entry.name === color)?.dot ?? "bg-amberink";
}

/** Convert a thrown value into readable text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Render a backend UTC timestamp as a short local calendar date. */
function formatCreatedAt(value: string): string {
  if (!value) return "";
  // SQLite/backend timestamps are UTC; treat bare ISO strings without an
  // explicit offset as UTC so the displayed date does not drift by zone.
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Saved highlights list with inline editing and color controls.
 *
 * Args:
 *   courseId: Course whose highlights are listed.
 *   topicId: Optional topic filter; when absent all course highlights show.
 *   refreshKey: Changing this value triggers a fresh fetch.
 *   onOpenAsk: Optional callback receiving the quote for an "Ask" action.
 *   onToast: Optional toast callback for save/delete feedback.
 *
 * Returns:
 *   A section with loading skeletons, empty state, error states, and cards.
 */
export function HighlightsPanel({
  courseId,
  topicId,
  refreshKey,
  onOpenAsk,
  onToast,
}: HighlightsPanelProps) {
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNote, setEditNote] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listHighlights(courseId, topicId ?? undefined)
      .then((payload) => {
        if (!cancelled) setHighlights(payload.highlights ?? []);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, topicId, refreshKey, reloadTick]);

  // Reset transient editor state when the scope changes.
  useEffect(() => {
    setEditingId(null);
    setEditNote("");
    setConfirmDeleteId(null);
    setActionError(null);
    setBusyId(null);
  }, [courseId, topicId]);

  function startEdit(highlight: Highlight) {
    setEditingId(highlight.id);
    setEditNote(highlight.note_text ?? "");
    setActionError(null);
    setConfirmDeleteId(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditNote("");
    setActionError(null);
  }

  async function saveEdit(highlightId: string) {
    if (savingEdit) return;
    setSavingEdit(true);
    setActionError(null);
    try {
      const payload = await api.updateHighlight(highlightId, { note_text: editNote.trim() });
      setHighlights((prev) =>
        prev.map((item) => (item.id === highlightId ? payload.highlight : item)),
      );
      setEditingId(null);
      setEditNote("");
      onToast?.("Note saved", "success");
    } catch (err: unknown) {
      setActionError({ id: highlightId, message: errorMessage(err) });
    } finally {
      setSavingEdit(false);
    }
  }

  async function changeColor(highlight: Highlight, color: string) {
    if (busyId || savingEdit || highlight.color === color) return;
    setBusyId(highlight.id);
    setActionError(null);
    try {
      const payload = await api.updateHighlight(highlight.id, { color });
      setHighlights((prev) =>
        prev.map((item) => (item.id === highlight.id ? payload.highlight : item)),
      );
    } catch (err: unknown) {
      setActionError({ id: highlight.id, message: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function deleteHighlight(highlightId: string) {
    if (busyId) return;
    setBusyId(highlightId);
    setActionError(null);
    try {
      await api.deleteHighlight(highlightId);
      setHighlights((prev) => prev.filter((item) => item.id !== highlightId));
      setConfirmDeleteId(null);
      if (editingId === highlightId) {
        setEditingId(null);
        setEditNote("");
      }
      onToast?.("Highlight deleted", "success");
    } catch (err: unknown) {
      setActionError({ id: highlightId, message: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  }

  const showEmpty = !loading && !error && highlights.length === 0;

  return (
    <section className="space-y-3" aria-labelledby="highlights-panel-title">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="eyebrow">Annotations</p>
          <h3
            id="highlights-panel-title"
            className="text-ink flex items-center gap-1.5 text-sm font-semibold"
          >
            <Highlighter
              className="text-accentink h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Saved highlights{!loading && !error ? ` (${highlights.length})` : ""}
          </h3>
        </div>
        <button
          type="button"
          className="btn-quiet shrink-0 !px-2 !py-1 text-xs"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={loading}
          title="Refresh highlights"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      {error ? (
        <div className="space-y-2">
          <ErrorBanner message={error} />
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => setReloadTick((tick) => tick + 1)}
          >
            Retry
          </button>
        </div>
      ) : null}

      {loading && highlights.length === 0 ? (
        <div className="space-y-2" aria-hidden="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : null}

      {showEmpty ? (
        <div className="border-line bg-surface rounded-xl border border-dashed px-4 py-6 text-center">
          <Highlighter
            className="text-faint mx-auto h-5 w-5"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <p className="text-muted mt-2 text-sm">No highlights yet</p>
          <p className="text-faint mt-1 text-xs leading-relaxed">
            Select text in the note to highlight or add a personal note.
          </p>
        </div>
      ) : null}

      {highlights.length > 0 ? (
        <ul className="space-y-2.5">
          {highlights.map((highlight) => {
            const busy = busyId === highlight.id;
            const isEditing = editingId === highlight.id;
            const cardError = actionError?.id === highlight.id ? actionError.message : null;
            return (
              <li
                key={highlight.id}
                className="border-line bg-surface rounded-xl border p-3"
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${colorDot(highlight.color)}`}
                    aria-hidden="true"
                    title={highlight.color}
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <blockquote className="border-accentline text-ink0 border-l-2 pl-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
                      {highlight.quote}
                    </blockquote>

                    {isEditing ? (
                      <div className="space-y-2">
                        <label
                          htmlFor={`highlight-note-${highlight.id}`}
                          className="text-muted block text-[11px] font-medium"
                        >
                          Personal note
                        </label>
                        <textarea
                          id={`highlight-note-${highlight.id}`}
                          className="input min-h-20 text-sm"
                          value={editNote}
                          onChange={(event) => setEditNote(event.target.value)}
                          placeholder="Add a personal note…"
                          disabled={savingEdit}
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="btn-primary !px-3 !py-1.5 text-xs"
                            onClick={() => void saveEdit(highlight.id)}
                            disabled={savingEdit}
                          >
                            {savingEdit ? (
                              <Spinner className="h-3.5 w-3.5" />
                            ) : (
                              <Check
                                className="h-3.5 w-3.5"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            )}
                            {savingEdit ? "Saving…" : "Save"}
                          </button>
                          <button
                            type="button"
                            className="btn-quiet !px-2 !py-1.5 text-xs"
                            onClick={cancelEdit}
                            disabled={savingEdit}
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : highlight.note_text?.trim() ? (
                      <p className="border-line bg-surface2 text-ink2 rounded-lg border px-2.5 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap">
                        {highlight.note_text}
                      </p>
                    ) : null}

                    {cardError ? (
                      <p
                        role="alert"
                        className="tint-rose rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words"
                      >
                        {cardError}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                      <div
                        className="flex items-center gap-1"
                        role="group"
                        aria-label="Highlight color"
                      >
                        {HIGHLIGHT_COLORS.map((color) => (
                          <button
                            key={color.name}
                            type="button"
                            className={`border-line flex h-5 w-5 items-center justify-center rounded-full border transition ${
                              highlight.color === color.name
                                ? "border-accent ring-accentline ring-2"
                                : "hover:border-linestrong"
                            }`}
                            onClick={() => void changeColor(highlight, color.name)}
                            disabled={busy || savingEdit}
                            aria-label={`Set highlight color to ${color.label}`}
                            aria-pressed={highlight.color === color.name}
                            title={color.label}
                          >
                            <span className={`h-3 w-3 rounded-full ${color.dot}`} />
                          </button>
                        ))}
                      </div>

                      <time
                        dateTime={highlight.created_at}
                        className="text-faint text-[11px]"
                      >
                        {formatCreatedAt(highlight.created_at)}
                      </time>

                      <div className="ml-auto flex flex-wrap items-center gap-1">
                        {onOpenAsk ? (
                          <button
                            type="button"
                            className="btn-quiet !px-2 !py-1 text-xs"
                            onClick={() => onOpenAsk(highlight.quote)}
                            title="Ask the course about this quote"
                          >
                            <MessageCircle
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            Ask about this quote
                          </button>
                        ) : null}
                        {!isEditing ? (
                          <button
                            type="button"
                            className="btn-quiet !px-2 !py-1 text-xs"
                            onClick={() => startEdit(highlight)}
                            disabled={busy}
                          >
                            <Pencil
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            {highlight.note_text?.trim() ? "Edit note" : "Add note"}
                          </button>
                        ) : null}
                        {confirmDeleteId === highlight.id ? (
                          <>
                            <button
                              type="button"
                              className="btn-danger-ghost"
                              onClick={() => void deleteHighlight(highlight.id)}
                              disabled={busy}
                            >
                              {busy ? <Spinner className="h-3 w-3" /> : null}
                              Confirm delete
                            </button>
                            <button
                              type="button"
                              className="btn-quiet !px-2 !py-1 text-xs"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={busy}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn-danger-ghost"
                            onClick={() => {
                              setConfirmDeleteId(highlight.id);
                              setActionError(null);
                            }}
                            disabled={busy || savingEdit}
                            title="Delete this highlight"
                          >
                            <Trash2
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export default HighlightsPanel;
