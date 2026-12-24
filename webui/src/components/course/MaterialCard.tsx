/* Course Materials-tab "Material" card: add-material tabs for YouTube/playlists,
 * PDF books with an optional page range (plus the interactive TOC picker when
 * a PDF is selected), and local video files with optional VTT captions, plus
 * the collapsible (open by default) source list shown above add forms with
 * search/state filters, progress bar, retry/delete actions, and source links
 * for every source kind (including audio, Markdown/text uploads, and web
 * articles). Controlled and
 * presentational: CoursePage owns form state, refs, filtering, and API calls
 * through the useCourseMaterials hook. */

import type { FormEvent, RefObject } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";

import type { SourceItem } from "../../types";
import { PdfTocPicker } from "../features/PdfTocPicker";
import {
  ConfirmButton,
  JobBadge,
  ProgressBar,
  SourceKindIcon,
  Spinner,
  formatSourceMeta,
} from "../ui";
import type { CourseNotify } from "./useCourseData";
import type { AddTab, StateFilter } from "./useCourseMaterials";

/** Resolve the link that opens a source: web articles use their public URL,
 * local/audio/text (and other downloaded kinds) use the backend file URL. */
function sourceOpenUrl(source: SourceItem): { href: string; external: boolean } | null {
  if (source.kind === "web_article") {
    const location = source.location?.trim() ?? "";
    if (/^https?:\/\//i.test(location)) return { href: location, external: true };
  }
  if (source.file_url) return { href: source.file_url, external: false };
  return null;
}

export interface MaterialCardProps {
  courseId: string;
  /** All course sources (drives the empty-state check and counts). */
  sources: SourceItem[];
  /** Sources visible after search/state filtering and sorting. */
  visibleSources: SourceItem[];
  totalSources: number;
  doneCount: number;
  deadCount: number;
  addTab: AddTab;
  onAddTabChange: (tab: AddTab) => void;
  url: string;
  onUrlChange: (value: string) => void;
  pdfFile: File | null;
  onPdfFileChange: (file: File | null) => void;
  pdfInputRef: RefObject<HTMLInputElement | null>;
  pdfPageStart: string;
  onPdfPageStartChange: (value: string) => void;
  pdfPageEnd: string;
  onPdfPageEndChange: (value: string) => void;
  videoFile: File | null;
  onVideoFileChange: (file: File | null) => void;
  captionsFile: File | null;
  onCaptionsFileChange: (file: File | null) => void;
  videoInputRef: RefObject<HTMLInputElement | null>;
  captionsInputRef: RefObject<HTMLInputElement | null>;
  /** True while a source add/upload request is in flight. */
  busy: boolean;
  onYouTubeSubmit: (event: FormEvent) => void | Promise<void>;
  onPdfSubmit: (event: FormEvent) => void | Promise<void>;
  onVideoSubmit: (event: FormEvent) => void | Promise<void>;
  sourceQuery: string;
  onSourceQueryChange: (value: string) => void;
  stateFilter: StateFilter;
  onStateFilterChange: (filter: StateFilter) => void;
  onRetryDead: () => void | Promise<void>;
  onRetry: (sourceId: string) => void | Promise<void>;
  onDeleteSource: (sourceId: string) => void | Promise<void>;
  /** Refresh course data after the TOC picker queues chapter sources. */
  onPdfQueued: () => void | Promise<void>;
  /** Toast sink for TOC picker feedback. */
  onToast: CourseNotify;
}

/**
 * Render the Material settings card with add forms and the source list.
 *
 * Args:
 *   All props mirror the Material form state, source filter state, and
 *   callbacks owned by CoursePage/useCourseMaterials (see MaterialCardProps).
 *
 * Returns:
 *   The Material `<section>` panel.
 */
export function MaterialCard({
  courseId,
  sources,
  visibleSources,
  totalSources,
  doneCount,
  deadCount,
  addTab,
  onAddTabChange,
  url,
  onUrlChange,
  pdfFile,
  onPdfFileChange,
  pdfInputRef,
  pdfPageStart,
  onPdfPageStartChange,
  pdfPageEnd,
  onPdfPageEndChange,
  videoFile,
  onVideoFileChange,
  captionsFile,
  onCaptionsFileChange,
  videoInputRef,
  captionsInputRef,
  busy,
  onYouTubeSubmit,
  onPdfSubmit,
  onVideoSubmit,
  sourceQuery,
  onSourceQueryChange,
  stateFilter,
  onStateFilterChange,
  onRetryDead,
  onRetry,
  onDeleteSource,
  onPdfQueued,
  onToast,
}: MaterialCardProps) {
  return (
    <div className="space-y-5">
      <details
        open
        id="course-sources"
        className="sources-panel panel p-5 sm:p-6"
        aria-labelledby="course-sources-title"
      >
        <summary className="sources-toggle flex cursor-pointer list-none flex-wrap items-start justify-between gap-2">
          <span className="min-w-0">
            <span id="course-sources-title" className="text-ink block text-base font-semibold">
              Sources
            </span>
            <span className="text-muted mt-1 block text-xs">
              Every video, PDF, audio, text, or article with its processing stage. Search, retry,
              or remove below.
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <span className="chip tint-neutral">
              {doneCount}/{totalSources} processed
            </span>
            {deadCount > 0 ? <span className="chip tint-rose">{deadCount} failed</span> : null}
            <ChevronDown
              className="sources-chevron text-muted h-4 w-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        </summary>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            className="input !w-52 !py-1.5 text-xs"
            placeholder="Filter sources…"
            value={sourceQuery}
            onChange={(e) => onSourceQueryChange(e.target.value)}
            aria-label="Filter sources"
          />
          <select
            value={stateFilter}
            onChange={(e) => onStateFilterChange(e.target.value as StateFilter)}
            className="input !w-auto !py-1.5 text-xs"
            aria-label="Filter by state"
          >
            <option value="all">All states</option>
            <option value="active">In progress</option>
            <option value="done">Done</option>
            <option value="dead">Failed</option>
          </select>
          {deadCount > 0 ? (
            <button
              type="button"
              className="btn-ghost !px-3 !py-1.5 text-xs"
              onClick={() => void onRetryDead()}
              title="Re-queue only the failed (dead) sources in this course"
            >
              Retry {deadCount} failed source{deadCount === 1 ? "" : "s"}
            </button>
          ) : null}
        </div>
        <div className="mt-3">
          <ProgressBar pct={totalSources ? (doneCount / totalSources) * 100 : 0} />
        </div>
        {sources.length === 0 ? (
          <p className="text-muted mt-4 text-sm">
            No sources yet — add a YouTube link, upload a PDF or video, or add audio, text, or a
            web article above.
          </p>
        ) : visibleSources.length === 0 ? (
          <p className="text-muted mt-4 text-sm">
            No sources match “{sourceQuery.trim()}”
            {stateFilter !== "all" ? ` with state “${stateFilter}”` : ""}.
          </p>
        ) : (
          <ul className="divide-line mt-2 divide-y">
            {visibleSources.map((source) => {
              const openTarget = sourceOpenUrl(source);
              const openTitle = openTarget
                ? openTarget.external
                  ? `Open original article in a new tab: ${source.title}`
                  : `Open downloaded source in a new tab: ${source.title}`
                : "";
              return (
                <li key={source.id} className="flex flex-wrap items-center gap-3 py-3">
                  <SourceKindIcon kind={source.kind} />
                  <div className="min-w-0 flex-1">
                    <p className="text-ink truncate text-sm font-medium" title={source.title}>
                      {openTarget ? (
                        <a
                          href={openTarget.href}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:text-accentink hover:underline"
                          title={openTitle}
                        >
                          {source.title}
                        </a>
                      ) : (
                        source.title
                      )}
                    </p>
                    <p className="text-muted mt-0.5 text-xs">
                      {formatSourceMeta(source)}
                      {source.job && source.job.retry_count > 0
                        ? ` · retried ${source.job.retry_count}×`
                        : ""}
                    </p>
                    {source.job?.error && source.job.state === "dead" ? (
                      <p className="text-roseink mt-1 line-clamp-2 text-xs">
                        {source.job.error}
                      </p>
                    ) : null}
                  </div>
                  {source.job ? (
                    <JobBadge state={source.job.state} />
                  ) : (
                    <span className="chip tint-neutral">no job</span>
                  )}
                  {source.job?.state === "dead" ? (
                    <button
                      type="button"
                      className="btn-danger-ghost"
                      onClick={() => void onRetry(source.id)}
                    >
                      Retry
                    </button>
                  ) : null}
                  {openTarget ? (
                    <a
                      href={openTarget.href}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accentink inline-flex items-center gap-1 text-xs font-medium hover:underline"
                      title={openTitle}
                    >
                      Open
                      <ExternalLink
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </a>
                  ) : null}
                  <ConfirmButton
                    label="Delete"
                    confirmLabel="Confirm delete"
                    title={`Delete “${source.title}” (download, segments and jobs go; notes and quiz stay)`}
                    onConfirm={() => onDeleteSource(source.id)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </details>
      <section className="panel overflow-hidden">
        <div className="p-5 pb-0 sm:px-6">
          <h3 className="text-ink mt-1 text-base font-semibold">
            Add videos, PDF pages, audio, text, or articles
          </h3>
          <p className="text-muted mt-1 text-xs">
            Playlists open a selection page — nothing downloads by default. PDF page ranges let you
            ingest just one chapter or section; audio, Markdown/text uploads, and web articles are
            available in the forms below.
          </p>
        </div>
        <div className="p-5 sm:px-6">
          <div
            className="border-line bg-surface2/50 flex gap-1 rounded-lg border p-1"
            role="tablist"
            aria-label="Add content"
          >
            {(
              [
                ["youtube", "YouTube / playlist"],
                ["pdf", "PDF book / pages"],
                ["video", "Video file"],
              ] as [AddTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={addTab === key}
                onClick={() => onAddTabChange(key)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  addTab === key
                    ? "bg-surface text-ink shadow-sm"
                    : "text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-4">
            {addTab === "youtube" && (
              <form onSubmit={onYouTubeSubmit} className="flex flex-col gap-2.5 sm:flex-row">
                <input
                  className="input flex-1"
                  type="url"
                  required
                  placeholder="https://youtube.com/watch?v=… or a playlist URL"
                  value={url}
                  onChange={(e) => onUrlChange(e.target.value)}
                  aria-label="YouTube URL"
                />
                <button type="submit" className="btn-primary shrink-0" disabled={busy || !url.trim()}>
                  {busy ? <Spinner className="h-4 w-4" /> : null} Add video
                </button>
              </form>
            )}
            {addTab === "pdf" && (
              <>
                <form onSubmit={onPdfSubmit} className="space-y-3">
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <label className="input hover:border-accentline flex-1 cursor-pointer">
                      {pdfFile ? pdfFile.name : "Choose a PDF book…"}
                      <input
                        ref={pdfInputRef}
                        type="file"
                        accept="application/pdf"
                        className="hidden"
                        onChange={(e) => onPdfFileChange(e.target.files?.[0] ?? null)}
                        aria-label="PDF file"
                      />
                    </label>
                    <input
                      type="number"
                      min={1}
                      className="input !w-28"
                      placeholder="From page"
                      value={pdfPageStart}
                      onChange={(e) => onPdfPageStartChange(e.target.value)}
                      aria-label="Starting page (optional)"
                    />
                    <input
                      type="number"
                      min={1}
                      className="input !w-28"
                      placeholder="To page"
                      value={pdfPageEnd}
                      onChange={(e) => onPdfPageEndChange(e.target.value)}
                      aria-label="Ending page (optional)"
                    />
                    <button
                      type="submit"
                      className="btn-primary shrink-0"
                      disabled={busy || !pdfFile}
                    >
                      {busy ? <Spinner className="h-4 w-4" /> : null} Upload PDF
                    </button>
                  </div>
                  <p className="text-muted text-xs">
                    Leave the page fields blank for the whole book. Pick a chapter below to fill
                    the page range, or queue chapters as separate sources.
                  </p>
                </form>
                {pdfFile ? (
                  <div className="mt-4">
                    <PdfTocPicker
                      courseId={courseId}
                      file={pdfFile}
                      onApplyRange={(start, end) => {
                        onPdfPageStartChange(String(start));
                        onPdfPageEndChange(String(end));
                      }}
                      onQueued={() => void onPdfQueued()}
                      onToast={onToast}
                    />
                  </div>
                ) : null}
              </>
            )}
            {addTab === "video" && (
              <form onSubmit={onVideoSubmit} className="space-y-3">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <label className="input hover:border-accentline flex-1 cursor-pointer">
                    {videoFile ? videoFile.name : "Choose a video file…"}
                    <input
                      ref={videoInputRef}
                      type="file"
                      accept="video/*"
                      className="hidden"
                      onChange={(e) => onVideoFileChange(e.target.files?.[0] ?? null)}
                      aria-label="Video file"
                    />
                  </label>
                  <label className="input hover:border-accentline flex-1 cursor-pointer">
                    {captionsFile ? captionsFile.name : "Captions (.vtt, optional)…"}
                    <input
                      ref={captionsInputRef}
                      type="file"
                      accept=".vtt,text/vtt"
                      className="hidden"
                      onChange={(e) => onCaptionsFileChange(e.target.files?.[0] ?? null)}
                      aria-label="Caption file"
                    />
                  </label>
                  <button
                    type="submit"
                    className="btn-primary shrink-0"
                    disabled={busy || !videoFile}
                  >
                    {busy ? <Spinner className="h-4 w-4" /> : null} Upload video
                  </button>
                </div>
                <p className="text-muted text-xs">
                  No captions? Speech-to-text runs automatically once the ASR model is downloaded in
                  Global Settings → Speech-to-Text.
                </p>
              </form>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
