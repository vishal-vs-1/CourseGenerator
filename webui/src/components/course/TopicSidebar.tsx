/* Curriculum navigation for the Learn reader.
 *
 * `TopicSidebar` is the sticky desktop rail (progress, search, bookmark-only
 * filter, topic list, keyboard hints); `TopicMobileDisclosure` is the
 * collapsible <details> curriculum panel shown below the `lg` breakpoint.
 * Both share the same search/bookmark list through TopicNav and are purely
 * presentational: CoursePage owns query, bookmark, and selection state.
 * Each row shows learner status plus honest per-topic mastery
 * (mastered/total · %) and, when a single-topic quiz was submitted, its best
 * score as a subtle tagged pill.
 *
 * Long courses (> TOPIC_GROUP_THRESHOLD topics) split into collapsible chunks
 * of TOPIC_GROUP_SIZE ("Topics 1–10", ...) whose collapsed state persists in
 * localStorage under `cg-topic-groups:<courseId>` (when `courseId` is passed).
 * The active topic's group auto-expands, and active search/bookmark filters
 * render a flat matching list so matches are never hidden in closed groups. */

import { useEffect, useId, useMemo, useState } from "react";
import { Check, ChevronDown, Circle, Star } from "lucide-react";

import { STATUS_META } from "../../courseTheme";
import type { LearnerStatus } from "../../courseTheme";
import type { TopicSummary } from "../../types";
import { ProgressBar } from "../ui";
import {
  groupTopics,
  readCollapsedGroups,
  shouldGroupTopics,
  TOPIC_GROUP_SIZE,
  writeCollapsedGroups,
} from "./groupTopics";
import { TopicQuizTag } from "./TopicQuizTag";

/** Shared props for the searchable, bookmark-filtered topic list. */
export interface TopicNavProps {
  /** Every topic in course order, used to number the curriculum rows. */
  allTopics: TopicSummary[];
  /** Topics remaining after the search and bookmark filters. */
  filteredTopics: TopicSummary[];
  /** Resolved id of the active topic (falls back to the first topic). */
  activeTopicId: string | null;
  bookmarks: Set<string>;
  bookmarksOnly: boolean;
  topicQuery: string;
  onTopicQueryChange: (value: string) => void;
  onToggleBookmarksOnly: () => void;
  onSelectTopic: (topicId: string) => void;
  /** Optional course id enabling persisted collapsed chapter groups. */
  courseId?: string;
}

/** Display-ready, defensively defaulted view of one topic's mastery. */
interface TopicMasteryView {
  status: LearnerStatus;
  statusLabel: string;
  total: number;
  answered: number;
  mastered: number;
  pct: number;
  perfect: boolean;
}

/**
 * Normalize a topic's progress fields for display.
 *
 * Args:
 *   topic: Topic summary from course detail; new stats fields are defaulted
 *     so older cached payloads still render safely.
 *
 * Returns:
 *   Status label, question counts, mastery percentage, and perfect flag.
 */
function topicMasteryView(topic: TopicSummary): TopicMasteryView {
  const status: LearnerStatus = topic.status ?? "not_started";
  const statusMeta = STATUS_META[status] ?? STATUS_META.not_started;
  const total = Math.max(0, topic.total ?? 0);
  const answered = Math.max(0, topic.answered ?? 0);
  const mastered = Math.max(0, topic.mastered ?? 0);
  const perfect = total > 0 && mastered >= total;
  // The backend computes accuracy as mastered/total once any question is seen;
  // fall back to the same formula for older cached detail payloads.
  const pct =
    topic.accuracy ??
    (total > 0 && (answered > 0 || mastered > 0) ? Math.round((100 * mastered) / total) : 0);
  return {
    status,
    statusLabel: statusMeta.label,
    total,
    answered,
    mastered,
    pct,
    perfect,
  };
}

/**
 * Render the compact status/mastery line under a topic title, plus the
 * single-topic quiz best tag and bookmark indicator when present.
 *
 * Args:
 *   mastery: Normalized mastery values for the topic.
 *   quizBest: Best single-topic quiz score, or null when never taken.
 *   bookmarked: Whether the topic is bookmarked.
 *   manuallyCompleted: Whether the learner explicitly marked the topic complete.
 *
 * Returns:
 *   A wrapping meta line sized for the narrow curriculum rail.
 */
