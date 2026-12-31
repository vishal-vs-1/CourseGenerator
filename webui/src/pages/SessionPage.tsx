/**
 * SessionPage — runs one practice session: question card, reliable draft
 * autosave, optional instant feedback, question navigator, optional timer,
 * keyboard shortcuts, submission summary, and final submission to results.
 *
 * Responsibilities:
 * - Load a session (redirecting submitted sessions to results), restore the
 *   backend `current_index`, draft answers, and flagged question ids, and
 *   persist every edit through a serialized DraftSaveQueue (choice/flag/nav
 *   edits save immediately; short-answer typing debounces 200 ms). Pending
 *   drafts flush on unmount, Exit, pagehide, visibility hidden, and Submit.
 * - Surface draft save failures with "Draft not saved" + Retry without ever
 *   discarding local answers.
 * - Treat whitespace-only answers as blank via `isAnswered` everywhere.
 * - Support clearing an answer (resetting instant-feedback reveal/lock),
 *   flagging questions, reporting broken questions, and jumping to topic notes.
 * - In instant feedback mode, compare the chosen answer locally using the same
 *   rules as the backend and reveal correctness/explanation without submitting.
 * - Show a submission summary modal with answered/unanswered/flagged counts
 *   and an unanswered warning before calling `submitResults` (answers only).
 * - Timed sessions use the server-persisted absolute `timer_expires_at`
 *   (legacy localStorage seconds become an absolute fallback deadline), derive
 *   remaining time from the current clock so background throttling cannot slow
 *   it, preserve the expired state until submission succeeds, and offer a
 *   visible retry action if automatic submission fails.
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
import { Clock, Flag, MoreHorizontal } from "lucide-react";

import { api } from "../api";
import { AnimatedModal, DropdownPanel, EASE_OUT_EXPO } from "../components/motion";
import { hasOpenOverlay } from "../components/ShortcutHelp";
import { DraftSaveQueue } from "../components/quiz/draftSaveQueue";
import type { DraftSaveStatus } from "../components/quiz/draftSaveQueue";
import { QuestionNavigator } from "../components/quiz/QuestionNavigator";
import { ReportQuestionButton } from "../components/quiz/ReportQuestionButton";
import {
  answersMatch,
  clearSessionTimer,
  formatCountdown,
  isAnswered,
  nextUnansweredIndex,
  readSessionMode,
  readSessionTimer,
  resolveInitialIndex,
  sanitizeAnswers,
} from "../components/quiz/quizLogic";
import type { PracticeMode } from "../components/quiz/quizLogic";
import { ErrorBanner, ProgressBar, Spinner } from "../components/ui";
import type { SessionItem } from "../types";

/** Controls that keep native Enter/Space activation instead of page shortcuts. */
const INTERACTIVE_SELECTOR =
  "button, a, summary, input, textarea, select, [role='button'], [role='radio'], [role='menuitem'], [role='option'], [role='tab']";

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

