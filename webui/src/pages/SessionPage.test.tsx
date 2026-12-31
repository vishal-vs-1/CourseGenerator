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

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import ShortcutHelp from "../components/ShortcutHelp";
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
function renderSession(extra?: ReactNode) {
  return render(
    <MemoryRouter initialEntries={[`/sessions/${SESSION_ID}`]}>
      <Routes>
        <Route path="/sessions/:sessionId" element={<SessionPage />} />
        <Route path="/sessions/:sessionId/results" element={<div>Results route</div>} />
        <Route path="/courses/:courseId/quiz" element={<div>Practice route</div>} />
      </Routes>
      <LocationProbe />
      {extra}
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

afterEach(() => {
  vi.useRealTimers();
});

/** Flush async API/effect chains while React is acting under fake timers. */
async function flushPromises(rounds = 8): Promise<void> {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
}

/** Render the session and wait for the mocked fetch to settle. */
async function renderLoadedSession(): Promise<void> {
  renderSession();
  await flushPromises();
}

/** Move fake time forward and flush the interval/auto-submit effect chain. */
async function advanceTimers(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flushPromises();
}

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
    expect(screen.getByText("3 of 4")).toBeInTheDocument();
    // One position indicator in the header; nav and map no longer repeat it.
    expect(screen.queryByText("3 / 4")).not.toBeInTheDocument();
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
    expect(screen.getByText("1 of 4 answered")).toBeInTheDocument();
    // Progress bar tracks answered progress, not the current question position.
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");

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
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    await waitFor(() => expect(screen.queryByText("Saving…")).not.toBeInTheDocument());
    expect(screen.queryByText("Draft saved")).not.toBeInTheDocument();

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
    await waitFor(() => expect(screen.queryByText("Draft not saved")).not.toBeInTheDocument());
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

    fireEvent.click(screen.getByLabelText("Question actions"));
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

  it("deep-links Open notes to the question's stable section id", async () => {
    writeSessionMode(SESSION_ID, "instant");
    const items = [makeItem("q1", { section_id: "sec_stable" })];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    fireEvent.click(await screen.findByRole("radio", { name: /Option A/ }));
    expect(await screen.findByText("Correct")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open notes" })).toHaveAttribute(
      "href",
      "/courses/c1?topic=t1#note-section-sec_stable",
    );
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

  it("omits inline shortcut hints while keyboard navigation still works", async () => {
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();
    expect(await screen.findByText("Prompt q1")).toBeInTheDocument();

    expect(document.querySelectorAll(".kbd")).toHaveLength(0);
    expect(screen.queryByText("move")).not.toBeInTheDocument();
    expect(screen.queryByText("pick")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
  });

  it("ignores quiz shortcuts while an overlay dialog is open", async () => {
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession(<ShortcutHelp open onClose={() => undefined} />);
    expect(await screen.findByText("Prompt q1")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "1" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(screen.getByText("Prompt q1")).toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "Review and submit session" }),
    ).not.toBeInTheDocument();
  });

  it("keeps Enter native on the question actions summary and closes the menu via Escape/outside click", async () => {
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();
    expect(await screen.findByText("Prompt q1")).toBeInTheDocument();

    const summary = screen.getByLabelText("Question actions");
    // Enter on the summary must not advance or open the submit summary.
    fireEvent.keyDown(summary, { key: "Enter" });
    expect(
      screen.queryByRole("dialog", { name: "Review and submit session" }),
    ).not.toBeInTheDocument();
    expect(api.saveDraft).not.toHaveBeenCalled();

    fireEvent.click(summary);
    expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu", { name: "Question actions menu" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(summary).toHaveFocus();

    fireEvent.click(summary);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByText("Prompt q1"));
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("reports a question once and shows Reported disabled state", async () => {
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();

    await screen.findByText("Prompt q1");
    fireEvent.click(screen.getByLabelText("Question actions"));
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

  it("derives the countdown from a server timer deadline, ignores legacy storage, and auto-submits once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    const items = [makeItem("q1"), makeItem("q2")];
    // Legacy marker disagrees on purpose; the server deadline must win.
    writeSessionTimer(SESSION_ID, 999);
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        timer_expires_at: "2026-12-26T12:00:10.000Z",
      }),
    );
    await renderLoadedSession();

    expect(screen.getByText("Prompt q1")).toBeInTheDocument();
    expect(screen.getByRole("timer", { name: "Time remaining" })).toHaveTextContent("00:10");

    await advanceTimers(5000);
    expect(screen.getByRole("timer", { name: "Time remaining" })).toHaveTextContent("00:05");
    expect(api.submitResults).not.toHaveBeenCalled();

    await advanceTimers(5000);
    expect(api.submitResults).toHaveBeenCalledTimes(1);
    expect(api.submitResults).toHaveBeenCalledWith(SESSION_ID, {});
    expect(screen.getByText("Results route")).toBeInTheDocument();
    expect(readSessionTimer(SESSION_ID)).toBeNull();

    // Advancing further cannot double-submit once the first submit succeeded.
    await advanceTimers(5000);
    expect(api.submitResults).toHaveBeenCalledTimes(1);
  });

  it("keeps the expired banner and timer marker intact when auto-submit fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        timer_expires_at: "2026-12-26T12:00:05.000Z",
      }),
    );
    writeSessionTimer(SESSION_ID, 77);
    vi.mocked(api.submitResults).mockRejectedValueOnce(new Error("network down"));
    await renderLoadedSession();

    expect(screen.getByRole("timer", { name: "Time remaining" })).toHaveTextContent("00:05");
    await advanceTimers(5000);

    expect(api.submitResults).toHaveBeenCalledTimes(1);
    expect(screen.getByText("network down")).toBeInTheDocument();
    expect(
      screen.getByText("Time is up. Submit your answers to finish."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit now" })).toBeEnabled();
    expect(screen.getByRole("timer", { name: "Time remaining" })).toHaveTextContent("00:00");
    expect(readSessionTimer(SESSION_ID)).toBe(77);
    expect(screen.getByText("Prompt q1")).toBeInTheDocument();

    // Expired state and the legacy marker/deadline stay until submission succeeds.
    await advanceTimers(3000);
    expect(screen.getByText("Time is up. Submit your answers to finish.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit now" })).toBeEnabled();
    expect(readSessionTimer(SESSION_ID)).toBe(77);
  });

  it("does not auto-retry a failed expired session and submits once via Submit now", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        timer_expires_at: "2026-12-26T12:00:05.000Z",
      }),
    );
    writeSessionTimer(SESSION_ID, 55);
    vi.mocked(api.submitResults)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ results: [] });
    await renderLoadedSession();

    await advanceTimers(5000);
    expect(api.submitResults).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Time is up. Submit your answers to finish.")).toBeInTheDocument();

    // Repeated interval ticks after failure must not trigger more auto-submits.
    await advanceTimers(10000);
    expect(api.submitResults).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Time is up. Submit your answers to finish.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Submit now" }));
    await flushPromises();

    expect(api.submitResults).toHaveBeenCalledTimes(2);
    expect(api.submitResults).toHaveBeenLastCalledWith(SESSION_ID, {});
    expect(screen.getByText("Results route")).toBeInTheDocument();
    expect(screen.getByTestId("location-path")).toHaveTextContent(
      `/sessions/${SESSION_ID}/results`,
    );
    expect(readSessionTimer(SESSION_ID)).toBeNull();
  });

  it("freezes answer inputs, choice keys, and draft saves after expiry, then retries Submit now unchanged", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    const items = [makeItem("q1"), makeItem("q2")];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        timer_expires_at: "2026-12-26T12:00:05.000Z",
      }),
    );
    vi.mocked(api.submitResults)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ results: [] });
    await renderLoadedSession();

    // Answer before expiry, then let the draft save settle.
    fireEvent.click(screen.getByRole("radio", { name: /Option B/ }));
    await flushPromises();
    expect(api.saveDraft).toHaveBeenCalledWith(
      SESSION_ID,
      { q1: "Option B" },
      { current_index: 0, flags: [] },
    );
    vi.mocked(api.saveDraft).mockClear();

    await advanceTimers(5000);
    expect(api.submitResults).toHaveBeenCalledTimes(1);
    expect(api.submitResults).toHaveBeenCalledWith(SESSION_ID, { q1: "Option B" });
    expect(screen.getByText("Answers are locked.")).toBeInTheDocument();

    // Options, clear, and choice keys cannot change answers after expiry.
    expect(screen.getByRole("radio", { name: /Option A/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Option B/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Option C/ })).toBeDisabled();
    fireEvent.keyDown(window, { key: "1" });
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Question actions"));
    expect(screen.getByRole("button", { name: "Clear answer" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "Escape" });

    // Navigation and flags remain available, but no draft writes are queued.
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Flag question" }));
    expect(screen.getByRole("button", { name: "Unflag question" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await advanceTimers(1000);
    expect(api.saveDraft).not.toHaveBeenCalled();

    // Submit now retries with the same frozen answer set.
    fireEvent.click(screen.getByRole("button", { name: "Submit now" }));
    await flushPromises();
    expect(api.submitResults).toHaveBeenCalledTimes(2);
    expect(api.submitResults).toHaveBeenLastCalledWith(SESSION_ID, { q1: "Option B" });
    expect(screen.getByText("Results route")).toBeInTheDocument();
  });

  it("locks inputs when the backend reports a locked draft snapshot", async () => {
    const items = [makeItem("q1")];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    vi.mocked(api.saveDraft).mockResolvedValueOnce({ ok: true, locked: true });
    renderSession();
    await screen.findByText("Prompt q1");

    fireEvent.click(screen.getByRole("radio", { name: /Option A/ }));
    expect(await screen.findByText("Answers are locked.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Option A/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Option B/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Submit now" })).toBeEnabled();
    expect(screen.getByText("1 of 1 answered")).toBeInTheDocument();

    // Further clicks and choice keys cannot alter the locked answer.
    fireEvent.click(screen.getByRole("radio", { name: /Option B/ }));
    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByRole("radio", { name: /Option A/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(api.submitResults).not.toHaveBeenCalled();
  });

  it("freezes a short-answer input and Check answer after timer expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    writeSessionMode(SESSION_ID, "instant");
    const items = [
      makeItem("q1", { type: "short", options: [], answer: "Binary search" }),
    ];
    vi.mocked(api.getSession).mockResolvedValue(
      makePayload(items, {
        timer_expires_at: "2026-12-26T12:00:05.000Z",
      }),
    );
    vi.mocked(api.submitResults).mockRejectedValueOnce(new Error("network down"));
    await renderLoadedSession();

    const input = screen.getByLabelText("Your answer");
    fireEvent.change(input, { target: { value: "Binary" } });
    await advanceTimers(5000);

    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check answer" })).toBeDisabled();
    expect(screen.getByText("1 of 1 answered")).toBeInTheDocument();
    // A programmatic change after expiry is ignored as well.
    fireEvent.change(input, { target: { value: "Binary search" } });
    expect(input).toHaveValue("Binary");
  });

  it("shows per-option feedback in instant feedback only after reveal", async () => {
    writeSessionMode(SESSION_ID, "instant");
    const items = [
      makeItem("q1", {
        option_feedback: {
          "Option A": "Option A is the right choice.",
          "Option B": "Option B leaks the buffer.",
        },
      }),
    ];
    vi.mocked(api.getSession).mockResolvedValue(makePayload(items));
    renderSession();
    await screen.findByText("Prompt q1");
    expect(screen.queryByText("Option B leaks the buffer.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Option B/ }));
    expect(await screen.findByText("Not quite")).toBeInTheDocument();
    expect(screen.getByText("Option A is the right choice.")).toBeInTheDocument();
    expect(screen.getByText("Option B leaks the buffer.")).toBeInTheDocument();
  });
});
