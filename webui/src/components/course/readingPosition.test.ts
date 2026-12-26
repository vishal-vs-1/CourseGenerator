/* Unit tests for pure reading-position persistence helpers.
 *
 * Uses an in-memory fake storage so no browser storage or DOM is required. */

import { describe, expect, it } from "vitest";

import {
  clampRatio,
  computeScrollRatio,
  computeScrollTop,
  locateReadingSection,
  parseReadingPositionDetails,
  parseReadingPositions,
  readingPositionKey,
  readReadingPosition,
  readReadingPositions,
  scrollTopForSection,
  TOPIC_READ_EVENT,
  topicReadChange,
  writeReadingPosition,
  writeReadingPositionDetail,
} from "./readingPosition";
import type { StorageLike } from "./readingPosition";

/** Minimal in-memory Storage double that can be seeded or made to throw. */
function makeStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>;
} {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("readingPosition helpers", () => {
  it("builds the per-course localStorage key", () => {
    expect(readingPositionKey("course-1")).toBe("cg-scroll:course-1");
  });

  it("clamps ratios and handles non-finite input", () => {
    expect(clampRatio(-0.5)).toBe(0);
    expect(clampRatio(0.42)).toBe(0.42);
    expect(clampRatio(2)).toBe(1);
    expect(clampRatio(Number.NaN)).toBe(0);
    expect(clampRatio(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("computes scroll ratios and targets for scrollable documents", () => {
    // 1000px document in a 400px viewport can scroll 600px.
    expect(computeScrollRatio(0, 1000, 400)).toBe(0);
    expect(computeScrollRatio(300, 1000, 400)).toBe(0.5);
    expect(computeScrollRatio(900, 1000, 400)).toBe(1);
    expect(computeScrollTop(0.5, 1000, 400)).toBe(300);
    expect(computeScrollTop(2, 1000, 400)).toBe(600);
    expect(computeScrollTop(null, 1000, 400)).toBe(0);
  });

  it("returns 0 when the document cannot scroll", () => {
    expect(computeScrollRatio(120, 400, 400)).toBe(0);
    expect(computeScrollRatio(120, 300, 400)).toBe(0);
    expect(computeScrollTop(0.5, 400, 400)).toBe(0);
  });

  it("parses valid map entries and drops invalid values", () => {
    expect(parseReadingPositions('{"t1":0.25,"t2":1,"t3":-2,"t4":"x","t5":null}')).toEqual({
      t1: 0.25,
      t2: 1,
      t3: 0,
    });
    expect(parseReadingPositions("not json")).toEqual({});
    expect(parseReadingPositions('["t1", 0.5]')).toEqual({});
    expect(parseReadingPositions(null)).toEqual({});
  });

  it("writes and reads per-topic ratios while preserving other topics", () => {
    const storage = makeStorage();
    writeReadingPosition("course-1", "t1", 0.4, storage);
    writeReadingPosition("course-1", "t2", 1.8, storage);
    writeReadingPosition("course-1", "t1", 0.6, storage);

    expect(readReadingPosition("course-1", "t1", storage)).toBe(0.6);
    expect(readReadingPosition("course-1", "t2", storage)).toBe(1);
    expect(readReadingPosition("course-1", "missing", storage)).toBeNull();
    expect(readReadingPositions("course-1", storage)).toEqual({ t1: 0.6, t2: 1 });
    expect(storage.data["cg-scroll:course-1"]).toBe(JSON.stringify({ t1: 0.6, t2: 1 }));
  });

  it("keeps courses isolated", () => {
    const storage = makeStorage();
    writeReadingPosition("course-1", "t1", 0.5, storage);
    writeReadingPosition("course-2", "t1", 0.9, storage);
    expect(readReadingPosition("course-1", "t1", storage)).toBe(0.5);
    expect(readReadingPosition("course-2", "t1", storage)).toBe(0.9);
  });

  it("degrades gracefully when storage throws or is unavailable", () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readReadingPositions("course-1", throwing)).toEqual({});
    expect(readReadingPosition("course-1", "t1", throwing)).toBeNull();
    expect(() => writeReadingPosition("course-1", "t1", 0.5, throwing)).not.toThrow();
    expect(readReadingPositions("course-1", null)).toEqual({});
    expect(() => writeReadingPosition("course-1", "t1", 0.5, null)).not.toThrow();
  });

  it("stores anchored section positions and locates the active section", () => {
    const storage = makeStorage();
    writeReadingPositionDetail(
      "course-1",
      "t1",
      { ratio: 0.4, sectionId: "note-section-2", sectionIndex: 2, sectionRatio: 0.5 },
      storage,
    );
    const detail = parseReadingPositionDetails(storage.data["cg-scroll:course-1"]);
    expect(detail.t1).toEqual({
      ratio: 0.4,
      sectionId: "note-section-2",
      sectionIndex: 2,
      sectionRatio: 0.5,
    });
    const located = locateReadingSection(
      [
        { id: "note-section-0", index: 0, top: 100, height: 400 },
        { id: "note-section-1", index: 1, top: 500, height: 200 },
      ],
      620,
    );
    expect(located).toEqual({ sectionId: "note-section-1", sectionIndex: 1, sectionRatio: 0.6 });
    expect(scrollTopForSection({ top: 500, height: 200 }, 0.6, 999)).toBe(620);
    expect(scrollTopForSection(null, 0.5, 300)).toBe(300);
  });

  it("builds topic read-change event payloads", () => {
    expect(TOPIC_READ_EVENT).toBe("cg:topic-read-changed");
    expect(topicReadChange("t1", true)).toEqual({ topicId: "t1", read: true });
    expect(topicReadChange("t1", false)).toEqual({ topicId: "t1", read: false });
  });

  it("omits the section anchor while scrolled above the first note section", () => {
    const sections = [
      { id: "note-section-0", index: 0, top: 300, height: 400 },
      { id: "note-section-1", index: 1, top: 800, height: 300 },
    ];
    expect(locateReadingSection(sections, 0)).toBeNull();
    expect(locateReadingSection(sections, 100)).toBeNull();
    expect(
      locateReadingSection([{ id: "note-section-0", index: 0, top: 100, height: 200 }], 20),
    ).toBeNull();
    // Once the first section begins, anchoring resumes.
    expect(locateReadingSection(sections, 300)?.sectionId).toBe("note-section-0");
    expect(locateReadingSection([], 400)).toBeNull();
  });
});
