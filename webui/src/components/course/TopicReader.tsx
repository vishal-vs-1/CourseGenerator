/* Paper reading pane for one selected topic in the Learn view.
 *
 * Renders the reading toolbar (topic position, bookmark, Ask this course,
 * Flashcards link, previous/next, focus mode), topic heading and summary, note
 * body with text-selection highlight popover, lazy TopicReferences, saved
 * HighlightsPanel, mastery check card with "Quiz this topic" plus optional
 * "Generate more questions", and the bottom previous/next navigation.
 * Mostly presentational: CoursePage owns notes, bookmarks, focus mode, quiz
 * launch, URL topic selection, source player, and the Ask drawer. */

import {
  ChevronLeft,
  ChevronRight,
  Layers,
  MessageCircle,
  Star,
} from "lucide-react";
import { Link } from "react-router-dom";

import { STATUS_META } from "../../courseTheme";
import type { Note, TopicReference, TopicSummary } from "../../types";
import { HighlightsPanel } from "../features/HighlightsPanel";
import { SelectionPopover } from "../features/SelectionPopover";
import { NoteBody } from "../NoteBody";
import { Spinner } from "../ui";
import { TopicExtendQuestions } from "./TopicExtendQuestions";
import { TopicReferences } from "./TopicReferences";
import type { CourseNotify } from "./useCourseData";
import { useNoteSelection } from "./useNoteSelection";

export interface TopicReaderProps {
  courseId: string;
  topic: TopicSummary;
  /** Zero-based index of the active topic in the course list. */
  topicIndex: number;
  topicsCount: number;
  note: Note | null;
  /** False until the first notes request settles; shows the loading line. */
  notesLoaded: boolean;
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
  /** Toast sink forwarded to highlight, selection, and extension controls. */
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
  onToast,
}: TopicReaderProps) {
  const selection = useNoteSelection(topic.id);
  const showFlashcards = Boolean(note) || (topicQuizCount ?? 0) > 0;

  return (
    <article className="reader-paper animate-rise min-w-0 overflow-hidden" key={topic.id}>
      <div className="border-line flex flex-wrap items-center gap-2 border-b px-5 py-3 sm:px-8">
        <span className="eyebrow">
          Topic {topicIndex + 1} of {topicsCount}
        </span>
        <span className="ml-auto inline-flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={`btn-quiet text-xs ${bookmarked ? "!text-amberink" : ""}`}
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
            className="btn-quiet text-xs"
            onClick={() => onOpenAsk()}
            title="Ask this course a question grounded in its sources"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Ask
          </button>
          {showFlashcards ? (
            <Link
              to={`/courses/${courseId}/flashcards?topic=${encodeURIComponent(topic.id)}`}
              className="btn-quiet text-xs"
              title="Study flashcards for this topic"
            >
              <Layers className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Flashcards
            </Link>
          ) : null}
          {prevTopic ? (
            <button
              type="button"
              className="btn-quiet text-xs"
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
              className="btn-quiet text-xs"
              onClick={() => onSelectTopic(nextTopic.id)}
              title={`Next topic: ${nextTopic.title}`}
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className={`btn-quiet text-xs ${focusMode ? "!text-accentink" : ""}`}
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

      <div className="mx-auto w-full max-w-[44rem] px-5 py-7 sm:px-9 sm:py-10">
        <div className="flex items-baseline gap-3">
          <span className="text-accentink text-sm font-semibold tabular-nums">
            {String(topicIndex + 1).padStart(2, "0")}
          </span>
          <h2 className="text-ink min-w-0 flex-1 text-2xl leading-tight font-semibold tracking-tight sm:text-[1.7rem]">
            {topic.title}
          </h2>
        </div>

        {topic.summary ? (
          <p className="text-muted mt-2.5 text-sm leading-relaxed">{topic.summary}</p>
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
        </div>

        {!notesLoaded ? (
          <div className="text-muted mt-7 flex items-center gap-2 text-sm">
            <Spinner className="h-4 w-4" /> Loading notes…
          </div>
        ) : note ? (
          <>
            {/* Only the note body participates in selection highlights; the
                references and saved-highlights controls sit outside so their
                buttons and editors never open the selection popover. */}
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
                onToast={onToast}
              />
            ) : null}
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
          className="border-line bg-surface2/40 mt-6 rounded-xl border px-4 py-4 sm:px-5"
          aria-label="Topic mastery"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Mastery check</p>
              <p className="text-ink2 mt-1 text-sm leading-relaxed">
                {topic.status === "complete"
                  ? `Complete${
                      topic.accuracy !== null ? ` · ${topic.accuracy}% accuracy` : ""
                    } — keep it fresh with a topic-only quiz.`
                  : topic.status === "started"
                    ? `In progress${
                        topic.accuracy !== null ? ` · ${topic.accuracy}% accuracy` : ""
                      } — get every question right to complete the topic.`
                    : "Quiz this topic to check your understanding and unlock progress."}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                className="btn-primary !px-4 !py-2 text-xs"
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