/** Check mark for the right answer: the tick draws itself inside the circle. */
function DrawnCheck() {
  return (
    <svg viewBox="0 0 20 20" className="text-greenink h-5 w-5" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="currentColor" opacity="0.18" />
      <path
        className="tick-draw"
        d="m6.3 10.4 2.5 2.5 5-5.4"
        pathLength={1}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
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
  const [flags, setFlags] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [draftState, setDraftState] = useState<DraftSaveStatus>("idle");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [feedbackMode, setFeedbackMode] = useState<PracticeMode>(() =>
    sessionId ? readSessionMode(sessionId) : "exam",
  );
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [timerDeadline, setTimerDeadline] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  // Set when the backend rejects a post-expiry draft save with `locked: true`.
  const [serverLocked, setServerLocked] = useState(false);

  const submittingRef = useRef(false);
  const submittedRef = useRef(false);
  const autoSubmittedRef = useRef(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const draftSessionRef = useRef<string | null>(null);
  const queueRef = useRef<DraftSaveQueue | null>(null);
  const answersRef = useRef<Record<string, string>>({});
  const flagsRef = useRef<string[]>([]);
  const indexRef = useRef(0);
  const timerDeadlineRef = useRef<number | null>(null);
  const serverLockedRef = useRef(false);
  const submitRef = useRef<() => void>(() => undefined);
  const autoSubmitRef = useRef<() => Promise<void>>(() => Promise.resolve());

  /**
   * Whether answer inputs, choices, and draft writes are frozen right now.
   *
   * Reads refs so debounced saves and callbacks observe timer expiry without
   * waiting for a React render, and treats submission as already locked.
   */
  const isAnswerLockedNow = useCallback((): boolean => {
    if (submittedRef.current) return true;
    if (serverLockedRef.current) return true;
    const deadline = timerDeadlineRef.current;
    return deadline !== null && deadline <= Date.now();
  }, []);

  useEffect(() => {
    submittingRef.current = false;
    submittedRef.current = false;
    autoSubmittedRef.current = false;
    draftSessionRef.current = null;
    queueRef.current?.dispose();
    queueRef.current = null;
    setSubmitted(false);
    setSubmitting(false);
    setSummaryOpen(false);
    setActionsOpen(false);
    setError(null);
    setItems(null);
    setNav({ index: 0, direction: 0 });
    setDraftState("idle");
    setDraftError(null);
    setAnswers({});
    answersRef.current = {};
    setFlags([]);
    flagsRef.current = [];
    indexRef.current = 0;
    setRevealed({});
    setTimerDeadline(null);
    timerDeadlineRef.current = null;
    setServerLocked(false);
    serverLockedRef.current = false;
    const mode = sessionId ? readSessionMode(sessionId) : "exam";
    setFeedbackMode(mode);
    // Legacy marker converted to an absolute deadline only when the backend
    // did not store timer_expires_at (older sessions).
    const timerMarker = sessionId ? readSessionTimer(sessionId) : null;
    let cancelled = false;
    api
      .getSession(sessionId)
      .then((data) => {
        if (cancelled) return;
        // Submitted sessions are read-only; send the learner to results.
        if (data.submitted) {
          submittedRef.current = true;
          setSubmitted(true);
          clearSessionTimer(sessionId);
          navigate(`/sessions/${sessionId}/results`, { replace: true });
          return;
        }
        const draft = sanitizeAnswers(data.draft_answers ?? {});
        const questionIds = data.items.map((item) => item.question.id);
        const validIds = new Set(questionIds);
        const uniqueFlags: string[] = [];
        for (const id of Array.isArray(data.flags) ? data.flags : []) {
          if (typeof id === "string" && validIds.has(id) && !uniqueFlags.includes(id)) {
            uniqueFlags.push(id);
          }
        }
        const restoredIndex = resolveInitialIndex(data.current_index, questionIds, draft);
        if (mode === "instant") {
          // Choice answers restored from a draft were already revealed when picked.
          const restoredRevealed: Record<string, boolean> = {};
          for (const item of data.items) {
            if (
              item.question.type !== "short" &&
              isAnswered(draft[item.question.id])
            ) {
              restoredRevealed[item.question.id] = true;
            }
          }
          setRevealed(restoredRevealed);
        }
        answersRef.current = draft;
        flagsRef.current = uniqueFlags;
        indexRef.current = restoredIndex;
        draftSessionRef.current = sessionId;
        queueRef.current = new DraftSaveQueue({
          save: async (snapshot) => {
            // Draft writes after expiry are ignored locally instead of racing
            // the server's timer lock.
            if (isAnswerLockedNow()) return { ok: true, locked: true };
            const result = await api.saveDraft(sessionId, snapshot.answers, {
              current_index: snapshot.currentIndex,
              flags: snapshot.flags,
            });
            if (result?.locked) {
              serverLockedRef.current = true;
              if (draftSessionRef.current === sessionId) setServerLocked(true);
            }
            return result;
          },
          onStatus: (status, saveError) => {
            // Ignore stale callbacks if this queue belongs to a previous session.
            if (draftSessionRef.current !== sessionId) return;
            setDraftState(status);
            setDraftError(saveError);
          },
          debounceMs: 200,
        });
        setItems(data.items);
        setAnswers(draft);
        setFlags(uniqueFlags);
        setNav({ index: restoredIndex, direction: 0 });
        if (data.timer_expires_at) {
          const parsed = Date.parse(data.timer_expires_at);
          if (!Number.isNaN(parsed)) {
            timerDeadlineRef.current = parsed;
            setTimerDeadline(parsed);
            setNowMs(Date.now());
          }
        } else if (timerMarker !== null) {
          const fallbackDeadline = Date.now() + timerMarker * 1000;
          timerDeadlineRef.current = fallbackDeadline;
          setTimerDeadline(fallbackDeadline);
          setNowMs(Date.now());
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isAnswerLockedNow, navigate, sessionId]);

  /* Flush pending drafts when the tab is hidden, closed, or the route unmounts. */
  useEffect(() => {
    function flushPending() {
      void queueRef.current?.flush();
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") flushPending();
    }
    window.addEventListener("pagehide", flushPending);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushPending);
      document.removeEventListener("visibilitychange", onVisibility);
      // dispose() fires one last save for unsaved edits and suppresses state
      // updates so an unmounted page never calls setState.
      queueRef.current?.dispose();
      queueRef.current = null;
      draftSessionRef.current = null;
    };
  }, [sessionId]);

  /** Queue the latest complete draft snapshot for persistence. */
  const enqueueDraft = useCallback(
    (
      patch: {
        answers?: Record<string, string>;
        currentIndex?: number;
        flags?: string[];
      },
      immediate: boolean,
    ) => {
      const queue = queueRef.current;
      if (!queue || submittedRef.current || isAnswerLockedNow()) return;
      queue.update(
        {
          answers: sanitizeAnswers(patch.answers ?? answersRef.current),
          currentIndex: patch.currentIndex ?? indexRef.current,
          flags: patch.flags ?? flagsRef.current,
        },
        { immediate },
      );
    },
    [isAnswerLockedNow],
  );

  const current =
    items && items.length > 0 ? items[Math.min(index, items.length - 1)] : null;
  const question = current?.question ?? null;
  const chosen = question ? (answers[question.id] ?? "") : "";
  const instant = feedbackMode === "instant";
  const isRevealed = instant && question ? Boolean(revealed[question.id]) : false;
  const isAnswerCorrect = isRevealed && question ? answersMatch(question, chosen) : false;
  const answeredCount = useMemo(
    () => (items ?? []).filter((item) => isAnswered(answers[item.question.id])).length,
    [items, answers],
  );
  const unanswered = (items?.length ?? 0) - answeredCount;
  const flaggedCount = useMemo(() => {
    if (!items) return 0;
    const flagSet = new Set(flags);
    return items.reduce(
      (count, item) => count + (flagSet.has(item.question.id) ? 1 : 0),
      0,
    );
  }, [items, flags]);
  const isLast = items ? index === items.length - 1 : false;
  const isCurrentFlagged = question ? flags.includes(question.id) : false;
  const hasTimer = timerDeadline !== null;
  const timerRemaining =
    timerDeadline === null ? null : Math.max(0, Math.ceil((timerDeadline - nowMs) / 1000));
  const timerExpired = timerDeadline !== null && (timerDeadline <= nowMs || timerRemaining === 0);
  // Answers are frozen once the countdown expires or the server locks the draft.
  const answersLocked = !submitted && (timerExpired || serverLocked);

  const go = useCallback(
    (next: number) => {
      if (!items || items.length === 0) return;
      const clamped = Math.max(0, Math.min(items.length - 1, next));
      if (clamped === indexRef.current) return;
      setActionsOpen(false);
      indexRef.current = clamped;
      setNav((prev) => {
        if (clamped === prev.index) return prev;
        return { index: clamped, direction: clamped > prev.index ? 1 : -1 };
      });
      enqueueDraft({ currentIndex: clamped }, true);
    },
    [enqueueDraft, items],
  );

  const chooseOption = useCallback(
    (questionId: string, option: string) => {
      // Expiry or an instant-feedback reveal freezes the selected answer.
      if (isAnswerLockedNow()) return;
      if (instant && revealed[questionId]) return;
      const nextAnswers = { ...answersRef.current, [questionId]: option };
      answersRef.current = nextAnswers;
      setAnswers(nextAnswers);
      setSummaryOpen(false);
      if (instant) setRevealed((prev) => ({ ...prev, [questionId]: true }));
      enqueueDraft({ answers: nextAnswers }, true);
    },
    [enqueueDraft, instant, isAnswerLockedNow, revealed],
  );

  /** Update a typed short answer locally and debounce the draft save (200 ms). */
  function onShortChange(questionId: string, value: string): void {
    if (isAnswerLockedNow()) return;
    if (instant && revealed[questionId]) return;
    const nextAnswers = { ...answersRef.current, [questionId]: value };
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
    setSummaryOpen(false);
    enqueueDraft({ answers: nextAnswers }, false);
  }

  /** Reveal local correctness/explanation for a typed short answer. */
  function onCheckShort() {
    if (isAnswerLockedNow()) return;
    if (!question || !instant || isRevealed) return;
    if (!isAnswered(answersRef.current[question.id])) return;
    setRevealed((prev) => ({ ...prev, [question.id]: true }));
    setSummaryOpen(false);
  }

  /** Remove the current answer and unlock instant feedback for a fresh attempt. */
  function clearAnswer() {
    if (!question || isAnswerLockedNow()) return;
    const nextAnswers = { ...answersRef.current };
    delete nextAnswers[question.id];
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
    setRevealed((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    setSummaryOpen(false);
    enqueueDraft({ answers: nextAnswers }, true);
  }

  /** Toggle the review flag for one question and persist the flags list. */
  function toggleFlag(questionId: string) {
    const nextFlags = flagsRef.current.includes(questionId)
      ? flagsRef.current.filter((id) => id !== questionId)
      : [...flagsRef.current, questionId];
    flagsRef.current = nextFlags;
    setFlags(nextFlags);
    enqueueDraft({ flags: nextFlags }, true);
  }

  /** Jump to the next unanswered question (wrapping) when one exists. */
  function goToNextUnanswered() {
    if (!items) return;
    const ids = items.map((item) => item.question.id);
    const target = nextUnansweredIndex(ids, answersRef.current, indexRef.current);
    if (target >= 0) go(target);
  }

  /** Open the pre-submission summary modal and flush pending draft edits. */
  const openSummary = useCallback(() => {
    if (submittingRef.current || submittedRef.current) return;
    setActionsOpen(false);
    void queueRef.current?.flush();
    setSummaryOpen(true);
  }, []);

  /** Submit the latest answers once, guarded against double-clicks and timers. */
  const performSubmit = useCallback(async () => {
    if (submittingRef.current || submittedRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setSummaryOpen(false);
    try {
      // Flush any debounced draft edit before grading; failures do not block submit.
      await queueRef.current?.flush();
      const payloadAnswers = sanitizeAnswers(answersRef.current);
      // Mastery is graded server-side from answers alone; no ratings are sent.
      const result = await api.submitResults(sessionId, payloadAnswers);
      try {
        sessionStorage.setItem(`results:${sessionId}`, JSON.stringify(result));
      } catch {
        // Cache is optional; ResultsPage refetches when sessionStorage is blocked.
      }
      clearSessionTimer(sessionId);
      submittedRef.current = true;
      navigate(`/sessions/${sessionId}/results`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [navigate, sessionId]);

  /* Keep callbacks fresh for the keyboard listener and countdown timer. */
  useEffect(() => {
    submitRef.current = openSummary;
    autoSubmitRef.current = performSubmit;
  });

  /* Recompute remaining time from the absolute deadline each tick; background
     tab throttling cannot stretch an exam clock. */
  useEffect(() => {
    if (!hasTimer || !items || submitted) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(interval);
  }, [hasTimer, items, submitted]);

  /* Auto-submit exactly once when the countdown reaches zero. The expired
     state stays visible; a failed submit offers an explicit retry button. */
  useEffect(() => {
    if (timerDeadline === null || timerDeadline > nowMs || !items || submitted) return;
    if (autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    void autoSubmitRef.current();
  }, [timerDeadline, nowMs, items, submitted]);

  /* Keyboard: arrows move, digits pick, Enter goes next or opens submit summary. */
  useEffect(() => {
    if (!current || !question || summaryOpen) return;
    const options = current.options;
    const questionId = question.id;
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // Dialogs, menus, and aria-modal overlays own the keyboard while open.
      if (hasOpenOverlay()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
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
        // Focused controls, summaries, and menu items keep native Enter activation.
        if (target?.closest(INTERACTIVE_SELECTOR)) return;
        event.preventDefault();
        if (isLast) submitRef.current();
        else go(index + 1);
      } else if (!isAnswerLockedNow()) {
        // Choice keys are frozen after timer expiry; navigation still works.
        const slot = "123456789".indexOf(event.key);
        if (slot >= 0 && slot < options.length) {
          chooseOption(questionId, options[slot]);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chooseOption, current, go, index, isAnswerLockedNow, isLast, question, summaryOpen]);

  /* Close the question-actions menu on Escape or an outside pointer press. */
  useEffect(() => {
    if (!actionsOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setActionsOpen(false);
      const trigger = actionsRef.current?.querySelector("button");
      if (trigger instanceof HTMLElement) trigger.focus();
    }
    function onOutside(event: Event) {
      const menu = actionsRef.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) {
        setActionsOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("click", onOutside);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("click", onOutside);
    };
  }, [actionsOpen]);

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
    <div className="mx-auto max-w-5xl">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-6">
        <div className="order-2 min-w-0 space-y-6 lg:order-1">
          <header>
            <div className="text-muted flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  to={`/courses/${question.course_id}?tab=practice`}
                  className="hover:text-ink transition text-xs"
                  onClick={() => void queueRef.current?.flush()}
                >
                  ← Exit
                </Link>
                <span className="text-ink2 text-sm font-medium tabular-nums">
                  {index + 1} of {items.length}
                </span>
                <span className="text-xs tabular-nums">{answeredCount} of {items.length} answered</span>
                {timerRemaining !== null ? (
                  <span
                    role="timer"
                    aria-label="Time remaining"
                    className={`inline-flex items-center gap-1 text-sm font-medium tabular-nums ${
                      timerRemaining <= 60 ? "text-roseink" : "text-ink2"
                    }`}
                  >
                    <Clock className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {formatCountdown(timerRemaining)}
                  </span>
                ) : null}
              </div>
              <span className="flex flex-wrap items-center gap-2 tabular-nums">
                <span role="status" aria-live="polite" className="flex items-center gap-1.5 text-xs">
                  {draftState === "saving" ? (
                    <span className="text-faint">Saving…</span>
                  ) : draftState === "error" ? (
                    <>
                      <span className="text-roseink" title={draftError ?? "Draft could not be saved"}>
                        Draft not saved
                      </span>
                      <button
                        type="button"
                        className="btn-quiet !px-2 !py-0.5 text-xs"
                        onClick={() => queueRef.current?.retry()}
                      >
                        Retry
                      </button>
                    </>
                  ) : null}
                </span>
                <button
                  type="button"
                  aria-pressed={isCurrentFlagged}
                  aria-label={isCurrentFlagged ? "Unflag question" : "Flag question"}
                  onClick={() => toggleFlag(question.id)}
                  title={isCurrentFlagged ? "Remove flag" : "Flag this question for review"}
                  className={`btn-quiet !px-2 !py-0.5 text-xs ${
                    isCurrentFlagged ? "!text-amberink" : ""
                  }`}
                >
                  <Flag className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  {isCurrentFlagged ? "Flagged" : "Flag"}
                </button>
              </span>
            </div>
            <div className="mt-2.5">
              <ProgressBar pct={(answeredCount / items.length) * 100} />
            </div>
          </header>

          <ErrorBanner message={error} />
          {answersLocked ? (
            <div
              role="alert"
              className="border-roseline bg-rosebg text-roseink flex flex-wrap items-center gap-2 rounded-lg border px-4 py-2.5 text-sm"
            >
              <span className="min-w-0 flex-1">
                Time is up. Submit your answers to finish.
              </span>
              <span className="shrink-0 text-xs font-medium">Answers are locked.</span>
              <button
                type="button"
                className="btn-primary shrink-0 !py-1.5 text-xs"
                disabled={submitting}
                onClick={() => void performSubmit()}
              >
                {submitting ? <Spinner className="h-3.5 w-3.5" /> : null}
                Submit now
              </button>
            </div>
          ) : null}

          <AnimatePresence mode="wait" custom={direction} initial={false}>
            <motion.article
              key={question.id}
              custom={direction}
              variants={cardVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={slideTransition}
              className="panel p-4 sm:p-8"
            >
              <div className="mb-3 flex justify-end">
                <div ref={actionsRef} className="relative">
                  <button
                    type="button"
                    className="btn-quiet !p-1.5"
                    aria-label="Question actions"
                    title="Question actions"
                    aria-expanded={actionsOpen}
                    aria-haspopup="menu"
                    onClick={() => setActionsOpen((open) => !open)}
                  >
                    <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <DropdownPanel
                    open={actionsOpen}
                    role="menu"
                    aria-label="Question actions menu"
                    className="border-line bg-surface absolute right-0 z-20 mt-1 flex w-44 origin-top-right flex-col gap-1 rounded-lg border p-1 shadow-xl"
                  >
                      {isAnswered(chosen) ? (
                        <button
                          type="button"
                          className="hover:bg-hover text-ink rounded-md px-2 py-1.5 text-left text-xs disabled:cursor-not-allowed disabled:opacity-50"
                          disabled={answersLocked}
                          onClick={() => {
                            clearAnswer();
                            setActionsOpen(false);
                          }}
                        >
                          Clear answer
                        </button>
                      ) : null}
                      <ReportQuestionButton questionId={question.id} />
                  </DropdownPanel>
                </div>
              </div>

              <h2 className="text-ink text-xl leading-snug font-semibold sm:text-[1.45rem]">
                {question.prompt}
              </h2>

              <div
                className="mt-6 space-y-2.5"
                role="radiogroup"
                aria-label="Answer options"
                aria-disabled={answersLocked || undefined}
              >
                {current.options.length > 0 ? (
                  current.options.map((option, optionIndex) => {
                    const isChosen = chosen === option;
                    const isCorrectOption = isRevealed && option === question.answer;
                    const isWrongPick = isRevealed && isChosen && !isCorrectOption;
                    const feedback = question.option_feedback?.[option];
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
                        disabled={isRevealed || answersLocked}
                        onClick={() => chooseOption(question.id, option)}
                        className={`relative flex min-h-11 w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-[15px] transition-[border-color,background-color,color,box-shadow,opacity] duration-200 disabled:cursor-default ${optionState} ${
                          isWrongPick ? "animate-nudge" : ""
                        }`}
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
                                : {
                                    type: "spring",
                                    stiffness: 460,
                                    damping: 28,
                                    mass: 0.7,
                                  }
                            }
                          />
                        ) : null}
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold transition-colors duration-200 ${badgeState} ${
                            isChosen && !isRevealed && !reduceMotion ? "animate-pop" : ""
                          }`}
                        >
                          {String.fromCharCode(65 + optionIndex)}
                        </span>
                        <span className="min-w-0 flex-1 break-words">
                          <span className="block">{option}</span>
                          {isRevealed &&
                          typeof feedback === "string" &&
                          feedback.trim() ? (
                            <span className="text-muted mt-0.5 block text-xs leading-relaxed font-normal">
                              {feedback}
                            </span>
                          ) : null}
                        </span>
                        {isRevealed && isCorrectOption ? (
                          <motion.span
                            className="shrink-0"
                            initial={reduceMotion ? false : { scale: 0.4, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            transition={springPop}
                          >
                            <DrawnCheck />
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
                        isRevealed
                          ? isAnswerCorrect
                            ? "!border-greenline"
                            : "!border-roseline"
                          : ""
                      }`}
                      placeholder="Type your answer…"
                      value={chosen}
                      readOnly={isRevealed}
                      disabled={answersLocked}
                      onChange={(e) => onShortChange(question.id, e.target.value)}
                      onKeyDown={(e) => {
                        // Enter inside the input checks the typed answer instead of navigating.
                        if (e.key !== "Enter" || !instant || isRevealed) return;
                        if (!isAnswered(chosen)) return;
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
                        disabled={answersLocked || !isAnswered(chosen)}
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
                    reduceMotion
                      ? { duration: 0 }
                      : { duration: 0.22, ease: EASE_OUT_EXPO }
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
                          Correct answer:{" "}
                          <span className="font-semibold">{question.answer}</span>
                        </span>
                      ) : null}
                    </p>
                    {question.explanation ? (
                      <p className="mt-1.5 leading-relaxed opacity-90">
                        {question.explanation}
                      </p>
                    ) : null}
                    {question.topic_id ? (
                      <div className="mt-2.5">
                        <Link
                          to={`/courses/${question.course_id}?topic=${question.topic_id}${
                            question.section_id?.trim()
                              ? `#note-section-${encodeURIComponent(question.section_id.trim())}`
                              : ""
                          }`}
                          className="btn-quiet text-accentink !px-1.5 text-xs"
                        >
                          Open notes
                        </Link>
                      </div>
                    ) : null}
                  </div>
                </motion.div>
              ) : null}
            </motion.article>
          </AnimatePresence>

          <nav className="border-line bg-canvas/95 sticky bottom-0 z-20 -mx-4 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-ghost flex-1 justify-center text-sm sm:flex-none"
                disabled={index === 0}
                onClick={() => go(index - 1)}
              >
                ← Previous
              </button>
              <div className="hidden flex-1 sm:block" />
              {isLast ? (
                <button
                  type="button"
                  className="btn-primary flex-1 justify-center text-sm sm:flex-none"
                  disabled={submitting}
                  onClick={openSummary}
                >
                  {submitting ? <Spinner className="h-4 w-4" /> : null}
                  Submit answers
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-primary flex-1 justify-center text-sm sm:flex-none"
                  onClick={() => go(index + 1)}
                >
                  Next →
                </button>
              )}
            </div>
          </nav>
        </div>

        <div className="order-1 lg:order-2">
          <QuestionNavigator
            questions={items.map((item) => item.question)}
            answers={answers}
            currentIndex={index}
            flags={new Set(flags)}
            onJump={go}
            onNextUnanswered={goToNextUnanswered}
            onReviewSubmit={openSummary}
          />
        </div>
      </div>

      <AnimatedModal
        open={summaryOpen}
        onClose={() => {
          if (!submitting) setSummaryOpen(false);
        }}
        ariaLabel="Review and submit session"
        className="border-line max-w-md rounded-xl border p-6 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      >
        <h2 className="text-ink text-lg font-semibold">Review &amp; submit</h2>
        <p className="text-muted mt-1 text-sm leading-relaxed">
          Check your progress before submitting. Answers cannot be changed after
          submission.
        </p>
        <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="border-line bg-surface2/60 rounded-lg border p-3">
            <dt className="text-faint text-xs font-medium">
              Answered
            </dt>
            <dd
              className="text-greenink mt-1 text-xl font-semibold tabular-nums"
              data-testid="summary-answered"
            >
              {answeredCount}
            </dd>
          </div>
          <div className="border-line bg-surface2/60 rounded-lg border p-3">
            <dt className="text-faint text-xs font-medium">
              Unanswered
            </dt>
            <dd
              className={`mt-1 text-xl font-semibold tabular-nums ${
                unanswered > 0 ? "text-amberink" : "text-ink"
              }`}
              data-testid="summary-unanswered"
            >
              {unanswered}
            </dd>
          </div>
          <div className="border-line bg-surface2/60 rounded-lg border p-3">
            <dt className="text-faint text-xs font-medium">
              Flagged
            </dt>
            <dd
              className="text-amberink mt-1 text-xl font-semibold tabular-nums"
              data-testid="summary-flagged"
            >
              {flaggedCount}
            </dd>
          </div>
        </dl>
        {unanswered > 0 ? (
          <p role="alert" className="tint-amber mt-4 rounded-lg border px-3.5 py-2.5 text-sm">
            You still have {unanswered} unanswered{" "}
            {unanswered === 1 ? "question" : "questions"}. Unanswered questions will
            be marked as skipped.
          </p>
        ) : (
          <p className="tint-green mt-4 rounded-lg border px-3.5 py-2.5 text-sm">
            All questions answered.
          </p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-ghost text-sm"
            disabled={submitting}
            onClick={() => setSummaryOpen(false)}
          >
            Keep working
          </button>
          <button
            type="button"
            className="btn-primary text-sm"
            disabled={submitting}
            onClick={() => void performSubmit()}
          >
            {submitting ? <Spinner className="h-4 w-4" /> : null}
            Submit now
          </button>
        </div>
      </AnimatedModal>
    </div>
  );
}
