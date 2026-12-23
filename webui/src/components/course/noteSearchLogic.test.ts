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
