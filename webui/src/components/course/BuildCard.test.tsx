/* Behavior tests for BuildCard's compact Generate form and advanced actions. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { BuildProgress } from "../../types";
import { BuildCard } from "./BuildCard";
import type { BuildCardProps } from "./BuildCard";

/** Build default controlled props for BuildCard tests. */
function makeProps(overrides: Partial<BuildCardProps> = {}): BuildCardProps {
  return {
    building: false,
    topicCount: 3,
    manualNotes: 0,
    buildProgress: null,
    buildModel: "openai/gpt-5",
    buildModels: ["openai/gpt-5"],
    modelOptions: [{ id: "openai/gpt-5" }],
    buildModelValid: true,
    buildThinking: "off",
    buildingBusy: false,
    cancelling: false,
    savingDefault: false,
    saveDefaultNotice: null,
    saveDefaultError: null,
    buildError: null,
    reviewMode: "standard",
    reviewerModel: "",
    reviewerThinking: "off",
    onBuildModelChange: vi.fn(),
    onThinkingChange: vi.fn(),
    onReviewModeChange: vi.fn(),
    onReviewerModelChange: vi.fn(),
    onReviewerThinkingChange: vi.fn(),
    onSaveAsDefault: vi.fn(),
    onBuildClick: vi.fn(),
    onUseDefault: vi.fn(),
    onCancelBuild: vi.fn(),
    ...overrides,
  };
}

/** Render BuildCard inside a router for its Global Settings link. */
function renderCard(props: BuildCardProps) {
  return render(
    <MemoryRouter>
      <BuildCard {...props} />
    </MemoryRouter>,
  );
}

/** Minimal running build snapshot for dialog progress assertions. */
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
    updated_at: "2026-12-24T10:00:10Z",
    finished_at: null,
    cancel_requested: false,
    elapsed_seconds: 10,
    eta_seconds: null,
    ...overrides,
  };
}

describe("BuildCard generate", () => {
  it("puts regenerate in Advanced and confirms before starting", async () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ manualNotes: 2, onBuildClick }));
    expect(screen.getByRole("heading", { name: "Generate course" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Regenerate" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Advanced options" }));
    expect(screen.getByText(/Regenerate overwrites generated notes/)).toHaveTextContent(
      "preserves your edited notes (2)",
    );

    const trigger = screen.getByRole("button", { name: "Regenerate" });
    fireEvent.click(trigger);
    expect(onBuildClick).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog", { name: "Confirm regenerate" });
    expect(
      within(dialog).getByText(
        /Regenerate overwrites generated notes and unanswered questions for every topic/,
      ),
    ).toHaveTextContent("preserves your edited notes (2)");
    expect(
      within(dialog).getByText(/answered, edited, or flagged questions/),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Confirm regenerate" }),
      ).not.toBeInTheDocument();
    });
    expect(onBuildClick).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const reopened = screen.getByRole("dialog", { name: "Confirm regenerate" });
    fireEvent.click(within(reopened).getByRole("button", { name: "Regenerate" }));
    expect(onBuildClick).toHaveBeenCalledTimes(1);
    expect(onBuildClick).toHaveBeenCalledWith("regenerate");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Confirm regenerate" }),
      ).not.toBeInTheDocument();
    });
  });

  it("closes the regenerate confirmation on Escape without starting", async () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ onBuildClick }));
    fireEvent.click(screen.getByRole("button", { name: "Advanced options" }));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(screen.getByRole("dialog", { name: "Confirm regenerate" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Confirm regenerate" }),
      ).not.toBeInTheDocument();
    });
    expect(onBuildClick).not.toHaveBeenCalled();
  });

  it("starts a normal build and hides Regenerate without topics", () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ topicCount: 0, onBuildClick }));
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(onBuildClick).toHaveBeenCalledWith("build");
    fireEvent.click(screen.getByRole("button", { name: "Advanced options" }));
    expect(screen.queryByRole("button", { name: "Regenerate" })).not.toBeInTheDocument();
  });

  it("shows only Working… and Cancel while building without detailed progress", () => {
    renderCard(makeProps({ building: true, buildProgress: makeProgress() }));
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/Elapsed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Currently working on/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate" })).not.toBeInTheDocument();
  });

  it("keeps the busy state minimal before progress arrives", () => {
    renderCard(makeProps({ building: true, buildingBusy: true, buildProgress: null }));
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
  });

  it("uses Working… for unknown work totals and allows cancelling", () => {
    renderCard(
      makeProps({
        building: true,
        buildProgress: makeProgress({ indeterminate: true, percent: 0 }),
      }),
    );
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
  });
});

describe("BuildCard content review", () => {
  it("renders compact review controls and forwards changes", () => {
    const onReviewModeChange = vi.fn();
    const onReviewerModelChange = vi.fn();
    const onReviewerThinkingChange = vi.fn();
    renderCard(
      makeProps({
        modelOptions: [{ id: "openai/gpt-5" }, { id: "openai/gpt-5-mini" }],
        reviewMode: "standard",
        reviewerModel: "",
        reviewerThinking: "off",
        onReviewModeChange,
        onReviewerModelChange,
        onReviewerThinkingChange,
      }),
    );

    const checkbox = screen.getByRole("checkbox", { name: "Review generated content" });
    expect(checkbox).toBeChecked();
    expect(screen.getByLabelText("Review mode")).toHaveValue("standard");
    expect(screen.getByRole("button", { name: "Reviewer model" })).toHaveTextContent(
      "Same as build model",
    );
    expect(screen.getByLabelText("Reviewer thinking")).toHaveValue("off");

    fireEvent.change(screen.getByLabelText("Review mode"), {
      target: { value: "thorough" },
    });
    expect(onReviewModeChange).toHaveBeenCalledWith("thorough");

    fireEvent.change(screen.getByLabelText("Reviewer thinking"), {
      target: { value: "high" },
    });
    expect(onReviewerThinkingChange).toHaveBeenCalledWith("high");

    fireEvent.click(screen.getByRole("button", { name: "Reviewer model" }));
    fireEvent.click(screen.getByText("openai/gpt-5-mini"));
    expect(onReviewerModelChange).toHaveBeenCalledWith("openai/gpt-5-mini");
  });

  it("toggles review off and restores the last enabled mode", () => {
    const onReviewModeChange = vi.fn();
    const { rerender } = renderCard(
      makeProps({ reviewMode: "thorough", onReviewModeChange }),
    );
    const checkbox = screen.getByRole("checkbox", { name: "Review generated content" });
    expect(checkbox).toBeChecked();

    fireEvent.click(checkbox);
    expect(onReviewModeChange).toHaveBeenLastCalledWith("off");

    rerender(
      <MemoryRouter>
        <BuildCard {...makeProps({ reviewMode: "off", onReviewModeChange })} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Review generated content" })).not.toBeChecked();
    expect(screen.queryByLabelText("Review mode")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reviewer model" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reviewer thinking")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Review generated content" }));
    expect(onReviewModeChange).toHaveBeenLastCalledWith("thorough");
  });

  it("defaults to standard when re-enabling review without a previous enabled mode", () => {
    const onReviewModeChange = vi.fn();
    renderCard(makeProps({ reviewMode: "off", onReviewModeChange }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Review generated content" }));
    expect(onReviewModeChange).toHaveBeenCalledWith("standard");
  });

  it("hides review controls while a build is progressing", () => {
    renderCard(makeProps({ building: true, buildProgress: makeProgress() }));
    expect(
      screen.queryByRole("checkbox", { name: "Review generated content" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Review mode")).not.toBeInTheDocument();
  });
});
