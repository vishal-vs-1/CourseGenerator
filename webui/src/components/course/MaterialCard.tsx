/* Materials-tab Sources list: search/status filters, compact paginated rows
 * (25 per page for large courses), checkboxes for bulk operations, type icon,
 * one controlled row overflow menu at a time (outside-click/Escape close),
 * quiet ready check icons instead of repeated Done badges, Retry only on failed
 * sources, and hidden completed progress once everything is ready. Adding
 * material lives in the top action bar / AddMaterialModal, not below the list. */

import { Select } from "../Select";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ExternalLink, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";

import type { SourceItem } from "../../types";
import { DropdownPanel } from "../motion";
import {
  ConfirmButton,
  JobBadge,
  ProgressBar,
  SourceKindIcon,
  formatSourceMeta,
} from "../ui";
import type { CourseNotify } from "./useCourseData";
import type { StateFilter } from "./useCourseMaterials";

const PAGE_SIZE = 25;

/** Resolve the public/local link that opens a source. */
function sourceOpenUrl(source: SourceItem): string | null {
  if (source.kind === "web_article") {
    const location = source.location?.trim() ?? "";
    if (/^https?:\/\//i.test(location)) return location;
  }
  return source.file_url ?? null;
}

export interface MaterialCardProps {
  courseId: string;
  /** Retained for backward compatibility; the rendered rows use visibleSources. */
  sources?: SourceItem[];
  visibleSources: SourceItem[];
  totalSources: number;
  doneCount: number;
  deadCount: number;
  sourceQuery: string;
  onSourceQueryChange: (value: string) => void;
  stateFilter: StateFilter;
  onStateFilterChange: (filter: StateFilter) => void;
  onRetryDead: () => void | Promise<void>;
  onRetry: (sourceId: string) => void | Promise<void>;
  onDeleteSource: (sourceId: string) => void | Promise<void>;
  /** Retained for backward compatibility; mutations report through callbacks. */
  onToast?: CourseNotify;
}

/**
 * Render the Materials source list.
 *
 * Args:
 *   props: Filter state, source rows, and retry/delete callbacks.
 */
export function MaterialCard({
  visibleSources,
  totalSources,
  doneCount,
  deadCount,
  sourceQuery,
  onSourceQueryChange,
  stateFilter,
  onStateFilterChange,
  onRetryDead,
  onRetry,
  onDeleteSource,
}: MaterialCardProps) {
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const allReady = totalSources > 0 && doneCount === totalSources;

  // Reset pagination/selection when filters change.
  useEffect(() => {
    setPage(0);
    setSelected(new Set());
    setOpenMenu(null);
  }, [sourceQuery, stateFilter]);

  const pageCount = Math.max(1, Math.ceil(visibleSources.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);

  // Clamp the stored page when sources shrink so Previous moves from the
  // clamped page instead of decrementing a stale out-of-range value.
  useEffect(() => {
    if (page > pageCount - 1) setPage(Math.max(0, pageCount - 1));
  }, [page, pageCount]);

  // Close the open row menu on outside press or Escape; only one menu can be open.
  useEffect(() => {
    if (!openMenu) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpenMenu(null);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const pageRows = useMemo(
    () => visibleSources.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
    [visibleSources, safePage],
  );
  const pageAllSelected =
    pageRows.length > 0 && pageRows.every((source) => selected.has(source.id));

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function togglePage() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (pageAllSelected) pageRows.forEach((source) => next.delete(source.id));
      else pageRows.forEach((source) => next.add(source.id));
      return next;
    });
  }

  async function deleteSelected() {
    const ids = [...selected];
    for (const id of ids) await onDeleteSource(id);
    setSelected(new Set());
  }

  return (
    <section
      id="course-sources"
      className="panel p-4 sm:p-5"
      aria-labelledby="course-sources-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 id="course-sources-title" className="text-ink text-base font-semibold">
            Sources
          </h3>
          <p className="text-muted mt-0.5 text-xs tabular-nums">
            {allReady ? `${totalSources} ready` : `${doneCount} of ${totalSources} ready`}
            {deadCount > 0 ? ` · ${deadCount} failed` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {deadCount > 0 ? (
            <button
              type="button"
              className="btn-quiet text-xs"
              onClick={() => void onRetryDead()}
              aria-label={`Retry ${deadCount} failed source${deadCount === 1 ? "" : "s"}`}
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Retry failed
            </button>
          ) : null}
        </div>
      </div>

      {!allReady && totalSources > 0 ? (
        <div className="mt-3">
          <ProgressBar pct={totalSources ? Math.round((doneCount / totalSources) * 100) : 0} />
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          className="input !h-8 min-w-0 flex-1 basis-48 !py-1 text-xs"
          placeholder="Search materials…"
          value={sourceQuery}
          onChange={(event) => onSourceQueryChange(event.target.value)}
          aria-label="Filter sources"
        />
        <Select
          className="input !h-8 !w-auto !py-1 text-xs"
          value={stateFilter}
          onChange={(event) => onStateFilterChange(event.target.value as StateFilter)}
          aria-label="Filter by status"
        >
          <option value="all">All statuses</option>
          <option value="active">In progress</option>
          <option value="done">Ready</option>
          <option value="dead">Failed</option>
        </Select>
        {selected.size > 0 ? (
          <ConfirmButton
            label={`Delete ${selected.size} selected`}
            confirmLabel="Confirm delete"
            className="btn-danger-ghost !py-1 text-xs"
            onConfirm={deleteSelected}
          />
        ) : null}
      </div>

      {visibleSources.length === 0 ? (
        <p className="text-muted mt-5 text-sm">
          {totalSources === 0
            ? "No materials yet. Use Add material to add videos, PDFs, audio, text, or articles."
            : "No materials match these filters."}
        </p>
      ) : (
        <>
          <div className="mt-3 flex items-center gap-2 border-line border-b pb-2 text-xs text-muted">
            <input
              type="checkbox"
              className="accent-accent h-4 w-4 rounded"
              checked={pageAllSelected}
              onChange={togglePage}
              aria-label="Select all materials on this page"
            />
            <span>
              {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, visibleSources.length)} of{" "}
              {visibleSources.length}
            </span>
          </div>
          <ul className="divide-line divide-y">
            {pageRows.map((source) => {
              const openHref = sourceOpenUrl(source);
              const jobState = source.job?.state;
              const failed = jobState === "dead";
              const ready = jobState === "topics_done";
              const meta = formatSourceMeta(source);
              const menuOpen = openMenu === source.id;
              return (
                <li key={source.id} className="py-2.5">
                  <div className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      className="accent-accent mt-1.5 h-4 w-4 shrink-0 rounded"
                      checked={selected.has(source.id)}
                      onChange={() => toggleSelected(source.id)}
                      aria-label={`Select ${source.title}`}
                    />
                    <SourceKindIcon kind={source.kind} />
                    <div className="min-w-0 flex-1">
                      <p
                        className="text-ink focus-visible:ring-accent truncate rounded text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                        tabIndex={0}
                        title={source.title}
                        aria-label={source.title}
                      >
                        {source.title}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs">
                        {meta ? <span className="text-muted">{meta}</span> : null}
                        {ready ? (
                          <span
                            role="img"
                            aria-label="Ready"
                            title="Ready"
                            className="text-greenink inline-flex items-center"
                          >
                            <Check className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden="true" />
                          </span>
                        ) : source.job ? (
                          <JobBadge state={source.job.state} />
                        ) : null}
                        {source.job && source.job.retry_count > 0 && !failed ? (
                          <span className="text-muted tabular-nums">retried {source.job.retry_count}×</span>
                        ) : null}
                      </div>
                      {failed && source.job?.error ? (
                        <p className="text-roseink mt-1 text-xs break-words">{source.job.error}</p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {failed ? (
                        <button
                          type="button"
                          className="btn-quiet !px-2 !py-1 text-xs"
                          onClick={() => void onRetry(source.id)}
                        >
                          Retry
                        </button>
                      ) : null}
                      {openHref ? (
                        <a
                          href={openHref}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-quiet !p-1"
                          aria-label={`Open ${source.title}`}
                          title="Open"
                        >
                          <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        </a>
                      ) : null}
                      <div
                        className="relative"
                        ref={menuOpen ? menuRef : undefined}
                      >
                        <button
                          type="button"
                          className="btn-quiet !p-1"
                          aria-label={`More actions for ${source.title}`}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          title="More actions"
                          onClick={() =>
                            setOpenMenu((current) => (current === source.id ? null : source.id))
                          }
                        >
                          <MoreHorizontal
                            className="h-4 w-4"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        </button>
                        <DropdownPanel
                          open={menuOpen}
                          role="menu"
                          aria-label={`Actions for ${source.title}`}
                          className="border-line bg-surface absolute right-0 z-20 mt-1 w-36 origin-top-right rounded-lg border p-1 shadow-xl"
                        >
                            {failed ? (
                              <button
                                type="button"
                                role="menuitem"
                                className="hover:bg-hover text-ink flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs"
                                onClick={() => {
                                  setOpenMenu(null);
                                  void onRetry(source.id);
                                }}
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
                              </button>
                            ) : null}
                            <button
                              type="button"
                              role="menuitem"
                              className="hover:bg-hover text-roseink flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs"
                              onClick={() => {
                                setOpenMenu(null);
                                void onDeleteSource(source.id);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                            </button>
                        </DropdownPanel>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {pageCount > 1 ? (
            <div className="mt-3 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                className="btn-quiet text-xs"
                disabled={safePage === 0}
                onClick={() => setPage((value) => Math.max(0, value - 1))}
              >
                Previous
              </button>
              <span className="text-muted tabular-nums">
                Page {safePage + 1} of {pageCount}
              </span>
              <button
                type="button"
                className="btn-quiet text-xs"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
              >
                Next
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
