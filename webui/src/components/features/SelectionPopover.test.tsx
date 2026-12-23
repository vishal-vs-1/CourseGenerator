/* Behavior tests for the selection toolbar: highlight save (color + note),
 * Explain/Simplify inline answers, Ask handoff, Card creation, Copy feedback,
 * validation, and touch-friendly button sizing. `api` and clipboard are mocked;
 * no network is used. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { AskResponse } from "../../types";
import { SelectionPopover } from "./SelectionPopover";
import type { SelectionPopoverProps } from "./SelectionPopover";

vi.mock("../../api", () => ({
  api: {
    createHighlight: vi.fn(),
    askCourse: vi.fn(),
    createCustomFlashcard: vi.fn(),
  },
}));

const QUOTE = "Energy is conserved in every closed system.";

/** Build required props with spies; overrides adjust individual callbacks. */
function makeProps(overrides: Partial<SelectionPopoverProps> = {}): SelectionPopoverProps {
  return {
    courseId: "course-1",
    topicId: "topic-1",
    sectionIndex: 2,
    quote: `  ${QUOTE}  `,
    position: { x: 200, y: 200 },
    onClose: vi.fn(),
    onSaved: vi.fn(),
    onAsk: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

/** Build a grounded AskResponse mentioning the quote. */
function makeAskResponse(answer: string): AskResponse {
  return {
    course_id: "course-1",
    thread_id: "thread-1",
    thread_title: "Thread",
    answer,
    citations: [
      {
        source_id: "s1",
        segment_id: "seg1",
        title: "Physics lecture",
        ts: "2:10",
        page: null,
        excerpt: "Conservation laws",
      },
      {
        source_id: "s2",
        segment_id: "seg2",
        title: "Course notes",
        ts: null,
        page: 4,
        excerpt: "Closed systems",
      },
    ],
    grounded: true,
    messages: [],
  };
}

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  vi.mocked(api.createHighlight).mockResolvedValue({
    highlight: {
      id: "h1",
      course_id: "course-1",
      topic_id: "topic-1",
      section_index: 2,
      quote: QUOTE,
      note_text: "",
      color: "yellow",
      created_at: "2026-01-01T00:00:00Z",
    },
  });
  vi.mocked(api.askCourse).mockResolvedValue(makeAskResponse("Simple explanation."));
  vi.mocked(api.createCustomFlashcard).mockResolvedValue({
    card: {
      id: "c1",
      front: QUOTE,
      back: "Answer",
      topic_id: "topic-1",
      topic_title: "Topic",
      source: "custom",
      state: {
        ease_factor: 2.5,
        interval_days: 0,
        repetitions: 0,
        next_review_at: null,
        last_rating: null,
      },
      due: true,
    },
  });
});

