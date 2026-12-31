/* Behavior tests for TopicReader: honest notes-error state vs "being
 * prepared", optimistic Mark complete with rollback, reading-position restore
 * and throttled save, and the focus-mode toggle. Child data hooks (`api`) are
 * mocked; ReactMarkdown/lucide and localStorage run in jsdom. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { Note, TopicSummary } from "../../types";
import { getCoverPreset } from "../dashboard/coverPresets";
import { TopicReader } from "./TopicReader";
import type { TopicReaderProps } from "./TopicReader";
import { TOPIC_READ_EVENT } from "./readingPosition";

vi.mock("../../api", () => ({
  api: {
    setTopicComplete: vi.fn(),
    setTopicRead: vi.fn(),
    listHighlights: vi.fn(),
    listStickyNotes: vi.fn(),
    createHighlight: vi.fn(),
    removeHighlight: vi.fn(),
    createStickyNote: vi.fn(),
    updateStickyNote: vi.fn(),
    deleteStickyNote: vi.fn(),
    getPersonalNote: vi.fn(),
    savePersonalNote: vi.fn(),
    getTopicReferences: vi.fn(),
    extendQuiz: vi.fn(),
  },
}));

/** Topic summary plus the per-topic quiz history fields under test. */
type TestTopic = TopicSummary & {
  topic_quiz_latest_correct: number | null;
  topic_quiz_latest_total: number | null;
  topic_quiz_best_correct: number | null;
  topic_quiz_best_total: number | null;
};

