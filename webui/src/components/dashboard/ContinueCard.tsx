/* Slim "Continue where you left off" row for the dashboard.
 *
 * Responsibilities:
 * - Show the resolved course monogram, topic title (or course title for a
 *   draft-only target), relative visit time, draft-quiz progress, and the
 *   Resume topic / Resume quiz actions.
 * - Record the last-visited pointer on navigation, matching courseTheme's
 *   localStorage contract.
 *
 * Boundaries:
 * - Presentational only: the dashboard decides whether a real target exists
 *   and renders nothing otherwise (no placeholder card).
 */

import { Link } from "react-router-dom";

import {
  coursePalette,
  coursePattern,
  monogram,
  recordLastVisited,
} from "../../courseTheme";

/** In-progress draft quiz metadata resolved from the progress endpoint. */
export interface ContinueDraftInfo {
  courseId: string;
  courseTitle: string;
  sessionId: string;
  answered: number;
  total: number;
}

/** Resolved "continue" target for the dashboard row. */
export interface ContinueTarget {
  courseId: string;
  courseTitle: string;
  lastVisitedAt: number | null;
  topicId: string | null;
  topicTitle: string | null;
  draft: ContinueDraftInfo | null;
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
 * Render the slim one-row continue card.
 *
 * Args:
 *   target: Resolved last-visited topic and/or draft quiz session.
 *
 * Returns:
 *   A compact section with monogram, context line, and resume actions.
 */
export function ContinueCard({ target }: ContinueCardProps) {
  const palette = coursePalette(target.courseTitle);
  const pattern = coursePattern(target.courseTitle);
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

  return (
    <section
      className="panel relative overflow-hidden"
      aria-label="Continue where you left off"
    >
      <div
        className="pointer-events-none absolute inset-y-0 left-0 w-1"
        style={{
          backgroundImage: `linear-gradient(180deg, ${palette.from}, ${palette.to})`,
        }}
        aria-hidden="true"
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pr-3 pl-4 sm:flex-nowrap sm:py-3 sm:pr-4 sm:pl-5">
        <span
          className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl text-xs font-bold tracking-wide text-white shadow-sm"
          style={{
            backgroundImage: `linear-gradient(135deg, ${palette.from}, ${palette.to})`,
          }}
          aria-hidden="true"
        >
          <span
            className="absolute inset-0 opacity-90"
            style={{
              backgroundImage: pattern.backgroundImage,
              backgroundSize: pattern.backgroundSize,
            }}
          />
          <span className="relative">{monogram(target.courseTitle)}</span>
        </span>

        <div className="min-w-0 flex-1">
          <p className="eyebrow text-accentink">Continue where you left off</p>
          <p className="text-ink mt-0.5 truncate text-sm font-semibold">
            {target.topicTitle ?? target.courseTitle}
          </p>
          {hasContextLine ? (
            <p className="text-muted mt-0.5 truncate text-xs">
              {target.topicTitle ? <span>{target.courseTitle}</span> : null}
              {target.topicTitle && target.lastVisitedAt !== null ? (
                <span className="text-faint"> · </span>
              ) : null}
              {target.lastVisitedAt !== null ? (
                <span>opened {formatRelative(target.lastVisitedAt)}</span>
              ) : null}
              {draft ? (
                <>
                  {target.topicTitle || target.lastVisitedAt !== null ? (
                    <span className="text-faint"> · </span>
                  ) : null}
                  <span>
                    Draft quiz {draft.answered}/{draft.total} answered
                    {draftFromOtherCourse ? ` · ${draft.courseTitle}` : ""}
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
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
