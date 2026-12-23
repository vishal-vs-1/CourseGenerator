/* Interactive PDF table-of-contents picker (P4-08 UI).
 *
 * Responsibilities:
 * - Inspect an uploaded PDF via `api.inspectPdf` to read its page count and
 *   outline/TOC tree.
 * - Let the learner apply one chapter's computed page range to the PDF form
 *   (`onApplyRange`), or queue several selected chapters as separate sources
 *   through sequential `api.uploadPdf` calls.
 * - Fall back to manual page-range inputs when the PDF has no outline.
 *
 * Boundaries:
 * - No course fetching or navigation; `onApplyRange`, `onQueued`, and
 *   `onToast` let the host page update form state, reload the course, and
 *   announce results. The PDF file itself is only read, never mutated here. */

import { useEffect, useId, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  RefreshCw,
  Upload,
} from "lucide-react";

import { api } from "../../api";
import { ProgressBar, Spinner } from "../ui";
import type { PdfInspectPayload, PdfTocEntry } from "../../types";

/** Props for {@link PdfTocPicker}. */
export interface PdfTocPickerProps {
  /** Course that will own the uploaded PDF source(s). */
  courseId: string;
  /** PDF selected in the parent form; inspected without being stored. */
  file: File;
  /** Apply a page range to the parent form's page fields. */
  onApplyRange: (start: number, end: number) => void | Promise<void>;
  /** Called after at least one chapter upload succeeded. */
  onQueued?: () => void;
  /** Optional transient feedback callback supplied by the host page. */
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
}

interface ChapterFailure {
  index: number;
  title: string;
  start: number;
  end: number;
  message: string;
}

/** Normalize an unknown thrown value into a displayable message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Compute the inclusive 1-based page range for one TOC entry.
 *
 * A chapter runs until the page before the next TOC entry at the same or a
 * shallower level, or through the last page of the PDF when no such sibling
 * exists. The result is clamped so it always covers at least its start page
 * and never exceeds `pageCount`.
 *
 * Args:
 *   toc: Full table-of-contents entries in document order.
 *   index: Index of the chapter within `toc`.
 *   pageCount: Total pages in the PDF.
 *
 * Returns:
 *   `{ start, end }` inclusive page numbers for the chapter.
 */
export function chapterPageRange(
  toc: PdfTocEntry[],
  index: number,
  pageCount: number,
): { start: number; end: number } {
  const entry = toc[index];
  const safePageCount = Math.max(1, pageCount);
  const start = Math.min(safePageCount, Math.max(1, entry.page));
  // Only a same-or-shallower following heading closes this chapter; deeper
  // headings are subsections that still belong to the same page range.
  const next = toc.slice(index + 1).find((candidate) => candidate.level <= entry.level);
  const rawEnd = next ? next.page - 1 : safePageCount;
  const end = Math.min(safePageCount, Math.max(start, rawEnd));
  return { start, end };
}

/**
 * Render the collapsible PDF outline picker with single-range and multi-chapter
 * upload actions.
 *
 * Args:
 *   courseId: Owning course id.
 *   file: Uploaded PDF file to inspect and upload.
 *   onApplyRange: Fill the parent page-range form from a chapter or manual range.
 *   onQueued: Callback fired when one or more chapter uploads succeed.
 *   onToast: Optional toast callback for completion feedback.
 *
 * Returns:
 *   A compact panel with loading, error, empty-TOC, and TOC states.
 */
