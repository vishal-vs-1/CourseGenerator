/* Course workspace header: breadcrumb, monogram cover, title, status/build/
 * failure chips, honest scope-aware progress summary (topics complete,
 * course-wide mastery, full-course quiz best when available, question count),
 * Curate content action, Flashcards link, multi-format Export menu, Practice
 * CTA, refresh button, and the Learn/Materials/Generate/Practice/More tablist
 * with a sliding active underline. Purely presentational; CoursePage owns
 * routing, refresh requests, and detail state. */

import { Layers, Pencil, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";

import { STATUS_META, monogram } from "../../courseTheme";
import type { CourseDetail } from "../../types";
import { ExportMenu } from "../features/ExportMenu";
import { CountUp, SlidingUnderline } from "../motion";
import type { SegmentedOption } from "../motion";
import { Spinner } from "../ui";
import type { View } from "./useCourseData";

/** Workspace tab options for the header underline tab bar. */
const COURSE_VIEW_TABS: Array<SegmentedOption<View>> = [
  { value: "learn", label: "Learn" },
  { value: "materials", label: "Materials" },
  { value: "generate", label: "Generate" },
  { value: "practice", label: "Practice" },
  { value: "more", label: "More" },
];

export interface CourseHeaderProps {
  courseId: string;
  detail: CourseDetail;
  /** Deterministic cover gradient derived from the course title. */
  palette: { from: string; to: string };
  /** Number of dead sources shown in the failure chip. */
  deadCount: number;
  /** True while a cancel request is in flight or has been requested. */
  cancelling: boolean;
  /** True while a manual refresh is running; disables the refresh button. */
  refreshing: boolean;
  view: View;
  onRefresh: () => void | Promise<void>;
  onSetView: (view: View) => void;
  /** Open the curation slide-over for topics, notes, and questions. */
  onOpenCuration: () => void;
}

/**
 * Render the course header and workspace tab switcher.
 *
 * Args:
 *   courseId: Active course id for the Practice/Flashcards links and exports.
 *   detail: Course detail supplying title, status, counts, and build progress.
 *   palette: Cover gradient colors.
 *   deadCount: Failed source count for the warning chip.
 *   cancelling: Whether cancellation has been requested.
 *   refreshing: Whether the refresh request is in flight.
 *   view: Active tab.
 *   onRefresh: Reload the course detail.
 *   onSetView: Switch the active tab (updates `?tab=`).
 *   onOpenCuration: Open the CurationPanel slide-over.
 *
 * Returns:
 *   The header element with breadcrumb, title block, actions, and tabs.
 */
export function CourseHeader({
  courseId,
  detail,
  palette,
  deadCount,
  cancelling,
  refreshing,
  view,
  onRefresh,
  onSetView,
  onOpenCuration,
}: CourseHeaderProps) {
  const statusMeta = STATUS_META[detail.status];
  const buildProgress = detail.build_progress;
  const practiceLabel =
    detail.status === "complete"
      ? "Practice again"
      : detail.status === "started"
        ? "Continue practice"
        : "Practice";
  // Defensive fallbacks keep the header readable if an older cached detail
  // payload predates the scope-aware stats fields.
  const completedTopics = detail.completed_topics ?? 0;
  const topicCount = detail.topic_count ?? 0;
  const questionCount = detail.question_count ?? 0;
  const masteryPct = detail.mastery_pct ?? null;
  const fullQuizBest = detail.full_quiz_best_score ?? null;

  return (
    <header>
      <p className="text-muted flex items-center gap-1.5 text-sm">
        <Link to="/" className="hover:text-ink transition">
          Courses
        </Link>
        <span className="text-faint">/</span>
        <span className="text-ink2 truncate">{detail.course.title}</span>
      </p>

      <div className="mt-3 flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <span
            className="text-accent-contrast flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-sm font-bold tracking-wide shadow-sm"
            style={{
              backgroundImage: `linear-gradient(135deg, ${palette.from}, ${palette.to})`,
            }}
            aria-hidden="true"
          >
            {monogram(detail.course.title)}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-ink text-3xl font-semibold tracking-tight sm:text-4xl">
                {detail.course.title}
              </h1>
              <span className={`chip ${statusMeta.chip}`}>{statusMeta.label}</span>
              {detail.building ? (
                <span className="chip tint-indigo">
                  <Spinner className="h-3 w-3" />{" "}
                  {cancelling || buildProgress?.cancel_requested
                    ? "Cancelling…"
                    : `${buildProgress?.mode === "regenerate" ? "Regenerating" : "Building"}${
                        buildProgress?.status === "running"
                          ? ` ${buildProgress.percent}%`
                          : "…"
                      }`}
                </span>
              ) : null}
              {deadCount > 0 ? <span className="chip tint-rose">{deadCount} failed</span> : null}
            </div>
            {/* Progress stays scope-honest: completion counts, course-wide
                mastery, and the full-course quiz best only (never mixed/topic
                scores, and never the deprecated cross-scope best_score). */}
            <p className="text-muted mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm tabular-nums">
              <span>
                {completedTopics} / {topicCount} topic{topicCount === 1 ? "" : "s"} complete
              </span>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span title="Share of all course questions answered correctly on the latest attempt">
                {masteryPct === null ? (
                  "— mastered"
                ) : (
                  <CountUp value={masteryPct} durationMs={500} suffix="% mastered" />
                )}
              </span>
              {fullQuizBest !== null ? (
                <>
                  <span className="text-faint" aria-hidden="true">
                    ·
                  </span>
                  <span title="Best score on a quiz covering the full question bank">
                    Full quiz best {fullQuizBest}%
                  </span>
                </>
              ) : null}
              {questionCount > 0 ? (
                <>
                  <span className="text-faint" aria-hidden="true">
                    ·
                  </span>
                  <span title="Questions in this course">
                    {questionCount} question{questionCount === 1 ? "" : "s"}
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
          {detail.topic_count > 0 ? (
            <Link
              to={`/courses/${courseId}/flashcards`}
              className="btn-ghost !px-3 !py-2.5 text-xs"
              title="Study flashcards from notes and quiz questions"
            >
              <Layers className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              Flashcards
            </Link>
          ) : null}
          <button
            type="button"
            className="btn-ghost !px-3 !py-2.5 text-xs"
            onClick={onOpenCuration}
            title="Curate content — edit topics, notes, questions, and regenerate"
          >
            <Pencil className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Curate
          </button>
          <ExportMenu courseId={courseId} courseTitle={detail.course.title} />
          <Link to={`/courses/${courseId}/quiz`} className="btn-primary !py-2.5">
            {practiceLabel}
          </Link>
          <button
            type="button"
            className="btn-ghost !px-3 !py-2.5"
            disabled={refreshing}
            onClick={() => void onRefresh()}
            aria-label="Refresh course"
            title="Refresh course"
          >
            {refreshing ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <div className="border-line mt-5 overflow-x-auto border-b">
        <SlidingUnderline<View>
          options={COURSE_VIEW_TABS}
          value={view}
          onChange={onSetView}
          ariaLabel="Course views"
        />
      </div>
    </header>
  );
}
