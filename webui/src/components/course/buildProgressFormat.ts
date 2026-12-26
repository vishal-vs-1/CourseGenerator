/* Pure build-progress helpers shared by BuildStepper, BuildDock, BuildCard,
 * ActiveBuildsStrip, GenerationCard, CourseStatusStrip, and live-notes detection.
 *
 * Responsibilities:
 * - Format elapsed time locally from build timestamps and short ETA labels.
 * - Format overall percent or the indeterminate "Working…" label.
 * - Format separate failed/skipped item counts when positive.
 * - Resolve the active build stage/step for "Currently working on" copy.
 * - Derive the live-notes refresh key while a build is running.
 *
 * Boundaries: no React, no network, no timers; callers own ticking clocks and
 * throttled side effects. */

import type { BuildProgress, BuildStep, CourseDetail } from "../../types";

/* Human labels for backend stage keys, kept as a fallback when a snapshot
 * lands with `current_stage` but no matching step metadata. */
const STAGE_LABELS: Record<string, string> = {
  extract: "Extracting topics",
  merge: "Merging topics",
  outline: "Ordering outline",
  notes: "Writing notes",
  quiz: "Writing quiz",
};

/**
 * Format a duration in seconds as zero-padded `mm:ss`.
 *
 * Args:
 *   totalSeconds: Seconds to format; negative or non-finite values clamp to
 *     "00:00"; null/undefined returns null so callers can show a placeholder.
 *
 * Returns:
 *   `mm:ss` string, or null when no duration is available.
 */