/** Build a topic summary with defaults suitable for the notes-error cases. */
function makeTopic(overrides: Partial<TestTopic> = {}): TestTopic {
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
    courseTitle: "Course One",
    coverColor: null,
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
  vi.mocked(api.setTopicRead).mockResolvedValue({
    ok: true,
    topic_id: "t1",
    completed: true,
  });
  vi.mocked(api.listHighlights).mockResolvedValue({ highlights: [] });
  vi.mocked(api.listStickyNotes).mockResolvedValue({ sticky_notes: [] });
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
  vi.mocked(api.getTopicReferences).mockResolvedValue({ topic_id: "t1", items: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TopicReader notes states", () => {
  it("paints saved highlight ranges onto the rendered note text", async () => {
    const registry = new Map<string, unknown>();
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal("CSS", { highlights: registry });
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.mocked(api.listHighlights).mockResolvedValue({
      highlights: [
        {
          id: "h1",
          course_id: "course-1",
          topic_id: "t1",
          section_index: 0,
          quote: "Some markdown body text.",
          color: "yellow",
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    });

    renderReader(makeProps({ note: makeNote(), notesLoaded: true }));

    await waitFor(() => expect(registry.has("note-highlight-yellow")).toBe(true));
    const highlight = registry.get("note-highlight-yellow") as FakeHighlight;
    expect(
      highlight.ranges.map((range) => range.toString().replace(/\s+/g, " ").trim()),
    ).toContain("Some markdown body text.");
  });

  it("renders a sticky note marker at the quote and edits/deletes it inline", async () => {
    const note = makeNote();
    const sticky = {
      id: "sn1",
      course_id: "course-1",
      topic_id: "t1",
      section_index: 0,
      quote: "Some markdown body text.",
      note_text: "Initial note",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };
    const onHighlightsChanged = vi.fn();
    vi.mocked(api.listStickyNotes).mockResolvedValue({ sticky_notes: [sticky] });
    vi.mocked(api.updateStickyNote).mockResolvedValue({
      sticky_note: { ...sticky, note_text: "Updated note" },
    });
    vi.mocked(api.deleteStickyNote).mockResolvedValue({ ok: true });

    renderReader(
      makeProps({
        note,
        notesLoaded: true,
        onHighlightsChanged,
      }),
    );

    const marker = await screen.findByRole("button", { name: /Open sticky note/ });
    // Bare note glyph in absolute document coords glued to the quote while
    // scrolling (no surrounding square/background/outline box).
    expect(marker.className).toContain("sticky-note-marker");
    expect(marker.className).toContain("h-3");
    expect(marker.className).toContain("w-3");
    expect(marker.className).toContain("absolute");
    expect(marker.className).not.toContain("fixed");
    expect(marker.className).not.toContain("bg-");
    expect(marker.className.split(/\s+/)).not.toContain("border");
    expect(marker.querySelector("svg")?.getAttribute("class")).toContain("h-3");
    expect(marker.style.left).toBe("-2px");
    expect(marker.style.top).toBe("-3px");
    fireEvent.click(marker);
    const dialog = await screen.findByRole("dialog", { name: "Sticky note" });
    // The quoted passage lives in a hover/focus tooltip, not a visible line.
    const info = within(dialog).getByRole("button", { name: "Show quoted passage" });
    const tooltip = within(dialog).getByRole("tooltip");
    expect(info).toHaveAttribute("aria-describedby", tooltip.id);
    expect(tooltip).toHaveTextContent(sticky.quote);
    expect(tooltip.className).toContain("hidden");
    expect(tooltip.className).toContain("group-hover:block");
    // Compact footer: icon-only delete and compact Save button.
    const deleteButton = within(dialog).getByRole("button", { name: "Delete" });
    expect(deleteButton.className).toContain("h-7");
    expect(deleteButton.className).toContain("w-7");
    expect(deleteButton.textContent?.trim()).toBe("");
    const saveButton = within(dialog).getByRole("button", { name: "Save note" });
    expect(saveButton.className).toContain("h-7");
    const field = within(dialog).getByLabelText("Sticky note");
    expect(field).toHaveValue("Initial note");

    fireEvent.change(field, { target: { value: "Updated note" } });
    fireEvent.click(saveButton);
    await waitFor(() =>
      expect(api.updateStickyNote).toHaveBeenCalledWith("sn1", {
        note_text: "Updated note",
      }),
    );
    await waitFor(() => expect(onHighlightsChanged).toHaveBeenCalledTimes(1));

    fireEvent.click(deleteButton);
    await waitFor(() => expect(api.deleteStickyNote).toHaveBeenCalledWith("sn1"));
    await waitFor(() => expect(onHighlightsChanged).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Sticky note" })).not.toBeInTheDocument(),
    );
  });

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
  it("optimistically toggles completion, broadcasts the event, and confirms through the API", async () => {
    let resolveComplete: (value: { ok: boolean; topic_id: string; completed: boolean }) => void =
      () => undefined;
    vi.mocked(api.setTopicRead).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveComplete = resolve;
      }),
    );
    const events: Array<{ topicId: string; read: boolean }> = [];
    const listener = (event: Event) => {
      events.push((event as CustomEvent<{ topicId: string; read: boolean }>).detail);
    };
    window.addEventListener(TOPIC_READ_EVENT, listener);
    const props = makeProps({ topic: makeTopic({ manually_completed: false, read: false }) });
    renderReader(props);

    const button = screen.getByRole("button", { name: "Mark as read" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);

    // Optimistic state and broadcast happen immediately while in flight.
    expect(screen.getByRole("button", { name: "Read" })).toBeDisabled();
    expect(document.querySelector(".tick-draw")).not.toBeNull();
    expect(api.setTopicRead).toHaveBeenCalledWith("course-1", "t1", true);
    expect(events).toEqual([{ topicId: "t1", read: true }]);

    await act(async () => {
      resolveComplete({ ok: true, topic_id: "t1", completed: true });
    });

    await waitFor(() => expect(props.onTopicStatusChanged).toHaveBeenCalledTimes(1));
    // Success relies on the animated check + Read label rather than a toast.
    expect(props.onToast).not.toHaveBeenCalledWith("Marked as read", "success");
    expect(screen.getByRole("button", { name: "Read" })).not.toBeDisabled();
    expect(events).toEqual([{ topicId: "t1", read: true }]);
    window.removeEventListener(TOPIC_READ_EVENT, listener);
  });

  it("rolls back optimistic state and broadcasts the rollback when the API fails", async () => {
    let rejectComplete: (reason: Error) => void = () => undefined;
    vi.mocked(api.setTopicRead).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectComplete = reject;
      }),
    );
    const props = makeProps({ topic: makeTopic({ manually_completed: false, read: false }) });
    renderReader(props);

    const events: Array<{ topicId: string; read: boolean }> = [];
    const listener = (event: Event) => {
      events.push((event as CustomEvent<{ topicId: string; read: boolean }>).detail);
    };
    window.addEventListener(TOPIC_READ_EVENT, listener);
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    expect(screen.getByRole("button", { name: "Read" })).toBeInTheDocument();

    await act(async () => {
      rejectComplete(new Error("server down"));
    });

    await waitFor(() =>
      expect(props.onToast).toHaveBeenCalledWith(
        "Couldn't update reading status: server down",
        "error",
      ),
    );
    expect(screen.getByRole("button", { name: "Mark as read" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(events).toEqual([
      { topicId: "t1", read: true },
      { topicId: "t1", read: false },
    ]);
    expect(props.onTopicStatusChanged).not.toHaveBeenCalled();
    window.removeEventListener(TOPIC_READ_EVENT, listener);
  });

  it("shows the manually completed state from the topic and toggles it back to unread", async () => {
    const props = makeProps({
      topic: makeTopic({ status: "complete", manually_completed: true, read: true }),
    });
    renderReader(props);

    const readButton = screen.getByRole("button", { name: "Read" });
    expect(readButton).toHaveAttribute("aria-pressed", "true");
    expect(readButton.querySelector(".tick-draw")).not.toBeNull();
    expect(readButton).toHaveAttribute("title", "Mark as unread");

    vi.mocked(api.setTopicRead).mockResolvedValueOnce({
      ok: true,
      topic_id: "t1",
      completed: false,
    });
    fireEvent.click(readButton);
    await waitFor(() =>
      expect(api.setTopicRead).toHaveBeenCalledWith("course-1", "t1", false),
    );
    expect(await screen.findByRole("button", { name: "Mark as read" })).toBeInTheDocument();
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
    await screen.findByText("Summary of the topic.");

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });

    await waitFor(
      () => {
        const raw = window.localStorage.getItem("cg-scroll:course-1");
        expect(raw).toContain('"ratio":0.5');
      },
      { timeout: 1500 },
    );
  });

  it("keeps the focus-mode toggle in the More menu and reports clicks", async () => {
    const onToggleFocusMode = vi.fn();
    renderReader(makeProps({ focusMode: false, onToggleFocusMode }));
    fireEvent.click(screen.getByLabelText("More reading actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Focus mode" }));
    expect(onToggleFocusMode).toHaveBeenCalledTimes(1);
  });

  it("shows reading minutes near the lesson heading when available", () => {
    renderReader(makeProps({ note: makeNote(), minutes: 6 }));
    expect(screen.getByText("6 min read")).toBeInTheDocument();
  });

  it("retries restoring the saved position after notes arrive", async () => {
    window.localStorage.setItem("cg-scroll:course-1", JSON.stringify({ t1: 0.5 }));
    const scrollTo = vi.mocked(window.scrollTo);
    scrollTo.mockClear();
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });

    const base = makeProps({ topic: makeTopic({ id: "t1" }), note: null, notesLoaded: true });
    const { rerender } = renderReader(base);
    expect(scrollTo).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter>
        <TopicReader {...makeProps({ topic: makeTopic({ id: "t1" }), note: makeNote() })} />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({ top: 600, behavior: "auto" }),
    );
  });

  it("flushes the outgoing topic's snapshot instead of querying the next topic DOM", async () => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 600 });

    const oldTopic = makeTopic({ id: "t-old", title: "Old topic" });
    const { rerender } = renderReader(
      makeProps({
        topic: oldTopic,
        note: makeNote({ topic_id: "t-old" }),
      }),
    );
    await screen.findByText("Summary of the topic.");

    // The next topic renders and scrolls to the top before the old effect cleanup runs.
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
    rerender(
      <MemoryRouter>
        <TopicReader
          {...makeProps({
            topic: makeTopic({ id: "t-new", title: "New topic" }),
            note: makeNote({ topic_id: "t-new" }),
          })}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      const raw = window.localStorage.getItem("cg-scroll:course-1");
      expect(raw).not.toBeNull();
      const saved = JSON.parse(raw ?? "{}") as Record<string, { ratio: number }>;
      expect(saved["t-old"]?.ratio).toBeCloseTo(0.5, 2);
    });
  });

  it("anchors reading positions to examples and key takeaways sections", async () => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 3000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 900 });

    const note = makeNote({
      topic_id: "t-anchor",
      examples: [{ title: "Worked", body: "Example body" }],
    });
    renderReader(
      makeProps({ topic: makeTopic({ id: "t-anchor" }), note }),
    );
    await screen.findByText("Summary of the topic.");

    const metrics: Record<string, { top: number; height: number }> = {
      "note-section-0": { top: 100, height: 500 },
      "note-examples": { top: 800, height: 600 },
      "note-key-takeaways": { top: 1500, height: 500 },
    };
    for (const [id, rect] of Object.entries(metrics)) {
      const element = document.getElementById(id);
      expect(element).not.toBeNull();
      element!.getBoundingClientRect = () =>
        ({
          x: 0,
          y: rect.top - window.scrollY,
          top: rect.top - window.scrollY,
          left: 0,
          right: 0,
          bottom: 0,
          width: 0,
          height: rect.height,
          toJSON: () => ({}),
        }) as DOMRect;
    }

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    await waitFor(
      () => {
        const raw = window.localStorage.getItem("cg-scroll:course-1");
        const saved = JSON.parse(raw ?? "{}") as Record<
          string,
          { sectionId?: string; sectionRatio?: number }
        >;
        expect(saved["t-anchor"]?.sectionId).toBe("note-examples");
        expect(saved["t-anchor"]?.sectionRatio).toBeCloseTo(100 / 600, 2);
      },
      { timeout: 1500 },
    );

    Object.defineProperty(window, "scrollY", { configurable: true, value: 1600 });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    await waitFor(
      () => {
        const raw = window.localStorage.getItem("cg-scroll:course-1");
        const saved = JSON.parse(raw ?? "{}") as Record<string, { sectionId?: string }>;
        expect(saved["t-anchor"]?.sectionId).toBe("note-key-takeaways");
      },
      { timeout: 1500 },
    );
  });
});

