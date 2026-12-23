/* Dashboard course card with cover art, course-wise stats, and actions.
 *
 * Responsibilities:
 * - Render the course cover mosaic (palette + geometric pattern + monogram),
 *   status badge, and optional Draft quiz pill.
 * - Show honest course-scoped stats: completed topics, mastery percentage,
 *   full-course quiz best score, and quiet missed/unseen counts.
 * - Provide the three-control footer: Open, Practice (when topics exist), and
 *   the overflow actions menu.
 *
 * Boundaries:
 * - Presentational only: navigation paths are built from the course id; delete
 *   is delegated to `onDelete`. Never reads the deprecated cross-scope
 *   `best_score`.
 */

import { Link } from "react-router-dom";

import {
  STATUS_META,
  coursePalette,
  coursePattern,
  monogram,
  recordLastVisited,
} from "../../courseTheme";
import type { CourseSummary } from "../../types";
import { CountUp } from "../motion";
import { ProgressBar } from "../ui";
import { CourseMenu } from "./CourseMenu";

/** Props for {@link CourseCard}. */
export interface CourseCardProps {
  /** Course summary carrying scope-aware stats. */
  course: CourseSummary;
  /** Delete handler forwarded to the overflow menu. */
  onDelete: (courseId: string) => Promise<void> | void;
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
 *
 * Returns:
 *   An `<article>` card ready to sit inside the staggered grid.
 */
export function CourseCard({ course, onDelete }: CourseCardProps) {
  const meta = STATUS_META[course.status];
  const palette = coursePalette(course.title);
  const pattern = coursePattern(course.title);
  const completedPct = course.topic_count
    ? Math.round((course.completed_topics / course.topic_count) * 100)
    : 0;
  const unseen = Math.max(0, course.question_count - course.questions_seen);
  // Quiet stat: only surface unseen questions once the course has activity.
  const showUnseen =
    unseen > 0 &&
    (course.status !== "not_started" || course.questions_seen > 0 || course.has_draft_session);

  // Opening/practicing from the card clears the saved topic pointer, matching
  // the previous dashboard behavior while course pages record real topic visits.
  const clearTopicPointer = () =>
    recordLastVisited(course.id, { topicId: null, topicTitle: null });

  const coverStyle = {
    backgroundImage: `radial-gradient(110% 130% at 10% 0%, rgb(255 255 255 / 0.22), transparent 55%), radial-gradient(90% 110% at 100% 100%, rgb(0 0 0 / 0.28), transparent 60%), linear-gradient(135deg, ${palette.from}, ${palette.to})`,
  };
  const patternStyle = {
    backgroundImage: pattern.backgroundImage,
    backgroundSize: pattern.backgroundSize,
  };
  const sheenStyle = {
    backgroundImage:
      "linear-gradient(112deg, transparent 30%, rgb(255 255 255 / 0.2) 46%, transparent 62%)",
  };

  return (
    <article className="panel panel-hover group flex h-full flex-col">
      {/* Cover clips its own children so the overflow menu below is never cut off. */}
      <div
        className="relative h-24 shrink-0 overflow-hidden rounded-t-[13px]"
        style={coverStyle}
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
        <span
          className={`chip ${meta.chip} absolute top-2.5 right-3 shadow-sm`}
          style={{ backgroundColor: "var(--surface)" }}
        >
          {meta.label}
        </span>
      </div>

      <div className="flex flex-1 flex-col p-4 pt-3.5">
        <Link
          to={`/courses/${course.id}`}
          className="text-ink hover:text-accentink line-clamp-2 text-[15px] leading-snug font-semibold transition"
          onClick={clearTopicPointer}
        >
          {course.title}
        </Link>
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
          <CourseMenu courseId={course.id} courseTitle={course.title} onDelete={onDelete} />
        </div>
      </div>
    </article>
  );
}
