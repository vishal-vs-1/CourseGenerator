/* Course Practice tab: quick practice actions, compact scope-honest study
 * stats, recent quiz attempts with scope pills, and a mistake notebook with
 * links back to the relevant topic notes.
 *
 * Responsibilities:
 * - Load `api.getProgress(courseId)` and `api.getMistakes(courseId)` in
 *   parallel with independent loading/error states and a manual Refresh.
 * - Reuse pure helpers from `components/quiz/quizLogic` for weak-topic
 *   detection, scope labels/colors, score formatting, and mastery percent.
 *
 * Boundaries: read-only presentation + local fetch state; no session creation
 * or quiz mutations. Links hand off to Quiz, Flashcards, Session/Results, and
 * the Learn reader. */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { BookOpen, ExternalLink, Layers, RefreshCw, Target } from "lucide-react";

import { api } from "../../api";
import type { CourseProgress, MistakesPayload, SessionSummary } from "../../types";
import { MasteryRing } from "../motion";
import {
  formatSessionScore,
  masteryPercent,
  scopeChipClass,
  scopePillLabel,
  weakTopicIds,
} from "../quiz/quizLogic";
import { ErrorBanner, Skeleton, Spinner } from "../ui";

export interface CoursePracticeTabProps {
  /** Active course id. */
  courseId: string;
}

