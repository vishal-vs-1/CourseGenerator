/* Session results: compact score summary, correct/incorrect/skipped counts,
 * Retry incorrect/skipped, questions to review (incorrect/skipped first,
 * explanations expanded on demand), optional full-answer review, collapsed
 * topic performance, and restrained inline mastery notification for genuine
 * new mastery transitions. */

import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Check, RotateCcw } from "lucide-react";

import { api } from "../api";
import { AnimatedDetails } from "../components/AnimatedDetails";
import { CountUp } from "../components/motion";
import { MasteryCelebration } from "../components/results/MasteryCelebration";
import {
  ShortAnswerDiff,
  isShortAnswerQuestion,
} from "../components/results/ShortAnswerDiff";
import {
  buildTopicPerformance,
  isCorrectResult,
  isSkippedResult,
  summarizeResults,
} from "../components/results/resultsLogic";
import { ReportQuestionButton } from "../components/quiz/ReportQuestionButton";
import { EmptyState, ErrorBanner, Spinner } from "../components/ui";
import type { NotesPayload, Question, ResultItem, SessionResults } from "../types";

const STYLES: { value: string; label: string }[] = [
  { value: "simple", label: "Explain simply" },
  { value: "example", label: "Give an example" },
  { value: "why_wrong", label: "Why was I wrong?" },
  { value: "step_by_step", label: "Step by step" },
];

interface CachedResults {
  results: ResultItem[];
  newlyMasteredTopicIds: string[];
  /** False for legacy array caches or objects that predate the mastery field. */
  hasNewlyMastered: boolean;
}

