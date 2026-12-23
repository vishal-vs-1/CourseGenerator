/* Behavior tests for TopicReader: honest notes-error state vs "being
 * prepared", optimistic Mark complete with rollback, reading-position restore
 * and throttled save, and the focus-mode toggle. Child data hooks (`api`) are
 * mocked; ReactMarkdown/lucide and localStorage run in jsdom. */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { Note, TopicSummary } from "../../types";
import { TopicReader } from "./TopicReader";
import type { TopicReaderProps } from "./TopicReader";

vi.mock("../../api", () => ({
  api: {
    setTopicComplete: vi.fn(),
    listHighlights: vi.fn(),
    getPersonalNote: vi.fn(),
    savePersonalNote: vi.fn(),
    getTopicReferences: vi.fn(),
    extendQuiz: vi.fn(),
  },
}));

/** Build a topic summary with defaults suitable for the notes-error cases. */
function makeTopic(overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: "t1",
    title: "Topic One",
    summary: "A short topic summary",
    position: 0,
    subtopics: 1,
    has_note: true,
    status: "not_started",
    accuracy: null,
    answered: 0,
    total: 3,
    mastered: 0,
    missed: 0,
    topic_quiz_best_score: null,
    topic_quiz_latest_score: null,
    topic_quiz_count: 0,
    manually_completed: false,
    ...overrides,
  };
}

/** Build a minimal generated note for tests that need the note branch. */
function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    topic_id: "t1",
    summary: "Summary of the topic.",
    sections: [{ heading: "First section", body: "Some **markdown** body text." }],
    examples: [],
    key_points: ["A takeaway"],
    diagram: null,
    prompt_version: "v1",
    ...overrides,
  };
}