/** Normalize an unknown thrown value into a readable error message. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Format an ISO timestamp in the learner's local timezone. */
function formatWhen(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Format a nullable percentage value. */
function formatPct(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value}%`;
}

/** Sort sessions newest first and keep a compact recent slice. */
function recentSessions(sessions: readonly SessionSummary[], limit = 8): SessionSummary[] {
  return [...sessions]
    .sort((a, b) => {
      const left = Date.parse(a.submitted_at ?? a.created_at) || 0;
      const right = Date.parse(b.submitted_at ?? b.created_at) || 0;
      return right - left;
    })
    .slice(0, limit);
}

/**
 * Render the Practice tab: quick links, stats, recent attempts, and mistakes.
 *
 * Args:
 *   courseId: Course whose progress and missed questions are loaded.
 *
 * Returns:
 *   The Practice tab content blocks (actions, stats, attempts, mistakes).
 */
export function CoursePracticeTab({ courseId }: CoursePracticeTabProps) {
  const [progressState, setProgressState] = useState<CourseProgress | null>(null);
  const [mistakesState, setMistakesState] = useState<MistakesPayload | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [mistakesError, setMistakesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setProgressError(null);
    setMistakesError(null);
    const progressRequest = api
      .getProgress(courseId)
      .then((payload) => {
        if (!cancelled) setProgressState(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) setProgressError(errorMessage(err));
      });
    const mistakesRequest = api
      .getMistakes(courseId)
      .then((payload) => {
        if (!cancelled) setMistakesState(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) setMistakesError(errorMessage(err));
      });
    void Promise.allSettled([progressRequest, mistakesRequest]).then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [courseId, reloadTick]);

  // Guard against a previous course's payload flashing for one render after a
  // route change; the state keeps old data until the new response arrives.
  const progress = progressState?.course_id === courseId ? progressState : null;
  const mistakes = mistakesState?.course.id === courseId ? mistakesState : null;

  const weakCount = useMemo(
    () => (progress ? weakTopicIds(progress.topics).length : null),
    [progress],
  );
  const attempts = useMemo(
    () => (progress ? recentSessions(progress.sessions) : []),
    [progress],
  );
  const mastery = progress ? masteryPercent(progress) : null;

  function reload() {
    setReloadTick((tick) => tick + 1);
  }

  return (
    <div className="space-y-5">
      <section className="panel p-5 sm:p-6" aria-labelledby="practice-actions-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Practice</p>
            <h3 id="practice-actions-title" className="text-ink mt-1 text-base font-semibold">
              Practice &amp; review
            </h3>
            <p className="text-muted mt-1 text-xs leading-relaxed">
              Start a quiz, flip flashcards, target weak topics, or revisit missed questions.
            </p>
          </div>
          <button
            type="button"
            className="btn-quiet shrink-0 text-xs"
            onClick={reload}
            disabled={loading}
            title="Refresh practice stats and mistakes"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to={`/courses/${courseId}/quiz`}
            className="btn-primary !py-2 text-sm"
            title="Open the practice builder to start a quiz"
          >
            <BookOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Practice quiz
          </Link>
          <Link
            to={`/courses/${courseId}/flashcards`}
            className="btn-ghost !py-2 text-sm"
            title="Study flashcards from notes and quiz questions"
          >
            <Layers className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Flashcards
          </Link>
          <Link
            to={`/courses/${courseId}/quiz`}
            className="btn-ghost !py-2 text-sm"
            title="Open the practice builder and choose Weak topics"
          >
            <Target className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Weak topics{weakCount !== null ? ` (${weakCount})` : ""}
          </Link>
          <a
            href="#mistake-notebook"
            className="btn-ghost !py-2 text-sm"
            title="Jump to the mistake notebook below"
          >
            Missed{mistakes ? ` (${mistakes.count})` : ""}
          </a>
        </div>
        <p className="text-faint mt-2 text-[11px] leading-relaxed">
          Weak topics are topics below 90% latest-attempt accuracy; use the Weak topics selector
          in the practice builder. Missed jumps to the notebook below.
        </p>
      </section>

      <section className="panel p-5 sm:p-6" aria-labelledby="practice-stats-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Study stats</p>
            <h3 id="practice-stats-title" className="text-ink mt-1 text-base font-semibold">
              Progress at a glance
            </h3>
          </div>
          {progress ? (
            <span className="chip tint-neutral tabular-nums">
              {progress.completed_topics}/{progress.topic_count} topics complete
            </span>
          ) : null}
        </div>

        {loading && !progress ? (
          <div className="mt-4 grid gap-2.5 sm:grid-cols-4" aria-hidden="true">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : null}

        {progressError && !progress ? (
          <div className="mt-4 space-y-2">
            <ErrorBanner message={progressError} />
            <button type="button" className="btn-quiet text-xs" onClick={reload} disabled={loading}>
              Retry
            </button>
          </div>
        ) : null}

        {progress ? (
          <>
            {progressError ? (
              <div className="mt-4 space-y-2">
                <ErrorBanner message={progressError} />
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  onClick={reload}
                  disabled={loading}
                >
                  Retry refresh
                </button>
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <MasteryRing
                value={mastery}
                size={76}
                strokeWidth={7}
                sublabel="mastered"
                ariaLabel={mastery === null ? "No mastery yet" : `${mastery}% mastery`}
              />
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
                  <p className="text-ink text-lg font-semibold tabular-nums">
                    {formatPct(progress.full_quiz_best_score)}
                  </p>
                  <p className="text-muted mt-0.5 text-[11px]">Full quiz best</p>
                </div>
                <div className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
                  <p className="text-ink text-lg font-semibold tabular-nums">
                    {formatPct(progress.full_quiz_latest_score)}
                  </p>
                  <p className="text-muted mt-0.5 text-[11px]">Full quiz latest</p>
                </div>
                <div className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
                  <p className="text-ink text-lg font-semibold tabular-nums">
                    {progress.sessions_submitted}
                  </p>
                  <p className="text-muted mt-0.5 text-[11px]">Sessions submitted</p>
                </div>
                <div className="border-line bg-surface2/50 rounded-lg border px-3.5 py-3">
                  <p className="text-ink text-lg font-semibold tabular-nums">
                    {progress.questions_missed}
                  </p>
                  <p className="text-muted mt-0.5 text-[11px]">Missed questions</p>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </section>

      <section className="panel p-5 sm:p-6" aria-labelledby="practice-attempts-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Recent attempts</p>
            <h3 id="practice-attempts-title" className="text-ink mt-1 text-base font-semibold">
              Quiz history
            </h3>
          </div>
          {progress && progress.sessions.length > 0 ? (
            <span className="chip tint-neutral tabular-nums">
              {progress.sessions.length} total
            </span>
          ) : null}
        </div>

        {loading && !progress ? (
          <p className="text-muted mt-4 flex items-center gap-2 text-xs" role="status">
            <Spinner className="h-4 w-4" /> Loading recent attempts…
          </p>
        ) : null}

        {progressError && !progress ? null : progress && attempts.length === 0 ? (
          <div className="border-line mt-4 rounded-xl border border-dashed px-4 py-6 text-center">
            <p className="text-ink text-sm font-medium">No practice attempts yet.</p>
            <p className="text-muted mx-auto mt-1 max-w-md text-xs leading-relaxed">
              Start a practice quiz to see your scores, scope, and dates here.
            </p>
            <Link to={`/courses/${courseId}/quiz`} className="btn-primary mt-3 !py-2 text-xs">
              Practice quiz
            </Link>
          </div>
        ) : null}

        {attempts.length > 0 ? (
          <ul className="mt-4 space-y-2" aria-label="Recent quiz attempts">
            {attempts.map((session) => {
              const when = session.submitted_at ?? session.created_at;
              return (
                <li
                  key={session.id}
                  className="border-line flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5 text-sm"
                >
                  <span className={`chip ${scopeChipClass(session.scope_kind)}`}>
                    {scopePillLabel(session)}
                  </span>
                  <span className="text-ink2 min-w-0 flex-1 text-xs tabular-nums">
                    {formatSessionScore(session)}
                  </span>
                  <time
                    className="text-muted shrink-0 text-[11px] tabular-nums"
                    dateTime={when}
                    title={when}
                  >
                    {formatWhen(when)}
                  </time>
                  <Link
                    to={
                      session.submitted
                        ? `/sessions/${session.id}/results`
                        : `/sessions/${session.id}`
                    }
                    className="text-accentink shrink-0 text-xs font-medium hover:underline"
                  >
                    {session.submitted ? "Review" : "Resume"}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      <section
        id="mistake-notebook"
        className="panel scroll-mt-24 p-5 sm:p-6"
        aria-labelledby="mistake-notebook-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eyebrow">Mistake notebook</p>
            <h3 id="mistake-notebook-title" className="text-ink mt-1 text-base font-semibold">
              Missed questions
            </h3>
            <p className="text-muted mt-1 text-xs leading-relaxed">
              Questions whose latest attempt was wrong, with answers, explanations, and links
              back to the topic notes.
            </p>
          </div>
          {mistakes ? (
            <span className={`chip ${mistakes.count > 0 ? "tint-rose" : "tint-green"}`}>
              {mistakes.count} missed
            </span>
          ) : null}
        </div>

        {loading && !mistakes ? (
          <p className="text-muted mt-4 flex items-center gap-2 text-xs" role="status">
            <Spinner className="h-4 w-4" /> Loading missed questions…
          </p>
        ) : null}

        {mistakesError && !mistakes ? (
          <div className="mt-4 space-y-2">
            <ErrorBanner message={mistakesError} />
            <button type="button" className="btn-quiet text-xs" onClick={reload} disabled={loading}>
              Retry
            </button>
          </div>
        ) : null}

        {mistakesError && mistakes ? (
          <div className="mt-4 space-y-2">
            <ErrorBanner message={mistakesError} />
            <button type="button" className="btn-quiet text-xs" onClick={reload} disabled={loading}>
              Retry refresh
            </button>
          </div>
        ) : null}

        {mistakes && mistakes.questions.length === 0 ? (
          <div className="border-line mt-4 rounded-xl border border-dashed px-4 py-6 text-center">
            <p className="text-ink text-sm font-medium">No missed questions right now.</p>
            <p className="text-muted mx-auto mt-1 max-w-md text-xs leading-relaxed">
              Questions you answer wrong on the latest attempt will appear here for review.
            </p>
          </div>
        ) : null}

        {mistakes && mistakes.questions.length > 0 ? (
          <ul className="mt-4 space-y-2.5" aria-label="Missed questions">
            {mistakes.questions.map((question) => (
              <li
                key={question.id}
                className="border-line bg-surface2/40 rounded-lg border px-3.5 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted text-[11px] font-medium">
                    {question.topic_title || "General"}
                  </span>
                  {question.times_seen > 1 ? (
                    <span className="chip tint-amber !py-0 text-[10px] tabular-nums">
                      Missed {question.times_seen}×
                    </span>
                  ) : null}
                  {question.topic_id ? (
                    <Link
                      to={`/courses/${courseId}?topic=${encodeURIComponent(question.topic_id)}`}
                      className="text-accentink ml-auto inline-flex items-center gap-1 text-xs font-medium hover:underline"
                      title="Open this topic's notes"
                    >
                      Review notes
                      <ExternalLink className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
                <p className="text-ink mt-1.5 text-sm font-medium leading-snug">
                  {question.prompt}
                </p>
                <p className="text-ink2 mt-1.5 text-xs leading-relaxed">
                  <span className="text-muted font-medium">Answer:</span> {question.answer}
                </p>
                {question.explanation ? (
                  <p className="text-muted mt-1 text-xs leading-relaxed">
                    <span className="font-medium">Why:</span> {question.explanation}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
