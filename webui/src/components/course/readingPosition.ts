/* Pure reading-position persistence helpers for the Learn reader.
 *
 * Responsibilities:
 * - Store a per-course map of topic id -> scroll ratio (0..1) in localStorage
 *   under `cg-scroll:<courseId>` so reopening a topic restores the reading spot.
 * - Clamp/validate values defensively so malformed or blocked storage never
 *   breaks the reader (storage failures degrade to "no saved position").
 *
 * Boundaries:
 * - Pure data helpers only (storage is injectable); no React or DOM scrolling.
 *   TopicReader and useCourseReader own the window.scrollTo integration. */

/** Minimal storage contract so helpers can be tested with a fake map. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Prefix for the per-course reading-position map in localStorage. */
export const READING_POSITION_KEY_PREFIX = "cg-scroll:";

/**
 * Build the localStorage key holding one course's topic scroll ratios.
 *
 * Args:
 *   courseId: Owning course id.
 *
 * Returns:
 *   The storage key `cg-scroll:<courseId>`.
 */
export function readingPositionKey(courseId: string): string {
  return `${READING_POSITION_KEY_PREFIX}${courseId}`;
}

/**
 * Clamp a ratio into the inclusive 0..1 range; non-finite values become 0.
 *
 * Args:
 *   value: Candidate scroll ratio.
 *
 * Returns:
 *   A finite ratio between 0 and 1.
 */
export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Convert a window scroll offset into a 0..1 ratio for the current document.
 *
 * Args:
 *   scrollY: Current vertical scroll offset in pixels.
 *   scrollHeight: Full document height in pixels.
 *   viewportHeight: Visible viewport height in pixels.
 *
 * Returns:
 *   The clamped ratio, or 0 when the document cannot scroll.
 */
export function computeScrollRatio(
  scrollY: number,
  scrollHeight: number,
  viewportHeight: number,
): number {
  const maxScroll = scrollHeight - viewportHeight;
  if (!Number.isFinite(maxScroll) || maxScroll <= 0) return 0;
  const offset = Number.isFinite(scrollY) ? scrollY : 0;
  return clampRatio(offset / maxScroll);
}

/**
 * Convert a saved ratio back into a pixel scroll offset for the current document.
 *
 * Args:
 *   ratio: Saved ratio, or null/undefined when no position was stored.
 *   scrollHeight: Full document height in pixels.
 *   viewportHeight: Visible viewport height in pixels.
 *
 * Returns:
 *   The whole-pixel scroll target; 0 when no ratio exists or scrolling is impossible.
 */
export function computeScrollTop(
  ratio: number | null | undefined,
  scrollHeight: number,
  viewportHeight: number,
): number {
  if (ratio === null || ratio === undefined) return 0;
  const maxScroll = scrollHeight - viewportHeight;
  if (!Number.isFinite(maxScroll) || maxScroll <= 0) return 0;
  return Math.round(clampRatio(ratio) * maxScroll);
}

/**
 * Parse a serialized topic-id -> ratio map, dropping invalid entries.
 *
 * Args:
 *   raw: Raw JSON string from storage, or null/undefined.
 *
 * Returns:
 *   A clean map of topic ids to clamped ratios.
 */
export function parseReadingPositions(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const positions: Record<string, number> = {};
    for (const [topicId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        positions[topicId] = clampRatio(value);
      }
    }
    return positions;
  } catch {
    // Corrupt JSON should behave like a missing map rather than crash reading.
    return {};
  }
}

/** Resolve the storage to use: explicit argument wins, undefined falls back to localStorage. */
function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // Blocked storage (private mode / sandbox) simply disables persistence.
    return null;
  }
}

/**
 * Read every saved topic scroll ratio for one course.
 *
 * Args:
 *   courseId: Owning course id.
 *   storage: Optional storage override; defaults to window.localStorage.
 *
 * Returns:
 *   Map of topic id -> ratio; empty when nothing is stored or storage fails.
 */
export function readReadingPositions(
  courseId: string,
  storage?: StorageLike | null,
): Record<string, number> {
  const store = resolveStorage(storage);
  if (!store) return {};
  try {
    return parseReadingPositions(store.getItem(readingPositionKey(courseId)));
  } catch {
    return {};
  }
}

/**
 * Read the saved scroll ratio for one topic.
 *
 * Args:
 *   courseId: Owning course id.
 *   topicId: Topic whose position is requested.
 *   storage: Optional storage override; defaults to window.localStorage.
 *
 * Returns:
 *   The stored ratio (0..1), or null when the topic has no saved position.
 */
export function readReadingPosition(
  courseId: string,
  topicId: string,
  storage?: StorageLike | null,
): number | null {
  const positions = readReadingPositions(courseId, storage);
  return Object.prototype.hasOwnProperty.call(positions, topicId) ? positions[topicId] : null;
}

/**
 * Persist one topic's scroll ratio while preserving other topics in the course.
 *
 * Args:
 *   courseId: Owning course id.
 *   topicId: Topic being read.
 *   ratio: Current scroll ratio; clamped to 0..1 before storage.
 *   storage: Optional storage override; defaults to window.localStorage.
 */
export function writeReadingPosition(
  courseId: string,
  topicId: string,
  ratio: number,
  storage?: StorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const positions = readReadingPositions(courseId, store);
    positions[topicId] = clampRatio(ratio);
    store.setItem(readingPositionKey(courseId), JSON.stringify(positions));
  } catch {
    // Quota or private-mode failures must not interrupt reading.
  }
}
