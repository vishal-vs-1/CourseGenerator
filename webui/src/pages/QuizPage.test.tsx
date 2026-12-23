/**
 * Behavior tests for QuizPage's timed-session builder integration.
 *
 * Covers the "Timer (60s/question)" toggle persisting to `cg-practice:<id>`
 * with backward-compatible defaults, writing the per-session timer marker on
 * Start (questions × 60 seconds), restoring a saved timed preference, and
 * resuming an existing session without overwriting its existing marker.
 * `../api` is fully mocked; no network is used.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { readSavedPractice, readSessionTimer, writeSessionTimer } from "../components/quiz/quizLogic";
import type {
  CourseProgress,
  Question,
  QuizPayload,
  SessionSummary,
} from "../types";
import QuizPage from "./QuizPage";

vi.mock("../api", () => ({
  api: {
    getQuiz: vi.fn(),
    getProgress: vi.fn(),
    createSession: vi.fn(),
  },
}));

const COURSE_ID = "c1";

/** Build one deterministic quiz question. */
function makeQuestion(id: string, topicId = "t1"): Question {
  return {
    id,
    course_id: COURSE_ID,
    topic_id: topicId,
    origin: "video",
    type: "mcq",
    prompt: `Prompt ${id}`,
    options: ["Option A", "Option B"],
    answer: "Option A",
    explanation: `Explanation ${id}`,
    difficulty: 2,
  };
}

const QUESTIONS = [makeQuestion("q1"), makeQuestion("q2"), makeQuestion("q3")];

const QUIZ: QuizPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  topics: [{ id: "t1", title: "Streams" }],
  topic_counts: { t1: { questions: 3, unseen: 3, missed: 0 } },
  counts: { all: 3, unseen: 3, missed: 0 },
  questions: QUESTIONS,
  sources: [],
};

/** Build one draft session summary for the recent-sessions list. */
function makeDraftSession(id: string): SessionSummary {
  return {
    id,
    created_at: "2026-01-01T00:00:00Z",
    submitted_at: null,
    submitted: false,
    answered: 1,
    total: 3,
    score: null,
    has_draft: true,
    scope_kind: "single_topic",
    scope_label: "Topic: Streams",
    topic_ids: ["t1"],
    mode: "all",
  };
}

/** Build a minimal progress payload; only fields read by QuizPage are populated. */
function makeProgress(sessions: SessionSummary[] = []): CourseProgress {
  return {
    course_id: COURSE_ID,
    status: "started",
    completed_topics: 0,
    topic_count: 1,
    next_topic_id: "t1",
    topics: [],
    sessions,
    question_count: 3,
    questions_mastered: 0,
    questions_seen: 0,
    questions_missed: 0,
    mastery_pct: 0,
    full_quiz_best_score: null,
    full_quiz_latest_score: null,
    full_quiz_count: 0,
    mixed_sample_best_score: null,
    mixed_sample_latest_score: null,
    mixed_sample_avg_score: null,
    mixed_sample_count: 0,
    sessions_submitted: 0,
    has_draft_session: sessions.length > 0,
    best_score: null,
    last_studied_at: null,
    remaining_read_minutes: 0,
  };
}

/** Render QuizPage at /courses/:courseId/quiz with a session destination stub. */
function renderQuiz() {
  return render(
    <MemoryRouter initialEntries={[`/courses/${COURSE_ID}/quiz`]}>
      <Routes>
        <Route path="/courses/:courseId/quiz" element={<QuizPage />} />
        <Route path="/courses/:courseId" element={<div>Course route</div>} />
        <Route path="/sessions/:sessionId" element={<div>Session route</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.getQuiz).mockReset();
  vi.mocked(api.getQuiz).mockResolvedValue(QUIZ);
  vi.mocked(api.getProgress).mockReset();
  vi.mocked(api.getProgress).mockResolvedValue(makeProgress());
  vi.mocked(api.createSession).mockReset();
  vi.mocked(api.createSession).mockResolvedValue({
    session_id: "new-session",
    seed: 5,
    question_ids: ["q1", "q2", "q3"],
  });
});

describe("QuizPage timed sessions", () => {
  it("persists the Timer (60s/question) toggle and writes the marker on start", async () => {
    renderQuiz();
    expect(await screen.findByRole("heading", { name: "Practice" })).toBeInTheDocument();

    const toggle = screen.getByRole("checkbox", { name: "Timer (60s/question)" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();

    await waitFor(() =>
      expect(readSavedPractice(COURSE_ID, ["t1"])?.timed).toBe(true),
    );
    expect(JSON.parse(window.localStorage.getItem(`cg-practice:${COURSE_ID}`) ?? "{}")).toMatchObject(
      { timed: true, feedback: "exam", mode: "all" },
    );

    fireEvent.click(screen.getByRole("button", { name: "Start practice" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
        mode: "all",
        topicIds: ["t1"],
        count: 10,
      }),
    );
    expect(await screen.findByText("Session route")).toBeInTheDocument();
    // Marker uses the backend's actual item count × 60 seconds per question.
    expect(readSessionTimer("new-session")).toBe(180);
  });

  it("restores a saved timed preference and leaves an existing marker intact on Resume", async () => {
    window.localStorage.setItem(
      `cg-practice:${COURSE_ID}`,
      JSON.stringify({
        mode: "all",
        size: 10,
        topicIds: ["t1"],
        feedback: "instant",
        timed: true,
      }),
    );
    writeSessionTimer("draft-session", 300);
    vi.mocked(api.getProgress).mockResolvedValue(makeProgress([makeDraftSession("draft-session")]));
    renderQuiz();
    expect(await screen.findByRole("heading", { name: "Practice" })).toBeInTheDocument();

    expect(
      screen.getByRole("checkbox", { name: "Timer (60s/question)" }),
    ).toBeChecked();

    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect(await screen.findByText("Session route")).toBeInTheDocument();
    expect(api.createSession).not.toHaveBeenCalled();
    // Resume keeps the existing session's countdown marker untouched.
    expect(readSessionTimer("draft-session")).toBe(300);
  });
});
