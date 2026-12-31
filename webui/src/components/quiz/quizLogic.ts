/**
 * Pure quiz-session helpers shared by the practice builder, session runner,
 * results page, and unit tests.
 *
 * Responsibilities:
 * - Mirror backend `_answers_match` so instant feedback grades a question
 *   exactly like the final submission does.
 * - Persist and validate the practice builder's saved configuration
 *   (`cg-practice:<courseId>`), the per-session feedback mode, and the
 *   optional per-session timer marker without throwing when storage is
 *   blocked.
 * - Derive honest, scope-aware UI helpers (weak-topic ids, scope pill
 *   labels/colors, session score text, mastery percentage, topic search).
 * - Provide small session-navigation helpers (blank-answer detection, resume
 *   index resolution, next-unanswered lookup) shared by the runner and tests.
 *
 * Boundaries: no React, no network calls, no backend writes. Only the storage
 * helpers touch `sessionStorage` (session mode) and `localStorage` (saved
 * practice settings and timer markers), and every storage read/write tolerates
 * blocked or malformed data.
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
export type PracticePoolMode = "all" | "missed" | "unseen" | "weak";

/** Session length: 0 means all eligible; positive values are 1-100 custom. */
export type PracticeSize = number;

/** Saved practice-builder selections persisted per course. */
export interface SavedPractice {
  mode: PracticePoolMode;
  size: PracticeSize;
  topicIds: string[];
  feedback: PracticeMode;
  /** Whether new sessions started from this builder get a countdown timer. */
  timed: boolean;
  /** Whether new sessions shuffle question order. */
  shuffleQuestions: boolean;
  /** Whether new sessions shuffle answer-option order. */
  shuffleAnswers: boolean;
}

/** Sentinel topic id used by the practice builder for unassigned questions. */
export const UNASSIGNED_TOPIC_ID = "__unassigned__";

/** Inclusive bounds for a custom session question count. */
export const MIN_CUSTOM_QUESTIONS = 1;
export const MAX_CUSTOM_QUESTIONS = 100;

/** Topics below this latest-attempt accuracy are treated as weak. */
export const WEAK_TOPIC_ACCURACY_THRESHOLD = 90;

/** Countdown seconds allotted per question when timed mode is enabled. */
export const SECONDS_PER_QUESTION = 60;

const SESSION_MODE_PREFIX = "cg-session-mode:";
const PRACTICE_STORAGE_PREFIX = "cg-practice:";
const SESSION_TIMER_PREFIX = "cg-session-timer:";

/**
 * Normalize a short answer like the backend `normalize_answer`: lowercase, no
 * spacing, edge punctuation, leading article, letter hyphens, or simple plural.
 *
 * Args:
 *   value: Raw learner answer or expected answer.
 *
 * Returns:
 *   Canonical string used for comparison.
 */
