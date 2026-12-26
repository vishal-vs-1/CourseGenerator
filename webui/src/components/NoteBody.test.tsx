/* Behavior tests for NoteBody: numbered section, examples, and key-takeaway
 * anchors render for the right-rail TOC/scroll-spy without a duplicate inline
 * "In this topic" table of contents; headings expose permalink anchors; wide
 * reading width relaxes the prose measure; word count powers long-lesson
 * detection. */

import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { Note } from "../types";
import { NoteBody, noteReadingMinutes, noteWordCount } from "./NoteBody";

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

afterEach(() => {
  delete document.documentElement.dataset.readerWidth;
});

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

  it("renders accessible permalink anchors on section, examples, and takeaways headings", () => {
    render(<NoteBody note={makeNote()} />);

    expect(
      screen.getByRole("link", { name: "Permalink to First section" }),
    ).toHaveAttribute("href", "#note-section-0");
    expect(
      screen.getByRole("link", { name: "Permalink to Second section" }),
    ).toHaveAttribute("href", "#note-section-1");
    expect(
      screen.getByRole("link", { name: "Permalink to Worked examples" }),
    ).toHaveAttribute("href", "#note-examples");
    expect(
      screen.getByRole("link", { name: "Permalink to Key takeaways" }),
    ).toHaveAttribute("href", "#note-key-takeaways");
  });

  it("counts words across note parts for reading time and long-lesson checks", () => {
    const note = makeNote();
    expect(noteWordCount(note)).toBeGreaterThan(8);
    expect(noteReadingMinutes(note)).toBe(1);
    expect(noteWordCount(null)).toBe(0);
  });

  it("widens the prose measure when the reading width preference is wide", async () => {
    window.localStorage.setItem("cg-reader-width", "wide");
    render(<NoteBody note={makeNote()} />);
    await act(async () => {
      window.dispatchEvent(new Event("cg-reader-width-change"));
    });
    expect(document.getElementById("note-body")?.style.maxWidth).toBe("82ch");
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
  });
});
