/* Small shared visual helpers for course cards and course headers.
 *
 * Also hosts the tiny localStorage reader/writer used by the dashboard to
 * remember the last opened course/topic without a storage migration.
 */

export type LearnerStatus = "not_started" | "started" | "complete";

export const STATUS_META: Record<
  LearnerStatus,
  { label: string; chip: string }
> = {
  complete: { label: "Complete", chip: "tint-green" },
  started: { label: "Started", chip: "tint-indigo" },
  not_started: { label: "Not started", chip: "tint-neutral" },
};

export interface CoursePalette {
  /** Start colour of the deterministic cover gradient. */
  from: string;
  /** Midpoint stop for richer multi-stop gradients; existing callers may ignore it. */
  mid: string;
  /** End colour of the deterministic cover gradient. */
  to: string;
}

/* Distinct, desaturated-but-personal identity colours shared by every course
 * surface (library card, row, continue banner, and course header). Each hue
 * stays recognisable while every stop keeps AA white monogram glyphs
 * (theme.test.ts checks every stop). */
export const COURSE_PALETTES: readonly CoursePalette[] = [
  { from: "#41456f", mid: "#505584", to: "#5f6494" }, // indigo
  { from: "#486450", mid: "#527659", to: "#587d5e" }, // sage
  { from: "#7a4738", mid: "#8c5443", to: "#9c6350" }, // copper
  { from: "#7a5920", mid: "#876526", to: "#92702a" }, // amber
  { from: "#5e4478", mid: "#70528c", to: "#8262a0" }, // violet
  { from: "#2f5559", mid: "#3c686d", to: "#4b7c82" }, // teal
  { from: "#7a3f4d", mid: "#8e4b5a", to: "#a15b6b" }, // rose
  { from: "#46536b", mid: "#55647e", to: "#64738d" }, // slate
];

/** Deterministic non-negative hash so palette choices stay stable. */
function titleHash(title: string): number {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash;
}

/**
 * Stable muted identity colour chosen from the course title.
 *
 * Args:
 *   title: Course title used only as a deterministic hash key.
 *
 * Returns:
 *   A fresh `{ from, mid, to }` object of muted hex colours.
 */
export function coursePalette(title: string): CoursePalette {
  return { ...COURSE_PALETTES[titleHash(title) % COURSE_PALETTES.length] };
}

/** Two-letter monogram used as lightweight course cover art. */
export function monogram(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export interface CoursePattern {
  /** Kept for API compatibility; decorative patterns were removed. */
  variant: number;
  /** Always "none": covers no longer render patterned overlays. */
  backgroundImage: string;
  /** Always "auto". */
  backgroundSize: string;
}

/** Patterned covers were removed in the 2026 simplification; return no overlay. */
export function coursePattern(title: string): CoursePattern {
  titleHash(title);
  return { variant: 0, backgroundImage: "none", backgroundSize: "auto" };
}

/** localStorage prefix for the zero-migration "last opened" pointer. */
export const LAST_VISITED_PREFIX = "cg-last-visited:";

export interface LastVisited {
  courseId: string;
  topicId: string | null;
  topicTitle: string | null;
  /** Epoch milliseconds of the most recent visit. */
  at: number;
}

function parseLastVisited(courseId: string, raw: string | null): LastVisited | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LastVisited> | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.at !== "number") return null;
    return {
      courseId,
      topicId: typeof parsed.topicId === "string" ? parsed.topicId : null,
      topicTitle: typeof parsed.topicTitle === "string" ? parsed.topicTitle : null,
      at: parsed.at,
    };
  } catch {
    return null;
  }
}

/** Read the last-visited record for one course, or null if absent/invalid. */
export function readLastVisited(courseId: string): LastVisited | null {
  try {
    return parseLastVisited(
      courseId,
      window.localStorage.getItem(`${LAST_VISITED_PREFIX}${courseId}`),
    );
  } catch {
    return null;
  }
}

/**
 * Remember that the user opened a course (and optionally a topic).
 *
 * Omitted patch fields keep the previous topic so visiting a course from a
 * quiz CTA does not erase where the reader left off; pass `null` to clear.
 */
export function recordLastVisited(
  courseId: string,
  patch: { topicId?: string | null; topicTitle?: string | null } = {},
): void {
  const previous = readLastVisited(courseId);
  const next: LastVisited = {
    courseId,
    topicId: "topicId" in patch ? (patch.topicId ?? null) : (previous?.topicId ?? null),
    topicTitle: "topicTitle" in patch ? (patch.topicTitle ?? null) : (previous?.topicTitle ?? null),
    at: Date.now(),
  };
  try {
    window.localStorage.setItem(`${LAST_VISITED_PREFIX}${courseId}`, JSON.stringify(next));
  } catch {
    /* Private mode: momentum still works for the current page load. */
  }
}

/** Drop a course's last-visited pointer (used when the course is deleted). */
export function clearLastVisited(courseId: string): void {
  try {
    window.localStorage.removeItem(`${LAST_VISITED_PREFIX}${courseId}`);
  } catch {
    /* Storage unavailable; nothing to clean up. */
  }
}

/** Most recent last-visited record across all courses, if any. */
export function latestLastVisited(): LastVisited | null {
  let latest: LastVisited | null = null;
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !key.startsWith(LAST_VISITED_PREFIX)) continue;
      const courseId = key.slice(LAST_VISITED_PREFIX.length);
      const entry = parseLastVisited(courseId, window.localStorage.getItem(key));
      if (entry && (!latest || entry.at > latest.at)) latest = entry;
    }
  } catch {
    return latest;
  }
  return latest;
}
