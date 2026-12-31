/* Behavior tests for the selection toolbar: highlight save (color only),
 * transparent-swatch highlight removal, separate sticky-note creation, Ask
 * handoff, Card creation, no Copy/Explain/Simplify actions, validation, and
 * touch-friendly button sizing. `api` is mocked; no network is used. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import { SelectionPopover } from "./SelectionPopover";
import type { SelectionPopoverProps } from "./SelectionPopover";

vi.mock("../../api", () => ({
  api: {
    createHighlight: vi.fn(),
    removeHighlight: vi.fn(),
    createStickyNote: vi.fn(),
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
    highlightIds: ["h1"],
    onClose: vi.fn(),
    onSaved: vi.fn(),
    onAsk: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(api.createHighlight).mockResolvedValue({
    highlight: {
      id: "h1",
      course_id: "course-1",
      topic_id: "topic-1",
      section_index: 2,
      quote: QUOTE,
      color: "yellow",
      created_at: "2026-01-01T00:00:00Z",
    },
  });
  vi.mocked(api.removeHighlight).mockResolvedValue({ removed: 1 });
  vi.mocked(api.createStickyNote).mockResolvedValue({
    sticky_note: {
      id: "sn1",
      course_id: "course-1",
      topic_id: "topic-1",
      section_index: 2,
      quote: QUOTE,
      note_text: "Remember this for the exam",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  });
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
  it("applies a highlight immediately from a color swatch without a separate button", async () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    for (const label of ["Yellow", "Green", "Blue", "Pink", "Purple"]) {
      expect(screen.getByRole("button", { name: `Highlight ${label}` })).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: /^Highlight$/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Personal note")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Highlight Purple" }));

    await waitFor(() =>
      expect(api.createHighlight).toHaveBeenCalledWith("course-1", {
        topic_id: "topic-1",
        quote: QUOTE,
        section_index: 2,
        color: "purple",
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

    fireEvent.click(screen.getByRole("button", { name: "Highlight Yellow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("save failed");
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("removes overlapping highlights via the transparent swatch", async () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    const swatch = screen.getByRole("button", { name: "Remove highlight" });
    expect(swatch).toHaveAttribute("title", "Remove highlight");
    expect(swatch.querySelector("span")).toHaveClass("bg-transparent");
    fireEvent.click(swatch);

    await waitFor(() =>
      expect(api.removeHighlight).toHaveBeenCalledWith("course-1", {
        topic_id: "topic-1",
        quote: QUOTE,
        section_index: 2,
        highlight_ids: ["h1"],
      }),
    );
    expect(api.createHighlight).not.toHaveBeenCalled();
    expect(props.onSaved).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onToast).toHaveBeenCalledWith("Highlight removed", "success");
  });

  it("reports when there is no highlight to remove", async () => {
    vi.mocked(api.removeHighlight).mockResolvedValueOnce({ removed: 0 });
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Remove highlight" }));
    await waitFor(() =>
      expect(props.onToast).toHaveBeenCalledWith("No highlight to remove", "info"),
    );
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("creates a separate sticky note from the selected quote", async () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    const field = screen.getByLabelText("Sticky note");
    expect(field).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add a note");
    expect(api.createStickyNote).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "  Remember this for the exam  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() =>
      expect(api.createStickyNote).toHaveBeenCalledWith("course-1", {
        topic_id: "topic-1",
        quote: QUOTE,
        section_index: 2,
        note_text: "Remember this for the exam",
      }),
    );
    expect(api.createHighlight).not.toHaveBeenCalled();
    expect(props.onSaved).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onToast).toHaveBeenCalledWith("Sticky note added", "success");
  });

  it("offers click-to-apply color swatches plus Note, Ask, and Card only", () => {
    render(<SelectionPopover {...makeProps()} />);
    expect(screen.getByRole("group", { name: "Highlight color" })).toBeInTheDocument();
    for (const label of ["Yellow", "Green", "Blue", "Pink", "Purple"]) {
      expect(screen.getByRole("button", { name: `Highlight ${label}` })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Remove highlight" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Highlight$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Explain" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Simplify" })).not.toBeInTheDocument();
    const toolbar = screen.getByRole("toolbar", { name: "Selection actions" });
    expect(
      within(toolbar)
        .getAllByRole("button")
        .map((button) => button.textContent?.trim()),
    ).toEqual(["Note", "Ask", "Card"]);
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
      "Note",
      "Ask",
      "Card",
    ]);
    for (const button of buttons) expect(button.className).toContain("min-h-9");
    const swatchGroup = screen.getByRole("group", { name: "Highlight color" });
    for (const swatch of within(swatchGroup).getAllByRole("button")) {
      expect(swatch.className).toContain("h-9");
      expect(swatch.className).toContain("w-9");
    }
  });

  it("closes on Escape and keeps the close tooltip free of shortcut hints", () => {
    const props = makeProps();
    render(<SelectionPopover {...props} />);
    expect(screen.getByRole("button", { name: "Close selection toolbar" })).toHaveAttribute(
      "title",
      "Close",
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