/** Build required TopicReader props around a topic and note. */
function makeProps(overrides: Partial<TopicReaderProps> = {}): TopicReaderProps {
  return {
    courseId: "course-1",
    topic: makeTopic(),
    topicIndex: 0,
    topicsCount: 2,
    note: null,
    notesLoaded: true,
    minutes: null,
    prevTopic: null,
    nextTopic: null,
    bookmarked: false,
    onToggleBookmark: vi.fn(),
    onSelectTopic: vi.fn(),
    focusMode: false,
    onToggleFocusMode: vi.fn(),
    startingQuiz: false,
    topicQuizCount: 3,
    onQuizTopic: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenAsk: vi.fn(),
    onOpenReference: vi.fn(),
    highlightsRefreshKey: 0,
    onHighlightsChanged: vi.fn(),
    onQuestionsExtended: vi.fn(),
    onTopicStatusChanged: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

/** Render TopicReader inside the router context needed by the Flashcards link. */
function renderReader(props: TopicReaderProps) {
  return render(
    <MemoryRouter>
      <TopicReader {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.mocked(api.setTopicComplete).mockResolvedValue({
    ok: true,
    topic_id: "t1",
    completed: true,
  });
  vi.mocked(api.listHighlights).mockResolvedValue({ highlights: [] });
  vi.mocked(api.getPersonalNote).mockResolvedValue({
    topic_id: "t1",
    content: "",
    updated_at: null,
  });
  vi.mocked(api.savePersonalNote).mockResolvedValue({
    topic_id: "t1",
    content: "",
    updated_at: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TopicReader notes states", () => {
  it("shows a clear error with working Retry when notes failed to load", () => {
    const onRetryNotes = vi.fn();
    renderReader(
      makeProps({
        notesLoaded: true,
        notesError: "Notes request failed (500)",
        onRetryNotes,
      }),
    );

    expect(screen.getByText("Couldn't load notes")).toBeInTheDocument();
    expect(screen.getByText("Notes request failed (500)")).toBeInTheDocument();
    expect(screen.queryByText(/still being prepared/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Loading notes/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryNotes).toHaveBeenCalledTimes(1);
  });

  it("prefers the error card even before notesLoaded flips true", () => {
    renderReader(
      makeProps({
        notesLoaded: false,
        notesError: "Network down",
        onRetryNotes: vi.fn(),
      }),
    );
    expect(screen.getByText("Couldn't load notes")).toBeInTheDocument();
    expect(screen.queryByText(/still being prepared/)).not.toBeInTheDocument();
  });

  it("only claims notes are being prepared when no error exists and notes settled", () => {
    renderReader(makeProps({ notesLoaded: true, notesError: null }));
    expect(screen.getByText(/still being prepared/)).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load notes")).not.toBeInTheDocument();
  });

  it("respects the optional notesLoading prop and keeps loading distinct from prepared", () => {
    const { rerender } = renderReader(
      makeProps({ notesLoaded: true, notesLoading: true }),
    );
    expect(screen.getByText("Loading notes…")).toBeInTheDocument();
    expect(screen.queryByText(/still being prepared/)).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <TopicReader {...makeProps({ notesLoaded: true, notesLoading: false })} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/still being prepared/)).toBeInTheDocument();
  });
});

describe("TopicReader mark complete", () => {
  it("optimistically toggles completion and confirms through the API", async () => {
    let resolveComplete: (value: { ok: boolean; topic_id: string; completed: boolean }) => void =
      () => undefined;
    vi.mocked(api.setTopicComplete).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveComplete = resolve;
      }),
    );
    const props = makeProps({ topic: makeTopic({ manually_completed: false }) });
    renderReader(props);

    const button = screen.getByRole("button", { name: "Mark complete" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);

    // Optimistic state appears immediately while the request is in flight.
    expect(screen.getByRole("button", { name: "Completed" })).toBeDisabled();
    expect(api.setTopicComplete).toHaveBeenCalledWith("course-1", "t1", true);
    expect(screen.getByText("Marked complete by you")).toBeInTheDocument();

    await act(async () => {
      resolveComplete({ ok: true, topic_id: "t1", completed: true });
    });

    await waitFor(() => expect(props.onTopicStatusChanged).toHaveBeenCalledTimes(1));
    expect(props.onToast).toHaveBeenCalledWith("Topic marked complete", "success");
    expect(screen.getByRole("button", { name: "Completed" })).not.toBeDisabled();
  });

  it("rolls back and reports an error toast when the API fails", async () => {
    let rejectComplete: (reason: Error) => void = () => undefined;
    vi.mocked(api.setTopicComplete).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectComplete = reject;
      }),
    );
    const props = makeProps({ topic: makeTopic({ manually_completed: false }) });
    renderReader(props);

    fireEvent.click(screen.getByRole("button", { name: "Mark complete" }));
    expect(screen.getByRole("button", { name: "Completed" })).toBeInTheDocument();

    await act(async () => {
      rejectComplete(new Error("server down"));
    });

    await waitFor(() =>
      expect(props.onToast).toHaveBeenCalledWith(
        "Couldn't update topic status: server down",
        "error",
      ),
    );
    expect(screen.getByRole("button", { name: "Mark complete" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(props.onTopicStatusChanged).not.toHaveBeenCalled();
  });

  it("shows the manually completed state from the topic and unmarks on click", async () => {
    const props = makeProps({
      topic: makeTopic({ status: "complete", manually_completed: true }),
    });
    renderReader(props);

    expect(screen.getByRole("button", { name: "Completed" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("Marked complete by you")).toBeInTheDocument();
    expect(screen.getByText(/You marked this topic complete/)).toBeInTheDocument();

    vi.mocked(api.setTopicComplete).mockResolvedValueOnce({
      ok: true,
      topic_id: "t1",
      completed: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "Completed" }));
    await waitFor(() =>
      expect(api.setTopicComplete).toHaveBeenCalledWith("course-1", "t1", false),
    );
    expect(await screen.findByRole("button", { name: "Mark complete" })).toBeInTheDocument();
  });
});

describe("TopicReader reading position and focus mode", () => {
  it("restores the saved scroll ratio once the note is available", async () => {
    window.localStorage.setItem("cg-scroll:course-1", JSON.stringify({ t1: 0.5 }));
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    renderReader(makeProps({ note: makeNote(), topic: makeTopic() }));

    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({ top: 600, behavior: "auto" }),
    );
  });

  it("scrolls to the top when the new topic has no saved ratio", async () => {
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    renderReader(makeProps({ note: makeNote(), topic: makeTopic({ id: "t2" }) }));
    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" }),
    );
  });

  it("saves the scroll ratio for the active topic (throttled)", async () => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 600 });

    renderReader(makeProps({ note: makeNote(), topic: makeTopic({ id: "t-save" }) }));
    await waitFor(() => expect(api.getPersonalNote).toHaveBeenCalled());

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });

    await waitFor(
      () => {
        const raw = window.localStorage.getItem("cg-scroll:course-1");
        expect(raw).toContain('"t-save":0.5');
      },
      { timeout: 1500 },
    );
  });

  it("keeps the focus-mode toggle visible and reports clicks", () => {
    const onToggleFocusMode = vi.fn();
    renderReader(makeProps({ focusMode: false, onToggleFocusMode }));
    const toggle = screen.getByRole("button", { name: "Focus mode" });
    fireEvent.click(toggle);
    expect(onToggleFocusMode).toHaveBeenCalledTimes(1);
  });
});
