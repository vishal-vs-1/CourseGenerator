/* Behavior tests for collapsible chapter groups in TopicSidebar: grouping
 * threshold, active-group auto-expansion, persisted collapse state, flat
 * filtered list, and preserved row selection/bookmark metadata without
 * repeated stats. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TopicSummary } from "../../types";
import { TopicSidebar } from "./TopicSidebar";
import type { TopicSidebarProps } from "./TopicSidebar";

/** Build one topic summary with sensible defaults. */
function makeTopic(index: number, overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: `t${index}`,
    title: `Topic ${index}`,
    summary: `Summary ${index}`,
    position: index - 1,
    subtopics: 1,
    has_note: true,
    status: "not_started",
    accuracy: null,
    answered: 0,
    total: 3,
    mastered: 0,
    missed: 0,
    topic_quiz_best_score: null,
    topic_quiz_latest_score: null,
    topic_quiz_count: 0,
    manually_completed: false,
    reading_status: "not_started",
    coverage_pct: null,
    wrong_count: 0,
    read: false,
    completed_at: null,
    first_viewed_at: null,
    last_viewed_at: null,
    last_practiced_at: null,
    weak: false,
    ...overrides,
  };
}

/** Build sidebar props for a list of topics with optional overrides. */
function makeProps(
  topics: TopicSummary[],
  overrides: Partial<TopicSidebarProps> = {},
): TopicSidebarProps {
  return {
    allTopics: topics,
    filteredTopics: topics,
    activeTopicId: topics[0]?.id ?? null,
    bookmarks: new Set<string>(),
    bookmarksOnly: false,
    topicQuery: "",
    onTopicQueryChange: vi.fn(),
    onToggleBookmarksOnly: vi.fn(),
    onSelectTopic: vi.fn(),
    courseId: "course-1",
    completedTopics: 0,
    totalTopics: topics.length,
    ...overrides,
  };
}

const LONG_TOPICS = Array.from({ length: 15 }, (_, index) => makeTopic(index + 1));

/** Resolve the row button for a topic by its title span (robust to meta text). */
function rowButton(title: string): HTMLElement {
  const button = screen.getByTitle(title).closest("button");
  if (!button) throw new Error(`Row button not found for ${title}`);
  return button;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("TopicSidebar chapter groups", () => {
  it("renders collapsible groups for long courses and auto-expands the active group", () => {
    // Both groups start collapsed in storage; the active topic lives in group 2.
    window.localStorage.setItem("cg-topic-groups:course-1", "[0,1]");

    render(<TopicSidebar {...makeProps(LONG_TOPICS, { activeTopicId: "t11" })} />);

    const groupOne = screen.getByRole("button", { name: /Topics 1–10/ });
    const groupTwo = screen.getByRole("button", { name: /Topics 11–15/ });
    expect(groupOne).toHaveAttribute("aria-expanded", "false");
    expect(groupTwo).toHaveAttribute("aria-expanded", "true");

    // Active group auto-expanded and its open state was persisted (only [0] stays collapsed).
    expect(screen.getByTitle("Topic 11")).toBeInTheDocument();
    expect(window.localStorage.getItem("cg-topic-groups:course-1")).toBe("[0]");
    // Collapsed group's rows are not rendered until expanded.
    expect(screen.queryByTitle("Topic 1")).not.toBeInTheDocument();

    // Expanding/persisting group 1 then collapsing it again updates storage.
    fireEvent.click(groupOne);
    expect(screen.getByTitle("Topic 1")).toBeInTheDocument();
    expect(window.localStorage.getItem("cg-topic-groups:course-1")).toBe("[]");

    fireEvent.click(screen.getByRole("button", { name: /Topics 1–10/ }));
    expect(screen.queryByTitle("Topic 1")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("cg-topic-groups:course-1")).toBe("[0]");
  });

  it("keeps short courses flat even when a collapse state exists", () => {
    const shortTopics = LONG_TOPICS.slice(0, 12);
    window.localStorage.setItem("cg-topic-groups:course-1", "[0]");
    render(<TopicSidebar {...makeProps(shortTopics)} />);

    expect(screen.queryByRole("button", { name: /Topics 1–10/ })).not.toBeInTheDocument();
    for (const topic of shortTopics) {
      expect(screen.getByTitle(topic.title)).toBeInTheDocument();
    }
  });

  it("shows a flat matching list when search or bookmark filters are active", () => {
    const matches = [LONG_TOPICS[0], LONG_TOPICS[4]];
    render(
      <TopicSidebar
        {...makeProps(LONG_TOPICS, {
          filteredTopics: matches,
          topicQuery: "topic",
        })}
      />,
    );

    expect(screen.queryByRole("button", { name: /Topics 1–10/ })).not.toBeInTheDocument();
    expect(screen.getByTitle("Topic 1")).toBeInTheDocument();
    expect(screen.getByTitle("Topic 5")).toBeInTheDocument();
    expect(screen.queryByTitle("Topic 2")).not.toBeInTheDocument();
  });

  it("preserves selection, read state, and bookmark metadata without repeated stats", () => {
    const onSelectTopic = vi.fn();
    const topics = [
      makeTopic(1, {
        status: "complete",
        total: 3,
        mastered: 3,
        answered: 3,
        accuracy: 100,
        topic_quiz_best_score: 90,
        manually_completed: true,
        reading_status: "read",
        coverage_pct: 100,
        wrong_count: 0,
        read: true,
    completed_at: null,
    first_viewed_at: null,
    last_viewed_at: null,
    last_practiced_at: null,
    weak: false,
      }),
      makeTopic(2, { status: "started", total: 4, mastered: 2, answered: 2, accuracy: 50 }),
    ];
    render(
      <TopicSidebar
        {...makeProps(topics, {
          activeTopicId: "t1",
          bookmarks: new Set(["t1"]),
          onSelectTopic,
        })}
      />,
    );

    const firstRow = rowButton("Topic 1");
    expect(firstRow).toHaveAttribute("aria-current", "true");
    expect(within(firstRow).getByTitle("Read")).toBeInTheDocument();
    expect(within(firstRow).getByRole("img", { name: "Bookmarked" })).toBeInTheDocument();
    expect(within(firstRow).queryByText(/Quiz|100%|Marked complete/)).not.toBeInTheDocument();

    const secondRow = rowButton("Topic 2");
    expect(within(secondRow).queryByText(/Started/)).not.toBeInTheDocument();

    fireEvent.click(secondRow);
    expect(onSelectTopic).toHaveBeenCalledWith("t2");
  });
});
