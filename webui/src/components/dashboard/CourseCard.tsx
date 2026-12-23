/* Dashboard grid course card with cover art, course-wise stats, and actions.
 *
 * Responsibilities:
 * - Render the course cover (chosen `cover_color` preset or deterministic
 *   title palette, geometric pattern, monogram), status badge, favorite/pin
 *   indicators, and optional Draft quiz pill.
 * - Show honest course-scoped stats: completed topics, mastery percentage,
 *   full-course quiz best score, quiet missed/unseen counts, remaining reading
 *   time, and last-studied timestamp.
 * - Surface folder membership and processing/failed signals separately from
 *   the learner status chip (rose left border + "N failed" badge).
 * - Provide the footer controls: Open, Practice (when topics exist), and the
 *   overflow actions menu.
 *
 * Boundaries:
 * - Presentational only: navigation paths are built from the course id;
 *   mutations are delegated to `onUpdate`/`onDelete`, and cover colors never
 *   read `best_score` or force spaced-review UI.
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
import { CountUp } from "../motion";
import { ProgressBar } from "../ui";
import { CourseMenu } from "./CourseMenu";
import { coverGradientFor, coverPresetKey } from "./coverPresets";
import {
  deriveCourseSignals,
  formatLastStudied,
  formatRemainingReading,
} from "./librarySignals";
import type { CourseSignals } from "./librarySignals";

/** Props for {@link CourseCard}. */
export interface CourseCardProps {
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
 * Render one dashboard course card.
 *
 * Args:
 *   course: Course summary with scope-aware learning stats.
 *   onDelete: Async delete handler for the overflow menu.
 *   onUpdate: Async course PATCH handler for menu actions.
 *   signals: Optional precomputed processing/failed signals.
 *   knownFolders: Folder suggestions for the overflow menu.
 *
 * Returns:
 *   An `<article>` card ready to sit inside the staggered grid.
 */
export function CourseCard({
  course,
  onDelete,
  onUpdate,
  signals,
  knownFolders = [],
}: CourseCardProps) {
  const state = signals ?? deriveCourseSignals(course, []);
  const meta = STATUS_META[course.status];
  const pattern = coursePattern(course.title);
  const folder = course.folder?.trim() || null;
  const completedPct = course.topic_count
    ? Math.round((course.completed_topics / course.topic_count) * 100)
    : 0;
  const unseen = Math.max(0, course.question_count - course.questions_seen);
  // Quiet stat: only surface unseen questions once the course has activity.
  const showUnseen =
    unseen > 0 &&
    (course.status !== "not_started" || course.questions_seen > 0 || course.has_draft_session);
  const remainingLabel = formatRemainingReading(course.remaining_read_minutes);
  const lastStudiedLabel = formatLastStudied(course.last_studied_at);
  const hasChips = Boolean(folder) || state.processing || state.failedCount > 0;

  // Opening/practicing from the card clears the saved topic pointer, matching
  // the previous dashboard behavior while course pages record real topic visits.
  const clearTopicPointer = () =>
    recordLastVisited(course.id, { topicId: null, topicTitle: null });

  const coverStyle = { backgroundImage: coverGradientFor(course.title, course.cover_color) };
  const patternStyle = {
    backgroundImage: pattern.backgroundImage,
    backgroundSize: pattern.backgroundSize,
  };
  const sheenStyle = {
    backgroundImage:
      "linear-gradient(112deg, transparent 30%, rgb(255 255 255 / 0.2) 46%, transparent 62%)",
  };

  return (
    <article
      className="panel panel-hover group flex h-full flex-col"
      data-view="grid"
      data-course-id={course.id}
      data-failed={state.failedCount > 0 ? "true" : undefined}
      // Inline style guarantees the rose failure edge overrides the panel border.
      style={
        state.failedCount > 0
          ? { borderLeftWidth: "3px", borderLeftColor: "var(--rose-ink)" }
          : undefined
      }
    >
      {/* Cover clips its own children so the overflow menu below is never cut off. */}
      <div
        className="relative h-24 shrink-0 overflow-hidden rounded-t-[13px]"
        style={coverStyle}
        data-cover-preset={coverPresetKey(course.cover_color)}
      >
        <div
          className="pointer-events-none absolute -inset-3 opacity-90 transition-transform duration-500 ease-out motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:scale-105"
          style={patternStyle}
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500 group-hover:opacity-100"
          style={sheenStyle}
          aria-hidden="true"
        />
        <span
          className="pointer-events-none absolute -right-1 -bottom-4 text-7xl leading-none font-black tracking-tight text-white/10 select-none"
          aria-hidden="true"
        >
          {monogram(course.title)}
        </span>
        <span
          className="absolute bottom-3 left-3.5 flex h-9 w-9 items-center justify-center rounded-lg bg-white/20 text-sm font-bold tracking-wide text-white ring-1 ring-white/25 backdrop-blur-sm"
          aria-hidden="true"
        >
          {monogram(course.title)}
        </span>
        {course.has_draft_session ? (
          <span className="chip tint-amber absolute top-2.5 left-3 shadow-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
            Draft quiz
          </span>
        ) : null}
        <div className="absolute top-2.5 right-3 flex items-center gap-1.5">
          {course.pinned ? (
            <span
              role="img"
              aria-label="Pinned"
              title="Pinned"
              className="flex h-5 w-5 items-center justify-center rounded-full shadow-sm"
              style={{ backgroundColor: "var(--surface)", color: "var(--accent-ink)" }}
            >
              <Pin className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          {course.favorite ? (
            <span
              role="img"
              aria-label="Favorite"
              title="Favorite"
              className="flex h-5 w-5 items-center justify-center rounded-full shadow-sm"
              style={{ backgroundColor: "var(--surface)", color: "var(--amber-ink)" }}
            >
              <Star className="h-3 w-3 fill-current" strokeWidth={2} aria-hidden="true" />
            </span>
          ) : null}
          <span
            className={`chip ${meta.chip} shadow-sm`}
            style={{ backgroundColor: "var(--surface)" }}
          >
            {meta.label}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4 pt-3.5">
        <Link
          to={`/courses/${course.id}`}
          className="text-ink hover:text-accentink line-clamp-2 text-[15px] leading-snug font-semibold transition"
          onClick={clearTopicPointer}
        >
          {course.title}
        </Link>

        {hasChips ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {folder ? (
              <span className="chip tint-neutral !px-2 !py-0 text-[10px]">
                <Folder className="h-3 w-3" strokeWidth={1.9} aria-hidden="true" />
                {folder}
              </span>
            ) : null}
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
          </div>
        ) : null}

        <p className="text-muted mt-1 text-xs tabular-nums">
          {plural(course.topic_count, "topic")} · {plural(course.source_count, "source")} ·{" "}
          {plural(course.question_count, "question")}
        </p>

        <div className="mt-3.5">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-muted min-w-0 truncate">
              {course.topic_count === 0
                ? "No topics yet"
                : `${course.completed_topics}/${course.topic_count} topics complete`}
            </span>
            <span className="text-ink2 shrink-0 font-medium tabular-nums">
              {course.mastery_pct !== null ? (
                <CountUp value={course.mastery_pct} suffix="% mastered" />
              ) : (
                "—"
              )}
            </span>
          </div>
          <ProgressBar pct={completedPct} />
        </div>

        <div className="text-muted mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums">
          <span
            className={
              course.full_quiz_best_score !== null ? "text-ink2 font-medium" : undefined
            }
          >
            {course.full_quiz_best_score !== null
              ? `Full quiz: ${course.full_quiz_best_score}% best`
              : "No full quiz yet"}
          </span>
          {course.questions_missed > 0 ? (
            <>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span>Missed: {course.questions_missed}</span>
            </>
          ) : null}
          {showUnseen ? (
            <>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span>Unseen: {unseen}</span>
            </>
          ) : null}
        </div>

        <div className="text-muted mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums">
          {remainingLabel ? (
            <>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {remainingLabel}
              </span>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
            </>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <History className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {lastStudiedLabel}
          </span>
        </div>

        {/* Flexible spacer keeps footers aligned while guaranteeing a minimum gap. */}
        <div className="min-h-3 flex-1" aria-hidden="true" />

        <div className="border-line flex items-center gap-2 border-t pt-3.5">
          <Link
            to={`/courses/${course.id}`}
            className="btn-primary !h-8 min-w-0 flex-1 !py-0 text-xs"
            onClick={clearTopicPointer}
          >
            Open
          </Link>
          {course.topic_count > 0 ? (
            <Link
              to={`/courses/${course.id}/quiz`}
              className="btn-ghost !h-8 shrink-0 !px-3 !py-0 text-xs"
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
      </div>
    </article>
  );
}
