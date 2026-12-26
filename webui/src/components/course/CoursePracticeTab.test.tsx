/* Behavior tests for the unified Practice tab: active draft first, compact
 * builder, count adjustment, weak-topic auto-selection, Select all vs Select
 * shown, timer/instant options, and lazy missed-question loading. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type {
  CourseDetail,
  CourseProgress,
  Flashcard,
  FlashcardsPayload,
  MistakesPayload,
} from "../../types";
import { CoursePracticeTab } from "./CoursePracticeTab";

vi.mock("../../api", () => ({
  api: {
    getProgress: vi.fn(),
    getMistakes: vi.fn(),
    createSession: vi.fn(),
    getCourse: vi.fn(),
    getFlashcards: vi.fn(),
    rateFlashcard: vi.fn(),
  },
}));

const COURSE_ID = "c1";

const PROGRESS: CourseProgress = {
  course_id: COURSE_ID,
  status: "started",
  completed_topics: 1,
  topic_count: 2,
  next_topic_id: "t2",
  question_count: 9,
  questions_mastered: 4,
  questions_seen: 6,
  questions_missed: 2,
  mastery_pct: 44,
  read_topics: 1,
  mastered_topics: 1,
  reading_pct: 50,
  coverage_pct: 67,
  accuracy_pct: 67,
  weak_topic_count: 1,
  full_quiz_best_score: 90,
  full_quiz_latest_score: 80,
  full_quiz_count: 1,
  mixed_sample_best_score: null,
  mixed_sample_latest_score: null,
  mixed_sample_avg_score: null,
  mixed_sample_count: 0,
  sessions_submitted: 2,
  has_draft_session: true,
  last_studied_at: "2026-12-23T10:00:00Z",
  remaining_read_minutes: 12,
  best_score: 90,
  topics: [
    {
      id: "t1",
      title: "Algebra",
      status: "complete",
      reading_status: "read",
      accuracy: 100,
      coverage_pct: 100,
      answered: 4,
      total: 4,
      mastered: 4,
      missed: 0,
      wrong_count: 0,
      topic_quiz_best_score: 100,
      topic_quiz_latest_score: 100,
      topic_quiz_count: 1,
      manually_completed: true,
      read: true,
      completed_at: "2026-12-20T10:00:00Z",
      first_viewed_at: null,
      last_viewed_at: null,
      last_practiced_at: null,
      weak: false,
    },
    {
      id: "t2",
      title: "Geometry",
      status: "started",
      reading_status: "reading",
      accuracy: 40,
      coverage_pct: 80,
      answered: 5,
      total: 5,
      mastered: 2,
      missed: 3,
      wrong_count: 3,
      topic_quiz_best_score: 50,
      topic_quiz_latest_score: 50,
      topic_quiz_count: 1,
      manually_completed: false,
      read: false,
      completed_at: null,
      first_viewed_at: null,
      last_viewed_at: null,
      last_practiced_at: null,
      weak: true,
    },
  ],
  sessions: [
    {
      id: "s-draft",
      created_at: "2026-12-24T10:00:00Z",
      submitted_at: null,
      submitted: false,
      answered: 1,
      total: 10,
      score: null,
      has_draft: true,
      scope_kind: "single_topic",
      scope_label: "Topic: Algebra",
      topic_ids: ["t1"],
      mode: "instant",
    },
  ],
};

const MISTAKES: MistakesPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  count: 1,
  questions: [
    {
      id: "q1",
      course_id: COURSE_ID,
      topic_id: "t2",
      origin: "video",
      type: "mcq",
      prompt: "What is the area of a triangle?",
      options: ["base × height", "½ × base × height"],
      answer: "½ × base × height",
      explanation: "Half the parallelogram.",
      difficulty: 2,
      topic_title: "Geometry",
      times_seen: 3,
      wrong_count: 2,
    },
  ],
};

/** Minimal course detail payload needed by the embedded flashcards deck. */
const COURSE_DETAIL = {
  course: { id: COURSE_ID, title: "Test Course" },
} as unknown as CourseDetail;

/** Build one deterministic flashcard for embedded deck scope tests. */
function makeCard(id: string, topicId: string, topicTitle: string): Flashcard {
  return {
    id,
    front: `Front ${topicTitle}`,
    back: `Back ${topicTitle}`,
    topic_id: topicId,
    topic_title: topicTitle,
    source: "note",
    state: {
      ease_factor: 2.5,
      interval_days: 0,
      repetitions: 0,
      next_review_at: null,
      last_rating: null,
    },
    due: true,
  };
}