/** Compact model-answer + self-check rubric block for rubric-graded short answers. */
function RubricAnswerBlock({ question }: { question: Question }) {
  const rubric = Array.isArray(question.rubric)
    ? question.rubric.map((item) => item.trim()).filter(Boolean)
    : [];
  return (
    <div
      className="border-line bg-surface2/50 rounded-lg border p-3"
      aria-label="Model answer and rubric"
    >
      <p className="eyebrow">Model answer</p>
      <p className="text-ink2 mt-1 text-sm leading-relaxed whitespace-pre-line">
        {question.answer}
      </p>
      {rubric.length > 0 ? (
        <>
          <p className="eyebrow mt-3">Rubric</p>
          <ul className="text-ink2 mt-1 list-disc space-y-1 pl-4 text-xs leading-relaxed">
            {rubric.map((item, itemIndex) => (
              <li key={`${item}-${itemIndex}`} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** Read cached result payloads from both old array and new object shapes. */
function loadCachedResults(sessionId: string): CachedResults | null {
  try {
    const raw = sessionStorage.getItem(`results:${sessionId}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return {
        results: parsed as ResultItem[],
        newlyMasteredTopicIds: [],
        hasNewlyMastered: false,
      };
    }
    if (parsed && typeof parsed === "object") {
      const record = parsed as Partial<SessionResults>;
      if (Array.isArray(record.results)) {
        const hasNewlyMastered = Array.isArray(record.newly_mastered_topic_ids);
        return {
          results: record.results,
          newlyMasteredTopicIds: hasNewlyMastered
            ? (record.newly_mastered_topic_ids as string[])
            : [],
          hasNewlyMastered,
        };
      }
    }
  } catch {
    /* ignore malformed cache */
  }
  return null;
}

export default function ResultsPage() {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const initial = loadCachedResults(sessionId);
  const [results, setResults] = useState<ResultItem[] | null>(initial?.results ?? null);
  const [newlyMastered, setNewlyMastered] = useState<string[]>(
    initial?.newlyMasteredTopicIds ?? [],
  );
  const [needsResultsFetch, setNeedsResultsFetch] = useState(initial === null);
  // When cached results predate the mastery field, fetch GET just to backfill
  // newly_mastered_topic_ids while rendering the cached snapshot immediately.
  const [needsMasteryFetch, setNeedsMasteryFetch] = useState(
    initial !== null && !initial.hasNewlyMastered,
  );
  const [loading, setLoading] = useState(initial === null);
  const [error, setError] = useState<string | null>(null);
  const [explaining, setExplaining] = useState<string | null>(null);
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [notes, setNotes] = useState<NotesPayload | null>(null);

  const courseId = results?.[0]?.question.course_id ?? "";

  useEffect(() => {
    if (!needsResultsFetch && !needsMasteryFetch) return;
    let cancelled = false;
    api
      .getResults(sessionId)
      .then((payload) => {
        if (cancelled) return;
        if (payload.submitted) {
          if (needsResultsFetch) setResults(payload.results);
          setNewlyMastered(payload.newly_mastered_topic_ids ?? []);
        }
        setNeedsResultsFetch(false);
        setNeedsMasteryFetch(false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setNeedsResultsFetch(false);
        setNeedsMasteryFetch(false);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [needsMasteryFetch, needsResultsFetch, sessionId]);

  // Notes supply readable topic titles for titles, mastery labels, and links.
  useEffect(() => {
    if (!results || !courseId || typeof api.getNotes !== "function") return;
    let cancelled = false;
    api
      .getNotes(courseId)
      .then((payload) => {
        if (!cancelled && payload) setNotes(payload);
      })
      .catch(() => {
        /* title fallbacks remain */
      });
    return () => {
      cancelled = true;
    };
  }, [results, courseId]);

  async function onRetryMissed(ids: string[]) {
    if (!courseId || ids.length === 0) return;
    setRetrying(true);
    setError(null);
    try {
      const session = await api.createSession(courseId, { questionIds: ids });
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
          hint="Results appear after you submit a session."
          action={
            <Link to={`/sessions/${sessionId}`} className="btn-primary">
              Back to session
            </Link>
          }
        />
      </div>
    );
  }

  const summary = summarizeResults(results);
  const pct = summary.pct;
  const incorrectAndSkipped = results.filter((result) => !isCorrectResult(result));
  const retryIds = incorrectAndSkipped.map((result) => result.question.id);
  const topicTitles: Record<string, string> = {};
  for (const topic of notes?.topics ?? []) topicTitles[topic.id] = topic.title;
  const performance = buildTopicPerformance(results, topicTitles);
  const visibleRows = (showAll || incorrectAndSkipped.length === 0 ? results : incorrectAndSkipped).map(
    (result) => ({ result, index: results.indexOf(result) }),
  );

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <h1 className="text-ink text-2xl font-semibold tracking-tight sm:text-3xl">
          {summary.correct} / {results.length} correct
        </h1>
        <span className="text-muted text-xl font-semibold tabular-nums">
          <CountUp value={pct} suffix="%" />
        </span>
        <MasteryCelebration
          sessionId={sessionId}
          newlyMasteredTopicIds={newlyMastered}
          topicTitles={topicTitles}
        />
      </header>

      <ErrorBanner message={error} />

      <section aria-label="Session summary" className="grid grid-cols-3 gap-2.5">
        <div className="panel min-w-0 px-3 py-2.5 sm:px-4 sm:py-3" data-testid="summary-correct">
          <p className="text-greenink text-xl font-semibold tabular-nums">
            <CountUp value={summary.correct} />
          </p>
          <p className="text-muted text-xs">Correct</p>
        </div>
        <div className="panel min-w-0 px-3 py-2.5 sm:px-4 sm:py-3" data-testid="summary-incorrect">
          <p className="text-roseink text-xl font-semibold tabular-nums">
            <CountUp value={summary.incorrect} />
          </p>
          <p className="text-muted text-xs">Incorrect</p>
        </div>
        <div className="panel min-w-0 px-3 py-2.5 sm:px-4 sm:py-3" data-testid="summary-skipped">
          <p className="text-amberink text-xl font-semibold tabular-nums">
            <CountUp value={summary.skipped} />
          </p>
          <p className="text-muted text-xs">Skipped</p>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        {courseId && retryIds.length > 0 ? (
          <button
            type="button"
            className="btn-primary !py-2 text-sm"
            disabled={retrying}
            onClick={() => void onRetryMissed(retryIds)}
          >
            {retrying ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            Retry incorrect &amp; skipped ({retryIds.length})
          </button>
        ) : null}
        {incorrectAndSkipped.length > 0 ? (
          <button
            type="button"
            className="btn-ghost !py-2 text-sm"
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? "Show questions to review" : `Review answers (${results.length})`}
          </button>
        ) : null}
        {courseId ? (
          <Link to={`/courses/${courseId}?tab=practice`} className="btn-quiet text-xs">
            Practice again
          </Link>
        ) : null}
        {courseId ? (
          <Link to={`/courses/${courseId}`} className="btn-quiet text-xs">
            Course notes
          </Link>
        ) : null}
      </div>

      <section aria-label="Questions to review" className="space-y-2">
        <h2 className="text-ink text-sm font-semibold">
          {showAll || incorrectAndSkipped.length === 0 ? "All answers" : "Questions to review"}
        </h2>
        {visibleRows.map(({ result, index }) => {
          const correct = isCorrectResult(result);
          const skipped = isSkippedResult(result);
          const isRubricShort =
            isShortAnswerQuestion(result.question) && result.question.grading === "rubric";
          const explanationKey = (style: string) => `${result.question.id}:${style}`;
          const questionTitle = result.question.topic_id
            ? topicTitles[result.question.topic_id]
            : undefined;
          return (
            <AnimatedDetails
              key={result.question.id}
              className="panel"
              summaryClassName="flex cursor-pointer list-none items-center gap-2.5 px-4 py-3"
              summary={
                <>
                  <span className="text-muted w-6 shrink-0 text-xs tabular-nums">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="text-ink2 min-w-0 flex-1 truncate text-sm font-medium">
                    {result.question.prompt}
                  </span>
                  <span
                    className={`shrink-0 text-xs font-semibold ${
                      correct ? "text-greenink" : skipped ? "text-amberink" : "text-roseink"
                    }`}
                  >
                    {correct ? "Correct" : skipped ? "Skipped" : "Incorrect"}
                  </span>
                </>
              }
            >
              <div className="border-line space-y-3 border-t px-4 py-3">
                {questionTitle ? (
                  <p className="text-muted text-xs">{questionTitle}</p>
                ) : null}
                {isShortAnswerQuestion(result.question) ? (
                  isRubricShort ? (
                    <div className="space-y-2">
                      {!skipped ? (
                        <p className="text-ink2 text-sm">
                          <span className="text-muted font-medium">Your answer:</span>{" "}
                          {result.chosen}
                        </p>
                      ) : null}
                      <RubricAnswerBlock question={result.question} />
                    </div>
                  ) : correct ? (
                    <p className="text-ink2 text-sm">
                      <span className="text-muted font-medium">Your answer:</span> {result.chosen}
                    </p>
                  ) : !skipped ? (
                    <ShortAnswerDiff expected={result.question.answer} chosen={result.chosen} />
                  ) : null
                ) : (
                  <ul className="space-y-1.5">
                    {result.question.options.map((option) => {
                      const chosen = result.chosen === option;
                      const isAnswer = result.question.answer === option;
                      const feedback = result.question.option_feedback?.[option];
                      return (
                        <li
                          key={option}
                          className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${
                            isAnswer
                              ? "border-greenline bg-greenbg text-ink"
                              : chosen
                                ? "border-roseline bg-rosebg text-ink"
                                : "border-line text-muted"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <span className="block break-words">{option}</span>
                            {typeof feedback === "string" && feedback.trim() ? (
                              <p className="text-muted mt-0.5 text-xs leading-relaxed">
                                {feedback}
                              </p>
                            ) : null}
                          </div>
                          {isAnswer ? <Check className="text-greenink h-4 w-4 shrink-0" aria-hidden="true" /> : null}
                          {chosen && !isAnswer ? (
                            <span className="text-roseink shrink-0 text-xs">your answer</span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!correct && !isRubricShort ? (
                  <p className="text-ink2 text-sm">
                    <span className="text-muted font-medium">Correct answer:</span>{" "}
                    {result.question.answer}
                  </p>
                ) : null}
                {result.question.explanation ? (
                  <p className="text-ink2 text-sm leading-relaxed whitespace-pre-line">
                    {result.question.explanation}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-1.5">
                  {STYLES.filter((style) => !(correct && style.value === "why_wrong")).map(
                    (style) => {
                      const busy = explaining === explanationKey(style.value);
                      return (
                        <button
                          key={style.value}
                          type="button"
                          className="btn-quiet !px-2 !py-1 text-xs"
                          disabled={explaining !== null}
                          onClick={() => void onExplain(result, style.value)}
                        >
                          {busy ? <Spinner className="h-3 w-3" /> : null}
                          {style.label}
                        </button>
                      );
                    },
                  )}
                  {result.question.topic_id ? (
                    <Link
                      to={`/courses/${result.question.course_id}?topic=${encodeURIComponent(
                        result.question.topic_id,
                      )}${
                        result.question.section_id?.trim()
                          ? `#note-section-${encodeURIComponent(
                              result.question.section_id.trim(),
                            )}`
                          : ""
                      }`}
                      className="text-accentink ml-auto text-xs font-medium hover:underline"
                    >
                      Open notes
                    </Link>
                  ) : null}
                  <ReportQuestionButton questionId={result.question.id} />
                </div>
                {Object.entries(explanations)
                  .filter(([key]) => key.startsWith(`${result.question.id}:`))
                  .filter(([key]) => !(correct && key.endsWith(":why_wrong")))
                  .map(([key, text], index) => (
                    <p key={key} className="border-line bg-surface2/50 rounded-md border px-3 py-2 text-xs leading-relaxed whitespace-pre-line">
                      {STYLES.find((style) => key.endsWith(`:${style.value}`))?.label ??
                        `Explanation ${index + 1}`}
                      : {text}
                    </p>
                  ))}
              </div>
            </AnimatedDetails>
          );
        })}
      </section>

      {performance.length > 0 ? (
        <AnimatedDetails
          className="panel px-4 py-3"
          summaryClassName="text-ink flex w-full cursor-pointer items-center justify-between text-sm font-semibold"
          summary="Performance by topic"
        >
          <div className="mt-3 space-y-2.5">
            {performance.map((row) => (
              <div key={row.topicId ?? "__unassigned__"}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-ink2 min-w-0 truncate">{row.title}</span>
                  <span className="text-muted shrink-0 text-xs tabular-nums">{row.pct}%</span>
                </div>
                <div className="bg-track mt-1 h-1.5 overflow-hidden rounded-full">
                  <div
                    className={`h-full rounded-full ${row.pct === 100 ? "bg-greenink" : "bg-accent"}`}
                    style={{ width: `${row.pct}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </AnimatedDetails>
      ) : null}
    </div>
  );
}
