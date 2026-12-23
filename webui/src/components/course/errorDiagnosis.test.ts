/* Unit tests for failed-source diagnosis and summaries. */

import { describe, expect, it } from "vitest";

import type { SourceItem } from "../../types";
import { classifyJobError, groupDeadSources, listDeadSources } from "./errorDiagnosis";

/** Build a source with an optional job state/error. */
function makeSource(
  id: string,
  state: string | null,
  error: string | null = null,
): SourceItem {
  return {
    id,
    course_id: "c1",
    kind: "youtube_video",
    title: `Source ${id}`,
    location: "https://example.com/v",
    duration_s: null,
    page_count: null,
    page_start: null,
    page_end: null,
    file_url: null,
    job: state
      ? {
          id: `job-${id}`,
          state,
          retry_count: 0,
          error,
          claimed_at: null,
          next_attempt_at: null,
        }
      : null,
  };
}

describe("classifyJobError", () => {
  it("maps known pipeline errors to recovery categories", () => {
    expect(classifyJobError("Parakeet ASR model is not downloaded")).toBe("asr");
    expect(classifyJobError("PDF page has no extractable text")).toBe("scanned_pdf");
    expect(classifyJobError("HTTP 429 Too Many Requests")).toBe("rate_limit");
    expect(classifyJobError("something else broke")).toBe("generic");
    expect(classifyJobError(null)).toBe("generic");
  });
});

describe("listDeadSources / groupDeadSources", () => {
  it("lists only dead sources with titles, raw errors, and kinds", () => {
    const sources = [
      makeSource("s1", "dead", "HTTP 429 Too Many Requests"),
      makeSource("s2", "topics_done"),
      makeSource("s3", "dead", null),
      makeSource("s4", null),
    ];
    const dead = listDeadSources(sources);
    expect(dead).toEqual([
      { id: "s1", title: "Source s1", error: "HTTP 429 Too Many Requests", kind: "rate_limit" },
      { id: "s3", title: "Source s3", error: null, kind: "generic" },
    ]);
    const groups = groupDeadSources(sources);
    expect(groups.map((group) => group.kind)).toEqual(["rate_limit", "generic"]);
    expect(groups[0].sources).toHaveLength(1);
  });
});
