/* Behavior tests for useCourseData: full refresh, notes error/retry
 * preservation, tab URL normalization, and throttled live notes while a build
 * writes notes. Uses mocked api + event stream modules and MemoryRouter. */

import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type {
  BuildProgress,
  CourseDetail,
  Note,
  NotesPayload,
  TopicSummary,
} from "../../types";
import { recordLastVisited } from "../../courseTheme";
import { TOPIC_READ_EVENT, topicReadChange } from "./readingPosition";
import { applyOptimisticTopicRead, useCourseData } from "./useCourseData";

vi.mock("../../api", () => ({
  api: {
    getCourse: vi.fn(),
    getNotes: vi.fn(),
    getQuiz: vi.fn(),
  },
}));

vi.mock("../../hooks/useEventStream", () => ({
  useEventStream: vi.fn(() => ({ status: "connected" })),
}));

// Avoid loading the full note renderer (markdown/mermaid) for a reading-time helper.
vi.mock("../NoteBody", () => ({
  noteReadingMinutes: vi.fn(() => 1),
}));

const COURSE_ID = "c1";

/** Topic summary plus the per-topic quiz history fields under test. */
type TestTopic = TopicSummary & {
  topic_quiz_latest_correct: number | null;
  topic_quiz_latest_total: number | null;
  topic_quiz_best_correct: number | null;
  topic_quiz_best_total: number | null;
};

/** Build a topic summary with explicit has_note/status. */
function makeTopic(id: string, hasNote = false, overrides: Partial<TestTopic> = {}): TestTopic {
  return {
    id,
    title: `Topic ${id}`,
    summary: "Summary",
    position: 0,
    subtopics: 1,
    has_note: hasNote,
    status: "not_started",
    accuracy: null,
    answered: 0,
    total: 2,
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
    ...overrides,
  };
}

/** Build one note payload entry. */
function makeNote(topicId: string, summary = "Initial note"): Note {
  return {
    topic_id: topicId,
    summary,
    sections: [{ heading: "Intro", body: "Body text" }],
    examples: [],
    key_points: [],
    diagram: null,
    prompt_version: "v1",
  };
}

/** Build a running build snapshot focused on the notes stage. */
function makeProgress(overrides: Partial<BuildProgress> = {}): BuildProgress {
  return {
    course_id: COURSE_ID,
    course_title: "Test Course",
    model: "openai/gpt-5",
    mode: "build",
    status: "running",
    percent: 30,
    message: "Writing notes",
    error: null,
    steps: [
      {
        key: "notes",
        label: "Writing notes",
        done: 0,
        total: 2,
        percent: 0,
        state: "running",
        message: "",
      },
    ],
    started_at: "2026-12-24T10:00:00Z",
    updated_at: "2026-12-24T10:00:05Z",
    finished_at: null,
    cancel_requested: false,
    ...overrides,
  };
}

/** Build a full course detail payload with targeted overrides. */
function makeDetail(overrides: Partial<CourseDetail> = {}): CourseDetail {
  const topics = overrides.topics ?? [makeTopic("t1")];
  return {
    course: { id: COURSE_ID, title: "Test Course" },
    sources: [],
    building: false,
    topic_count: topics.length,
    status: "not_started",
    completed_topics: 0,
    question_count: 2,
    questions_mastered: 0,
    questions_seen: 0,
    questions_missed: 0,
    mastery_pct: null,
    read_topics: 0,
    mastered_topics: 0,
    reading_pct: 0,
    coverage_pct: null,
    accuracy_pct: null,
    weak_topic_count: 0,
    full_quiz_best_score: null,
    full_quiz_latest_score: null,
    full_quiz_count: 0,
    mixed_sample_best_score: null,
    mixed_sample_latest_score: null,
    mixed_sample_avg_score: null,
    mixed_sample_count: 0,
    sessions_submitted: 0,
    has_draft_session: false,
    last_studied_at: null,
    last_studied_topic_id: null,
    last_studied_topic_title: null,
    unassigned_questions: { total: 0, answered: 0, missed: 0 },
    remaining_read_minutes: 0,
    best_score: null,
    generation: {
      prompt_version: "v1",
      notes_total: 0,
      notes_current: 0,
      notes_outdated: 0,
      questions_total: 0,
      questions_current: 0,
      questions_outdated: 0,
      sources_total: 0,
      sources_processed: 0,
      sources_failed: 0,
      sources_outdated: 0,
      manual_notes: 0,
      needs_rebuild: false,
    },
    build_progress: null,
    topics,
    visual_enabled: false,
    visual_timing: "during",
    visual_height: 480,
    playlist_batches: [],
    favorite: false,
    pinned: false,
    archived: false,
    folder: null,
    cover_color: null,
    ...overrides,
  };
}

