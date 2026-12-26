/* Reading pane for one selected topic in the Learn view.
 *
 * Simplified 2026 reader layout: compact toolbar (Bookmark, Ask, text
 * appearance, More), lesson heading and note prose immediately near the top,
 * secondary tools (search, personal notes, highlights, source references,
 * extension questions) collapsed until requested, anchored section-relative
 * reading-position restore, and a bottom Mark as read + Next row. */

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MessageCircle,
  MoreHorizontal,
  RefreshCw,
  Star,
} from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import type { Note, TopicReference, TopicSummary } from "../../types";
import { HighlightsPanel } from "../features/HighlightsPanel";
import { SelectionPopover } from "../features/SelectionPopover";
import { NoteBody } from "../NoteBody";
import { ReaderControls, useReaderPrefs } from "../ReaderControls";
import { Spinner } from "../ui";
import { NoteSearch } from "./NoteSearch";
import { PersonalNotesPanel } from "./PersonalNotesPanel";
import {
  computeScrollRatio,
  computeScrollTop,
  locateReadingSection,
  readReadingPositionDetail,
  scrollTopForSection,
  writeReadingPositionDetail,
} from "./readingPosition";
import type { ReadingPositionDetail } from "./readingPosition";
import { TopicExtendQuestions } from "./TopicExtendQuestions";
import { TopicReferences } from "./TopicReferences";
import type { CourseNotify } from "./useCourseData";
import { useNoteSelection } from "./useNoteSelection";

