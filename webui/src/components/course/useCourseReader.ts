/* Learn-view reader state hook for the course workspace page.
 *
 * Owns focus mode, topic search and bookmark filtering (persisted to
 * localStorage), scroll-spy state, last-visited recording, the topic-switch
 * scroll fallback (scroll to top only when no saved reading ratio exists;
 * TopicReader owns restoring saved positions), keyboard shortcuts (F / [ / ]
 * / K / J), and the "Quiz this topic" session launch. Presentation stays in
 * TopicSidebar, TopicReader, and ReaderRail; CoursePage wires the returned
 * values and callbacks to them. */

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { api } from "../../api";
import { recordLastVisited } from "../../courseTheme";
import { blockPlainText } from "../noteBlocks";
import type { CourseDetail, Note, TopicSummary } from "../../types";
import type { FallbackPrompt } from "./ModelFallbackModal";
import { readReadingPositionDetail } from "./readingPosition";
import type { View } from "./useCourseData";
import { useScrollSpy } from "./useScrollSpy";

export interface UseCourseReaderArgs {
  courseId: string;
  view: View;
  setView: (view: View) => void;
  setSelectedTopicId: (topicId: string | null) => void;
  detail: CourseDetail | null;
  notesMap: Record<string, Note>;
  selectedTopic: TopicSummary | null;
  selectedPrev: TopicSummary | null;
  selectedNext: TopicSummary | null;
  selectedNote: Note | null;
  /** Question count for the active topic; undefined when unknown. */
  topicQuizCount: number | undefined;
  showQuickSetup: boolean;
  setError: (message: string | null) => void;
  /** Reload course detail after an open-topic view flips status to Started. */
  reloadCourse: () => Promise<void>;
  /** Fallback modal state; shortcuts are ignored while it is open. */
  fallbackPrompt: FallbackPrompt | null;
}

/**
 * Own Learn-tab reader UI state, effects, and navigation helpers.
 *
 * Args:
 *   courseId: Active course id.
 *   view: Active tab from the data hook.
 *   setView: Tab switcher from the data hook.
 *   setSelectedTopicId: URL topic updater from the data hook.
 *   detail: Latest course detail, or null before load.
 *   notesMap: Loaded notes keyed by topic id (for note-text search).
 *   selectedTopic: Resolved active topic (falls back to first topic).
 *   selectedPrev: Previous topic for keyboard navigation, or null.
 *   selectedNext: Next topic for keyboard navigation, or null.
 *   selectedNote: Note for the selected topic, or null.
 *   topicQuizCount: Available questions for the selected topic.
 *   showQuickSetup: Whether the Quick Setup landing replaces the reader.
 *   setError: Page-level error banner setter.
 *   reloadCourse: Reload course detail after recording a topic view.
 *   fallbackPrompt: Active model-fallback prompt, or null.
 *
 * Returns:
 *   Reader UI state, filtered topics, scroll-spy values, topic quiz/scroll
 *   actions, and the visual-settings jump helper.
 */
