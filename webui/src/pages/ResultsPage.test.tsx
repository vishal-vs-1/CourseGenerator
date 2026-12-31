/* Behavior tests for simplified ResultsPage: compact score summary with an
 * animated CountUp indicator, review ordering, expandable explanations, retry
 * incorrect, and mastery badge based only on backend newly_mastered_topic_ids. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { NotesPayload, Question, ResultItem } from "../types";
import ResultsPage from "./ResultsPage";

vi.mock("../api", () => ({
  api: {
    getResults: vi.fn(),
    getNotes: vi.fn(),
    createSession: vi.fn(),
    explain: vi.fn(),
    reportQuestion: vi.fn(),
  },
}));

const SESSION_ID = "s1";
const COURSE_ID = "c1";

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

function makeResult(
  id: string,
  chosen: string,
  correct: boolean,
  overrides: Partial<Question> = {},
): ResultItem {
  return { question: makeQuestion(id, overrides), chosen, correct };
}

const NOTES: NotesPayload = {
  course: { id: COURSE_ID, title: "Test Course" },
  topics: [
    { id: "t1", course_id: COURSE_ID, title: "Streams", summary: "", position: 0, subtopics: [] },
    { id: "t2", course_id: COURSE_ID, title: "Concurrency", summary: "", position: 1, subtopics: [] },
  ],
  notes: {},
  sources: [],
};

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

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-path">{location.pathname}</output>;
}

function renderResults() {
  return render(
    <MemoryRouter initialEntries={[`/sessions/${SESSION_ID}/results`]}>
      <Routes>
        <Route path="/sessions/:sessionId/results" element={<ResultsPage />} />
        <Route path="/sessions/:sessionId" element={<div>New session route</div>} />
        <Route path="/courses/:courseId" element={<div>Course route</div>} />
        <Route path="/courses/:courseId/practice" element={<div>Practice route</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.mocked(api.getResults).mockResolvedValue({ results: RESULTS, submitted: true });
  vi.mocked(api.getNotes).mockResolvedValue(NOTES);
  vi.mocked(api.createSession).mockResolvedValue({
    session_id: "new-sess",
    seed: 3,
    question_ids: ["q2", "q3"],
  });
  vi.mocked(api.explain).mockResolvedValue({ text: "Simpler explanation", style: "simple" });
  vi.mocked(api.reportQuestion).mockResolvedValue({ ok: true, flagged: true });
});

describe("ResultsPage", () => {
  it("shows a compact score summary and lists incorrect/skipped review items first by default", async () => {
    renderResults();
    expect(await screen.findByText("2 / 4 correct")).toBeInTheDocument();
    expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
    expect(screen.getByTestId("summary-correct")).toHaveTextContent(/2\s*Correct/);
    expect(screen.getByTestId("summary-incorrect")).toHaveTextContent(/1\s*Incorrect/);
    expect(screen.getByTestId("summary-skipped")).toHaveTextContent(/1\s*Skipped/);
    expect(screen.getByRole("heading", { name: "Questions to review" })).toBeInTheDocument();
    expect(screen.getByText("Prompt q2")).toBeInTheDocument();
    expect(screen.getByText("Prompt q3")).toBeInTheDocument();
    expect(screen.queryByText("Prompt q1")).not.toBeInTheDocument();
    expect(screen.queryByText(/Strong work|Good progress|Every miss/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Prompt q2"));
    const q2 = screen.getByText("Prompt q2").closest("details") as HTMLElement;
    expect(within(q2).getByText(/Correct answer:/).closest("p")).toHaveTextContent(
      /Correct answer:\s*Option A/,
    );
    expect(within(q2).getByText("Explanation q2")).toBeInTheDocument();
    expect(within(q2).getByRole("button", { name: "Why was I wrong?" })).toBeInTheDocument();
    fireEvent.click(within(q2).getByRole("button", { name: "Explain simply" }));
    expect(await screen.findByText(/Simpler explanation/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Review answers (4)" }));
    expect(screen.getByText("Prompt q1")).toBeInTheDocument();
    expect(screen.getByText("Prompt q4")).toBeInTheDocument();

    // Correctly answered questions never offer the why_wrong explanation style.
    fireEvent.click(screen.getByText("Prompt q1"));
    const q1 = screen.getByText("Prompt q1").closest("details") as HTMLElement;
    expect(within(q1).queryByRole("button", { name: "Why was I wrong?" })).not.toBeInTheDocument();
    expect(within(q1).getByRole("button", { name: "Explain simply" })).toBeInTheDocument();

    // Correct short answers show the typed answer as text, not a diff panel.
    fireEvent.click(screen.getByText("Prompt q4"));
    const q4 = screen.getByText("Prompt q4").closest("details") as HTMLElement;
    expect(within(q4).queryByText("Answer diff")).not.toBeInTheDocument();
    expect(within(q4).getByText("Your answer:").parentElement).toHaveTextContent(
      "Your answer: Binary search",
    );
  });

  it("renders ShortAnswerDiff only for wrong typed short answers", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [
        makeResult("q1", "Binary search", true, {
          type: "short",
          options: [],
          answer: "Binary search",
        }),
        makeResult("q2", "Linear search", false, {
          type: "short",
          options: [],
          answer: "Binary search",
        }),
      ],
      submitted: true,
    });
    renderResults();
    await screen.findByText("1 / 2 correct");
    fireEvent.click(screen.getByRole("button", { name: "Review answers (2)" }));

    fireEvent.click(screen.getByText("Prompt q1"));
    const q1 = screen.getByText("Prompt q1").closest("details") as HTMLElement;
    expect(within(q1).queryByText("Answer diff")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Prompt q2"));
    const q2 = screen.getByText("Prompt q2").closest("details") as HTMLElement;
    expect(within(q2).getByText("Answer diff")).toBeInTheDocument();
    expect(within(q2).getByText(/Missing:/)).toBeInTheDocument();
  });

  it("retries every non-correct question through explicit question_ids", async () => {
    renderResults();
    await screen.findByText("2 / 4 correct");
    fireEvent.click(screen.getByRole("button", { name: "Retry incorrect & skipped (2)" }));
    await waitFor(() =>
      expect(api.createSession).toHaveBeenCalledWith(COURSE_ID, { questionIds: ["q2", "q3"] }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("location-path")).toHaveTextContent("/sessions/new-sess"),
    );
  });

  it("celebrates only genuine newly mastered topics without confetti", async () => {
    sessionStorage.setItem(
      `results:${SESSION_ID}`,
      JSON.stringify({ results: RESULTS, newly_mastered_topic_ids: ["t1"] }),
    );
    renderResults();
    expect(await screen.findByText("Topic mastered: Streams")).toBeInTheDocument();
    expect(api.getResults).not.toHaveBeenCalled();
    expect(document.querySelector(".cg-confetti-layer")).toBeNull();
  });

  it("fetches newly_mastered_topic_ids when a cached result predates the field", async () => {
    // Legacy array cache: results render immediately, mastery backfills from GET.
    sessionStorage.setItem(`results:${SESSION_ID}`, JSON.stringify(RESULTS));
    vi.mocked(api.getResults).mockResolvedValue({
      results: RESULTS,
      submitted: true,
      newly_mastered_topic_ids: ["t1"],
    });
    renderResults();
    expect(await screen.findByText("2 / 4 correct")).toBeInTheDocument();
    expect(await screen.findByText("Topic mastered: Streams")).toBeInTheDocument();
    expect(api.getResults).toHaveBeenCalledTimes(1);
  });

  it("shows the mastery celebration at most once per session in sessionStorage", async () => {
    sessionStorage.setItem(
      `results:${SESSION_ID}`,
      JSON.stringify({ results: RESULTS, newly_mastered_topic_ids: ["t1"] }),
    );
    const first = renderResults();
    expect(await screen.findByText("Topic mastered: Streams")).toBeInTheDocument();
    first.unmount();

    renderResults();
    expect(await screen.findByText("2 / 4 correct")).toBeInTheDocument();
    expect(screen.queryByText("Topic mastered: Streams")).not.toBeInTheDocument();
  });

  it("keeps animated score values accessible in the compact summary without confetti", async () => {
    renderResults();
    await screen.findByText("2 / 4 correct");
    expect(within(screen.getByTestId("summary-correct")).getByText("2")).toBeInTheDocument();
    expect(within(screen.getByTestId("summary-incorrect")).getByText("1")).toBeInTheDocument();
    expect(within(screen.getByTestId("summary-skipped")).getByText("1")).toBeInTheDocument();
    expect(screen.getAllByText("50%").length).toBeGreaterThan(0);
    expect(document.querySelector(".cg-confetti-layer")).toBeNull();
  });

  it("renders review questions and options in the session order supplied by the API", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [
        makeResult("qB", "Option B", false, {
          options: ["Option C", "Option A", "Option B"],
        }),
        makeResult("qA", "Option C", true, {
          options: ["Option B", "Option C", "Option A"],
          answer: "Option C",
        }),
      ],
      submitted: true,
    });
    renderResults();
    await screen.findByText("1 / 2 correct");
    expect(screen.getByText("Prompt qB")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Review answers (2)" }));
    expect(screen.getAllByText(/^Prompt q/).map((node) => node.textContent)).toEqual([
      "Prompt qB",
      "Prompt qA",
    ]);

    fireEvent.click(screen.getByText("Prompt qB"));
    const question = screen.getByText("Prompt qB").closest("details") as HTMLElement;
    const rows = within(question).getAllByRole("listitem");
    expect(rows.map((item) => item.querySelector("span")?.textContent)).toEqual([
      "Option C",
      "Option A",
      "Option B",
    ]);
    expect(rows[1]).toHaveClass("bg-greenbg");
    expect(rows[2]).toHaveClass("bg-rosebg");
  });

  it("shows the all-correct clean-sweep summary without a Retry action or review toggle", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [makeResult("q1", "Option A", true)],
      submitted: true,
    });
    renderResults();
    expect(await screen.findByText("1 / 1 correct")).toBeInTheDocument();
    expect(screen.getAllByText("100%").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Retry incorrect/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Review answers|Show questions to review/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "All answers" })).toBeInTheDocument();
    expect(screen.getByText("Prompt q1")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Prompt q1"));
    const q1 = screen.getByText("Prompt q1").closest("details") as HTMLElement;
    expect(within(q1).queryByRole("button", { name: "Why was I wrong?" })).not.toBeInTheDocument();
  });

  it("shows per-option feedback in results review when provided", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [
        makeResult("q1", "Option B", false, {
          options: ["Option A", "Option B", "Option C"],
          answer: "Option A",
          option_feedback: {
            "Option A": "Option A is correct because it bounds work.",
            "Option B": "Option B leaks the buffer.",
          },
        }),
      ],
      submitted: true,
    });
    renderResults();
    await screen.findByText("0 / 1 correct");
    fireEvent.click(screen.getByText("Prompt q1"));
    const q1 = screen.getByText("Prompt q1").closest("details") as HTMLElement;
    expect(
      within(q1).getByText("Option A is correct because it bounds work."),
    ).toBeInTheDocument();
    expect(within(q1).getByText("Option B leaks the buffer.")).toBeInTheDocument();
  });

  it("shows a model-answer and rubric block for rubric short answers instead of a word diff", async () => {
    vi.mocked(api.getResults).mockResolvedValue({
      results: [
        makeResult("q1", "TCP sends FIN and waits for ACKs.", false, {
          type: "short",
          options: [],
          answer:
            "TCP sends FIN, receives ACKs for each direction, and waits through TIME_WAIT.",
          grading: "rubric",
          rubric: ["Mentions FIN handshake", "Mentions TIME_WAIT"],
        }),
      ],
      submitted: true,
    });
    renderResults();
    await screen.findByText("0 / 1 correct");
    fireEvent.click(screen.getByText("Prompt q1"));
    const q1 = screen.getByText("Prompt q1").closest("details") as HTMLElement;
    expect(within(q1).queryByText("Answer diff")).not.toBeInTheDocument();
    expect(within(q1).getByLabelText("Model answer and rubric")).toBeInTheDocument();
    expect(within(q1).getByText("Model answer")).toBeInTheDocument();
    expect(
      within(q1).getByText(
        "TCP sends FIN, receives ACKs for each direction, and waits through TIME_WAIT.",
      ),
    ).toBeInTheDocument();
    expect(within(q1).getByText("Rubric")).toBeInTheDocument();
    expect(within(q1).getByText("Mentions FIN handshake")).toBeInTheDocument();
    expect(within(q1).getByText("Mentions TIME_WAIT")).toBeInTheDocument();
    expect(within(q1).getByText("Your answer:").parentElement).toHaveTextContent(
      "Your answer: TCP sends FIN and waits for ACKs.",
    );
  });
});
