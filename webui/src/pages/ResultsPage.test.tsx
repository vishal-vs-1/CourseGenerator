/**
 * Behavior tests for ResultsPage.
 *
 * Covers Correct / Incorrect / Skipped summary cards (whitespace skipped),
 * per-topic performance bars with notes-fetched titles + Unassigned fallback,
 * recommended revision list and completion note, All/Missed filter including
 * skipped, Retry incorrect with explicit question_ids, Open notes links on
 * question cards, question reporting, and the clean-sweep variant. `../api` is
 * mocked and the page runs inside MemoryRouter; no network is used.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type {
  CourseProgress,
  NotesPayload,
  Question,
  ResultItem,
  SessionResults,
} from "../types";
import ResultsPage from "./ResultsPage";

vi.mock("../api", () => ({
  api: {
    getResults: vi.fn(),
    getNotes: vi.fn(),
    getProgress: vi.fn(),
    createSession: vi.fn(),
    explain: vi.fn(),
    reportQuestion: vi.fn(),
  },
}));

const SESSION_ID = "s1";
const COURSE_ID = "c1";

/** Build one deterministic question for a result row. */
function makeQuestion(id: string, overrides: Partial<Question> = {}): Question {
  return {
    id,
    course_id: COURSE_ID,
    topic_id: "t1",
    origin: "video",
    type: "mcq",
    prompt: `Prompt ${id}`,
    options: ["Option A", "Option B", "Option C"],
    answer: "Option A",
    explanation: `Explanation ${id}`,
    difficulty: 2,
    ...overrides,
  };
}

/** Build one graded result row. */
function makeResult(
  id: string,
  chosen: string,
  correct: boolean,
  overrides: Partial<Question> = {},
): ResultItem {
  return { question: makeQuestion(id, overrides), chosen, correct };
}

/** Notes payload supplying topic titles for Streams (t1) and Concurrency (t2). */
const NOTES: NotesPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  topics: [
    {
      id: "t1",
      course_id: COURSE_ID,
      title: "Streams",
      summary: "",
      position: 0,
      subtopics: [],
    },
    {
      id: "t2",
      course_id: COURSE_ID,
      title: "Concurrency",
      summary: "",
      position: 1,
      subtopics: [],
    },
  ],
  notes: {},
  sources: [],
};

// Correct (t1), incorrect (t1), whitespace-skipped (t2), correct unassigned.
const RESULTS: ResultItem[] = [
  makeResult("q1", "Option A", true, { topic_id: "t1" }),
  makeResult("q2", "Option B", false, { topic_id: "t1" }),
  makeResult("q3", "   ", false, { topic_id: "t2" }),
  makeResult("q4", "Binary search", true, {
    topic_id: null,
    type: "short",
    options: [],
    answer: "Binary search",
  }),
];

/** Show the current route pathname beside the routed page for navigation asserts. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-path">{location.pathname}</output>;
}

/** Render ResultsPage at /sessions/:sessionId/results with destination stubs. */
function renderResults() {
  return render(
    <MemoryRouter initialEntries={[`/sessions/${SESSION_ID}/results`]}>
      <Routes>
        <Route path="/sessions/:sessionId/results" element={<ResultsPage />} />
        <Route path="/sessions/:sessionId" element={<div>New session route</div>} />
        <Route path="/courses/:courseId" element={<div>Course route</div>} />
        <Route path="/courses/:courseId/quiz" element={<div>Quiz route</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.getResults).mockReset();
  vi.mocked(api.getResults).mockResolvedValue({
    results: RESULTS,
    submitted: true,
  } satisfies SessionResults);
  vi.mocked(api.getNotes).mockReset();
  vi.mocked(api.getNotes).mockResolvedValue(NOTES);
  vi.mocked(api.getProgress).mockReset();
  vi.mocked(api.getProgress).mockResolvedValue({
    topics: [],
  } as unknown as CourseProgress);
  vi.mocked(api.createSession).mockReset();
  vi.mocked(api.createSession).mockResolvedValue({
    session_id: "new-sess",
    seed: 3,
    question_ids: ["q2", "q3"],
  });
  vi.mocked(api.explain).mockReset();
  vi.mocked(api.reportQuestion).mockReset();
  vi.mocked(api.reportQuestion).mockResolvedValue({ ok: true, flagged: true });
});