export function useCourseReader({
  courseId,
  view,
  setView,
  setSelectedTopicId,
  detail,
  notesMap,
  selectedTopic,
  selectedPrev,
  selectedNext,
  selectedNote,
  topicQuizCount,
  showQuickSetup,
  setError,
  reloadCourse,
  fallbackPrompt,
}: UseCourseReaderArgs) {
  const navigate = useNavigate();
  const lastViewedTopicRef = useRef<string | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [startingQuiz, setStartingQuiz] = useState(false);
  const [topicQuery, setTopicQuery] = useState("");
  const legacyBookmarksKey = `cg-bookmarks:${courseId}`;
  const [bookmarks, setBookmarks] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem(legacyBookmarksKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch {
      return new Set();
    }
  });
  const [bookmarksOnly, setBookmarksOnly] = useState(false);

  // Bookmarks live in SQLite (and travel in JSON backups). Merge any legacy
  // localStorage bookmarks once, then drop the browser copy.
  useEffect(() => {
    let cancelled = false;
    async function syncBookmarks() {
      try {
        const payload = await api.getBookmarks(courseId);
        const merged = new Set(payload.bookmarks);
        let legacyIds: string[] = [];
        try {
          const raw = window.localStorage.getItem(legacyBookmarksKey);
          const parsed = raw ? (JSON.parse(raw) as unknown) : [];
          if (Array.isArray(parsed)) legacyIds = parsed.map(String);
        } catch {
          legacyIds = [];
        }
        for (const id of legacyIds) {
          if (merged.has(id)) continue;
          try {
            await api.addBookmark(courseId, id);
            merged.add(id);
          } catch {
            /* topic may have been deleted; ignore stale local bookmark */
          }
        }
        if (legacyIds.length > 0) {
          try {
            window.localStorage.removeItem(legacyBookmarksKey);
          } catch {
            /* ignore blocked storage */
          }
        }
        if (!cancelled) setBookmarks(merged);
      } catch {
        /* keep the local snapshot if the server is unreachable */
      }
    }
    void syncBookmarks();
    return () => {
      cancelled = true;
    };
  }, [courseId, legacyBookmarksKey]);

  // Leaving the Learn view always exits Focus Mode so Settings never appears
  // with its normal layout still active.
  useEffect(() => {
    if (view !== "learn") setFocusMode(false);
  }, [view]);

  async function toggleBookmark(topicId: string) {
    const wasBookmarked = bookmarks.has(topicId);
    setBookmarks((prev) => {
      const next = new Set(prev);
      if (wasBookmarked) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
    try {
      if (wasBookmarked) await api.removeBookmark(courseId, topicId);
      else await api.addBookmark(courseId, topicId);
    } catch (err) {
      setBookmarks((prev) => {
        const rolledBack = new Set(prev);
        if (wasBookmarked) rolledBack.add(topicId);
        else rolledBack.delete(topicId);
        return rolledBack;
      });
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function onToggleBookmarksOnly() {
    setBookmarksOnly((prev) => !prev);
  }

  function onToggleFocusMode() {
    setFocusMode((value) => !value);
  }

  const filteredTopics = useMemo(() => {
    if (!detail) return [] as TopicSummary[];
    const q = topicQuery.trim().toLowerCase();
    return detail.topics.filter((topic) => {
      if (bookmarksOnly && !bookmarks.has(topic.id)) return false;
      if (!q) return true;
      const note = notesMap[topic.id];
      const noteText = note
        ? [
            note.summary,
            ...(note.sections ?? []).flatMap((s) => [
              s.subtopic ?? "",
              s.heading,
              s.body,
              s.visual_caption ?? "",
              ...(s.blocks ?? []).map(blockPlainText),
              ...(s.examples ?? []).map((e) => `${e.title} ${e.body}`),
            ]),
            ...(note.examples ?? []).map((e) => `${e.title} ${e.body}`),
            ...(note.key_points ?? []),
          ].join(" ")
        : "";
      return `${topic.title} ${topic.summary} ${noteText}`.toLowerCase().includes(q);
    });
  }, [detail, topicQuery, notesMap, bookmarksOnly, bookmarks]);

  const { activeSection, setActiveSection } = useScrollSpy(
    selectedNote?.sections?.length ?? 0,
    selectedTopic?.id ?? null,
    view === "learn" && !showQuickSetup && selectedNote !== null,
  );

  // Remember the open course/topic for the dashboard's "Continue" card only
  // while the Learn reader is actually showing (never from Practice/Materials
  // or the Quick Setup landing). Deps are primitives so poll ticks stay quiet.
  const hasDetail = detail !== null;
  useEffect(() => {
    if (!hasDetail || view !== "learn" || showQuickSetup) return;
    if (selectedTopic) {
      recordLastVisited(courseId, {
        topicId: selectedTopic.id,
        topicTitle: selectedTopic.title,
      });
    } else {
      recordLastVisited(courseId);
    }
  }, [courseId, hasDetail, selectedTopic?.id, selectedTopic?.title, showQuickSetup, view]);

  // Every time a topic is opened on Learn (including returning to Learn or
  // revisiting the same topic after leaving), refresh first/last-viewed
  // timestamps. The ref prevents duplicate POSTs from polled detail refreshes
  // for the same selection, and resets while Learn is not showing.
  useEffect(() => {
    if (view !== "learn" || showQuickSetup || !selectedTopic) {
      lastViewedTopicRef.current = null;
      return;
    }
    const viewKey = `${courseId}:${selectedTopic.id}`;
    if (lastViewedTopicRef.current === viewKey) return;
    lastViewedTopicRef.current = viewKey;
    void api
      .markTopicViewed(courseId, selectedTopic.id)
      .then(() => reloadCourse())
      .catch(() => {
        if (lastViewedTopicRef.current === viewKey) lastViewedTopicRef.current = null;
      });
  }, [courseId, reloadCourse, selectedTopic, showQuickSetup, view]);

  // Switching topics starts at the saved reading ratio when one exists;
  // TopicReader restores that position once the note renders. Topics without
  // a saved ratio start at the top here. Polled detail refreshes keep the same
  // topic id so readers are not interrupted.
  useEffect(() => {
    if (view !== "learn" || showQuickSetup || !selectedTopic) return;
    const saved = readReadingPositionDetail(courseId, selectedTopic.id);
    if (!saved || saved.ratio <= 0) {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [courseId, selectedTopic?.id, showQuickSetup, view]);

  // Reader keyboard shortcuts: F toggles Focus Mode; [ / K previous topic,
  // ] / J next topic. Ignored while typing in form fields or a modal is open.
  useEffect(() => {
    function isTypingTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (fallbackPrompt) return;
      // Any open dialog/menu/popover (Ask drawer, curation panel, selection
      // popover, export menu, command palette) owns keyboard input; never let
      // single-letter reader shortcuts fire behind or alongside them.
      if (document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]')) return;
      if (view !== "learn" || showQuickSetup || !detail || detail.topics.length === 0) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "f") {
        event.preventDefault();
        setFocusMode((value) => !value);
        return;
      }
      if (key === "[" || key === "k") {
        if (selectedPrev) {
          event.preventDefault();
          setSelectedTopicId(selectedPrev.id);
        }
        return;
      }
      if (key === "]" || key === "j") {
        if (selectedNext) {
          event.preventDefault();
          setSelectedTopicId(selectedNext.id);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    view,
    showQuickSetup,
    detail,
    fallbackPrompt,
    selectedPrev,
    selectedNext,
    setSelectedTopicId,
  ]);

  /** Create a quiz session scoped to the active topic and open it. */
  async function onQuizTopic() {
    if (!selectedTopic || startingQuiz) return;
    setStartingQuiz(true);
    setError(null);
    try {
      // Always send the explicit single-topic scope (never normalize it away,
      // even in single-topic courses) and cap the request count at the API's
      // 100-question maximum, matching the displayed label.
      const includeCount =
        topicQuizCount !== undefined ? Math.min(Math.max(topicQuizCount, 0), 100) : 0;
      const session = await api.createSession(courseId, {
        topicIds: [selectedTopic.id],
        ...(includeCount > 0 ? { count: includeCount } : {}),
      });
      navigate(`/sessions/${session.session_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStartingQuiz(false);
    }
  }

  /** Open Materials and ask the generation panel to scroll OCR settings into view. */
  function onOpenVisualSettings() {
    setView("materials");
    window.dispatchEvent(new Event("cg:open-generate"));
    // Give the Settings view a frame to mount before scrolling to the card.
    window.setTimeout(() => {
      document
        .getElementById("visual-ocr-card")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }

  /** Open the references panel and scroll it into view from the right rail. */
  function jumpToSources() {
    const panel = document.getElementById("topic-sources");
    if (panel instanceof HTMLDetailsElement) {
      const wasOpen = panel.open;
      panel.open = true;
      // Programmatic open may not synthesize `toggle` in every environment;
      // dispatch once so TopicReferences still starts its lazy load.
      if (!wasOpen) panel.dispatchEvent(new Event("toggle"));
    }
    panel?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return {
    focusMode,
    onToggleFocusMode,
    bookmarks,
    bookmarksOnly,
    onToggleBookmarksOnly,
    toggleBookmark,
    topicQuery,
    setTopicQuery,
    filteredTopics,
    activeSection,
    setActiveSection,
    startingQuiz,
    onQuizTopic,
    onOpenVisualSettings,
    jumpToSources,
  };
}

/** Inferred return shape of {@link useCourseReader}. */
export type CourseReader = ReturnType<typeof useCourseReader>;
