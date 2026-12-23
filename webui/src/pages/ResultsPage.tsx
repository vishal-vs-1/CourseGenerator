/* Session results: animated mastery ring + CountUp score summary, sliding
 * All/Missed filter, per-question explanations, short-answer token diff,
 * one-time mastery celebration, Retry missed, and a right-hand SlideOver
 * "Review topic" drawer that renders the topic's note without losing the
 * results filter or scroll position. The drawer fetches notes through the
 * existing notes API and links to the full course reader page for deeper
 * navigation. Notes and results never show source citations. */

import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  BookOpen,
  Check,
  ChevronRight,
  RotateCcw,
  X,
} from "lucide-react";

import { api } from "../api";
import { CountUp, MasteryRing, SlideOver, SlidingPill } from "../components/motion";
import { NoteBody } from "../components/NoteBody";
import { NoteProse } from "../components/NoteProse";
import { MasteryCelebration } from "../components/results/MasteryCelebration";
import {
  ShortAnswerDiff,
  isShortAnswerQuestion,
} from "../components/results/ShortAnswerDiff";
import { EmptyState, ErrorBanner, Spinner } from "../components/ui";
import type { NotesPayload, ResultItem } from "../types";

const STYLES: { value: string; label: string }[] = [
  { value: "simple", label: "Explain simply" },
  { value: "example", label: "Give an example" },
  { value: "why_wrong", label: "Why was I wrong?" },
  { value: "step_by_step", label: "Step by step" },
];

type ResultFilter = "all" | "missed";

function loadResults(sessionId: string): ResultItem[] | null {
  try {
    const raw = sessionStorage.getItem(`results:${sessionId}`);
    return raw ? (JSON.parse(raw) as ResultItem[]) : null;
  } catch {
    return null;
  }
}

