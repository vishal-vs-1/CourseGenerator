/* Behavior tests for useCourseReader's open-topic tracking.
 *
 * Verifies that showing a not_started topic records one server-side view,
 * reloads course detail, retries after a failed POST, and skips already
 * started/complete topics or Settings. Uses a mocked `api` module plus
 * MemoryRouter; no network. */

import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import { readLastVisited } from "../../courseTheme";
import type { CourseDetail, TopicSummary } from "../../types";
import { useCourseReader } from "./useCourseReader";
import type { UseCourseReaderArgs } from "./useCourseReader";

vi.mock("../../api", () => ({
  api: {
    getBookmarks: vi.fn(),
    markTopicViewed: vi.fn(),
    addBookmark: vi.fn(),
    removeBookmark: vi.fn(),
    createSession: vi.fn(),
  },
}));

const COURSE_ID = "course-1";

/** Topic summary plus optional per-topic quiz history fields. */
type TestTopic = TopicSummary & {
  topic_quiz_latest_correct: number | null;
  topic_quiz_latest_total: number | null;
  topic_quiz_best_correct: number | null;
  topic_quiz_best_total: number | null;
};

/** Build a topic summary with explicit status and zero quiz counts. */
function makeTopic(id: string, status: TopicSummary["status"]): TestTopic {
  return {
    id,
    title: `Topic ${id}`,
    summary: "Summary",
    position: 0,
    subtopics: 1,
    has_note: true,
    status,
    accuracy: null,
    answered: 0,
    total: 3,
    mastered: 0,
    missed: 0,
    topic_quiz_best_score: null,
    topic_quiz_latest_score: null,
    topic_quiz_count: 0,
    topic_quiz_latest_correct: null,
    topic_quiz_latest_total: null,
    topic_quiz_best_correct: null,
    topic_quiz_best_total: null,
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
  };
}

/** Build a minimal course detail containing the supplied topics. */
function makeDetail(topics: TopicSummary[]): CourseDetail {
  return {
    course: { id: COURSE_ID, title: "Test Course" },
    sources: [],
    building: false,
    topic_count: topics.length,
    status: "not_started",
    completed_topics: 0,
    topics,
  } as unknown as CourseDetail;
}

/** Build hook args around one selected topic with the status under test. */
function makeArgs(overrides: Partial<UseCourseReaderArgs> = {}): UseCourseReaderArgs {
  const topic = makeTopic("t1", "not_started");
  return {
    courseId: COURSE_ID,
    view: "learn",
    setView: vi.fn(),
    setSelectedTopicId: vi.fn(),
    detail: makeDetail([topic]),
    notesMap: {},
    selectedTopic: topic,
    selectedPrev: null,
    selectedNext: null,
    selectedNote: null,
    topicQuizCount: 0,
    showQuickSetup: false,
    setError: vi.fn(),
    reloadCourse: vi.fn().mockResolvedValue(undefined),
    fallbackPrompt: null,
    ...overrides,
  };
}

/** Provide the router context required by useNavigate inside the hook. */
function Wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={[`/courses/${COURSE_ID}`]}>{children}</MemoryRouter>;
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.mocked(api.getBookmarks).mockResolvedValue({ bookmarks: [] });
  vi.mocked(api.markTopicViewed).mockResolvedValue({ ok: true, topic_id: "t1" });
});

describe("useCourseReader topic views", () => {
  it("records a not_started topic once, then reloads course detail", async () => {
    const args = makeArgs();
    const { rerender } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: args,
    });

    await waitFor(() => {
      expect(api.markTopicViewed).toHaveBeenCalledWith(COURSE_ID, "t1");
    });
    await waitFor(() => {
      expect(args.reloadCourse).toHaveBeenCalledTimes(1);
    });

    // A detail refresh yielding a fresh still-unmarked topic object must not POST again.
    rerender({
      ...args,
      detail: makeDetail([makeTopic("t1", "not_started")]),
      selectedTopic: makeTopic("t1", "not_started"),
    });
    expect(api.markTopicViewed).toHaveBeenCalledTimes(1);
  });

  it("refreshes last-viewed for revisited topics but skips non-Learn tabs", async () => {
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({
        selectedTopic: makeTopic("t2", "started"),
        detail: makeDetail([makeTopic("t2", "started")]),
      }),
    });
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({
        selectedTopic: makeTopic("t3", "complete"),
        detail: makeDetail([makeTopic("t3", "complete")]),
      }),
    });
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({ view: "materials" }),
    });

    await waitFor(() => {
      expect(api.getBookmarks).toHaveBeenCalled();
    });
    expect(api.markTopicViewed).toHaveBeenCalledWith(COURSE_ID, "t2");
    expect(api.markTopicViewed).toHaveBeenCalledWith(COURSE_ID, "t3");
    expect(api.markTopicViewed).not.toHaveBeenCalledWith(COURSE_ID, "t1");
  });

  it("refreshes last-viewed again after leaving Learn and returning to the same topic", async () => {
    const args = makeArgs();
    const { rerender } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: args,
    });
    await waitFor(() => {
      expect(api.markTopicViewed).toHaveBeenCalledTimes(1);
    });

    rerender({ ...args, view: "practice" });
    rerender({ ...args, view: "learn" });
    await waitFor(() => {
      expect(api.markTopicViewed).toHaveBeenCalledTimes(2);
    });
  });

  it("does not reload detail when the view POST fails and retries on refresh", async () => {
    vi.mocked(api.markTopicViewed).mockRejectedValueOnce(new Error("offline"));
    const first = makeArgs();
    const { rerender } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: first,
    });

    await waitFor(() => {
      expect(api.markTopicViewed).toHaveBeenCalledTimes(1);
    });
    expect(first.reloadCourse).not.toHaveBeenCalled();
    expect(first.setError).not.toHaveBeenCalled();

    vi.mocked(api.markTopicViewed).mockResolvedValueOnce({ ok: true, topic_id: "t1" });
    rerender({
      ...first,
      detail: makeDetail([makeTopic("t1", "not_started")]),
      selectedTopic: makeTopic("t1", "not_started"),
    });
    await waitFor(() => {
      expect(api.markTopicViewed).toHaveBeenCalledTimes(2);
      expect(first.reloadCourse).toHaveBeenCalledTimes(1);
    });
  });
});

