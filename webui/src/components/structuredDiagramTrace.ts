/* Pure state-change helpers for structured step-trace diagrams.
 *
 * Responsibilities:
 * - Parse token/state counts out of trace state strings and derive bounded
 *   dot-meter values plus up/down deltas.
 * - Infer success/failure/warning tone from outcome wording.
 *
 * Boundaries:
 * - No React, DOM, or layout access; all helpers are deterministic. */

import type { StructuredTone } from "../types";

export interface StateMetric {
  value: number;
  max?: number;
}

export interface TraceDotMeter {
  total: number;
  filled: number;
  capacity: number;
}

export interface StateDelta {
  direction: "up" | "down" | "same";
  amount: number;
}

const OUTCOME_FAILURE_WORDS = new Set([
  "reject",
  "rejects",
  "rejected",
  "fail",
  "fails",
  "failed",
  "failure",
  "denied",
  "deny",
  "blocked",
  "block",
  "error",
  "errors",
  "forbidden",
  "refused",
  "refuse",
]);
const OUTCOME_WARNING_WORDS = new Set([
  "warn",
  "warns",
  "warning",
  "degraded",
  "partial",
  "partially",
  "throttled",
  "retry",
  "retries",
  "timeout",
  "timed",
]);
const OUTCOME_SUCCESS_WORDS = new Set([
  "allowed",
  "allow",
  "allows",
  "pass",
  "passes",
  "passed",
  "passing",
  "success",
  "successful",
  "succeeded",
  "ok",
  "accept",
  "accepted",
  "granted",
  "approved",
]);

/**
 * Parse a state string into its first meaningful count.
 *
 * Recognizes `"N of M"` (value and capacity), `"N tokens"`, and finally the
 * first integer anywhere in the text.
 *
 * Args:
 *   state: Human-readable state string such as `"Bucket has 4 of 4 tokens"`.
 *
 * Returns:
 *   Parsed metric or null when the state contains no integer.
 */
export function parseStateMetric(state: string): StateMetric | null {
  const text = String(state ?? "");
  const ofMatch = /(-?\d+)\s+of\s+(-?\d+)/i.exec(text);
  if (ofMatch) {
    return { value: Number(ofMatch[1]), max: Math.max(1, Number(ofMatch[2])) };
  }
  const tokenMatch = /(-?\d+)\s+tokens?\b/i.exec(text);
  if (tokenMatch) return { value: Number(tokenMatch[1]) };
  const firstInteger = /-?\d+/.exec(text);
  if (firstInteger) return { value: Number(firstInteger[0]) };
  return null;
}

/**
 * Compute a shared dot-meter capacity across trace states.
 *
 * Args:
 *   metrics: Parsed state metrics in chronological order.
 *
 * Returns:
 *   Positive integer capacity (at least 1); uses explicit `max` when present
 *   and otherwise the largest observed value.
 */
export function traceCapacity(metrics: Array<StateMetric | null>): number {
  let capacity = 1;
  for (const metric of metrics) {
    if (!metric) continue;
    const candidate = metric.max ?? metric.value;
    if (Number.isFinite(candidate) && candidate > capacity) capacity = candidate;
  }
  return Math.max(1, capacity);
}

/**
 * Map a value onto at most `maxDots` dots.
 *
 * Args:
 *   value: Current state value.
 *   capacity: Full-scale capacity (at least 1).
 *   maxDots: Maximum number of rendered dots.
 *
 * Returns:
 *   Total/filled dot counts with filled clamped to total.
 */
export function traceDotMeter(value: number, capacity: number, maxDots = 8): TraceDotMeter {
  const safeCapacity = Math.max(1, capacity);
  const total = Math.max(1, Math.min(maxDots, Math.round(safeCapacity)));
  const clampedValue = Math.min(safeCapacity, Math.max(0, value));
  const filled = Math.max(0, Math.min(total, Math.round((clampedValue / safeCapacity) * total)));
  return { total, filled, capacity: safeCapacity };
}

/**
 * Compare two parsed metrics for the timeline delta arrow.
 *
 * Args:
 *   previous: Metric before the event.
 *   next: Metric after the event.
 *
 * Returns:
 *   Direction and absolute amount, or null when either side lacks a number.
 */
export function stateDelta(
  previous: StateMetric | null,
  next: StateMetric | null,
): StateDelta | null {
  if (!previous || !next) return null;
  const difference = next.value - previous.value;
  if (difference > 0) return { direction: "up", amount: difference };
  if (difference < 0) return { direction: "down", amount: Math.abs(difference) };
  return { direction: "same", amount: 0 };
}

/**
 * Infer semantic outcome tone from outcome wording.
 *
 * Failure words win over warning/success words, and negation such as
 * `"not allowed"` counts as failure.
 *
 * Args:
 *   outcome: Free-text outcome sentence from a normalized step trace.
 *
 * Returns:
 *   `"failure"`, `"warning"`, `"success"`, or `"normal"` when neutral.
 */
export function inferOutcomeTone(outcome: string): StructuredTone {
  const lower = String(outcome ?? "").toLowerCase();
  if (/\bnot\s+(?:allowed|accepted|ok|successful|permitted)\b/.test(lower)) {
    return "failure";
  }
  const words = lower.match(/[a-z]+/g) ?? [];
  if (words.some((word) => OUTCOME_FAILURE_WORDS.has(word))) return "failure";
  if (words.some((word) => OUTCOME_WARNING_WORDS.has(word))) return "warning";
  if (words.some((word) => OUTCOME_SUCCESS_WORDS.has(word))) return "success";
  return "normal";
}