describe("TopicReader visible topic tests and navigation", () => {
  it("shows visible Test yourself/Flashcards near the heading, capped count, and footer actions without duplicate counters", async () => {
    const onQuizTopic = vi.fn();
    renderReader(
      makeProps({
        note: makeNote(),
        topic: makeTopic({ id: "t1" }),
        topicIndex: 0,
        topicsCount: 2,
        topicQuizCount: 150,
        onQuizTopic,
        prevTopic: makeTopic({ id: "t0", title: "Previous topic" }),
        nextTopic: makeTopic({ id: "t2", title: "Next topic" }),
      }),
    );

    // Heading actions show the actual included count (capped at 100).
    expect(screen.queryAllByRole("button", { name: "Test yourself · 150" })).toHaveLength(0);
    const cappedButtons = screen.getAllByRole("button", { name: "Test yourself · 100" });
    expect(cappedButtons.length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTitle("Test yourself with 100 practice questions").length).toBeGreaterThanOrEqual(2);
    const flashcardLinks = screen.getAllByRole("link", { name: "Flashcards" });
    expect(flashcardLinks.length).toBeGreaterThan(0);
    expect(flashcardLinks[0]).toHaveAttribute(
      "href",
      "/courses/course-1?tab=practice&area=flashcards&topic=t1",
    );
    fireEvent.click(cappedButtons[0]);
    expect(onQuizTopic).toHaveBeenCalledTimes(1);

    // Footer row contains Previous, Mark as read, Test yourself, Next.
    const footer = screen.getByLabelText("Reading actions");
    expect(within(footer).getByRole("button", { name: /Previous/ })).toBeInTheDocument();
    expect(within(footer).getByRole("button", { name: "Mark as read" })).toBeInTheDocument();
    expect(within(footer).getByRole("button", { name: "Test yourself · 100" })).toBeInTheDocument();
    expect(within(footer).getByRole("button", { name: /Next/ })).toBeInTheDocument();

    // Duplicate position counters and the "01" index before the title are gone.
    expect(screen.queryByText("1 / 2")).not.toBeInTheDocument();
    const heading = screen.getByRole("heading", { level: 2, name: "Topic One" });
    expect(heading.previousElementSibling).toBeNull();

    // More menu still exposes the capped action.
    fireEvent.click(screen.getByLabelText("More reading actions"));
    expect(
      await screen.findByRole("menuitem", { name: "Quiz this topic (100)" }),
    ).toBeInTheDocument();
  });

  it("offers Generate questions for a topic without questions and opens the extension panel", async () => {
    renderReader(makeProps({ note: makeNote(), topicQuizCount: 0 }));

    const generateButtons = screen.getAllByRole("button", { name: "Generate questions" });
    expect(generateButtons.length).toBeGreaterThanOrEqual(2);
    const panel = document.getElementById("topic-extend");
    expect(panel).toBeInstanceOf(HTMLDetailsElement);
    const scrollIntoView = vi.fn();
    panel!.scrollIntoView = scrollIntoView;
    expect((panel as HTMLDetailsElement).open).toBe(false);

    fireEvent.click(generateButtons[0]);
    await waitFor(() => {
      expect((panel as HTMLDetailsElement).open).toBe(true);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    });
    expect(screen.queryByRole("button", { name: /Test yourself/ })).not.toBeInTheDocument();
  });

  it("shows the previous topic quiz result with Retry test or Practice again", () => {
    const onQuizTopic = vi.fn();
    const { rerender } = renderReader(
      makeProps({
        note: makeNote(),
        topic: makeTopic({
          topic_quiz_count: 1,
          topic_quiz_latest_correct: 2,
          topic_quiz_latest_total: 3,
        }),
        topicQuizCount: 3,
        onQuizTopic,
      }),
    );
    expect(screen.getByText("✓ 2/3 correct")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry test" }));
    expect(onQuizTopic).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <TopicReader
          {...makeProps({
            note: makeNote(),
            topic: makeTopic({
              topic_quiz_count: 2,
              topic_quiz_latest_correct: 3,
              topic_quiz_latest_total: 3,
            }),
            topicQuizCount: 3,
            onQuizTopic,
          })}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("✓ 3/3 correct")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Practice again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry test" })).not.toBeInTheDocument();
  });

  it("hides the previous result when the topic has not been attempted", () => {
    renderReader(
      makeProps({
        note: makeNote(),
        topic: makeTopic({
          topic_quiz_count: 0,
          topic_quiz_latest_correct: null,
          topic_quiz_latest_total: null,
        }),
      }),
    );
    expect(screen.queryByText(/correct$/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry test" })).not.toBeInTheDocument();
  });

  it("shows a compact sticky quick-action bar only for long lessons", () => {
    const nextTopic = makeTopic({ id: "t2", title: "Next topic" });
    const shortNote = makeNote({
      sections: [
        { heading: "One", body: "Short body." },
        { heading: "Two", body: "Short body." },
      ],
    });
    const { rerender } = renderReader(
      makeProps({ note: shortNote, topicQuizCount: 3, nextTopic }),
    );
    expect(screen.queryByRole("region", { name: "Lesson quick actions" })).not.toBeInTheDocument();

    // Three sections (>2) is enough for the compact sticky bar.
    const longNote = makeNote({
      sections: Array.from({ length: 3 }, (_, index) => ({
        heading: `Section ${index + 1}`,
        body: "Long lesson body.",
      })),
    });
    rerender(
      <MemoryRouter>
        <TopicReader
          {...makeProps({
            note: longNote,
            topicQuizCount: 3,
            nextTopic,
            coverColor: "teal",
          })}
        />
      </MemoryRouter>,
    );
    const bar = screen.getByRole("region", { name: "Lesson quick actions" });
    expect(bar).toHaveClass("liquid-glass", "liquid-glass-clear");
    expect(bar.style.getPropertyValue("--glass-tint")).toBe(getCoverPreset("teal")!.mid);
    expect(bar.style.getPropertyValue("--glass-glow")).toBe("");
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue({
      x: 50,
      y: 500,
      left: 50,
      top: 500,
      width: 200,
      height: 50,
      right: 250,
      bottom: 550,
      toJSON: () => ({}),
    });
    fireEvent.pointerMove(bar, { clientX: 130, clientY: 530, pointerType: "mouse" });
    expect(bar.style.getPropertyValue("--glass-x")).toBe("-2%");
    expect(bar.style.getPropertyValue("--glass-y")).toBe("2%");
    expect(bar.style.getPropertyValue("--glass-glow")).toBe("1");
    fireEvent.pointerLeave(bar);
    expect(bar.style.getPropertyValue("--glass-glow")).toBe("0");
    expect(within(bar).getByRole("button", { name: "Mark as read" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Test yourself · 3" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: /Next/ })).toBeInTheDocument();

    // Word-count-based long detection works above the 700-word threshold.
    const wordyNote = makeNote({
      sections: [
        {
          heading: "Only section",
          body: Array.from({ length: 720 }, () => "word").join(" "),
        },
      ],
    });
    rerender(
      <MemoryRouter>
        <TopicReader {...makeProps({ note: wordyNote, topicQuizCount: 3, nextTopic })} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("region", { name: "Lesson quick actions" })).toBeInTheDocument();
  });

  it("applies the wide reading width preference to the reader column", async () => {
    renderReader(makeProps({ note: makeNote() }));
    fireEvent.click(screen.getByRole("button", { name: "Reading display settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Wide reading width" }));
    await waitFor(() => {
      const column = document.querySelector(".reader-paper .mx-auto");
      expect(column?.className).toContain("max-w-[58rem]");
    });
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
  });
});

describe("TopicReader sources panel", () => {
  it("renders a single topic-sources panel and opens/lazy-loads it from More", async () => {
    renderReader(makeProps({ note: makeNote(), topic: makeTopic() }));
    expect(document.querySelectorAll("#topic-sources")).toHaveLength(1);

    fireEvent.click(screen.getByLabelText("More reading actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sources & references" }));

    await waitFor(() =>
      expect(api.getTopicReferences).toHaveBeenCalledWith("course-1", "t1"),
    );
    const panel = document.getElementById("topic-sources");
    expect(panel).toBeInstanceOf(HTMLDetailsElement);
    expect((panel as HTMLDetailsElement).open).toBe(true);
    // Matches the other reader disclosures: static downward chevron and no
    // detached card gap after the Highlights row.
    expect(panel).toHaveClass("border-t");
    expect(panel?.querySelector("summary svg")).not.toBeNull();
  });

  it("closes the More menu on Escape and outside click", async () => {
    renderReader(makeProps({ note: makeNote(), topic: makeTopic() }));
    fireEvent.click(screen.getByLabelText("More reading actions"));
    expect(
      await screen.findByRole("menu", { name: "More reading actions" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByRole("menu", { name: "More reading actions" }),
      ).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByLabelText("More reading actions"));
    expect(
      await screen.findByRole("menu", { name: "More reading actions" }),
    ).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    await waitFor(() =>
      expect(
        screen.queryByRole("menu", { name: "More reading actions" }),
      ).not.toBeInTheDocument(),
    );
  });
});
