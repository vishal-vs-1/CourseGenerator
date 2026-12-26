/* Slim conditional strip that surfaces running course builds on the dashboard.
 *
 * Responsibilities:
 * - Render only when at least one build is running (zero-build clutter is
 *   handled by the parent passing an empty list, which renders nothing).
 * - Show the running count, each course's live percent or indeterminate
 *   "Working…" label, and a link to open that course workspace.
 *
 * Boundaries:
 * - Presentational only; polling/loading is owned by the dashboard page.
 */

import { LoaderCircle } from "lucide-react";
import { Link } from "react-router-dom";

import type { BuildProgress } from "../../types";
import { formatBuildPercent } from "../course/buildProgressFormat";

/** Props for {@link ActiveBuildsStrip}. */
export interface ActiveBuildsStripProps {
  /** Running builds (already filtered by the dashboard). */
  builds: BuildProgress[];
}

/**
 * Render a slim live-build strip, or nothing when no build is running.
 *
 * Args:
 *   builds: Running build progress records.
 *
 * Returns:
 *   A compact section element or null.
 */
export function ActiveBuildsStrip({ builds }: ActiveBuildsStripProps) {
  if (builds.length === 0) return null;

  return (
    <section
      aria-label="Active builds"
      aria-live="polite"
      className="border-line bg-surface flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3.5 py-2 text-xs"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold">
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" strokeWidth={2} aria-hidden="true" />
        {builds.length === 1 ? "1 build running" : `${builds.length} builds running`}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {builds.map((build) => {
          const indeterminate = Boolean(build.indeterminate);
          const pct = Math.max(
            0,
            Math.min(100, Math.round(Number.isFinite(build.percent) ? build.percent : 0)),
          );
          const percentLabel = formatBuildPercent(build);
          return (
            <Link
              key={build.course_id}
              to={`/courses/${build.course_id}`}
              className="hover:bg-surface inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium underline-offset-2 transition hover:underline"
              title={`Open ${build.course_title} — ${
                indeterminate ? "Working…" : `${pct}% built`
              }`}
            >
              <span className="max-w-[14rem] truncate">{build.course_title}</span>
              <span className="tabular-nums opacity-85">{percentLabel}</span>
              {indeterminate ? null : (
                <span
                  className="bg-accentline/70 h-1 w-10 shrink-0 overflow-hidden rounded-full"
                  aria-hidden="true"
                >
                  <span
                    className="bg-accentink block h-full rounded-full transition-[width] duration-500 ease-out"
                    style={{ width: `${pct}%` }}
                  />
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
