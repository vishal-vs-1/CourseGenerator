/**
 * Unit tests for the pure quiz helpers (`quizLogic.ts`).
 *
 * Covers answer grading parity with the backend, blank-answer detection,
 * resume-index and next-unanswered helpers, weak-topic selection, scope pill
 * formatting/colors for every scope kind, score formatting, mastery percentage
 * resolution, topic filtering, practice persistence (including the timed
 * toggle), session feedback-mode storage, and timer marker helpers. All tests
 * are deterministic and offline; storage helpers run against jsdom's
 * localStorage/sessionStorage, which the shared test setup clears between
 * specs.
 */

import { describe, expect, it } from "vitest";

import {
  MAX_CUSTOM_QUESTIONS,
  MIN_CUSTOM_QUESTIONS,
  SECONDS_PER_QUESTION,
  UNASSIGNED_TOPIC_ID,
  WEAK_TOPIC_ACCURACY_THRESHOLD,
  answersMatch,
  clampQuestionCount,
  clampQuestionIndex,
  clearSessionTimer,
  ensureSessionMode,
  filterTopics,
  formatCountdown,
  formatSessionScore,
  isAnswered,
  lastAnsweredIndex,
  masteryPercent,
  nextUnansweredIndex,
  normalizeCustomQuestionInput,
  parseCustomQuestionCount,
  parseSavedPractice,
  practiceStorageKey,
  readSavedPractice,
  readSessionMode,
  readSessionTimer,
  resolveInitialIndex,
  sanitizeAnswers,
  scopeChipClass,
  scopePillLabel,
  selectedPoolCounts,
  serializeSavedPractice,
  sessionTopicIds,
  sessionTimerKey,
  shortAnswerMatches,
  sessionTimerSeconds,
  weakTopicIds,
  writeSavedPractice,
  writeSessionMode,
  writeSessionTimer,
} from "./quizLogic";
import type { SavedPractice } from "./quizLogic";

// Keep both tables equal to tests/unit/test_answers.py.
const ACCEPTED: [string, string][] = [
  ["ready queue", "the ready queue"],
  ["ready queue", "Ready Queues."],
  ["ready queue", "ready-queue"],
  ["O(n log n)", "O(nlogn)"],
  ["Java Virtual Machine (JVM)", "JVM"],
  ["Java Virtual Machine (JVM)", "java virtual machine"],
  ["processes", "process"],
  ["dictionary", "dictionaries"],
  ["gzip", "  GZIP! "],
];
const REJECTED: [string, string][] = [
  ["ready queue", "ready"],
  ["ready queue", ""],
  ["ready queue", "wait queue"],
  ["O(n log n)", "O(n)"],
  ["-1", "1"],
  ["C++", "C"],
  ["class", "clas"],
];

describe("shortAnswerMatches", () => {
  it.each(ACCEPTED)("accepts %s for %s", (expected, chosen) => {
    expect(shortAnswerMatches(expected, chosen)).toBe(true);
  });

  it.each(REJECTED)("rejects %s for %s", (expected, chosen) => {
    expect(shortAnswerMatches(expected, chosen)).toBe(false);
  });
});

describe("shortAnswerMatches accepted alternatives and HTTP status codes", () => {
  it("accepts explicit accepted_answers alternatives and their alias halves", () => {
    expect(shortAnswerMatches("ready queue", "FIFO buffer", ["FIFO buffer"])).toBe(true);
    expect(shortAnswerMatches("primary", "JVM", ["Java Virtual Machine (JVM)"])).toBe(true);
    expect(shortAnswerMatches("ready queue", "heap", ["stack", "queue"])).toBe(false);
  });

  it("treats bare, HTTP-prefixed, and status-line forms as equivalent", () => {
    expect(shortAnswerMatches("HTTP 429", "429")).toBe(true);
    expect(shortAnswerMatches("HTTP 429", "429 Too Many Requests")).toBe(true);
    expect(shortAnswerMatches("429 Too Many Requests", "HTTP 429")).toBe(true);
    expect(shortAnswerMatches("429", "http 429")).toBe(true);
    expect(shortAnswerMatches("HTTP 429", "HTTP 404")).toBe(false);
    expect(shortAnswerMatches("429", "Too Many Requests")).toBe(false);
    expect(shortAnswerMatches("200 OK", "418 I'm a teapot")).toBe(false);
  });
});

