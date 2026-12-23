/**
 * Pure quiz-session helpers shared by the practice builder, session runner,
 * results page, and unit tests.
 *
 * Responsibilities:
 * - Mirror backend `_answers_match` so instant feedback grades a question
 *   exactly like the final submission does.
 * - Persist and validate the practice builder's saved configuration
 *   (`cg-practice:<courseId>`) and the per-session feedback mode in browser
 *   storage without throwing when storage is blocked.
 * - Derive honest, scope-aware UI helpers (weak-topic ids, scope pill
 *   labels/colors, session score text, mastery percentage, topic search).
 *
 * Boundaries: no React, no network calls, no backend writes. Only the storage
 * helpers touch `sessionStorage` (session mode) and `localStorage` (saved
 * practice settings), and every storage read/write tolerates blocked or
 * malformed data.
 */

import type {
  Question,
  SessionScopeKind,
  SessionSummary,
  TopicProgress,
} from "../../types";

/** How a practice session reveals correctness. */
export type PracticeMode = "exam" | "instant";

/** Self-paced question pools offered by the practice builder. */
export type PracticePoolMode = "all" | "missed" | "unseen";

/** Session length choices: quick 10, standard 20, or every eligible question. */
export type PracticeSize = 10 | 20 | 0;

/** Saved practice-builder selections persisted per course. */
export interface SavedPractice {
  mode: PracticePoolMode;
  size: PracticeSize;
  topicIds: string[];
  feedback: PracticeMode;
}

/** Topics below this latest-attempt accuracy are treated as weak. */
export const WEAK_TOPIC_ACCURACY_THRESHOLD = 90;

const SESSION_MODE_PREFIX = "cg-session-mode:";
const PRACTICE_STORAGE_PREFIX = "cg-practice:";

/**
 * Normalize a short answer like the backend: casefold/lowercase, collapse
 * whitespace, and trim spaces plus sentence punctuation from both ends.
 *
 * Args:
 *   value: Raw learner answer or expected answer.
 *
 * Returns:
 *   Canonical string used for comparison.
 */
export function normalizeShortAnswer(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^[ .!?]+|[ .!?]+$/g, "");
}

/**
 * Grade one answer locally with the same rules as backend `_answers_match`.
 *
 * Args:
 *   question: Question metadata (`type` and expected `answer`).
 *   chosen: Answer the learner picked or typed.
 *
 * Returns:
 *   True when the chosen answer matches the expected answer.
 */
export function answersMatch(
  question: Pick<Question, "type" | "answer">,
  chosen: string,
): boolean {
  if (question.type === "short") {
    return normalizeShortAnswer(chosen) === normalizeShortAnswer(String(question.answer));
  }
  return chosen === question.answer;
}

/**
 * Read the stored feedback mode for a session.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *
 * Returns:
 *   "instant" only when explicitly stored, otherwise the "exam" default.
 */
export function readSessionMode(sessionId: string): PracticeMode {
  try {
    return window.sessionStorage.getItem(`${SESSION_MODE_PREFIX}${sessionId}`) === "instant"
      ? "instant"
      : "exam";
  } catch {
    // Private mode or blocked storage: use the default exam flow.
    return "exam";
  }
}

/**
 * Persist the feedback mode chosen when starting a session.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *   mode: Feedback mode for this session.
 */
export function writeSessionMode(sessionId: string, mode: PracticeMode): void {
  try {
    window.sessionStorage.setItem(`${SESSION_MODE_PREFIX}${sessionId}`, mode);
  } catch {
    // Storage unavailable: SessionPage still falls back to exam mode.
  }
}

/**
 * Ensure a session has a stored mode, keeping an existing valid choice.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *   fallback: Mode to store when the session has no valid entry yet.
 *
 * Returns:
 *   The effective mode for the session.
 */
export function ensureSessionMode(sessionId: string, fallback: PracticeMode): PracticeMode {
  try {
    const key = `${SESSION_MODE_PREFIX}${sessionId}`;
    const existing = window.sessionStorage.getItem(key);
    if (existing === "exam" || existing === "instant") return existing;
    window.sessionStorage.setItem(key, fallback);
    return fallback;
  } catch {
    // Storage unavailable: use the in-memory choice for this visit.
    return fallback;
  }
}

/** localStorage key holding the practice-builder selections for one course. */
export function practiceStorageKey(courseId: string): string {
  return `${PRACTICE_STORAGE_PREFIX}${courseId}`;
}

/** Narrow an untrusted value to a valid practice pool mode. */
function isPracticePoolMode(value: unknown): value is PracticePoolMode {
  return value === "all" || value === "missed" || value === "unseen";
}

