/* Tests for the compact content-review report attached to build history runs.
 *
 * The report renders only when a run carries review data with a mode other
 * than "off", shows a compact summary plus blocked topics, and expands into
 * the unresolved issue list with severity/category chips, references, and
 * suggested actions. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api";
import type { BuildHistoryPayload, BuildRun, ReviewIssue, ReviewReport } from "../../types";
import { BuildHistoryPanel } from "./BuildHistoryPanel";

vi.mock("../../api", () => ({
  api: {
    buildHistory: vi.fn(),
  },
}));

/** Build one persisted run with review report defaults for tests. */
function makeRun(overrides: Partial<BuildRun> = {}): BuildRun {
  return {
    id: "run-1",
    course_id: "c1",
    mode: "build",
    model: "openai/gpt-5",
    thinking_mode: "off",
    status: "complete",
    message: null,
    error: null,
    steps: [],
    usage: {},
    topics_count: 3,
    notes_count: 3,
    questions_count: 9,
    started_at: "2026-12-24T10:00:00Z",
    finished_at: "2026-12-24T10:05:00Z",
    ...overrides,
  };
}

/** Build one review report for a run. */
function makeReview(overrides: Partial<ReviewReport> = {}): ReviewReport {
  return {
    mode: "standard",
    reviewer_model: "openai/gpt-5-mini",
    reviewed_topics: 5,
    skipped_manual_topics: 0,
    issues_found: 4,
    issues_corrected: 3,
    unresolved_count: 0,
    unresolved: [],
    by_severity: {},
    by_category: {},
    review_calls: 5,
    repair_calls: 3,
    verification_calls: 1,
    blocked_topics: [],
    ...overrides,
  };
}

/** Build one unresolved issue with references and suggested action. */
function makeIssue(overrides: Partial<ReviewIssue> = {}): ReviewIssue {
  return {
    topic_id: "t1",
    topic_title: "Algebra",
    category: "math_error",
    severity: "critical",
    problem: "The worked equation sign is wrong.",
    observed: "x = 2",
    expected: "x = -2",
    section_id: "sec-1",
    block_id: "blk-2",
    question_id: "q-3",
    confidence: "high",
    suggested_action: "Flip the sign in step 2.",
    ...overrides,
  };
}

/** Mock build history for the panel. */
function mockHistory(runs: BuildRun[], total = runs.length) {
  const payload: BuildHistoryPayload = { runs, total };
  vi.mocked(api.buildHistory).mockResolvedValue(payload);
}

beforeEach(() => {
  vi.mocked(api.buildHistory).mockResolvedValue({ runs: [], total: 0 });
});