describe("answersMatch", () => {
  it("uses accepted_answers and HTTP status equivalence for exact short answers", () => {
    expect(
      answersMatch({ type: "short", answer: "ready queue", accepted_answers: ["FIFO"] }, "fifo"),
    ).toBe(true);
    expect(answersMatch({ type: "short", answer: "HTTP 429", grading: "exact" }, "429")).toBe(
      true,
    );
    expect(
      answersMatch({ type: "short", answer: "ready queue", accepted_answers: ["FIFO"] }, "stack"),
    ).toBe(false);
  });

  it("does not auto-accept rubric-graded short answers through the short matcher", () => {
    expect(
      answersMatch(
        {
          type: "short",
          answer: "Explain how TCP closes a connection.",
          accepted_answers: ["Explain how TCP closes a connection."],
          grading: "rubric",
        },
        "Explain how TCP closes a connection.",
      ),
    ).toBe(false);
  });

  it("keeps exact matching for multiple choice even when metadata is present", () => {
    expect(
      answersMatch(
        { type: "mcq", answer: "Option A", accepted_answers: ["Option B"], grading: "exact" },
        "Option B",
      ),
    ).toBe(false);
  });

  it("normalizes case, whitespace, and edge punctuation for short answers", () => {
    const question = { type: "short", answer: "Binary Search" };
    expect(answersMatch(question, "  binary   search  ")).toBe(true);
    expect(answersMatch(question, "BINARY SEARCH.")).toBe(true);
    expect(answersMatch(question, "binary search!")).toBe(true);
    expect(answersMatch(question, "binary")).toBe(false);
    expect(answersMatch(question, "")).toBe(false);
  });

  it("requires an exact match for multiple-choice answers", () => {
    const question = { type: "mcq", answer: "O(log n)" };
    expect(answersMatch(question, "O(log n)")).toBe(true);
    expect(answersMatch(question, "o(log n)")).toBe(false);
    expect(answersMatch(question, "O(log n) ")).toBe(false);
    expect(answersMatch(question, "O(n)")).toBe(false);
  });

  it("treats true/false answers as exact matches too", () => {
    const question = { type: "true_false", answer: "True" };
    expect(answersMatch(question, "True")).toBe(true);
    expect(answersMatch(question, "true")).toBe(false);
  });
});

describe("isAnswered", () => {
  it("treats empty and whitespace-only answers as blank", () => {
    expect(isAnswered("")).toBe(false);
    expect(isAnswered("   ")).toBe(false);
    expect(isAnswered("\t\n ")).toBe(false);
    expect(isAnswered(null)).toBe(false);
    expect(isAnswered(undefined)).toBe(false);
  });

  it("accepts any non-blank text, including edges with spaces", () => {
    expect(isAnswered("O(log n)")).toBe(true);
    expect(isAnswered("  binary search  ")).toBe(true);
    expect(isAnswered("0")).toBe(true);
  });
});

describe("sanitizeAnswers", () => {
  it("drops blank keys while preserving genuine answers", () => {
    expect(
      sanitizeAnswers({ q1: "A", q2: "   ", q3: "", q4: "  typed  " }),
    ).toEqual({ q1: "A", q4: "  typed  " });
  });
});

