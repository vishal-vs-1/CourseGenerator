/* CourseHeader menu regression tests: the overflow menu must only mount its
 * role="menu" panel while open, otherwise global (?) and reader (F/J/K)
 * shortcuts mistake the closed menu for an active overlay and stand down. */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { CourseDetail } from "../../types";
import { CourseHeader } from "./CourseHeader";
import type { CourseHeaderProps } from "./CourseHeader";

const DETAIL = {
  course: { id: "c1", title: "Java" },
  cover_color: null,
  building: false,
  build_progress: null,
  topic_count: 3,
  read_topics: 1,
  reading_pct: 33,
} as unknown as CourseDetail;

function makeProps(overrides: Partial<CourseHeaderProps> = {}): CourseHeaderProps {
  return {
    courseId: "c1",
    detail: DETAIL,
    deadCount: 0,
    cancelling: false,
    refreshing: false,
    view: "learn",
    onRefresh: vi.fn(),
    onSetView: vi.fn(),
    onOpenCuration: vi.fn(),
    onOpenEdit: vi.fn(),
    onOpenGenerate: vi.fn(),
    onOpenCoverage: vi.fn(),
    onOpenHistory: vi.fn(),
    onOpenExport: vi.fn(),
    ...overrides,
  };
}

function renderHeader(props: CourseHeaderProps = makeProps()) {
  return render(
    <MemoryRouter>
      <CourseHeader {...props} />
    </MemoryRouter>,
  );
}

describe("CourseHeader actions menu", () => {
  it("does not duplicate running build progress in the header but keeps the failed chip", () => {
    const buildingDetail = {
      ...DETAIL,
      building: true,
      build_progress: {
        mode: "build",
        percent: 42,
        status: "running",
        cancel_requested: false,
      },
    } as unknown as CourseDetail;
    renderHeader(makeProps({ detail: buildingDetail, deadCount: 2, cancelling: false }));
    expect(screen.queryByText(/Generating/)).not.toBeInTheDocument();
    expect(screen.queryByText("42%")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "2 failed" })).toBeInTheDocument();
  });

  it("does not mount a closed menu that blocks keyboard shortcuts", () => {
    renderHeader();
    expect(screen.getByRole("button", { name: "Course actions" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.querySelector('[role="menu"], [role="dialog"]')).toBeNull();
  });

  it("shows one reading indicator (bar + count) without a duplicate percentage", () => {
    renderHeader();
    expect(screen.getByText("1 of 3 topics read")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Reading progress" })).toHaveAttribute(
      "aria-valuenow",
      "33",
    );
    expect(screen.queryByText(/33%/)).not.toBeInTheDocument();
  });

  it("opens the menu, runs an action, and closes; Escape/outside click close too", () => {
    const props = makeProps();
    renderHeader(props);

    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    expect(screen.getByRole("menu", { name: "Course actions" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Archive/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit course" }));
    expect(props.onOpenEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Course actions" }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