describe("BuildHistoryPanel review report", () => {
  it("shows a compact summary and expands unresolved issues with chips, refs, and actions", async () => {
    const issue = makeIssue();
    mockHistory([
      makeRun({
        review: makeReview({
          reviewed_topics: 5,
          skipped_manual_topics: 2,
          issues_corrected: 3,
          unresolved_count: 1,
          unresolved: [issue],
          blocked_topics: ["Algebra"],
        }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    expect(await screen.findByText(/Review complete/)).toBeInTheDocument();
    const summary = screen.getByText(/Review complete/);
    expect(summary).toHaveTextContent("5 topics reviewed");
    expect(summary).toHaveTextContent("3 corrected");
    expect(summary).toHaveTextContent("1 requires attention");
    expect(summary).toHaveTextContent("2 manually edited skipped");
    expect(screen.getByText(/Publication blocked for:/)).toHaveTextContent("Algebra");

    const expand = screen.getByRole("button", { name: "Review remaining issues" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("list", { name: "Unresolved review issues" }),
    ).not.toBeInTheDocument();

    fireEvent.click(expand);
    expect(expand).toHaveAttribute("aria-expanded", "true");
    expect(expand).toHaveTextContent("Hide review report");

    const list = screen.getByRole("list", { name: "Unresolved review issues" });
    const item = within(list).getByRole("listitem");
    expect(within(item).getByText("critical")).toHaveClass("chip", "tint-rose");
    expect(within(item).getByText("math error")).toHaveClass("chip", "tint-neutral");
    expect(within(item).getByText("Algebra")).toBeInTheDocument();
    expect(within(item).getByText("The worked equation sign is wrong.")).toBeInTheDocument();
    expect(within(item).getByText(/Observed:/)).toBeInTheDocument();
    expect(within(item).getByText("x = 2")).toBeInTheDocument();
    expect(within(item).getByText(/Expected:/)).toBeInTheDocument();
    expect(within(item).getByText("x = -2")).toBeInTheDocument();
    expect(within(item).getByText("sec-1")).toHaveClass("font-mono");
    expect(within(item).getByText("blk-2")).toHaveClass("font-mono");
    expect(within(item).getByText("q-3")).toHaveClass("font-mono");
    expect(within(item).getByText("Suggested action: Flip the sign in step 2.")).toBeInTheDocument();
    expect(within(item).getByText(/confidence high/)).toBeInTheDocument();

    fireEvent.click(expand);
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("list", { name: "Unresolved review issues" }),
    ).not.toBeInTheDocument();
  });

  it("shows logical issue id and all structured targets for multi-target issues", async () => {
    const issue = makeIssue({
      issue_id: "issue-7",
      targets: [
        { type: "block", section_id: "sec-1", id: "b5" },
        { type: "block", section_id: "sec-2", id: "b9" },
        { type: "key_point", id: "1" },
        { type: "question", id: "q_42" },
        { type: "summary", id: "summary" },
      ],
      section_id: "legacy-sec",
      block_id: "legacy-block",
      question_id: "legacy-q",
    });
    mockHistory([
      makeRun({
        review: makeReview({ unresolved_count: 1, unresolved: [issue] }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Review remaining issues" }));
    const list = screen.getByRole("list", { name: "Unresolved review issues" });
    const item = within(list).getByRole("listitem");

    expect(within(item).getByText("issue-7")).toHaveClass("font-mono");
    expect(within(item).getByText(/Targets:/)).toHaveTextContent(
      "sec-1/b5, sec-2/b9, key_point:1, q_42, summary",
    );
    expect(within(item).getByText("sec-1/b5")).toHaveClass("font-mono");
    expect(within(item).getByText("sec-2/b9")).toHaveClass("font-mono");
    expect(within(item).getByText("key_point:1")).toHaveClass("font-mono");
    expect(within(item).getByText("q_42")).toHaveClass("font-mono");
    expect(within(item).getByText("summary")).toHaveClass("font-mono");
    expect(within(item).queryByText("legacy-sec")).not.toBeInTheDocument();
    expect(within(item).queryByText("legacy-block")).not.toBeInTheDocument();
    expect(within(item).queryByText("legacy-q")).not.toBeInTheDocument();
  });

  it("shows the review note explaining repair or verification status", async () => {
    const issue = makeIssue({
      issue_id: "issue_01",
      note: "Repair verification reported a remaining issue; original content restored.",
      verification_failed: true,
    });
    mockHistory([
      makeRun({
        review: makeReview({ unresolved_count: 1, unresolved: [issue] }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Review remaining issues" }));
    const list = screen.getByRole("list", { name: "Unresolved review issues" });
    const item = within(list).getByRole("listitem");

    expect(
      within(item).getByText(
        "Review note: Repair verification reported a remaining issue; original content restored.",
      ),
    ).toBeInTheDocument();
  });

  it("falls back to legacy refs when targets are absent", async () => {
    mockHistory([
      makeRun({
        review: makeReview({ unresolved_count: 1, unresolved: [makeIssue()] }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Review remaining issues" }));
    const list = screen.getByRole("list", { name: "Unresolved review issues" });
    const item = within(list).getByRole("listitem");

    expect(within(item).getByText("sec-1")).toHaveClass("font-mono");
    expect(within(item).getByText("blk-2")).toHaveClass("font-mono");
    expect(within(item).getByText("q-3")).toHaveClass("font-mono");
    expect(within(item).queryByText(/Targets:/)).not.toBeInTheDocument();
    expect(within(item).queryByText("issue")).not.toBeInTheDocument();
  });

  it("renders severity tints for major, minor, and suggestion issues", async () => {
    mockHistory([
      makeRun({
        review: makeReview({
          unresolved_count: 3,
          unresolved: [
            makeIssue({ topic_id: "t1", severity: "major", category: "coverage_gap" }),
            makeIssue({ topic_id: "t2", severity: "minor", category: "style" }),
            makeIssue({ topic_id: "t3", severity: "suggestion", category: "clarity" }),
          ],
        }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Review remaining issues" }));
    const list = screen.getByRole("list", { name: "Unresolved review issues" });
    expect(within(list).getByText("major")).toHaveClass("tint-amber");
    expect(within(list).getByText("minor")).toHaveClass("tint-neutral");
    expect(within(list).getByText("suggestion")).toHaveClass("tint-neutral");
  });

  it("hides the report for legacy runs without review and for review mode off", async () => {
    mockHistory([
      makeRun({ id: "run-legacy", model: "legacy-model", review: null }),
      makeRun({
        id: "run-off",
        model: "off-model",
        review: makeReview({ mode: "off", unresolved_count: 1, unresolved: [makeIssue()] }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    expect(await screen.findByText("legacy-model")).toBeInTheDocument();
    expect(screen.getByText("off-model")).toBeInTheDocument();
    expect(screen.queryByText(/Review complete/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /review report/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Review remaining issues" }),
    ).not.toBeInTheDocument();
  });

  it("shows the clean report state when nothing remains unresolved", async () => {
    mockHistory([
      makeRun({
        review: makeReview({
          reviewer_model: "openai/gpt-5",
          reviewed_topics: 1,
          issues_corrected: 2,
          unresolved_count: 0,
          unresolved: [],
        }),
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    const summary = await screen.findByText(/Review complete/);
    expect(summary).toHaveTextContent("1 topic reviewed");
    expect(summary).toHaveTextContent("2 corrected");
    expect(summary).toHaveTextContent("no remaining issues");
    expect(summary).not.toHaveTextContent("manually edited skipped");

    const toggle = screen.getByRole("button", { name: "View review report" });
    fireEvent.click(toggle);
    expect(screen.getByText("No unresolved review issues.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("shows the report for failed and cancelled runs when review data is present", async () => {
    const review = makeReview({
      reviewed_topics: 2,
      issues_corrected: 0,
      unresolved_count: 1,
      unresolved: [makeIssue({ severity: "major" })],
    });
    mockHistory([
      makeRun({
        id: "run-failed",
        status: "failed",
        error: "Reviewer failed verification",
        model: "failed-model",
        review,
      }),
      makeRun({
        id: "run-cancelled",
        status: "cancelled",
        model: "cancelled-model",
        review,
      }),
    ]);
    render(<BuildHistoryPanel courseId="c1" />);

    await waitFor(() => {
      expect(screen.getAllByText(/Review complete/)).toHaveLength(2);
    });
    expect(screen.getByText("failed-model")).toBeInTheDocument();
    expect(screen.getByText("cancelled-model")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Review remaining issues" })).toHaveLength(2);
  });
});