const FLASHCARDS: FlashcardsPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  cards: [
    makeCard("fc-t1", "t1", "Algebra"),
    makeCard("fc-t2", "t2", "Geometry"),
  ],
  count: 2,
  due_count: 0,
};

/** Second course used to verify course switches reset builder preferences. */
const PROGRESS_B: CourseProgress = {
  ...PROGRESS,
  course_id: "c2",
  topics: [
    { ...PROGRESS.topics[0], id: "t3", title: "Calculus" },
    { ...PROGRESS.topics[1], id: "t4", title: "Probability" },
  ],
  sessions: [],
};

function tabTree(courseId: string, initialEntry = `/courses/${courseId}?tab=practice`) {
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/courses/:courseId"
          element={<CoursePracticeTab courseId={courseId} />}
        />
        <Route path="/sessions/:id" element={<p>Session page</p>} />
      </Routes>
    </MemoryRouter>
  );
}

function renderTab(initialEntry = `/courses/${COURSE_ID}?tab=practice`) {
  return render(tabTree(COURSE_ID, initialEntry));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getProgress).mockResolvedValue(PROGRESS);
  vi.mocked(api.getMistakes).mockResolvedValue(MISTAKES);
  vi.mocked(api.createSession).mockResolvedValue({
    session_id: "sess-new",
    seed: 1,
    question_ids: ["q1"],
    timer_expires_at: null,
  });
  vi.mocked(api.getCourse).mockResolvedValue(COURSE_DETAIL);
  vi.mocked(api.getFlashcards).mockResolvedValue(FLASHCARDS);
  vi.mocked(api.rateFlashcard).mockResolvedValue({ card_id: "fc-t1", rating: 2 });
});