/** Narrow an untrusted value to a valid practice session size. */
function isPracticeSize(value: unknown): value is PracticeSize {
  return value === 10 || value === 20 || value === 0;
}

/**
 * Parse a serialized practice-builder config, dropping stale topic ids.
 *
 * Args:
 *   raw: Raw localStorage string (or null when nothing was saved).
 *   validTopicIds: Topic ids that still exist in the course.
 *
 * Returns:
 *   The validated selections, or null when absent/malformed.
 */
export function parseSavedPractice(
  raw: string | null,
  validTopicIds: Iterable<string>,
): SavedPractice | null {
  if (!raw) return null;
  const valid = [...validTopicIds];
  const validSet = new Set(valid);
  try {
    const parsed = JSON.parse(raw) as Partial<SavedPractice> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (!isPracticePoolMode(parsed.mode) || !isPracticeSize(parsed.size)) return null;
    if (!Array.isArray(parsed.topicIds)) return null;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const value of parsed.topicIds) {
      if (typeof value !== "string" && typeof value !== "number") continue;
      const id = String(value);
      if (validSet.has(id) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return {
      mode: parsed.mode,
      size: parsed.size,
      // An empty saved list (or one whose topics were deleted) falls back to
      // every current topic so the builder never opens with nothing selected.
      topicIds: ids.length > 0 ? ids : valid,
      feedback: parsed.feedback === "instant" ? "instant" : "exam",
    };
  } catch {
    // Malformed JSON: ignore the stale entry and use fresh defaults.
    return null;
  }
}

/**
 * Serialize practice-builder selections to the persisted JSON shape.
 *
 * Args:
 *   practice: Selections to serialize.
 *
 * Returns:
 *   JSON string containing exactly the saved fields.
 */
export function serializeSavedPractice(practice: SavedPractice): string {
  return JSON.stringify({
    mode: practice.mode,
    size: practice.size,
    topicIds: practice.topicIds,
    feedback: practice.feedback,
  } satisfies SavedPractice);
}

/**
 * Read and validate saved practice-builder selections for a course.
 *
 * Args:
 *   courseId: Course identifier.
 *   validTopicIds: Topic ids that still exist in the course.
 *
 * Returns:
 *   Validated selections, or null when nothing usable is stored.
 */
export function readSavedPractice(
  courseId: string,
  validTopicIds: Iterable<string>,
): SavedPractice | null {
  try {
    return parseSavedPractice(
      window.localStorage.getItem(practiceStorageKey(courseId)),
      validTopicIds,
    );
  } catch {
    // Storage blocked: the builder falls back to defaults for this visit.
    return null;
  }
}

/**
 * Persist practice-builder selections for a course.
 *
 * Args:
 *   courseId: Course identifier.
 *   practice: Selections to store.
 */
export function writeSavedPractice(courseId: string, practice: SavedPractice): void {
  try {
    window.localStorage.setItem(practiceStorageKey(courseId), serializeSavedPractice(practice));
  } catch {
    // Private mode: selections still work for this visit.
  }
}

/**
 * Select topics whose latest-attempt accuracy is below 90%.
 *
 * Unseen topics (answered === 0), topics with no accuracy yet, and topics at
 * or above 90% are excluded so the preset only targets genuine weak spots.
 *
 * Args:
 *   topics: Backend progress topics for one course.
 *
 * Returns:
 *   Ids of the weak topics in their original order.
 */
export function weakTopicIds(
  topics: readonly Pick<TopicProgress, "id" | "answered" | "accuracy">[],
): string[] {
  return topics
    .filter(
      (topic) =>
        topic.answered > 0 &&
        topic.accuracy !== null &&
        topic.accuracy < WEAK_TOPIC_ACCURACY_THRESHOLD,
    )
    .map((topic) => topic.id);
}

/** Counts for the three practice pools within the selected topics. */
export interface SelectedPoolCounts {
  all: number;
  missed: number;
  unseen: number;
}

/**
 * Sum per-topic question counts for the currently selected topic checklist.
 *
 * The practice builder displays these counts next to the pool and "All
 * eligible" options so selecting fewer topics never leaves global course
 * totals looking like available questions.
 *
 * Args:
 *   topics: Course topics available in the builder.
 *   topicCounts: Backend per-topic `{questions, unseen, missed}` map.
 *   selectedTopicIds: Topics currently checked in the checklist.
 *
 * Returns:
 *   Pool counts restricted to selected topics (zeros when none are selected).
 */
export function selectedPoolCounts(
  topics: readonly { id: string }[],
  topicCounts: Readonly<Record<string, { questions: number; unseen: number; missed: number }>>,
  selectedTopicIds: ReadonlySet<string>,
): SelectedPoolCounts {
  let all = 0;
  let missed = 0;
  let unseen = 0;
  for (const topic of topics) {
    if (!selectedTopicIds.has(topic.id)) continue;
    const counts = topicCounts[topic.id];
    if (!counts) continue;
    all += counts.questions;
    missed += counts.missed;
    unseen += counts.unseen;
  }
  return { all, missed, unseen };
}

/**
 * Filter quiz topics by a case-insensitive title substring.
 *
 * Args:
 *   topics: Topics shown in the builder checklist.
 *   query: Raw search text from the topic search input.
 *
 * Returns:
 *   All topics for a blank query, otherwise the matching subset.
 */
export function filterTopics<T extends { title: string }>(
  topics: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...topics];
  return topics.filter((topic) => topic.title.toLowerCase().includes(needle));
}

