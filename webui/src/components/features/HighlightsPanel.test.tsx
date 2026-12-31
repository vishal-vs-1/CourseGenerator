/* Behavior tests for HighlightsPanel: five-color palette with legacy color
 * normalization, color editing, deletion, and Ask handoff. Highlights carry no
 * personal notes (those live as separate sticky notes). `api` is mocked. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { Highlight } from "../../types";
import { HighlightsPanel } from "./HighlightsPanel";

vi.mock("../../api", () => ({
  api: {
    listHighlights: vi.fn(),
    updateHighlight: vi.fn(),
    deleteHighlight: vi.fn(),
  },
}));

/** Build one saved highlight with overridable fields. */
function makeHighlight(overrides: Partial<Highlight> = {}): Highlight {
  return {
    id: "h1",
    course_id: "course-1",
    topic_id: "t1",
    section_index: 0,
    quote: "Energy is conserved.",
    color: "rose",
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(api.listHighlights).mockResolvedValue({ highlights: [makeHighlight()] });
  vi.mocked(api.updateHighlight).mockImplementation(async (id, body) => ({
    highlight: makeHighlight({
      id,
      color: body.color ?? "rose",
    }),
  }));
  vi.mocked(api.deleteHighlight).mockResolvedValue({ ok: true });
});

describe("HighlightsPanel", () => {
  it("shows five color swatches and normalizes legacy rose to pink", async () => {
    render(<HighlightsPanel courseId="course-1" topicId="t1" />);
    expect(await screen.findByText("Energy is conserved.")).toBeInTheDocument();

    const colorGroup = screen.getByRole("group", { name: "Highlight color" });
    for (const label of ["Yellow", "Green", "Blue", "Pink", "Purple"]) {
      expect(
        within(colorGroup).getByRole("button", { name: `Set highlight color to ${label}` }),
      ).toBeInTheDocument();
    }
    expect(
      within(colorGroup).getByRole("button", { name: "Set highlight color to Pink" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("updates color and deletes a highlight without note editing controls", async () => {
    const onToast = vi.fn();
    const onChanged = vi.fn();
    render(
      <HighlightsPanel
        courseId="course-1"
        topicId="t1"
        onChanged={onChanged}
        onToast={onToast}
        onOpenAsk={vi.fn()}
      />,
    );
    expect(await screen.findByText("Energy is conserved.")).toBeInTheDocument();
    expect(screen.queryByText("Personal note")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add note" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Set highlight color to Purple" }));
    await waitFor(() =>
      expect(api.updateHighlight).toHaveBeenCalledWith("h1", { color: "purple" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(api.deleteHighlight).toHaveBeenCalledWith("h1"));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No highlights yet")).toBeInTheDocument();
    expect(onToast).toHaveBeenCalledWith("Highlight deleted", "success");
  });

  it("hands a saved quote to Ask", async () => {
    const onOpenAsk = vi.fn();
    render(<HighlightsPanel courseId="course-1" topicId="t1" onOpenAsk={onOpenAsk} />);
    expect(await screen.findByText("Energy is conserved.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask about this quote" }));
    expect(onOpenAsk).toHaveBeenCalledWith("Energy is conserved.");
  });
});
