/* Unit tests for the pure in-note search helper (searchNote + snippet/targets). */

import { describe, expect, it } from "vitest";

import type { Note } from "../../types";
import {
  buildMatchSnippet,
  normalizeSearchText,
  noteMatchTargetId,
  searchNote,
} from "./noteSearchLogic";

/** Build a deterministic note covering every searchable region. */
function makeNote(): Note {
  return {
    topic_id: "t1",
    summary: "Photosynthesis converts light energy into chemical energy.",
    sections: [
      { heading: "Light reactions", body: "Chlorophyll absorbs photons in the thylakoid membrane." },
      { heading: "Calvin cycle", body: "Carbon fixation builds glucose using ATP and NADPH." },
    ],
    examples: [
      { title: "Leaf experiment", body: "A variegated leaf shows starch only where Light hits." },
      { title: "Greenhouse", body: "Farmers boost carbon dioxide to increase yield." },
    ],
    key_points: [
      "Light energy is stored as glucose.",
      "Chloroplasts are the site of photosynthesis.",
    ],
    diagram: null,
    prompt_version: "v1",
  };
}

describe("normalizeSearchText and buildMatchSnippet", () => {
  it("collapses whitespace and trims", () => {
    expect(normalizeSearchText("  a\n\n b\t c ")).toBe("a b c");
  });

  it("adds ellipses around clipped context and keeps short text intact", () => {
    const long = `${"a".repeat(100)} NEEDLE ${"b".repeat(100)}`;
    const snippet = buildMatchSnippet(long, "needle", 20);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("NEEDLE");
    expect(buildMatchSnippet("short text", "text", 20)).toBe("short text");
  });
});

describe("searchNote", () => {
  it("returns no matches for blank queries or missing notes", () => {
    const note = makeNote();
    expect(searchNote(note, "")).toEqual([]);
    expect(searchNote(note, "   ")).toEqual([]);
    expect(searchNote(null, "light")).toEqual([]);
  });

  it("finds summary, section headings, key points, and examples case-insensitively", () => {
    const matches = searchNote(makeNote(), "LIGHT");
    expect(matches.map((m) => m.type)).toEqual([
      "summary",
      "section",
      "key_point",
      "example",
    ]);

    const [summary, headingHit, keyPoint, example] = matches;
    expect(summary).toMatchObject({
      type: "summary",
      sectionIndex: -1,
      itemIndex: -1,
      heading: "Summary",
    });
    expect(summary.snippet).toContain("light");

    expect(headingHit).toMatchObject({
      type: "section",
      sectionIndex: 0,
      heading: "Light reactions",
    });
    // Heading matched; body has no "light" so the heading is the snippet.
    expect(headingHit.snippet).toContain("Light reactions");

    expect(keyPoint).toMatchObject({
      type: "key_point",
      sectionIndex: -1,
      itemIndex: 0,
      heading: "Key takeaways",
    });
    expect(keyPoint.snippet).toContain("Light");

    expect(example).toMatchObject({
      type: "example",
      sectionIndex: -1,
      itemIndex: 0,
      heading: "Leaf experiment",
    });
    expect(example.snippet).toContain("Light");
  });

  it("matches section bodies and example titles with the right indexes", () => {
    const bodyMatches = searchNote(makeNote(), "glucose");
    expect(bodyMatches.map((m) => m.type)).toEqual(["section", "key_point"]);
    expect(bodyMatches[0]).toMatchObject({
      type: "section",
      sectionIndex: 1,
      heading: "Calvin cycle",
    });
    expect(bodyMatches[0].snippet).toContain("glucose");
    expect(bodyMatches[1]).toMatchObject({
      type: "key_point",
      itemIndex: 0,
      heading: "Key takeaways",
    });
    expect(bodyMatches[1].snippet).toContain("glucose");

    const thylakoidMatches = searchNote(makeNote(), "thylakoid");
    expect(thylakoidMatches).toHaveLength(1);
    expect(thylakoidMatches[0]).toMatchObject({
      type: "section",
      sectionIndex: 0,
      heading: "Light reactions",
    });
    expect(thylakoidMatches[0].snippet).toContain("thylakoid");

    const titleMatches = searchNote(makeNote(), "greenhouse");
    expect(titleMatches).toHaveLength(1);
    expect(titleMatches[0]).toMatchObject({
      type: "example",
      sectionIndex: -1,
      itemIndex: 1,
      heading: "Greenhouse",
    });
    expect(titleMatches[0].snippet).toContain("Greenhouse");

    const keyPointMatches = searchNote(makeNote(), "chloroplasts");
    expect(keyPointMatches).toHaveLength(1);
    expect(keyPointMatches[0]).toMatchObject({
      type: "key_point",
      itemIndex: 1,
    });
  });

  it("returns an empty list when nothing matches", () => {
    expect(searchNote(makeNote(), "mitochondria")).toEqual([]);
  });

  it("maps match types to stable DOM target ids", () => {
    const note = makeNote();
    const [summary, section, keyPoint, example] = searchNote(note, "light");
    expect(noteMatchTargetId(summary)).toBe("note-summary");
    expect(noteMatchTargetId(section)).toBe("note-section-0");
    expect(noteMatchTargetId(keyPoint)).toBe("note-key-takeaways");
    expect(noteMatchTargetId(example)).toBe("note-examples");
    const secondSection = searchNote(note, "calvin")[0];
    expect(noteMatchTargetId(secondSection)).toBe("note-section-1");
  });

  it("tolerates notes missing optional arrays", () => {
    const sparse = {
      topic_id: "t2",
      summary: "",
      sections: [],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v1",
    } as Note;
    expect(searchNote(sparse, "anything")).toEqual([]);
  });
});

