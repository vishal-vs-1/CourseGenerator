/**
 * Behavior tests for SessionPage.
 *
 * Covers draft resume (`current_index`, flags, legacy last-answered fallback),
 * whitespace-as-blank handling, immediate choice saves, debounced short-text
 * saves flushed on pagehide/unmount, visible save failures with Retry,
 * navigator > 24 numbered buttons, next-unanswered, flag persistence, clear
 * answer + instant feedback reset, Open notes link, submission summary modal,
 * report question, and timer auto-submit. `../api` is fully mocked and the
 * page runs inside MemoryRouter; no network is used.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import {
  readSessionTimer,
  writeSessionMode,
  writeSessionTimer,
} from "../components/quiz/quizLogic";
import type { Question, SessionItem, SessionPayload } from "../types";
import SessionPage from "./SessionPage";

vi.mock("../api", () => ({
  api: {
    getSession: vi.fn(),
    saveDraft: vi.fn(),
    submitResults: vi.fn(),
    reportQuestion: vi.fn(),
  },
}));

const SESSION_ID = "s1";

/** Build one deterministic question with options by default. */
function makeQuestion(id: string, overrides: Partial<Question> = {}): Question {
  return {
    id,
    course_id: "c1",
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

/** Build one session item from a question id and optional overrides. */
function makeItem(id: string, overrides: Partial<Question> = {}): SessionItem {
  const question = makeQuestion(id, overrides);
  return { question, options: question.options };
}

/** Build a complete session payload with sensible defaults. */
function makePayload(
  items: SessionItem[],
  overrides: Partial<SessionPayload> = {},
): SessionPayload {
  return {
    session_id: SESSION_ID,
    seed: 7,
    items,
    draft_answers: {},
    submitted: false,
    current_index: 0,
    flags: [],
    ...overrides,
  };
}

/** Show the current route pathname beside the routed page for navigation asserts. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-path">{location.pathname}</output>;
}

/** Render SessionPage at /sessions/:sessionId with lightweight destination routes. */
function renderSession() {
  return render(
    <MemoryRouter initialEntries={[`/sessions/${SESSION_ID}`]}>
      <Routes>
        <Route path="/sessions/:sessionId" element={<SessionPage />} />
        <Route path="/sessions/:sessionId/results" element={<div>Results route</div>} />
        <Route path="/courses/:courseId/quiz" element={<div>Practice route</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.getSession).mockReset();
  vi.mocked(api.saveDraft).mockReset();
  vi.mocked(api.saveDraft).mockResolvedValue({ ok: true });
  vi.mocked(api.submitResults).mockReset();
  vi.mocked(api.submitResults).mockResolvedValue({ results: [] });
  vi.mocked(api.reportQuestion).mockReset();
  vi.mocked(api.reportQuestion).mockResolvedValue({ ok: true, flagged: true });
});

describe("SessionPage", () => {
  it("restores current_index, flags, and treats whitespace drafts as unanswered", async () => {
    const items = [makeItem("q1"), makeItem("q2"), makeItem("q3"), makeItem("q4")];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        draft_answers: { q1: "Option A", q3: "   " },
        current_index: 2,
        flags: ["q2", "q3"],
      }),
    );
    renderSession();

    expect(await screen.findByText("Prompt q3")).toBeInTheDocument();
    expect(screen.getByText("Question 3 of 4")).toBeInTheDocument();
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
    expect(screen.getByText("1 of 4 answered")).toBeInTheDocument();

    const flagButton = screen.getByRole("button", { name: "Unflag question" });
    expect(flagButton).toHaveAttribute("aria-pressed", "true");

    const navigator = screen.getByLabelText("Question navigator");
    expect(within(navigator).getByTestId("navigator-answered")).toHaveTextContent("1");
    expect(within(navigator).getByTestId("navigator-remaining")).toHaveTextContent("3");
    expect(within(navigator).getByTestId("navigator-flagged")).toHaveTextContent("2");
    expect(
      within(navigator).getByRole("button", {
        name: "Question 3: unanswered, flagged, current",
      }),
    ).toHaveAttribute("aria-current", "step");
    expect(
      within(navigator).getByRole("button", { name: "Question 1: answered" }),
    ).toBeInTheDocument();
    // Restoring a draft must not immediately write it back.
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("resumes at the last answered question for legacy current_index 0 drafts", async () => {
    const items = [makeItem("q1"), makeItem("q2"), makeItem("q3")];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        draft_answers: { q1: "Option A", q2: "Option B" },
        current_index: 0,
      }),
    );
    renderSession();
    expect(await screen.findByText("Prompt q2")).toBeInTheDocument();
  });

  it("does not count a whitespace-only short answer as answered", async () => {
    const items = [
      makeItem("q1", { type: "short", options: [], answer: "Binary search" }),
    ];
    window.sessionStorage.setItem(`cg-session-mode:${SESSION_ID}`, "instant");
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    const input = await screen.findByLabelText("Your answer");
    fireEvent.change(input, { target: { value: "   " } });
    expect(screen.getByText("0 of 1 answered")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check answer" })).toBeDisabled();
    const navigator = screen.getByLabelText("Question navigator");
    expect(within(navigator).getByTestId("navigator-answered")).toHaveTextContent("0");
    expect(
      within(navigator).getByRole("button", {
        name: "Question 1: unanswered, current",
      }),
    ).toBeInTheDocument();
  });

  it("saves a choice immediately with current_index/flags and persists navigation", async () => {
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    fireEvent.click(await screen.findByRole("radio", { name: /Option B/ }));
    expect(api.saveDraft).toHaveBeenCalledWith(
      SESSION_ID,
      { q1: "Option B" },
      { current_index: 0, flags: [] },
    );
    await waitFor(() => expect(screen.getByText("Draft saved")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Next →" }));
    expect(await screen.findByText("Prompt q2")).toBeInTheDocument();
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenLastCalledWith(
        SESSION_ID,
        { q1: "Option B" },
        { current_index: 1, flags: [] },
      ),
    );
  });

  it("debounces short-answer saves and flushes the latest draft on pagehide and unmount", async () => {
    const items = [
      makeItem("q1", { type: "short", options: [], answer: "Binary search" }),
    ];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    const view = renderSession();

    const input = await screen.findByLabelText("Your answer");
    fireEvent.change(input, { target: { value: "Binary" } });
    expect(api.saveDraft).not.toHaveBeenCalled();

    fireEvent(window, new Event("pagehide"));
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    expect(api.saveDraft).toHaveBeenLastCalledWith(
      SESSION_ID,
      { q1: "Binary" },
      { current_index: 0, flags: [] },
    );

    fireEvent.change(input, { target: { value: "Binary search" } });
    view.unmount();
    await waitFor(() => expect(api.saveDraft).toHaveBeenCalledTimes(2));
    expect(api.saveDraft).toHaveBeenLastCalledWith(
      SESSION_ID,
      { q1: "Binary search" },
      { current_index: 0, flags: [] },
    );
  });

  it("shows Draft not saved with Retry and retries the latest draft without losing state", async () => {
    vi.mocked(api.saveDraft)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true });
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    fireEvent.click(await screen.findByRole("radio", { name: /Option A/ }));
    expect(await screen.findByText("Draft not saved")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Option A/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Draft saved")).toBeInTheDocument());
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft).toHaveBeenLastCalledWith(
      SESSION_ID,
      { q1: "Option A" },
      { current_index: 0, flags: [] },
    );
    expect(screen.getByRole("radio", { name: /Option A/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("lists numbered navigator buttons for sessions longer than 24, jumps, finds next unanswered, and persists flags", async () => {
    const items = Array.from({ length: 30 }, (_, index) => makeItem(`q${index + 1}`));
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();
    await screen.findByText("Prompt q1");

    const navigator = screen.getByLabelText("Question navigator");
    expect(
      within(navigator).getAllByRole("button", { name: /^Question \d+:/ }),
    ).toHaveLength(30);

    fireEvent.click(
      within(navigator).getByRole("button", { name: /^Question 27:/ }),
    );
    expect(await screen.findByText("Prompt q27")).toBeInTheDocument();
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenLastCalledWith(
        SESSION_ID,
        {},
        { current_index: 26, flags: [] },
      ),
    );

    fireEvent.click(within(navigator).getByRole("button", { name: "Next unanswered" }));
    expect(await screen.findByText("Prompt q28")).toBeInTheDocument();
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenLastCalledWith(
        SESSION_ID,
        {},
        { current_index: 27, flags: [] },
      ),
    );

    const flagButton = screen.getByRole("button", { name: "Flag question" });
    expect(flagButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(flagButton);
    expect(screen.getByRole("button", { name: "Unflag question" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenLastCalledWith(
        SESSION_ID,
        {},
        { current_index: 27, flags: ["q28"] },
      ),
    );
    expect(within(navigator).getByTestId("navigator-flagged")).toHaveTextContent("1");
  });

  it("clears an answer, resets instant-feedback reveal/lock, and links to notes after reveal", async () => {
    writeSessionMode(SESSION_ID, "instant");
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    fireEvent.click(await screen.findByRole("radio", { name: /Option B/ }));
    expect(await screen.findByText("Not quite")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Option A/ })).toBeDisabled();
    // The wrong pick nudges; the tick is drawn on the right answer only.
    expect(screen.getByRole("radio", { name: /Option B/ })).toHaveClass("animate-nudge");
    expect(document.querySelectorAll(".tick-draw")).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: /Option A/ }).querySelector(".tick-draw"),
    ).not.toBeNull();
    expect(screen.getByRole("link", { name: "Open notes" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1",
    );

    fireEvent.click(screen.getByRole("button", { name: "Clear answer" }));
    expect(screen.queryByText("Not quite")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open notes" })).not.toBeInTheDocument();
    expect(screen.getByText("0 of 2 answered")).toBeInTheDocument();
    const optionA = screen.getByRole("radio", { name: /Option A/ });
    expect(optionA).not.toBeDisabled();
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenLastCalledWith(
        SESSION_ID,
        {},
        { current_index: 0, flags: [] },
      ),
    );

    // Re-answering after clear works and locks again.
    fireEvent.click(optionA);
    expect(await screen.findByText("Correct")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Option A/ })).toBeDisabled();
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();
  });

  it("shows a submission summary modal with counts and warning before submitting", async () => {
    const items = [makeItem("q1"), makeItem("q2"), makeItem("q3")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    fireEvent.click(await screen.findByRole("radio", { name: /Option A/ }));
    fireEvent.click(screen.getByRole("button", { name: "Flag question" }));
    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Review and submit session",
    });
    expect(within(dialog).getByTestId("summary-answered")).toHaveTextContent("1");
    expect(within(dialog).getByTestId("summary-unanswered")).toHaveTextContent("2");
    expect(within(dialog).getByTestId("summary-flagged")).toHaveTextContent("1");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "You still have 2 unanswered questions",
    );
    expect(api.submitResults).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Keep working" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Review and submit session" }),
      ).not.toBeInTheDocument(),
    );
    expect(api.submitResults).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Review & Submit" }));
    const reopened = await screen.findByRole("dialog", {
      name: "Review and submit session",
    });
    fireEvent.click(within(reopened).getByRole("button", { name: "Submit now" }));

    await waitFor(() =>
      expect(api.submitResults).toHaveBeenCalledWith(SESSION_ID, { q1: "Option A" }),
    );
    expect(await screen.findByText("Results route")).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent(
      `/sessions/${SESSION_ID}/results`,
    );
    expect(api.submitResults).toHaveBeenCalledTimes(1);
  });

  it("reports a question once and shows Reported disabled state", async () => {
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    const reportButton = await screen.findByRole("button", { name: "Report" });
    fireEvent.click(reportButton);
    expect(api.reportQuestion).toHaveBeenCalledWith("q1", "");
    const reported = await screen.findByRole("button", { name: "Reported" });
    expect(reported).toBeDisabled();
    fireEvent.click(reported);
    expect(api.reportQuestion).toHaveBeenCalledTimes(1);
  });

  it("counts down a timer marker and auto-submits once at zero", async () => {
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    writeSessionTimer(SESSION_ID, 1);
    renderSession();

    await screen.findByText("Prompt q1");
    const timer = screen.getByRole("timer", { name: "Time remaining" });
    expect(timer).toHaveTextContent(/00:0[01]/);

    await waitFor(
      () => expect(api.submitResults).toHaveBeenCalledTimes(1),
      { timeout: 3000 },
    );
    expect(api.submitResults).toHaveBeenCalledWith(SESSION_ID, {});
    expect(await screen.findByText("Results route")).toBeInTheDocument();
    expect(readSessionTimer(SESSION_ID)).toBeNull();
  });
});