describe("resume index and navigation helpers", () => {
  const ids = ["q1", "q2", "q3", "q4"];

  it("clamps indices into the session range", () => {
    expect(clampQuestionIndex(-5, 4)).toBe(0);
    expect(clampQuestionIndex(2.9, 4)).toBe(2);
    expect(clampQuestionIndex(9, 4)).toBe(3);
    expect(clampQuestionIndex(3, 0)).toBe(0);
    expect(clampQuestionIndex(Number.NaN, 4)).toBe(0);
  });

  it("restores backend current_index when positive and clamps overflow", () => {
    expect(resolveInitialIndex(2, ids, {})).toBe(2);
    expect(resolveInitialIndex(2, ids, { q1: "A", q4: "D" })).toBe(2);
    expect(resolveInitialIndex(20, ids, {})).toBe(3);
  });

  it("jumps to the last answered question when legacy current_index is 0", () => {
    expect(lastAnsweredIndex(ids, {})).toBe(-1);
    expect(lastAnsweredIndex(ids, { q1: "A" })).toBe(0);
    expect(lastAnsweredIndex(ids, { q1: "A", q3: "C" })).toBe(2);
    expect(resolveInitialIndex(0, ids, { q1: "A", q3: "C" })).toBe(2);
    expect(resolveInitialIndex(0, ids, { q1: "A", q2: "  " })).toBe(0);
    expect(resolveInitialIndex(0, ids, {})).toBe(0);
    expect(resolveInitialIndex(undefined, ids, { q2: "B" })).toBe(1);
    expect(resolveInitialIndex(0, [], {})).toBe(0);
  });

  it("finds the next unanswered question with wrap-around", () => {
    expect(nextUnansweredIndex(ids, {}, 0)).toBe(1);
    expect(nextUnansweredIndex(ids, { q1: "A" }, 0)).toBe(1);
    expect(nextUnansweredIndex(ids, { q1: "A", q2: "B", q3: "C" }, 0)).toBe(3);
    expect(nextUnansweredIndex(ids, { q1: "A", q2: "B", q3: "C", q4: "D" }, 0)).toBe(
      -1,
    );
    // Whitespace-only counts as unanswered: from q2 the next is q3 (index 2).
    expect(nextUnansweredIndex(ids, { q2: "  " }, 1)).toBe(2);
    // Wrapping from q3 (q4 answered) finds the earlier blank q2 (index 1).
    expect(
      nextUnansweredIndex(ids, { q1: "A", q2: "  ", q3: "C", q4: "D" }, 2),
    ).toBe(1);
    expect(nextUnansweredIndex(ids, { q1: "A", q2: "B", q3: "C" }, 3)).toBe(-1);
    expect(nextUnansweredIndex([], {}, 0)).toBe(-1);
  });
});

describe("weakTopicIds", () => {
  it("selects only seen topics whose accuracy is below 90%", () => {
    expect(WEAK_TOPIC_ACCURACY_THRESHOLD).toBe(90);
    const topics = [
      { id: "unseen-zero", answered: 0, missed: 0, accuracy: 0 },
      { id: "unseen-null", answered: 0, missed: 0, accuracy: null },
      { id: "weak-low", answered: 2, missed: 1, accuracy: 50 },
      { id: "weak-edge", answered: 4, missed: 1, accuracy: 89 },
      { id: "ok-edge", answered: 4, missed: 0, accuracy: 90 },
      { id: "perfect", answered: 4, missed: 0, accuracy: 100 },
      { id: "seen-no-miss", answered: 3, missed: 0, accuracy: 100 },
      { id: "seen-null-accuracy", answered: 3, missed: 1, accuracy: null },
    ];
    expect(weakTopicIds(topics)).toEqual(["weak-low", "weak-edge"]);
    expect(
      weakTopicIds([
        { id: "server-weak", answered: 1, accuracy: 100, weak: true },
        { id: "server-ok", answered: 1, missed: 1, accuracy: 0, weak: false },
      ]),
    ).toEqual(["server-weak"]);
  });

  it("returns an empty list when no topics are weak", () => {
    expect(weakTopicIds([])).toEqual([]);
    expect(weakTopicIds([{ id: "a", answered: 3, accuracy: 95 }])).toEqual([]);
  });
});

