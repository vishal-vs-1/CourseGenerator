/* Behavior tests for NoteBody: numbered section, examples, and key-takeaway
 * anchors render for the right-rail TOC/scroll-spy without a duplicate inline
 * "In this topic" table of contents; headings expose permalink anchors; wide
 * reading width relaxes the prose measure; word count powers long-lesson
 * detection. */

import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Note, NoteBlock } from "../types";
import { NoteBody, noteReadingMinutes, noteWordCount } from "./NoteBody";

vi.mock("./MermaidDiagram", () => ({
  MermaidDiagram: ({ code, caption }: { code: string; caption?: string }) => (
    <div data-testid="mermaid-diagram" data-caption={caption}>
      {code}
    </div>
  ),
}));
vi.mock("./HtmlVisual", () => ({
  HtmlVisual: ({ html, caption }: { html: string; caption?: string }) => (
    <div data-testid="html-visual" data-caption={caption}>
      {html}
    </div>
  ),
}));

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

describe("NoteBody per-subtopic sections", () => {
  it("renders subtopic labels, inline examples, and section diagrams between sections", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "Summary text.",
      sections: [
        {
          subtopic: "Lexical Scope and Free Variables",
          heading: "Captured bindings",
          body: "First body.",
          visual_html: '<div class="flow">Scope -&gt; Closure</div>',
          visual_caption: "Closure capture visual",
          examples: [{ title: "Counter example", body: "const next = makeCounter();" }],
        },
        {
          subtopic: "Closures in Loops and Memory Retention",
          heading: "Per-iteration bindings",
          body: "Second body.",
          examples: [{ title: "Loop example", body: "for (let i = 0; i < 3; i++) {}" }],
        },
      ],
      examples: [],
      key_points: ["A takeaway"],
      diagram: null,
      prompt_version: "v2",
    };

    const { container } = render(<NoteBody note={note} />);
    const first = container.querySelector("#note-section-0") as HTMLElement;
    const second = container.querySelector("#note-section-1") as HTMLElement;

    expect(within(first).getByText("Lexical Scope and Free Variables")).toBeInTheDocument();
    expect(within(first).getByText("Counter example")).toBeInTheDocument();
    expect(within(first).getByTestId("html-visual")).toHaveAttribute(
      "data-caption",
      "Closure capture visual",
    );
    expect(within(first).getByTestId("html-visual")).toHaveTextContent("Scope");
    expect(within(second).getByText("Closures in Loops and Memory Retention")).toBeInTheDocument();
    expect(within(second).getByText("Loop example")).toBeInTheDocument();
    // Legacy tail section is not rendered when examples are inline only.
    expect(container.querySelector("#note-examples")).toBeNull();
    expect(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("counts inline section examples and subtopic labels as note words", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        {
          subtopic: "Subtopic words here",
          heading: "Heading",
          body: "Body words.",
          examples: [{ title: "Example title", body: "Three example words" }],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v2",
    };
    expect(noteWordCount(note)).toBeGreaterThanOrEqual(9);
  });
});

