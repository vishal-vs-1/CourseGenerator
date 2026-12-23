/* Data, URL state, and polling hook for the course workspace page.
 *
 * Owns route-derived view/topic selection (?tab, ?topic), course detail,
 * notes, quiz counts, error state, active-work polling, and the selected-topic
 * derivations. Transient feedback is handed to the supplied `notify` callback
 * (the page routes it into the app toast queue) instead of a shifting banner.
 * Presentation lives in sibling components and the CoursePage orchestrator;
 * this hook performs no rendering. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";

import { api } from "../../api";
import { useEventStream } from "../../hooks/useEventStream";
import { noteReadingMinutes } from "../NoteBody";
import type { CourseDetail, Note, TopicQuestionCounts } from "../../types";

/** Course workspace tabs; the active view is mirrored in `?tab=`. */
export type View = "learn" | "settings";

/** Transient feedback tone shared by the toast queue and feature callbacks. */
export type CourseToastTone = "success" | "info" | "error";

/** Push a transient course message into the app toast queue. */
export type CourseNotify = (message: string, tone?: CourseToastTone) => void;

/** Options accepted by {@link useCourseData}. */
export interface UseCourseDataOptions {
  /** Toast sink for route-state notices and build lifecycle messages. */
  notify?: CourseNotify;
}

/* Job states that mean ingestion/processing is still under way. */
const ACTIVE_STATES = new Set([
  "pending",
  "media_pending",
  "ingested",
  "extracted",
  "enriched",
  "ocr_pending",
]);

/**
 * Own the course workspace's route sync, data fetching, and polling.
 *
 * Args:
 *   options: Optional callbacks; `notify` receives transient toast messages.
 *
 * Returns:
 *   Course data, refresh state, banner setters, URL updaters, derived
 *   selected-topic values, and a build-history refresh counter used by
 *   CoursePage and its child components.
 */
