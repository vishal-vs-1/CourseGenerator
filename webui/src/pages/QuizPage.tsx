/**
 * QuizPage — self-paced practice builder and honest course stats sidebar.
 *
 * Responsibilities:
 * - Build a practice session from self-paced pools (`All questions`,
 *   `Missed only` = currently missed on latest attempt, `Unseen only`), a
 *   session length, Exam vs Instant feedback, an optional 60s/question timer,
 *   and a per-topic checklist.
 * - Persist the builder selections per course (`cg-practice:<courseId>`), the
 *   chosen feedback mode per created session, and — when timed mode is on —
 *   the per-session timer marker (`cg-session-timer:<sessionId>`). Resuming an
 *   existing session leaves any existing timer marker untouched.
 * - Show scope-aware course stats: mastery ring, full-quiz vs mixed-sample
 *   scores (never a cross-scope best), breakdown chips, and recent sessions
 *   with colored scope pills.
 * - Offer a one-click `Weak topics` selector using backend progress topics.
 *
 * Boundaries: presentation + local selection state only. The backend owns
 * pool semantics, scoring, and scope classification; this page never displays
 * the deprecated cross-scope `best_score`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Check } from "lucide-react";

import { api } from "../api";
import { MasteryRing, SlidingPill } from "../components/motion";
import {
  clearSessionTimer,
  ensureSessionMode,
  filterTopics,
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
} from "../components/quiz/quizLogic";
import type {
  PracticeMode,
  PracticePoolMode,
  PracticeSize,
} from "../components/quiz/quizLogic";
import { EmptyState, ErrorBanner, Spinner } from "../components/ui";
import { STATUS_META } from "../courseTheme";
import type { CourseProgress, QuizPayload } from "../types";

const MODES: { key: PracticePoolMode; label: string; hint: string }[] = [
  { key: "all", label: "All questions", hint: "Mixed practice from the selected topics." },
  {
    key: "missed",
    label: "Missed only",
    hint: "Currently missed — questions whose latest attempt was answered wrong.",
  },
  { key: "unseen", label: "Unseen only", hint: "Questions you have not met yet." },
];

const SIZES: { key: PracticeSize; label: string }[] = [
  { key: 10, label: "Quick 10" },
  { key: 20, label: "Standard 20" },
  { key: 0, label: "All eligible" },
];

const FEEDBACK_MODES: { key: PracticeMode; label: string; hint: string }[] = [
  {
    key: "exam",
    label: "Exam mode",
    hint: "Answer everything first, then submit to see your score.",
  },
  {
    key: "instant",
    label: "Instant feedback",
    hint: "Reveal the correct answer and explanation after each question.",
  },
];

function formatWhen(value: string): string {
  try {
    return new Date(value).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return value;
  }
}

export default function QuizPage() {
  const { courseId = "" } = useParams();
  const navigate = useNavigate();
  const [payload, setPayload] = useState<QuizPayload | null>(null);
  const [progress, setProgress] = useState<CourseProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [mode, setMode] = useState<PracticePoolMode>("all");
  const [size, setSize] = useState<PracticeSize>(10);
  const [feedbackMode, setFeedbackMode] = useState<PracticeMode>("exam");
  const [timed, setTimed] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<Set<string>>(new Set());
  const [topicSearch, setTopicSearch] = useState("");
  const [topicNotice, setTopicNotice] = useState<string | null>(null);
  const initialized = useRef(false);

  const loadQuiz = useCallback(async () => {
    try {
      const data = await api.getQuiz(courseId);
      setPayload(data);
      setError(null);
      if (!initialized.current) {
        initialized.current = true;
        const validIds = data.topics.map((topic) => topic.id);
        const restored = readSavedPractice(courseId, validIds);
        if (restored) {
          setMode(restored.mode);
          setSize(restored.size);
          setSelectedTopics(new Set(restored.topicIds));
          setFeedbackMode(restored.feedback);
          setTimed(restored.timed);
        } else {
          setSelectedTopics(new Set(validIds));
          setFeedbackMode("exam");
          setTimed(false);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [courseId]);

  useEffect(() => {
    initialized.current = false;
    setPayload(null);
    setProgress(null);
    setError(null);
    setTopicNotice(null);
    setTimed(false);
    void loadQuiz();
    let cancelled = false;
    // Course stats are best effort: a progress failure must never block practice.
    api
      .getProgress(courseId)
      .then((prog) => {
        if (!cancelled) setProgress(prog);
      })
      .catch(() => {
        /* Stats stay hidden; the builder remains fully usable. */
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, loadQuiz]);

  useEffect(() => {
    if (!initialized.current || !payload) return;
    writeSavedPractice(courseId, {
      mode,
      size,
      topicIds: [...selectedTopics],
      feedback: feedbackMode,
      timed,
    });
  }, [mode, size, selectedTopics, feedbackMode, timed, courseId, payload]);

  const availableTopics = useMemo(() => payload?.topics ?? [], [payload]);
  const topicCounts = payload?.topic_counts ?? {};
  const progressTopics = useMemo(() => progress?.topics ?? [], [progress]);
  const progressByTopic = useMemo(
    () => new Map(progressTopics.map((topic) => [topic.id, topic])),
    [progressTopics],
  );
  const weakIds = useMemo(() => weakTopicIds(progressTopics), [progressTopics]);

  function countForTopic(topicId: string, forMode: PracticePoolMode): number {
    const counts = topicCounts[topicId];
    if (!counts) return 0;
    if (forMode === "missed") return counts.missed;
    if (forMode === "unseen") return counts.unseen;
    return counts.questions;
  }

  const filteredTopics = useMemo(
    () => filterTopics(availableTopics, topicSearch),
    [availableTopics, topicSearch],
  );

  const selectedEligible = useMemo(
    () =>
      availableTopics
        .filter((topic) => selectedTopics.has(topic.id))
        .reduce((sum, topic) => sum + countForTopic(topic.id, mode), 0),
    // countForTopic depends on topicCounts/mode
    [availableTopics, selectedTopics, mode, topicCounts],
  );
  const selectedCounts = useMemo(
    () => selectedPoolCounts(availableTopics, topicCounts, selectedTopics),
    [availableTopics, topicCounts, selectedTopics],
  );

  const sessionSize = size === 0 ? selectedEligible : Math.min(size, selectedEligible);
  const selectedTopicCount = availableTopics.filter((topic) =>
    selectedTopics.has(topic.id),
  ).length;

  function toggleTopic(topicId: string) {
    setTopicNotice(null);
    setSelectedTopics((prev) => {
      const next = new Set(prev);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
  }

  function selectAllTopics() {
    setTopicNotice(null);
    setSelectedTopics(new Set(availableTopics.map((topic) => topic.id)));
  }

  function clearTopics() {
    setTopicNotice(null);
    setSelectedTopics(new Set());
  }

  function selectFilteredTopics() {
    setTopicNotice(null);
    setSelectedTopics((prev) => {
      const next = new Set(prev);
      for (const topic of filteredTopics) next.add(topic.id);
      return next;
    });
  }

  /** Select every topic whose latest-attempt accuracy is below 90%. */
  function selectWeakTopics() {
    if (weakIds.length === 0) {
      setTopicNotice(
        "No weak topics yet — topics appear here once you have answered questions and scored below 90%.",
      );
      return;
    }
    setSelectedTopics(new Set(weakIds));
    setTopicNotice(
      `Selected ${weakIds.length} weak topic${weakIds.length === 1 ? "" : "s"} (latest-attempt accuracy below 90%).`,
    );
  }

  async function onStart(event: FormEvent) {
    event.preventDefault();
    if (selectedEligible === 0) return;
    setBusyKey("start");
    setError(null);
    try {
      const topicIds = availableTopics
        .filter((topic) => selectedTopics.has(topic.id))
        .map((topic) => topic.id);
      const session = await api.createSession(courseId, {
        mode,
        topicIds,
        ...(size === 0 ? {} : { count: size }),
      });
      writeSessionMode(session.session_id, feedbackMode);
      if (timed) {
        // Prefer the backend's actual item count so the marker matches the session.
        const itemCount =
          Array.isArray(session.question_ids) && session.question_ids.length > 0
            ? session.question_ids.length
            : sessionSize;
        writeSessionTimer(session.session_id, sessionTimerSeconds(itemCount));
      } else {
        // New sessions are untimed; clear any stale marker (resume never calls this).
        clearSessionTimer(session.session_id);
      }
      navigate(`/sessions/${session.session_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusyKey(null);
    }
  }

  async function resumeSession(sessionId: string) {
    setBusyKey(sessionId);
    setError(null);
    try {
      ensureSessionMode(sessionId, feedbackMode);
      navigate(`/sessions/${sessionId}`);
    } finally {
      setBusyKey(null);
    }
  }

  if (payload === null && !error) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading practice…
      </div>
    );
  }
  if (payload === null) return <ErrorBanner message={error} />;

  const statusMeta = progress ? STATUS_META[progress.status] : null;
  const mastery = progress ? masteryPercent(progress) : null;
  const unseenCount = progress
    ? Math.max(0, progress.question_count - progress.questions_seen)
    : 0;
  const weakCount = weakIds.length;
  const activeMode = MODES.find((item) => item.key === mode) ?? MODES[0];
  const activeFeedback =
    FEEDBACK_MODES.find((item) => item.key === feedbackMode) ?? FEEDBACK_MODES[0];

  return (
    <div className="space-y-6">
      <header>
        <p className="text-muted flex items-center gap-1.5 text-sm">
          <Link to="/" className="hover:text-ink transition">
            Courses
          </Link>
          <span className="text-faint">/</span>
          <Link to={`/courses/${courseId}`} className="hover:text-ink transition truncate">
            {payload.course.title}
          </Link>
          <span className="text-faint">/</span>
          <span className="text-ink2">Practice</span>
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-ink text-3xl font-semibold tracking-tight">Practice</h1>
          {statusMeta ? (
            <span className={`chip ${statusMeta.chip}`}>{statusMeta.label}</span>
          ) : null}
        </div>
        <p className="text-muted mt-1.5 text-sm">
          {payload.counts.all} question{payload.counts.all === 1 ? "" : "s"} across{" "}
          {availableTopics.length} topic{availableTopics.length === 1 ? "" : "s"}. Short mixed
          sessions are the default; choose missed or unseen when you want to focus.
        </p>
      </header>

      <ErrorBanner message={error} />

      {payload.questions.length === 0 ? (
        <EmptyState
          title="No questions yet"
          hint="Build the course first — questions are generated from the merged topics in Course settings."
          action={
            <Link to={`/courses/${courseId}?tab=settings`} className="btn-primary">
              Open Course settings
            </Link>
          }
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_330px]">
          <form onSubmit={onStart} className="panel p-5 sm:p-6">
            <h2 className="text-ink text-lg font-semibold">Build a practice session</h2>
            <p className="text-muted mt-1 text-sm leading-relaxed">
              Sessions are randomized and weighted toward questions you have not seen or
              currently missed.
            </p>

            <div className="mt-5">
              <p className="eyebrow">Question pool</p>
              <div className="mt-2 overflow-x-auto pb-0.5">
                <SlidingPill<PracticePoolMode>
                  ariaLabel="Question pool"
                  value={mode}
                  onChange={(next) => setMode(next)}
                  options={MODES.map((item) => ({
                    value: item.key,
                    title: item.hint,
                    label: (
                      <>
                        <span>{item.label}</span>
                        <span className="text-faint text-[11px] font-medium tabular-nums">
                          {selectedCounts[item.key]}
                        </span>
                      </>
                    ),
                  }))}
                />
              </div>
              <p className="text-muted mt-2 text-xs leading-relaxed">{activeMode.hint}</p>
              <p className="text-faint mt-1 text-[11px] leading-relaxed">
                Question counts and All eligible reflect the selected topics below
                {selectedTopicCount < availableTopics.length
                  ? ` (${selectedTopicCount} of ${availableTopics.length} selected).`
                  : "."}
              </p>
            </div>

            <div className="mt-5">
              <p className="eyebrow">Session length</p>
              <div className="mt-2 overflow-x-auto pb-0.5">
                <SlidingPill
                  ariaLabel="Session length"
                  value={String(size)}
                  onChange={(next) =>
                    setSize(next === "0" ? 0 : next === "10" ? 10 : 20)
                  }
                  options={SIZES.map((item) => ({
                    value: String(item.key),
                    label:
                      item.key === 0
                        ? `${item.label} (${selectedEligible})`
                        : item.label,
                  }))}
                />
              </div>
            </div>

            <div className="mt-5">
              <p className="eyebrow">Answer feedback</p>
              <div className="mt-2 overflow-x-auto pb-0.5">
                <SlidingPill<PracticeMode>
                  ariaLabel="Answer feedback"
                  value={feedbackMode}
                  onChange={(next) => setFeedbackMode(next)}
                  options={FEEDBACK_MODES.map((item) => ({
                    value: item.key,
                    label: item.label,
                    title: item.hint,
                  }))}
                />
              </div>
              <p className="text-muted mt-2 text-xs leading-relaxed">
                {activeFeedback.hint}
              </p>
            </div>

            <div className="mt-5">
              <p className="eyebrow">Timer</p>
              <label className="border-line bg-surface2/50 mt-2 flex cursor-pointer items-start gap-2.5 rounded-lg border px-3.5 py-3">
                <input
                  type="checkbox"
                  className="accent-accent mt-0.5 h-4 w-4 shrink-0 rounded"
                  checked={timed}
                  aria-label="Timer (60s/question)"
                  onChange={(e) => setTimed(e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="text-ink block text-sm font-medium">
                    Timer (60s/question)
                  </span>
                  <span className="text-muted mt-0.5 block text-xs leading-relaxed">
                    {timed
                      ? `Counts down from ${formatCountdown(
                          sessionTimerSeconds(sessionSize),
                        )} for this session and auto-submits at 00:00.`
                      : "Off — answer at your own pace with no countdown."}
                  </span>
                </span>
              </label>
            </div>

            <div className="mt-6">
              <div className="flex flex-wrap items-center gap-2">
                <div>
                  <p className="eyebrow">Topics</p>
                  <p className="text-muted mt-0.5 text-xs">
                    {selectedTopicCount} of {availableTopics.length} selected
                  </p>
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    className="btn-quiet text-xs"
                    onClick={selectWeakTopics}
                    disabled={!progress || weakIds.length === 0}
                    title={
                      progress === null
                        ? "Loading course progress…"
                        : weakIds.length > 0
                          ? "Select topics with latest-attempt accuracy below 90%"
                          : "No weak topics yet — topics appear here once you have answered questions and scored below 90%"
                    }
                  >
                    Weak topics{weakCount > 0 ? ` (${weakCount})` : ""}
                  </button>
                  {topicSearch.trim() ? (
                    <button
                      type="button"
                      className="btn-quiet text-xs"
                      onClick={selectFilteredTopics}
                    >
                      Select shown
                    </button>
                  ) : null}
                  <button type="button" className="btn-quiet text-xs" onClick={selectAllTopics}>
                    Show all
                  </button>
                  <button type="button" className="btn-quiet text-xs" onClick={clearTopics}>
                    Clear
                  </button>
                </div>
              </div>
              {progress && weakIds.length === 0 ? (
                <p className="text-faint mt-1.5 text-[11px] leading-relaxed">
                  No weak topics yet — topics appear here once you have answered questions and
                  scored below 90%.
                </p>
              ) : null}
              {topicNotice ? (
                <p
                  className="text-muted mt-1.5 text-[11px] leading-relaxed"
                  role="status"
                  aria-live="polite"
                >
                  {topicNotice}
                </p>
              ) : null}
              <input
                className="input mt-2 !py-2 text-sm"
                placeholder="Search topics…"
                value={topicSearch}
                onChange={(e) => setTopicSearch(e.target.value)}
                aria-label="Search topics"
              />
              <div className="border-line bg-surface2/50 mt-2 max-h-64 space-y-0.5 overflow-y-auto rounded-lg border p-1.5">
                {filteredTopics.length === 0 ? (
                  <p className="text-muted px-2 py-3 text-sm">No topics match.</p>
                ) : (
                  filteredTopics.map((topic) => {
                    const checked = selectedTopics.has(topic.id);
                    const count = countForTopic(topic.id, mode);
                    const tp = progressByTopic.get(topic.id);
                    const tpPct = tp?.accuracy ?? null;
                    const tpWeak =
                      tpPct !== null && (tp?.answered ?? 0) > 0 && tpPct < 90;
                    return (
                      <label
                        key={topic.id}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition ${
                          checked
                            ? "bg-surface text-ink shadow-sm"
                            : "text-ink2 hover:bg-hover"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="accent-accent mt-0.5 h-4 w-4 shrink-0 rounded"
                          checked={checked}
                          onChange={() => toggleTopic(topic.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="min-w-0 truncate">{topic.title}</span>
                            {tp && tp.topic_quiz_best_score !== null ? (
                              <span
                                className="chip tint-indigo shrink-0 !px-1.5 !py-0 !text-[10px]"
                                title="Best score on a quiz limited to this topic"
                              >
                                Quiz {tp.topic_quiz_best_score}%
                              </span>
                            ) : null}
                          </span>
                          {tp && tpPct !== null ? (
                            <span
                              className={`mt-0.5 flex items-center gap-0.5 text-[11px] tabular-nums ${
                                tpPct === 100
                                  ? "text-greenink font-medium"
                                  : tpWeak
                                    ? "text-amberink"
                                    : "text-muted"
                              }`}
                              title={`${tp.mastered}/${tp.total} questions mastered on latest attempts`}
                            >
                              {tpPct === 100 ? (
                                <>
                                  <Check
                                    className="h-3 w-3 shrink-0"
                                    strokeWidth={2.25}
                                    aria-hidden="true"
                                  />
                                  100%
                                </>
                              ) : (
                                `${tp.mastered}/${tp.total} · ${tpPct}%`
                              )}
                            </span>
                          ) : null}
                        </span>
                        <span
                          className={`mt-0.5 w-6 shrink-0 text-right text-xs tabular-nums ${
                            count > 0 ? "text-muted" : "text-faint"
                          }`}
                        >
                          {count}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="border-line mt-5 flex flex-wrap items-center gap-3 border-t pt-4">
              <p className="text-muted text-sm">
                <span className="text-ink font-semibold tabular-nums">{sessionSize}</span>{" "}
                question{sessionSize === 1 ? "" : "s"} will be selected
                {selectedEligible === 0 ? " — none available in this pool" : "."}
              </p>
              <button
                type="submit"
                className="btn-primary ml-auto !px-5"
                disabled={busyKey !== null || selectedEligible === 0}
              >
                {busyKey === "start" ? <Spinner className="h-4 w-4" /> : null}
                Start practice
              </button>
            </div>
          </form>

          <aside className="space-y-4">
            <section className="panel p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="eyebrow">Course stats</p>
                {progress ? (
                  <span className={`chip ${STATUS_META[progress.status].chip}`}>
                    {STATUS_META[progress.status].label}
                  </span>
                ) : null}
              </div>
              {progress ? (
                <div className="mt-4 space-y-4">
                  <div className="flex items-center gap-4">
                    <MasteryRing
                      value={mastery}
                      size={104}
                      strokeWidth={9}
                      label={mastery === null ? "—" : `${mastery}%`}
                      sublabel="mastered"
                      ariaLabel={
                        mastery === null
                          ? "No questions to master yet"
                          : `${mastery}% of questions mastered`
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-ink text-sm font-semibold tabular-nums">
                        {progress.questions_mastered} / {progress.question_count} questions
                        mastered
                      </p>
                      <p className="text-muted mt-1 text-xs leading-relaxed">
                        Updates whenever you answer a question — never inflated by partial
                        quizzes.
                      </p>
                    </div>
                  </div>

                  <div className="border-line bg-surface2/50 rounded-lg border p-3">
                    <p className="eyebrow">Full quiz</p>
                    {progress.full_quiz_count > 0 ? (
                      <p className="text-ink mt-1 text-sm font-semibold tabular-nums">
                        Best {progress.full_quiz_best_score ?? "—"}% · Latest{" "}
                        {progress.full_quiz_latest_score ?? "—"}%
                      </p>
                    ) : (
                      <>
                        <p className="text-ink2 mt-1 text-sm font-medium">
                          Not attempted yet
                        </p>
                        <p className="text-muted mt-0.5 text-xs leading-relaxed">
                          Take a full-course quiz for an apples-to-apples score.
                        </p>
                      </>
                    )}
                    {progress.mixed_sample_count > 0 ? (
                      <p className="text-muted border-line mt-2 border-t pt-2 text-xs leading-relaxed tabular-nums">
                        Mixed samples: Avg {progress.mixed_sample_avg_score ?? "—"}% across{" "}
                        {progress.mixed_sample_count} quick{" "}
                        {progress.mixed_sample_count === 1 ? "quiz" : "quizzes"}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`chip ${
                        progress.topic_count > 0 &&
                        progress.completed_topics === progress.topic_count
                          ? "tint-green"
                          : "tint-neutral"
                      }`}
                    >
                      Topics complete ({progress.completed_topics}/{progress.topic_count})
                    </span>
                    <span className="chip tint-neutral">Unseen ({unseenCount})</span>
                    <span
                      className={`chip ${
                        progress.questions_missed > 0 ? "tint-rose" : "tint-neutral"
                      }`}
                    >
                      Missed ({progress.questions_missed})
                    </span>
                    <span
                      className={`chip ${weakCount > 0 ? "tint-amber" : "tint-neutral"}`}
                    >
                      Weak topics ({weakCount})
                    </span>
                  </div>

                  <p className="text-muted text-xs leading-relaxed">
                    Mastery updates on every answer. A topic is complete when every question
                    was answered correctly on the latest attempt. Skipped questions do not count.
                  </p>
                  {progress.next_topic_id ? (
                    <Link
                      to={`/courses/${courseId}?topic=${progress.next_topic_id}`}
                      className="btn-ghost w-full !py-2 text-xs"
                    >
                      Continue in notes →
                    </Link>
                  ) : null}
                </div>
              ) : (
                <p className="text-muted mt-3 text-xs leading-relaxed">
                  Course stats will appear once progress loads.
                </p>
              )}
            </section>

            {progress ? (
              <section className="panel p-5">
                <div className="flex items-center justify-between gap-2">
                  <p className="eyebrow">Recent sessions</p>
                  {progress.sessions.length > 0 ? (
                    <span className="text-faint text-xs tabular-nums">
                      {progress.sessions.length}
                    </span>
                  ) : null}
                </div>
                {progress.sessions.length > 0 ? (
                  <ul className="mt-3 space-y-2">
                    {progress.sessions.map((session) => (
                      <li
                        key={session.id}
                        className="border-line bg-surface2/40 flex items-center gap-2 rounded-lg border px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-ink text-xs font-medium tabular-nums">
                              {formatSessionScore(session)}
                            </span>
                            <span
                              className={`chip ${scopeChipClass(session.scope_kind)} max-w-full min-w-0 !px-2 !py-0 !text-[10px]`}
                              title={scopePillLabel(session)}
                            >
                              <span className="truncate">{scopePillLabel(session)}</span>
                            </span>
                          </div>
                          <p className="text-faint mt-0.5 text-[11px]">
                            {formatWhen(session.created_at)}
                          </p>
                        </div>
                        {session.submitted ? (
                          <Link
                            to={`/sessions/${session.id}/results`}
                            className="btn-quiet shrink-0 text-xs"
                          >
                            Review
                          </Link>
                        ) : (
                          <button
                            type="button"
                            className="btn-quiet text-accentink shrink-0 text-xs"
                            disabled={busyKey !== null}
                            onClick={() => void resumeSession(session.id)}
                          >
                            Resume
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted mt-3 text-xs leading-relaxed">
                    No practice sessions yet. Start a short session and your scores and
                    in-progress sessions will appear here.
                  </p>
                )}
              </section>
            ) : null}
          </aside>
        </div>
      )}
    </div>
  );
}
