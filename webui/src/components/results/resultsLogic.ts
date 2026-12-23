/**
 * Pure grading and revision helpers for the session results page.
 *
 * Responsibilities:
 * - Classify each result as correct, incorrect, or skipped using `isAnswered`
 *   so whitespace-only typed answers count as skipped.
 * - Summarize counts and compute per-topic performance bars.
 * - Rank topics below full correctness into a short recommended revision list.
 *
 * Boundaries: no React, network, storage, or side effects; ResultsPage owns
 * fetching and presentation.
 */

import { isAnswered } from "../quiz/quizLogic";
import type { ResultItem } from "../../types";

/** Aggregate outcome counts for one results list. */
export interface ResultsSummary {
  total: number;
  correct: number;
  incorrect: number;
  skipped: number;
  /** Rounded percentage of correct answers over all questions (0 when empty). */
  pct: number;
}

/** Per-topic performance row backing the results bars. */
export interface TopicPerformance {
  /** Topic id, or null when the question is not assigned to a topic. */
  topicId: string | null;
  /** Topic title from notes, or "Unassigned" when unavailable. */
  title: string;
  total: number;
  correct: number;
  incorrect: number;
  skipped: number;
  /** Rounded percent correct for this topic (0 when total is 0). */
  pct: number;
}

/**
 * Return whether a result was left unanswered (blank or whitespace only).
 *
 * Args:
 *   result: One graded result row.
 *
 * Returns:
 *   True when the learner submitted no non-blank answer.
 */
export function isSkippedResult(result: Pick<ResultItem, "chosen">): boolean {
  return !isAnswered(result.chosen);
}

/**
 * Return whether a result counts as correct in the summary cards.
 *
 * A blank answer is never correct even if a legacy payload flags it so.
 *
 * Args:
 *   result: One graded result row.
 *
 * Returns:
 *   True when graded correct with a non-blank answer.
 */
export function isCorrectResult(
  result: Pick<ResultItem, "chosen" | "correct">,
): boolean {
  return result.correct && isAnswered(result.chosen);
}

/**
 * Count correct, incorrect, and skipped outcomes for a results list.
 *
 * Args:
 *   results: Graded result rows in session order.
 *
 * Returns:
 *   Summary counts and rounded percent correct.
 */
export function summarizeResults(results: readonly ResultItem[]): ResultsSummary {
  const total = results.length;
  let correct = 0;
  let skipped = 0;
  for (const result of results) {
    if (isSkippedResult(result)) skipped += 1;
    else if (isCorrectResult(result)) correct += 1;
  }
  const incorrect = Math.max(0, total - correct - skipped);
  const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
  return { total, correct, incorrect, skipped, pct };
}

/**
 * Group results by topic and compute per-topic correctness.
 *
 * Rows keep the order topics first appear in the session. Missing topic ids or
 * titles without a fetched note title fall back to "Unassigned".
 *
 * Args:
 *   results: Graded result rows in session order.
 *   topicTitles: Topic id -> title lookup from the course notes payload.
 *
 * Returns:
 *   One performance row per distinct topic (including the unassigned bucket).
 */
export function buildTopicPerformance(
  results: readonly ResultItem[],
  topicTitles: Readonly<Record<string, string>> = {},
): TopicPerformance[] {
  const buckets = new Map<string, TopicPerformance>();
  for (const result of results) {
    const rawId = result.question.topic_id;
    const topicId = typeof rawId === "string" && rawId.trim() ? rawId : null;
    const key = topicId ?? "__unassigned__";
    let row = buckets.get(key);
    if (!row) {
      const lookup = topicId ? topicTitles[topicId]?.trim() : "";
      row = {
        topicId,
        title: lookup || "Unassigned",
        total: 0,
        correct: 0,
        incorrect: 0,
        skipped: 0,
        pct: 0,
      };
      buckets.set(key, row);
    }
    row.total += 1;
    if (isSkippedResult(result)) row.skipped += 1;
    else if (isCorrectResult(result)) row.correct += 1;
    else row.incorrect += 1;
  }
  const rows = [...buckets.values()];
  for (const row of rows) {
    row.pct = row.total > 0 ? Math.round((row.correct / row.total) * 100) : 0;
  }
  return rows;
}

/**
 * Pick the topics most in need of revision (below 100% correct).
 *
 * Args:
 *   performance: Per-topic performance rows.
 *   limit: Maximum number of topics to return (default 5).
 *
 * Returns:
 *   Worst-performing topics first (lowest percent, then most missed).
 */
export function recommendedRevisions(
  performance: readonly TopicPerformance[],
  limit = 5,
): TopicPerformance[] {
  return performance
    .filter((row) => row.total > 0 && row.correct < row.total)
    .sort((a, b) => {
      if (a.pct !== b.pct) return a.pct - b.pct;
      const aMissed = a.incorrect + a.skipped;
      const bMissed = b.incorrect + b.skipped;
      if (aMissed !== bMissed) return bMissed - aMissed;
      return a.title.localeCompare(b.title);
    })
    .slice(0, Math.max(0, limit));
}