export function normalizeShortAnswer(value: string): string {
  const text = value
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^[ .!?,;:"'`]+|[ .!?,;:"'`]+$/g, "")
    .replace(/^(?:the|an|a) /, "")
    .replace(/(?<=\p{L})[-_](?=\p{L})/gu, " ");
  return text.split(" ").map(singular).join("");
}

/** Drop a simple English plural ending from a longer plain word. */
function singular(word: string): string {
  if (word.length <= 3 || !/^\p{L}+$/u.test(word) || !word.endsWith("s")) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:sses|xes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  return word.slice(0, -1);
}

/** Edge punctuation stripped before HTTP status-code comparison. */
const ANSWER_EDGE = /^[ .!?,;:"'`]+|[ .!?,;:"'`]+$/g;

/** Match a bare status code, "HTTP 429", or "429 Too Many Requests". */
const HTTP_STATUS = /^(?:http\s+)?([1-5]\d{2})(?:\s+.*)?$/;

/** Extract a three-digit HTTP status code from an answer phrase, if any. */
function statusCode(value: string): string | null {
  const clean = value
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(ANSWER_EDGE, "");
  const match = HTTP_STATUS.exec(clean);
  return match ? match[1] : null;
}

/** Return every textual variant accepted for one short answer. */
function acceptedAnswerForms(
  expected: string,
  acceptedAnswers: readonly string[] = [],
): string[] {
  const forms: string[] = [];
  for (const raw of [expected, ...(acceptedAnswers ?? [])]) {
    const value = String(raw ?? "").trim();
    if (!value) continue;
    forms.push(value);
    // The space before "(" keeps "O(n)" and "f(x)" whole.
    const alias = /^(.+\S)\s+\(([^()]+)\)$/.exec(value);
    if (alias) forms.push(alias[1], alias[2]);
  }
  return [...new Set(forms)];
}

/**
 * Compare a typed answer with the expected one and any accepted alternatives,
 * accepting either half of "Long name (ABBR)" and HTTP status-code wording
 * ("HTTP 429" / "429" / "429 Too Many Requests"). Mirrors
 * `short_answer_matches` in `domain/answers.py`.
 *
 * Args:
 *   expected: Answer stored with the question.
 *   chosen: What the learner typed.
 *   acceptedAnswers: Optional accepted alternative answers.
 *
 * Returns:
 *   True when both mean the same.
 */
export function shortAnswerMatches(
  expected: string,
  chosen: string,
  acceptedAnswers: readonly string[] = [],
): boolean {
  const given = normalizeShortAnswer(chosen);
  if (!given) return false;
  const forms = acceptedAnswerForms(expected, acceptedAnswers);
  if (forms.some((item) => normalizeShortAnswer(item) === given)) return true;
  const expectedCode = statusCode(expected);
  if (expectedCode !== null) {
    // Accept the bare code or status line whenever the expected answer is an
    // HTTP status code.
    return statusCode(chosen) === expectedCode;
  }
  return false;
}

/**
 * Grade one answer locally with the same rules as backend `_answers_match`:
 * typed answers use accepted alternatives and HTTP status equivalence, while
 * rubric/descriptive short answers are never auto-accepted by the short-text
 * matcher (results show the model answer and rubric instead).
 *
 * Args:
 *   question: Question metadata (`type`, `answer`, and optional assessment fields).
 *   chosen: Answer the learner picked or typed.
 *
 * Returns:
 *   True when the chosen answer matches the expected answer.
 */
export function answersMatch(
  question: Pick<Question, "type" | "answer" | "accepted_answers" | "grading">,
  chosen: string,
): boolean {
  if (question.type === "short") {
    if (question.grading === "rubric") return false;
    return shortAnswerMatches(
      String(question.answer),
      chosen,
      question.accepted_answers ?? [],
    );
  }
  return chosen === question.answer;
}

/**
 * Return whether an answer counts as attempted.
 *
 * Whitespace-only short answers are treated as blank everywhere (answered
 * counts, navigator state, submit summary, and results skipped counts) so a
 * stray space never inflates progress or hides an unanswered question.
 *
 * Args:
 *   value: Raw answer text from local state, a draft, or results.
 *
 * Returns:
 *   True when the trimmed value is non-empty.
 */
export function isAnswered(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Drop blank answers before persisting a draft or submitting a session.
 *
 * Local inputs keep the raw text so typing spaces is harmless, while the
 * server receives only genuine attempts.
 *
 * Args:
 *   answers: Question-id keyed raw answer map.
 *
 * Returns:
 *   New map containing only non-blank answers.
 */
export function sanitizeAnswers(
  answers: Readonly<Record<string, string>>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [questionId, value] of Object.entries(answers)) {
    if (isAnswered(value)) clean[questionId] = value;
  }
  return clean;
}

/**
 * Clamp a question index into the valid range for a session.
 *
 * Args:
 *   index: Requested zero-based question index.
 *   total: Number of questions in the session.
 *
 * Returns:
 *   Zero when there are no questions, otherwise an integer in [0, total - 1].
 */
export function clampQuestionIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  const normalized =
    typeof index === "number" && Number.isFinite(index) ? Math.trunc(index) : 0;
  return Math.max(0, Math.min(total - 1, normalized));
}

/**
 * Find the zero-based index of the last attempted question in session order.
 *
 * Args:
 *   questionIds: Question ids in frozen session order.
 *   answers: Question-id keyed answer map.
 *
 * Returns:
 *   Index of the last non-blank answer, or -1 when nothing is answered.
 */
export function lastAnsweredIndex(
  questionIds: readonly string[],
  answers: Readonly<Record<string, string>>,
): number {
  for (let index = questionIds.length - 1; index >= 0; index -= 1) {
    if (isAnswered(answers[questionIds[index]])) return index;
  }
  return -1;
}

/**
 * Resolve the question index to show when a session loads.
 *
 * Backend `current_index` is authoritative and clamped. Legacy drafts that
 * never persisted an index arrive with 0 while answers exist; those resume at
 * the last attempted question so the learner does not start over at question 1.
 *
 * Args:
 *   currentIndex: Backend-persisted question index (may be missing/legacy).
 *   questionIds: Question ids in frozen session order.
 *   answers: Restored draft answers.
 *
 * Returns:
 *   Zero-based index in [0, questionIds.length - 1], or 0 for an empty list.
 */
export function resolveInitialIndex(
  currentIndex: number | null | undefined,
  questionIds: readonly string[],
  answers: Readonly<Record<string, string>> = {},
): number {
  const total = questionIds.length;
  if (total <= 0) return 0;
  const raw =
    typeof currentIndex === "number" && Number.isFinite(currentIndex)
      ? Math.trunc(currentIndex)
      : 0;
  const clamped = clampQuestionIndex(raw, total);
  // Only legacy zero positions fall back; explicit positive positions win.
  if (raw <= 0 && clamped === 0) {
    const last = lastAnsweredIndex(questionIds, answers);
    if (last > 0) return last;
  }
  return clamped;
}

/**
 * Find the next unanswered question after the current position, wrapping once.
 *
 * Args:
 *   questionIds: Question ids in frozen session order.
 *   answers: Question-id keyed answer map.
 *   fromIndex: Current zero-based question index.
 *
 * Returns:
 *   The next unanswered index, or -1 when no other question is unanswered.
 */
export function nextUnansweredIndex(
  questionIds: readonly string[],
  answers: Readonly<Record<string, string>>,
  fromIndex: number,
): number {
  const total = questionIds.length;
  if (total <= 0) return -1;
  const start = clampQuestionIndex(fromIndex, total);
  // Skip the current question itself: jumping "next" should move the learner.
  for (let offset = 1; offset < total; offset += 1) {
    const candidate = (start + offset) % total;
    if (!isAnswered(answers[questionIds[candidate]])) return candidate;
  }
  return -1;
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

/** localStorage key holding the optional timer marker for one session. */
export function sessionTimerKey(sessionId: string): string {
  return `${SESSION_TIMER_PREFIX}${sessionId}`;
}

/**
 * Total countdown seconds for a timed session.
 *
 * Args:
 *   questionCount: Number of questions actually included in the session.
 *
 * Returns:
 *   Seconds at 60 seconds per question (0 for an empty session).
 */
export function sessionTimerSeconds(questionCount: number): number {
  if (!Number.isFinite(questionCount) || questionCount <= 0) return 0;
  return Math.floor(questionCount) * SECONDS_PER_QUESTION;
}

/**
 * Persist the timer marker (total/remaining seconds) for a session.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *   totalSeconds: Positive integer seconds; non-positive values clear the marker.
 */
export function writeSessionTimer(sessionId: string, totalSeconds: number): void {
  if (!sessionId) return;
  const seconds = Math.floor(totalSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    clearSessionTimer(sessionId);
    return;
  }
  try {
    window.localStorage.setItem(sessionTimerKey(sessionId), String(seconds));
  } catch {
    // Storage unavailable: the session still runs, just without a persisted timer.
  }
}

/**
 * Read the timer marker for a session.
 *
 * Args:
 *   sessionId: Practice session identifier.
 *
 * Returns:
 *   Positive integer seconds when a valid marker exists, otherwise null.
 */
export function readSessionTimer(sessionId: string): number | null {
  try {
    const raw = window.localStorage.getItem(sessionTimerKey(sessionId));
    if (!raw || !/^\d+$/.test(raw.trim())) return null;
    const seconds = Number(raw.trim());
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    // Storage blocked: treat the session as untimed.
    return null;
  }
}

/**
 * Remove the timer marker for a session (for example after submission).
 *
 * Args:
 *   sessionId: Practice session identifier.
 */
export function clearSessionTimer(sessionId: string): void {
  try {
    window.localStorage.removeItem(sessionTimerKey(sessionId));
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

/**
 * Format remaining seconds as mm:ss for the session countdown.
 *
 * Args:
 *   totalSeconds: Remaining seconds (negative values clamp to 00:00).
 *
 * Returns:
 *   Zero-padded minute:second text with minutes allowed above 59.
 */
export function formatCountdown(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** localStorage key holding the practice-builder selections for one course. */
export function practiceStorageKey(courseId: string): string {
  return `${PRACTICE_STORAGE_PREFIX}${courseId}`;
}

/** Narrow an untrusted value to a valid practice pool mode. */
function isPracticePoolMode(value: unknown): value is PracticePoolMode {
  return value === "all" || value === "missed" || value === "unseen" || value === "weak";
}

/**
 * Clamp a question-count value into the supported 1-100 range.
 *
 * Args:
 *   value: Numeric custom count or preset.
 *
 * Returns:
 *   Rounded integer in [1, 100], falling back to 1 for non-finite input.
 */
export function clampQuestionCount(value: number): number {
  if (!Number.isFinite(value)) return MIN_CUSTOM_QUESTIONS;
  return Math.max(
    MIN_CUSTOM_QUESTIONS,
    Math.min(MAX_CUSTOM_QUESTIONS, Math.round(value)),
  );
}

/**
 * Parse a custom question-count field without coercing an empty draft to 1.
 *
 * Args:
 *   raw: Raw input value while the learner is typing.
 *
 * Returns:
 *   Clamped 1-100 count, or null when the field is empty, zero, negative, or
 *   not a finite number so the Start action can stay disabled.
 */
export function parseCustomQuestionCount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < MIN_CUSTOM_QUESTIONS) return null;
  return clampQuestionCount(value);
}

/**
 * Normalize a custom count field on blur or submit.
 *
 * Args:
 *   raw: Raw input value.
 *
 * Returns:
 *   String form of the clamped 1-100 count (blank/invalid becomes "1").
 */
export function normalizeCustomQuestionInput(raw: string): string {
  return String(parseCustomQuestionCount(raw) ?? MIN_CUSTOM_QUESTIONS);
}

/**
 * Resolve the topic ids sent to session creation.
 *
 * Selecting every topic (including the Unassigned pseudo-topic when present)
 * sends an empty list so the server uses the full pool; any narrower selection
 * sends explicit ids, including "__unassigned__" when checked.
 *
 * Args:
 *   selectedTopicIds: Topic ids checked in the builder.
 *   allTopicIds: Every topic id available in the builder.
 *
 * Returns:
 *   Empty array for all-selected, otherwise the selected ids in entry order.
 */
export function sessionTopicIds(
  selectedTopicIds: ReadonlySet<string>,
  allTopicIds: readonly string[],
): string[] {
  if (allTopicIds.length > 0 && allTopicIds.every((id) => selectedTopicIds.has(id))) {
    return [];
  }
  return [...selectedTopicIds];
}

/** Narrow an untrusted value to a valid practice session size. */
function isPracticeSize(value: unknown): value is PracticeSize {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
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
      // Older saved configs omitted the timer flag; default them to untimed.
      timed: parsed.timed === true,
      // Older saved configs omitted shuffle options; default both on like new sessions.
      shuffleQuestions: parsed.shuffleQuestions !== false,
      shuffleAnswers: parsed.shuffleAnswers !== false,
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
    timed: practice.timed === true,
    shuffleQuestions: practice.shuffleQuestions === true,
    shuffleAnswers: practice.shuffleAnswers === true,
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
  topics: readonly (Pick<TopicProgress, "id" | "answered" | "accuracy"> & {
    weak?: boolean;
    missed?: number;
  })[],
): string[] {
  return topics
    .filter((topic) => {
      if (typeof topic.weak === "boolean") return topic.weak;
      // Fallback for cached payloads: require a current miss + low accuracy.
      return (
        topic.answered > 0 &&
        (topic.missed ?? 0) > 0 &&
        topic.accuracy !== null &&
        topic.accuracy < WEAK_TOPIC_ACCURACY_THRESHOLD
      );
    })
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
    case "missed":
    case "retry":
      // Missed/retry attempts need attention; other scopes are routine labels.
      return "tint-rose";
    case "full_course":
    case "mixed_sample":
    case "single_topic":
    case "multi_topic":
    case "unseen":
    default:
      return "tint-neutral";
  }
}

// Fallbacks only used when a legacy payload has no server-provided label.
const SCOPE_FALLBACK_LABELS: Partial<Record<SessionScopeKind, string>> = {
  full_course: "Full course",
  mixed_sample: "Practice",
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
 * "10-question practice"); a deterministic fallback covers legacy or partial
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
