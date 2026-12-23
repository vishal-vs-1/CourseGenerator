/* Pure helpers for collapsible chapter groups in the Learn curriculum rail.
 *
 * Responsibilities:
 * - Split long topic lists into display chunks of {@link TOPIC_GROUP_SIZE}
 *   with human labels such as "Topics 1–10".
 * - Persist which groups are collapsed per course in localStorage under
 *   `cg-topic-groups:<courseId>`, tolerating missing/corrupt storage.
 *
 * Boundaries:
 * - Pure data/storage helpers only; TopicSidebar owns rendering and
 *   active-group auto-expansion. */

import type { StorageLike } from "./readingPosition";

/** Number of topics placed in each collapsible chapter group. */
export const TOPIC_GROUP_SIZE = 10;

/** Topic counts above this threshold switch the rail to grouped mode. */
export const TOPIC_GROUP_THRESHOLD = 12;

/** Prefix for the per-course collapsed-group storage entry. */
export const TOPIC_GROUPS_KEY_PREFIX = "cg-topic-groups:";

/** One collapsible chunk of topics with one-based inclusive display bounds. */
export interface TopicGroup<T> {
  /** Zero-based group index (also the persisted collapse-state id). */
  index: number;
  /** Human-readable label such as "Topics 1–10". */
  label: string;
  /** One-based inclusive first topic number. */
  start: number;
  /** One-based inclusive last topic number. */
  end: number;
  /** Topics belonging to this group in original order. */
  topics: T[];
}

/**
 * Build the localStorage key for one course's collapsed group list.
 *
 * Args:
 *   courseId: Owning course id.
 *
 * Returns:
 *   The storage key `cg-topic-groups:<courseId>`.
 */
export function topicGroupsKey(courseId: string): string {
  return `${TOPIC_GROUPS_KEY_PREFIX}${courseId}`;
}

/**
 * Decide whether a topic list is long enough to need collapsible groups.
 *
 * Args:
 *   count: Number of topics in the course.
 *   threshold: Minimum count that stays flat; grouping starts above it.
 *
 * Returns:
 *   True when the list should render grouped.
 */
export function shouldGroupTopics(count: number, threshold = TOPIC_GROUP_THRESHOLD): boolean {
  return count > threshold;
}

/**
 * Split an ordered topic list into fixed-size chapter groups.
 *
 * Args:
 *   topics: Topics in curriculum order.
 *   size: Maximum topics per group; defaults to 10.
 *
 * Returns:
 *   Ordered groups with one-based inclusive labels ("Topics 1–10").
 */
export function groupTopics<T>(topics: readonly T[], size = TOPIC_GROUP_SIZE): TopicGroup<T>[] {
  const chunkSize = Math.max(1, Math.floor(size));
  const groups: TopicGroup<T>[] = [];
  for (let start = 0; start < topics.length; start += chunkSize) {
    const end = Math.min(topics.length, start + chunkSize);
    groups.push({
      index: groups.length,
      label: `Topics ${start + 1}\u2013${end}`,
      start: start + 1,
      end,
      topics: topics.slice(start, end),
    });
  }
  return groups;
}

/**
 * Parse a serialized list of collapsed group indexes, dropping invalid entries.
 *
 * Args:
 *   raw: Raw JSON string from storage, or null/undefined.
 *
 * Returns:
 *   Set of non-negative integer group indexes.
 */
export function parseCollapsedGroups(raw: string | null | undefined): Set<number> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const collapsed = new Set<number>();
    for (const value of parsed) {
      if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
        collapsed.add(value);
      }
    }
    return collapsed;
  } catch {
    // Corrupt storage falls back to "all groups expanded".
    return new Set();
  }
}

/** Resolve storage: explicit argument wins, undefined falls back to localStorage. */
function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Read the persisted collapsed group indexes for one course.
 *
 * Args:
 *   courseId: Owning course id.
 *   storage: Optional storage override; defaults to window.localStorage.
 *
 * Returns:
 *   Set of collapsed group indexes; empty when unset or storage fails.
 */
export function readCollapsedGroups(
  courseId: string,
  storage?: StorageLike | null,
): Set<number> {
  const store = resolveStorage(storage);
  if (!store) return new Set();
  try {
    return parseCollapsedGroups(store.getItem(topicGroupsKey(courseId)));
  } catch {
    return new Set();
  }
}

/**
 * Persist the collapsed group indexes for one course.
 *
 * Args:
 *   courseId: Owning course id.
 *   collapsed: Group indexes currently collapsed.
 *   storage: Optional storage override; defaults to window.localStorage.
 */
export function writeCollapsedGroups(
  courseId: string,
  collapsed: Iterable<number>,
  storage?: StorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const sorted = Array.from(new Set(collapsed)).sort((a, b) => a - b);
    store.setItem(topicGroupsKey(courseId), JSON.stringify(sorted));
  } catch {
    // Blocked storage keeps grouping working in memory for this session.
  }
}
