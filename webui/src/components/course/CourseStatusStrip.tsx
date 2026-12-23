/* Actionable course status strip rendered above every workspace tab:
 * - slim AI-generation build strip with compact BuildStepper, timing, View
 *   details shortcut, and Cancel action
 * - source-processing readiness strip ("3 of 5 sources ready for AI generation")
 * - recovery cards for dead jobs parsed by errorDiagnosis, listing each failed
 *   source title/error and retrying only dead sources
 * Presentational only; CoursePage owns all API calls and polling. */

import { useMemo } from "react";
import { Check, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { BuildStepper } from "../BuildStepper";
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
  cancelling: boolean;
  /** True when a build should start automatically once sources finish processing. */
  autoBuild: boolean;
  onToggleAutoBuild: () => void;
  onBuildNow: () => void;
  onRetryDead: () => void | Promise<void>;
  onCancelBuild: () => void;
  /** Open the Generate tab (build controls, status, and recovery details). */
  onOpenSettings: () => void;
  onOpenVisualSettings: () => void;
  onEnableVisualAndRetry: () => void | Promise<void>;
}

const RECOVERY_COPY: Record<RecoveryKind, { title: string; body: string; chip: string }> = {
  asr: {
    title: "Speech-to-Text model missing",
    body: "Videos without captions need the local Parakeet ASR model. Open Global Settings → Speech-to-Text, download the model once, then retry only the failed sources.",
    chip: "tint-amber",
  },
  scanned_pdf: {
    title: "Scanned PDF has no extractable text",
    body: "This PDF looks scanned or image-only. Enabling Visual OCR lets pages be rendered and read with Tesseract on retry, or upload a PDF with selectable text.",
    chip: "tint-amber",
  },
  rate_limit: {
    title: "YouTube rate limit or bot-check",
    body: "YouTube paused the request (HTTP 429 or bot-check). Wait a minute before retrying — immediate retries extend the cooldown. Repeated hits may need cookies in the backend config.",
    chip: "tint-sky",
  },
  generic: {
    title: "Source processing failed",
    body: "These sources stopped while processing and are skipped by AI generation. Check each source's error below, fix the cause, then retry only the failed sources.",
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
            className="border-line bg-surface2/60 rounded-md border px-2.5 py-1.5 text-[11px] leading-relaxed"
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
          <Link to="/settings?tab=stt" className="btn-ghost !px-3 !py-1.5 text-xs">
            Open Speech-to-Text settings
          </Link>
        ) : null}
        {group.kind === "scanned_pdf" ? (
          <>
            {!detail.visual_enabled ? (
              <button
                type="button"
                className="btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => void onEnableVisualAndRetry()}
                title="Turn on Visual OCR for this course, then re-queue failed sources"
              >
                Enable Visual OCR &amp; retry
              </button>
            ) : (
              <span className="chip tint-green">Visual OCR is on</span>
            )}
            <button
              type="button"
              className="btn-quiet text-xs"
              onClick={onOpenVisualSettings}
            >
              Visual OCR settings
            </button>
          </>
        ) : null}
        {group.kind === "generic" ? (
          <button type="button" className="btn-quiet text-xs" onClick={onOpenSettings}>
            Open Generate tab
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
  view,
  buildBusy,
  cancelling,
  autoBuild,
  onToggleAutoBuild,
  onBuildNow,
  onRetryDead,
  onCancelBuild,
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

  const progress = detail.build_progress;
  const showBuildStrip = detail.building;
  const needsReadiness = !detail.building && totalSources > 0 && (
    readyCount < totalSources ||
    detail.topic_count === 0 ||
    detail.generation.needs_rebuild
  );

  if (!showBuildStrip && !needsReadiness && groups.length === 0) return null;

  const rebuilding =
    detail.topic_count > 0 && detail.generation.needs_rebuild && readyCount === totalSources;
  const actionLabel = rebuilding ? "Rebuild now" : "Build now";
  const buildDisabled =
    buildBusy || (readyCount === 0 && detail.topic_count === 0);
  const allReady = readyCount === totalSources && totalSources > 0;
  const cancelRequested = cancelling || Boolean(progress?.cancel_requested);

  return (
    <div className="space-y-3">
      {showBuildStrip ? (
        <div className="tint-indigo rounded-xl border px-4 py-3" role="status" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <Spinner className="h-4 w-4 shrink-0" />
            <span className="chip tint-indigo shrink-0 !py-0.5 text-[10px]">
              <Sparkles className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              AI generation
            </span>
            <span className="min-w-0 text-sm font-semibold">
              {progress?.mode === "regenerate" ? "Regenerating course" : "Building course"}
              {progress?.model ? (
                <span className="ml-2 text-xs font-normal opacity-80">
                  Model: <span className="font-medium">{progress.model}</span>
                </span>
              ) : null}
            </span>
            <span className="ml-auto inline-flex items-center gap-1.5">
              {view !== "generate" ? (
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  onClick={onOpenSettings}
                  title="Open the Generate tab for full build status"
                >
                  View details
                </button>
              ) : null}
              <button
                type="button"
                className="btn-ghost !px-3 !py-1 text-xs"
                disabled={cancelRequested}
                onClick={onCancelBuild}
              >
                {cancelRequested ? <Spinner className="h-3 w-3" /> : null}
                {cancelRequested ? "Cancelling…" : "Cancel build"}
              </button>
            </span>
          </div>
          <div className="mt-2">
            {progress ? (
              <BuildStepper progress={progress} compact />
            ) : (
              <p className="text-xs opacity-80">Starting AI generation…</p>
            )}
          </div>
        </div>
      ) : null}

      {needsReadiness ? (
        <div
          className="border-line bg-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-2.5 text-sm"
          role="status"
        >
          <span className="chip tint-sky shrink-0 !py-0.5 text-[10px]">Source processing</span>
          <span className="text-ink font-medium tabular-nums">
            {allReady
              ? `All ${totalSources} source${totalSources === 1 ? "" : "s"} ready for AI generation`
              : `${readyCount} of ${totalSources} source${totalSources === 1 ? "" : "s"} ready for AI generation`}
          </span>
          {processingCount > 0 ? (
            <span className="text-muted inline-flex items-center gap-1.5 text-xs">
              <Spinner className="h-3 w-3" /> {processingCount} processing…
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
              title="Start AI generation automatically once the processing sources finish"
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
                ? "Wait until at least one source finishes processing before generating."
                : "Run AI generation with the selected model"
            }
          >
            {buildBusy ? <Spinner className="h-3.5 w-3.5" /> : null}
            {actionLabel}
          </button>
          {processingCount > 0 && !allReady ? (
            <p className="text-faint w-full text-[11px] leading-relaxed">
              Source processing (download, transcript/OCR, extraction) finishes first; AI
              generation then writes notes and quiz.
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
