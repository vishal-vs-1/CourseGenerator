/* Behavior tests for BuildCard's manual-notes regeneration guard. */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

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
    onBuildModelChange: vi.fn(),
    onThinkingChange: vi.fn(),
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

describe("BuildCard manual notes guard", () => {
  it("requires explicit confirmation before regenerating when manual notes exist", () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ manualNotes: 2, onBuildClick }));

    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(onBuildClick).not.toHaveBeenCalled();
    expect(
      screen.getByText("Regenerate will overwrite 2 manually edited notes."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Yes, regenerate and overwrite" }));
    expect(onBuildClick).toHaveBeenCalledTimes(1);
    expect(onBuildClick).toHaveBeenCalledWith("regenerate");
  });

  it("lets the learner cancel the overwrite warning without regenerating", () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ manualNotes: 1, onBuildClick }));

    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(
      screen.getByText("Regenerate will overwrite 1 manually edited note."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Regenerate will overwrite/)).not.toBeInTheDocument();
    expect(onBuildClick).not.toHaveBeenCalled();
  });

  it("keeps normal Build and unedited Regenerate flows immediate", () => {
    const onBuildClick = vi.fn();
    const { rerender } = renderCard(makeProps({ manualNotes: 2, onBuildClick }));

    fireEvent.click(screen.getByRole("button", { name: "Build" }));
    expect(onBuildClick).toHaveBeenCalledWith("build");

    onBuildClick.mockClear();
    rerender(
      <MemoryRouter>
        <BuildCard {...makeProps({ manualNotes: 0, onBuildClick })} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(onBuildClick).toHaveBeenCalledWith("regenerate");
  });
});
