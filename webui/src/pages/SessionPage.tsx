/**
 * SessionPage — runs one practice session: question card, draft autosave,
 * optional instant feedback, keyboard shortcuts, and final submission to the
 * results route.
 *
 * Responsibilities:
 * - Load a session (redirecting submitted sessions to results) and autosave
 *   answers as drafts every 450ms.
 * - In instant feedback mode, compare the chosen answer locally using the same
 *   rules as the backend and reveal correctness/explanation without submitting.
 *   Mastery stays driven by the backend's latest-attempt grading on submit.
 * - Only the final Submit action calls `submitResults` (answers only) and
 *   advances stats.
 * - Animate question changes directionally (forward from the right, back from
 *   the left) and spring-check selections, settling instantly under reduced
 *   motion.
 *
 * Boundaries: presentation + local UI state only; grading for stats stays on
 * the backend. No forced SM-2 rating prompts, confidence tags, or source
 * citations appear here.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import type { Variants } from "framer-motion";

import { api } from "../api";
import { EASE_OUT_EXPO } from "../components/motion";
import { answersMatch, readSessionMode } from "../components/quiz/quizLogic";
import type { PracticeMode } from "../components/quiz/quizLogic";
import { ErrorBanner, ProgressBar, Spinner } from "../components/ui";
import type { SessionItem } from "../types";

/** Checkmark glyph for chosen/correct options. */
function CheckIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.7-9.3a1 1 0 0 0-1.4-1.4L9 10.6 7.7 9.3a1 1 0 0 0-1.4 1.4l2 2a1 1 0 0 0 1.4 0l4-4Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

/** Cross glyph for incorrect picks. */
function CrossIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM7.3 7.3a1 1 0 0 1 1.4 0L10 8.6l1.3-1.3a1 1 0 1 1 1.4 1.4L11.4 10l1.3 1.3a1 1 0 0 1-1.4 1.4L10 11.4l-1.3 1.3a1 1 0 0 1-1.4-1.4L8.6 10 7.3 8.7a1 1 0 0 1 0-1.4Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

