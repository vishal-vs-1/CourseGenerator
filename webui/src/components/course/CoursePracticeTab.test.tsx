/* Behavior tests for CoursePracticeTab: stats, recent attempts, mistake
 * notebook, empty states, and error recovery with a mocked api module. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { CourseProgress, MistakesPayload } from "../../types";
import { CoursePracticeTab } from "./CoursePracticeTab";

vi.mock("../../api", () => ({
  api: {
    getProgress: vi.fn(),
    getMistakes: vi.fn(),
  },
}));

const COURSE_ID = "c1";

const PROGRESS: CourseProgress = {
  course_id: COURSE_ID,
  status: "started",
  completed_topics: 1,
  topic_count: 2,
  next_topic_id: "t2",
  question_count: 10,
  questions_mastered: 6,
  questions_seen: 8,
  questions_missed: 2,
  mastery_pct: 60,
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
  best_score: 100,
  topics: [
    {
      id: "t1",
      title: "Algebra",
      status: "complete",
      accuracy: 100,
      answered: 4,
      total: 4,
      mastered: 4,
      missed: 0,
      topic_quiz_best_score: 100,
      topic_quiz_latest_score: 100,
      topic_quiz_count: 1,
      manually_completed: false,
    },
    {
      id: "t2",
      title: "Geometry",
      status: "started",
      accuracy: 50,
      answered: 2,
      total: 4,
      mastered: 1,
      missed: 2,
      topic_quiz_best_score: 50,
      topic_quiz_latest_score: 50,
      topic_quiz_count: 1,
      manually_completed: false,
    },
  ],
  sessions: [
    {
      id: "s-old",
      created_at: "2026-12-20T10:00:00Z",
      submitted_at: "2026-12-20T10:10:00Z",
      submitted: true,
      answered: 10,
      total: 10,
      score: 70,
      has_draft: false,
      scope_kind: "mixed_sample",
      scope_label: "10-question practice",
      topic_ids: [],
      mode: "exam",
    },
    {
      id: "s-new",
      created_at: "2026-12-23T10:00:00Z",
      submitted_at: "2026-12-23T10:10:00Z",
      submitted: true,
      answered: 10,
      total: 10,
      score: 80,
      has_draft: false,
      scope_kind: "full_course",
      scope_label: "Full course",
      topic_ids: [],
      mode: "exam",
    },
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
      explanation: "A triangle is half of the matching parallelogram.",
      difficulty: 2,
      topic_title: "Geometry",
      times_seen: 2,
    },
  ],
};

/** Render the practice tab inside a router at the practice URL. */
function renderTab() {
  return render(
    <MemoryRouter initialEntries={[`/courses/${COURSE_ID}?tab=practice`]}>
      <CoursePracticeTab courseId={COURSE_ID} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.getProgress).mockResolvedValue(PROGRESS);
  vi.mocked(api.getMistakes).mockResolvedValue(MISTAKES);
});

describe("CoursePracticeTab", () => {
  it("renders quick actions, stats, recent attempts, and mistake notebook", async () => {
    renderTab();

    expect(screen.getByRole("link", { name: /Practice quiz/i })).toHaveAttribute(
      "href",
      `/courses/${COURSE_ID}/quiz`,
    );
    expect(screen.getByRole("link", { name: /Flashcards/i })).toHaveAttribute(
      "href",
      `/courses/${COURSE_ID}/flashcards`,
    );

    expect(await screen.findByLabelText("60% mastery")).toBeInTheDocument();
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(screen.getByText("80%")).toBeInTheDocument();
    expect(screen.getByText("Sessions submitted")).toBeInTheDocument();
    expect(screen.getAllByText("Missed questions").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Weak topics (1)" })).toHaveAttribute(
      "href",
      `/courses/${COURSE_ID}/quiz`,
    );

    // Recent attempts reuse quizLogic scope labels/scores and link by state.
    expect(screen.getByText("Full course")).toBeInTheDocument();
    expect(screen.getByText("8/10 · 80%")).toBeInTheDocument();
    const reviewLinks = screen.getAllByRole("link", { name: "Review" });
    expect(reviewLinks).toHaveLength(2);
    expect(reviewLinks[0]).toHaveAttribute("href", "/sessions/s-new/results");
    expect(screen.getByText("In progress · 1/10 answered")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Resume" })).toHaveAttribute(
      "href",
      "/sessions/s-draft",
    );

    // Mistake notebook includes prompt, topic, answer, explanation, notes link.
    expect(screen.getByText("What is the area of a triangle?")).toBeInTheDocument();
    expect(screen.getByText("Geometry")).toBeInTheDocument();
    expect(screen.getByText(/½ × base × height/)).toBeInTheDocument();
    expect(
      screen.getByText(/A triangle is half of the matching parallelogram\./),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Review notes/i })).toHaveAttribute(
      "href",
      `/courses/${COURSE_ID}?topic=t2`,
    );
    expect(screen.getByRole("link", { name: "Missed (1)" })).toHaveAttribute(
      "href",
      "#mistake-notebook",
    );
  });

  it("shows empty states for no attempts and no mistakes", async () => {
    vi.mocked(api.getProgress).mockResolvedValue({
      ...PROGRESS,
      sessions: [],
      sessions_submitted: 0,
    });
    vi.mocked(api.getMistakes).mockResolvedValue({
      course: MISTAKES.course,
      count: 0,
      questions: [],
    });
    renderTab();

    expect(await screen.findByText("No practice attempts yet.")).toBeInTheDocument();
    expect(screen.getByText("No missed questions right now.")).toBeInTheDocument();
  });

  it("surfaces progress errors and retries on demand", async () => {
    vi.mocked(api.getProgress)
      .mockRejectedValueOnce(new Error("progress down"))
      .mockResolvedValue(PROGRESS);
    renderTab();

    expect(await screen.findByText("progress down")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(api.getProgress).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByLabelText("60% mastery")).toBeInTheDocument();
    expect(screen.queryByText("progress down")).not.toBeInTheDocument();
  });

  it("surfaces mistake errors without blocking stats", async () => {
    vi.mocked(api.getMistakes).mockRejectedValueOnce(new Error("mistakes down"));
    renderTab();

    expect(await screen.findByText("mistakes down")).toBeInTheDocument();
    expect(await screen.findByLabelText("60% mastery")).toBeInTheDocument();
  });
});