export function PdfTocPicker({
  courseId,
  file,
  onApplyRange,
  onQueued,
  onToast,
}: PdfTocPickerProps) {
  const baseId = useId();
  const [expanded, setExpanded] = useState(true);
  const [inspectNonce, setInspectNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<PdfInspectPayload | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [applyIndex, setApplyIndex] = useState<number | null>(null);
  const [queue, setQueue] = useState<{
    done: number;
    total: number;
    current: string | null;
  } | null>(null);
  const [failures, setFailures] = useState<ChapterFailure[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resultNote, setResultNote] = useState<string | null>(null);
  const [manualStart, setManualStart] = useState("");
  const [manualEnd, setManualEnd] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualApplying, setManualApplying] = useState(false);

  // Inspect on mount, when the file/course changes, or when Re-inspect is
  // pressed. Cancellation ignores stale responses from a previous file.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setData(null);
    setInspectError(null);
    setSelected(new Set());
    setApplyIndex(null);
    setQueue(null);
    setFailures([]);
    setActionError(null);
    setResultNote(null);
    setManualStart("");
    setManualEnd("");
    setManualError(null);
    setManualApplying(false);

    api
      .inspectPdf(courseId, file)
      .then((payload) => {
        if (cancelled) return;
        setData(payload);
        if (payload.toc.length === 0) {
          setManualStart("1");
          setManualEnd(String(Math.max(1, payload.page_count)));
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setInspectError(messageOf(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [courseId, file, inspectNonce]);

  const minLevel = useMemo(() => {
    if (!data || data.toc.length === 0) return 1;
    return data.toc.reduce((min, entry) => Math.min(min, entry.level), data.toc[0].level);
  }, [data]);

  const totalPages = data ? Math.max(1, data.page_count) : 0;
  const queueBusy = queue !== null;
  const interactionsDisabled = queueBusy || applyIndex !== null || manualApplying;

  function toggleSelected(index: number) {
    if (queueBusy) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function applyChapter(index: number) {
    if (!data || queueBusy || applyIndex !== null || manualApplying) return;
    const range = chapterPageRange(data.toc, index, data.page_count);
    setApplyIndex(index);
    setActionError(null);
    setResultNote(null);
    try {
      await onApplyRange(range.start, range.end);
    } catch (error: unknown) {
      setActionError(messageOf(error));
    } finally {
      setApplyIndex(null);
    }
  }

  async function addSelectedChapters() {
    if (!data || queueBusy || selected.size === 0 || applyIndex !== null || manualApplying) {
      return;
    }
    const indices = [...selected]
      .filter((index) => index >= 0 && index < data.toc.length)
      .sort((a, b) => a - b);
    if (indices.length === 0) return;

    setQueue({ done: 0, total: indices.length, current: data.toc[indices[0]]?.title ?? null });
    setFailures([]);
    setActionError(null);
    setResultNote(null);

    const failed: ChapterFailure[] = [];
    const addedIndices = new Set<number>();
    let addedCount = 0;

    try {
      for (let step = 0; step < indices.length; step += 1) {
        const index = indices[step];
        const entry = data.toc[index];
        const range = chapterPageRange(data.toc, index, data.page_count);
        const title = entry.title.trim() || `Chapter at page ${range.start}`;
        setQueue({ done: step, total: indices.length, current: title });
        try {
          await api.uploadPdf(courseId, file, range.start, range.end);
          addedCount += 1;
          addedIndices.add(index);
        } catch (error: unknown) {
          failed.push({
            index,
            title,
            start: range.start,
            end: range.end,
            message: messageOf(error),
          });
          setFailures([...failed]);
        }
      }
    } catch (error: unknown) {
      setActionError(messageOf(error));
    } finally {
      setQueue(null);
    }

    setFailures([...failed]);
    // Keep only failed chapters selected so a retry does not duplicate sources
    // that were already queued.
    setSelected((prev) => {
      const next = new Set(prev);
      for (const index of addedIndices) next.delete(index);
      return next;
    });

    if (addedCount > 0) {
      const chapterWord = addedCount === 1 ? "chapter" : "chapters";
      const sourceWord = addedCount === 1 ? "source" : "sources";
      const summary =
        failed.length > 0
          ? `Added ${addedCount} ${chapterWord} as separate ${sourceWord}; ${failed.length} failed.`
          : `Added ${addedCount} ${chapterWord} as separate ${sourceWord} — processing queued.`;
      setResultNote(summary);
      onQueued?.();
      onToast?.(summary, failed.length > 0 ? "info" : "success");
    } else if (failed.length > 0) {
      onToast?.(
        `Could not add ${failed.length} chapter${failed.length === 1 ? "" : "s"}.`,
        "error",
      );
    }
  }

  async function applyManualRange(event: FormEvent) {
    event.preventDefault();
    if (!data || manualApplying || queueBusy || applyIndex !== null) return;
    const start = Number(manualStart);
    const end = Number(manualEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      setManualError("Enter whole page numbers.");
      return;
    }
    if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
      setManualError(`Pages must be between 1 and ${totalPages}.`);
      return;
    }
    if (start > end) {
      setManualError("The start page must be on or before the end page.");
      return;
    }
    setManualError(null);
    setManualApplying(true);
    setActionError(null);
    try {
      await onApplyRange(start, end);
    } catch (error: unknown) {
      setManualError(messageOf(error));
    } finally {
      setManualApplying(false);
    }
  }

  return (
    <section className="panel overflow-hidden" aria-label="PDF chapter picker">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={expanded}
          aria-controls={`${baseId}-body`}
          title={expanded ? "Collapse chapter picker" : "Expand chapter picker"}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <FileText
            className="text-muted h-4 w-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="text-ink shrink-0 text-sm font-semibold">PDF chapter picker</span>
          <span className="text-muted min-w-0 truncate text-xs" title={file.name}>
            {file.name}
          </span>
          {expanded ? (
            <ChevronDown
              className="text-muted ml-auto h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <ChevronRight
              className="text-muted ml-auto h-4 w-4 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
        </button>
        <button
          type="button"
          className="btn-ghost !px-2.5 !py-1.5 text-xs"
          disabled={loading || interactionsDisabled}
          title="Read the PDF outline again"
          aria-label="Re-inspect PDF outline"
          onClick={() => setInspectNonce((value) => value + 1)}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          Re-inspect
        </button>
      </div>

      {expanded ? (
        <div id={`${baseId}-body`} className="border-line border-t p-4 sm:p-5">
          {loading ? (
            <p className="text-muted flex items-center gap-2 py-1 text-xs" role="status">
              <Spinner className="h-4 w-4" /> Reading PDF outline…
            </p>
          ) : inspectError ? (
            <div className="space-y-2.5" role="alert">
              <p className="text-roseink text-xs leading-relaxed">{inspectError}</p>
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => setInspectNonce((value) => value + 1)}
              >
                <RefreshCw
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                Try again
              </button>
            </div>
          ) : data ? (
            data.toc.length === 0 ? (
              <div className="space-y-3">
                <p className="text-muted text-xs leading-relaxed">
                  {data.page_count} pages · No table of contents was found in this PDF. Choose a
                  page range manually.
                </p>
                <form onSubmit={applyManualRange} className="flex flex-wrap items-end gap-2.5">
                  <div>
                    <label
                      htmlFor={`${baseId}-manual-start`}
                      className="text-ink block text-xs font-medium"
                    >
                      From page
                    </label>
                    <input
                      id={`${baseId}-manual-start`}
                      type="number"
                      min={1}
                      max={totalPages}
                      className="input mt-1 !w-24 !py-1.5 text-xs"
                      value={manualStart}
                      onChange={(event) => {
                        setManualStart(event.target.value);
                        setManualError(null);
                      }}
                      disabled={manualApplying || queueBusy}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${baseId}-manual-end`}
                      className="text-ink block text-xs font-medium"
                    >
                      To page
                    </label>
                    <input
                      id={`${baseId}-manual-end`}
                      type="number"
                      min={1}
                      max={totalPages}
                      className="input mt-1 !w-24 !py-1.5 text-xs"
                      value={manualEnd}
                      onChange={(event) => {
                        setManualEnd(event.target.value);
                        setManualError(null);
                      }}
                      disabled={manualApplying || queueBusy}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn-primary !py-2 text-xs"
                    disabled={manualApplying || queueBusy || applyIndex !== null}
                  >
                    {manualApplying ? <Spinner className="h-3.5 w-3.5" /> : null}
                    <span>
                      {`Use pages ${manualStart.trim() || "?"}–${manualEnd.trim() || "?"}`}
                    </span>
                  </button>
                </form>
                {manualError ? (
                  <p role="alert" className="text-roseink text-xs leading-relaxed">
                    {manualError}
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-muted text-xs">
                  {data.page_count} page{data.page_count === 1 ? "" : "s"} · {data.toc.length}{" "}
                  outline {data.toc.length === 1 ? "entry" : "entries"}. Use one chapter's page
                  range, or tick several chapters to add them as separate sources.
                </p>

                <ul
                  className="divide-line border-line max-h-72 divide-y overflow-y-auto rounded-lg border"
                  aria-label="PDF table of contents"
                >
                  {data.toc.map((entry, index) => {
                    const range = chapterPageRange(data.toc, index, data.page_count);
                    const depth = Math.max(0, entry.level - minLevel);
                    const title = entry.title.trim() || `Chapter at page ${range.start}`;
                    const checkboxId = `${baseId}-chapter-${index}`;
                    const checked = selected.has(index);
                    const applying = applyIndex === index;
                    return (
                      <li
                        key={`${index}-${entry.level}-${entry.page}-${title}`}
                        className="bg-surface flex flex-wrap items-center gap-x-2 gap-y-1.5 py-2.5 pr-3"
                        // Indent by outline depth to preserve the chapter tree.
                        style={{ paddingLeft: `${0.75 + Math.min(depth, 6) * 1.1}rem` }}
                      >
                        <input
                          id={checkboxId}
                          type="checkbox"
                          className="accent-accent h-4 w-4 shrink-0 rounded disabled:cursor-not-allowed"
                          checked={checked}
                          disabled={interactionsDisabled}
                          onChange={() => toggleSelected(index)}
                          aria-label={`Select ${title}`}
                        />
                        <label
                          htmlFor={checkboxId}
                          className="text-ink min-w-0 flex-1 cursor-pointer text-sm leading-snug"
                        >
                          {title}
                        </label>
                        <span className="chip tint-neutral shrink-0 !py-0 text-[10px] tabular-nums">
                          p. {range.start}
                        </span>
                        <button
                          type="button"
                          className="btn-quiet shrink-0 !px-2 !py-1 text-xs"
                          disabled={interactionsDisabled}
                          onClick={() => void applyChapter(index)}
                          aria-label={`Use pages ${range.start} to ${range.end} for ${title}`}
                        >
                          {applying ? <Spinner className="h-3.5 w-3.5" /> : null}
                          <span>{`Use pages ${range.start}–${range.end}`}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-primary !py-2 text-xs"
                    disabled={selected.size === 0 || interactionsDisabled}
                    onClick={() => void addSelectedChapters()}
                  >
                    {queueBusy ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {`Add ${selected.size} chapter${selected.size === 1 ? "" : "s"} as separate source${selected.size === 1 ? "" : "s"}`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-quiet text-xs"
                    disabled={interactionsDisabled || selected.size === data.toc.length}
                    onClick={() => setSelected(new Set(data.toc.map((_, index) => index)))}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    className="btn-quiet text-xs"
                    disabled={interactionsDisabled || selected.size === 0}
                    onClick={() => setSelected(new Set())}
                  >
                    Clear
                  </button>
                </div>

                {queue !== null ? (
                  <div
                    className="border-line bg-surface2/50 space-y-2 rounded-lg border p-3"
                    role="status"
                    aria-live="polite"
                  >
                    <div className="text-ink2 flex items-center gap-2 text-xs">
                      <Spinner className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        Adding chapter {Math.min(queue.done + 1, queue.total)} of {queue.total}
                        {queue.current ? `: ${queue.current}` : "…"}
                      </span>
                      <span className="text-muted shrink-0 tabular-nums">
                        {queue.done}/{queue.total}
                      </span>
                    </div>
                    <ProgressBar
                      pct={queue.total > 0 ? (queue.done / queue.total) * 100 : 0}
                    />
                  </div>
                ) : null}

                {failures.length > 0 ? (
                  <div className="tint-rose rounded-lg border px-3 py-2.5" role="alert">
                    <p className="text-xs font-semibold">
                      {failures.length} chapter{failures.length === 1 ? "" : "s"} could not be
                      added:
                    </p>
                    <ul className="mt-1.5 space-y-1 text-xs leading-relaxed">
                      {failures.map((failure) => (
                        <li key={`${failure.index}-${failure.start}-${failure.end}`}>
                          {failure.title} (pages {failure.start}–{failure.end}):{" "}
                          {failure.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {resultNote ? (
                  <p role="status" className="text-greenink text-xs leading-relaxed">
                    {resultNote}
                  </p>
                ) : null}

                {actionError ? (
                  <p role="alert" className="text-roseink text-xs leading-relaxed">
                    {actionError}
                  </p>
                ) : null}
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
