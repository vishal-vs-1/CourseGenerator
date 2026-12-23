/* Paper reading pane for one selected topic in the Learn view.
 *
 * Renders the reading toolbar (manual completion toggle, bookmark, Ask this
 * course, Flashcards link, previous/next, focus mode), topic heading and
 * summary, in-note search, note body with text-selection toolbar, personal
 * notes editor, lazy TopicReferences, saved HighlightsPanel, mastery check card
 * with "Quiz this topic" plus optional "Generate more questions", and the
 * bottom previous/next navigation. Also owns reading-position restore/save and
 * the optimistic "Mark complete" state. Mostly presentational: CoursePage owns
 * notes, bookmarks, focus mode, quiz launch, URL topic selection, source
 * player, and the Ask drawer. */

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Layers,
  MessageCircle,
  RefreshCw,
  Star,
} from "lucide-react";
import { Link } from "react-router-dom";

import { api } from "../../api";
import { STATUS_META } from "../../courseTheme";
import type { Note, TopicReference, TopicSummary } from "../../types";
import { HighlightsPanel } from "../features/HighlightsPanel";
import { SelectionPopover } from "../features/SelectionPopover";
import { NoteBody } from "../NoteBody";
import { Spinner } from "../ui";
import { NoteSearch } from "./NoteSearch";
import { PersonalNotesPanel } from "./PersonalNotesPanel";
import {
  computeScrollRatio,
  computeScrollTop,
  readReadingPosition,
  writeReadingPosition,
} from "./readingPosition";
import { TopicExtendQuestions } from "./TopicExtendQuestions";
import { TopicReferences } from "./TopicReferences";
import type { CourseNotify } from "./useCourseData";
import { useNoteSelection } from "./useNoteSelection";

/** Throttle window for persisting scroll ratios while reading (milliseconds). */
const SCROLL_SAVE_THROTTLE_MS = 300;

/** Convert an unknown failure into display text. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface TopicReaderProps {
  courseId: string;
  topic: TopicSummary;
  /** Zero-based index of the active topic in the course list. */
  topicIndex: number;
  topicsCount: number;
  note: Note | null;
  /** False until the first notes request settles; shows the loading line. */
  notesLoaded: boolean;
  /** Error from the last notes request; replaces the "being prepared" copy. */
  notesError?: string | null;
  /** Retry handler for the notes error card. */
  onRetryNotes?: () => void;
  /** Explicit notes-loading flag; defaults to `!notesLoaded`. */
  notesLoading?: boolean;
  /** Estimated reading minutes for the note, when available. */
  minutes: number | null;
  prevTopic: TopicSummary | null;
  nextTopic: TopicSummary | null;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  onSelectTopic: (topicId: string) => void;
  focusMode: boolean;
  onToggleFocusMode: () => void;
  startingQuiz: boolean;
  /** Question count for the active topic; undefined hides the count suffix. */
  topicQuizCount: number | undefined;
  onQuizTopic: () => void | Promise<void>;
  /** Switch to Course Settings from the empty-note hint and extension errors. */
  onOpenSettings: () => void;
  /** Open the "Ask this course" drawer, optionally prefilled with a quote. */
  onOpenAsk: (quote?: string) => void;
  /** Open the dockable source player for a saved reference. */
  onOpenReference: (ref: TopicReference) => void;
  /** Bump counter that refreshes the saved highlights list after a save. */
  highlightsRefreshKey: number;
  /** Notify the host that a highlight was saved. */
  onHighlightsChanged: () => void;
  /** Refresh detail/quiz data after extension questions are generated. */
  onQuestionsExtended: () => void | Promise<void>;
  /** Refresh course detail after the manual completion state changes. */
  onTopicStatusChanged?: () => void;
  /** Toast sink forwarded to highlight, selection, completion, and extension controls. */
  onToast: CourseNotify;
}