describe("scopeChipClass", () => {
  it("maps full-course, sample, topic, and practice scopes to semantic tints", () => {
    expect(scopeChipClass("full_course")).toBe("tint-neutral");
    expect(scopeChipClass("mixed_sample")).toBe("tint-neutral");
    expect(scopeChipClass("single_topic")).toBe("tint-neutral");
    expect(scopeChipClass("multi_topic")).toBe("tint-neutral");
    expect(scopeChipClass("missed")).toBe("tint-rose");
    expect(scopeChipClass("retry")).toBe("tint-rose");
    expect(scopeChipClass("unseen")).toBe("tint-neutral");
  });

  it("falls back to neutral for unknown or legacy scopes", () => {
    expect(scopeChipClass("due")).toBe("tint-neutral");
    expect(scopeChipClass("something_new")).toBe("tint-neutral");
    expect(scopeChipClass(null)).toBe("tint-neutral");
    expect(scopeChipClass(undefined)).toBe("tint-neutral");
  });
});

describe("scopePillLabel", () => {
  it("prefers the server-provided scope label and trims it", () => {
    expect(
      scopePillLabel({ scope_kind: "single_topic", scope_label: "Topic: Streams" }),
    ).toBe("Topic: Streams");
    expect(
      scopePillLabel({ scope_kind: "mixed_sample", scope_label: "  10-question practice  " }),
    ).toBe("10-question practice");
    expect(scopePillLabel({ scope_kind: "multi_topic", scope_label: "3 topics" })).toBe(
      "3 topics",
    );
  });

  it("falls back to deterministic labels for every scope kind", () => {
    expect(scopePillLabel({ scope_kind: "full_course", scope_label: null })).toBe(
      "Full course",
    );
    expect(scopePillLabel({ scope_kind: "mixed_sample", scope_label: "" })).toBe(
      "Practice",
    );
    expect(scopePillLabel({ scope_kind: "single_topic", scope_label: "   " })).toBe(
      "Topic quiz",
    );
    expect(scopePillLabel({ scope_kind: "multi_topic" })).toBe("Multi-topic");
    expect(scopePillLabel({ scope_kind: "missed" })).toBe("Missed practice");
    expect(scopePillLabel({ scope_kind: "unseen" })).toBe("Unseen practice");
    expect(scopePillLabel({ scope_kind: "retry" })).toBe("Retry missed");
  });

  it("returns a neutral label for unknown or legacy scopes without a label", () => {
    expect(scopePillLabel({ scope_kind: "due", scope_label: null })).toBe("Practice");
    expect(scopePillLabel({ scope_kind: "unknown", scope_label: "" })).toBe("Practice");
    expect(scopePillLabel({})).toBe("Practice");
  });
});

