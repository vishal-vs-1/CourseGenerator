/* Actionable course status strip rendered above Materials:
 * - source-processing readiness strip ("3 of 5 sources ready for AI generation")
 *   with Auto-build/Build now actions
 * - recovery cards for dead jobs parsed by errorDiagnosis, listing each failed
 *   source title/error and retrying only dead sources
 * Running AI-generation progress is owned globally by BuildDock and the
 * Generate dialog's BuildCard, so this strip never duplicates it.
 * Presentational only; CoursePage owns all API calls and polling. */

import { useMemo } from "react";
import { Check } from "lucide-react";
import { Link } from "react-router-dom";

import { Spinner } from "../ui";
import type { CourseDetail } from "../../types";
import type { View } from "./courseTabs";
import { groupDeadSources } from "./errorDiagnosis";
import type { DeadJobGroup, RecoveryKind } from "./errorDiagnosis";

/* Job states that mean ingestion/processing is still under way. */
const ACTIVE_JOB_STATES = new Set([
  "pending",
  "media_pending",
  "ingested",
  "extracted",
  "enriched",
  "ocr_pending",
]);

export interface CourseStatusStripProps {
  detail: CourseDetail;
  /** Active workspace tab; non-generate views get a View details shortcut. */
  view: View;
  buildBusy: boolean;
  /** Kept for compatibility; running progress/cancel live in the global BuildDock. */
  cancelling: boolean;
  /** True when a build should start automatically once sources finish processing. */
  autoBuild: boolean;
  onToggleAutoBuild: () => void;
  onBuildNow: () => void;
  onRetryDead: () => void | Promise<void>;
  /** Kept for compatibility; running progress/cancel live in the global BuildDock. */
  onCancelBuild: () => void;
  /** Open the Generate tab (build controls, status, and recovery details). */
  onOpenSettings: () => void;
  onOpenVisualSettings: () => void;
  onEnableVisualAndRetry: () => void | Promise<void>;
}

const RECOVERY_COPY: Record<RecoveryKind, { title: string; body: string; chip: string }> = {
  asr: {
    title: "Speech recognition model missing",
    body: "Videos without captions need the local Parakeet ASR model. Open Settings → Speech recognition, download the model once, then retry only the failed sources.",
    chip: "tint-amber",
  },
  scanned_pdf: {
    title: "Scanned PDF has no extractable text",
    body: "This PDF looks scanned or image-only. Enabling Extract slide text lets pages be rendered and read with Tesseract on retry, or upload a PDF with selectable text.",
    chip: "tint-amber",
  },
  rate_limit: {
    title: "YouTube rate limit or bot-check",
    body: "YouTube paused the request (HTTP 429 or bot-check). Wait a minute before retrying — immediate retries extend the cooldown. Repeated hits may need cookies in the backend config.",
    chip: "tint-amber",
  },
  generic: {
    title: "Some material could not be read",
    body: "These sources are left out of the course for now. Fix the error shown for each one, then retry them.",
    chip: "tint-rose",
  },
};

/**
 * Recovery card for one group of dead sources: explains the likely cause
 * parsed from job errors and offers the matching fix plus Retry failed (N).
 */