/**
 * Render the reading paper for the selected topic.
 *
 * Args:
 *   All props mirror topics, notes, reader controls, and host callbacks as
 *   described in {@link TopicReaderProps}.
 *
 * Returns:
 *   The `<article>` element containing the topic reader.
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
  const showFlashcards = Boolean(note) || (topicQuizCount ?? 0) > 0;
  const isLoadingNotes = notesLoading ?? !notesLoaded;

  // Optimistic manual-completion override scoped to its topic; cleared when
  // the server refresh lands so `topic.manually_completed` stays authoritative.
  const [completeOverride, setCompleteOverride] = useState<{
    topicId: string;
    completed: boolean;
  } | null>(null);
  const [savingComplete, setSavingComplete] = useState(false);
  const completeRequestRef = useRef(0);
  const savingCompleteRef = useRef(false);
  const manualComplete =
    completeOverride && completeOverride.topicId === topic.id
      ? completeOverride.completed
      : Boolean(topic.manually_completed);

  // A server refresh of manually_completed wins over any local override.
  useEffect(() => {
    setCompleteOverride((prev) => (prev && prev.topicId === topic.id ? null : prev));
  }, [topic.id, topic.manually_completed]);

  // Switching topics invalidates in-flight completion requests from the old one.
  useEffect(() => {
    completeRequestRef.current += 1;
    savingCompleteRef.current = false;
    setSavingComplete(false);
  }, [topic.id]);

  // Restore the saved scroll ratio once the topic's note is rendered; topics
  // without a saved ratio (or without a note) start at the top. The key guard
  // keeps later note refreshes/polls from re-scrolling the learner.
  const restoredKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (isLoadingNotes) return;
    const restoreKey = `${courseId}:${topic.id}`;
    if (restoredKeyRef.current === restoreKey) return;
    restoredKeyRef.current = restoreKey;
    const savedRatio = note ? readReadingPosition(courseId, topic.id) : null;
    const top = computeScrollTop(
      savedRatio,
      document.documentElement.scrollHeight,
      window.innerHeight,
    );
    window.scrollTo({ top, behavior: "auto" });
  }, [courseId, isLoadingNotes, note, topic.id]);

  // Persist this topic's scroll ratio while reading (throttled) and flush the
  // latest position when the topic changes or the reader unmounts. Declared
  // after the restore effect so its cleanup captures the pre-restore viewport
  // of the topic being left.
  useEffect(() => {
    let timer: number | null = null;
    let pendingRatio: number | null = null;
    const readRatio = () =>
      computeScrollRatio(
        window.scrollY,
        document.documentElement.scrollHeight,
        window.innerHeight,
      );
    const flush = () => {
      if (pendingRatio === null) return;
      writeReadingPosition(courseId, topic.id, pendingRatio);
      pendingRatio = null;
    };
    const onScroll = () => {
      pendingRatio = readRatio();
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
      if (pendingRatio === null) pendingRatio = readRatio();
      flush();
    };
  }, [courseId, topic.id]);

  async function toggleComplete() {
    if (savingCompleteRef.current) return;
    const topicIdAtStart = topic.id;
    const next = !manualComplete;
    const requestId = ++completeRequestRef.current;
    savingCompleteRef.current = true;
    setSavingComplete(true);
    // Optimistic: reflect the new state immediately; roll back on failure.
    setCompleteOverride({ topicId: topicIdAtStart, completed: next });
    try {
      const result = await api.setTopicComplete(courseId, topicIdAtStart, next);
      if (requestId !== completeRequestRef.current) return;
      const confirmed =
        result && typeof result.completed === "boolean" ? result.completed : next;
      setCompleteOverride({ topicId: topicIdAtStart, completed: confirmed });
      onTopicStatusChanged?.();
      onToast?.(
        confirmed ? "Topic marked complete" : "Topic marked as not complete",
        "success",
      );
    } catch (err: unknown) {
      if (requestId !== completeRequestRef.current) return;
      // Fall back to the last server-confirmed prop value.
      setCompleteOverride(null);
      onToast?.(`Couldn't update topic status: ${errorMessage(err)}`, "error");
    } finally {
      if (requestId === completeRequestRef.current) {
        savingCompleteRef.current = false;
        setSavingComplete(false);
      }
    }
  }

  // Mastery card copy explains manual completion distinctly from quiz mastery.
  let masteryCopy: string;
  if (manualComplete) {
    masteryCopy = `You marked this topic complete${
      topic.accuracy !== null ? ` · ${topic.accuracy}% accuracy` : ""
    } — review it any time with a topic-only quiz.`;
  } else if (topic.status === "complete") {
    masteryCopy = `Complete${
      topic.accuracy !== null ? ` · ${topic.accuracy}% accuracy` : ""
    } — keep it fresh with a topic-only quiz.`;
  } else if (topic.status === "started") {
    masteryCopy = `In progress${
      topic.accuracy !== null ? ` · ${topic.accuracy}% accuracy` : ""
    } — get every question right to complete the topic.`;
  } else {
    masteryCopy = "Quiz this topic to check your understanding and unlock progress.";
  }

  return (
    <article
      className="reader-paper animate-rise min-w-0 overflow-hidden transition-colors duration-200"
      key={topic.id}
    >
      <div className="border-line flex flex-wrap items-center gap-2 border-b px-5 py-3 sm:px-8">
        <span className="eyebrow">
          Topic {topicIndex + 1} of {topicsCount}
        </span>
        <span className="ml-auto inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            className={`touch-manipulation min-h-9 text-xs ${
              manualComplete
                ? "border-greenline bg-greenbg text-greenink hover:brightness-95 inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-semibold transition disabled:opacity-50"
                : "btn-quiet"
            }`}
            onClick={() => void toggleComplete()}
            disabled={savingComplete}
            aria-pressed={manualComplete}
            title={
              manualComplete
                ? "Completed — click to mark this topic as not complete"
                : "Mark this topic complete without taking a quiz"
            }
          >
            {savingComplete ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : manualComplete ? (
              <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Circle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            {manualComplete ? "Completed" : "Mark complete"}
          </button>
          <button
            type="button"
            className={`btn-quiet min-h-9 touch-manipulation text-xs ${bookmarked ? "!text-amberink" : ""}`}
            onClick={onToggleBookmark}
            aria-pressed={bookmarked}
            title={bookmarked ? "Remove bookmark" : "Bookmark this topic"}
          >
            <Star
              className={`h-3.5 w-3.5 ${bookmarked ? "fill-current" : ""}`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            {bookmarked ? "Saved" : "Save"}
          </button>
          <button
            type="button"
            className="btn-quiet min-h-9 touch-manipulation text-xs"
            onClick={() => onOpenAsk()}
            title="Ask this course a question grounded in its sources"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Ask
          </button>
          {showFlashcards ? (
            <Link
              to={`/courses/${courseId}/flashcards?topic=${encodeURIComponent(topic.id)}`}
              className="btn-quiet min-h-9 touch-manipulation text-xs"
              title="Study flashcards for this topic"
            >
              <Layers className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Flashcards
            </Link>
          ) : null}
          {prevTopic ? (
            <button
              type="button"
              className="btn-quiet min-h-9 touch-manipulation text-xs"
              onClick={() => onSelectTopic(prevTopic.id)}
              title={`Previous topic: ${prevTopic.title}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Previous
            </button>
          ) : null}
          {nextTopic ? (
            <button
              type="button"
              className="btn-quiet min-h-9 touch-manipulation text-xs"
              onClick={() => onSelectTopic(nextTopic.id)}
              title={`Next topic: ${nextTopic.title}`}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className={`btn-quiet min-h-9 touch-manipulation text-xs ${focusMode ? "!text-accentink" : ""}`}
            onClick={onToggleFocusMode}
            aria-pressed={focusMode}
            title={
              focusMode
                ? "Exit focus mode (F)"
                : "Hide sidebars for distraction-free reading (F)"
            }
          >
            {focusMode ? "Exit focus" : "Focus mode"}
          </button>
        </span>
      </div>

      <div className="mx-auto w-full max-w-[46rem] px-5 py-8 sm:px-9 sm:py-12">
        <div className="flex items-baseline gap-3">
          <span className="text-accentink text-sm font-semibold tabular-nums">
            {String(topicIndex + 1).padStart(2, "0")}
          </span>
          <h2 className="text-ink min-w-0 flex-1 text-2xl leading-tight font-semibold tracking-tight sm:text-[1.75rem]">
            {topic.title}
          </h2>
        </div>

        {topic.summary ? (
          <p className="text-muted mt-3 text-sm leading-relaxed sm:text-[0.9375rem]">
            {topic.summary}
          </p>
        ) : null}
        <div className="text-muted mt-3 flex flex-wrap items-center gap-2 text-xs">
          {minutes ? <span>{minutes} min read</span> : null}
          {topic.status !== "not_started" ? (
            <span
              className={`chip ${
                topic.status === "complete" ? "tint-green" : "tint-amber"
              }`}
            >
              {STATUS_META[topic.status].label}
              {topic.accuracy !== null ? ` · ${topic.accuracy}%` : ""}
            </span>
          ) : null}
          {manualComplete ? (
            <span className="chip tint-green">
              <Check className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              Marked complete by you
            </span>
          ) : null}
        </div>

        {note ? (
          <>
            <NoteSearch note={note} />
            {/* Only the note body participates in selection highlights; the
                personal notes, references, and saved-highlights controls sit
                outside so their inputs and buttons never open the popover. */}
            <div ref={selection.containerRef} onMouseUp={selection.onMouseUp}>
              <NoteBody note={note} />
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
            <PersonalNotesPanel courseId={courseId} topicId={topic.id} />
            <TopicReferences
              courseId={courseId}
              topicId={topic.id}
              onOpenReference={onOpenReference}
            />
            <div className="mt-10">
              <HighlightsPanel
                courseId={courseId}
                topicId={topic.id}
                refreshKey={highlightsRefreshKey}
                onOpenAsk={onOpenAsk}
                onToast={onToast}
              />
            </div>
          </>
        ) : notesError ? (
          <div
            role="alert"
            className="border-roseline bg-rosebg mt-7 rounded-xl border p-6 sm:p-8"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <AlertTriangle
                className="text-roseink h-5 w-5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-roseink text-sm font-semibold">Couldn't load notes</p>
                <p className="text-roseink mt-1 text-sm leading-relaxed break-words opacity-90">
                  {notesError}
                </p>
              </div>
              <button
                type="button"
                className="btn-ghost min-h-9 shrink-0 touch-manipulation !px-3 !py-1.5 text-xs"
                onClick={onRetryNotes}
                disabled={isLoadingNotes || !onRetryNotes}
                title="Try loading notes again"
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
          <div className="text-muted mt-7 flex items-center gap-2 text-sm" role="status">
            <Spinner className="h-4 w-4" /> Loading notes…
          </div>
        ) : (
          <div className="border-line mt-7 rounded-xl border border-dashed p-6 sm:p-8">
            <p className="text-muted text-sm leading-relaxed">
              Notes for this topic are still being prepared. Run a build from{" "}
              <button
                type="button"
                className="text-accentink font-medium underline underline-offset-2"
                onClick={onOpenSettings}
              >
                Course settings
              </button>
              .
            </p>
          </div>
        )}

        <section
          className="border-line bg-surface2/40 mt-8 rounded-xl border px-4 py-4 transition-colors sm:px-5"
          aria-label="Topic mastery"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Mastery check</p>
              <p className="text-ink2 mt-1 text-sm leading-relaxed">{masteryCopy}</p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                className="btn-primary min-h-9 touch-manipulation !px-4 !py-2 text-xs"
                disabled={startingQuiz || topicQuizCount === 0}
                onClick={() => void onQuizTopic()}
                title={
                  topicQuizCount === 0
                    ? "No quiz questions for this topic yet — rebuild the course to generate them."
                    : "Create a practice session scoped to this topic"
                }
              >
                {startingQuiz ? <Spinner className="h-3.5 w-3.5" /> : null}
                Quiz this topic
                {topicQuizCount !== undefined ? ` (${topicQuizCount})` : ""}
              </button>
              {topicQuizCount === 0 ? (
                <span className="text-muted text-[10px]">
                  No questions for this topic yet.
                </span>
              ) : null}
            </div>
          </div>
        </section>

        <TopicExtendQuestions
          courseId={courseId}
          topicId={topic.id}
          topicTitle={topic.title}
          onExtended={onQuestionsExtended}
          onOpenSettings={onOpenSettings}
          onToast={onToast}
        />

        <nav
          className="border-line mt-6 grid grid-cols-2 gap-3 border-t pt-5"
          aria-label="Topic navigation"
        >
          {prevTopic ? (
            <button
              type="button"
              className="group hover:border-accentline hover:bg-hover border-line rounded-lg border px-4 py-3 text-left transition"
              onClick={() => onSelectTopic(prevTopic.id)}
            >
              <span className="eyebrow flex items-center gap-1">
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Previous
              </span>
              <span className="text-ink mt-1 block truncate text-sm font-medium">
                {prevTopic.title}
              </span>
            </button>
          ) : (
            <span />
          )}
          {nextTopic ? (
            <button
              type="button"
              className="group hover:border-accentline hover:bg-hover border-line rounded-lg border px-4 py-3 text-right transition"
              onClick={() => onSelectTopic(nextTopic.id)}
            >
              <span className="eyebrow flex items-center justify-end gap-1">
                Next
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="text-ink mt-1 block truncate text-sm font-medium">
                {nextTopic.title}
              </span>
            </button>
          ) : (
            <span />
          )}
        </nav>
      </div>
    </article>
  );
}