describe("parseSavedPractice", () => {
  const valid = ["t1", "t2", "t3"];

  it("parses valid selections and filters stale topic ids", () => {
    const saved = parseSavedPractice(
      JSON.stringify({
        mode: "missed",
        size: 20,
        topicIds: ["t2", "gone", "t2", 7],
        feedback: "instant",
        timed: true,
        shuffleQuestions: true,
        shuffleAnswers: true,
      }),
      valid,
    );
    expect(saved).toEqual({
      mode: "missed",
      size: 20,
      topicIds: ["t2"],
      feedback: "instant",
      timed: true,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
  });

  it("accepts the weak pool mode and rejects unknown modes", () => {
    expect(
      parseSavedPractice(
        JSON.stringify({
          mode: "weak",
          size: 30,
          topicIds: ["t1"],
          feedback: "exam",
        }),
        valid,
      ),
    ).toEqual({
      mode: "weak",
      size: 30,
      topicIds: ["t1"],
      feedback: "exam",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
  });

  it("defaults timed off and shuffle flags on for older saved configs", () => {
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: 10, topicIds: ["t1"], feedback: "exam" }),
        valid,
      ),
    ).toEqual({
      mode: "all",
      size: 10,
      topicIds: ["t1"],
      feedback: "exam",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
    expect(
      parseSavedPractice(
        JSON.stringify({
          mode: "all",
          size: 10,
          topicIds: ["t1"],
          feedback: "exam",
          timed: "yes",
        }),
        valid,
      )?.timed,
    ).toBe(false);
  });

  it("falls back to all valid topics when saved ids are missing or stale", () => {
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "unseen", size: 0, topicIds: ["gone"], feedback: "exam" }),
        valid,
      ),
    ).toEqual({
      mode: "unseen",
      size: 0,
      topicIds: valid,
      feedback: "exam",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: 10, topicIds: [], feedback: "nonsense" }),
        valid,
      ),
    ).toEqual({
      mode: "all",
      size: 10,
      topicIds: valid,
      feedback: "exam",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
  });

  it("rejects absent, malformed, or out-of-range saved practice", () => {
    expect(parseSavedPractice(null, valid)).toBeNull();
    expect(parseSavedPractice("{not json", valid)).toBeNull();
    expect(parseSavedPractice("null", valid)).toBeNull();
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "due", size: 10, topicIds: [], feedback: "exam" }),
        valid,
      ),
    ).toBeNull();
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: 15, topicIds: [], feedback: "exam" }),
        valid,
      ),
    ).toEqual({
      mode: "all",
      size: 15,
      topicIds: valid,
      feedback: "exam",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: 101, topicIds: [], feedback: "exam" }),
        valid,
      ),
    ).toBeNull();
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: -1, topicIds: [], feedback: "exam" }),
        valid,
      ),
    ).toBeNull();
    expect(
      parseSavedPractice(
        JSON.stringify({ mode: "all", size: 10, topicIds: "t1", feedback: "exam" }),
        valid,
      ),
    ).toBeNull();
  });

  it("serializes exactly the saved practice fields including shuffle flags", () => {
    const practice: SavedPractice = {
      mode: "all",
      size: 10,
      topicIds: ["t1", "t2"],
      feedback: "exam",
      timed: true,
      shuffleQuestions: true,
      shuffleAnswers: false,
    };
    expect(JSON.parse(serializeSavedPractice(practice))).toEqual(practice);
  });
});

describe("saved practice storage", () => {
  it("round-trips practice selections through localStorage per course", () => {
    const practice: SavedPractice = {
      mode: "missed",
      size: 20,
      topicIds: ["t2", "t3"],
      feedback: "instant",
      timed: true,
      shuffleQuestions: true,
      shuffleAnswers: true,
    };
    writeSavedPractice("course-1", practice);
    expect(practiceStorageKey("course-1")).toBe("cg-practice:course-1");
    expect(readSavedPractice("course-1", ["t1", "t2", "t3"])).toEqual(practice);
    expect(readSavedPractice("course-2", ["t1", "t2", "t3"])).toBeNull();
  });

  it("sanitizes stored practice whose topics were deleted and defaults timed", () => {
    window.localStorage.setItem(
      "cg-practice:course-1",
      JSON.stringify({
        mode: "unseen",
        size: 0,
        topicIds: ["removed-topic"],
        feedback: "instant",
      }),
    );
    expect(readSavedPractice("course-1", ["t1", "t2"])).toEqual({
      mode: "unseen",
      size: 0,
      topicIds: ["t1", "t2"],
      feedback: "instant",
      timed: false,
      shuffleQuestions: true,
      shuffleAnswers: true,
    });
  });
});

