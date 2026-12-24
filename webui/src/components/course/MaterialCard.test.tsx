/* Behavior tests for MaterialCard: the Sources panel stays prominent above the
 * add-material form, is open by default, and is a collapsible <details> whose
 * summary shows counts and per-source stage rows. Uses mocked callbacks only. */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { SourceItem } from "../../types";
import { MaterialCard } from "./MaterialCard";
import type { MaterialCardProps } from "./MaterialCard";

const SOURCE: SourceItem = {
  id: "src1",
  course_id: "c1",
  kind: "youtube_video",
  title: "Intro video",
  location: "https://www.youtube.com/watch?v=abc",
  duration_s: 120,
  page_count: null,
  page_start: null,
  page_end: null,
  file_url: null,
  job: {
    id: "job1",
    state: "topics_done",
    retry_count: 0,
    error: null,
    claimed_at: null,
    next_attempt_at: null,
  },
};

/** Build a complete props object; each test overrides only the needed fields. */
function makeProps(overrides: Partial<MaterialCardProps> = {}): MaterialCardProps {
  return {
    courseId: "c1",
    sources: [SOURCE],
    visibleSources: [SOURCE],
    totalSources: 1,
    doneCount: 1,
    deadCount: 0,
    addTab: "youtube",
    onAddTabChange: vi.fn(),
    url: "",
    onUrlChange: vi.fn(),
    pdfFile: null,
    onPdfFileChange: vi.fn(),
    pdfInputRef: { current: null },
    pdfPageStart: "",
    onPdfPageStartChange: vi.fn(),
    pdfPageEnd: "",
    onPdfPageEndChange: vi.fn(),
    videoFile: null,
    onVideoFileChange: vi.fn(),
    captionsFile: null,
    onCaptionsFileChange: vi.fn(),
    videoInputRef: { current: null },
    captionsInputRef: { current: null },
    busy: false,
    onYouTubeSubmit: vi.fn(),
    onPdfSubmit: vi.fn(),
    onVideoSubmit: vi.fn(),
    sourceQuery: "",
    onSourceQueryChange: vi.fn(),
    stateFilter: "all",
    onStateFilterChange: vi.fn(),
    onRetryDead: vi.fn(),
    onRetry: vi.fn(),
    onDeleteSource: vi.fn(),
    onPdfQueued: vi.fn(),
    onToast: vi.fn(),
    ...overrides,
  };
}

describe("MaterialCard sources panel", () => {
  it("renders an open-by-default collapsible Sources panel above add forms", () => {
    const { container } = render(<MaterialCard {...makeProps()} />);
    const details = container.querySelector("details#course-sources") as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(true);
    expect(details?.querySelector("summary.sources-toggle")).not.toBeNull();
    expect(screen.getByText("Sources")).toBeInTheDocument();
    expect(screen.getByText("1/1 processed")).toBeInTheDocument();
    expect(screen.getByText("Intro video")).toBeInTheDocument();
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter sources")).toBeInTheDocument();
    // Sources panel precedes the add-material panel in document order.
    const addHeading = screen.getByText("Add videos, PDF pages, audio, text, or articles");
    expect(
      details!.compareDocumentPosition(addHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows failed counts and retry action in the collapsible summary", () => {
    const dead = {
      ...SOURCE,
      job: { ...SOURCE.job!, state: "dead", error: "HTTP 403" },
    };
    render(
      <MaterialCard
        {...makeProps({ sources: [dead], visibleSources: [dead], doneCount: 0, deadCount: 1 })}
      />,
    );
    expect(screen.getByText("0/1 processed")).toBeInTheDocument();
    expect(screen.getByText("1 failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry 1 failed source" })).toBeInTheDocument();
    expect(screen.getByText("HTTP 403")).toBeInTheDocument();
  });
});