export function formatMmSs(totalSeconds: number | null | undefined): string | null {
  if (totalSeconds === null || totalSeconds === undefined) return null;
  if (!Number.isFinite(totalSeconds)) return null;
  const whole = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(whole / 60);
  const seconds = whole % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Format a short remaining-time estimate for build ETA labels.
 *
 * Uses human-friendly buckets instead of rounded minutes so very short waits
 * never read as "~1 min": under 10 seconds, whole seconds under a minute,
 * `Xm Ys` for shorter multi-minute waits, and rounded `~N minutes` once the
 * estimate is at least three minutes or lands on an exact minute.
 *
 * Args:
 *   totalSeconds: Remaining seconds; null/undefined/non-finite return null.
 *
 * Returns:
 *   Short estimate label, or null when no finite duration is available.
 */
export function formatShortEstimate(totalSeconds: number | null | undefined): string | null {
  if (totalSeconds === null || totalSeconds === undefined) return null;
  if (!Number.isFinite(totalSeconds)) return null;
  const rounded = Math.max(0, Math.round(totalSeconds));
  if (rounded < 10) return "Less than 10 seconds";
  if (rounded < 60) return `${rounded} seconds`;
  const minuteLabel = (minutes: number): string =>
    `~${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  // Longer waits are easier to scan as approximate whole minutes.
  if (rounded >= 180 && rounded % 60 !== 0) {
    return minuteLabel(Math.max(1, Math.round(rounded / 60)));
  }
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  if (seconds === 0) return minuteLabel(minutes);
  return `${minutes}m ${seconds}s`;
}

/**
 * Resolve elapsed seconds for a build snapshot.
 *
 * Running builds are timed locally from `started_at` to `nowMs` so the clock
 * keeps advancing even during long operations without new snapshots; server
 * `elapsed_seconds` is only a fallback when the start timestamp is unusable.
 * Terminal builds use the fixed `finished_at` span, falling back to the
 * server-reported elapsed value when timestamps are missing.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *   nowMs: Current epoch milliseconds used for running builds.
 *
 * Returns:
 *   Non-negative elapsed seconds, or null when nothing usable exists.
 */
export function buildElapsedSeconds(
  progress: BuildProgress | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!progress) return null;
  const start = Date.parse(progress.started_at);
  const finiteStart = !Number.isNaN(start);
  if (progress.status === "running") {
    if (finiteStart) return Math.max(0, (nowMs - start) / 1000);
    if (typeof progress.elapsed_seconds === "number" && Number.isFinite(progress.elapsed_seconds)) {
      return Math.max(0, progress.elapsed_seconds);
    }
    return null;
  }
  const finished = progress.finished_at ? Date.parse(progress.finished_at) : Number.NaN;
  if (finiteStart && !Number.isNaN(finished)) {
    return Math.max(0, (finished - start) / 1000);
  }
  if (typeof progress.elapsed_seconds === "number" && Number.isFinite(progress.elapsed_seconds)) {
    return Math.max(0, progress.elapsed_seconds);
  }
  return null;
}

/**
 * Resolve estimated remaining seconds from a build snapshot.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   Non-negative ETA seconds from `eta_seconds`, or null when unknown/absent.
 */
export function buildEtaSeconds(progress: BuildProgress | null | undefined): number | null {
  if (!progress) return null;
  if (typeof progress.eta_seconds === "number" && Number.isFinite(progress.eta_seconds)) {
    return Math.max(0, progress.eta_seconds);
  }
  return null;
}

/**
 * Format a build's overall percent while honoring the indeterminate flag.
 *
 * Unknown totals are never rendered as a fabricated 0%; they show
 * "Working…" instead. Percent values are clamped and rounded so a malformed
 * snapshot cannot paint an out-of-range label.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   "Working…" when indeterminate, otherwise a clamped integer percent label
 *   (non-finite percentages fall back to 0%).
 */
export function formatBuildPercent(
  progress: Pick<BuildProgress, "percent" | "indeterminate"> | null | undefined,
): string {
  if (progress?.indeterminate) return "Working…";
  const raw = progress?.percent ?? 0;
  const pct =
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.max(0, Math.min(100, Math.round(raw)))
      : 0;
  return `${pct}%`;
}

/**
 * Format failed and skipped item counts for build progress footers.
 *
 * Counts are shown separately and only when positive, e.g.
 * "failed 2 · skipped 1", so a successful build adds no visual noise.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   Concise count label, or null when both counts are absent/zero.
 */
export function formatBuildItemCounts(
  progress: Pick<BuildProgress, "failed_items" | "skipped_items"> | null | undefined,
): string | null {
  if (!progress) return null;
  const count = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.floor(value))
      : 0;
  const failed = count(progress.failed_items);
  const skipped = count(progress.skipped_items);
  const parts: string[] = [];
  if (failed > 0) parts.push(`failed ${failed}`);
  if (skipped > 0) parts.push(`skipped ${skipped}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Find the step that best represents the build's current/last activity.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   The running step, the step matching `current_stage`, the last active step
 *   for failed builds, or null.
 */
export function activeBuildStep(progress: BuildProgress | null | undefined): BuildStep | null {
  if (!progress) return null;
  const running = progress.steps.find((step) => step.state === "running");
  if (running) return running;
  if (progress.current_stage) {
    const byKey = progress.steps.find((step) => step.key === progress.current_stage);
    if (byKey) return byKey;
  }
  if (progress.status === "failed") {
    for (let index = progress.steps.length - 1; index >= 0; index -= 1) {
      const step = progress.steps[index];
      if (step.state !== "pending") return step;
    }
  }
  return null;
}

/**
 * Resolve a human label for the build's current/last stage.
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   Step label, mapped `current_stage`, or null when no stage is active.
 */
export function activeBuildStepLabel(progress: BuildProgress | null | undefined): string | null {
  const step = activeBuildStep(progress);
  if (step) return step.label;
  if (progress?.current_stage) {
    return STAGE_LABELS[progress.current_stage] ?? progress.current_stage;
  }
  return null;
}

/**
 * Find the notes step in a build snapshot (explicit key or label fallback).
 *
 * Args:
 *   progress: Latest build snapshot, possibly null.
 *
 * Returns:
 *   The notes step, or null when the snapshot has no notes stage.
 */
function notesStepOf(progress: BuildProgress | null | undefined): BuildStep | null {
  if (!progress) return null;
  return (
    progress.steps.find((step) => step.key === "notes") ??
    progress.steps.find((step) => /note/i.test(step.label)) ??
    null
  );
}

/**
 * Build a change key for live note refreshes while a build is running.
 *
 * The key changes when the notes step advances (state/done/total), when the
 * backend reports a notes current stage, or when any topic's `has_note` flag
 * changes. Live-note effects compare this key instead of the whole detail
 * object so unrelated poll ticks do not refetch notes endlessly.
 *
 * Args:
 *   detail: Latest polled course detail.
 *
 * Returns:
 *   Stable string representing notes-related progress state.
 */
export function notesBuildActivityKey(detail: CourseDetail): string {
  const progress = detail.build_progress;
  const step = notesStepOf(progress);
  const stage =
    progress?.current_stage && /note/i.test(progress.current_stage)
      ? progress.current_stage
      : "";
  const hasNoteSignature = detail.topics
    .map((topic) => `${topic.id}:${topic.has_note ? 1 : 0}`)
    .join("|");
  return [
    progress?.status ?? "",
    step?.state ?? "",
    step?.done ?? 0,
    step?.total ?? 0,
    stage,
    hasNoteSignature,
  ].join(":");
}

/**
 * Decide whether a running build's snapshot warrants a live notes refresh.
 *
 * Avoids fetching notes while extraction/merge stages are still pending with
 * no notes present, then refreshes once the notes stage is active or notes
 * exist. The caller still throttles calls (~2s).
 *
 * Args:
 *   detail: Latest polled course detail.
 *
 * Returns:
 *   True when notes may have appeared or changed.
 */
export function shouldReloadNotesDuringBuild(detail: CourseDetail): boolean {
  if (!detail.building) return false;
  const progress = detail.build_progress;
  const step = notesStepOf(progress);
  if (step && step.state !== "pending") return true;
  if (progress?.current_stage && /note/i.test(progress.current_stage)) return true;
  // Older snapshots may only carry the human message ("Writing notes ...").
  if (progress && /note/i.test(progress.message ?? "")) return true;
  return detail.topics.some((topic) => topic.has_note);
}
