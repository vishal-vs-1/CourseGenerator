/* Behavior tests for BuildCard's build and regenerate buttons. */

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

describe("BuildCard regenerate", () => {
  it("starts at once and says that edited notes and answers are kept", () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ manualNotes: 2, onBuildClick }));

    expect(screen.getByText(/It keeps questions you answered/)).toHaveTextContent(
      "and your 2 edited notes.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(onBuildClick).toHaveBeenCalledWith("regenerate");
    expect(screen.queryByText(/overwrite/i)).not.toBeInTheDocument();
  });

  it("starts a normal build and hides Regenerate without topics", () => {
    const onBuildClick = vi.fn();
    renderCard(makeProps({ topicCount: 0, onBuildClick }));

    expect(screen.queryByRole("button", { name: "Regenerate" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Build" }));
    expect(onBuildClick).toHaveBeenCalledWith("build");
  });
});