describe("useCourseReader reading-position scroll fallback", () => {
  it("does not force scroll-to-top when the selected topic has a saved position", () => {
    window.localStorage.setItem(
      `cg-scroll:${COURSE_ID}`,
      JSON.stringify({ t1: 0.45 }),
    );
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs(),
    });
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it("scrolls to the top for topics without a saved position", () => {
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs(),
    });
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });
});

describe("useCourseReader topic quiz launch", () => {
  it("always passes explicit single-topic scope and caps the count at 100", async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      session_id: "session-1",
      seed: 1,
      question_ids: [],
    });
    const args = makeArgs({ topicQuizCount: 150 });
    const { result } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: args,
    });
    await act(async () => {
      await result.current.onQuizTopic();
    });
    expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
      topicIds: ["t1"],
      count: 100,
    });
    expect(args.setError).not.toHaveBeenCalledWith(expect.any(String));
  });

  it("keeps the explicit topic id for a single-topic course and passes smaller counts verbatim", async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      session_id: "session-2",
      seed: 2,
      question_ids: [],
    });
    const { result } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({ topicQuizCount: 3 }),
    });
    await act(async () => {
      await result.current.onQuizTopic();
    });
    expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
      topicIds: ["t1"],
      count: 3,
    });
  });

  it("omits count when no topic questions are known but still scopes the session", async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      session_id: "session-3",
      seed: 3,
      question_ids: [],
    });
    const { result } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({ topicQuizCount: 0 }),
    });
    await act(async () => {
      await result.current.onQuizTopic();
    });
    expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, { topicIds: ["t1"] });
  });
});

describe("useCourseReader reading state only on Learn", () => {
  it("does not record last visited or scroll on Practice/Materials", () => {
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    const practice = makeArgs({ view: "practice" });
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: practice,
    });
    expect(readLastVisited(COURSE_ID)).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();

    const materials = makeArgs({ view: "materials" });
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: materials,
    });
    expect(readLastVisited(COURSE_ID)).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("records last visited and scrolls when Learn is actually showing", () => {
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs(),
    });
    expect(readLastVisited(COURSE_ID)?.topicId).toBe("t1");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("does not update reading state from the Quick Setup landing", () => {
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({ showQuickSetup: true }),
    });
    expect(readLastVisited(COURSE_ID)).toBeNull();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(api.markTopicViewed).not.toHaveBeenCalled();
  });
});

describe("useCourseReader sources jump", () => {
  it("opens the single references panel, triggers lazy loading, and scrolls it into view", () => {
    const panel = document.createElement("details");
    panel.id = "topic-sources";
    document.body.appendChild(panel);
    const scrollIntoView = vi.fn();
    panel.scrollIntoView = scrollIntoView;
    const toggle = vi.fn();
    panel.addEventListener("toggle", toggle);

    const { result } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs(),
    });
    result.current.jumpToSources();

    expect(panel.open).toBe(true);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    panel.remove();
  });
});

describe("useCourseReader topic filter", () => {
  it("matches topic search against ordered block text", () => {
    const topic = makeTopic("t1", "not_started");
    const { result } = renderHook((props: UseCourseReaderArgs) => useCourseReader(props), {
      wrapper: Wrapper,
      initialProps: makeArgs({
        detail: makeDetail([topic]),
        notesMap: {
          t1: {
            topic_id: "t1",
            summary: "Summary",
            sections: [
              {
                heading: "Heading",
                body: "",
                blocks: [
                  { type: "paragraph", text: "Unique block phrase alpha" },
                  { type: "self_check", question: "Self-check beta", answer: "Gamma answer" },
                ],
              },
            ],
            examples: [],
            key_points: [],
            diagram: null,
            prompt_version: "v3",
          },
        },
      }),
    });
    act(() => result.current.setTopicQuery("alpha"));
    expect(result.current.filteredTopics.map((item) => item.id)).toEqual(["t1"]);
    act(() => result.current.setTopicQuery("gamma answer"));
    expect(result.current.filteredTopics.map((item) => item.id)).toEqual(["t1"]);
    act(() => result.current.setTopicQuery("missing needle"));
    expect(result.current.filteredTopics).toEqual([]);
  });
});