function TopicMeta({
  mastery,
  quizBest,
  bookmarked,
  manuallyCompleted,
}: {
  mastery: TopicMasteryView;
  quizBest: number | null;
  bookmarked: boolean;
  manuallyCompleted: boolean;
}) {
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] leading-snug">
      {mastery.total === 0 ? (
        <span className="text-muted" title="No quiz questions for this topic yet">
          {manuallyCompleted ? "Complete" : "No questions"}
        </span>
      ) : mastery.perfect ? (
        <span
          className="text-greenink inline-flex items-center gap-1 font-medium tabular-nums"
          title={`${mastery.mastered} of ${mastery.total} questions mastered`}
        >
          <span>{mastery.statusLabel}</span>
          <span aria-hidden="true">·</span>
          <Check className="h-3 w-3 shrink-0" strokeWidth={2.25} aria-hidden="true" />
          <span>100%</span>
        </span>
      ) : mastery.status !== "not_started" ? (
        <span
          className={`tabular-nums ${
            mastery.status === "complete" ? "text-greenink" : "text-amberink"
          }`}
          title={`${mastery.mastered} of ${mastery.total} questions mastered · ${mastery.answered} answered`}
        >
          {mastery.statusLabel} · {mastery.mastered}/{mastery.total} · {mastery.pct}%
        </span>
      ) : (
        <span className="text-muted" title="Not started yet">
          New
        </span>
      )}
      {manuallyCompleted ? (
        <span
          className="text-greenink inline-flex items-center gap-0.5 font-medium"
          title="Marked complete by you"
        >
          <Check className="h-3 w-3 shrink-0" strokeWidth={2.25} aria-hidden="true" />
          Marked complete
        </span>
      ) : null}
      {quizBest !== null ? <TopicQuizTag score={quizBest} /> : null}
      {bookmarked ? (
        <span
          className="text-amberink inline-flex items-center"
          role="img"
          aria-label="Bookmarked"
          title="Bookmarked"
        >
          <Star className="h-3 w-3 fill-current" strokeWidth={1.75} aria-hidden="true" />
        </span>
      ) : null}
    </span>
  );
}

/**
 * Render one curriculum row with its status/mastery badge and meta line.
 *
 * Args:
 *   topic: Topic summary to display.
 *   index: Zero-based position in the full course list (for numbering).
 *   isActive: Whether this row is the active topic.
 *   bookmarks: Bookmarked topic ids.
 *   onSelectTopic: Select handler passed through to the row button.
 *
 * Returns:
 *   A list item containing the topic selection button.
 */
