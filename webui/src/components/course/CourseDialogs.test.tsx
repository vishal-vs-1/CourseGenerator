/* Tests for GenerateDialog: once generation is running the dialog collapses
 * to a minimal Working… + Cancel state and hides setup fields/summary details. */

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { GenerateDialog } from "./CourseDialogs";
import type { BuildCardProps } from "./BuildCard";

function makeBuild(overrides: Partial<BuildCardProps> = {}): BuildCardProps {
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

const VISUAL = {
  enabled: false,
  hasVideo: true,
  timing: "after",
  height: 480,
  onToggle: vi.fn(),
  onTimingChange: vi.fn(),
  onHeightChange: vi.fn(),
  onAddPictures: vi.fn(),
};

describe("GenerateDialog", () => {
  it("shows only Working… and Cancel while a build is running", () => {
    render(
      <MemoryRouter>
        <GenerateDialog
          open
          onClose={vi.fn()}
          build={makeBuild({ building: true })}
          visual={VISUAL}
          notesSummary="55 of 55 notes up to date · 165 questions"
        />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole("dialog", { name: "Generation settings" });
    expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(dialog).not.toHaveTextContent("Extract slide text");
    expect(dialog).not.toHaveTextContent("Generate course");
    expect(dialog).not.toHaveTextContent("55 of 55 notes up to date");
    expect(dialog).not.toHaveTextContent("Advanced options");
  });

  it("keeps setup fields and notes summary when idle", () => {
    render(
      <MemoryRouter>
        <GenerateDialog
          open
          onClose={vi.fn()}
          build={makeBuild()}
          visual={VISUAL}
          notesSummary="55 of 55 notes up to date · 165 questions"
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Extract slide text")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Generate course" })).toBeInTheDocument();
    expect(screen.getByText("55 of 55 notes up to date · 165 questions")).toBeInTheDocument();
  });

  it("shows video-only OCR timing/quality controls when the course has a video", () => {
    render(
      <MemoryRouter>
        <GenerateDialog
          open
          onClose={vi.fn()}
          build={makeBuild()}
          visual={{ ...VISUAL, enabled: true, hasVideo: true }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("When")).toBeInTheDocument();
    expect(screen.getByText("Quality")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Extract slide text now" })).toBeInTheDocument();
  });

  it("hides video-only OCR timing/quality controls for PDF-only courses", () => {
    render(
      <MemoryRouter>
        <GenerateDialog
          open
          onClose={vi.fn()}
          build={makeBuild()}
          visual={{ ...VISUAL, enabled: true, hasVideo: false }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Extract slide text" })).toBeChecked();
    expect(screen.queryByText("When")).not.toBeInTheDocument();
    expect(screen.queryByText("Quality")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Extract slide text now" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Scanned PDF pages are read during ingestion.")).toBeInTheDocument();
  });
});