const SCROLL_SAVE_THROTTLE_MS = 300;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface TopicReaderProps {
  courseId: string;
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

/** Native collapsible secondary section (closed by default). */
function ReaderPanel({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  return (
    <details
      id={id}
      className="group border-line scroll-mt-24 border-t py-2"
      onToggle={(event) => {
        if (event.currentTarget.open) setMounted(true);
      }}
    >
      <summary className="text-ink2 hover:text-ink flex cursor-pointer items-center gap-2 py-2 text-sm font-medium">
        <ChevronDown
          className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">{title}</span>
      </summary>
      <div className="pt-1 pb-3">{mounted ? children : null}</div>
    </details>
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
  topic,
  topicIndex,
  topicsCount,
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
  const showFlashcards = Boolean(note) || (topicQuizCount ?? 0) > 0;
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const moreRef = useRef<HTMLDetailsElement | null>(null);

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
  }, [topic.id]);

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
    const next = !read;
    const requestId = ++readRequestRef.current;
    savingReadRef.current = true;
    setSavingRead(true);
    setReadOverride({ topicId: topicIdAtStart, read: next });
    try {
      const result = await api.setTopicRead(courseId, topicIdAtStart, next);
      if (requestId !== readRequestRef.current) return;
      const confirmed = result && typeof result.completed === "boolean" ? result.completed : next;
      setReadOverride({ topicId: topicIdAtStart, read: confirmed });
      onTopicStatusChanged?.();
      onToast?.(confirmed ? "Marked as read" : "Marked as unread", "success");
    } catch (err: unknown) {
      if (requestId !== readRequestRef.current) return;
      setReadOverride(null);
      onToast?.(`Couldn't update reading status: ${errorMessage(err)}`, "error");
    } finally {
      if (requestId === readRequestRef.current) {
        savingReadRef.current = false;
        setSavingRead(false);
      }
    }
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
      element?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
  }

  return (
    <article
      className="reader-paper animate-rise min-w-0 overflow-hidden transition-colors duration-200"
      key={topic.id}
    >
      <div className="border-line flex flex-wrap items-center gap-2 border-b px-4 py-2 sm:px-7">
        <span className="text-muted text-xs tabular-nums">
          {topicIndex + 1} / {topicsCount}
        </span>
        <span className="ml-auto inline-flex flex-wrap items-center justify-end gap-1">
          <button
            type="button"
            className={`btn-quiet min-h-8 text-xs ${bookmarked ? "!text-amberink" : ""}`}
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
            className="btn-quiet min-h-8 text-xs"
            onClick={() => onOpenAsk()}
            title="Ask this course"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Ask
          </button>
          <ReaderControls prefs={prefs} onChange={setPrefs} />
          <details
            ref={moreRef}
            className="relative"
            open={moreOpen}
            onToggle={(event) => setMoreOpen(event.currentTarget.open)}
          >
            <summary
              className="btn-quiet min-h-8 list-none text-xs"
              aria-label="More reading actions"
              title="More"
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </summary>
            {moreOpen ? (
              <div
                role="menu"
                aria-label="More reading actions"
                className="border-line bg-surface absolute right-0 z-30 mt-1 w-52 rounded-lg border p-1 shadow-xl"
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
                {showFlashcards ? (
                  <Link
                    to={`/courses/${courseId}?tab=practice&area=flashcards&topic=${encodeURIComponent(topic.id)}`}
                    role="menuitem"
                    className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                    onClick={() => setMoreOpen(false)}
                  >
                    Flashcards
                  </Link>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  className="hover:bg-hover text-ink flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs"
                  disabled={startingQuiz || topicQuizCount === 0}
                  onClick={() => {
                    setMoreOpen(false);
                    void onQuizTopic();
                  }}
                >
                  {startingQuiz ? "Starting…" : "Quiz this topic"}
                  {topicQuizCount !== undefined ? ` (${topicQuizCount})` : ""}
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
              </div>
            ) : null}
          </details>
        </span>
      </div>

      <div className="mx-auto w-full max-w-[46rem] px-4 py-5 sm:px-8 sm:py-7">
        <div className="flex items-baseline gap-2.5">
          <span className="text-accentink text-xs font-semibold tabular-nums">
            {String(topicIndex + 1).padStart(2, "0")}
          </span>
          <h2 className="reader-title text-ink min-w-0 flex-1 text-2xl leading-tight font-semibold tracking-tight sm:text-[1.75rem]">
            {topic.title}
          </h2>
        </div>
        {minutes !== null ? (
          <p className="text-muted mt-1.5 text-xs tabular-nums">{minutes} min read</p>
        ) : null}

        {searchOpen && note ? (
          <div className="mt-3">
            <NoteSearch note={note} />
          </div>
        ) : null}

        {note ? (
          <>
            <div ref={selection.containerRef} onMouseUp={selection.onMouseUp}>
              <NoteBody note={note} prefs={prefs} />
            </div>
            {selection.selection ? (
              <SelectionPopover
                courseId={courseId}
                topicId={topic.id}
                sectionIndex={selection.selection.sectionIndex}
                quote={selection.selection.quote}
                position={selection.selection.position}
                onClose={selection.clearSelection}
                onSaved={onHighlightsChanged}
                onAsk={onOpenAsk}
                onToast={onToast}
              />
            ) : null}
            <div className="mt-8">
              <ReaderPanel id="topic-personal-notes" title="Personal notes">
                <PersonalNotesPanel courseId={courseId} topicId={topic.id} />
              </ReaderPanel>
              <ReaderPanel id="topic-highlights" title="Highlights">
                <HighlightsPanel
                  courseId={courseId}
                  topicId={topic.id}
                  refreshKey={highlightsRefreshKey}
                  onOpenAsk={onOpenAsk}
                  onToast={onToast}
                />
              </ReaderPanel>
              <TopicReferences
                courseId={courseId}
                topicId={topic.id}
                onOpenReference={onOpenReference}
              />
              <ReaderPanel id="topic-extend" title="Generate more questions">
                <TopicExtendQuestions
                  courseId={courseId}
                  topicId={topic.id}
                  topicTitle={topic.title}
                  onExtended={onQuestionsExtended}
                  onOpenSettings={onOpenSettings}
                  onToast={onToast}
                />
              </ReaderPanel>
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

        <div
          className="border-line mt-8 flex flex-wrap items-center gap-3 border-t pt-4"
          aria-label="Reading actions"
        >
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
            aria-label="Mark as read"
          >
            {savingRead ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <span
                className={`flex h-4 w-4 items-center justify-center rounded border ${
                  read ? "border-greenline" : "border-linestrong"
                }`}
                aria-hidden="true"
              >
                {read ? <Check className="h-3 w-3" strokeWidth={2.5} /> : null}
              </span>
            )}
            {read ? "Read" : "Mark as read"}
          </button>
          {prevTopic ? (
            <button
              type="button"
              className="btn-quiet ml-auto min-h-9 text-xs"
              onClick={() => onSelectTopic(prevTopic.id)}
              title={`Previous: ${prevTopic.title}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Previous
            </button>
          ) : null}
          {nextTopic ? (
            <button
              type="button"
              className="btn-primary min-h-9 !py-1.5 text-xs"
              onClick={() => onSelectTopic(nextTopic.id)}
              title={`Next: ${nextTopic.title}`}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
