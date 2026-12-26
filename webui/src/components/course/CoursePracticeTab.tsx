/* Unified Practice tab: active draft resume row first, compact quiz builder
 * (All/Missed/Unseen pool, 10/20/All/Custom count, Collapsed searchable topic
 * selection with explicit Select all vs Select shown, automatic Weak topics
 * selection, one Instant feedback checkbox, optional timer), then collapsed
 * progress, recent attempts, and missed-question sections. Flashcards open in
 * the same tab from the segmented control / ?area=flashcards. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ExternalLink, RefreshCw } from "lucide-react";

import { api } from "../../api";
import FlashcardsPage from "../../pages/FlashcardsPage";
import type { CourseProgress, MistakesPayload, SessionSummary } from "../../types";
import { SlidingPill } from "../motion";
import {
  CheckboxRow,
  CollapsibleSection,
  ErrorBanner,
  MetricProgress,
  Spinner,
} from "../ui";
import {
  formatCountdown,
  formatSessionScore,
  masteryPercent,
  readSavedPractice,
  scopeChipClass,
  scopePillLabel,
  selectedPoolCounts,
  sessionTimerSeconds,
  weakTopicIds,
  writeSavedPractice,
  writeSessionMode,
  writeSessionTimer,
} from "../quiz/quizLogic";
import type { PracticeMode, PracticePoolMode } from "../quiz/quizLogic";

export interface CoursePracticeTabProps {
  courseId: string;
}

type SizeMode = "10" | "20" | "all" | "custom";

/** Normalize an unknown error into readable text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Format a timestamp in local time. */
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

/** Extract the newest resumable draft session, if any. */
function activeDraft(progress: CourseProgress | null): SessionSummary | null {
  if (!progress) return null;
  return (
    progress.sessions.find((session) => !session.submitted && (session.has_draft || session.answered > 0)) ??
    null
  );
}