describe("searchNote per-section inline content", () => {
  it("finds inline examples and subtopic labels and targets their section", () => {
    const note: Note = {
      topic_id: "t1",
      summary: "Summary.",
      sections: [
        {
          subtopic: "Unique subtopic label",
          heading: "First section",
          body: "Body text.",
          examples: [{ title: "Inline counter", body: "A closure increments its captured counter." }],
        },
      ],
      examples: [],
      key_points: [],
      diagram: null,
      prompt_version: "v2",
    };

    const exampleHit = searchNote(note, "inline counter")[0];
    expect(exampleHit).toMatchObject({
      type: "example",
      sectionIndex: 0,
      itemIndex: 0,
      heading: "Inline counter",
    });
    expect(noteMatchTargetId(exampleHit)).toBe("note-section-0");

    const subtopicHit = searchNote(note, "unique subtopic")[0];
    expect(subtopicHit).toMatchObject({ type: "section", sectionIndex: 0 });
    const captionNote = {
      ...note,
      sections: [{ ...note.sections[0], visual_caption: "Unique caption phrase" }],
    };
    const captionHit = searchNote(captionNote, "unique caption")[0];
    expect(captionHit).toMatchObject({ type: "section", sectionIndex: 0 });
    expect(subtopicHit.snippet).toContain("Unique subtopic label");
  });
});

describe("searchNote ordered blocks", () => {
  const blockNote: Note = {
    topic_id: "t1",
    summary: "Summary.",
    sections: [
      {
        heading: "Blocks section",
        body: "",
        blocks: [
          { type: "paragraph", text: "Alpha paragraph content." },
          { type: "code", language: "python", code: "print('gamma')" },
          { type: "callout", variant: "tip", title: "Beta title", text: "Beta callout body." },
          { type: "table", headers: ["Delta header"], rows: [["Epsilon cell"]] },
          { type: "example", title: "Example heading", text: "Example body needle." },
          {
            type: "visual",
            visual_html: "<div>hidden-markup</div>",
            visual_caption: "Caption needle.",
          },
          { type: "self_check", question: "Question needle?", answer: "Answer needle." },
        ],
      },
    ],
    examples: [],
    key_points: [],
    diagram: null,
    prompt_version: "v3",
  };

  it("finds block text, captions, and self-checks as section matches", () => {
    const cases: [string, string][] = [
      ["alpha", "Alpha paragraph content."],
      ["gamma", "print('gamma')"],
      ["beta callout", "Beta callout body."],
      ["delta header", "Delta header"],
      ["epsilon cell", "Epsilon cell"],
      ["caption needle", "Caption needle."],
      ["question needle", "Question needle?"],
      ["answer needle", "Answer needle."],
    ];
    for (const [query, expected] of cases) {
      const matches = searchNote(blockNote, query);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({ type: "section", sectionIndex: 0, itemIndex: -1 });
      expect(matches[0].snippet).toContain(expected);
      expect(noteMatchTargetId(matches[0])).toBe("note-section-0");
    }
  });

  it("returns block examples as example matches and ignores visual HTML markup", () => {
    const matches = searchNote(blockNote, "example body needle");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      type: "example",
      sectionIndex: 0,
      itemIndex: 0,
      heading: "Example heading",
    });
    expect(matches[0].snippet).toContain("Example body needle");
    expect(noteMatchTargetId(matches[0])).toBe("note-section-0");
    expect(searchNote(blockNote, "hidden-markup")).toEqual([]);
  });
});
