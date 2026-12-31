/* Reading pane for one selected topic in the Learn view.
 *
 * 2026 reader layout: compact toolbar (Bookmark, Ask, text appearance, More),
 * lesson heading with visible Test yourself/Flashcards actions and prior topic
 * quiz result, note prose immediately near the top, collapsed secondary tools
 * (search, personal notes, highlights, source references, extension
 * questions), anchored section-relative reading-position restore, a long-lesson
 * sticky quick-action bar, and a bottom Mark as read + Test yourself +
 * Previous/Next row. Reading completion is optimistic via TOPIC_READ_EVENT
 * with rollback on failure. */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  MoreHorizontal,
  RefreshCw,
  Sparkles,
  Star,
} from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { glassPointerHandlers } from "../../hooks/glassPointer";
import type { Highlight, Note, StickyNote, TopicReference, TopicSummary } from "../../types";
import { coverGlassStyle } from "../dashboard/coverPresets";
import { HighlightsPanel } from "../features/HighlightsPanel";
import { SelectionPopover } from "../features/SelectionPopover";
import { StickyNoteAnchors } from "./StickyNoteAnchors";
import { AnimatedDetails } from "../AnimatedDetails";
import { DropdownPanel } from "../motion";
import { NoteBody, noteWordCount } from "../NoteBody";
import { ReaderControls, useReaderPrefs, useReaderWidth } from "../ReaderControls";
import { Spinner } from "../ui";
import { NoteSearch } from "./NoteSearch";
import { applySavedNoteHighlights, findIntersectingHighlightIds } from "./noteHighlights";
import { installNoteProximityHighlight } from "./noteProximity";
import { PersonalNotesPanel } from "./PersonalNotesPanel";
import {
  TOPIC_READ_EVENT,
  computeScrollRatio,
  computeScrollTop,
  locateReadingSection,
  readReadingPositionDetail,
  scrollTopForSection,
  topicReadChange,
  writeReadingPositionDetail,
} from "./readingPosition";
import type { ReadingPositionDetail } from "./readingPosition";
import { TopicExtendQuestions } from "./TopicExtendQuestions";
import { TopicReferences } from "./TopicReferences";
import type { CourseNotify } from "./useCourseData";
import { useNoteSelection } from "./useNoteSelection";

const SCROLL_SAVE_THROTTLE_MS = 300;
/** Backend session API caps a requested quiz count at 100 questions. */
const MAX_TOPIC_QUIZ_COUNT = 100;
/** Sections above this count mark a lesson as long for sticky navigation. */
const LONG_LESSON_SECTION_THRESHOLD = 2;
/** Word count above this threshold marks a lesson as long. */
const LONG_LESSON_WORD_THRESHOLD = 700;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Read optional per-topic latest quiz result fields defensively while older
 * payloads or fixtures may omit them.
 */
function latestTopicQuizResult(topic: TopicSummary): {
  correct: number;
  total: number;
} | null {
  const fields = topic as TopicSummary & {
    topic_quiz_latest_correct?: number | null;
    topic_quiz_latest_total?: number | null;
    topic_quiz_count?: number | null;
  };
  const attempts = fields.topic_quiz_count ?? 0;
  const correct = fields.topic_quiz_latest_correct;
  const total = fields.topic_quiz_latest_total;
  if (
    attempts <= 0 ||
    typeof correct !== "number" ||
    typeof total !== "number" ||
    total <= 0
  ) {
    return null;
  }
  return { correct, total };
}

