/* Pure reading-position persistence helpers for the Learn reader.
 *
 * Responsibilities:
 * - Store a per-course map of topic id -> anchored position in localStorage
 *   under `cg-scroll:<courseId>`: current section id/index + relative position
 *   within that section, plus the legacy whole-document ratio as a fallback.
 * - Read legacy numeric ratio entries transparently, so reopening existing
 *   positions keeps working after fonts/references change layout.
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

/** Window event announcing an optimistic/confirmed topic read change. */
export const TOPIC_READ_EVENT = "cg:topic-read-changed";

/** Detail carried by {@link TOPIC_READ_EVENT}. */
export interface TopicReadChangeDetail {
  /** Topic whose reading completion is changing. */
  topicId: string;
  /** Optimistic or confirmed read/completed state. */
  read: boolean;
}

/** Optional local read state override used before the server confirms. */
export type TopicReadOverride = TopicReadChangeDetail | null;

/**
 * Build a topic-read change event detail payload.
 *
 * Args:
 *   topicId: Topic whose read state changed.
 *   read: Next read state.
 *
 * Returns:
 *   A plain detail object safe for CustomEvent.detail.
 */
export function topicReadChange(topicId: string, read: boolean): TopicReadChangeDetail {
  return { topicId, read };
}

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


/** Anchored reading position: section id + relative offset, ratio fallback. */
export interface ReadingPositionDetail {
  ratio: number;
  sectionId?: string;
  sectionIndex?: number;
  sectionRatio?: number;
}

/** Parse a structured-or-legacy entry map, keeping invalid entries out. */
export function parseReadingPositionDetails(
  raw: string | null | undefined,
): Record<string, ReadingPositionDetail> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, ReadingPositionDetail> = {};
    for (const [topicId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        result[topicId] = { ratio: clampRatio(value) };
      } else if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        if (typeof record.ratio !== "number" || !Number.isFinite(record.ratio)) continue;
        const detail: ReadingPositionDetail = { ratio: clampRatio(record.ratio) };
        if (typeof record.sectionId === "string" && record.sectionId) {
          detail.sectionId = record.sectionId;
        }
        if (typeof record.sectionIndex === "number" && Number.isFinite(record.sectionIndex)) {
          detail.sectionIndex = Math.max(0, Math.trunc(record.sectionIndex));
        }
        if (typeof record.sectionRatio === "number" && Number.isFinite(record.sectionRatio)) {
          detail.sectionRatio = clampRatio(record.sectionRatio);
        }
        result[topicId] = detail;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Read the anchored reading position for one topic (null when absent).
 */
export function readReadingPositionDetail(
  courseId: string,
  topicId: string,
  storage?: StorageLike | null,
): ReadingPositionDetail | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const details = parseReadingPositionDetails(store.getItem(readingPositionKey(courseId)));
    return Object.prototype.hasOwnProperty.call(details, topicId) ? details[topicId] : null;
  } catch {
    return null;
  }
}

/**
 * Persist an anchored section position while preserving other topics.
 */
export function writeReadingPositionDetail(
  courseId: string,
  topicId: string,
  detail: ReadingPositionDetail,
  storage?: StorageLike | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const details = parseReadingPositionDetails(store.getItem(readingPositionKey(courseId)));
    details[topicId] = {
      ratio: clampRatio(detail.ratio),
      ...(detail.sectionId ? { sectionId: detail.sectionId } : {}),
      ...(detail.sectionIndex !== undefined
        ? { sectionIndex: Math.max(0, Math.trunc(detail.sectionIndex)) }
        : {}),
      ...(detail.sectionRatio !== undefined
        ? { sectionRatio: clampRatio(detail.sectionRatio) }
        : {}),
    };
    store.setItem(readingPositionKey(courseId), JSON.stringify(details));
  } catch {
    // Quota or private-mode failures must not interrupt reading.
  }
}

/**
 * Compute the anchored section + relative position from a scroll offset.
 *
 * Args:
 *   sections: Section metrics in document order ({id, index, top, height}).
 *   scrollY: Current window scroll offset.
 *
 * Returns:
 *   Section id/index and relative 0..1 position, or null when no section fits
 *   (including when scrollY is above the first section, so callers keep the
 *   whole-document ratio fallback instead of jumping past the lesson intro).
 */
export function locateReadingSection(
  sections: ReadonlyArray<{ id: string; index: number; top: number; height: number }>,
  scrollY: number,
): { sectionId: string; sectionIndex: number; sectionRatio: number } | null {
  if (sections.length === 0) return null;
  // Above the first note section the reader is still in the lesson heading /
  // summary intro; omitting the anchor keeps the whole-document ratio fallback.
  if (scrollY < sections[0].top) return null;
  let chosen: (typeof sections)[number] | null = null;
  for (const section of sections) {
    if (section.top <= scrollY + 80) chosen = section;
    else break;
  }
  if (!chosen) return null;
  const height = Math.max(1, chosen.height);
  const offset = scrollY - chosen.top;
  return {
    sectionId: chosen.id,
    sectionIndex: chosen.index,
    sectionRatio: clampRatio(offset / height),
  };
}

/** Compute the scroll target for an anchored section position. */
export function scrollTopForSection(
  section: { top: number; height: number } | null | undefined,
  sectionRatio: number | null | undefined,
  fallbackTarget: number,
): number {
  if (!section || sectionRatio === null || sectionRatio === undefined) return fallbackTarget;
  return Math.round(section.top + clampRatio(sectionRatio) * Math.max(1, section.height));
}