export default function ResultsPage() {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const [results, setResults] = useState<ResultItem[] | null>(() => loadResults(sessionId));
  const [loading, setLoading] = useState(results === null);
  const [error, setError] = useState<string | null>(null);
  const [explaining, setExplaining] = useState<string | null>(null);
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [retrying, setRetrying] = useState(false);

  // "Review topic" slide-over state: topic id being previewed plus a
  // course-level notes cache so reopening another topic avoids refetching.
  // `reviewOpen` drives the animation while `reviewTopicId` stays set during
  // the exit slide so the drawer never blanks before it finishes closing.
  const [reviewTopicId, setReviewTopicId] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<NotesPayload | null>(null);
  const [reviewNotesCourseId, setReviewNotesCourseId] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const reviewCloseRef = useRef<HTMLButtonElement>(null);

  // SlideOver owns Escape + scroll lock; move focus to Close once mounted.
  useEffect(() => {
    if (!reviewOpen) return;
    const focusTimer = window.setTimeout(() => reviewCloseRef.current?.focus(), 0);
    return () => window.clearTimeout(focusTimer);
  }, [reviewOpen]);

  /* Refresh-safe: answers are persisted server-side on submit, so rebuild
     results from the API when the tab's sessionStorage copy is gone. */
  useEffect(() => {
    if (results !== null) return;
    let cancelled = false;
    api
      .getResults(sessionId)
      .then((payload) => {
        if (cancelled) return;
        if (payload.submitted) {
          setResults(payload.results);
          sessionStorage.setItem(`results:${sessionId}`, JSON.stringify(payload.results));
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [results, sessionId]);

  async function onRetryMissed(missedIds: string[], courseId: string) {
    if (!courseId || missedIds.length === 0) return;
    setRetrying(true);
    setError(null);
    try {
      const session = await api.createSession(courseId, { questionIds: missedIds });
      navigate(`/sessions/${session.session_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setRetrying(false);
    }
  }

  async function onExplain(result: ResultItem, style: string) {
    const key = `${result.question.id}:${style}`;
    setExplaining(key);
    setError(null);
    try {
      const payload = await api.explain(sessionId, result.question.id, style, result.chosen);
      setExplanations((prev) => ({ ...prev, [key]: payload.text }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExplaining(null);
    }
  }

  /**
   * Open the topic-note slide-over, lazily loading the course notes once per
   * course so switching between reviewed topics stays instant.
   *
   * Args:
   *   topicId: Topic id carried by the missed/reviewed question.
   *   courseId: Course that owns the topic and notes.
   */
  function openReview(topicId: string, courseId: string) {
    setReviewTopicId(topicId);
    setReviewOpen(true);
    setReviewError(null);
    if (!courseId) return;
    if (reviewNotes && reviewNotesCourseId === courseId) return;
    setReviewLoading(true);
    api
      .getNotes(courseId)
      .then((payload) => {
        setReviewNotes(payload);
        setReviewNotesCourseId(courseId);
      })
      .catch((err: unknown) => {
        setReviewError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setReviewLoading(false));
  }

  if (loading) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading results…
      </div>
    );
  }

  if (!results) {
    return (
      <div className="space-y-4">
        <ErrorBanner message={error} />
        <EmptyState
          title="No results for this session"
          hint="Results appear right after you submit a session. If you refreshed, they reload automatically once submitted — this session hasn't been submitted yet."
          action={
            <Link to={`/sessions/${sessionId}`} className="btn-primary">
              Back to session
            </Link>
          }
        />
      </div>
    );
  }

  const correctCount = results.filter((r) => r.correct).length;
  const pct = results.length ? Math.round((correctCount / results.length) * 100) : 0;
  const missedCount = results.length - correctCount;
  const courseId = results[0]?.question.course_id ?? "";
  const topicIds = Array.from(
    new Set(
      results
        .map((result) => result.question.topic_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const missedIds = results
    .filter((result) => !result.correct)
    .map((result) => result.question.id);
  const rows = results
    .map((result, index) => ({ result, index }))
    .filter(({ result }) => filter === "all" || !result.correct);
  const reviewNote =
    reviewTopicId && reviewNotes ? (reviewNotes.notes[reviewTopicId] ?? null) : null;
  const reviewTopicTitle =
    (reviewTopicId && reviewNotes?.topics.find((topic) => topic.id === reviewTopicId)?.title) ||
    "Topic notes";

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="panel p-6 sm:p-8">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-5">
          <MasteryRing
            value={pct}
            size={132}
            strokeWidth={10}
            ariaLabel={`Score ${pct}%. ${correctCount} of ${results.length} correct.`}
            label={<CountUp value={pct} suffix="%" durationMs={650} />}
            sublabel={
              <>
                <CountUp value={correctCount} durationMs={650} /> of {results.length} correct
              </>
            }
          />
          <div className="min-w-[14rem] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="eyebrow">Session complete</p>
              <MasteryCelebration
                sessionId={sessionId}
                courseId={courseId}
                pct={pct}
                topicIds={topicIds}
              />
            </div>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-ink">
              Session review
            </h1>
            <p className="text-muted mt-2 text-sm leading-relaxed">
              {pct >= 70
                ? "Strong work — review the misses below to lock them in."
                : pct >= 40
                  ? "Good progress. The explanations below target exactly what to revisit."
                  : "Every miss is a learning target — tap an explanation style to unpack it."}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Link to="/" className="btn-ghost !px-3 !py-1.5 text-xs">
                All courses
              </Link>
              {courseId && missedCount > 0 ? (
                <button
                  type="button"
                  className="btn-primary !px-3 !py-1.5 text-xs"
                  disabled={retrying}
                  onClick={() => void onRetryMissed(missedIds, courseId)}
                >
                  {retrying ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <RotateCcw
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  Retry missed ({missedCount})
                </button>
              ) : null}
              {courseId ? (
                <Link
                  to={`/courses/${courseId}/quiz`}
                  className={
                    missedCount > 0
                      ? "btn-ghost !px-3 !py-1.5 text-xs"
                      : "btn-primary !px-3 !py-1.5 text-xs"
                  }
                >
                  Practice again
                </Link>
              ) : null}
              {courseId ? (
                <Link to={`/courses/${courseId}`} className="btn-ghost !px-3 !py-1.5 text-xs">
                  Course notes
                </Link>
              ) : null}
            </div>
          </div>
        </div>

        <div className="border-line mt-5 flex flex-wrap items-center gap-3 border-t pt-4">
          <SlidingPill<ResultFilter>
            ariaLabel="Filter results"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: `All (${results.length})` },
              { value: "missed", label: `Missed (${missedCount})` },
            ]}
          />
          {missedCount > 0 ? (
            <span className="chip tint-rose">
              <RotateCcw className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              {missedCount} to revisit
            </span>
          ) : (
            <span className="chip tint-green">
              <Check className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              Clean sweep
            </span>
          )}
          <span className="text-faint ml-auto text-xs tabular-nums">
            {rows.length} shown
          </span>
        </div>

        <div className="mt-4">
          <ErrorBanner message={error} />
        </div>
      </header>

      <div className="space-y-4">
        {rows.length === 0 ? (
          <EmptyState
            title="Nothing missed"
            hint="Every question in this session was answered correctly. Switch the filter back to All to review them."
            action={
              <button type="button" className="btn-ghost" onClick={() => setFilter("all")}>
                Show all
              </button>
            }
          />
        ) : (
          rows.map(({ result, index }) => {
            // Wrong typed answers get a token diff; correct short answers keep
            // the existing green answer styling.
            const showShortDiff =
              !result.correct && isShortAnswerQuestion(result.question);
            return (
              <article key={result.question.id} className="panel overflow-hidden">
                <div
                  className={`flex items-center gap-2 border-b px-5 py-2.5 ${
                    result.correct
                      ? "border-greenline/60 bg-greenbg/60"
                      : "border-roseline/60 bg-rosebg/60"
                  }`}
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full border ${
                      result.correct
                        ? "border-greenline bg-greenbg text-greenink"
                        : "border-roseline bg-rosebg text-roseink"
                    }`}
                    aria-hidden="true"
                  >
                    {result.correct ? (
                      <Check className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <X className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </span>
                  <span
                    className={`text-xs font-semibold tracking-wide uppercase ${
                      result.correct ? "text-greenink" : "text-roseink"
                    }`}
                  >
                    {result.correct ? "Correct" : "Needs review"}
                  </span>
                  <span className="text-faint ml-auto text-xs tabular-nums">
                    Question {index + 1}
                  </span>
                </div>

                <div className="p-5">
                  <h2 className="text-[15px] leading-snug font-medium text-ink">
                    {result.question.prompt}
                  </h2>

                  <dl className="mt-4 space-y-1.5 text-sm">
                    <div className="flex gap-2">
                      <dt className="text-muted w-28 shrink-0">Your answer</dt>
                      <dd className={result.correct ? "text-greenink" : "text-roseink"}>
                        {result.chosen || "nothing"}
                      </dd>
                    </div>
                    {!result.correct ? (
                      <div className="flex gap-2">
                        <dt className="text-muted w-28 shrink-0">Correct answer</dt>
                        <dd className="text-greenink">{result.question.answer}</dd>
                      </div>
                    ) : null}
                  </dl>

                  {showShortDiff ? (
                    <div className="mt-3">
                      <ShortAnswerDiff
                        expected={result.question.answer}
                        chosen={result.chosen}
                      />
                    </div>
                  ) : null}

                  <p className="text-muted mt-3 text-sm leading-relaxed italic">
                    {result.question.explanation}
                  </p>

                  <div className="border-line mt-4 flex flex-wrap items-center gap-1.5 border-t pt-3">
                    {STYLES.filter(
                      (style) => !(result.correct && style.value === "why_wrong"),
                    ).map((style) => {
                      const key = `${result.question.id}:${style.value}`;
                      const isLoading = explaining === key;
                      const hasText = Boolean(explanations[key]);
                      return (
                        <button
                          key={style.value}
                          type="button"
                          className={`btn-quiet text-xs ${hasText ? "!text-accentink" : ""}`}
                          disabled={explaining !== null}
                          onClick={() => void onExplain(result, style.value)}
                        >
                          {isLoading ? <Spinner className="h-3 w-3" /> : null}
                          {style.label}
                        </button>
                      );
                    })}
                    {result.question.topic_id && courseId ? (
                      <button
                        type="button"
                        className="btn-quiet text-accentink ml-auto text-xs"
                        onClick={() => openReview(result.question.topic_id as string, courseId)}
                        title="Open this topic's notes in a side panel"
                      >
                        <BookOpen
                          className="h-3.5 w-3.5"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        Review topic
                        <ChevronRight
                          className="h-3.5 w-3.5"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </button>
                    ) : null}
                  </div>

                  {STYLES.filter(
                    (style) => !(result.correct && style.value === "why_wrong"),
                  ).map((style) => {
                    const key = `${result.question.id}:${style.value}`;
                    const text = explanations[key];
                    return text ? (
                      <div
                        key={key}
                        className="border-line bg-surface2 animate-rise mt-3 rounded-lg border px-4 py-3"
                      >
                        <span className="eyebrow mb-1.5 block">{style.label}</span>
                        <NoteProse text={text} />
                      </div>
                    ) : null;
                  })}
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* SlideOver portals to <body> so transforms on route wrappers never clip it. */}
      <SlideOver
        open={reviewOpen && Boolean(courseId)}
        onClose={() => setReviewOpen(false)}
        ariaLabel={`Review topic: ${reviewTopicTitle}`}
        className="top-0 right-0 flex h-full w-full max-w-[46rem] flex-col border-l border-line"
      >
        {reviewTopicId && courseId ? (
          <>
            <header className="border-line bg-surface flex items-start gap-2 border-b px-5 py-4 sm:gap-3 sm:px-7">
              <div className="min-w-0 flex-1">
                <p className="eyebrow">Review topic</p>
                <h2
                  className="text-ink mt-0.5 truncate text-lg font-semibold"
                  title={reviewTopicTitle}
                >
                  {reviewTopicTitle}
                </h2>
              </div>
              <Link
                to={`/courses/${courseId}?topic=${reviewTopicId}`}
                className="btn-ghost shrink-0 !px-3 !py-1.5 text-xs"
                onClick={() => setReviewOpen(false)}
              >
                Open full page
                <ChevronRight
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
              <button
                ref={reviewCloseRef}
                type="button"
                className="btn-quiet shrink-0 !px-2 !py-1.5 text-sm"
                aria-label="Close topic review"
                title="Close (Esc)"
                onClick={() => setReviewOpen(false)}
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8">
              {reviewLoading ? (
                <p className="text-muted flex items-center gap-2 text-sm">
                  <Spinner className="h-4 w-4" /> Loading topic notes…
                </p>
              ) : reviewError ? (
                <div className="space-y-3">
                  <ErrorBanner message={reviewError} />
                  <Link
                    to={`/courses/${courseId}?topic=${reviewTopicId}`}
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                    onClick={() => setReviewOpen(false)}
                  >
                    Open full page
                    <ChevronRight
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </Link>
                </div>
              ) : reviewNote ? (
                <div className="mx-auto w-full max-w-[44rem]">
                  <NoteBody note={reviewNote} />
                </div>
              ) : (
                <EmptyState
                  title="No notes for this topic yet"
                  hint="Build or regenerate the course to generate notes for this topic, or open the full course page to check its status."
                  action={
                    <Link
                      to={`/courses/${courseId}?topic=${reviewTopicId}`}
                      className="btn-primary !px-3 !py-1.5 text-xs"
                      onClick={() => setReviewOpen(false)}
                    >
                      Open full page
                    </Link>
                  }
                />
              )}
            </div>
          </>
        ) : null}
      </SlideOver>
    </div>
  );
}
