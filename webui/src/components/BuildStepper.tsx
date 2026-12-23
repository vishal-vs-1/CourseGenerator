/* Build-stage stepper shared by the course Generate tab, status strip, and
 * BuildDock. Clearly presents AI-generation progress: an overall percent bar,
 * "Currently working on" stage copy, elapsed/estimated remaining time in
 * mm:ss, and per-stage check/current/pending states with counters.
 *
 * Boundaries: presentational only; reads a BuildProgress snapshot and runs a
 * local 1s ticker solely for the timestamp-based elapsed fallback. */

import { useEffect, useState } from "react";
import { Check } from "lucide-react";

import {
  activeBuildStep,
  activeBuildStepLabel,
  buildElapsedSeconds,
  buildEtaSeconds,
  formatMmSs,
} from "./course/buildProgressFormat";
import { ProgressBar, Spinner } from "./ui";
import type { BuildProgress } from "../types";

interface BuildStepperProps {
  /** Live or terminal build snapshot; null renders nothing. */
  progress: BuildProgress | null;
  /** Compact spacing used by the status strip and floating dock. */
  compact?: boolean;
}

/**
 * Render the build stage timeline with timing and overall progress.
 *
 * Args:
 *   progress: Latest BuildProgress snapshot, or null.
 *   compact: Use tighter spacing/typography (dock and status strip).
 *
 * Returns:
 *   The stepper block, or null when no progress snapshot exists.
 */
export function BuildStepper({ progress, compact = false }: BuildStepperProps) {
  const [now, setNow] = useState(() => Date.now());
  const running = progress?.status === "running";
  const failed = progress?.status === "failed";

  // Tick only while running and only needed for snapshots that omit
  // elapsed_seconds; SSE snapshots with server elapsed still refresh on frames.
  const usesTimestampFallback =
    running &&
    progress !== null &&
    progress !== undefined &&
    typeof progress.elapsed_seconds !== "number";
  useEffect(() => {
    if (!usesTimestampFallback) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [usesTimestampFallback]);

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
  const eta = formatMmSs(buildEtaSeconds(progress));
  const currentLabel = running
    ? "Currently working on"
    : failed
      ? "Stopped during"
      : "Last stage";

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2.5"}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <span className="text-ink2 flex min-w-0 items-center gap-1.5">
          <span className="text-muted shrink-0 text-[10px] font-semibold tracking-wide uppercase">
            AI generation
          </span>
          <span className="text-faint hidden shrink-0 sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="min-w-0 truncate font-medium" title={statusText}>
            {currentLabel}: {stageLabel ?? statusText}
          </span>
        </span>
        <span className="text-ink shrink-0 font-semibold tabular-nums" title="Overall progress">
          {progress.percent}%
        </span>
      </div>
      {stageLabel && statusText !== stageLabel ? (
        <p
          className={`text-muted truncate ${compact ? "text-[11px]" : "text-xs"}`}
          title={statusText}
        >
          {statusText}
        </p>
      ) : null}
      <ProgressBar pct={progress.percent} />
      <div className="text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
        <span title="Elapsed time since the build started">Elapsed {elapsed ?? "--:--"}</span>
        {running ? (
          <>
            <span aria-hidden="true">·</span>
            <span title="Rough estimated time remaining">
              Est. remaining {eta ?? "--:--"}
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
      </div>
      <ol
        className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${compact ? "text-[10px]" : "text-[11px]"}`}
        aria-label="AI generation stages"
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
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-[9px] leading-none ${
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
