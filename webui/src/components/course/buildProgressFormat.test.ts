/* Unit tests for pure build-progress formatting and live-notes detection. */

import { describe, expect, it } from "vitest";

import type { BuildProgress, BuildStep, CourseDetail, TopicSummary } from "../../types";
import {
  activeBuildStepLabel,
  buildElapsedSeconds,
  buildEtaSeconds,
  formatBuildItemCounts,
  formatBuildPercent,
  formatMmSs,
  formatShortEstimate,
  notesBuildActivityKey,
  shouldReloadNotesDuringBuild,
} from "./buildProgressFormat";

/** Build one deterministic build step. */
function step(
  key: string,
  label: string,
  state: BuildStep["state"],
  done = 0,
  total = 0,
): BuildStep {
  return { key, label, done, total, percent: 0, state, message: "" };
}

/** Build a minimal build-progress snapshot for helper tests. */
function makeProgress(overrides: Partial<BuildProgress> = {}): BuildProgress {
  return {
    course_id: "c1",
    course_title: "Test Course",
    model: "openai/gpt-5",
    mode: "build",
    status: "running",
    percent: 40,
    message: "Writing notes",
    error: null,
    steps: [
      step("extract", "Extracting topics", "complete", 3, 3),
      step("notes", "Writing notes", "running", 1, 4),
      step("quiz", "Writing quiz", "pending"),
    ],
    started_at: "2026-12-24T10:00:00Z",
    updated_at: "2026-12-24T10:00:20Z",
    finished_at: null,
    cancel_requested: false,
    ...overrides,
  };
}

/** Build a minimal topic summary with a chosen has_note flag. */
function makeTopic(id: string, hasNote: boolean): TopicSummary {
  return {
    id,
    title: `Topic ${id}`,
    summary: "",
    position: 0,
    subtopics: 1,
    has_note: hasNote,
    status: "not_started",
    accuracy: null,
    answered: 0,
    total: 0,
    mastered: 0,
    missed: 0,
    topic_quiz_best_score: null,
    topic_quiz_latest_score: null,
    topic_quiz_count: 0,
    manually_completed: false,
    reading_status: "not_started",
    coverage_pct: null,
    wrong_count: 0,
    read: false,
    completed_at: null,
    first_viewed_at: null,
    last_viewed_at: null,
    last_practiced_at: null,
    weak: false,
  };
}

/** Build a minimal course detail around progress/topics. */
function makeDetail(overrides: Partial<CourseDetail> = {}): CourseDetail {
  return {
    course: { id: "c1", title: "Test Course" },
    sources: [],
    building: true,
    topic_count: 2,
    status: "started",
    completed_topics: 0,
    generation: {
      prompt_version: "v1",
      notes_total: 0,
      notes_current: 0,
      notes_outdated: 0,
      questions_total: 0,
      questions_current: 0,
      questions_outdated: 0,
      sources_total: 0,
      sources_processed: 0,
      sources_failed: 0,
      sources_outdated: 0,
      manual_notes: 0,
      needs_rebuild: false,
    },
    build_progress: makeProgress(),
    topics: [makeTopic("t1", false), makeTopic("t2", false)],
    visual_enabled: false,
    visual_timing: "during",
    visual_height: 480,
    playlist_batches: [],
    ...overrides,
  } as CourseDetail;
}