describe("CoursePracticeTab", () => {
  it("shows the active draft above the builder and starts with the adjusted question count", async () => {
    renderTab();
    expect(await screen.findByText(/Saved quiz · 1 of 10 answered/)).toBeInTheDocument();
    const savedSection = screen.getByRole("region", { name: "Saved quiz" });
    const resume = within(savedSection).getByRole("link", { name: /Resume/ });
    expect(resume).toHaveAttribute("href", "/sessions/s-draft");
    // Two topics share 9 questions, so requesting 10 says Start 9 questions.
    expect(screen.getByRole("button", { name: "Start 9 questions" })).toBeEnabled();
    fireEvent.click(screen.getByRole("tab", { name: /Custom/ }));
    fireEvent.change(screen.getByLabelText("Custom question count"), {
      target: { value: "3" },
    });
    expect(screen.getByRole("button", { name: "Start 3 questions" })).toBeInTheDocument();
  });

  it("applies Weak topics selection and sends timer/instant settings to session creation", async () => {
    renderTab(`/courses/${COURSE_ID}?tab=practice&weak=1`);
    expect(await screen.findByText(/Selected 1 weak topic/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Instant feedback/));
    fireEvent.click(screen.getByLabelText(/Timer/));
    fireEvent.click(screen.getByRole("button", { name: "Start 5 questions" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
        mode: "all",
        topicIds: ["t2"],
        count: 5,
        timerSeconds: 300,
      }),
    );
  });

  it("distinguishes Select all from Select shown after searching topics", async () => {
    renderTab();
    await screen.findByText(/Saved quiz ·/);
    fireEvent.click(screen.getByText("Topics"));
    const search = screen.getByLabelText("Search topics");
    fireEvent.change(search, { target: { value: "Geometry" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Select shown" }));
    expect(screen.getByText("1 of 2 selected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText("All 2 selected")).toBeInTheDocument();
  });

  it("offers a recovery action for a zero-question pool and loads missed questions on demand", async () => {
    vi.mocked(api.getProgress).mockResolvedValue({
      ...PROGRESS,
      topics: [PROGRESS.topics[0]],
    });
    renderTab();
    await screen.findByText(/Saved quiz ·/);
    fireEvent.click(screen.getByText("Missed"));
    expect(await screen.findByText(/No questions in this pool/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch to All questions" }));
    fireEvent.click(screen.getByText("Missed questions"));
    expect(api.getMistakes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Load missed questions" }));
    expect(await screen.findByText(/What is the area of a triangle\?/)).toBeInTheDocument();
    expect(screen.getByText("Missed 2×")).toBeInTheDocument();
  });

  it("shows reading time left and last studied in collapsed Progress details", async () => {
    renderTab();
    await screen.findByText(/Saved quiz ·/);
    fireEvent.click(screen.getByText("Progress"));
    expect(screen.getByText("1 of 2 topics read")).toBeInTheDocument();
    expect(screen.getByText("12 min reading left")).toBeInTheDocument();
    expect(screen.getByText(/Last studied:/)).toBeInTheDocument();
  });

  it("clears missed questions on Refresh so they can be loaded again", async () => {
    renderTab();
    await screen.findByText(/Saved quiz ·/);
    fireEvent.click(screen.getByText("Missed questions"));
    fireEvent.click(screen.getByRole("button", { name: "Load missed questions" }));
    expect(await screen.findByText(/What is the area of a triangle\?/)).toBeInTheDocument();
    expect(api.getMistakes).toHaveBeenCalledTimes(1);

    vi.mocked(api.getMistakes).mockResolvedValueOnce({
      ...MISTAKES,
      count: 0,
      questions: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: "Load missed questions" })).toBeEnabled();
    expect(screen.queryByText(/What is the area of a triangle\?/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Load missed questions" }));
    await waitFor(() => expect(api.getMistakes).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No missed questions right now.")).toBeInTheDocument();
  });

  it("offers a recovery action when the All pool has zero selected questions", async () => {
    renderTab();
    await screen.findByText(/Saved quiz ·/);
    fireEvent.click(screen.getByText("Topics"));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(await screen.findByText(/No questions in this pool/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Select all topics" }));
    expect(screen.getByText("All 2 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start 9 questions" })).toBeEnabled();
  });

  it("ignores reader ?topic in the quiz builder while keeping weak=1 selection", async () => {
    renderTab(`/courses/${COURSE_ID}?tab=practice&topic=t2`);
    await screen.findByText(/Saved quiz ·/);
    expect(screen.getByText("All 2 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start 9 questions" })).toBeInTheDocument();
  });

  it("resets builder preferences when the course changes", async () => {
    window.localStorage.setItem(
      `cg-practice:${COURSE_ID}`,
      JSON.stringify({
        mode: "missed",
        size: 20,
        topicIds: ["t2"],
        feedback: "instant",
        timed: true,
      }),
    );
    vi.mocked(api.getProgress).mockImplementation((courseId) =>
      Promise.resolve(courseId === COURSE_ID ? PROGRESS : PROGRESS_B),
    );
    const view = renderTab();
    await screen.findByText(/Saved quiz ·/);
    expect(screen.getByText("1 of 2 selected")).toBeInTheDocument();
    expect(screen.getByLabelText(/Instant feedback/)).toBeChecked();
    expect(screen.getByLabelText(/Timer/)).toBeChecked();

    view.rerender(tabTree("c2", "/courses/c2?tab=practice"));
    expect(await screen.findByText("All 2 selected")).toBeInTheDocument();
    expect(screen.getByLabelText(/Instant feedback/)).not.toBeChecked();
    expect(screen.getByLabelText(/Timer/)).not.toBeChecked();
    expect(screen.queryByText(/Saved quiz ·/)).not.toBeInTheDocument();
    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem("cg-practice:c2") ?? "null",
      ) as Record<string, unknown> | null;
      expect(stored).toEqual({
        mode: "all",
        size: 10,
        topicIds: ["t3", "t4"],
        feedback: "exam",
        timed: false,
      });
    });
  });

  it("seeds embedded flashcards only from an area=flashcards topic link and preserves the chosen topic across toggles", async () => {
    renderTab(`/courses/${COURSE_ID}?tab=practice&area=flashcards&topic=t2`);
    expect(await screen.findByText("Front Geometry")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue("t2");

    fireEvent.change(screen.getByLabelText("Filter by topic"), {
      target: { value: "t1" },
    });
    expect(await screen.findByText("Front Algebra")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Quiz" }));
    expect(await screen.findByText(/Saved quiz ·/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Flashcards" }));
    expect(await screen.findByText("Front Algebra")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue("t1");
  });

  it("does not leak the reader topic into ordinary Practice or its embedded flashcards", async () => {
    renderTab(`/courses/${COURSE_ID}?tab=practice&topic=t2`);
    await screen.findByText(/Saved quiz ·/);
    expect(screen.getByText("All 2 selected")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Flashcards" }));
    expect(await screen.findByText("Front Algebra")).toBeInTheDocument();
    expect(screen.getByText("Card 1 of 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by topic")).toHaveValue("all");
  });
});