describe("custom question counts and session topic ids", () => {
  it("keeps an empty custom field unparsed instead of coercing it to 1", () => {
    expect(MIN_CUSTOM_QUESTIONS).toBe(1);
    expect(MAX_CUSTOM_QUESTIONS).toBe(100);
    expect(parseCustomQuestionCount("")).toBeNull();
    expect(parseCustomQuestionCount("   ")).toBeNull();
    expect(parseCustomQuestionCount("0")).toBeNull();
    expect(parseCustomQuestionCount("-4")).toBeNull();
    expect(parseCustomQuestionCount("not a number")).toBeNull();
  });

  it("clamps custom counts to 1-100 on parse, blur, and submit normalization", () => {
    expect(parseCustomQuestionCount("3")).toBe(3);
    expect(parseCustomQuestionCount("3.6")).toBe(4);
    expect(parseCustomQuestionCount("150")).toBe(100);
    expect(clampQuestionCount(0)).toBe(1);
    expect(clampQuestionCount(-10)).toBe(1);
    expect(clampQuestionCount(1000)).toBe(100);
    expect(clampQuestionCount(Number.NaN)).toBe(1);
    expect(normalizeCustomQuestionInput("")).toBe("1");
    expect(normalizeCustomQuestionInput("0")).toBe("1");
    expect(normalizeCustomQuestionInput("250")).toBe("100");
    expect(normalizeCustomQuestionInput("20")).toBe("20");
  });

  it("sends [] only when every topic including Unassigned is selected", () => {
    const all = ["t1", "t2", UNASSIGNED_TOPIC_ID];
    expect(sessionTopicIds(new Set(all), all)).toEqual([]);
    expect(sessionTopicIds(new Set(["t1", "t2"]), all)).toEqual(["t1", "t2"]);
    expect(
      sessionTopicIds(new Set(["t2", UNASSIGNED_TOPIC_ID]), all),
    ).toEqual(["t2", UNASSIGNED_TOPIC_ID]);
    expect(sessionTopicIds(new Set(), all)).toEqual([]);
    expect(sessionTopicIds(new Set(["t1"]), [])).toEqual(["t1"]);
  });
});

describe("session timer helpers", () => {
  it("computes 60 seconds per question", () => {
    expect(SECONDS_PER_QUESTION).toBe(60);
    expect(sessionTimerSeconds(10)).toBe(600);
    expect(sessionTimerSeconds(1)).toBe(60);
    expect(sessionTimerSeconds(0)).toBe(0);
    expect(sessionTimerSeconds(-3)).toBe(0);
  });

  it("formats mm:ss countdowns, including minutes above 59", () => {
    expect(formatCountdown(0)).toBe("00:00");
    expect(formatCountdown(59)).toBe("00:59");
    expect(formatCountdown(60)).toBe("01:00");
    expect(formatCountdown(125)).toBe("02:05");
    expect(formatCountdown(3600)).toBe("60:00");
    expect(formatCountdown(-10)).toBe("00:00");
  });

  it("writes, reads, and clears the per-session localStorage marker", () => {
    expect(sessionTimerKey("s1")).toBe("cg-session-timer:s1");
    expect(readSessionTimer("s1")).toBeNull();
    writeSessionTimer("s1", 180);
    expect(window.localStorage.getItem("cg-session-timer:s1")).toBe("180");
    expect(readSessionTimer("s1")).toBe(180);
    expect(readSessionTimer("other")).toBeNull();

    window.localStorage.setItem("cg-session-timer:bad", "nope");
    expect(readSessionTimer("bad")).toBeNull();
    window.localStorage.setItem("cg-session-timer:zero", "0");
    expect(readSessionTimer("zero")).toBeNull();

    writeSessionTimer("s1", 0);
    expect(readSessionTimer("s1")).toBeNull();
    writeSessionTimer("s1", 90);
    clearSessionTimer("s1");
    expect(readSessionTimer("s1")).toBeNull();
  });
});

describe("session feedback-mode storage", () => {
  it("defaults to exam mode when nothing is stored", () => {
    expect(readSessionMode("session-a")).toBe("exam");
  });

  it("writes and reads the chosen feedback mode per session", () => {
    writeSessionMode("session-a", "instant");
    expect(readSessionMode("session-a")).toBe("instant");
    expect(readSessionMode("session-b")).toBe("exam");
    writeSessionMode("session-a", "exam");
    expect(readSessionMode("session-a")).toBe("exam");
  });

  it("keeps an existing valid mode and stores the fallback only when missing", () => {
    expect(ensureSessionMode("session-c", "instant")).toBe("instant");
    expect(readSessionMode("session-c")).toBe("instant");
    expect(ensureSessionMode("session-c", "exam")).toBe("instant");
    expect(ensureSessionMode("session-d", "exam")).toBe("exam");
    expect(readSessionMode("session-d")).toBe("exam");
  });
});