describe("formatMmSs", () => {
  it("formats seconds as zero-padded mm:ss", () => {
    expect(formatMmSs(0)).toBe("00:00");
    expect(formatMmSs(9)).toBe("00:09");
    expect(formatMmSs(65)).toBe("01:05");
    expect(formatMmSs(59.9)).toBe("00:59");
    expect(formatMmSs(3600)).toBe("60:00");
  });

  it("clamps negative values and returns null for missing/non-finite input", () => {
    expect(formatMmSs(-5)).toBe("00:00");
    expect(formatMmSs(null)).toBeNull();
    expect(formatMmSs(undefined)).toBeNull();
    expect(formatMmSs(Number.NaN)).toBeNull();
    expect(formatMmSs(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("formatShortEstimate", () => {
  it("uses human buckets for very short, seconds, and minute estimates", () => {
    expect(formatShortEstimate(0)).toBe("Less than 10 seconds");
    expect(formatShortEstimate(9)).toBe("Less than 10 seconds");
    expect(formatShortEstimate(10)).toBe("10 seconds");
    expect(formatShortEstimate(25)).toBe("25 seconds");
    expect(formatShortEstimate(59)).toBe("59 seconds");
    expect(formatShortEstimate(60)).toBe("~1 minute");
    expect(formatShortEstimate(80)).toBe("1m 20s");
    expect(formatShortEstimate(125)).toBe("2m 5s");
    expect(formatShortEstimate(179)).toBe("2m 59s");
    expect(formatShortEstimate(180)).toBe("~3 minutes");
    expect(formatShortEstimate(240)).toBe("~4 minutes");
    expect(formatShortEstimate(210)).toBe("~4 minutes");
  });

  it("clamps negatives and returns null for missing/non-finite input", () => {
    expect(formatShortEstimate(-5)).toBe("Less than 10 seconds");
    expect(formatShortEstimate(null)).toBeNull();
    expect(formatShortEstimate(undefined)).toBeNull();
    expect(formatShortEstimate(Number.NaN)).toBeNull();
    expect(formatShortEstimate(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("buildElapsedSeconds / buildEtaSeconds", () => {
  it("computes running elapsed locally from started_at over stale server elapsed", () => {
    const progress = makeProgress({ elapsed_seconds: 47, eta_seconds: 93 });
    expect(buildElapsedSeconds(progress, Date.parse("2026-12-24T10:05:00Z"))).toBe(300);
    expect(buildEtaSeconds(progress)).toBe(93);
  });

  it("falls back to server elapsed for running builds with bad start timestamps", () => {
    const progress = makeProgress({ elapsed_seconds: 47, started_at: "not-a-date" });
    expect(buildElapsedSeconds(progress, Date.parse("2026-12-24T10:05:00Z"))).toBe(47);
  });

  it("uses finished_at for terminal elapsed over server elapsed", () => {
    const progress = makeProgress({
      status: "complete",
      elapsed_seconds: 5,
      started_at: "2026-12-24T10:00:00Z",
      finished_at: "2026-12-24T10:02:05Z",
    });
    expect(buildElapsedSeconds(progress, Date.parse("2030-01-01T00:00:00Z"))).toBe(125);
  });

  it("falls back to server elapsed for terminal builds without finished_at", () => {
    const progress = makeProgress({
      status: "complete",
      elapsed_seconds: 65,
      finished_at: null,
    });
    expect(buildElapsedSeconds(progress, Date.parse("2030-01-01T00:00:00Z"))).toBe(65);
  });

  it("returns null for absent ETA", () => {
    const progress = makeProgress({ eta_seconds: undefined });
    expect(buildEtaSeconds(progress)).toBeNull();
  });
});

describe("formatBuildPercent / formatBuildItemCounts", () => {
  it("shows Working… for indeterminate builds instead of a fake percent", () => {
    expect(formatBuildPercent(makeProgress({ indeterminate: true, percent: 0 }))).toBe(
      "Working…",
    );
    expect(formatBuildPercent(makeProgress({ indeterminate: false, percent: 42 }))).toBe("42%");
    expect(formatBuildPercent(null)).toBe("0%");
  });

  it("clamps and rounds finite percentages", () => {
    expect(formatBuildPercent(makeProgress({ percent: 123.4 }))).toBe("100%");
    expect(formatBuildPercent(makeProgress({ percent: -3 }))).toBe("0%");
    expect(formatBuildPercent(makeProgress({ percent: Number.NaN }))).toBe("0%");
  });

  it("shows failed and skipped counts separately only when positive", () => {
    expect(
      formatBuildItemCounts(makeProgress({ failed_items: 2, skipped_items: 1 })),
    ).toBe("failed 2 · skipped 1");
    expect(formatBuildItemCounts(makeProgress({ failed_items: 3, skipped_items: 0 }))).toBe(
      "failed 3",
    );
    expect(formatBuildItemCounts(makeProgress({ failed_items: 0, skipped_items: 4 }))).toBe(
      "skipped 4",
    );
    expect(formatBuildItemCounts(makeProgress({ failed_items: 0, skipped_items: 0 }))).toBeNull();
    expect(formatBuildItemCounts(null)).toBeNull();
  });
});

describe("activeBuildStepLabel", () => {
  it("returns the running step label first", () => {
    expect(activeBuildStepLabel(makeProgress())).toBe("Writing notes");
  });

  it("falls back to current_stage mapping when no step is running", () => {
    const progress = makeProgress({
      current_stage: "quiz",
      steps: [step("quiz", "Writing quiz", "pending")],
    });
    expect(activeBuildStepLabel(progress)).toBe("Writing quiz");
  });

  it("reports the last active stage for failed snapshots", () => {
    const progress = makeProgress({
      status: "failed",
      steps: [
        step("extract", "Extracting topics", "complete", 3, 3),
        step("notes", "Writing notes", "running", 1, 4),
        step("quiz", "Writing quiz", "pending"),
      ],
      current_stage: null,
    });
    expect(activeBuildStepLabel(progress)).toBe("Writing notes");
  });
});

describe("live notes helpers", () => {
  it("changes key when notes progress or has_note changes", () => {
    const base = makeDetail();
    const key1 = notesBuildActivityKey(base);
    const advanced = makeDetail({
      build_progress: makeProgress({
        steps: [
          step("extract", "Extracting topics", "complete", 3, 3),
          step("notes", "Writing notes", "running", 2, 4),
          step("quiz", "Writing quiz", "pending"),
        ],
      }),
    });
    const noteLanded = makeDetail({
      topics: [makeTopic("t1", true), makeTopic("t2", false)],
    });
    expect(notesBuildActivityKey(advanced)).not.toBe(key1);
    expect(notesBuildActivityKey(noteLanded)).not.toBe(key1);
  });

  it("reloads when notes stage is active or notes exist, not while only pending", () => {
    const pendingOnly = makeDetail({
      building: true,
      build_progress: makeProgress({
        message: "Extracting topics",
        steps: [
          step("extract", "Extracting topics", "running", 1, 3),
          step("notes", "Writing notes", "pending"),
        ],
      }),
    });
    expect(shouldReloadNotesDuringBuild(pendingOnly)).toBe(false);
    expect(shouldReloadNotesDuringBuild(makeDetail())).toBe(true);
    expect(
      shouldReloadNotesDuringBuild(
        makeDetail({
          building: false,
          topics: [makeTopic("t1", true)],
        }),
      ),
    ).toBe(false);
  });
});