/**
 * Map a session scope kind to its semantic chip tint token.
 *
 * Args:
 *   scopeKind: Server-classified scope kind (unknown values fall back safely).
 *
 * Returns:
 *   A `tint-*` design-system class name for the scope pill.
 */
export function scopeChipClass(
  scopeKind: SessionScopeKind | string | null | undefined,
): string {
  switch (scopeKind) {
    case "full_course":
      return "tint-green";
    case "mixed_sample":
      return "tint-indigo";
    case "single_topic":
    case "multi_topic":
      return "tint-amber";
    case "missed":
    case "retry":
      return "tint-rose";
    case "unseen":
      return "tint-neutral";
    default:
      // Unknown or legacy scopes stay neutral instead of claiming a meaning.
      return "tint-neutral";
  }
}

// Fallbacks only used when a legacy payload has no server-provided label.
const SCOPE_FALLBACK_LABELS: Partial<Record<SessionScopeKind, string>> = {
  full_course: "Full course",
  mixed_sample: "Mixed sample",
  multi_topic: "Multi-topic",
  single_topic: "Topic quiz",
  missed: "Missed practice",
  unseen: "Unseen practice",
  retry: "Retry missed",
};

/**
 * Format the human scope pill text for one recent session.
 *
 * The server's `scope_label` is authoritative (e.g. "Topic: Streams",
 * "Mixed sample (10/40)"); a deterministic fallback covers legacy or partial
 * payloads.
 *
 * Args:
 *   session: Session summary carrying scope kind and optional server label.
 *
 * Returns:
 *   Short pill label safe to render in compact lists.
 */
export function scopePillLabel(session: {
  scope_kind?: SessionScopeKind | string | null;
  scope_label?: string | null;
}): string {
  const label = typeof session.scope_label === "string" ? session.scope_label.trim() : "";
  if (label) return label;
  const kind = typeof session.scope_kind === "string" ? session.scope_kind : "";
  return SCOPE_FALLBACK_LABELS[kind as SessionScopeKind] ?? "Practice";
}

/**
 * Format one recent-session row's score or draft progress text.
 *
 * Submitted sessions derive the correct count from the server's rounded
 * percentage (`8/10 · 80%`); in-progress sessions report answered progress so
 * a draft never looks like a completed score.
 *
 * Args:
 *   session: Session summary fields from `GET /api/courses/{id}/progress`.
 *
 * Returns:
 *   Compact score/progress string for the recent-sessions list.
 */
export function formatSessionScore(
  session: Pick<SessionSummary, "submitted" | "score" | "total" | "answered">,
): string {
  if (session.submitted) {
    if (session.score === null) return `—/${session.total}`;
    const total = Math.max(0, session.total);
    const correct = total > 0 ? Math.round((session.score * total) / 100) : 0;
    return `${correct}/${total} · ${session.score}%`;
  }
  return `In progress · ${session.answered}/${session.total} answered`;
}

/**
 * Resolve the course mastery percentage shown in the mastery ring.
 *
 * Prefers the server's `mastery_pct` and recomputes from mastered/total only
 * when older payloads omit it.
 *
 * Args:
 *   stats: Course-level mastery fields.
 *
 * Returns:
 *   Rounded percentage 0-100, or null when the course has no questions.
 */
export function masteryPercent(stats: {
  mastery_pct: number | null;
  questions_mastered: number;
  question_count: number;
}): number | null {
  if (stats.mastery_pct !== null) return stats.mastery_pct;
  if (stats.question_count <= 0) return null;
  return Math.round((100 * stats.questions_mastered) / stats.question_count);
}