export interface TopicReaderProps {
  courseId: string;
  /** Course title used for the deterministic Auto cover palette. */
  courseTitle: string;
  /** Selected cover color preset key, or null for Auto, tinting glass actions. */
  coverColor: string | null;
  topic: TopicSummary;
  topicIndex: number;
  topicsCount: number;
  note: Note | null;
  notesLoaded: boolean;
  notesError?: string | null;
  onRetryNotes?: () => void;
  notesLoading?: boolean;
  minutes: number | null;
  prevTopic: TopicSummary | null;
  nextTopic: TopicSummary | null;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  onSelectTopic: (topicId: string) => void;
  focusMode: boolean;
  onToggleFocusMode: () => void;
  startingQuiz: boolean;
  topicQuizCount: number | undefined;
  onQuizTopic: () => void | Promise<void>;
  onOpenSettings: () => void;
  onOpenAsk: (quote?: string) => void;
  onOpenReference: (ref: TopicReference) => void;
  highlightsRefreshKey: number;
  onHighlightsChanged: () => void;
  onQuestionsExtended: () => void | Promise<void>;
  onTopicStatusChanged?: () => void;
  onToast: CourseNotify;
}

/** Native collapsible secondary section (closed by default, lazy body mount). */
function ReaderPanel({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <AnimatedDetails
      id={id}
      className="border-line scroll-mt-24 border-t py-2"
      summaryClassName="text-ink2 hover:text-ink flex cursor-pointer items-center gap-2 py-2 text-sm font-medium"
      lazy
      summary={<span className="min-w-0 flex-1">{title}</span>}
    >
      <div className="pt-1 pb-3">{children}</div>
    </AnimatedDetails>
  );
}

/**
 * Render the reading pane for the selected topic.
 *
 * Args:
 *   props: Topic, note, reader state, and host callbacks.
 */
