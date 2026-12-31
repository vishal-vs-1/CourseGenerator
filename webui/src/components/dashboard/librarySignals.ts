/* Pure helpers that derive dashboard course state and display strings.
 *
 * Responsibilities:
 * - Derive processing/failed signals for one course from its job counts and
 *   the recent builds returned by the active-builds endpoint.
 * - Format remaining reading minutes and the last-studied timestamp for cards
 *   and compact rows, tolerating missing/null legacy payload fields.
 *
 * Boundaries:
 * - No React state, no fetching, and no mutations; every function is pure and
 *   safe to call with partial API data.
 */

import type { BuildProgress, CourseSummary } from "../../types";

/** Job states that mean ingestion/enrichment work is still in flight. */
export const ACTIVE_JOB_STATES = [
  "pending",
  "media_pending",
  "ingested",
  "extracted",
  "enriched",
  "ocr_pending",
] as const;

/** Derived processing/failure state for one course on the dashboard. */
export interface CourseSignals {
  /** True when a build is running or any pipeline job is in an active state. */
  processing: boolean;
  /** Total failure signals: dead source jobs plus recent failed builds. */
  failedCount: number;
  /** Sum of active pipeline job counts for the course. */
  activeJobs: number;
  /** Count of source jobs in the terminal "dead" (failed) state. */
  deadJobs: number;
  /** Count of recent builds reported as failed for this course. */
  failedBuilds: number;
  /** Count of builds currently running for this course. */
  runningBuilds: number;
}

/** Neutral signal used when no builds were supplied (e.g. standalone cards). */
export const EMPTY_COURSE_SIGNALS: CourseSignals = {
  processing: false,
  failedCount: 0,
  activeJobs: 0,
  deadJobs: 0,
  failedBuilds: 0,
  runningBuilds: 0,
};

/** Minimal course activity fields needed to decide whether study started. */
export type CourseActivity = Pick<
  CourseSummary,
  | "status"
  | "read_topics"
  | "completed_topics"
  | "has_draft_session"
  | "sessions_submitted"
  | "questions_seen"
  | "last_studied_at"
  | "last_studied_topic_id"
  | "last_studied_topic_title"
>;

/**
 * Report whether a learner has started a course.
 *
 * Reading completion (`read_topics`) is only one activity signal. Viewing a
 * topic, starting or submitting a quiz, or having an unfinished quiz session
 * also means the course has been started and must not show "Ready to start".
 *
 * Args:
 *   course: Course activity summary from the library API.
 *
 * Returns:
 *   True when any reading or quiz activity exists; false for untouched courses.
 */
export function courseHasStarted(course: CourseActivity): boolean {
  return (
    course.status !== "not_started" ||
    course.read_topics > 0 ||
    course.completed_topics > 0 ||
    course.has_draft_session ||
    course.sessions_submitted > 0 ||
    course.questions_seen > 0 ||
    Boolean(course.last_studied_at) ||
    Boolean(course.last_studied_topic_id) ||
    Boolean(course.last_studied_topic_title?.trim())
  );
}

/** Safely read a non-negative integer count from a possibly partial map. */
function safeCount(counts: Record<string, number> | undefined, key: string): number {
  const raw = counts?.[key];
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

/**
 * Derive processing/failed signals for one course.
 *
 * Args:
 *   course: Course summary exposing `id` and `job_counts`.
 *   builds: Recent build progress records from `/api/builds/active`.
 *
 * Returns:
 *   Aggregated signal counts; dead source jobs and failed recent builds both
 *   contribute to `failedCount` so the Failed tab surfaces either failure kind.
 */
export function deriveCourseSignals(
  course: Pick<CourseSummary, "id" | "job_counts">,
  builds: readonly BuildProgress[],
): CourseSignals {
  const activeJobs = ACTIVE_JOB_STATES.reduce(
    (sum, state) => sum + safeCount(course.job_counts, state),
    0,
  );
  const deadJobs = safeCount(course.job_counts, "dead");
  let runningBuilds = 0;
  let failedBuilds = 0;
  for (const build of builds) {
    if (build.course_id !== course.id) continue;
    if (build.status === "running") runningBuilds += 1;
    else if (build.status === "failed") failedBuilds += 1;
  }
  return {
    processing: runningBuilds > 0 || activeJobs > 0,
    failedCount: deadJobs + failedBuilds,
    activeJobs,
    deadJobs,
    failedBuilds,
    runningBuilds,
  };
}

/**
 * Format remaining reading minutes for card metadata.
 *
 * Args:
 *   minutes: Estimated reading minutes left; may be null/undefined/missing.
 *
 * Returns:
 *   `"No reading left"` when exhausted, `"~N min left"` when positive, or
 *   `null` when the value is missing so callers can omit the stat gracefully.
 */
export function formatRemainingReading(minutes: number | null | undefined): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return null;
  if (minutes <= 0) return "No reading left";
  return `~${Math.max(1, Math.round(minutes))} min left`;
}

/**
 * Format the last-studied timestamp as a relative label or short date.
 *
 * Args:
 *   iso: ISO timestamp from the API, or null/undefined when never studied.
 *   now: Injectable clock in epoch milliseconds (defaults to current time).
 *
 * Returns:
 *   `"Not studied yet"` for missing/invalid timestamps, otherwise a phrase
 *   such as `"Last studied 2h ago"` or `"Last studied Mar 5"`.
 */
export function formatLastStudied(
  iso: string | null | undefined,
  now: number = Date.now(),
): string {
  if (!iso) return "Not studied yet";
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return "Not studied yet";
  const elapsedMs = Math.max(0, now - timestamp);
  const minutes = Math.floor(elapsedMs / 60000);
  if (minutes < 1) return "Last studied just now";
  if (minutes < 60) return `Last studied ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Last studied ${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `Last studied ${days}d ago`;
  const studied = new Date(timestamp);
  const current = new Date(now);
  const sameYear = studied.getFullYear() === current.getFullYear();
  const formatted = studied.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `Last studied ${formatted}`;
}
