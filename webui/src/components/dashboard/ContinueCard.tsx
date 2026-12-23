/* Prominent "Continue learning" banner for the dashboard.
 *
 * Responsibilities:
 * - Show the resolved course's cover art, course title, topic/draft-quiz
 *   context line, relative visit time, a progress bar driven by completed
 *   topics (or mastery when topic counts are unavailable), and Resume actions.
 * - Record the last-visited pointer on navigation, matching courseTheme's
 *   localStorage contract.
 *
 * Boundaries:
 * - Presentational only: the dashboard decides whether a real target exists
 *   (excluding archived courses outside the Archived tab) and renders nothing
 *   otherwise (no placeholder card).
 */

import { Link } from "react-router-dom";

import {
  coursePattern,
  monogram,
  recordLastVisited,
} from "../../courseTheme";
import { ProgressBar } from "../ui";
import { coverGradientFor } from "./coverPresets";

/** In-progress draft quiz metadata resolved from the progress endpoint. */
export interface ContinueDraftInfo {
  courseId: string;
  courseTitle: string;
  sessionId: string;
  answered: number;
  total: number;
}

/** Resolved "continue" target for the dashboard banner. */
export interface ContinueTarget {
  courseId: string;
  courseTitle: string;
  lastVisitedAt: number | null;
  topicId: string | null;
  topicTitle: string | null;
  draft: ContinueDraftInfo | null;
  /** Completed topic count from the resolved course summary, when available. */
  completedTopics?: number;
  /** Total topic count from the resolved course summary, when available. */
  topicCount?: number;
  /** Mastery percentage fallback when topic counts are unavailable. */
  masteryPct?: number | null;
  /** Chosen cover_color preset key, or null for Auto. */
  coverColor?: string | null;
}

/** Props for {@link ContinueCard}. */
export interface ContinueCardProps {
  /** Resolved target; guaranteed to have a real topic or a draft session. */
  target: ContinueTarget;
}