export function useCourseData({ notify }: UseCourseDataOptions = {}) {
  const { courseId = "" } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [detail, setDetail] = useState<CourseDetail | null>(null);
  // Notes are fetched separately from the lightweight polled course payload.
  const [notesMap, setNotesMap] = useState<Record<string, Note>>({});
  const [notesLoaded, setNotesLoaded] = useState(false);
  const [topicQuestionCounts, setTopicQuestionCounts] = useState<
    Record<string, TopicQuestionCounts>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Bumped whenever build lifecycle/progress events arrive so BuildHistoryPanel
  // can refetch persisted runs without polling. Progress bumps are throttled
  // to avoid hammering the history endpoint during long builds.
  const [buildHistoryKey, setBuildHistoryKey] = useState(0);

  // One-shot route-state notice (for example from SelectPage after adding a
  // playlist selection) becomes a toast instead of a layout-shifting banner.
  const initialNoticeRef = useRef<string | null>(
    (location.state as { notice?: string } | null)?.notice ?? null,
  );
  const initialNoticeShown = useRef(false);
  useEffect(() => {
    if (initialNoticeShown.current) return;
    initialNoticeShown.current = true;
    const initialNotice = initialNoticeRef.current;
    if (!initialNotice) return;
    notify?.(initialNotice, "success");
    // Clear the one-shot history state so Back/Forward does not replay it.
    try {
      const current = window.history.state as Record<string, unknown> | null;
      if (current && "usr" in current) {
        window.history.replaceState({ ...current, usr: null }, "");
      }
    } catch {
      /* history state clearing is best-effort */
    }
  }, [notify]);

  const tabParam = searchParams.get("tab");
  // URL is the source of truth for the active view and selected topic so
  // refresh and deep links restore the same page; legacy ?tab=sources maps to
  // Settings and is normalized in the effect below.
  const view: View = tabParam === "settings" || tabParam === "sources" ? "settings" : "learn";
  const selectedTopicId = searchParams.get("topic");

  const updateSearchParams = useCallback(
    (mutate: (params: URLSearchParams) => void, replace: boolean) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          mutate(next);
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  // Tab switches replace the history entry; learn omits ?tab so bare course
  // links stay clean (and empty courses keep landing on Quick Setup). An
  // explicit ?tab=learn stays explicit when its own tab is clicked again.
  const setView = useCallback(
    (next: View) => {
      updateSearchParams((params) => {
        if (next === "settings") params.set("tab", "settings");
        else if (params.get("tab") === "learn") params.set("tab", "learn");
        else params.delete("tab");
      }, true);
    },
    [updateSearchParams],
  );

  // Topic switches push a history entry so Browser Back steps through topics.
  const setSelectedTopicId = useCallback(
    (topicId: string | null) => {
      updateSearchParams((params) => {
        if (topicId) params.set("topic", topicId);
        else params.delete("topic");
      }, false);
    },
    [updateSearchParams],
  );

  useEffect(() => {
    if (tabParam !== "sources") return;
    updateSearchParams((params) => {
      params.set("tab", "settings");
    }, true);
  }, [tabParam, updateSearchParams]);

  const load = useCallback(async () => {
    try {
      setDetail(await api.getCourse(courseId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [courseId]);

  const notesFetching = useRef(false);
  const notesReloadPending = useRef(false);
  const loadNotes = useCallback(async () => {
    // Coalesce overlapping reloads triggered by SSE, curation, and build events
    // so a refresh requested mid-flight still lands after the current fetch.
    if (notesFetching.current) {
      notesReloadPending.current = true;
      return;
    }
    notesFetching.current = true;
    try {
      do {
        notesReloadPending.current = false;
        try {
          const payload = await api.getNotes(courseId);
          setNotesMap(payload.notes);
        } catch {
          /* notes are best-effort; course structure stays usable */
          break;
        }
      } while (notesReloadPending.current);
    } finally {
      notesFetching.current = false;
      setNotesLoaded(true);
    }
  }, [courseId]);

  // Topic quiz counts power the "Quiz this topic (N)" mastery button. They are
  // best-effort: if the quiz payload is unavailable the button still works.
  const quizFetching = useRef(false);
  const quizReloadPending = useRef(false);
  const loadQuizCounts = useCallback(async () => {
    if (quizFetching.current) {
      quizReloadPending.current = true;
      return;
    }
    quizFetching.current = true;
    try {
      do {
        quizReloadPending.current = false;
        try {
          const payload = await api.getQuiz(courseId);
          setTopicQuestionCounts(payload.topic_counts ?? {});
        } catch {
          /* counts are optional; keep whatever was loaded before */
          break;
        }
      } while (quizReloadPending.current);
    } finally {
      quizFetching.current = false;
    }
  }, [courseId]);

  useEffect(() => {
    void load();
    void loadNotes();
    void loadQuizCounts();
  }, [load, loadNotes, loadQuizCounts]);

  /** Refresh course detail, notes, and quiz counts together after mutations. */
  const refreshAll = useCallback(async () => {
    await Promise.all([load(), loadNotes(), loadQuizCounts()]);
  }, [load, loadNotes, loadQuizCounts]);

  const bumpBuildHistory = useCallback(() => {
    setBuildHistoryKey((key) => key + 1);
  }, []);
  const lastProgressBump = useRef(0);
  const bumpBuildHistoryProgress = useCallback(() => {
    const now = Date.now();
    // Throttle progress-driven history refetches; start/finish always bump.
    if (now - lastProgressBump.current < 1500) return;
    lastProgressBump.current = now;
    setBuildHistoryKey((key) => key + 1);
  }, []);

  // Refresh notes and quiz counts once a running build finishes (polled
  // detail stays small), refresh persisted build history around lifecycle
  // transitions, and surface a single completion/failure toast.
  const wasBuilding = useRef(false);
  useEffect(() => {
    if (!detail) return;
    if (detail.building) {
      if (!wasBuilding.current) bumpBuildHistory();
      wasBuilding.current = true;
      // Also covers disconnected-SSE fallback polling, where progress arrives
      // through refreshed course detail rather than build.progress events.
      if (detail.build_progress) bumpBuildHistoryProgress();
      return;
    }
    if (wasBuilding.current) {
      wasBuilding.current = false;
      bumpBuildHistory();
      void loadNotes();
      void loadQuizCounts();
      const status = detail.build_progress?.status;
      if (status === "complete") {
        notify?.("Build complete — notes and quiz updated.", "success");
      } else if (status === "failed") {
        notify?.("Build failed — check Course settings for details.", "error");
      } else if (status === "cancelled") {
        notify?.("Build cancelled.", "info");
      }
    }
  }, [
    detail,
    loadNotes,
    loadQuizCounts,
    bumpBuildHistory,
    bumpBuildHistoryProgress,
    notify,
  ]);

  // A topic may gain notes while the page stays open; refresh the cache when
  // the selected topic claims notes we do not have yet.
  useEffect(() => {
    if (!detail || detail.building || !selectedTopicId) return;
    const topic = detail.topics.find((t) => t.id === selectedTopicId);
    if (topic?.has_note && !(selectedTopicId in notesMap)) void loadNotes();
  }, [detail, selectedTopicId, notesMap, loadNotes]);

  const hasActive = Boolean(
    detail?.building ||
      detail?.sources.some((s) => s.job && ACTIVE_STATES.has(s.job.state)) ||
      detail?.playlist_batches.some((b) => b.pending > 0 || b.running > 0),
  );

  // Coalesce bursts of SSE progress events into one course-detail refresh.
  const refreshTimer = useRef<number | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current !== null) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void load();
    }, 250);
  }, [load]);
  useEffect(
    () => () => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
    },
    [],
  );

  const { status: streamStatus } = useEventStream(
    {
      "build.started": () => {
        bumpBuildHistory();
        void load();
      },
      "build.progress": () => {
        scheduleRefresh();
        bumpBuildHistoryProgress();
      },
      "build.finished": () => {
        bumpBuildHistory();
        void load();
        void loadNotes();
        void loadQuizCounts();
      },
      "build.failed": () => {
        bumpBuildHistory();
        void load();
      },
      "build.cancelled": () => {
        bumpBuildHistory();
        void load();
      },
      "job.updated": scheduleRefresh,
      "playlist.batch": scheduleRefresh,
    },
    { courseId },
  );

  /* Live updates arrive over SSE; poll only as a fallback while disconnected. */
  useEffect(() => {
    if (!hasActive || streamStatus === "connected") return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActive, load, streamStatus]);

  const selectedTopic = useMemo(() => {
    if (!detail) return null;
    return detail.topics.find((t) => t.id === selectedTopicId) ?? detail.topics[0] ?? null;
  }, [detail, selectedTopicId]);

  const selectedIndex = detail && selectedTopic ? detail.topics.indexOf(selectedTopic) : -1;
  const selectedPrev =
    detail && selectedTopic && selectedIndex > 0 ? detail.topics[selectedIndex - 1] : null;
  const selectedNext =
    detail && selectedTopic && selectedIndex >= 0 && selectedIndex < detail.topics.length - 1
      ? detail.topics[selectedIndex + 1]
      : null;
  const selectedNote = selectedTopic ? (notesMap[selectedTopic.id] ?? null) : null;
  const selectedMinutes = selectedNote ? noteReadingMinutes(selectedNote) : null;
  const topicQuizCount = selectedTopic
    ? topicQuestionCounts[selectedTopic.id]?.questions
    : undefined;

  // Smart initial landing: an empty course with no explicit ?tab=learn shows
  // Quick Setup inline instead of an empty Learn tab. Explicit Settings and
  // explicit ?tab=learn links still render their normal views.
  const showQuickSetup =
    view === "learn" &&
    tabParam !== "learn" &&
    detail !== null &&
    !detail.building &&
    detail.sources.length === 0 &&
    detail.topic_count === 0;

  async function onRefresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  return {
    courseId,
    tabParam,
    view,
    setView,
    selectedTopicId,
    setSelectedTopicId,
    detail,
    notesMap,
    notesLoaded,
    topicQuestionCounts,
    error,
    setError,
    load,
    loadNotes,
    loadQuizCounts,
    refreshAll,
    buildHistoryKey,
    refreshing,
    onRefresh,
    hasActive,
    selectedTopic,
    selectedIndex,
    selectedPrev,
    selectedNext,
    selectedNote,
    selectedMinutes,
    topicQuizCount,
    showQuickSetup,
  };
}

/** Inferred return shape of {@link useCourseData}. */
export type CourseData = ReturnType<typeof useCourseData>;
