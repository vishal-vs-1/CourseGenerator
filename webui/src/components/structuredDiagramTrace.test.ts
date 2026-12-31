/* Unit tests for step-trace state parsing, dot meters, deltas, and outcome tones. */

import { describe, expect, it } from "vitest";

import {
  inferOutcomeTone,
  parseStateMetric,
  stateDelta,
  traceCapacity,
  traceDotMeter,
} from "./structuredDiagramTrace";

describe("parseStateMetric", () => {
  it("parses N of M, N tokens, and first-integer forms", () => {
    expect(parseStateMetric("Bucket has 4 of 4 tokens")).toEqual({ value: 4, max: 4 });
    expect(parseStateMetric("Bucket has 5 tokens")).toEqual({ value: 5 });
    expect(parseStateMetric("Request at second 16")).toEqual({ value: 16 });
    expect(parseStateMetric("No numbers here")).toBeNull();
  });
});

describe("trace dot meter and delta", () => {
  it("bounds dots to the requested maximum and clamps fills", () => {
    expect(traceDotMeter(4, 4)).toEqual({ total: 4, filled: 4, capacity: 4 });
    expect(traceDotMeter(4, 5)).toEqual({ total: 5, filled: 4, capacity: 5 });
    expect(traceDotMeter(10, 20, 8)).toEqual({ total: 8, filled: 4, capacity: 20 });
    expect(traceDotMeter(-3, 4)).toEqual({ total: 4, filled: 0, capacity: 4 });
    expect(traceDotMeter(99, 4)).toEqual({ total: 4, filled: 4, capacity: 4 });
    expect(traceCapacity([parseStateMetric("2 of 4"), parseStateMetric("5 tokens")])).toBe(5);
    expect(traceCapacity([null, null])).toBe(1);
  });

  it("reports up/down/same deltas", () => {
    expect(stateDelta({ value: 4 }, { value: 5 })).toEqual({ direction: "up", amount: 1 });
    expect(stateDelta({ value: 5 }, { value: 4 })).toEqual({ direction: "down", amount: 1 });
    expect(stateDelta({ value: 4 }, { value: 4 })).toEqual({ direction: "same", amount: 0 });
    expect(stateDelta(null, { value: 4 })).toBeNull();
  });
});

describe("inferOutcomeTone", () => {
  it.each([
    ["Request passes", "success"],
    ["Request allowed", "success"],
    ["OK", "success"],
    ["Request denied", "failure"],
    ["Request rejected", "failure"],
    ["Request failed", "failure"],
    ["Request blocked", "failure"],
    ["Error: capacity exceeded", "failure"],
    ["Not allowed", "failure"],
    ["Throttled with warning", "warning"],
    ["Recorded", "normal"],
  ])("%s -> %s", (outcome, expected) => {
    expect(inferOutcomeTone(outcome)).toBe(expected);
  });
});
