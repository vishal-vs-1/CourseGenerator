/* Compact "Continue" row for the dashboard: course identity, last topic or
 * active draft, and one-click Resume actions. */

import { Link } from "react-router-dom";

import { monogram, recordLastVisited } from "../../courseTheme";
import { coverSolidFor } from "./coverPresets";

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
  /** Kept for compatibility with older callers. */
  completedTopics?: number;
  topicCount?: number;
  masteryPct?: number | null;
  coverColor?: string | null;
}

/** Props for {@link ContinueCard}. */
export interface ContinueCardProps {
  target: ContinueTarget;
}

/**
 * Render the compact continue row.
 *
 * Args:
 *   target: Resolved last-visited topic and/or draft quiz session.
 *
 * Returns:
 *   A compact row with a single Resume action.
 */
export function ContinueCard({ target }: ContinueCardProps) {
  const hasTopic = Boolean(target.topicId);
  const draft = target.draft;
  const topicHref = hasTopic
    ? `/courses/${target.courseId}?topic=${encodeURIComponent(target.topicId as string)}`
    : `/courses/${target.courseId}`;
  const resumeHref = hasTopic
    ? topicHref
    : draft
      ? `/sessions/${draft.sessionId}`
      : `/courses/${target.courseId}`;
  const context = target.topicTitle
    ? target.topicTitle
    : draft
      ? `Saved quiz · ${draft.answered} of ${draft.total} answered`
      : null;
  const iconColor = coverSolidFor(target.courseTitle, target.coverColor);

  return (
    <section className="panel flex items-center gap-3 px-4 py-3" aria-label="Continue">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold text-white"
        style={{ backgroundColor: iconColor }}
        aria-hidden="true"
      >
        {monogram(target.courseTitle)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-ink truncate text-sm font-semibold">{target.courseTitle}</p>
        {context ? <p className="text-muted truncate text-xs">{context}</p> : null}
      </div>
      {draft && hasTopic ? (
        <Link
          to={`/sessions/${draft.sessionId}`}
          className="btn-ghost inline-flex shrink-0 !h-8 !px-3 !py-0 text-xs"
          onClick={() => recordLastVisited(draft.courseId)}
        >
          Resume quiz
        </Link>
      ) : null}
      <Link
        to={resumeHref}
        className="btn-primary shrink-0 !h-8 !px-3 !py-0 text-xs"
        onClick={() => recordLastVisited(target.courseId)}
      >
        Resume →
      </Link>
    </section>
  );
}
