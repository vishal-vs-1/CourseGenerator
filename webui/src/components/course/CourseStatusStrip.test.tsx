/* Regression tests for CourseStatusStrip: readiness/recovery only, no duplicate
 * running-build progress strip (owned globally by BuildDock). */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { CourseDetail, SourceItem } from "../../types";
import { CourseStatusStrip } from "./CourseStatusStrip";
import type { CourseStatusStripProps } from "./CourseStatusStrip";

/** Build a minimal source row with a job state. */
function makeSource(id: string, state: string): SourceItem {
  return {
    id,
    course_id: "c1",
    kind: "youtube",
    title: `Source ${id}`,
    location: `https://example.com/${id}`,
    duration_s: 60,
    page_count: null,
    page_start: null,
    page_end: null,
    file_url: null,
    job: {
      id: `job-${id}`,
      state,
      retry_count: 0,
      error: state === "dead" ? "network exploded" : null,
      claimed_at: null,
      next_attempt_at: null,
    },
  };
}

/** Build a minimal course detail for strip-state tests. */
function makeDetail(overrides: Partial<CourseDetail> = {}): CourseDetail {
  return {
    course: { id: "c1", title: "Test Course" },
    sources: [],
    building: false,
    topic_count: 2,
    generation: { needs_rebuild: false },
    build_progress: null,
    visual_enabled: false,
    playlist_batches: [],
    ...overrides,
  } as CourseDetail;
}

/** Build props with no-op handlers. */
function makeProps(overrides: Partial<CourseStatusStripProps> = {}): CourseStatusStripProps {
  return {
    detail: makeDetail(),
    view: "materials",
    buildBusy: false,
    cancelling: false,
    autoBuild: false,
    onToggleAutoBuild: vi.fn(),
    onBuildNow: vi.fn(),
    onRetryDead: vi.fn(),
    onCancelBuild: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenVisualSettings: vi.fn(),
    onEnableVisualAndRetry: vi.fn(),
    ...overrides,
  };
}

/** Render the strip inside a router for its settings links. */
function renderStrip(props: CourseStatusStripProps = makeProps()) {
  return render(
    <MemoryRouter>
      <CourseStatusStrip {...props} />
    </MemoryRouter>,
  );
}

describe("CourseStatusStrip", () => {
  it("does not render a running build strip while a build is active", () => {
    const detail = makeDetail({
      building: true,
      build_progress: {
        status: "running",
        mode: "build",
        percent: 42,
        model: "openai/gpt-5",
        cancel_requested: false,
      } as CourseDetail["build_progress"],
    });
    const { container } = renderStrip(makeProps({ detail }));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/Generating course/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel build" })).not.toBeInTheDocument();
  });

  it("keeps failure recovery visible while building", () => {
    const detail = makeDetail({
      building: true,
      sources: [makeSource("s1", "dead")],
    });
    renderStrip(makeProps({ detail }));
    expect(
      screen.getByRole("region", { name: "Some material could not be read" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry 1 failed source" })).toBeInTheDocument();
    expect(screen.queryByText(/Generating course/i)).not.toBeInTheDocument();
  });

  it("keeps source readiness, Auto-build, and Build now actions", () => {
    const onToggleAutoBuild = vi.fn();
    const onBuildNow = vi.fn();
    const detail = makeDetail({
      sources: [makeSource("s1", "topics_done"), makeSource("s2", "pending")],
    });
    renderStrip(makeProps({ detail, onToggleAutoBuild, onBuildNow }));

    expect(screen.getByText("1 of 2 sources ready")).toBeInTheDocument();
    const auto = screen.getByRole("switch", { name: /Auto-build when ready/ });
    fireEvent.click(auto);
    expect(onToggleAutoBuild).toHaveBeenCalledTimes(1);

    const build = screen.getByRole("button", { name: "Build now" });
    fireEvent.click(build);
    expect(onBuildNow).toHaveBeenCalledTimes(1);
  });
});