export function CoursePracticeTab({ courseId }: CoursePracticeTabProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const area = searchParams.get("area") === "flashcards" ? "flashcards" : "quiz";

  const [progress, setProgress] = useState<CourseProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [mode, setMode] = useState<PracticePoolMode>("all");
  const [sizeMode, setSizeMode] = useState<SizeMode>("10");
  const [customCount, setCustomCount] = useState(10);
  const [feedback, setFeedback] = useState<PracticeMode>("exam");
  const [timed, setTimed] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<Set<string>>(new Set());
  const [topicSearch, setTopicSearch] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [mistakes, setMistakes] = useState<MistakesPayload | null>(null);
  const [mistakesError, setMistakesError] = useState<string | null>(null);
  const [mistakesLoading, setMistakesLoading] = useState(false);
  // Deck scope only seeds from a real Flashcards deep link (?area=flashcards),
  // never from the reader's ?topic, and survives Quiz/Flashcards toggles.
  const [flashcardTopic, setFlashcardTopic] = useState<string | null>(() =>
    searchParams.get("area") === "flashcards" ? searchParams.get("topic") : null,
  );
  const initialized = useRef(false);
  const loadedCourseRef = useRef<string | null>(null);
  const mistakesRequestRef = useRef(0);
  const topicsDetailsRef = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    // A new course must not inherit the previous course's persisted prefs,
    // stale progress, or loaded mistake notebook.
    if (loadedCourseRef.current !== courseId) {
      loadedCourseRef.current = courseId;
      initialized.current = false;
      mistakesRequestRef.current += 1;
      setProgress(null);
      setMistakes(null);
      setMistakesError(null);
      setMistakesLoading(false);
      setTopicSearch("");
      setNotice(null);
      setStarting(false);
      setFlashcardTopic(
        searchParams.get("area") === "flashcards" ? searchParams.get("topic") : null,
      );
    }
    setLoading(true);
    setError(null);
    api
      .getProgress(courseId)
      .then((payload) => {
        if (cancelled) return;
        setProgress(payload);
        if (!initialized.current) {
          initialized.current = true;
          const topicIds = payload.topics.map((topic) => topic.id);
          const saved = readSavedPractice(courseId, topicIds);
          if (saved) {
            setMode(saved.mode);
            setFeedback(saved.feedback);
            setTimed(saved.timed);
            setSelectedTopics(new Set(saved.topicIds));
            if (saved.size === 0) setSizeMode("all");
            else if (saved.size === 10) setSizeMode("10");
            else if (saved.size === 20) setSizeMode("20");
            else {
              setSizeMode("custom");
              setCustomCount(Math.max(1, Math.min(100, saved.size)));
            }
          } else {
            setMode("all");
            setSizeMode("10");
            setCustomCount(10);
            setFeedback("exam");
            setTimed(false);
            setSelectedTopics(new Set(topicIds));
          }
          if (searchParams.get("weak") === "1") {
            const weak = weakTopicIds(payload.topics);
            if (weak.length > 0) {
              setSelectedTopics(new Set(weak));
              setNotice(`Selected ${weak.length} weak topic${weak.length === 1 ? "" : "s"}.`);
            } else {
              setNotice(null);
            }
          } else {
            setNotice(null);
          }
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, reloadTick]);

  const topics = useMemo(() => progress?.topics ?? [], [progress]);
  const topicCounts = useMemo(() => {
    const counts: Record<string, { questions: number; unseen: number; missed: number }> = {};
    for (const topic of topics) {
      counts[topic.id] = {
        questions: topic.total,
        unseen: Math.max(0, topic.total - topic.answered),
        missed: topic.missed,
      };
    }
    return counts;
  }, [topics]);
  const progressByTopic = useMemo(
    () => new Map(topics.map((topic) => [topic.id, topic])),
    [topics],
  );
  const weakIds = useMemo(() => weakTopicIds(topics), [topics]);
  const draft = activeDraft(progress);

  const savedSize =
    sizeMode === "all" ? 0 : sizeMode === "custom" ? customCount : Number(sizeMode);
  useEffect(() => {
    if (!initialized.current || !progress) return;
    writeSavedPractice(courseId, {
      mode,
      size: savedSize,
      topicIds: [...selectedTopics],
      feedback,
      timed,
    });
  }, [courseId, progress, mode, savedSize, selectedTopics, feedback, timed]);

  const selectedCounts = useMemo(
    () => selectedPoolCounts(topics, topicCounts, selectedTopics),
    [topics, topicCounts, selectedTopics],
  );
  const selectedEligible = selectedCounts[mode];
  const requestedCount =
    sizeMode === "all" ? selectedEligible : sizeMode === "custom" ? customCount : Number(sizeMode);
  const effectiveCount =
    selectedEligible === 0 ? 0 : Math.max(1, Math.min(selectedEligible, requestedCount));
  const selectedTopicCount = selectedTopics.size;
  const filteredTopics = useMemo(() => {
    const needle = topicSearch.trim().toLowerCase();
    if (!needle) return topics;
    return topics.filter((topic) => topic.title.toLowerCase().includes(needle));
  }, [topics, topicSearch]);

  function selectAllTopics() {
    setSelectedTopics(new Set(topics.map((topic) => topic.id)));
    setNotice(null);
  }

  function selectShownTopics() {
    setSelectedTopics((prev) => {
      const next = new Set(prev);
      for (const topic of filteredTopics) next.add(topic.id);
      return next;
    });
    setNotice(null);
  }

  function clearTopics() {
    setSelectedTopics(new Set());
    setNotice(null);
  }

  function selectWeakTopics() {
    if (weakIds.length === 0) {
      setNotice("No weak topics yet — answer some questions first.");
      return;
    }
    setSelectedTopics(new Set(weakIds));
    setNotice(`Selected ${weakIds.length} weak topic${weakIds.length === 1 ? "" : "s"}.`);
  }

  function toggleTopic(id: string) {
    setNotice(null);
    setSelectedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function setArea(next: "quiz" | "flashcards") {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "flashcards") params.set("area", "flashcards");
        else params.delete("area");
        return params;
      },
      { replace: true },
    );
  }

  async function onStart(event: FormEvent) {
    event.preventDefault();
    if (selectedEligible === 0 || starting) return;
    setStarting(true);
    setError(null);
    try {
      const allSelected = selectedTopics.size === topics.length && topics.length > 0;
      const topicIds = allSelected ? [] : [...selectedTopics];
      const count = sizeMode === "all" ? undefined : effectiveCount;
      const timerSeconds = timed ? sessionTimerSeconds(effectiveCount) : undefined;
      const session = await api.createSession(courseId, {
        mode,
        topicIds,
        ...(count !== undefined ? { count } : {}),
        ...(timerSeconds ? { timerSeconds } : {}),
      });
      writeSessionMode(session.session_id, feedback);
      if (timerSeconds) writeSessionTimer(session.session_id, timerSeconds);
      navigate(`/sessions/${session.session_id}`);
    } catch (err: unknown) {
      setError(errorMessage(err));
      setStarting(false);
    }
  }

  async function loadMistakes() {
    if (mistakesLoading) return;
    const requestId = ++mistakesRequestRef.current;
    setMistakesLoading(true);
    setMistakesError(null);
    try {
      const payload = await api.getMistakes(courseId);
      if (requestId !== mistakesRequestRef.current) return;
      setMistakes(payload);
    } catch (err) {
      if (requestId !== mistakesRequestRef.current) return;
      setMistakesError(errorMessage(err));
    } finally {
      if (requestId === mistakesRequestRef.current) setMistakesLoading(false);
    }
  }

  /** Refresh progress and clear the cached mistake notebook so it can reload. */
  function refreshPractice() {
    mistakesRequestRef.current += 1;
    setMistakes(null);
    setMistakesError(null);
    setMistakesLoading(false);
    setReloadTick((tick) => tick + 1);
  }

  if (loading && !progress) {
    return (
      <div className="text-muted flex items-center gap-2 text-sm" role="status">
        <Spinner className="h-4 w-4" /> Loading practice…
      </div>
    );
  }
  if (!progress) return <ErrorBanner message={error} />;

  const mastery = masteryPercent(progress);
  const noQuestions = progress.question_count === 0;
  const zeroSelection = !noQuestions && selectedEligible === 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SlidingPill<"quiz" | "flashcards">
          ariaLabel="Practice area"
          value={area}
          onChange={(next) => setArea(next)}
          options={[
            { value: "quiz", label: "Quiz" },
            { value: "flashcards", label: "Flashcards" },
          ]}
        />
        <button
          type="button"
          className="btn-quiet text-xs"
          onClick={refreshPractice}
          disabled={loading}
          title="Refresh practice data"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          Refresh
        </button>
      </div>

      {area === "flashcards" ? (
        <FlashcardsPage
          courseId={courseId}
          initialTopicId={flashcardTopic}
          onTopicChange={setFlashcardTopic}
          embedded
        />
      ) : (
        <>
          {draft ? (
            <section
              className="panel flex flex-wrap items-center gap-3 px-4 py-3"
              aria-label="Saved quiz"
            >
              <div className="min-w-0 flex-1">
                <p className="text-ink text-sm font-medium">
                  Saved quiz · {draft.answered} of {draft.total} answered
                </p>
                <p className="text-muted text-xs">
                  {draft.scope_label} · {formatWhen(draft.submitted_at ?? draft.created_at)}
                </p>
              </div>
              <Link
                to={`/sessions/${draft.id}`}
                className="btn-primary shrink-0 !py-1.5 text-xs"
              >
                Resume →
              </Link>
            </section>
          ) : null}

          <ErrorBanner message={error} />

          {noQuestions ? (
            <div className="panel p-5">
              <p className="text-ink text-sm font-medium">No questions yet</p>
              <p className="text-muted mt-1 text-xs">
                Generate notes and quiz questions from Materials → Generate first.
              </p>
            </div>
          ) : (
            <form onSubmit={onStart} className="panel space-y-4 p-4 sm:p-5">
              <div>
                <p className="eyebrow mb-1.5">Questions</p>
                <SlidingPill<PracticePoolMode>
                  ariaLabel="Question pool"
                  value={mode}
                  onChange={setMode}
                  options={[
                    {
                      value: "all",
                      label: (
                        <>
                          All <span className="text-faint text-xs tabular-nums">{selectedCounts.all}</span>
                        </>
                      ),
                    },
                    {
                      value: "missed",
                      label: (
                        <>
                          Missed <span className="text-faint text-xs tabular-nums">{selectedCounts.missed}</span>
                        </>
                      ),
                    },
                    {
                      value: "unseen",
                      label: (
                        <>
                          Unseen <span className="text-faint text-xs tabular-nums">{selectedCounts.unseen}</span>
                        </>
                      ),
                    },
                  ]}
                />
              </div>

              <div>
                <p className="eyebrow mb-1.5">Count</p>
                <div className="flex flex-wrap items-center gap-2">
                  <SlidingPill<SizeMode>
                    ariaLabel="Question count"
                    value={sizeMode}
                    onChange={(next) => {
                      setSizeMode(next);
                      if (next === "custom" && customCount < 1) setCustomCount(10);
                    }}
                    options={[
                      { value: "10", label: "10" },
                      { value: "20", label: "20" },
                      { value: "all", label: "All" },
                      { value: "custom", label: "Custom" },
                    ]}
                  />
                  {sizeMode === "custom" ? (
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className="input !w-20 !py-1.5 text-sm"
                      aria-label="Custom question count"
                      value={customCount}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        setCustomCount(Number.isFinite(next) ? Math.max(1, Math.min(100, Math.round(next))) : 1);
                      }}
                    />
                  ) : null}
                </div>
              </div>

              <details ref={topicsDetailsRef} className="border-line rounded-lg border px-3 py-2">
                <summary className="text-ink flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <span>Topics</span>
                  <span className="text-muted ml-auto text-xs font-normal">
                    {selectedTopicCount === topics.length && topics.length > 0
                      ? `All ${topics.length} selected`
                      : `${selectedTopicCount} of ${topics.length} selected`}
                  </span>
                </summary>
                <div className="mt-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="btn-quiet text-xs"
                      onClick={selectWeakTopics}
                      disabled={weakIds.length === 0}
                      title={
                        weakIds.length > 0
                          ? "Select topics with currently missed questions below the accuracy threshold"
                          : "No weak topics yet"
                      }
                    >
                      Weak topics{weakIds.length > 0 ? ` (${weakIds.length})` : ""}
                    </button>
                    <button type="button" className="btn-quiet text-xs" onClick={selectAllTopics}>
                      Select all
                    </button>
                    {topicSearch.trim() ? (
                      <button type="button" className="btn-quiet text-xs" onClick={selectShownTopics}>
                        Select shown
                      </button>
                    ) : null}
                    <button type="button" className="btn-quiet text-xs" onClick={clearTopics}>
                      Clear
                    </button>
                  </div>
                  {notice ? (
                    <p className="text-muted text-xs" role="status" aria-live="polite">
                      {notice}
                    </p>
                  ) : null}
                  <input
                    className="input !py-1.5 text-sm"
                    placeholder="Search topics…"
                    value={topicSearch}
                    onChange={(event) => setTopicSearch(event.target.value)}
                    aria-label="Search topics"
                  />
                  <div className="border-line bg-surface2/50 max-h-44 space-y-0.5 overflow-y-auto rounded-lg border p-1.5">
                    {filteredTopics.length === 0 ? (
                      <p className="text-muted px-2 py-2 text-xs">No topics match.</p>
                    ) : (
                      filteredTopics.map((topic) => {
                        const count =
                          mode === "missed"
                            ? topicCounts[topic.id]?.missed ?? 0
                            : mode === "unseen"
                              ? topicCounts[topic.id]?.unseen ?? 0
                              : topic.total;
                        const topicProgress = progressByTopic.get(topic.id);
                        return (
                          <label
                            key={topic.id}
                            className="hover:bg-hover flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm"
                          >
                            <input
                              type="checkbox"
                              className="accent-accent h-4 w-4 shrink-0 rounded"
                              checked={selectedTopics.has(topic.id)}
                              onChange={() => toggleTopic(topic.id)}
                            />
                            <span className="text-ink2 min-w-0 flex-1 truncate" title={topic.title}>
                              {topic.title}
                              {topicProgress?.weak ? (
                                <span className="text-amberink ml-1.5 text-xs">weak</span>
                              ) : null}
                            </span>
                            <span className="text-muted w-6 shrink-0 text-right text-xs tabular-nums">
                              {count}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              </details>

              <div className="space-y-1.5">
                <CheckboxRow
                  checked={feedback === "instant"}
                  onChange={(checked) => setFeedback(checked ? "instant" : "exam")}
                  label="Instant feedback"
                  description="Reveal the correct answer and explanation after each question."
                />
                <CheckboxRow
                  checked={timed}
                  onChange={setTimed}
                  label="Timer · 1 minute per question"
                  description={
                    timed
                      ? `Counts down from ${formatCountdown(sessionTimerSeconds(effectiveCount))} and auto-submits at 00:00.`
                      : undefined
                  }
                />
              </div>

              {zeroSelection ? (
                <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-3 py-2 text-xs">
                  No questions in this pool for the selected topics.{" "}
                  {mode !== "all" ? (
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => setMode("all")}
                    >
                      Switch to All questions
                    </button>
                  ) : selectedTopics.size < topics.length ? (
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={selectAllTopics}
                    >
                      Select all topics
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => {
                        if (topicsDetailsRef.current) topicsDetailsRef.current.open = true;
                      }}
                    >
                      Open topics
                    </button>
                  )}
                </div>
              ) : null}

              <div className="border-line flex items-center justify-between gap-3 border-t pt-4">
                <p className="text-muted text-xs">Question mastery updates when you submit.</p>
                <button
                  type="submit"
                  className="btn-primary !px-5 !py-2"
                  disabled={starting || selectedEligible === 0}
                >
                  {starting ? <Spinner className="h-4 w-4" /> : null}
                  Start {effectiveCount} question{effectiveCount === 1 ? "" : "s"}
                </button>
              </div>
            </form>
          )}

          <section className="panel px-4 py-2" aria-label="Practice details">
            <CollapsibleSection title="Progress">
              <div className="space-y-3 pb-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <MetricProgress kind="coverage" value={progress.coverage_pct} />
                  <MetricProgress kind="accuracy" value={progress.accuracy_pct} />
                  <MetricProgress
                    kind="mastery"
                    value={mastery}
                    detail={`${progress.questions_mastered}/${progress.question_count}`}
                  />
                </div>
                <div className="text-muted flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs tabular-nums">
                  <span>
                    {progress.read_topics} of {progress.topic_count} topics read
                  </span>
                  <span>{progress.remaining_read_minutes} min reading left</span>
                  <span>Last studied: {formatWhen(progress.last_studied_at)}</span>
                </div>
                <div className="text-muted flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
                  <span>Full quiz best: {progress.full_quiz_best_score ?? "—"}%</span>
                  <span>Full quiz latest: {progress.full_quiz_latest_score ?? "—"}%</span>
                  <span>Short practice average: {progress.mixed_sample_avg_score ?? "—"}%</span>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection
              title="Recent attempts"
              summary={`${progress.sessions.length}`}
            >
              {progress.sessions.length === 0 ? (
                <p className="text-muted pb-3 text-xs">No attempts yet.</p>
              ) : (
                <ul className="space-y-1.5 pb-3" aria-label="Recent quiz attempts">
                  {progress.sessions.slice(0, 8).map((session) => {
                    const when = session.submitted_at ?? session.created_at;
                    return (
                      <li
                        key={session.id}
                        className="border-line flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                      >
                        <span className={`chip ${scopeChipClass(session.scope_kind)}`}>
                          {scopePillLabel(session)}
                        </span>
                        <span className="text-ink2 min-w-0 flex-1 tabular-nums">
                          {formatSessionScore(session)}
                        </span>
                        <time className="text-muted shrink-0" dateTime={when}>
                          {formatWhen(when)}
                        </time>
                        <Link
                          to={
                            session.submitted
                              ? `/sessions/${session.id}/results`
                              : `/sessions/${session.id}`
                          }
                          className="text-accentink shrink-0 font-medium hover:underline"
                        >
                          {session.submitted ? "Review" : "Resume"}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="Missed questions">
              <div className="pb-3" onFocus={loadMistakes}>
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  onClick={() => void loadMistakes()}
                  disabled={mistakesLoading}
                >
                  {mistakesLoading ? <Spinner className="h-3.5 w-3.5" /> : null}
                  {mistakes ? `${mistakes.count} missed` : "Load missed questions"}
                </button>
                <ErrorBanner message={mistakesError} />
                {mistakes && mistakes.questions.length > 0 ? (
                  <ul className="mt-2 space-y-2" aria-label="Missed questions">
                    {mistakes.questions.map((question) => (
                      <li key={question.id} className="border-line rounded-lg border px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted font-medium">
                            {question.topic_title || "General"}
                          </span>
                          {question.wrong_count > 1 ? (
                            <span className="chip tint-amber !py-0 text-xs tabular-nums">
                              Missed {question.wrong_count}×
                            </span>
                          ) : null}
                          {question.topic_id ? (
                            <Link
                              to={`/courses/${courseId}?topic=${encodeURIComponent(question.topic_id)}`}
                              className="text-accentink ml-auto inline-flex items-center gap-1 font-medium hover:underline"
                            >
                              Review notes
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </Link>
                          ) : null}
                        </div>
                        <p className="text-ink mt-1 text-sm font-medium leading-snug">
                          {question.prompt}
                        </p>
                        <p className="text-ink2 mt-1 leading-relaxed">
                          <span className="text-muted font-medium">Answer:</span> {question.answer}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : mistakes && mistakes.questions.length === 0 ? (
                  <p className="text-muted mt-2 text-xs">No missed questions right now.</p>
                ) : null}
              </div>
            </CollapsibleSection>
          </section>
        </>
      )}
    </div>
  );
}