describe("formatSessionScore", () => {
  it("formats submitted sessions as correct/total · percent", () => {
    expect(
      formatSessionScore({ submitted: true, score: 80, total: 10, answered: 10 }),
    ).toBe("8/10 · 80%");
    expect(
      formatSessionScore({ submitted: true, score: 67, total: 3, answered: 3 }),
    ).toBe("2/3 · 67%");
    expect(
      formatSessionScore({ submitted: true, score: 100, total: 1, answered: 1 }),
    ).toBe("1/1 · 100%");
  });

  it("handles submitted sessions without a score and in-progress drafts", () => {
    expect(
      formatSessionScore({ submitted: true, score: null, total: 5, answered: 5 }),
    ).toBe("—/5");
    expect(
      formatSessionScore({ submitted: false, score: null, total: 10, answered: 2 }),
    ).toBe("In progress · 2/10 answered");
  });
});

describe("masteryPercent", () => {
  it("prefers the server mastery_pct when present", () => {
    expect(
      masteryPercent({ mastery_pct: 42, questions_mastered: 1, question_count: 2 }),
    ).toBe(42);
    expect(
      masteryPercent({ mastery_pct: 0, questions_mastered: 0, question_count: 10 }),
    ).toBe(0);
  });

  it("recomputes from mastered/total when mastery_pct is null", () => {
    expect(
      masteryPercent({ mastery_pct: null, questions_mastered: 3, question_count: 4 }),
    ).toBe(75);
    expect(
      masteryPercent({ mastery_pct: null, questions_mastered: 1, question_count: 3 }),
    ).toBe(33);
    expect(
      masteryPercent({ mastery_pct: null, questions_mastered: 0, question_count: 0 }),
    ).toBeNull();
  });
});

describe("filterTopics", () => {
  const topics = [
    { id: "1", title: "Java Streams" },
    { id: "2", title: "Concurrency Basics" },
    { id: "3", title: "Stream pipelines" },
  ];

  it("returns all topics for a blank query", () => {
    expect(filterTopics(topics, "")).toEqual(topics);
    expect(filterTopics(topics, "   ")).toEqual(topics);
  });

  it("matches titles case-insensitively", () => {
    expect(filterTopics(topics, "  STREAM ").map((topic) => topic.id)).toEqual(["1", "3"]);
    expect(filterTopics(topics, "basics").map((topic) => topic.id)).toEqual(["2"]);
    expect(filterTopics(topics, "missing")).toEqual([]);
  });
});

describe("selectedPoolCounts", () => {
  const topics = [{ id: "t1" }, { id: "t2" }, { id: "t3" }];
  const counts = {
    t1: { questions: 3, unseen: 2, missed: 1 },
    t2: { questions: 5, unseen: 5, missed: 0 },
    t3: { questions: 4, unseen: 1, missed: 2 },
  };

  it("sums question and mode counts only for selected topics", () => {
    expect(selectedPoolCounts(topics, counts, new Set(["t1"]))).toEqual({
      all: 3,
      missed: 1,
      unseen: 2,
    });
    expect(selectedPoolCounts(topics, counts, new Set(["t1", "t3"]))).toEqual({
      all: 7,
      missed: 3,
      unseen: 3,
    });
  });

  it("returns all-course totals when every topic is selected and zeros when none", () => {
    expect(selectedPoolCounts(topics, counts, new Set(["t1", "t2", "t3"]))).toEqual({
      all: 12,
      missed: 3,
      unseen: 8,
    });
    expect(selectedPoolCounts(topics, counts, new Set())).toEqual({
      all: 0,
      missed: 0,
      unseen: 0,
    });
  });

  it("skips stale topic selections and topics without count metadata", () => {
    expect(selectedPoolCounts(topics, counts, new Set(["t2", "deleted"]))).toEqual({
      all: 5,
      missed: 0,
      unseen: 5,
    });
    expect(selectedPoolCounts([{ id: "missing" }], counts, new Set(["missing"]))).toEqual({
      all: 0,
      missed: 0,
      unseen: 0,
    });
  });
});