describe("ResultsPage", () => {
  it("renders Correct / Incorrect / Skipped cards, topic bars, and recommended revisions", async () => {
    renderResults();
    await screen.findByRole("heading", { name: "Session review" });

    expect(screen.getByTestId("summary-correct")).toHaveTextContent("Correct2");
    expect(screen.getByTestId("summary-incorrect")).toHaveTextContent("Incorrect1");
    expect(screen.getByTestId("summary-skipped")).toHaveTextContent("Skipped1");
    expect(screen.getByRole("tab", { name: "Missed (2)" })).toBeInTheDocument();

    // Notes are fetched eagerly to resolve topic titles for performance bars.
    await waitFor(() => expect(api.getNotes).toHaveBeenCalledWith(COURSE_ID));
    const performance = await screen.findByRole("region", {
      name: "Performance by topic",
    });
    await waitFor(() =>
      expect(within(performance).getByText("Streams")).toBeInTheDocument(),
    );
    expect(within(performance).getByText("Concurrency")).toBeInTheDocument();
    expect(within(performance).getByText("Unassigned")).toBeInTheDocument();
    expect(within(performance).getByTestId("topic-performance-t1")).toHaveTextContent(
      "Streams50%1/2 correct · 1 incorrect",
    );
    expect(within(performance).getByTestId("topic-performance-t2")).toHaveTextContent(
      "Concurrency0%0/1 correct · 1 skipped",
    );
    expect(
      within(performance).getByTestId("topic-performance-unassigned"),
    ).toHaveTextContent("Unassigned100%1/1 correct");

    const revision = screen.getByRole("region", { name: "Recommended revision" });
    expect(within(revision).getByTestId("revision-t2")).toHaveTextContent(
      "Concurrency0% · 1 missed",
    );
    expect(within(revision).getByTestId("revision-t1")).toHaveTextContent(
      "Streams50% · 1 missed",
    );
    // The 100% unassigned topic is not recommended for revision.
    expect(within(revision).queryByTestId("revision-unassigned")).not.toBeInTheDocument();
    expect(
      within(revision).getByTestId("revision-t2").querySelector("a[href='/courses/c1?topic=t2']"),
    ).not.toBeNull();
    expect(
      within(revision)
        .getByTestId("revision-t2")
        .querySelector("a[href='/courses/c1/quiz?topic=t2']"),
    ).not.toBeNull();
  });

  it("filters missed to incorrect and skipped questions and keeps skipped cards labeled", async () => {
    renderResults();
    await screen.findByRole("heading", { name: "Session review" });

    fireEvent.click(screen.getByRole("tab", { name: "Missed (2)" }));
    expect(await screen.findByText("Prompt q2")).toBeInTheDocument();
    expect(screen.getByText("Prompt q3")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Prompt q1")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("Prompt q4")).not.toBeInTheDocument();

    const skippedCard = screen.getByText("Prompt q3").closest("article");
    expect(skippedCard).not.toBeNull();
    expect(within(skippedCard as HTMLElement).getByText("Skipped")).toBeInTheDocument();
    expect(
      within(skippedCard as HTMLElement).getByText("Not answered (skipped)"),
    ).toBeInTheDocument();
    expect(
      within(skippedCard as HTMLElement).getByText("Correct answer"),
    ).toBeInTheDocument();
  });

  it("retries all non-correct questions (incorrect + skipped) with explicit question_ids", async () => {
    renderResults();
    await screen.findByRole("heading", { name: "Session review" });

    fireEvent.click(screen.getByRole("button", { name: "Retry incorrect (2)" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, {
        questionIds: ["q2", "q3"],
      }),
    );
    expect(await screen.findByText("New session route")).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent(
      "/sessions/new-sess",
    );
  });

  it("shows Open notes links on topic question cards and reports a question once", async () => {
    renderResults();
    await screen.findByRole("heading", { name: "Session review" });

    const q1Card = screen.getByText("Prompt q1").closest("article") as HTMLElement;
    expect(within(q1Card).getByRole("link", { name: "Open notes" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1",
    );
    const q4Card = screen.getByText("Prompt q4").closest("article") as HTMLElement;
    expect(
      within(q4Card).queryByRole("link", { name: "Open notes" }),
    ).not.toBeInTheDocument();

    const q2Card = screen.getByText("Prompt q2").closest("article") as HTMLElement;
    fireEvent.click(within(q2Card).getByRole("button", { name: "Report" }));
    expect(api.reportQuestion).toHaveBeenCalledWith("q2", "");
    const reported = await within(q2Card).findByRole("button", { name: "Reported" });
    expect(reported).toBeDisabled();
    fireEvent.click(reported);
    expect(api.reportQuestion).toHaveBeenCalledTimes(1);
  });

  it("shows a completion note and no Retry action when every answer is correct", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [
        makeResult("q1", "Option A", true, { topic_id: "t1" }),
        makeResult("q2", "Option C", true, { topic_id: "t1" }),
      ],
      submitted: true,
    });
    renderResults();
    await screen.findByRole("heading", { name: "Session review" });

    expect(screen.getByTestId("summary-correct")).toHaveTextContent("Correct2");
    expect(screen.getByTestId("summary-incorrect")).toHaveTextContent("Incorrect0");
    expect(screen.getByTestId("summary-skipped")).toHaveTextContent("Skipped0");
    expect(screen.queryByRole("button", { name: /Retry incorrect/i })).not.toBeInTheDocument();
    const revision = screen.getByRole("region", { name: "Recommended revision" });
    await waitFor(() =>
      expect(within(revision).getByRole("status")).toHaveTextContent(
        "All topics were fully correct in this session",
      ),
    );
    expect(screen.getByRole("tab", { name: "All (2)" })).toBeInTheDocument();
  });
});
