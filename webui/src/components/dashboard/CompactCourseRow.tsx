/* Dense single-line list row for the dashboard's List view: muted course icon,
 * title, quiet status signals, reading progress, Continue/Practice actions and
 * the overflow menu. Mirrors the simplified grid card. */

import { AlertTriangle, LoaderCircle, Pin, Star } from "lucide-react";
import { Link } from "react-router-dom";

import type { CourseUpdateInput } from "../../api";
import { monogram, recordLastVisited } from "../../courseTheme";
import type { CourseSummary } from "../../types";
import { MetricProgress } from "../ui";
import { CourseMenu } from "./CourseMenu";
import { coverSolidFor, coverPresetKey } from "./coverPresets";
import { deriveCourseSignals } from "./librarySignals";
import type { CourseSignals } from "./librarySignals";

/** Props for {@link CompactCourseRow}. */
export interface CompactCourseRowProps {
  course: CourseSummary;
  onDelete: (courseId: string) => Promise<void> | void;
  onUpdate: (courseId: string, patch: CourseUpdateInput) => Promise<void>;
  signals?: CourseSignals;
  knownFolders?: string[];
}

/**
 * Render one compact dashboard list row.
 *
 * Args:
 *   course: Course summary with reading progress and library metadata.
 *   onDelete: Async delete handler for the overflow menu.
 *   onUpdate: Async course PATCH handler for menu actions.
 *   signals: Optional precomputed processing/failed signals.
 *   knownFolders: Folder suggestions for the overflow menu.
 *
 * Returns:
 *   An `<article>` row intended for the list-view stack.
 */
export function CompactCourseRow({
  course,
  onDelete,
  onUpdate,
  signals,
  knownFolders = [],
}: CompactCourseRowProps) {
  const state = signals ?? deriveCourseSignals(course, []);
  const folder = course.folder?.trim() || null;
  const readPct = course.topic_count
    ? Math.round((course.read_topics / course.topic_count) * 100)
    : 0;
  const recordVisit = () => recordLastVisited(course.id);
  const iconColor = coverSolidFor(course.title, course.cover_color);

  return (
    <article
      className="panel panel-hover flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 sm:flex-nowrap"
      data-view="list"
      data-course-id={course.id}
      data-failed={state.failedCount > 0 ? "true" : undefined}
      style={
        state.failedCount > 0
          ? { borderLeftWidth: "3px", borderLeftColor: "var(--rose-ink)" }
          : undefined
      }
    >
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold tracking-wide text-white"
        style={{ backgroundColor: iconColor }}
        data-cover-preset={coverPresetKey(course.cover_color)}
        aria-hidden="true"
      >
        {monogram(course.title)}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={`/courses/${course.id}`}
            className="text-ink hover:text-accentink min-w-0 truncate text-sm font-semibold transition"
            onClick={recordVisit}
          >
            {course.title}
          </Link>
          {course.pinned ? (
            <span role="img" aria-label="Pinned" title="Pinned" className="text-accentink inline-flex shrink-0">
              <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          {course.favorite ? (
            <span role="img" aria-label="Favorite" title="Favorite" className="text-amberink inline-flex shrink-0">
              <Star className="h-3 w-3 fill-current" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          {state.processing ? (
            <span className="chip tint-neutral !px-2 !py-0 text-xs">
              <LoaderCircle className="h-3 w-3 animate-spin" strokeWidth={2} aria-hidden="true" />
              Processing
            </span>
          ) : null}
          {state.failedCount > 0 ? (
            <span className="chip tint-rose !px-2 !py-0 text-xs">
              <AlertTriangle className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              {state.failedCount} failed
            </span>
          ) : null}
        </div>
        <p className="text-muted mt-0.5 truncate text-xs tabular-nums">
          {course.topic_count} topic{course.topic_count === 1 ? "" : "s"}
          {folder ? ` · ${folder}` : ""} · {course.read_topics} of {course.topic_count} completed
        </p>
      </div>

      <div className="hidden w-28 shrink-0 sm:block">
        <MetricProgress kind="reading" value={readPct} />
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Link
          to={`/courses/${course.id}`}
          className="btn-primary !h-8 !px-3 !py-0 text-xs"
          onClick={recordVisit}
        >
          Continue
        </Link>
        {course.topic_count > 0 ? (
          <Link
            to={`/courses/${course.id}?tab=practice`}
            className="btn-ghost !h-8 !px-2.5 !py-0 text-xs"
            onClick={recordVisit}
          >
            Practice
          </Link>
        ) : null}
        <CourseMenu
          courseId={course.id}
          courseTitle={course.title}
          favorite={course.favorite}
          pinned={course.pinned}
          archived={course.archived}
          folder={folder}
          coverColor={course.cover_color}
          knownFolders={knownFolders}
          onUpdate={onUpdate}
          onDelete={onDelete}
          placement="down"
        />
      </div>
    </article>
  );
}