export default function SessionPage() {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const reduceMotion = useReducedMotion() ?? false;
  const [items, setItems] = useState<SessionItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Index plus travel direction (+1 forward, -1 back) drive the slide animation.
  const [nav, setNav] = useState<{ index: number; direction: number }>({
    index: 0,
    direction: 0,
  });
  const index = nav.index;
  const direction = nav.direction;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draftState, setDraftState] = useState<"idle" | "saving" | "saved">("idle");
  const [submitted, setSubmitted] = useState(false);
  const [feedbackMode, setFeedbackMode] = useState<PracticeMode>(() =>
    sessionId ? readSessionMode(sessionId) : "exam",
  );
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const firstAnswersRender = useRef(true);
  const submittingRef = useRef(false);
  const submitRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const draftSessionRef = useRef<string | null>(null);

  useEffect(() => {
    firstAnswersRender.current = true;
    submittingRef.current = false;
    draftSessionRef.current = null;
    setSubmitted(false);
    setSubmitting(false);
    setConfirming(false);
    setError(null);
    setItems(null);
    setNav({ index: 0, direction: 0 });
    setDraftState("idle");
    setAnswers({});
    setRevealed({});
    const mode = sessionId ? readSessionMode(sessionId) : "exam";
    setFeedbackMode(mode);
    let cancelled = false;
    api
      .getSession(sessionId)
      .then((data) => {
        if (cancelled) return;
        // Submitted sessions are read-only; send the learner to results.
        if (data.submitted) {
          setSubmitted(true);
          navigate(`/sessions/${sessionId}/results`, { replace: true });
          return;
        }
        const draft = data.draft_answers ?? {};
        if (mode === "instant") {
          // Choice answers restored from a draft were already revealed when picked.
          const restoredRevealed: Record<string, boolean> = {};
          for (const item of data.items) {
            if (item.question.type !== "short" && (draft[item.question.id] ?? "") !== "") {
              restoredRevealed[item.question.id] = true;
            }
          }
          setRevealed(restoredRevealed);
        }
        draftSessionRef.current = sessionId;
        setItems(data.items);
        setAnswers(draft);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [navigate, sessionId]);

  /* Autosave in-progress answers so a refresh or exit never loses work. */
  useEffect(() => {
    if (!items || submitted || draftSessionRef.current !== sessionId) return;
    if (firstAnswersRender.current) {
      firstAnswersRender.current = false;
      return;
    }
    setDraftState("saving");
    const timer = window.setTimeout(() => {
      api
        .saveDraft(sessionId, answers)
        .then(() => setDraftState("saved"))
        .catch(() => setDraftState("idle"));
    }, 450);
    return () => window.clearTimeout(timer);
  }, [answers, items, sessionId, submitted]);

  const current = items && items.length > 0 ? items[Math.min(index, items.length - 1)] : null;
  const question = current?.question ?? null;
  const chosen = question ? (answers[question.id] ?? "") : "";
  const instant = feedbackMode === "instant";
  const isRevealed = instant && question ? Boolean(revealed[question.id]) : false;
  const isAnswerCorrect = isRevealed && question ? answersMatch(question, chosen) : false;
  const answeredCount = useMemo(
    () => (items ?? []).filter((item) => (answers[item.question.id] ?? "") !== "").length,
    [items, answers],
  );
  const unanswered = (items?.length ?? 0) - answeredCount;
  const isLast = items ? index === items.length - 1 : false;

  const go = useCallback(
    (next: number) => {
      if (!items) return;
      setNav((prev) => {
        const clamped = Math.max(0, Math.min(items.length - 1, next));
        if (clamped === prev.index) return prev;
        return { index: clamped, direction: clamped > prev.index ? 1 : -1 };
      });
    },
    [items],
  );

  const chooseOption = useCallback(
    (questionId: string, option: string) => {
      // Instant feedback locks the answer once revealed so the score stays honest.
      if (instant && revealed[questionId]) return;
      setAnswers((prev) => ({ ...prev, [questionId]: option }));
      setConfirming(false);
      if (instant) setRevealed((prev) => ({ ...prev, [questionId]: true }));
    },
    [instant, revealed],
  );

  /** Reveal local correctness/explanation for a typed short answer. */
  function onCheckShort() {
    if (!question || !instant || isRevealed || chosen.trim() === "") return;
    setRevealed((prev) => ({ ...prev, [question.id]: true }));
    setConfirming(false);
  }

  async function onSubmit() {
    // Synchronous guard so repeated Enter/click cannot submit twice.
    if (submittingRef.current) return;
    if (unanswered > 0 && !confirming) {
      setConfirming(true);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      // Mastery is graded server-side from answers alone; no ratings are sent.
      const result = await api.submitResults(sessionId, answers);
      try {
        sessionStorage.setItem(`results:${sessionId}`, JSON.stringify(result.results));
      } catch {
        // Cache is optional; ResultsPage refetches when sessionStorage is blocked.
      }
      navigate(`/sessions/${sessionId}/results`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      submittingRef.current = false;
      setSubmitting(false);
      setConfirming(false);
    }
  }

  /* Keep the keyboard listener on the latest submit closure. */
  useEffect(() => {
    submitRef.current = onSubmit;
  });

  /* Keyboard: arrows move, digits pick, Enter goes next or triggers submit. */
  useEffect(() => {
    if (!current || !question) return;
    const options = current.options;
    const questionId = question.id;
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          (target instanceof HTMLElement && target.isContentEditable))
      ) {
        return;
      }
      if (event.key === "ArrowRight") {
        go(index + 1);
      } else if (event.key === "ArrowLeft") {
        go(index - 1);
      } else if (event.key === "Enter") {
        if (event.repeat) return;
        // Focused buttons/links keep native Enter activation (picking, pills, nav).
        if (target?.closest("button, a, [role='button']")) return;
        event.preventDefault();
        if (isLast) void submitRef.current();
        else go(index + 1);
      } else {
        const slot = "123456789".indexOf(event.key);
        if (slot >= 0 && slot < options.length) {
          chooseOption(questionId, options[slot]);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chooseOption, current, go, index, isLast, question]);

  /* Warn before losing answers on reload/leave. */
  useEffect(() => {
    if (answeredCount === 0) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [answeredCount]);

  if (submitted || (items === null && !error)) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading session…
      </div>
    );
  }
  if (!items) return <ErrorBanner message={error} />;
  if (items.length === 0) {
    return (
      <div className="panel text-muted p-10 text-center text-sm">
        This session has no questions.
      </div>
    );
  }
  if (!current || !question) return <ErrorBanner message={error} />;

  // Directional slide: forward questions enter from +24px, previous from -24px.
  const slideOffset = reduceMotion ? 0 : 24;
  const cardVariants: Variants = {
    enter: (dir: number) => ({
      opacity: 0,
      x: dir >= 0 ? slideOffset : -slideOffset,
    }),
    center: { opacity: 1, x: 0 },
    exit: (dir: number) => ({
      opacity: 0,
      x: dir >= 0 ? -slideOffset : slideOffset,
    }),
  };
  const slideTransition = reduceMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: EASE_OUT_EXPO };
  const springPop = reduceMotion
    ? { duration: 0 }
    : { type: "spring" as const, stiffness: 520, damping: 22, mass: 0.6 };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <div className="text-muted flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to={`/courses/${question.course_id}/quiz`}
              className="hover:text-ink transition text-xs"
            >
              ← Exit to practice
            </Link>
            <span className="text-ink2">
              Question{" "}
              <span className="text-ink font-semibold tabular-nums">{index + 1}</span> of{" "}
              <span className="tabular-nums">{items.length}</span>
            </span>
            <span className={`chip ${instant ? "tint-indigo" : "tint-neutral"}`}>
              {instant ? "Instant feedback" : "Exam mode"}
            </span>
          </div>
          <span className="flex items-center gap-3 tabular-nums">
            {draftState === "saving" ? (
              <span className="text-faint text-xs">Saving draft…</span>
            ) : draftState === "saved" ? (
              <span className="text-greenink text-xs">Draft saved</span>
            ) : null}
            <span>
              {answeredCount} of {items.length} answered
            </span>
          </span>
        </div>
        <div className="mt-2.5">
          <ProgressBar pct={(answeredCount / items.length) * 100} />
        </div>
      </header>

      <ErrorBanner message={error} />

      <AnimatePresence mode="wait" custom={direction} initial={false}>
        <motion.article
          key={question.id}
          custom={direction}
          variants={cardVariants}
          initial="enter"
          animate="center"
          exit="exit"
          transition={slideTransition}
          className="panel p-6 sm:p-8"
        >
          <h2 className="text-ink text-xl leading-snug font-semibold sm:text-[1.45rem]">
            {question.prompt}
          </h2>

          <div className="mt-6 space-y-2.5" role="radiogroup" aria-label="Answer options">
            {current.options.length > 0 ? (
              current.options.map((option, optionIndex) => {
                const isChosen = chosen === option;
                const isCorrectOption = isRevealed && option === question.answer;
                const isWrongPick = isRevealed && isChosen && !isCorrectOption;
                const optionState = isRevealed
                  ? isCorrectOption
                    ? "border-greenline bg-greenbg text-ink font-medium"
                    : isWrongPick
                      ? "border-roseline bg-rosebg text-ink font-medium"
                      : "border-line bg-surface text-muted opacity-70"
                  : isChosen
                    ? "border-accent bg-accentsoft text-ink font-medium"
                    : "border-line bg-surface text-ink2 hover:border-linestrong hover:bg-hover";
                const badgeState = isRevealed
                  ? isCorrectOption
                    ? "border-greenline bg-greenbg text-greenink"
                    : isWrongPick
                      ? "border-roseline bg-rosebg text-roseink"
                      : "border-line text-faint"
                  : isChosen
                    ? "border-accent bg-accent text-[color:var(--accent-contrast)]"
                    : "border-line text-muted";
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={isChosen}
                    disabled={isRevealed}
                    onClick={() => chooseOption(question.id, option)}
                    className={`relative flex min-h-11 w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-[15px] transition-[border-color,background-color,color,box-shadow,opacity] duration-200 disabled:cursor-default ${optionState}`}
                  >
                    {/* Spring-drawn ring confirms the pick without shifting layout. */}
                    {isChosen && !isRevealed ? (
                      <motion.span
                        aria-hidden="true"
                        className="ring-accent/25 pointer-events-none absolute inset-0 rounded-lg ring-2"
                        initial={reduceMotion ? false : { opacity: 0, scale: 0.985 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={
                          reduceMotion
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 460, damping: 28, mass: 0.7 }
                        }
                      />
                    ) : null}
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold transition-colors duration-200 ${badgeState} ${
                        isChosen && !isRevealed && !reduceMotion ? "animate-pop" : ""
                      }`}
                    >
                      {String.fromCharCode(65 + optionIndex)}
                    </span>
                    <span className="min-w-0 flex-1">{option}</span>
                    {isRevealed && isCorrectOption ? (
                      <motion.span
                        className="shrink-0"
                        initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={springPop}
                      >
                        <CheckIcon className="text-greenink h-4 w-4" />
                      </motion.span>
                    ) : isRevealed && isWrongPick ? (
                      <motion.span
                        className="shrink-0"
                        initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={springPop}
                      >
                        <CrossIcon className="text-roseink h-4 w-4" />
                      </motion.span>
                    ) : !isRevealed && isChosen ? (
                      <motion.span
                        className="shrink-0"
                        initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={springPop}
                      >
                        <CheckIcon className="text-accent h-4 w-4" />
                      </motion.span>
                    ) : null}
                  </button>
                );
              })
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  className={`input ${
                    isRevealed ? (isAnswerCorrect ? "!border-greenline" : "!border-roseline") : ""
                  }`}
                  placeholder="Type your answer…"
                  value={chosen}
                  readOnly={isRevealed}
                  onChange={(e) => {
                    if (isRevealed) return;
                    setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }));
                    setConfirming(false);
                  }}
                  onKeyDown={(e) => {
                    // Enter inside the input checks the typed answer instead of navigating.
                    if (e.key !== "Enter" || !instant || isRevealed) return;
                    if (chosen.trim() === "") return;
                    e.preventDefault();
                    e.currentTarget.blur();
                    onCheckShort();
                  }}
                  aria-label="Your answer"
                />
                {instant && !isRevealed ? (
                  <button
                    type="button"
                    className="btn-ghost shrink-0 text-sm"
                    disabled={chosen.trim() === ""}
                    onClick={onCheckShort}
                  >
                    Check answer
                  </button>
                ) : null}
              </div>
            )}
          </div>

          {isRevealed ? (
            <motion.div
              key={`feedback-${question.id}`}
              role="status"
              aria-live="polite"
              className="mt-5"
              initial={reduceMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={
                reduceMotion ? { duration: 0 } : { duration: 0.22, ease: EASE_OUT_EXPO }
              }
            >
              <div
                className={`rounded-lg border px-4 py-3.5 text-sm ${
                  isAnswerCorrect ? "tint-green" : "tint-rose"
                }`}
              >
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {isAnswerCorrect ? (
                      <CheckIcon className="h-4 w-4" />
                    ) : (
                      <CrossIcon className="h-4 w-4" />
                    )}
                    {isAnswerCorrect ? "Correct" : "Not quite"}
                  </span>
                  {!isAnswerCorrect ? (
                    <span className="font-normal">
                      Correct answer: <span className="font-semibold">{question.answer}</span>
                    </span>
                  ) : null}
                </p>
                {question.explanation ? (
                  <p className="mt-1.5 leading-relaxed opacity-90">{question.explanation}</p>
                ) : null}
              </div>
            </motion.div>
          ) : null}
        </motion.article>
      </AnimatePresence>

      <nav className="border-line bg-canvas/95 sticky bottom-0 z-20 -mx-4 border-t px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-ghost text-sm"
            disabled={index === 0}
            onClick={() => go(index - 1)}
          >
            ← Previous
          </button>
          <div className="flex flex-1 items-center justify-center gap-1.5">
            {items.length <= 24 ? (
              items.map((item, i) => (
                <button
                  key={item.question.id}
                  type="button"
                  aria-label={`Go to question ${i + 1}`}
                  onClick={() => go(i)}
                  className={`h-2.5 rounded-full transition-[width] ${
                    i === index
                      ? "bg-accent w-7"
                      : (answers[item.question.id] ?? "") !== ""
                        ? "bg-accent/40 w-2.5"
                        : "bg-track2 hover:bg-faint w-2.5"
                  }`}
                />
              ))
            ) : (
              /* Long sessions: per-question dots become noise, so show position. */
              <span className="text-muted text-xs font-medium tabular-nums">
                {index + 1} / {items.length}
              </span>
            )}
          </div>
          {isLast ? (
            <button
              type="button"
              className="btn-primary text-sm"
              disabled={submitting}
              onClick={() => void onSubmit()}
            >
              {submitting ? <Spinner className="h-4 w-4" /> : null}
              {confirming
                ? unanswered > 0
                  ? `Submit with ${unanswered} unanswered?`
                  : "Confirm submit"
                : "Submit answers"}
            </button>
          ) : (
            <button type="button" className="btn-primary text-sm" onClick={() => go(index + 1)}>
              Next →
            </button>
          )}
        </div>
        <p
          className="text-faint mt-2 flex flex-wrap items-center justify-center gap-1.5 text-[11px]"
          aria-hidden="true"
        >
          <span className="kbd">←</span>
          <span className="kbd">→</span>
          <span>move</span>
          {current.options.length > 0 ? (
            <>
              <span className="mx-1">·</span>
              <span className="kbd">1</span>
              <span>–</span>
              <span className="kbd">{Math.min(9, current.options.length)}</span>
              <span>pick</span>
            </>
          ) : null}
          <span className="mx-1">·</span>
          <span className="kbd">Enter</span>
          <span>{isLast ? "submit" : "next"}</span>
        </p>
      </nav>
    </div>
  );
}