describe("NoteBody ordered blocks", () => {
  it("renders blocks in order with an example between paragraphs and legacy diagram after", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "Summary.",
      sections: [
        {
          heading: "Ordered section",
          body: "Legacy body should not render.",
          visual_html: "<div>Legacy visual</div>",
          visual_caption: "Legacy caption",
          examples: [{ title: "Legacy example", body: "Legacy example body" }],
          diagram: {
            kind: "flowchart",
            mermaid: "flowchart LR\n  A --> B",
            caption: "Legacy diagram",
          },
          blocks: [
            { type: "paragraph", text: "First paragraph block." },
            {
              type: "example",
              title: "Middle example",
              text: "Example block body.",
              variant: "worked",
            },
            { type: "paragraph", text: "Last paragraph block." },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v3",
    };
    const { container } = render(<NoteBody note={note} />);
    const section = container.querySelector("#note-section-0") as HTMLElement;
    expect(within(section).getByText("First paragraph block.")).toBeInTheDocument();
    expect(within(section).getByText("Middle example")).toBeInTheDocument();
    expect(within(section).getByText("Example block body.")).toBeInTheDocument();
    expect(within(section).getByText("Last paragraph block.")).toBeInTheDocument();
    expect(within(section).getByText("Worked")).toBeInTheDocument();
    expect(within(section).queryByText("Legacy body should not render.")).not.toBeInTheDocument();
    expect(within(section).queryByTestId("html-visual")).not.toBeInTheDocument();
    expect(within(section).queryByText("Legacy example")).not.toBeInTheDocument();
    const first = within(section).getByText("First paragraph block.");
    const example = within(section).getByText("Middle example");
    const last = within(section).getByText("Last paragraph block.");
    expect(
      first.compareDocumentPosition(example) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      example.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const diagram = within(section).getByTestId("mermaid-diagram");
    expect(
      last.compareDocumentPosition(diagram) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders code, output, callout, table, self-check, and visual blocks safely", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        {
          heading: "Block types",
          body: "",
          blocks: [
            { type: "code", language: "python", code: "print('hello')" },
            { type: "output", text: "hello" },
            {
              type: "callout",
              variant: "common_mistake",
              title: "Watch out",
              text: "Avoid **this** mistake.",
            },
            {
              type: "table",
              headers: ["Name", "Value"],
              rows: [
                ["Alpha", "1"],
                ["Beta", "2"],
              ],
            },
            { type: "visual", visual_html: "", visual_caption: "Empty visual caption" },
            {
              type: "visual",
              visual_html: "<div>Diagram body</div>",
              visual_caption: "Diagram caption",
            },
            { type: "self_check", question: "What is X?", answer: "X is Y." },
            { type: "unknown_future" as NoteBlock["type"], text: "Must not render" },
            { type: "paragraph", text: "   " },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v3",
    };
    const { container } = render(<NoteBody note={note} />);
    const section = container.querySelector("#note-section-0") as HTMLElement;
    expect(within(section).getByText("python")).toBeInTheDocument();
    expect(section.querySelector(".code-block")?.textContent).toContain("print");
    expect(section.querySelector(".code-block")?.textContent).toContain("hello");
    expect(within(section).getByText("Output")).toBeInTheDocument();
    expect(within(section).getByText("hello")).toBeInTheDocument();
    expect(within(section).getByText("Common mistake")).toBeInTheDocument();
    expect(within(section).getByText("Watch out")).toBeInTheDocument();
    expect(section).toHaveTextContent("Avoid this mistake.");
    const table = within(section).getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((node) => node.textContent),
    ).toEqual(["Name", "Value"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("Alpha")).toBeInTheDocument();
    const visuals = within(section).getAllByTestId("html-visual");
    expect(visuals).toHaveLength(1);
    expect(visuals[0]).toHaveAttribute("data-caption", "Diagram caption");
    const details = section.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(within(details as HTMLElement).getByText("What is X?")).toBeInTheDocument();
    expect(within(details as HTMLElement).getByText("X is Y.")).toBeInTheDocument();
    expect(within(section).queryByText("Must not render")).not.toBeInTheDocument();
  });

  it("omits HtmlVisual when a blocks section has no visual block", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        {
          heading: "No visual",
          body: "",
          blocks: [{ type: "paragraph", text: "Plain block section." }],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v3",
    };
    const { container } = render(<NoteBody note={note} />);
    expect(container.querySelector('[data-testid="html-visual"]')).toBeNull();
    expect(screen.getByText("Plain block section.")).toBeInTheDocument();
  });

  it("exposes a stable section anchor when a section has an id", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        { heading: "Stable section", body: "Body.", id: "sec_stable" },
        { heading: "Legacy section", body: "Legacy." },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v4",
    };
    const { container } = render(<NoteBody note={note} />);
    expect(container.querySelector("#note-section-sec_stable")).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Permalink to Stable section" }),
    ).toHaveAttribute("href", "#note-section-sec_stable");
    expect(container.querySelector("#note-section-1")).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Permalink to Legacy section" }),
    ).toHaveAttribute("href", "#note-section-1");
  });

  it("prefers structured diagram data over legacy visual HTML and counts its text", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        {
          heading: "Structured",
          body: "",
          blocks: [
            {
              type: "visual",
              visual_html: "<div>legacy markup must not render</div>",
              visual_caption: "Token bucket decision",
              diagram: {
                version: 1,
                kind: "flow",
                nodes: [
                  { id: "request", label: "Request" },
                  { id: "check", label: "Token available?" },
                  { id: "allow", label: "Consume token" },
                ],
                edges: [
                  { from: "request", to: "check" },
                  { from: "check", to: "allow", label: "Yes" },
                ],
              },
            },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v4",
    };
    const { container } = render(<NoteBody note={note} />);
    expect(container.querySelector('[data-testid="html-visual"]')).toBeNull();
    expect(screen.getByRole("img")).toHaveAttribute("aria-label");
    expect(screen.getAllByText("Token available?").length).toBeGreaterThan(0);
    expect(screen.getByText("Yes")).toBeInTheDocument();
    expect(noteWordCount(note)).toBeGreaterThan(8);
  });

  it("counts block text fields and table/caption/self-check words in noteWordCount", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "",
      sections: [
        {
          heading: "H",
          body: "",
          blocks: [
            { type: "paragraph", text: "one two" },
            { type: "code", language: "python", code: "three four five" },
            { type: "callout", variant: "tip", title: "six", text: "seven eight" },
            { type: "table", headers: ["nine"], rows: [["ten", "eleven"]] },
            { type: "example", title: "twelve", text: "thirteen" },
            {
              type: "visual",
              visual_html: "<div>ignored markup words</div>",
              visual_caption: "fourteen",
            },
            { type: "self_check", question: "fifteen", answer: "sixteen" },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v3",
    };
    expect(noteWordCount(note)).toBe(17);
  });

  it("does not double-count derived legacy fields when blocks are present", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "One",
      sections: [
        {
          heading: "Two",
          body: "Three four",
          examples: [{ title: "Five", body: "Six" }],
          visual_html: "<div>marked up</div>",
          visual_caption: "Seven",
          blocks: [
            { type: "paragraph", text: "Three four" },
            { type: "example", title: "Five", text: "Six" },
            { type: "visual", visual_html: "<div>marked up</div>", visual_caption: "Seven" },
          ],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v3",
    };
    expect(noteWordCount(note)).toBe(7);
  });
});
