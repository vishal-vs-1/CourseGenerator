/* Legacy QuizPage wrapper now renders the unified Practice tab; tests cover
 * compact builder loading, saved-practice restore, and timed session creation. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { CourseProgress } from "../types";
import QuizPage from "./QuizPage";

vi.mock("../api", () => ({
  api: {
    getProgress: vi.fn(),
    getMistakes: vi.fn(),
    createSession: vi.fn(),
  },
}));

const COURSE_ID = "course-1";

function makeProgress(): CourseProgress {
  return {
    course_id: COURSE_ID,
    status: "not_started",
    completed_topics: 0,
    topic_count: 1,
    next_topic_id: "t1",
    topics: [
      {
        id: "t1",
        title: "Algebra",
        status: "not_started",
        reading_status: "not_started",
        accuracy: null,
        coverage_pct: 0,
        answered: 0,
        total: 3,
        mastered: 0,
        missed: 0,
        wrong_count: 0,
        topic_quiz_best_score: null,
        topic_quiz_latest_score: null,
        topic_quiz_best_correct: null,
        topic_quiz_best_total: null,
        topic_quiz_latest_correct: null,
        topic_quiz_latest_total: null,
        topic_quiz_count: 0,
        manually_completed: false,
        read: false,
        completed_at: null,
        first_viewed_at: null,
        last_viewed_at: null,
        last_practiced_at: null,
        weak: false,
      },
    ],
    sessions: [],
    question_count: 3,
    questions_mastered: 0,
    questions_seen: 0,
    questions_missed: 0,
    mastery_pct: 0,
    read_topics: 0,
    mastered_topics: 0,
    reading_pct: 0,
    coverage_pct: 0,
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
    remaining_read_minutes: 0,
    unassigned_questions: { total: 0, answered: 0, missed: 0 },
    best_score: null,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/courses/${COURSE_ID}/quiz`]}>
      <Routes>
        <Route path="/courses/:courseId/quiz" element={<QuizPage />} />
        <Route path="/sessions/:id" element={<p>Session page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getProgress).mockResolvedValue(makeProgress());
  vi.mocked(api.createSession).mockResolvedValue({
    session_id: "sess-1",
    seed: 1,
    question_ids: ["q1", "q2", "q3"],
    timer_expires_at: "2026-12-26T12:03:00Z",
  });
});

describe("QuizPage timed sessions", () => {
  it("starts a timed session with server-side timer seconds", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Start quiz · 3 questions" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Timed test" }));
    expect(screen.getByText(/Counts down from 03:00/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start quiz · 3 questions" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
        mode: "all",
        topicIds: [],
        count: 3,
        timerSeconds: 180,
        shuffleQuestions: true,
        shuffleAnswers: true,
      }),
    );
  });

  it("restores a saved timed instant-feedback preference", async () => {
    window.localStorage.setItem(
      `cg-practice:${COURSE_ID}`,
      JSON.stringify({
        mode: "unseen",
        size: 10,
        topicIds: ["t1"],
        feedback: "instant",
        timed: true,
      }),
    );
    renderPage();
    await screen.findByRole("button", { name: "Start quiz · 3 questions" });
    expect(screen.getByRole("checkbox", { name: /^Instant feedback/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Timed test/ })).toBeChecked();
    expect(screen.getByLabelText("Shuffle questions")).toBeChecked();
    expect(screen.getByLabelText("Shuffle answers")).toBeChecked();
    expect(screen.getByRole("tab", { name: /Unseen/ })).toHaveAttribute("aria-selected", "true");
  });
});
