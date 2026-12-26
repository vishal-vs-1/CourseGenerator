/* Data, URL state, and polling hook for the course workspace page.
 *
 * Owns route-derived view/topic selection (?tab, ?topic), course detail,
 * notes (with error/loading state and throttled live refresh only while Learn
 * is visible and a build writes notes), quiz counts, error state, active-work polling, and the
 * selected-topic derivations. Transient feedback is handed to the supplied
 * `notify` callback (the page routes it into the app toast queue) instead of
 * a shifting banner. Presentation lives in sibling components and the
 * CoursePage orchestrator; this hook performs no rendering. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";

import { api } from "../../api";
import { readLastVisited } from "../../courseTheme";
import { useEventStream } from "../../hooks/useEventStream";
import { noteReadingMinutes } from "../NoteBody";
import {
  legacyTabTarget,
  parseCourseView,
  tabParamForView,
} from "./courseTabs";
import type { View } from "./courseTabs";
import {
  notesBuildActivityKey,
  shouldReloadNotesDuringBuild,
} from "./buildProgressFormat";
import { TOPIC_READ_EVENT } from "./readingPosition";
import type { TopicReadChangeDetail } from "./readingPosition";
import type { CourseDetail, Note, TopicSummary } from "../../types";

/** Course workspace tabs; the active view is mirrored in `?tab=`. */
export type { View } from "./courseTabs";

/* Minimum spacing between live note refreshes while a build is writing notes. */
const LIVE_NOTES_THROTTLE_MS = 2_000;

/** Transient feedback tone shared by the toast queue and feature callbacks. */
export type CourseToastTone = "success" | "info" | "error";

/** Push a transient course message into the app toast queue. */
export type CourseNotify = (message: string, tone?: CourseToastTone) => void;

/** Options accepted by {@link useCourseData}. */
export interface UseCourseDataOptions {
  /** Toast sink for route-state notices and build lifecycle messages. */
  notify?: CourseNotify;
}

/**
 * Apply an optimistic topic read/unread change to course detail.
 *
 * Updates the topic's read flags, the course-wide read/completed counts, and
 * reading percentage so the sidebar and header react before the API settles.
 *
 * Args:
 *   detail: Latest course detail, or null.
 *   change: Topic id and next read state from the reader event.
 *
 * Returns:
 *   Updated detail (or the original reference when nothing matched/changed).
 */
