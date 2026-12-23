/* Unit tests for collapsible chapter-group helpers (groupTopics + storage). */

import { describe, expect, it } from "vitest";

import {
  groupTopics,
  parseCollapsedGroups,
  readCollapsedGroups,
  shouldGroupTopics,
  TOPIC_GROUP_SIZE,
  TOPIC_GROUP_THRESHOLD,
  topicGroupsKey,
  writeCollapsedGroups,
} from "./groupTopics";
import type { StorageLike } from "./readingPosition";

/** Minimal in-memory storage double for collapse-state tests. */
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

describe("groupTopics", () => {
  it("chunks topics into groups of ten with one-based inclusive labels", () => {
    const topics = Array.from({ length: 25 }, (_, index) => `t${index + 1}`);
    const groups = groupTopics(topics);

    expect(TOPIC_GROUP_SIZE).toBe(10);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toMatchObject({
      index: 0,
      label: "Topics 1\u201310",
      start: 1,
      end: 10,
    });
    expect(groups[0].topics).toEqual(topics.slice(0, 10));
    expect(groups[1]).toMatchObject({
      index: 1,
      label: "Topics 11\u201320",
      start: 11,
      end: 20,
    });
    expect(groups[2]).toMatchObject({
      index: 2,
      label: "Topics 21\u201325",
      start: 21,
      end: 25,
    });
    expect(groups[2].topics).toHaveLength(5);
  });

  it("handles empty lists and custom chunk sizes", () => {
    expect(groupTopics([])).toEqual([]);
    const groups = groupTopics(["a", "b", "c", "d", "e"], 2);
    expect(groups.map((group) => group.label)).toEqual([
      "Topics 1\u20132",
      "Topics 3\u20134",
      "Topics 5\u20135",
    ]);
    // Non-positive sizes clamp to 1 so the loop always makes progress.
    expect(groupTopics(["a", "b"], 0)).toHaveLength(2);
  });

  it("groups only when the course has more than twelve topics", () => {
    expect(TOPIC_GROUP_THRESHOLD).toBe(12);
    expect(shouldGroupTopics(12)).toBe(false);
    expect(shouldGroupTopics(13)).toBe(true);
    expect(shouldGroupTopics(0)).toBe(false);
    expect(shouldGroupTopics(5, 4)).toBe(true);
  });
});

describe("collapsed group persistence", () => {
  it("builds the per-course key", () => {
    expect(topicGroupsKey("course-9")).toBe("cg-topic-groups:course-9");
  });

  it("parses valid indexes and drops invalid entries", () => {
    expect(parseCollapsedGroups("[0,2,2,-1,1.5,\"x\",null]")).toEqual(new Set([0, 2]));
    expect(parseCollapsedGroups("bad json")).toEqual(new Set());
    expect(parseCollapsedGroups('{"a":1}')).toEqual(new Set());
    expect(parseCollapsedGroups(null)).toEqual(new Set());
  });

  it("writes sorted unique indexes and reads them back per course", () => {
    const storage = makeStorage();
    writeCollapsedGroups("course-1", [2, 0, 2], storage);
    writeCollapsedGroups("course-2", [1], storage);

    expect(storage.data["cg-topic-groups:course-1"]).toBe("[0,2]");
    expect(readCollapsedGroups("course-1", storage)).toEqual(new Set([0, 2]));
    expect(readCollapsedGroups("course-2", storage)).toEqual(new Set([1]));
    expect(readCollapsedGroups("missing", storage)).toEqual(new Set());
  });

  it("degrades gracefully when storage throws or is disabled", () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readCollapsedGroups("course-1", throwing)).toEqual(new Set());
    expect(() => writeCollapsedGroups("course-1", [1], throwing)).not.toThrow();
    expect(readCollapsedGroups("course-1", null)).toEqual(new Set());
  });
});