export function TopicReader({
  courseId,
  courseTitle,
  coverColor,
  topic,
  note,
  notesLoaded,
  notesError = null,
  onRetryNotes,
  notesLoading,
  minutes,
  prevTopic,
  nextTopic,
  bookmarked,
  onToggleBookmark,
  onSelectTopic,
  focusMode,
  onToggleFocusMode,
  startingQuiz,
  topicQuizCount,
  onQuizTopic,
  onOpenSettings,
  onOpenAsk,
  onOpenReference,
  highlightsRefreshKey,
  onHighlightsChanged,
  onQuestionsExtended,
  onTopicStatusChanged,
  onToast,
}: TopicReaderProps) {
  const selection = useNoteSelection(topic.id);
  const isLoadingNotes = notesLoading ?? !notesLoaded;
  const [prefs, setPrefs] = useReaderPrefs();
  const [readerWidth] = useReaderWidth();
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const noteContentRef = useRef<HTMLDivElement | null>(null);
  const [footerVisible, setFooterVisible] = useState(false);
  const [topicHighlights, setTopicHighlights] = useState<Highlight[]>([]);
  const [topicStickyNotes, setTopicStickyNotes] = useState<StickyNote[]>([]);
  const quizCount = Math.min(Math.max(topicQuizCount ?? 0, 0), MAX_TOPIC_QUIZ_COUNT);
  const hasQuiz = quizCount > 0;
  const latestResult = latestTopicQuizResult(topic);
  const isLongLesson =
    note !== null &&
    ((note.sections?.length ?? 0) > LONG_LESSON_SECTION_THRESHOLD ||
      noteWordCount(note) > LONG_LESSON_WORD_THRESHOLD);
  const columnWidthClass = readerWidth === "wide" ? "max-w-[58rem]" : "max-w-[46rem]";
  const quickActionGlassStyle = coverGlassStyle(courseTitle, coverColor);

  const [readOverride, setReadOverride] = useState<{
    topicId: string;
    read: boolean;
  } | null>(null);
  const [savingRead, setSavingRead] = useState(false);
  const readRequestRef = useRef(0);
  const savingReadRef = useRef(false);
  const read = readOverride && readOverride.topicId === topic.id
    ? readOverride.read
    : Boolean(topic.read ?? topic.manually_completed);

  useEffect(() => {
    setReadOverride((prev) => (prev && prev.topicId === topic.id ? null : prev));
  }, [topic.id, topic.read, topic.manually_completed]);

  useEffect(() => {
    readRequestRef.current += 1;
    savingReadRef.current = false;
    setSavingRead(false);
    setMoreOpen(false);
    setSearchOpen(false);
    setFooterVisible(false);
  }, [topic.id]);

  // Dark Glass note text highlights words near the pointer via CSS Custom
  // Highlight, without wrapping or re-rendering the markdown DOM.
  useEffect(() => {
    const root = noteContentRef.current;
    if (!root || !note) return undefined;
    return installNoteProximityHighlight(root);
  }, [note, topic.id]);

  // Load saved highlights for the active topic and refresh after create,
  // recolor, or delete so the note text itself stays visibly highlighted.
  useEffect(() => {
    let cancelled = false;
    setTopicHighlights([]);
    api
      .listHighlights(courseId, topic.id)
      .then((payload) => {
        if (!cancelled) setTopicHighlights(payload.highlights ?? []);
      })
      .catch(() => {
        if (!cancelled) setTopicHighlights([]);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, topic.id, highlightsRefreshKey]);

  useEffect(() => {
    const root = noteContentRef.current;
    if (!root || !note) return undefined;
    return applySavedNoteHighlights(root, topicHighlights);
  }, [note, topic.id, topicHighlights]);

  // Sticky notes are loaded separately from highlights and refreshed on the
  // same mutation key so inline markers appear/edit/delete with the text.
  useEffect(() => {
    let cancelled = false;
    setTopicStickyNotes([]);
    api
      .listStickyNotes(courseId, topic.id)
      .then((payload) => {
        if (!cancelled) setTopicStickyNotes(payload.sticky_notes ?? []);
      })
      .catch(() => {
        if (!cancelled) setTopicStickyNotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [courseId, topic.id, highlightsRefreshKey]);

  // Hide the long-lesson quick bar once the real bottom footer is in view so
  // the same actions are never shown twice at the end of the lesson.
  useEffect(() => {
    if (!isLongLesson) {
      setFooterVisible(false);
      return;
    }
    const footer = footerRef.current;
    if (!footer || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        setFooterVisible(entries.some((entry) => entry.isIntersecting));
      },
      { threshold: 0.1 },
    );
    observer.observe(footer);
    return () => observer.disconnect();
  }, [isLongLesson, topic.id, note]);

  // Close the More menu on Escape/outside click so its mounted role="menu"
  // never keeps the global/reader shortcuts disabled.
  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMoreOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  // Restore the anchored section position once the note renders; fall back to
  // the legacy whole-document ratio when no section anchor exists. Do not mark
  // the topic restored before its note exists, so a later notes refresh retries.
  const restoredKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (isLoadingNotes || !note) return;
    const restoreKey = `${courseId}:${topic.id}`;
    if (restoredKeyRef.current === restoreKey) return;
    restoredKeyRef.current = restoreKey;
    const detail = readReadingPositionDetail(courseId, topic.id);
    if (!detail) {
      window.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    const fallback = computeScrollTop(
      detail.ratio,
      document.documentElement.scrollHeight,
      window.innerHeight,
    );
    if (detail.sectionId) {
      const element = document.getElementById(detail.sectionId);
      if (element) {
        const rect = element.getBoundingClientRect();
        window.scrollTo({
          top: scrollTopForSection(
            { top: rect.top + window.scrollY, height: rect.height },
            detail.sectionRatio,
            fallback,
          ),
          behavior: "auto",
        });
        return;
      }
    }
    window.scrollTo({ top: fallback, behavior: "auto" });
  }, [courseId, isLoadingNotes, note, topic.id]);

  // Save anchored section + relative ratio while reading (throttled). Snapshots
  // are captured from this topic's own scroll events; cleanup flushes that last
  // snapshot instead of querying the next topic's already-rendered DOM.
  const noteTopicId = note?.topic_id ?? null;
  useEffect(() => {
    let timer: number | null = null;
    let pending: ReadingPositionDetail | null = null;
    let lastSnapshot: ReadingPositionDetail | null = null;
    const readDetail = (): ReadingPositionDetail => {
      const scrollY = window.scrollY;
      const ratio = computeScrollRatio(
        scrollY,
        document.documentElement.scrollHeight,
        window.innerHeight,
      );
      // Include examples and takeaways so reading there anchors to their own
      // sections instead of clamping onto the last numbered section.
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>(
          'section[id^="note-section-"], #note-examples, #note-key-takeaways',
        ),
      );
      const sections = elements.map((element, index) => {
        const rect = element.getBoundingClientRect();
        return {
          id: element.id,
          index,
          top: rect.top + scrollY,
          height: rect.height,
        };
      });
      const anchored = locateReadingSection(sections, scrollY);
      return {
        ratio,
        ...(anchored ?? {}),
      };
    };
    // Only sample an initial snapshot once NoteBody is actually in the DOM;
    // before notes arrive there is no meaningful anchor to persist.
    if (document.getElementById("note-body")) {
      lastSnapshot = readDetail();
    }
    const flush = () => {
      if (!pending) return;
      const detail = pending;
      pending = null;
      writeReadingPositionDetail(courseId, topic.id, detail);
    };
    const onScroll = () => {
      lastSnapshot = readDetail();
      pending = lastSnapshot;
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        flush();
      }, SCROLL_SAVE_THROTTLE_MS);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (timer !== null) window.clearTimeout(timer);
      const detail = pending ?? lastSnapshot;
      if (detail) writeReadingPositionDetail(courseId, topic.id, detail);
    };
  }, [courseId, topic.id, noteTopicId]);

  async function toggleRead() {
    if (savingReadRef.current) return;
    const topicIdAtStart = topic.id;
    const previous = read;
    const next = !read;
    const requestId = ++readRequestRef.current;
    savingReadRef.current = true;
    setSavingRead(true);
    setReadOverride({ topicId: topicIdAtStart, read: next });
    // Optimistically update the curriculum rail/header before the API call.
    window.dispatchEvent(
      new CustomEvent(TOPIC_READ_EVENT, {
        detail: topicReadChange(topicIdAtStart, next),
      }),
    );
    try {
      const result = await api.setTopicRead(courseId, topicIdAtStart, next);
      if (requestId !== readRequestRef.current) return;
      const confirmed = result && typeof result.completed === "boolean" ? result.completed : next;
      setReadOverride({ topicId: topicIdAtStart, read: confirmed });
      if (confirmed !== next) {
        window.dispatchEvent(
          new CustomEvent(TOPIC_READ_EVENT, {
            detail: topicReadChange(topicIdAtStart, confirmed),
          }),
        );
      }
      onTopicStatusChanged?.();
      // Intentionally no success toast: the animated check and Read label are
      // the feedback; errors still surface a toast below.
    } catch (err: unknown) {
      if (requestId !== readRequestRef.current) return;
      setReadOverride({ topicId: topicIdAtStart, read: previous });
      window.dispatchEvent(
        new CustomEvent(TOPIC_READ_EVENT, {
          detail: topicReadChange(topicIdAtStart, previous),
        }),
      );
      onToast?.(`Couldn't update reading status: ${errorMessage(err)}`, "error");
    } finally {
      if (requestId === readRequestRef.current) {
        savingReadRef.current = false;
        setSavingRead(false);
      }
    }
  }

  function scrollBehavior(): ScrollBehavior {
    return typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth";
  }

  function scrollToId(id: string) {
    setMoreOpen(false);
    window.setTimeout(() => {
      const element = document.getElementById(id);
      if (element instanceof HTMLDetailsElement) {
        const wasOpen = element.open;
        element.open = true;
        // Programmatic open does not always synthesize `toggle` (notably in
        // jsdom), so dispatch it once to start lazy panel loading.
        if (!wasOpen) element.dispatchEvent(new Event("toggle"));
      }
      element?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    }, 0);
  }

  /** Open and scroll to the generation panel synchronously from visible CTAs. */
  function openExtendPanel() {
    setMoreOpen(false);
    const element = document.getElementById("topic-extend");
    if (element instanceof HTMLDetailsElement) {
      const wasOpen = element.open;
      element.open = true;
      if (!wasOpen) element.dispatchEvent(new Event("toggle"));
    }
    element?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }

  return (
    <article
      className="reader-paper animate-rise min-w-0 overflow-hidden transition-colors duration-200 pb-[env(safe-area-inset-bottom)]"
      key={topic.id}
      style={quickActionGlassStyle}
    >
      <div className="border-line flex items-center gap-2 border-b px-3 py-2 sm:px-7">
        <span className="no-scrollbar ml-auto inline-flex min-w-0 flex-nowrap items-center justify-end gap-1 overflow-x-auto">
          <button
            type="button"
            className={`btn-quiet min-h-8 shrink-0 text-xs ${bookmarked ? "!text-amberink" : ""}`}
            onClick={onToggleBookmark}
            aria-pressed={bookmarked}
            title={bookmarked ? "Remove bookmark" : "Bookmark this topic"}
          >
            <Star
              className={`h-3.5 w-3.5 ${bookmarked ? "fill-current" : ""}`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Bookmark
          </button>
          <button
            type="button"
            className="btn-quiet min-h-8 shrink-0 text-xs"
            onClick={() => onOpenAsk()}
            title="Ask this course"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Ask
          </button>
          <ReaderControls prefs={prefs} onChange={setPrefs} />
          <div ref={moreRef} className="relative shrink-0">
            <button
              type="button"
              className="btn-quiet min-h-8 text-xs"
              aria-label="More reading actions"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              title="More"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <DropdownPanel
              open={moreOpen}
              role="menu"
              aria-label="More reading actions"
              className="border-line bg-surface absolute right-0 z-30 mt-1 w-[min(13rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] origin-top-right rounded-lg border p-1 shadow-xl"
            >
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => {
                    setSearchOpen((value) => !value);
                    setMoreOpen(false);
                  }}
                >
                  Search in note
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => {
                    setMoreOpen(false);
                    onToggleFocusMode();
                  }}
                >
                  {focusMode ? "Exit focus mode" : "Focus mode"}
                </button>
                <Link
                  to={`/courses/${courseId}?tab=practice&area=flashcards&topic=${encodeURIComponent(topic.id)}`}
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => setMoreOpen(false)}
                >
                  Flashcards
                </Link>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  disabled={startingQuiz || !hasQuiz}
                  onClick={() => {
                    setMoreOpen(false);
                    void onQuizTopic();
                  }}
                >
                  {startingQuiz ? "Starting…" : "Quiz this topic"}
                  {topicQuizCount !== undefined ? ` (${quizCount})` : ""}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => scrollToId("topic-personal-notes")}
                >
                  Personal notes
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => scrollToId("topic-highlights")}
                >
                  Highlights
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => scrollToId("topic-sources")}
                >
                  Sources &amp; references
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  onClick={() => scrollToId("topic-extend")}
                >
                  Generate more questions
                </button>
            </DropdownPanel>
          </div>
        </span>
      </div>

      <div className={`mx-auto w-full ${columnWidthClass} px-4 py-5 sm:px-8 sm:py-7`}>
        <h2 className="reader-title text-ink min-w-0 text-2xl leading-tight font-semibold tracking-tight sm:text-[1.75rem]">
          {topic.title}
        </h2>
        {minutes !== null ? (
          <p className="text-muted mt-1.5 text-xs tabular-nums">{minutes} min read</p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {hasQuiz ? (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink hover:bg-hover inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
              onClick={() => void onQuizTopic()}
              disabled={startingQuiz}
              title={`Test yourself with ${quizCount} practice question${quizCount === 1 ? "" : "s"}`}
            >
              {startingQuiz ? "Starting…" : `Test yourself · ${quizCount}`}
            </button>
          ) : (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink hover:bg-hover inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition"
              onClick={openExtendPanel}
              title="Generate practice questions for this topic"
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Generate questions
            </button>
          )}
          <Link
            to={`/courses/${courseId}?tab=practice&area=flashcards&topic=${encodeURIComponent(topic.id)}`}
            className="border-line text-ink2 hover:bg-hover inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition"
          >
            Flashcards
          </Link>
        </div>
        {latestResult ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-greenink inline-flex items-center gap-1 font-semibold">
              {`✓ ${latestResult.correct}/${latestResult.total} correct`}
            </span>
            <button
              type="button"
              className="btn-quiet min-h-7 text-xs underline-offset-2 hover:underline"
              onClick={() => void onQuizTopic()}
              disabled={startingQuiz || !hasQuiz}
            >
              {startingQuiz
                ? "Starting…"
                : latestResult.correct >= latestResult.total
                  ? "Practice again"
                  : "Retry test"}
            </button>
          </div>
        ) : null}

        {searchOpen && note ? (
          <div className="mt-3">
            <NoteSearch note={note} />
          </div>
        ) : null}

        {note ? (
          <>
            <div ref={noteContentRef} className="min-w-0">
              <div ref={selection.containerRef} onMouseUp={selection.onMouseUp}>
                <NoteBody note={note} prefs={prefs} />
              </div>
            </div>
            {selection.selection ? (
              <SelectionPopover
                courseId={courseId}
                topicId={topic.id}
                sectionIndex={selection.selection.sectionIndex}
                quote={selection.selection.quote}
                position={selection.selection.position}
                highlightIds={findIntersectingHighlightIds(
                  noteContentRef.current,
                  topicHighlights,
                  selection.selection.range,
                )}
                onClose={selection.clearSelection}
                onSaved={onHighlightsChanged}
                onAsk={onOpenAsk}
                onToast={onToast}
              />
            ) : null}
            <StickyNoteAnchors
              topicId={topic.id}
              note={note}
              rootRef={noteContentRef}
              stickyNotes={topicStickyNotes}
              onChanged={onHighlightsChanged}
              onToast={onToast}
            />
            <div className="mt-8">
              <ReaderPanel id="topic-personal-notes" title="Personal notes">
                <PersonalNotesPanel courseId={courseId} topicId={topic.id} />
              </ReaderPanel>
              <ReaderPanel id="topic-highlights" title="Highlights">
                <HighlightsPanel
                  courseId={courseId}
                  topicId={topic.id}
                  refreshKey={highlightsRefreshKey}
                  onChanged={onHighlightsChanged}
                  onOpenAsk={onOpenAsk}
                  onToast={onToast}
                />
              </ReaderPanel>
              <TopicReferences
                courseId={courseId}
                topicId={topic.id}
                onOpenReference={onOpenReference}
              />
            </div>
          </>
        ) : notesError ? (
          <div role="alert" className="border-roseline bg-rosebg mt-5 rounded-xl border p-5">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="text-roseink mt-0.5 h-5 w-5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-roseink text-sm font-semibold">Couldn't load notes</p>
                <p className="text-roseink mt-1 text-sm break-words opacity-90">{notesError}</p>
              </div>
              <button
                type="button"
                className="btn-ghost shrink-0 !px-3 !py-1.5 text-xs"
                onClick={onRetryNotes}
                disabled={isLoadingNotes || !onRetryNotes}
              >
                {isLoadingNotes ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                Retry
              </button>
            </div>
          </div>
        ) : isLoadingNotes ? (
          <div className="text-muted mt-5 flex items-center gap-2 text-sm" role="status">
            <Spinner className="h-4 w-4" /> Loading notes…
          </div>
        ) : (
          <div className="border-line mt-5 rounded-xl border border-dashed p-5">
            <p className="text-muted text-sm leading-relaxed">
              Notes for this topic are still being prepared. Run a build from{" "}
              <button
                type="button"
                className="text-accentink font-medium underline underline-offset-2"
                onClick={onOpenSettings}
              >
                Materials → Generate
              </button>
              .
            </p>
          </div>
        )}

        {/* Always reachable so "Generate questions" works before notes exist. */}
        <TopicExtendQuestions
          id="topic-extend"
          courseId={courseId}
          topicId={topic.id}
          topicTitle={topic.title}
          onExtended={onQuestionsExtended}
          onOpenSettings={onOpenSettings}
          onToast={onToast}
        />

        <div
          ref={footerRef}
          className="border-line mt-8 flex flex-wrap items-center gap-2 border-t pt-4 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
          aria-label="Reading actions"
        >
          {prevTopic ? (
            <button
              type="button"
              className="btn-quiet min-h-9 px-2 text-xs"
              onClick={() => onSelectTopic(prevTopic.id)}
              title={`Previous: ${prevTopic.title}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Previous
            </button>
          ) : null}
          <button
            type="button"
            className={`inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              read
                ? "border-greenline bg-greenbg text-greenink font-medium"
                : "border-line text-ink2 hover:bg-hover"
            }`}
            onClick={() => void toggleRead()}
            disabled={savingRead}
            aria-pressed={read}
            aria-label={read ? "Read" : "Mark as read"}
            title={read ? "Mark as unread" : "Mark as read"}
          >
            {savingRead && !read ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <span
                className={`flex h-4 w-4 items-center justify-center rounded border ${
                  read ? "border-greenline animate-pop" : "border-linestrong"
                }`}
                aria-hidden="true"
              >
                {read ? (
                  <Check className="tick-draw h-3 w-3" strokeWidth={2.5} pathLength={1} />
                ) : null}
              </span>
            )}
            {read ? "Read" : "Mark as read"}
          </button>
          {hasQuiz ? (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink hover:bg-hover inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
              onClick={() => void onQuizTopic()}
              disabled={startingQuiz}
              title={`Test yourself with ${quizCount} practice question${quizCount === 1 ? "" : "s"}`}
            >
              {startingQuiz ? "Starting…" : `Test yourself · ${quizCount}`}
            </button>
          ) : (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink hover:bg-hover inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition"
              onClick={openExtendPanel}
            >
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Generate questions
            </button>
          )}
          {nextTopic ? (
            <button
              type="button"
              className="btn-primary ml-auto min-h-9 !py-1.5 text-xs"
              onClick={() => onSelectTopic(nextTopic.id)}
              title={`Next: ${nextTopic.title}`}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {isLongLesson && !footerVisible && typeof document !== "undefined"
        ? createPortal(
            <div
              role="region"
              aria-label="Lesson quick actions"
              className="liquid-glass liquid-glass-clear fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-full px-2.5 py-2 motion-safe:animate-pop"
              style={quickActionGlassStyle}
              {...glassPointerHandlers}
            >
          <button
            type="button"
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
              read
                ? "border-greenline bg-greenbg text-greenink"
                : "border-line text-ink2 hover:bg-hover"
            }`}
            onClick={() => void toggleRead()}
            disabled={savingRead}
            aria-pressed={read}
            aria-label={read ? "Read" : "Mark as read"}
          >
            {read ? (
              <Check className="tick-draw h-3 w-3" strokeWidth={2.5} pathLength={1} aria-hidden="true" />
            ) : savingRead ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : null}
            {read ? "Read" : "Mark as read"}
          </button>
          {hasQuiz ? (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink inline-flex min-h-9 items-center rounded-full border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              onClick={() => void onQuizTopic()}
              disabled={startingQuiz}
            >
              {startingQuiz ? "Starting…" : `Test yourself · ${quizCount}`}
            </button>
          ) : (
            <button
              type="button"
              className="border-accentline bg-accentsoft text-accentink inline-flex min-h-9 items-center rounded-full border px-3 py-1.5 text-xs font-semibold"
              onClick={openExtendPanel}
            >
              Generate questions
            </button>
          )}
          {nextTopic ? (
            <button
              type="button"
              className="btn-primary min-h-9 rounded-full !py-1.5 text-xs"
              onClick={() => onSelectTopic(nextTopic.id)}
              title={`Next: ${nextTopic.title}`}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
            </div>,
            document.body,
          )
        : null}
    </article>
  );
}
