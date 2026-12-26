/* "Continue learning" section for the dashboard: one reading row (last visited
 * topic) plus one row per unfinished practice quiz, each with an explicit,
 * visually distinct one-click resume action. */

import { BookOpen, ClipboardList } from "lucide-react";
import { Link } from "react-router-dom";

import { monogram, recordLastVisited } from "../../courseTheme";
import { coverSolidFor } from "./coverPresets";

/** Last reading position the dashboard can offer to resume. */
export interface ContinueReadingInfo {
  courseId: string;
  courseTitle: string;
  topicId: string;
  topicTitle: string | null;
  coverColor?: string | null;
}

/** In-progress draft quiz metadata resolved from the progress endpoint. */
export interface ContinueDraftInfo {
  courseId: string;
  courseTitle: string;
  sessionId: string;
  answered: number;
  total: number;
  coverColor?: string | null;
}

/** Resolved continue targets shown in the dashboard section. */
export interface ContinueState {
  reading: ContinueReadingInfo | null;
  drafts: ContinueDraftInfo[];
}

/** Props for {@link ContinueCard}. */
export interface ContinueCardProps {
  /** Last reading target, or null when every course is untouched. */
  reading?: ContinueReadingInfo | null;
  /** Unfinished practice quiz drafts across candidate courses. */
  drafts?: ContinueDraftInfo[];
}

/**
 * Render the "Continue learning" section with aligned reading and quiz rows.
 *
 * Args:
 *   reading: Resolved last-visited topic row, if any.
 *   drafts: Unfinished draft quiz rows.
 *
 * Returns:
 *   A labeled section with one row per resumable activity, or null when there
 *   is nothing to resume.
 */
export function ContinueCard({ reading = null, drafts = [] }: ContinueCardProps) {
  if (!reading && drafts.length === 0) return null;

  return (
    <section className="panel overflow-hidden" aria-label="Continue learning">
      <h2 className="text-ink border-line border-b px-4 py-2.5 text-sm font-semibold">
        Continue learning
      </h2>
      <ul className="divide-line divide-y">
        {reading ? (
          <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold text-white"
              style={{ backgroundColor: coverSolidFor(reading.courseTitle, reading.coverColor) }}
              aria-hidden="true"
            >
              {monogram(reading.courseTitle)}
            </span>
            <div className="min-w-0">
              <p className="text-ink truncate text-sm font-semibold">{reading.courseTitle}</p>
              <p className="text-muted flex items-center gap-1.5 truncate text-xs">
                <BookOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span className="truncate">{reading.topicTitle ?? "Open course"}</span>
              </p>
            </div>
            <Link
              to={`/courses/${reading.courseId}?topic=${encodeURIComponent(reading.topicId)}`}
              className="btn-primary col-span-2 inline-flex !h-8 w-full justify-center !px-3 !py-0 text-xs sm:col-span-1 sm:w-auto"
              onClick={() =>
                recordLastVisited(reading.courseId, {
                  topicId: reading.topicId,
                  topicTitle: reading.topicTitle,
                })
              }
            >
              Resume reading →
            </Link>
          </li>
        ) : null}
        {drafts.map((draft) => (
          <li
            key={draft.sessionId}
            className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
          >
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold text-white"
              style={{ backgroundColor: coverSolidFor(draft.courseTitle, draft.coverColor) }}
              aria-hidden="true"
            >
              {monogram(draft.courseTitle)}
            </span>
            <div className="min-w-0">
              <p className="text-ink truncate text-sm font-semibold">{draft.courseTitle}</p>
              <p className="text-muted flex items-center gap-1.5 truncate text-xs">
                <ClipboardList
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="truncate">
                  Practice quiz · {draft.answered} of {draft.total} answered
                </span>
              </p>
            </div>
            <Link
              to={`/sessions/${draft.sessionId}`}
              className="btn-ghost col-span-2 inline-flex !h-8 w-full justify-center !px-3 !py-0 text-xs sm:col-span-1 sm:w-auto"
              onClick={() => recordLastVisited(draft.courseId)}
            >
              Resume quiz →
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