export function applyOptimisticTopicRead(
  detail: CourseDetail | null,
  change: TopicReadChangeDetail,
): CourseDetail | null {
  if (!detail) return detail;
  const target = detail.topics.find((topic) => topic.id === change.topicId);
  if (!target) return detail;
  const currentRead = Boolean(target.read ?? target.manually_completed);
  if (currentRead === change.read) return detail;
  const read = change.read;
  const topics: TopicSummary[] = detail.topics.map((topic) =>
    topic.id === change.topicId
      ? {
          ...topic,
          read,
          manually_completed: read,
          reading_status: read
            ? "read"
            : topic.reading_status === "read"
              ? topic.first_viewed_at
                ? "reading"
                : "not_started"
              : topic.reading_status,
        }
      : topic,
  );
  const readTopics = topics.filter((topic) => Boolean(topic.read ?? topic.manually_completed)).length;
  const readingPct = topics.length > 0 ? Math.round((100 * readTopics) / topics.length) : 0;
  return {
    ...detail,
    topics,
    read_topics: readTopics,
    completed_topics: readTopics,
    reading_pct: readingPct,
  };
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
  const [notesLoading, setNotesLoading] = useState(false);
  // Last notes fetch failure; existing notesMap entries stay usable.
  const [notesError, setNotesError] = useState<string | null>(null);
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
  // refresh and deep links restore the same page. Legacy ?tab=sources and
  // ?tab=settings resolve to materials/generate and are normalized below.
  const view: View = parseCourseView(tabParam);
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
        const nextParam = tabParamForView(next, params.get("tab"));
        if (nextParam) params.set("tab", nextParam);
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

  // Normalize legacy aliases in place (replace history) so copy/paste URLs and
  // old links settle on the canonical tab names.
  const legacyTarget = legacyTabTarget(tabParam);
  useEffect(() => {
    if (!legacyTarget) return;
    updateSearchParams((params) => {
      params.set("tab", legacyTarget);
    }, true);
  }, [legacyTarget, updateSearchParams]);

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
    setNotesLoading(true);
    try {
      do {
        notesReloadPending.current = false;
        try {
          const payload = await api.getNotes(courseId);
          setNotesMap(payload.notes);
          setNotesError(null);
        } catch (err) {
          // Keep any previously loaded notes usable and surface the failure so
          // the reader can offer a retry instead of pretending notes are empty.
          setNotesError(err instanceof Error ? err.message : String(err));
          break;
        }
      } while (notesReloadPending.current);
    } finally {
      notesFetching.current = false;
      setNotesLoading(false);
      setNotesLoaded(true);
    }
  }, [courseId]);

  // Notes are loaded lazily only when the Learn view actually renders; entering
  // Practice or Materials no longer fetches the expensive notes payload.
  const loadNotesLazy = useCallback(() => {
    if (view === "learn") void loadNotes();
  }, [loadNotes, view]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (view === "learn") void loadNotes();
  }, [courseId, view, loadNotes]);

  /** Refresh course detail plus notes only when the reader is visible. */
  const refreshAll = useCallback(async () => {
    await Promise.all([load(), view === "learn" ? loadNotes() : Promise.resolve()]);
  }, [load, loadNotes, view]);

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
      loadNotesLazy();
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
    loadNotesLazy,
    bumpBuildHistory,
    bumpBuildHistoryProgress,
    notify,
  ]);

  // A topic may gain notes while the page stays open; refresh the cache when
  // the selected topic claims notes we do not have yet.
  useEffect(() => {
    if (view !== "learn" || !detail || detail.building || !selectedTopicId) return;
    const topic = detail.topics.find((t) => t.id === selectedTopicId);
    if (topic?.has_note && !(selectedTopicId in notesMap)) void loadNotes();
  }, [view, detail, selectedTopicId, notesMap, loadNotes]);

  // While a build writes notes, refresh notes as stages/topics report progress
  // so generated notes appear in the reader as they land. Keyed on notes
  // progress/has_note changes (not the whole polled detail) and throttled to
  // at most one request per ~2s; pending trailing refreshes are cleared when
  // the build ends (the finish transition does its own loadNotes).
  const lastLiveNotesKey = useRef("");
  const lastLiveNotesAt = useRef(0);
  const liveNotesTimer = useRef<number | null>(null);
  // Timer callbacks outlive the render that scheduled them, so read the latest
  // view through a ref before issuing a background notes fetch.
  const viewRef = useRef(view);
  viewRef.current = view;
  // Optimistically mirror reader read/unread toggles so the curriculum rail and
  // header progress update immediately; failures arrive as a rollback event.
  useEffect(() => {
    function onTopicRead(event: Event) {
      if (viewRef.current !== "learn") return;
      const detail = (event as CustomEvent<TopicReadChangeDetail>).detail;
      if (!detail || typeof detail.topicId !== "string" || typeof detail.read !== "boolean") {
        return;
      }
      setDetail((prev) => applyOptimisticTopicRead(prev, detail));
    }
    window.addEventListener(TOPIC_READ_EVENT, onTopicRead);
    return () => window.removeEventListener(TOPIC_READ_EVENT, onTopicRead);
  }, []);
  const reloadNotesThrottled = useCallback(() => {
    if (viewRef.current !== "learn") return;
    const now = Date.now();
    const since = now - lastLiveNotesAt.current;
    if (since >= LIVE_NOTES_THROTTLE_MS) {
      lastLiveNotesAt.current = now;
      void loadNotes();
      return;
    }
    // A trailing refresh already scheduled will fetch the latest notes; no
    // need to queue more work while the throttle window is open.
    if (liveNotesTimer.current !== null) return;
    liveNotesTimer.current = window.setTimeout(() => {
      liveNotesTimer.current = null;
      if (viewRef.current !== "learn") return;
      lastLiveNotesAt.current = Date.now();
      void loadNotes();
    }, LIVE_NOTES_THROTTLE_MS - since);
  }, [loadNotes]);
  const liveNotesWanted =
    view === "learn" && detail ? shouldReloadNotesDuringBuild(detail) : false;
  const liveNotesKey =
    view === "learn" && detail && detail.building ? notesBuildActivityKey(detail) : "";
  useEffect(() => {
    if (!liveNotesWanted) return;
    if (liveNotesKey === lastLiveNotesKey.current) return;
    lastLiveNotesKey.current = liveNotesKey;
    reloadNotesThrottled();
  }, [liveNotesWanted, liveNotesKey, reloadNotesThrottled]);
  useEffect(() => {
    if (liveNotesWanted) return;
    lastLiveNotesKey.current = "";
    if (liveNotesTimer.current !== null) {
      window.clearTimeout(liveNotesTimer.current);
      liveNotesTimer.current = null;
    }
  }, [liveNotesWanted]);
  useEffect(
    () => () => {
      if (liveNotesTimer.current !== null) window.clearTimeout(liveNotesTimer.current);
    },
    [],
  );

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
        loadNotesLazy();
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
    const byId = (id: string | null | undefined) => detail.topics.find((t) => t.id === id);
    // Without a topic in the URL, reopen where the reader stopped.
    return (
      byId(selectedTopicId) ??
      byId(readLastVisited(detail.course.id)?.topicId) ??
      detail.topics[0] ??
      null
    );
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
  const topicQuizCount = selectedTopic ? selectedTopic.total : undefined;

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

  /** Refresh detail, notes, and quiz counts together from the header button. */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }, [refreshAll]);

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
    notesLoading,
    notesError,
    retryNotes: loadNotes,
    error,
    setError,
    load,
    loadNotes,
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
