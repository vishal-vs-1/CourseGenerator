/* Build-stage stepper shared by the course Generate dialog and BuildDock.
 * Clearly presents AI-generation progress: an overall percent or
 * indeterminate "Working…" state, "Currently working on" stage copy,
 * locally-ticked elapsed time, current-stage ETA in short human units (hidden
 * when null), failed/skipped item counts when positive, and per-stage
 * check/current/pending states with counters.
 *
 * Boundaries: presentational only; reads a BuildProgress snapshot and runs a
 * local 1s ticker from `started_at` while a build is running. */

import { useEffect, useState } from "react";
import { Check } from "lucide-react";

import {
  activeBuildStep,
  activeBuildStepLabel,
  buildElapsedSeconds,
  buildEtaSeconds,
  formatBuildItemCounts,
  formatBuildPercent,
  formatMmSs,
  formatShortEstimate,
} from "./course/buildProgressFormat";
import { ProgressBar, Spinner } from "./ui";
import type { BuildProgress } from "../types";

interface BuildStepperProps {
  /** Live or terminal build snapshot; null renders nothing. */
  progress: BuildProgress | null;
  /** Compact spacing used by the status strip and floating dock. */
  compact?: boolean;
  /** Render the current-stage ETA row (dock shows it in its own header instead). */
  showEta?: boolean;
}

/**
 * Render the build stage timeline with timing and overall progress.
 *
 * Args:
 *   progress: Latest BuildProgress snapshot, or null.
 *   compact: Use tighter spacing/typography (dock and status strip).
 *   showEta: Whether to render the current-stage ETA in the timing row.
 *
 * Returns:
 *   The stepper block, or null when no progress snapshot exists.
 */
export function BuildStepper({
  progress,
  compact = false,
  showEta = true,
}: BuildStepperProps) {
  const [now, setNow] = useState(() => Date.now());
  const running = progress?.status === "running";
  const failed = progress?.status === "failed";
  const startedAt = progress?.started_at ?? null;
  const hasStartTimestamp = startedAt !== null && !Number.isNaN(Date.parse(startedAt));

  // Tick locally for the whole run so elapsed keeps moving even when a long
  // operation produces no new snapshots; reset when a fresh run starts.
  useEffect(() => {
    if (!running || !hasStartTimestamp) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, hasStartTimestamp, startedAt]);

  if (!progress) return null;

  const lastActiveIndex = progress.steps.reduce(
    (last, step, index) => (step.state !== "pending" ? index : last),
    -1,
  );
  const currentStep = activeBuildStep(progress);
  const stageLabel = activeBuildStepLabel(progress);
  // Prefer the server's live message when it adds detail beyond the stage name.
  const statusText =
    progress.message && progress.message !== stageLabel
      ? progress.message
      : stageLabel ?? progress.message ?? "Working…";
  const elapsed = formatMmSs(buildElapsedSeconds(progress, now));
  const eta = formatShortEstimate(buildEtaSeconds(progress));
  const itemCounts = formatBuildItemCounts(progress);
  const percentLabel = formatBuildPercent(progress);
  const currentLabel = running
    ? "Currently working on"
    : failed
      ? "Stopped during"
      : "Last stage";

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2.5"}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <span className="text-ink2 flex min-w-0 items-center gap-1.5">
          <span className="text-muted shrink-0 text-xs font-semibold">
            Generating
          </span>
          <span className="text-faint hidden shrink-0 sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="min-w-0 truncate font-medium" title={statusText}>
            {currentLabel}: {stageLabel ?? statusText}
          </span>
        </span>
        <span className="text-ink shrink-0 font-semibold tabular-nums" title="Overall progress">
          {percentLabel}
        </span>
      </div>
      {stageLabel && statusText !== stageLabel ? (
        <p
          className={`text-muted truncate ${compact ? "text-xs" : "text-xs"}`}
          title={statusText}
        >
          {statusText}
        </p>
      ) : null}
      {progress.indeterminate ? (
        <div className="text-muted flex items-center gap-2 text-xs" role="status">
          <Spinner className="h-3.5 w-3.5" /> Estimating progress on the current stage…
        </div>
      ) : (
        <ProgressBar pct={progress.percent} />
      )}
      <div className="text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
        <span title="Elapsed time since the build started">Elapsed {elapsed ?? "--:--"}</span>
        {showEta && running && eta ? (
          <>
            <span aria-hidden="true">·</span>
            <span title="Estimated time remaining in the current stage (not the whole build)">
              Current stage · {eta} remaining
            </span>
          </>
        ) : null}
        {currentStep && currentStep.total > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="truncate">
              {currentStep.label} {currentStep.done}/{currentStep.total}
            </span>
          </>
        ) : null}
        {itemCounts ? (
          <>
            <span aria-hidden="true">·</span>
            <span
              className={
                (progress.failed_items ?? 0) > 0 ? "text-roseink" : "text-amberink"
              }
              title="Items that failed or were skipped during this build"
            >
              {itemCounts}
            </span>
          </>
        ) : null}
      </div>
      <ol
        className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${compact ? "text-xs" : "text-xs"}`}
        aria-label="Build stages"
      >
        {progress.steps.map((step, index) => {
          const isFailed = failed && index === lastActiveIndex;
          const tone = isFailed
            ? "text-roseink"
            : step.state === "complete"
              ? "text-greenink"
              : step.state === "running"
                ? "text-accentink font-medium"
                : "text-faint";
          const stateText = isFailed ? "failed" : step.state;
          return (
            <li
              key={step.key}
              className={`flex items-center gap-1.5 ${tone}`}
              title={`${step.label} — ${stateText}${step.message ? `: ${step.message}` : ""}`}
              aria-current={step.state === "running" && !isFailed ? "step" : undefined}
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-xs leading-none ${
                  step.state === "running" && !isFailed ? "bg-accentsoft" : ""
                }`}
              >
                {isFailed ? (
                  "!"
                ) : step.state === "complete" ? (
                  <Check className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" />
                ) : step.state === "running" ? (
                  <Spinner className="h-2.5 w-2.5" />
                ) : (
                  index + 1
                )}
              </span>
              <span>
                {step.label}
                {step.total > 0 ? (
                  <span className="ml-1 tabular-nums opacity-80">
                    {step.done}/{step.total}
                  </span>
                ) : null}
                <span className="sr-only"> ({stateText})</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
