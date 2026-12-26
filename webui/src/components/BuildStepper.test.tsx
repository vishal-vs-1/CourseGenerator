/* Presentation tests for BuildStepper indeterminate, ETA, and count semantics. */

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BuildProgress } from "../types";
import { BuildStepper } from "./BuildStepper";

/** Minimal build snapshot for BuildStepper tests. */
function makeProgress(overrides: Partial<BuildProgress> = {}): BuildProgress {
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
    updated_at: "2026-12-24T10:00:20Z",
    finished_at: null,
    cancel_requested: false,
    elapsed_seconds: 47,
    eta_seconds: null,
    ...overrides,
  };
}

describe("BuildStepper progress semantics", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows an indeterminate Working… state and hides ETA when null", () => {
    vi.setSystemTime(new Date("2026-12-24T10:00:12Z"));
    render(
      <BuildStepper
        progress={makeProgress({
          indeterminate: true,
          percent: 0,
          eta_seconds: null,
          elapsed_seconds: 12,
        })}
      />,
    );
    expect(screen.getAllByText("Working…").length).toBeGreaterThan(0);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/Current stage/)).not.toBeInTheDocument();
    expect(screen.getByText("Elapsed 00:12")).toBeInTheDocument();
    expect(screen.getByText("Writing notes 1/4")).toBeInTheDocument();
  });

  it("shows percent, progress bar, and current-stage ETA when available", () => {
    vi.setSystemTime(new Date("2026-12-24T10:00:47Z"));
    render(
      <BuildStepper
        progress={makeProgress({ percent: 42, eta_seconds: 90, elapsed_seconds: 47 })}
      />,
    );
    expect(screen.getByText("42%")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    expect(
      screen.getByText("Current stage · 1m 30s remaining"),
    ).toBeInTheDocument();
  });

  it("ticks elapsed locally from started_at without new snapshots and cleans up", () => {
    const clearSpy = vi.spyOn(window, "clearInterval");
    const { unmount } = render(
      <BuildStepper
        progress={makeProgress({ started_at: "2026-12-24T10:00:00Z", elapsed_seconds: 1 })}
      />,
    );
    expect(screen.getByText("Elapsed 00:00")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(125_000);
    });
    expect(screen.getByText("Elapsed 02:05")).toBeInTheDocument();

    unmount();
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it("uses finished_at for terminal elapsed and stops ticking", () => {
    render(
      <BuildStepper
        progress={makeProgress({
          status: "complete",
          percent: 100,
          started_at: "2026-12-24T10:00:00Z",
          finished_at: "2026-12-24T10:01:30Z",
          elapsed_seconds: 5,
        })}
      />,
    );
    expect(screen.getByText("Elapsed 01:30")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText("Elapsed 01:30")).toBeInTheDocument();
  });

  it("shows failed and skipped item counts only when positive", () => {
    const { rerender } = render(
      <BuildStepper
        progress={makeProgress({ failed_items: 2, skipped_items: 1 })}
      />,
    );
    expect(screen.getByText("failed 2 · skipped 1")).toBeInTheDocument();

    rerender(
      <BuildStepper progress={makeProgress({ failed_items: 0, skipped_items: 3 })} />,
    );
    expect(screen.queryByText(/failed 2/)).not.toBeInTheDocument();
    expect(screen.getByText("skipped 3")).toBeInTheDocument();

    rerender(
      <BuildStepper progress={makeProgress({ failed_items: 0, skipped_items: 0 })} />,
    );
    expect(screen.queryByText(/failed \d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/skipped \d/)).not.toBeInTheDocument();
  });
});
