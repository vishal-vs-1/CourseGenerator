/* Dense single/two-line list row for the dashboard's List view.
 *
 * Responsibilities:
 * - Render a compact course row with cover monogram, title, favorite/pin
 *   indicators, learner status chip, folder chip, processing/failed pills,
 *   mastery/topic/source counts, remaining reading time, last-studied label,
 *   Open/Practice actions, and the overflow menu.
 * - Mirror the grid card's failure emphasis (rose left border + "N failed"
 *   badge) so list view never hides failed sources/builds.
 *
 * Boundaries:
 * - Presentational only: navigation paths come from the course id and all
 *   mutations are delegated to `onUpdate`/`onDelete`.
 */

import { AlertTriangle, Clock, Folder, History, LoaderCircle, Pin, Star } from "lucide-react";
import { Link } from "react-router-dom";

import type { CourseUpdateInput } from "../../api";
import {
  STATUS_META,
  coursePattern,
  monogram,
  recordLastVisited,
} from "../../courseTheme";
import type { CourseSummary } from "../../types";
import { CourseMenu } from "./CourseMenu";
import { coverGradientFor, coverPresetKey } from "./coverPresets";
import {
  deriveCourseSignals,
  formatLastStudied,
  formatRemainingReading,
} from "./librarySignals";
import type { CourseSignals } from "./librarySignals";

/** Props for {@link CompactCourseRow}. */
export interface CompactCourseRowProps {
  /** Course summary carrying scope-aware stats and library metadata. */
  course: CourseSummary;
  /** Delete handler forwarded to the overflow menu. */
  onDelete: (courseId: string) => Promise<void> | void;
  /** Apply one course PATCH (favorite, rename, folder, cover, archive, pin). */
  onUpdate: (courseId: string, patch: CourseUpdateInput) => Promise<void>;
  /** Precomputed processing/failed signals; derived locally when omitted. */
  signals?: CourseSignals;
  /** Existing folder names suggested in the menu's move-to-folder input. */
  knownFolders?: string[];
}

/** Format a count with a simple English plural suffix. */
function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/**
 * Render one dense dashboard list row.
 *
 * Args:
 *   course: Course summary with scope-aware learning stats.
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
  const meta = STATUS_META[course.status];
  const pattern = coursePattern(course.title);
  const folder = course.folder?.trim() || null;
  const remainingLabel = formatRemainingReading(course.remaining_read_minutes);
  const lastStudiedLabel = formatLastStudied(course.last_studied_at);

  // Opening/practicing from the row clears the saved topic pointer, matching
  // the grid card while course pages record real topic visits.
  const clearTopicPointer = () =>
    recordLastVisited(course.id, { topicId: null, topicTitle: null });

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
        className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg text-[11px] font-bold tracking-wide text-white shadow-sm"
        style={{ backgroundImage: coverGradientFor(course.title, course.cover_color) }}
        data-cover-preset={coverPresetKey(course.cover_color)}
        aria-hidden="true"
      >
        <span
          className="absolute inset-0 opacity-80"
          style={{
            backgroundImage: pattern.backgroundImage,
            backgroundSize: pattern.backgroundSize,
          }}
        />
        <span className="relative">{monogram(course.title)}</span>
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to={`/courses/${course.id}`}
            className="text-ink hover:text-accentink min-w-0 truncate text-sm font-semibold transition"
            onClick={clearTopicPointer}
          >
            {course.title}
          </Link>
          {course.pinned ? (
            <span
              role="img"
              aria-label="Pinned"
              title="Pinned"
              className="text-accentink inline-flex shrink-0"
            >
              <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          {course.favorite ? (
            <span
              role="img"
              aria-label="Favorite"
              title="Favorite"
              className="text-amberink inline-flex shrink-0"
            >
              <Star className="h-3 w-3 fill-current" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          <span className={`chip ${meta.chip} !px-2 !py-0 text-[10px]`}>{meta.label}</span>
          {state.processing ? (
            <span className="chip tint-sky !px-2 !py-0 text-[10px]">
              <LoaderCircle
                className="h-3 w-3 animate-spin"
                strokeWidth={2}
                aria-hidden="true"
              />
              Processing
            </span>
          ) : null}
          {state.failedCount > 0 ? (
            <span className="chip tint-rose !px-2 !py-0 text-[10px]">
              <AlertTriangle className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              {state.failedCount} failed
            </span>
          ) : null}
          {folder ? (
            <span className="chip tint-neutral !px-2 !py-0 text-[10px]">
              <Folder className="h-3 w-3" strokeWidth={1.9} aria-hidden="true" />
              {folder}
            </span>
          ) : null}
        </div>

        <div className="text-muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums">
          <span>
            {plural(course.topic_count, "topic")} · {plural(course.source_count, "source")}
          </span>
          <span className="text-faint" aria-hidden="true">
            ·
          </span>
          <span className="text-ink2 font-medium">
            {course.mastery_pct !== null ? `${course.mastery_pct}% mastered` : "—"}
          </span>
          {remainingLabel ? (
            <>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {remainingLabel}
              </span>
            </>
          ) : null}
          <span className="text-faint" aria-hidden="true">
            ·
          </span>
          <span className="inline-flex items-center gap-1">
            <History className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {lastStudiedLabel}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Link
          to={`/courses/${course.id}`}
          className="btn-primary !h-8 !px-3 !py-0 text-xs"
          onClick={clearTopicPointer}
        >
          Open
        </Link>
        {course.topic_count > 0 ? (
          <Link
            to={`/courses/${course.id}/quiz`}
            className="btn-ghost !h-8 !px-2.5 !py-0 text-xs"
            onClick={clearTopicPointer}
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