function RecoveryCard({
  group,
  totalDead,
  detail,
  onRetryDead,
  onOpenSettings,
  onOpenVisualSettings,
  onEnableVisualAndRetry,
}: {
  group: DeadJobGroup;
  totalDead: number;
  detail: CourseDetail;
  onRetryDead: () => void | Promise<void>;
  onOpenSettings: () => void;
  onOpenVisualSettings: () => void;
  onEnableVisualAndRetry: () => void | Promise<void>;
}) {
  const copy = RECOVERY_COPY[group.kind];
  const count = group.sources.length;
  const retryLabel = `Retry ${totalDead} failed source${totalDead === 1 ? "" : "s"}`;

  return (
    <div className="border-line bg-surface rounded-xl border p-4" role="region" aria-label={copy.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-ink text-sm font-semibold">{copy.title}</h3>
        <span className={`chip ${copy.chip}`}>
          {count} source{count === 1 ? "" : "s"}
        </span>
      </div>
      <p className="text-ink2 mt-1.5 text-xs leading-relaxed">{copy.body}</p>
      <ul className="mt-2 space-y-1.5" aria-label="Failed sources">
        {group.sources.map((source) => (
          <li
            key={source.id}
            className="border-line bg-surface2/60 rounded-md border px-2.5 py-1.5 text-xs leading-relaxed"
          >
            <p className="text-ink2 truncate font-medium" title={source.title}>
              {source.title}
            </p>
            {source.job?.error ? (
              <p className="text-roseink mt-0.5 font-mono break-words whitespace-pre-wrap">
                {source.job.error}
              </p>
            ) : (
              <p className="text-faint mt-0.5">No error detail recorded.</p>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {group.kind === "asr" ? (
          <Link to="/settings" className="btn-ghost !px-3 !py-1.5 text-xs">
            Open Speech recognition settings
          </Link>
        ) : null}
        {group.kind === "scanned_pdf" ? (
          <>
            {!detail.visual_enabled ? (
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => void onEnableVisualAndRetry()}
                title="Turn on Extract slide text for this course, then re-queue failed sources"
              >
                Enable slide text extraction &amp; retry
              </button>
            ) : (
              <span className="chip tint-neutral">Extract slide text is on</span>
            )}
            <button
              type="button"
              className="btn-quiet text-xs"
              onClick={onOpenVisualSettings}
            >
              Slide text settings
            </button>
          </>
        ) : null}
        {group.kind === "generic" ? (
          <button type="button" className="btn-quiet text-xs" onClick={onOpenSettings}>
            Open Generate
          </button>
        ) : null}
        <button
          type="button"
          className="btn-ghost !px-3 !py-1.5 text-xs"
          onClick={() => void onRetryDead()}
          title="Re-queue only the failed (dead) sources in this course"
        >
          {retryLabel}
        </button>
      </div>
    </div>
  );
}

export function CourseStatusStrip({
  detail,
  buildBusy,
  autoBuild,
  onToggleAutoBuild,
  onBuildNow,
  onRetryDead,
  onOpenSettings,
  onOpenVisualSettings,
  onEnableVisualAndRetry,
}: CourseStatusStripProps) {
  const deadSources = useMemo(
    () => detail.sources.filter((source) => source.job?.state === "dead"),
    [detail.sources],
  );
  const groups = useMemo(() => groupDeadSources(detail.sources), [detail.sources]);

  const totalSources = detail.sources.length;
  const readyCount = detail.sources.filter(
    (source) => source.job?.state === "topics_done",
  ).length;
  // Sources without a job are counted as still processing so the strip stays honest.
  const processingCount = detail.sources.filter((source) => {
    const state = source.job?.state;
    if (state === "topics_done" || state === "dead") return false;
    return state === undefined || ACTIVE_JOB_STATES.has(state);
  }).length;
  const batchPending = detail.playlist_batches.reduce(
    (total, batch) => total + batch.pending + batch.running,
    0,
  );

  const needsReadiness = !detail.building && totalSources > 0 && (
    readyCount < totalSources ||
    detail.topic_count === 0 ||
    detail.generation.needs_rebuild
  );

  if (!needsReadiness && groups.length === 0) return null;

  const rebuilding =
    detail.topic_count > 0 && detail.generation.needs_rebuild && readyCount === totalSources;
  const actionLabel = rebuilding ? "Rebuild now" : "Build now";
  const buildDisabled =
    buildBusy || (readyCount === 0 && detail.topic_count === 0);
  const allReady = readyCount === totalSources && totalSources > 0;

  return (
    <div className="space-y-3">
      {needsReadiness ? (
        <div
          className="border-line bg-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-2.5 text-sm"
          role="status"
        >
          <span className="chip tint-neutral shrink-0 !py-0.5 text-xs">Your material</span>
          <span className="text-ink font-medium tabular-nums">
            {allReady
              ? `All ${totalSources} source${totalSources === 1 ? "" : "s"} ready`
              : `${readyCount} of ${totalSources} source${totalSources === 1 ? "" : "s"} ready`}
          </span>
          {processingCount > 0 ? (
            <span className="text-muted inline-flex items-center gap-1.5 text-xs">
              <Spinner className="h-3 w-3" /> reading {processingCount}…
            </span>
          ) : null}
          {deadSources.length > 0 ? (
            <span className="chip tint-rose">{deadSources.length} failed</span>
          ) : null}
          {batchPending > 0 ? (
            <span className="text-muted text-xs">Playlist batch: {batchPending} waiting</span>
          ) : null}
          {processingCount > 0 && !allReady ? (
            <button
              type="button"
              role="switch"
              aria-checked={autoBuild}
              onClick={onToggleAutoBuild}
              className={`chip transition ${
                autoBuild ? "tint-indigo" : "hover:text-ink"
              }`}
              title="Start the build as soon as your material is ready"
            >
              {autoBuild ? (
                <Check className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              ) : null}
              Auto-build when ready
            </button>
          ) : null}
          <span className="text-faint hidden sm:inline" aria-hidden="true">
            —
          </span>
          <button
            type="button"
            className="btn-primary ml-auto !px-3.5 !py-1.5 text-xs"
            disabled={buildDisabled}
            onClick={onBuildNow}
            title={
              buildDisabled
                ? "Wait until at least one source is ready."
                : "Build the course with the selected model"
            }
          >
            {buildBusy ? <Spinner className="h-3.5 w-3.5" /> : null}
            {actionLabel}
          </button>
          {processingCount > 0 && !allReady ? (
            <p className="text-faint w-full text-xs leading-relaxed">
              Your material is read first. After that, the notes and quiz are written.
            </p>
          ) : null}
        </div>
      ) : null}

      {groups.map((group) => (
        <RecoveryCard
          key={group.kind}
          group={group}
          totalDead={deadSources.length}
          detail={detail}
          onRetryDead={onRetryDead}
          onOpenSettings={onOpenSettings}
          onOpenVisualSettings={onOpenVisualSettings}
          onEnableVisualAndRetry={onEnableVisualAndRetry}
        />
      ))}
    </div>
  );
}
