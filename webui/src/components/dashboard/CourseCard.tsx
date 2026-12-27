/* Dashboard grid course card: colored course identity icon, title, overflow
 * menu, last-studied context, reading progress, unfinished-quiz indicator, and
 * Continue/Practice actions. Deliberately omits quiz mastery/full-quiz/missed/
 * unseen/reading-time statistics from the default card (they stay available
 * inside the course). */

import { AlertTriangle, BookOpen, ClipboardList, LoaderCircle, Pin, Star } from "lucide-react";
import { Link } from "react-router-dom";

import type { CourseUpdateInput } from "../../api";
import { monogram, recordLastVisited } from "../../courseTheme";
import { glassPointerHandlers } from "../../hooks/glassPointer";
import type { CourseSummary } from "../../types";
import { ProgressBar } from "../ui";
import { CourseMenu } from "./CourseMenu";
import { coverGlassStyle, coverPresetKey, coverSolidFor } from "./coverPresets";
import { deriveCourseSignals, formatLastStudied } from "./librarySignals";
import type { CourseSignals } from "./librarySignals";

/** Props for {@link CourseCard}. */
export interface CourseCardProps {
  /** Course summary carrying learning stats and library metadata. */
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
 * Render one compact dashboard course card.
 *
 * Args:
 *   course: Course summary with reading progress and library metadata.
 *   onDelete: Async delete handler for the overflow menu.
 *   onUpdate: Async course PATCH handler for menu actions.
 *   signals: Optional precomputed processing/failed signals.
 *   knownFolders: Folder suggestions for the overflow menu.
 *
 * Returns:
 *   An `<article>` card ready to sit inside the course grid.
 */
export function CourseCard({
  course,
  onDelete,
  onUpdate,
  signals,
  knownFolders = [],
}: CourseCardProps) {
  const state = signals ?? deriveCourseSignals(course, []);
  const folder = course.folder?.trim() || null;
  const readPct = course.topic_count
    ? Math.round((course.read_topics / course.topic_count) * 100)
    : 0;
  const recordVisit = () => recordLastVisited(course.id);
  const iconColor = coverSolidFor(course.title, course.cover_color);
  const glassStyle = coverGlassStyle(course.title, course.cover_color);
  const lastTopic = course.last_studied_topic_title?.trim() || null;
  const lastStudied = course.last_studied_at ? formatLastStudied(course.last_studied_at) : null;
  const readyToStart = course.topic_count > 0 && course.read_topics <= 0;
  const hasAttention = state.processing || state.failedCount > 0 || course.has_draft_session;

  return (
    <article
      className="panel liquid-glass panel-hover course-card group flex h-full flex-col p-4"
      data-view="grid"
      data-course-id={course.id}
      data-failed={state.failedCount > 0 ? "true" : undefined}
      style={
        state.failedCount > 0
          ? {
              ...glassStyle,
              borderLeftWidth: "3px",
              borderLeftColor: "var(--rose-ink)",
            }
          : glassStyle
      }
      {...glassPointerHandlers}
    >
      <div className="flex items-start gap-3">
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold tracking-wide text-white"
          style={{ backgroundColor: iconColor }}
          data-cover-preset={coverPresetKey(course.cover_color)}
          aria-hidden="true"
        >
          {monogram(course.title)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <Link
              to={`/courses/${course.id}`}
              className="text-ink hover:text-accentink line-clamp-2 min-w-0 flex-1 text-[15px] leading-snug font-semibold transition"
              onClick={recordVisit}
            >
              {course.title}
            </Link>
            <div className="flex shrink-0 items-center gap-1">
              {course.pinned ? (
                <span role="img" aria-label="Pinned" title="Pinned" className="text-accentink inline-flex">
                  <Pin className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                </span>
              ) : null}
              {course.favorite ? (
                <span role="img" aria-label="Favorite" title="Favorite" className="text-amberink inline-flex">
                  <Star className="h-3.5 w-3.5 fill-current" strokeWidth={2} aria-hidden="true" />
                </span>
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
          </div>
          <p className="text-muted mt-0.5 text-xs tabular-nums">
            {plural(course.topic_count, "topic")}
            {folder ? ` · ${folder}` : ""}
          </p>
        </div>
      </div>

      {lastTopic || lastStudied ? (
        <div className="mt-3 space-y-0.5">
          {lastTopic ? (
            <p className="text-ink2 flex items-center gap-1.5 truncate text-xs">
              <BookOpen
                className="text-faint h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="truncate">{lastTopic}</span>
            </p>
          ) : null}
          {lastStudied ? <p className="text-faint text-[11px]">{lastStudied}</p> : null}
        </div>
      ) : null}

      {hasAttention && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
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
          {course.has_draft_session ? (
            <span className="chip tint-amber !px-2 !py-0 text-xs">
              <ClipboardList className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              Unfinished quiz
            </span>
          ) : null}
        </div>
      )}

      {/* Push the reading state to the bottom so Ready to start / progress
          align across cards regardless of optional last-studied or chip rows. */}
      <div className="min-h-3 flex-1" aria-hidden="true" />

      <div className="mt-4">
        {course.topic_count === 0 ? (
          <p className="text-muted text-xs">No topics yet</p>
        ) : readyToStart ? (
          <p className="text-ink2 text-xs font-medium">Ready to start</p>
        ) : (
          <div>
            <ProgressBar pct={readPct} />
            <p className="text-muted mt-1.5 text-xs tabular-nums">
              {course.read_topics} of {course.topic_count}{" "}
              {course.topic_count === 1 ? "topic" : "topics"} read
            </p>
          </div>
        )}
      </div>

      <div className="border-line mt-3 flex items-center gap-2 border-t pt-3">
        <Link
          to={`/courses/${course.id}`}
          className="btn-primary !h-8 min-w-0 flex-1 !py-0 text-xs"
          onClick={recordVisit}
        >
          {course.read_topics > 0 ? "Continue" : "Start"}
        </Link>
        {course.topic_count > 0 ? (
          <Link
            to={`/courses/${course.id}?tab=practice`}
            className="btn-ghost !h-8 shrink-0 !px-3 !py-0 text-xs"
            onClick={recordVisit}
          >
            Practice
          </Link>
        ) : null}
      </div>
    </article>
  );
}
