/* Component tests for the in-note search box: match count, result list jump
 * (scrollIntoView + close), Escape clearing, and empty-result copy. */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Note } from "../../types";
import { NoteSearch } from "./NoteSearch";

/** Build a small searchable note. */
function makeNote(): Note {
  return {
    topic_id: "t1",
    summary: "Algebra introduces variables and equations.",
    sections: [
      { heading: "Variables", body: "Letters represent unknown values." },
      { heading: "Equations", body: "Both sides must stay balanced." },
    ],
    examples: [{ title: "Solve x + 2 = 5", body: "Subtract two from both sides." }],
    key_points: ["Isolate the variable."],
    diagram: null,
    prompt_version: "v1",
  };
}

describe("NoteSearch", () => {
  it("shows live match counts and jumps to the target section, closing results", () => {
    const onJump = vi.fn();
    render(
      <>
        <NoteSearch note={makeNote()} onJump={onJump} />
        <p id="note-section-1">Equations target</p>
      </>,
    );

    const input = screen.getByRole("searchbox", { name: "Search in this note" });
    fireEvent.change(input, { target: { value: "balanced" } });

    expect(screen.getByText("1 match")).toBeInTheDocument();
    const results = screen.getByRole("list", { name: "Note search results" });
    const jumpButton = within(results).getByRole("button", { name: /Equations/ });

    fireEvent.click(jumpButton);

    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump.mock.calls[0][0]).toMatchObject({ type: "section", sectionIndex: 1 });
    // Results close after choosing a match; the query/count stay visible.
    expect(screen.queryByRole("list", { name: "Note search results" })).not.toBeInTheDocument();
    expect(screen.getByText("1 match")).toBeInTheDocument();
  });

  it("shows plural counts and empty-result feedback, and Escape clears the query", () => {
    render(<NoteSearch note={makeNote()} />);
    const input = screen.getByRole("searchbox", { name: "Search in this note" });

    fireEvent.change(input, { target: { value: "va" } });
    const countText = screen.getByText(/\d+ matches?/).textContent ?? "";
    expect(Number(countText.split(" ")[0])).toBeGreaterThanOrEqual(2);

    fireEvent.change(input, { target: { value: "zzzz" } });
    expect(screen.getByText("0 matches")).toBeInTheDocument();
    expect(screen.getByText("No matches for “zzzz”.")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("");
    expect(screen.queryByText(/matches?$/)).not.toBeInTheDocument();
  });

  it("clears the query via the clear button without a shortcut tooltip", () => {
    render(<NoteSearch note={makeNote()} />);
    const input = screen.getByRole("searchbox", { name: "Search in this note" });
    fireEvent.change(input, { target: { value: "balanced" } });
    const clear = screen.getByRole("button", { name: "Clear note search" });
    expect(clear).toHaveAttribute("title", "Clear search");
    fireEvent.click(clear);
    expect(input).toHaveValue("");
    expect(screen.queryByRole("list", { name: "Note search results" })).not.toBeInTheDocument();
  });
});
