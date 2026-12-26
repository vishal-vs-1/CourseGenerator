/* Presentation tests for ActiveBuildsStrip percent/indeterminate semantics. */

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import type { BuildProgress } from "../../types";
import { ActiveBuildsStrip } from "./ActiveBuildsStrip";

/** Minimal running build snapshot. */
function makeBuild(overrides: Partial<BuildProgress> = {}): BuildProgress {
  return {
    course_id: "c1",
    course_title: "Java",
    model: "openai/gpt-5",
    mode: "build",
    status: "running",
    percent: 42,
    message: "",
    error: null,
    steps: [],
    started_at: "2026-12-24T10:00:00Z",
    updated_at: "2026-12-24T10:00:10Z",
    finished_at: null,
    cancel_requested: false,
    ...overrides,
  };
}

describe("ActiveBuildsStrip", () => {
  it("shows Working… instead of 0% for indeterminate builds", () => {
    render(
      <MemoryRouter>
        <ActiveBuildsStrip builds={[makeBuild({ indeterminate: true, percent: 0 })]} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Working…")).toBeInTheDocument();
    expect(screen.queryByText("0%")).not.toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute(
      "title",
      "Open Java — Working…",
    );
  });

  it("shows the live percent for determinate builds", () => {
    render(
      <MemoryRouter>
        <ActiveBuildsStrip builds={[makeBuild({ percent: 42 })]} />
      </MemoryRouter>,
    );
    expect(screen.getByText("42%")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("title", "Open Java — 42% built");
  });
});
