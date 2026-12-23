/* Horizontal build-stage stepper shared by Course Settings and BuildDock.
 * Shows per-stage state/counters, elapsed time, and failed-step highlighting
 * from the existing BuildProgress snapshot without changing API contracts. */

import { useEffect, useState } from "react";

import { ProgressBar, Spinner } from "./ui";
import type { BuildProgress } from "../types";

interface BuildStepperProps {
  progress: BuildProgress | null;
  compact?: boolean;
}

function elapsedLabel(progress: BuildProgress | null, nowMs: number): string {
  if (!progress) return "";
  const start = Date.parse(progress.started_at);
  if (Number.isNaN(start)) return "";
  const end = progress.finished_at ? Date.parse(progress.finished_at) : nowMs;
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function BuildStepper({ progress, compact = false }: BuildStepperProps) {
  const [now, setNow] = useState(() => Date.now());
  const running = progress?.status === "running";

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  if (!progress) return null;
  const failed = progress.status === "failed";
  const lastActiveIndex = progress.steps.reduce(
    (last, step, index) => (step.state !== "pending" ? index : last),
    -1,
  );

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2.5"}>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="text-ink2 min-w-0 truncate font-medium">
          {progress.message || "Working…"}
        </span>
        <span className="text-muted shrink-0 tabular-nums">
          {running ? elapsedLabel(progress, now) : `${progress.percent}%`}
        </span>
      </div>
      <ProgressBar pct={progress.percent} />
      <ol className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${compact ? "text-[10px]" : "text-[11px]"}`}>
        {progress.steps.map((step, index) => {
          const isFailed = failed && index === lastActiveIndex;
          const tone = isFailed
            ? "text-roseink"
            : step.state === "complete"
              ? "text-greenink"
              : step.state === "running"
                ? "text-accentink font-medium"
                : "text-faint";
          return (
            <li key={step.key} className={`flex items-center gap-1.5 ${tone}`}>
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-[9px] leading-none">
                {isFailed ? (
                  "!"
                ) : step.state === "complete" ? (
                  "✓"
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
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