function TopicRow({
  topic,
  index,
  isActive,
  bookmarks,
  onSelectTopic,
}: {
  topic: TopicSummary;
  index: number;
  isActive: boolean;
  bookmarks: Set<string>;
  onSelectTopic: (topicId: string) => void;
}) {
  const mastery = topicMasteryView(topic);
  const quizBest = topic.topic_quiz_best_score ?? null;
  const bookmarked = bookmarks.has(topic.id);
  const manuallyCompleted = Boolean(topic.manually_completed);
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelectTopic(topic.id)}
        aria-current={isActive ? "true" : undefined}
        className={`group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
          isActive ? "bg-accentsoft" : "hover:bg-hover"
        }`}
      >
        <span
          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
            mastery.status === "complete"
              ? "bg-greenbg text-greenink"
              : mastery.status === "started"
                ? "bg-amberbg text-amberink"
                : isActive
                  ? "bg-accent text-[color:var(--accent-contrast)]"
                  : "bg-surface2 text-muted"
          }`}
          aria-hidden="true"
        >
          {mastery.status === "complete" ? (
            <Check className="h-3 w-3" strokeWidth={1.75} />
          ) : mastery.status === "started" ? (
            <Circle className="h-2.5 w-2.5 fill-current" strokeWidth={1.75} />
          ) : (
            index + 1
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={`line-clamp-2 text-[13px] leading-snug ${
              isActive ? "text-accentink font-semibold" : "text-ink2 font-medium"
            }`}
            title={topic.title}
          >
            {topic.title}
          </span>
          <TopicMeta
            mastery={mastery}
            quizBest={quizBest}
            bookmarked={bookmarked}
            manuallyCompleted={manuallyCompleted}
          />
        </span>
      </button>
    </li>
  );
}

/**
 * Render the topic search box, bookmark filter toggle, and filtered list.
 *
 * Args:
 *   allTopics: Full ordered topic list for row numbering and grouping.
 *   filteredTopics: Visible topics after filters.
 *   activeTopicId: Id of the currently selected topic.
 *   bookmarks: Bookmarked topic ids.
 *   bookmarksOnly: Whether the bookmark filter is active.
 *   topicQuery: Current search text.
 *   onTopicQueryChange: Update the search text.
 *   onToggleBookmarksOnly: Toggle bookmark-only filtering.
 *   onSelectTopic: Select a topic (pushes a history entry).
 *   courseId: Optional course id enabling persisted group collapse state.
 *
 * Returns:
 *   A fragment containing the search/filter controls and topic list/empty copy.
 */
function TopicNav({
  allTopics,
  filteredTopics,
  activeTopicId,
  bookmarks,
  bookmarksOnly,
  topicQuery,
  onTopicQueryChange,
  onToggleBookmarksOnly,
  onSelectTopic,
  courseId,
}: TopicNavProps) {
  const idPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const isGrouped = shouldGroupTopics(allTopics.length);
  const isFiltered =
    bookmarksOnly || topicQuery.trim().length > 0 || filteredTopics.length !== allTopics.length;
  const indexById = useMemo(
    () => new Map(allTopics.map((topic, index) => [topic.id, index])),
    [allTopics],
  );
  const groups = useMemo(() => groupTopics(allTopics, TOPIC_GROUP_SIZE), [allTopics]);

  const [collapsedGroups, setCollapsedGroups] = useState<Set<number>>(() =>
    courseId ? readCollapsedGroups(courseId) : new Set<number>(),
  );

  // Switching courses loads that course's persisted collapse state.
  useEffect(() => {
    setCollapsedGroups(courseId ? readCollapsedGroups(courseId) : new Set<number>());
  }, [courseId]);

  // The group containing the active topic always auto-expands, even if it was
  // previously collapsed; the change is persisted so it stays open next visit.
  useEffect(() => {
    if (!isGrouped || !activeTopicId) return;
    const activeIndex = allTopics.findIndex((topic) => topic.id === activeTopicId);
    if (activeIndex < 0) return;
    const groupIndex = Math.floor(activeIndex / TOPIC_GROUP_SIZE);
    setCollapsedGroups((prev) => {
      if (!prev.has(groupIndex)) return prev;
      const next = new Set(prev);
      next.delete(groupIndex);
      if (courseId) writeCollapsedGroups(courseId, next);
      return next;
    });
  }, [activeTopicId, allTopics, courseId, isGrouped]);

  function toggleGroup(groupIndex: number) {
    const next = new Set(collapsedGroups);
    if (next.has(groupIndex)) next.delete(groupIndex);
    else next.add(groupIndex);
    setCollapsedGroups(next);
    if (courseId) writeCollapsedGroups(courseId, next);
  }

  function renderRow(topic: TopicSummary) {
    const index = indexById.get(topic.id) ?? allTopics.indexOf(topic);
    return (
      <TopicRow
        key={topic.id}
        topic={topic}
        index={Math.max(0, index)}
        isActive={topic.id === activeTopicId}
        bookmarks={bookmarks}
        onSelectTopic={onSelectTopic}
      />
    );
  }

  return (
    <>
      <div className="relative">
        <svg
          viewBox="0 0 20 20"
          className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <circle cx="9" cy="9" r="5.5" />
          <path d="m13.5 13.5 3 3" strokeLinecap="round" />
        </svg>
        <input
          className="input !py-2 !pl-9 text-sm"
          placeholder="Search topics or notes…"
          value={topicQuery}
          onChange={(e) => onTopicQueryChange(e.target.value)}
          aria-label="Search topics or notes"
        />
      </div>
      <button
        type="button"
        onClick={onToggleBookmarksOnly}
        className={`mt-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
          bookmarksOnly
            ? "border-amberline bg-amberbg text-amberink"
            : "border-line text-muted hover:text-ink"
        }`}
        aria-pressed={bookmarksOnly}
      >
        <Star
          className={`h-3.5 w-3.5 shrink-0 ${bookmarksOnly ? "fill-current" : ""}`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        Bookmarked ({bookmarks.size})
      </button>
      {filteredTopics.length === 0 ? (
        <p className="text-muted px-1 py-5 text-sm">
          {bookmarksOnly && bookmarks.size === 0
            ? "No bookmarked topics yet."
            : topicQuery.trim()
              ? `No topics match “${topicQuery.trim()}”.`
              : "No bookmarked topics yet."}
        </p>
      ) : !isGrouped || isFiltered ? (
        <ol className="mt-2 max-h-[58vh] space-y-0.5 overflow-y-auto pr-1">
          {filteredTopics.map(renderRow)}
        </ol>
      ) : (
        <div className="mt-2 max-h-[58vh] space-y-1.5 overflow-y-auto pr-1">
          {groups.map((group) => {
            const open = !collapsedGroups.has(group.index);
            const containsActive = group.topics.some((topic) => topic.id === activeTopicId);
            const completedInGroup = group.topics.filter(
              (topic) => (topic.status ?? "not_started") === "complete",
            ).length;
            const listId = `${idPrefix}-topic-group-${group.index}`;
            return (
              <div
                key={group.index}
                className={`rounded-lg border ${
                  containsActive ? "border-accentline" : "border-line/80"
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(group.index)}
                  aria-expanded={open}
                  aria-controls={listId}
                  className="hover:bg-hover flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition"
                >
                  <span
                    className={`text-xs font-semibold ${
                      containsActive ? "text-accentink" : "text-ink2"
                    }`}
                  >
                    {group.label}
                  </span>
                  <span className="text-muted flex shrink-0 items-center gap-1.5 text-[10px] tabular-nums">
                    {completedInGroup}/{group.topics.length}
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform duration-200 ${
                        open ? "rotate-180" : ""
                      }`}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </span>
                </button>
                {open ? (
                  <ol id={listId} className="space-y-0.5 px-1 pb-1">
                    {group.topics.map(renderRow)}
                  </ol>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export interface TopicSidebarProps extends TopicNavProps {
  completedTopics: number;
  totalTopics: number;
}

/**
 * Render the sticky desktop curriculum rail (hidden below `lg`).
 *
 * Args:
 *   completedTopics: Number of completed topics for the progress bar.
 *   totalTopics: Total topic count for the progress bar.
 *   allTopics, filteredTopics, activeTopicId, bookmarks, bookmarksOnly,
 *   topicQuery, onTopicQueryChange, onToggleBookmarksOnly, onSelectTopic,
 *   courseId: Forwarded to TopicNav.
 *
 * Returns:
 *   The desktop curriculum aside element.
 */
export function TopicSidebar({
  completedTopics,
  totalTopics,
  ...navProps
}: TopicSidebarProps) {
  return (
    <aside className="hidden lg:sticky lg:top-20 lg:block" aria-label="Curriculum">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">Curriculum</p>
        <span className="text-muted text-[11px] font-medium tabular-nums">
          {completedTopics}/{totalTopics} complete
        </span>
      </div>
      <div className="mt-2.5">
        <ProgressBar pct={totalTopics ? (completedTopics / totalTopics) * 100 : 0} />
      </div>
      <div className="mt-3">
        <TopicNav {...navProps} />
      </div>
      <p className="text-faint mt-3 text-[10px] leading-relaxed">
        <span className="kbd">J</span> <span className="kbd">K</span> or{" "}
        <span className="kbd">[</span> <span className="kbd">]</span> topics ·{" "}
        <span className="kbd">F</span> focus mode
      </p>
    </aside>
  );
}

export interface TopicMobileDisclosureProps extends TopicNavProps {
  /** Zero-based active topic index; rendered as one-based in the summary. */
  selectedIndex: number;
  topicsCount: number;
  completedTopics: number;
  /** Count of topics after filters, shown above the list. */
  filteredCount: number;
}

/**
 * Render the collapsible mobile/tablet curriculum panel (hidden on `lg+`).
 *
 * Args:
 *   selectedIndex: Zero-based active topic index.
 *   topicsCount: Total topic count.
 *   completedTopics: Completed topic count for the summary badge.
 *   filteredCount: Number of filtered topics currently shown.
 *   Remaining props are forwarded to TopicNav.
 *
 * Returns:
 *   A <details> panel containing the shared topic navigation.
 */
export function TopicMobileDisclosure({
  selectedIndex,
  topicsCount,
  completedTopics,
  filteredCount,
  ...navProps
}: TopicMobileDisclosureProps) {
  return (
    <details className="panel group mb-4 p-4 lg:hidden">
      <summary className="text-ink flex cursor-pointer items-center justify-between text-sm font-semibold">
        <span>
          Curriculum — {selectedIndex + 1} of {topicsCount}
        </span>
        <span className="text-muted flex items-center gap-2 text-xs font-medium tabular-nums">
          {completedTopics} complete
          <ChevronDown
            className="h-4 w-4 transition-transform duration-200 group-open:rotate-180"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </span>
      </summary>
      <div className="mt-3">
        <p className="text-muted mb-2 text-xs tabular-nums">{filteredCount} shown</p>
        <TopicNav {...navProps} />
      </div>
    </details>
  );
}
