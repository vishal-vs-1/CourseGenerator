/* Behavior tests for the right-rail TOC: section anchors, key-takeaway jump,
 * and the sources jump callback stay wired to the reader. */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { Note } from "../../types";
import { ReaderRail } from "./ReaderRail";

/** Build a minimal note with two sections and one key takeaway. */
function makeNote(): Note {
  return {
    topic_id: "t1",
    summary: "Summary text.",
    sections: [
      { heading: "First section", body: "First body." },
      { heading: "Second section", body: "Second body." },
    ],
    examples: [],
    key_points: ["A takeaway"],
    diagram: null,
    prompt_version: "v1",
  };
}

describe("ReaderRail", () => {
  it("renders section anchors and wires section/key-takeaway/sources jumps", () => {
    const onSelectSection = vi.fn();
    const onJumpToSources = vi.fn();
    render(
      <ReaderRail
        note={makeNote()}
        activeSection={1}
        onSelectSection={onSelectSection}
        onJumpToSources={onJumpToSources}
      />,
    );

    const secondSection = screen.getByRole("link", { name: /Second section/ });
    expect(secondSection).toHaveAttribute("href", "#note-section-1");
    expect(secondSection).toHaveAttribute("aria-current", "true");
    fireEvent.click(secondSection);
    expect(onSelectSection).toHaveBeenCalledWith(1);

    expect(screen.getByRole("link", { name: /Key takeaways/ })).toHaveAttribute(
      "href",
      "#note-key-takeaways",
    );

    fireEvent.click(screen.getByRole("button", { name: /Sources & references/ }));
    expect(onJumpToSources).toHaveBeenCalledTimes(1);
  });
});
