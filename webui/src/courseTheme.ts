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

/* Curated, editorial cover ranges (no neon): each triple spans a harmonious
   hue shift so covers read as rich multi-stop gradients without extra assets. */
const PALETTES: CoursePalette[] = [
  { from: "#3730a3", mid: "#4f46e5", to: "#7c3aed" },
  { from: "#0f766e", mid: "#0d9488", to: "#0e7490" },
  { from: "#9a3412", mid: "#c2410c", to: "#d97706" },
  { from: "#831843", mid: "#9d174d", to: "#be185d" },
  { from: "#1e40af", mid: "#2563eb", to: "#0891b2" },
  { from: "#312e81", mid: "#3730a3", to: "#1d4ed8" },
  { from: "#365314", mid: "#4d7c0f", to: "#0f766e" },
  { from: "#7c2d12", mid: "#9a3412", to: "#b45309" },
  { from: "#7f1d1d", mid: "#9f1239", to: "#be123c" },
  { from: "#0c4a6e", mid: "#075985", to: "#0f766e" },
  { from: "#581c87", mid: "#6d28d9", to: "#4338ca" },
  { from: "#78350f", mid: "#9a3412", to: "#9d174d" },
];

/** Deterministic non-negative hash so palette/pattern choices stay stable. */
function titleHash(title: string): number {
  let hash = 0;
  for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash;
}

/**
 * Stable rich cover gradient chosen from the course title.
 *
 * Args:
 *   title: Course title used only as a deterministic hash key.
 *
 * Returns:
 *   A fresh `{ from, mid, to }` object of hex colours; `from`/`to` keep the
 *   original `{ from, to }` contract for existing callers.
 */
export function coursePalette(title: string): CoursePalette {
  return { ...PALETTES[titleHash(title) % PALETTES.length] };
}

/** Two-letter monogram used as lightweight course cover art. */
export function monogram(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/* Subtle white-on-transparent geometric tiles layered over the cover
   gradient; encoded as inline SVG so cards need no extra assets. */
const PATTERNS: { svg: string; size: string }[] = [
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'><path d='M0 32 32 0M-8 8 8-8M24 40 40 24' stroke='#fff' stroke-opacity='.16' stroke-width='1.2'/></svg>",
    size: "32px 32px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28'><circle cx='6' cy='6' r='1.6' fill='#fff' fill-opacity='.2'/><circle cx='20' cy='20' r='1.6' fill='#fff' fill-opacity='.2'/></svg>",
    size: "28px 28px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='72' height='72' viewBox='0 0 72 72'><g fill='none' stroke='#fff' stroke-opacity='.15' stroke-width='1.3'><circle cx='36' cy='36' r='12'/><circle cx='36' cy='36' r='24'/><circle cx='36' cy='36' r='36'/></g></svg>",
    size: "72px 72px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40' viewBox='0 0 40 40'><path d='M0 20 10 10l10 10-10 10zM20 20 30 10l10 10-10 10z' fill='none' stroke='#fff' stroke-opacity='.16' stroke-width='1.2'/></svg>",
    size: "40px 40px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='36' height='36' viewBox='0 0 36 36'><path d='M18 12v12M12 18h12' stroke='#fff' stroke-opacity='.16' stroke-width='1.3' stroke-linecap='round'/><circle cx='18' cy='18' r='10' fill='none' stroke='#fff' stroke-opacity='.1'/></svg>",
    size: "36px 36px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 48 48'><path d='M0 24q12-12 24 0t24 0M0 48q12-12 24 0t24 0' fill='none' stroke='#fff' stroke-opacity='.14' stroke-width='1.3'/></svg>",
    size: "48px 48px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='36' height='36' viewBox='0 0 36 36'><path d='M36 0H0v36' fill='none' stroke='#fff' stroke-opacity='.1' stroke-width='1'/></svg>",
    size: "36px 36px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M0 24 24 0M0 0l24 24' stroke='#fff' stroke-opacity='.085' stroke-width='1'/></svg>",
    size: "24px 24px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 96 96'><g fill='none' stroke='#fff' stroke-opacity='.14' stroke-width='1.2' stroke-linecap='round'><path d='M-12 64C10 40 36 40 56 60s42 18 64-10'/><path d='M-12 78C14 54 38 54 56 72s42 14 62-12'/><path d='M-6 46C14 26 36 28 54 46s40 16 58-10'/><path d='M10 18c12 8 22 8 34 0s22-8 34 0'/></g></svg>",
    size: "96px 96px",
  },
  {
    svg: "<svg xmlns='http://www.w3.org/2000/svg' width='44' height='44' viewBox='0 0 44 44'><g fill='none' stroke='#fff' stroke-opacity='.14' stroke-width='1.2'><path d='M0 44A44 44 0 0 1 44 0'/><path d='M11 44A33 33 0 0 1 44 11'/><path d='M22 44A22 22 0 0 1 44 22'/></g><circle cx='11' cy='11' r='1.4' fill='#fff' fill-opacity='.2'/></svg>",
    size: "44px 44px",
  },
];

export interface CoursePattern {
  /** Index of the deterministic geometry variant. */
  variant: number;
  /** CSS background-image data URI for the subtle cover overlay. */
  backgroundImage: string;
  /** Tile size keeping the pattern light at any cover width. */
  backgroundSize: string;
}

/** Deterministic subtle geometric overlay chosen from the course title. */
export function coursePattern(title: string): CoursePattern {
  const hash = titleHash(title);
  const variant = hash % PATTERNS.length;
  const pattern = PATTERNS[variant];
  return {
    variant,
    backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(pattern.svg)}")`,
    backgroundSize: pattern.size,
  };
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
