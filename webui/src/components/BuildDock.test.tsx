/* Behavior tests for BuildDock snapshot parsing, collapsed pills, and copy. */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import type { BuildProgress } from "../types";
import { BuildDock, parseSnapshot } from "./BuildDock";

vi.mock("../api", () => ({
  api: {
    activeBuilds: vi.fn(),
    cancelBuild: vi.fn(),
  },
}));

vi.mock("../hooks/useEventStream", () => ({
  useEventStream: vi.fn(() => ({ status: "connected" })),
}));

/** Minimal build snapshot for BuildDock tests. */
function makeBuild(overrides: Partial<BuildProgress> = {}): BuildProgress {
  return {
    course_id: "c1",
    course_title: "Test Course",
    model: "openai/gpt-5",
    mode: "build",
    status: "running",
    percent: 42,
    message: "Writing notes",
    error: null,
    steps: [
      {
        key: "notes",
        label: "Writing notes",
        done: 1,
        total: 4,
        percent: 25,
        state: "running",
        message: "",
      },
    ],
    started_at: "2026-12-24T10:00:00Z",
    updated_at: "2026-12-24T10:00:10Z",
    finished_at: null,
    cancel_requested: false,
    elapsed_seconds: 10,
    eta_seconds: null,
    ...overrides,
  };
}

/** Render the dock inside a router for its course links. */
function renderDock() {
  return render(
    <MemoryRouter>
      <BuildDock />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.cancelBuild).mockResolvedValue({ cancelling: true, building: true });
});

describe("parseSnapshot", () => {
  it("preserves work-unit, indeterminate, counts, and null ETA fields", () => {
    const parsed = parseSnapshot({
      course_id: "c1",
      course_title: "Test Course",
      status: "running",
      started_at: "2026-12-24T10:00:00Z",
      updated_at: "2026-12-24T10:00:10Z",
      steps: [],
      indeterminate: true,
      work_done: 3,
      work_total: 9,
      failed_items: 2,
      skipped_items: 1,
      eta_seconds: null,
    });
    expect(parsed).toMatchObject({
      indeterminate: true,
      work_done: 3,
      work_total: 9,
      failed_items: 2,
      skipped_items: 1,
      eta_seconds: null,
    });
  });
});

describe("BuildDock presentation", () => {
  it("shows Working… in the collapsed pill for indeterminate builds, never 0%", async () => {
    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [makeBuild({ indeterminate: true, percent: 0, eta_seconds: null })],
    });
    renderDock();

    const collapse = await screen.findByRole("button", { name: "Hide build progress" });
    expect(
      screen.queryByText(/You can keep using the app while this runs/),
    ).not.toBeInTheDocument();

    fireEvent.click(collapse);
    const pill = await screen.findByRole("button", {
      name: "Show build progress: Working… for Test Course",
    });
    expect(pill).toHaveTextContent("Working…");
    expect(pill).not.toHaveTextContent("0%");
  });

  it("keeps the cancellation message but drops filler copy while cancelling", async () => {
    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [makeBuild({ cancel_requested: true })],
    });
    renderDock();

    expect(
      await screen.findByText("Cancelling at the next checkpoint…"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/You can keep using the app while this runs/),
    ).not.toBeInTheDocument();
  });

  it("labels current-stage ETA with a short estimate and hides it when null", async () => {
    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [makeBuild({ eta_seconds: 120 })],
    });
    const { unmount } = renderDock();
    expect(
      await screen.findByText("Current stage · ~2 minutes remaining"),
    ).toBeInTheDocument();
    unmount();

    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [makeBuild({ eta_seconds: null })],
    });
    renderDock();
    await screen.findByText("Building Test Course");
    expect(screen.queryByText(/Current stage/)).not.toBeInTheDocument();
  });

  it("shows an animated completion check on complete cards", async () => {
    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [
        makeBuild({
          status: "complete",
          percent: 100,
          message: "Build complete",
          finished_at: "2026-12-24T10:03:00Z",
        }),
      ],
    });
    const { container } = renderDock();
    await screen.findByRole("link", { name: "Build complete: Test Course" });
    const check = container.querySelector(".tick-draw");
    expect(check).not.toBeNull();
    expect(check?.closest("span")).toHaveClass("animate-pop");
  });

  it("shows separate failed and skipped item counts on terminal cards", async () => {
    vi.mocked(api.activeBuilds).mockResolvedValue({
      builds: [
        makeBuild({
          status: "failed",
          percent: 40,
          message: "Build failed",
          error: "boom",
          failed_items: 2,
          skipped_items: 1,
          finished_at: "2026-12-24T10:05:00Z",
        }),
      ],
    });
    renderDock();

    expect(await screen.findByText("failed 2 · skipped 1")).toBeInTheDocument();
  });
});
