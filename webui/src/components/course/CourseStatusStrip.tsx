/* Actionable course status strip rendered on both Learn and Settings:
 * - slim running-build strip with the compact BuildStepper and Cancel action
 * - source readiness strip ("3 of 5 sources ready — Build now")
 * - recovery cards for dead jobs parsed by errorDiagnosis
 * Presentational only; CoursePage owns all API calls and polling. */

import { useMemo } from "react";
import { Check } from "lucide-react";
import { Link } from "react-router-dom";

import { BuildStepper } from "../BuildStepper";
import { Spinner } from "../ui";
import type { CourseDetail } from "../../types";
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
  /** Which view the strip is rendered above; Learn adds a Settings shortcut. */
  view: "learn" | "settings";
  buildBusy: boolean;
  cancelling: boolean;
  /** True when a build should start automatically once sources finish processing. */
  autoBuild: boolean;
  onToggleAutoBuild: () => void;
  onBuildNow: () => void;
  onRetryDead: () => void | Promise<void>;
  onCancelBuild: () => void;
  onOpenSettings: () => void;
  onOpenVisualSettings: () => void;
  onEnableVisualAndRetry: () => void | Promise<void>;
}

const RECOVERY_COPY: Record<RecoveryKind, { title: string; body: string; chip: string }> = {
  asr: {
    title: "Speech-to-Text model missing",
    body: "Videos without captions need the local Parakeet ASR model. Open Settings → Speech-to-Text, download the model once, then retry the failed sources.",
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
    body: "These sources stopped while processing. Check the last error below, fix the cause, then retry the failed sources.",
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
  const retryLabel = `Retry failed (${totalDead})`;

  return (
    <div className="border-line bg-surface rounded-xl border p-4" role="region" aria-label={copy.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-ink text-sm font-semibold">{copy.title}</h3>
        <span className={`chip ${copy.chip}`}>
          {count} source{count === 1 ? "" : "s"}
        </span>
      </div>
      <p className="text-ink2 mt-1.5 text-xs leading-relaxed">{copy.body}</p>
      {group.sampleError ? (
        <p className="text-muted mt-2 line-clamp-2 text-[11px] leading-relaxed">
          <span className="font-medium">Last error:</span>{" "}
          <span className="font-mono">{group.sampleError}</span>
        </p>
      ) : null}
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
            Open Course settings
          </button>
        ) : null}
        <button
          type="button"
          className="btn-ghost !px-3 !py-1.5 text-xs"
          onClick={() => void onRetryDead()}
          title="Re-queue every failed source in this course"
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
            <span className="min-w-0 text-sm font-semibold">
              {progress?.mode === "regenerate" ? "Regenerating course" : "Building course"}
              {progress?.model ? (
                <span className="ml-2 text-xs font-normal opacity-80">
                  Model: <span className="font-medium">{progress.model}</span>
                </span>
              ) : null}
            </span>
            <span className="ml-auto inline-flex items-center gap-1.5">
              {view === "learn" ? (
                <button type="button" className="btn-quiet text-xs" onClick={onOpenSettings}>
                  Build settings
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
              <p className="text-xs opacity-80">Starting build…</p>
            )}
          </div>
        </div>
      ) : null}

      {needsReadiness ? (
        <div
          className="border-line bg-surface flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-2.5 text-sm"
          role="status"
        >
          <span className="text-ink font-medium tabular-nums">
            {allReady
              ? `All ${totalSources} source${totalSources === 1 ? "" : "s"} ready`
              : `${readyCount} of ${totalSources} source${totalSources === 1 ? "" : "s"} ready`}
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
              title="Start a build automatically once the processing sources finish"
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
                ? "Wait until at least one source finishes processing before building."
                : "Run a build with the selected model"
            }
          >
            {buildBusy ? <Spinner className="h-3.5 w-3.5" /> : null}
            {actionLabel}
          </button>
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
