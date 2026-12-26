/* Behavior tests for NoteBody: numbered section, examples, and key-takeaway
 * anchors render for the right-rail TOC/scroll-spy without a duplicate inline
 * "In this topic" table of contents. */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Note } from "../types";
import { NoteBody } from "./NoteBody";

/** Build a note with multiple sections, an example, and a key takeaway. */
function makeNote(): Note {
  return {
    topic_id: "t1",
    summary: "Summary text.",
    sections: [
      { heading: "First section", body: "First body." },
      { heading: "Second section", body: "Second body." },
    ],
    examples: [{ title: "Worked example", body: "Example body." }],
    key_points: ["A takeaway"],
    diagram: null,
    prompt_version: "v1",
  };
}

describe("NoteBody", () => {
  it("keeps anchor targets while omitting the duplicate inline TOC", () => {
    const { container } = render(<NoteBody note={makeNote()} />);

    expect(screen.queryByText("In this topic")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: /in this topic/i }),
    ).not.toBeInTheDocument();
    expect(container.querySelector("#note-section-0")).not.toBeNull();
    expect(container.querySelector("#note-section-1")).not.toBeNull();
    expect(container.querySelector("#note-examples")).not.toBeNull();
    expect(container.querySelector("#note-key-takeaways")).not.toBeNull();
  });
});