/** Short human relative timestamp ("just now", "12m ago", "yesterday"). */
function formatRelative(timestamp: number): string {
  const minutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days}d ago`;
}

/**
 * Render the prominent continue-learning banner.
 *
 * Args:
 *   target: Resolved last-visited topic and/or draft quiz session plus
 *     optional enriched course summary fields for progress/cover art.
 *
 * Returns:
 *   A banner section with cover art, context line, progress bar, and CTAs.
 */
export function ContinueCard({ target }: ContinueCardProps) {
  const pattern = coursePattern(target.courseTitle);
  const coverBackground = coverGradientFor(target.courseTitle, target.coverColor);
  const hasTopic = Boolean(target.topicId);
  const draft = target.draft;
  const draftFromOtherCourse = Boolean(draft && draft.courseId !== target.courseId);
  const topicHref = hasTopic
    ? `/courses/${target.courseId}?topic=${encodeURIComponent(target.topicId as string)}`
    : `/courses/${target.courseId}`;

  const recordResumeTopic = () =>
    recordLastVisited(target.courseId, {
      topicId: target.topicId,
      topicTitle: target.topicTitle,
    });
  const recordResumeQuiz = () => {
    if (draft) recordLastVisited(draft.courseId, { topicId: null, topicTitle: null });
  };
  const recordOpenCourse = () =>
    recordLastVisited(target.courseId, { topicId: null, topicTitle: null });

  const hasContextLine =
    Boolean(target.topicTitle) || target.lastVisitedAt !== null || Boolean(draft);

  // Prefer completed topics when the summary supplies a topic count; fall back
  // to mastery so older/partial payloads still show a meaningful bar.
  const hasTopicCount = typeof target.topicCount === "number";
  const hasMastery = typeof target.masteryPct === "number";
  const hasProgress = hasTopicCount || hasMastery;
  const completedTopics = target.completedTopics ?? 0;
  const topicCount = target.topicCount ?? 0;
  const masteryPct = hasMastery ? (target.masteryPct as number) : null;
  const progressPct =
    hasTopicCount && topicCount > 0
      ? Math.round((completedTopics / topicCount) * 100)
      : (masteryPct ?? 0);

  return (
    <section
      className="panel relative overflow-hidden"
      aria-label="Continue where you left off"
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.06]"
        style={{ backgroundImage: coverBackground }}
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-y-0 left-0 w-1"
        style={{ backgroundImage: coverBackground }}
        aria-hidden="true"
      />
      <div className="relative flex flex-col gap-4 p-4 pl-5 sm:flex-row sm:items-center sm:gap-5 sm:p-5 sm:pl-6">
        <span
          className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl text-base font-bold tracking-wide text-white shadow-sm"
          style={{ backgroundImage: coverBackground }}
          aria-hidden="true"
        >
          <span
            className="absolute inset-0 opacity-80"
            style={{
              backgroundImage: pattern.backgroundImage,
              backgroundSize: pattern.backgroundSize,
            }}
          />
          <span className="relative">{monogram(target.courseTitle)}</span>
        </span>

        <div className="min-w-0 flex-1">
          <p className="eyebrow text-accentink">Continue learning</p>
          <h2 className="text-ink mt-0.5 truncate text-lg font-semibold tracking-tight sm:text-xl">
            {target.courseTitle}
          </h2>
          {hasContextLine ? (
            <p className="text-muted mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
              {target.topicTitle ? (
                <span className="text-ink2 font-medium">{target.topicTitle}</span>
              ) : null}
              {target.topicTitle && target.lastVisitedAt !== null ? (
                <span className="text-faint" aria-hidden="true">
                  ·
                </span>
              ) : null}
              {target.lastVisitedAt !== null ? (
                <span>opened {formatRelative(target.lastVisitedAt)}</span>
              ) : null}
              {draft ? (
                <>
                  {target.topicTitle || target.lastVisitedAt !== null ? (
                    <span className="text-faint" aria-hidden="true">
                      ·
                    </span>
                  ) : null}
                  <span>
                    Draft quiz {draft.answered}/{draft.total} answered
                    {draftFromOtherCourse ? ` · ${draft.courseTitle}` : ""}
                  </span>
                </>
              ) : null}
            </p>
          ) : null}

          {hasProgress ? (
            <div className="mt-2.5 max-w-md">
              <div className="mb-1 flex items-center justify-between gap-3 text-[11px] tabular-nums">
                <span className="text-muted truncate">
                  {hasTopicCount
                    ? topicCount === 0
                      ? "No topics yet"
                      : `${completedTopics}/${topicCount} topics complete`
                    : "Course progress"}
                </span>
                <span className="text-ink2 shrink-0 font-medium">
                  {masteryPct !== null ? `${masteryPct}% mastered` : "—"}
                </span>
              </div>
              <ProgressBar pct={progressPct} />
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          {hasTopic ? (
            <>
              {draft ? (
                <Link
                  to={`/sessions/${draft.sessionId}`}
                  className="btn-ghost !h-8 !px-3 !py-0 text-xs"
                  onClick={recordResumeQuiz}
                >
                  Resume quiz
                </Link>
              ) : null}
              <Link
                to={topicHref}
                className="btn-primary !h-8 !px-3 !py-0 text-xs"
                onClick={recordResumeTopic}
              >
                Resume topic →
              </Link>
            </>
          ) : draft ? (
            <>
              <Link
                to={topicHref}
                className="btn-ghost !h-8 !px-3 !py-0 text-xs"
                onClick={recordOpenCourse}
              >
                Open course
              </Link>
              <Link
                to={`/sessions/${draft.sessionId}`}
                className="btn-primary !h-8 !px-3 !py-0 text-xs"
                onClick={recordResumeQuiz}
              >
                Resume quiz
              </Link>
            </>
          ) : (
            <Link
              to={topicHref}
              className="btn-primary !h-8 !px-3 !py-0 text-xs"
              onClick={recordOpenCourse}
            >
              Open course →
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