/** Build a notes payload with the supplied map. */
function notesPayload(notes: Record<string, Note>): NotesPayload {
  return {
    course: { id: COURSE_ID, title: "Test Course" },
    topics: [],
    notes,
    sources: [],
  };
}

/** Provide router context with :courseId for useParams/useSearchParams. */
function makeWrapper(initialEntry: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/courses/:courseId" element={<>{children}</>} />
        </Routes>
      </MemoryRouter>
    );
  };
}

beforeEach(() => {
  vi.mocked(api.getCourse).mockResolvedValue(makeDetail());
  vi.mocked(api.getNotes).mockResolvedValue(notesPayload({ t1: makeNote("t1") }));
});

describe("useCourseData", () => {
  it("loads detail and notes on the Learn view without fetching the quiz payload", async () => {
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });

    await waitFor(() => {
      expect(result.current.detail?.course.title).toBe("Test Course");
    });
    await waitFor(() => {
      expect(result.current.notesLoaded).toBe(true);
      expect(result.current.notesLoading).toBe(false);
    });
    expect(result.current.notesMap.t1.summary).toBe("Initial note");
    expect(result.current.notesError).toBeNull();
    expect(result.current.topicQuizCount).toBe(2);
    expect(api.getQuiz).not.toHaveBeenCalled();
    expect(result.current.view).toBe("learn");
  });

  it("reopens the last read topic unless the URL names one", async () => {
    const topics = [makeTopic("t1"), makeTopic("t2"), makeTopic("t3")];
    vi.mocked(api.getCourse).mockResolvedValue(makeDetail({ topics, topic_count: 3 }));
    recordLastVisited(COURSE_ID, { topicId: "t3", topicTitle: "Topic t3" });
    try {
      const plain = renderHook(() => useCourseData(), {
        wrapper: makeWrapper(`/courses/${COURSE_ID}`),
      });
      await waitFor(() => expect(plain.result.current.selectedTopic?.id).toBe("t3"));

      const linked = renderHook(() => useCourseData(), {
        wrapper: makeWrapper(`/courses/${COURSE_ID}?topic=t2`),
      });
      await waitFor(() => expect(linked.result.current.selectedTopic?.id).toBe("t2"));
    } finally {
      window.localStorage.clear();
    }
  });

  it("keeps previous notes when a refresh fails and clears the error on retry", async () => {
    vi.mocked(api.getNotes)
      .mockResolvedValueOnce(notesPayload({ t1: makeNote("t1", "First") }))
      .mockRejectedValueOnce(new Error("notes offline"))
      .mockResolvedValueOnce(notesPayload({ t1: makeNote("t1", "Recovered") }));
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });
    await waitFor(() => {
      expect(result.current.notesMap.t1?.summary).toBe("First");
    });

    await act(async () => {
      await result.current.loadNotes();
    });
    expect(result.current.notesError).toBe("notes offline");
    expect(result.current.notesLoaded).toBe(true);
    // Stale/previous notes stay selected despite the error.
    expect(result.current.notesMap.t1?.summary).toBe("First");
    expect(result.current.selectedNote?.summary).toBe("First");

    await act(async () => {
      await result.current.retryNotes();
    });
    await waitFor(() => {
      expect(result.current.notesError).toBeNull();
    });
    expect(result.current.notesMap.t1?.summary).toBe("Recovered");
  });

  it("refreshes detail and notes together from onRefresh", async () => {
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });
    await waitFor(() => {
      expect(result.current.detail).not.toBeNull();
      expect(result.current.notesLoaded).toBe(true);
    });

    vi.mocked(api.getCourse).mockClear();
    vi.mocked(api.getNotes).mockClear();
    vi.mocked(api.getQuiz).mockClear();
    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({ course: { id: COURSE_ID, title: "Renamed Course" } }),
    );

    await act(async () => {
      await result.current.onRefresh();
    });

    expect(api.getCourse).toHaveBeenCalledTimes(1);
    expect(api.getNotes).toHaveBeenCalledTimes(1);
    expect(api.getQuiz).not.toHaveBeenCalled();
    expect(result.current.detail?.course.title).toBe("Renamed Course");
    expect(result.current.refreshing).toBe(false);
  });

  it("normalizes legacy ?tab=settings to materials and writes canonical tabs", async () => {
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}?tab=settings`),
    });
    await waitFor(() => {
      expect(result.current.tabParam).toBe("materials");
      expect(result.current.view).toBe("materials");
    });

    act(() => result.current.setView("materials"));
    await waitFor(() => {
      expect(result.current.tabParam).toBe("materials");
      expect(result.current.view).toBe("materials");
    });

    act(() => result.current.setView("learn"));
    await waitFor(() => {
      expect(result.current.tabParam).toBeNull();
      expect(result.current.view).toBe("learn");
    });
  });

  it("preserves an explicit ?tab=learn when Learn is clicked again", async () => {
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}?tab=learn`),
    });
    await waitFor(() => {
      expect(result.current.tabParam).toBe("learn");
    });
    act(() => result.current.setView("learn"));
    await waitFor(() => {
      expect(result.current.tabParam).toBe("learn");
    });
  });

  it("refreshes notes live while building, throttled to ~2s", async () => {
    const pendingDetail = makeDetail({
      building: true,
      build_progress: makeProgress({
        message: "Starting build",
        steps: [
          {
            key: "notes",
            label: "Writing notes",
            done: 0,
            total: 2,
            percent: 0,
            state: "pending",
            message: "",
          },
        ],
      }),
      topics: [makeTopic("t1", false)],
    });
    vi.mocked(api.getCourse).mockResolvedValue(pendingDetail);
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });
    await waitFor(() => {
      expect(result.current.detail?.building).toBe(true);
      expect(result.current.notesLoaded).toBe(true);
    });
    // Let the initial notes request settle before counting live refreshes.
    await waitFor(() => {
      expect(result.current.notesLoading).toBe(false);
    });
    vi.mocked(api.getNotes).mockClear();

    // Progress reaches the notes stage -> one immediate live refresh.
    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({
        building: true,
        build_progress: makeProgress({
          steps: [
            {
              key: "notes",
              label: "Writing notes",
              done: 1,
              total: 2,
              percent: 50,
              state: "running",
              message: "",
            },
          ],
        }),
        topics: [makeTopic("t1", true)],
      }),
    );
    await act(async () => {
      await result.current.load();
    });
    await waitFor(() => {
      expect(api.getNotes).toHaveBeenCalledTimes(1);
    });

    // A second notes tick inside the 2s window is deferred (not lost).
    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({
        building: true,
        build_progress: makeProgress({
          steps: [
            {
              key: "notes",
              label: "Writing notes",
              done: 2,
              total: 2,
              percent: 100,
              state: "complete",
              message: "",
            },
          ],
        }),
        topics: [makeTopic("t1", true), makeTopic("t2", true)],
      }),
    );
    await act(async () => {
      await result.current.load();
    });
    expect(api.getNotes).toHaveBeenCalledTimes(1);
    await waitFor(
      () => {
        expect(api.getNotes).toHaveBeenCalledTimes(2);
      },
      { timeout: 3000 },
    );
  });

  it("does not live-refresh notes while a build runs on a non-Learn tab", async () => {
    const buildingDetail = makeDetail({
      building: true,
      build_progress: makeProgress({
        steps: [
          {
            key: "notes",
            label: "Writing notes",
            done: 1,
            total: 2,
            percent: 50,
            state: "running",
            message: "",
          },
        ],
      }),
      topics: [makeTopic("t1", true)],
    });
    vi.mocked(api.getCourse).mockResolvedValue(buildingDetail);
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}?tab=practice`),
    });
    await waitFor(() => expect(result.current.detail?.building).toBe(true));
    await waitFor(() => expect(result.current.view).toBe("practice"));
    expect(api.getNotes).not.toHaveBeenCalled();

    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({
        building: true,
        build_progress: makeProgress({
          steps: [
            {
              key: "notes",
              label: "Writing notes",
              done: 2,
              total: 2,
              percent: 100,
              state: "complete",
              message: "",
            },
          ],
        }),
        topics: [makeTopic("t1", true), makeTopic("t2", true)],
      }),
    );
    await act(async () => {
      await result.current.load();
    });
    await waitFor(() =>
      expect(result.current.detail?.topics).toHaveLength(2),
    );
    expect(api.getNotes).not.toHaveBeenCalled();
  });

  it("optimistically applies and rolls back topic read changes on Learn only", async () => {
    const topics = [
      makeTopic("t1", false, { read: false, reading_status: "not_started" }),
      makeTopic("t2", false, { read: false, reading_status: "not_started" }),
    ];
    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({ topics, topic_count: 2, read_topics: 0, reading_pct: 0 }),
    );

    const updated = applyOptimisticTopicRead(makeDetail({ topics, topic_count: 2 }), {
      topicId: "t1",
      read: true,
    });
    expect(updated?.topics[0].read).toBe(true);
    expect(updated?.topics[0].manually_completed).toBe(true);
    expect(updated?.topics[0].reading_status).toBe("read");
    expect(updated?.read_topics).toBe(1);
    expect(updated?.completed_topics).toBe(1);
    expect(updated?.reading_pct).toBe(50);

    const rolledBack = applyOptimisticTopicRead(updated, { topicId: "t1", read: false });
    expect(rolledBack?.topics[0].read).toBe(false);
    expect(rolledBack?.read_topics).toBe(0);
    expect(rolledBack?.reading_pct).toBe(0);
    // Unknown topics and no-op updates keep the original reference.
    expect(applyOptimisticTopicRead(updated, { topicId: "missing", read: true })).toBe(updated);
    expect(applyOptimisticTopicRead(updated, { topicId: "t1", read: true })).toBe(updated);

    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });
    await waitFor(() => expect(result.current.detail?.read_topics).toBe(0));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(TOPIC_READ_EVENT, { detail: topicReadChange("t1", true) }),
      );
    });
    await waitFor(() => {
      expect(result.current.detail?.topics[0].read).toBe(true);
      expect(result.current.detail?.read_topics).toBe(1);
      expect(result.current.detail?.reading_pct).toBe(50);
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(TOPIC_READ_EVENT, { detail: topicReadChange("t1", false) }),
      );
    });
    await waitFor(() => {
      expect(result.current.detail?.topics[0].read).toBe(false);
      expect(result.current.detail?.read_topics).toBe(0);
      expect(result.current.detail?.reading_pct).toBe(0);
    });
  });

  it("ignores topic read events while Practice is showing", async () => {
    const topics = [makeTopic("t1"), makeTopic("t2")];
    vi.mocked(api.getCourse).mockResolvedValue(makeDetail({ topics, topic_count: 2 }));
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}?tab=practice`),
    });
    await waitFor(() => expect(result.current.detail).not.toBeNull());
    await waitFor(() => expect(result.current.view).toBe("practice"));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(TOPIC_READ_EVENT, { detail: topicReadChange("t1", true) }),
      );
    });
    expect(result.current.detail?.topics[0].read).toBe(false);
    expect(result.current.detail?.read_topics).toBe(0);
  });

  it("cancels live notes refreshes after leaving Learn", async () => {
    const buildingDetail = makeDetail({
      building: true,
      build_progress: makeProgress({
        steps: [
          {
            key: "notes",
            label: "Writing notes",
            done: 1,
            total: 2,
            percent: 50,
            state: "running",
            message: "",
          },
        ],
      }),
      topics: [makeTopic("t1", true)],
    });
    vi.mocked(api.getCourse).mockResolvedValue(buildingDetail);
    const { result } = renderHook(() => useCourseData(), {
      wrapper: makeWrapper(`/courses/${COURSE_ID}`),
    });
    await waitFor(() => expect(result.current.detail?.building).toBe(true));
    await waitFor(() => expect(result.current.notesLoaded).toBe(true));
    await waitFor(() => expect(result.current.notesLoading).toBe(false));
    vi.mocked(api.getNotes).mockClear();

    act(() => result.current.setView("practice"));
    await waitFor(() => expect(result.current.view).toBe("practice"));

    vi.mocked(api.getCourse).mockResolvedValue(
      makeDetail({
        building: true,
        build_progress: makeProgress({
          steps: [
            {
              key: "notes",
              label: "Writing notes",
              done: 2,
              total: 2,
              percent: 100,
              state: "complete",
              message: "",
            },
          ],
        }),
        topics: [makeTopic("t1", true), makeTopic("t2", true)],
      }),
    );
    await act(async () => {
      await result.current.load();
    });
    await waitFor(() => expect(result.current.detail?.topics).toHaveLength(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(api.getNotes).not.toHaveBeenCalled();
  });
});