describe("SelectionPopover", () => {
  it("offers five highlight colors and saves the chosen color with an optional note", async () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    for (const label of ["Yellow", "Green", "Blue", "Pink", "Purple"]) {
      expect(screen.getByRole("button", { name: `Highlight color ${label}` })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: "Highlight color Purple" }));
    fireEvent.change(screen.getByLabelText("Personal note"), {
      target: { value: "  Remember this for the exam  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Highlight" }));

    await waitFor(() =>
      expect(api.createHighlight).toHaveBeenCalledWith("course-1", {
        topic_id: "topic-1",
        quote: QUOTE,
        section_index: 2,
        color: "purple",
        note_text: "Remember this for the exam",
      }),
    );
    expect(props.onSaved).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onToast).toHaveBeenCalledWith("Highlight saved", "success");
  });

  it("shows a highlight error inline and keeps the toolbar open", async () => {
    vi.mocked(api.createHighlight).mockRejectedValueOnce(new Error("save failed"));
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Highlight" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("save failed");
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("runs Explain inline with loading state, answer text, and citations", async () => {
    let resolveAsk: (value: AskResponse) => void = () => undefined;
    vi.mocked(api.askCourse).mockReturnValueOnce(
      new Promise<AskResponse>((resolve) => {
        resolveAsk = resolve;
      }),
    );
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Explain" }));

    expect(api.askCourse).toHaveBeenCalledWith("course-1", {
      question: `Explain this passage simply: "${QUOTE}"`,
      topic_id: "topic-1",
    });
    expect(screen.getByText("Explaining…")).toBeInTheDocument();
    // Every toolbar action is disabled while the request is in flight.
    const toolbar = screen.getByRole("toolbar", { name: "Selection actions" });
    for (const button of within(toolbar).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }

    resolveAsk(makeAskResponse("Energy stays constant."));
    expect(await screen.findByText("Energy stays constant.")).toBeInTheDocument();
    expect(screen.getByText("2 citations")).toBeInTheDocument();
    expect(screen.getByText("Physics lecture · 2:10")).toBeInTheDocument();
    expect(screen.getByText("Course notes · p. 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Explain" })).not.toBeDisabled();
  });

  it("runs Simplify with the simplify prompt and surfaces request errors", async () => {
    vi.mocked(api.askCourse).mockRejectedValueOnce(new Error("gateway offline"));
    render(<SelectionPopover {...makeProps()} />);

    fireEvent.click(screen.getByRole("button", { name: "Simplify" }));
    expect(api.askCourse).toHaveBeenCalledWith("course-1", {
      question: `Simplify this passage: "${QUOTE}"`,
      topic_id: "topic-1",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("gateway offline");
    expect(screen.getByText("Simplified")).toBeInTheDocument();
  });

  it("hands the quote to Ask and closes the popover", () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(props.onAsk).toHaveBeenCalledWith(QUOTE);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("disables Ask when no onAsk handler is supplied", () => {
    render(<SelectionPopover {...makeProps({ onAsk: undefined })} />);
    expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
  });

  it("copies the quote with visual feedback", async () => {
    render(<SelectionPopover {...makeProps()} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(QUOTE));
    expect(await screen.findByRole("button", { name: "Copied ✓" })).toBeInTheDocument();
  });

  it("creates a flashcard with prefilled front, editable back, and front validation", async () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Card" }));
    const front = screen.getByLabelText("Front");
    const back = screen.getByLabelText("Back");
    expect(front).toHaveValue(QUOTE);
    expect(back).toHaveValue("");

    // Empty front is rejected before calling the API.
    fireEvent.change(front, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save card" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add a front");
    expect(api.createCustomFlashcard).not.toHaveBeenCalled();

    fireEvent.change(front, { target: { value: "Updated front" } });
    fireEvent.change(back, { target: { value: "Answer text" } });
    fireEvent.click(screen.getByRole("button", { name: "Save card" }));

    await waitFor(() =>
      expect(api.createCustomFlashcard).toHaveBeenCalledWith("course-1", {
        front: "Updated front",
        back: "Answer text",
        topic_id: "topic-1",
      }),
    );
    expect(await screen.findByText("Flashcard saved ✓")).toBeInTheDocument();
    expect(screen.getByLabelText("Front")).toHaveValue(QUOTE);
    expect(screen.getByLabelText("Back")).toHaveValue("");
    expect(props.onToast).toHaveBeenCalledWith("Flashcard saved", "success");
  });

  it("uses touch-friendly targets for every toolbar action and color swatch", () => {
    render(<SelectionPopover {...makeProps()} />);
    const toolbar = screen.getByRole("toolbar", { name: "Selection actions" });
    const buttons = within(toolbar).getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      "Highlight",
      "Explain",
      "Simplify",
      "Ask",
      "Card",
      "Copy",
    ]);
    for (const button of buttons) expect(button.className).toContain("min-h-9");
    const swatchGroup = screen.getByRole("group", { name: "Highlight color" });
    for (const swatch of within(swatchGroup).getAllByRole("button")) {
      expect(swatch.className).toContain("h-9");
      expect(swatch.className).toContain("w-9");
    }
  });

  it("closes on Escape", () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
