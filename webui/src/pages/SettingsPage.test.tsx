/* SettingsPage behavior tests: opening Settings renders from local persisted
 * settings and never triggers a gateway model refresh; only the explicit
 * Refresh button calls POST /api/settings/models/refresh. Missing dependencies
 * stay visible, healthy ones collapse, Usage lazy-loads on open with a
 * model+task table and manual Refresh, Save stays disabled until dirty, and
 * the storage/privacy wording is accurate. */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { ToastProvider } from "../components/ToastProvider";
import type { SetupItem, SettingsStatus, UsageSummary } from "../types";
import SettingsPage from "./SettingsPage";

vi.mock("../api", () => ({
  api: {
    getSettings: vi.fn(),
    refreshModels: vi.fn(),
    asrModelStatus: vi.fn(),
    setupItems: vi.fn(),
    usageSummary: vi.fn(),
    saveSettings: vi.fn(),
    downloadAsrModel: vi.fn(),
  },
}));

function makeSettings(overrides: Partial<SettingsStatus> = {}): SettingsStatus {
  return {
    key_configured: true,
    env_key: false,
    stored_model: "model-a",
    env_model: "",
    thinking_mode: "off",
    models: ["model-a"],
    model_catalog: [],
    model_error: "",
    configured: true,
    ...overrides,
  };
}

function makeSetupItem(overrides: Partial<SetupItem> = {}): SetupItem {
  return {
    key: "ffmpeg",
    label: "FFmpeg",
    needed_for: "Audio files",
    installed: false,
    fix: "brew install ffmpeg",
    ...overrides,
  };
}

function makeUsage(overrides: Partial<UsageSummary> = {}): UsageSummary {
  return {
    by_model: [],
    by_model_task: [],
    avg_build_seconds: null,
    runs_counted: 0,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <ToastProvider>
      <SettingsPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.getSettings).mockResolvedValue(makeSettings());
  vi.mocked(api.asrModelStatus).mockResolvedValue({
    provider: "cpu",
    model_dir: "data/models/parakeet",
    installed: true,
    downloading: false,
    error: null,
    bytes_downloaded: 0,
    total_bytes: 0,
    percent: 100,
    eta_seconds: null,
  });
  vi.mocked(api.setupItems).mockResolvedValue({ items: [] });
  vi.mocked(api.usageSummary).mockResolvedValue(makeUsage());
});

describe("SettingsPage loading", () => {
  it("renders local settings without triggering a gateway model refresh", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Model & API" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Default model" })).toHaveTextContent("model-a");
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(api.refreshModels).not.toHaveBeenCalled();
  });

  it("refreshes the catalog only when the Refresh button is clicked", async () => {
    vi.mocked(api.refreshModels).mockResolvedValue({
      ...makeSettings({
        stored_model: "model-b",
        models: ["model-b", "model-a"],
      }),
      added: 1,
      removed: 0,
    });
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const keyInput = screen.getByLabelText("OpenCode Zen API key");
    fireEvent.change(keyInput, { target: { value: "oc_sk_edited" } });
    expect(api.refreshModels).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("Re-query the gateway model catalog"));
    await waitFor(() => {
      expect(api.refreshModels).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText("Model list refreshed: 1 added, 0 removed.")).toBeInTheDocument();
    expect(screen.getByLabelText("OpenCode Zen API key")).toHaveValue("oc_sk_edited");
  });

  it("keeps Save disabled until a setting changes", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("OpenCode Zen API key"), {
      target: { value: "oc_sk_new" },
    });
    expect(save).toBeEnabled();

    fireEvent.change(screen.getByLabelText("OpenCode Zen API key"), { target: { value: "" } });
    expect(save).toBeDisabled();
  });

  it("shows only one model selector area without a duplicate saved-model summary", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    expect(screen.getAllByText("model-a")).toHaveLength(1);
    expect(screen.queryByText("No model selected")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Default model" })).toHaveLength(1);
  });
});

describe("SettingsPage dependencies", () => {
  it("keeps missing dependency warnings visible and expanded", async () => {
    vi.mocked(api.setupItems).mockResolvedValue({ items: [makeSetupItem()] });
    renderPage();

    expect(await screen.findByText("1 optional tool is missing.")).toBeInTheDocument();
    expect(screen.getByText("brew install ffmpeg")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Dependencies" })).toBeInTheDocument();
    const warning = screen.getByText("1 optional tool is missing.");
    expect(warning.closest("details")).toBeNull();
    expect(screen.queryByText("All installed")).not.toBeInTheDocument();
  });

  it("collapses healthy dependencies behind a single All installed summary", async () => {
    vi.mocked(api.setupItems).mockResolvedValue({
      items: [
        makeSetupItem({ installed: true }),
        makeSetupItem({ key: "pdf", label: "PyMuPDF", installed: true }),
      ],
    });
    renderPage();

    const summary = await screen.findByText("All installed");
    const details = summary.closest("details") as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    const section = document.getElementById("dependencies-section");
    expect(section?.querySelectorAll("details")).toHaveLength(1);
    expect(screen.queryByText(/optional tool.*missing/i)).not.toBeInTheDocument();
  });
});

describe("SettingsPage Usage", () => {
  it("lazy-loads Usage on open, renders model+task rows, and refreshes manually", async () => {
    vi.mocked(api.usageSummary).mockResolvedValue(
      makeUsage({
        by_model: [
          { model: "model-a", prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        ],
        by_model_task: [
          {
            model: "model-a",
            task: "notes",
            prompt_tokens: 80,
            completion_tokens: 20,
            total_tokens: 100,
          },
          {
            model: "model-a",
            task: "quiz",
            prompt_tokens: 40,
            completion_tokens: 10,
            total_tokens: 50,
          },
        ],
        avg_build_seconds: 90,
        runs_counted: 2,
      }),
    );
    renderPage();
    await screen.findByRole("button", { name: "Default model" });
    expect(api.usageSummary).not.toHaveBeenCalled();

    const usageToggle = screen.getByRole("button", { name: "Usage" });
    fireEvent.click(usageToggle);
    await waitFor(() => {
      expect(api.usageSummary).toHaveBeenCalledTimes(1);
    });

    expect(await screen.findByText("1m 30s")).toBeInTheDocument();
    expect(screen.getAllByText("150 tokens").length).toBeGreaterThanOrEqual(1);
    const table = screen.getByRole("table", { name: "Usage by model and task" });
    expect(within(table).getByText("notes")).toBeInTheDocument();
    expect(within(table).getByText("quiz")).toBeInTheDocument();
    expect(within(table).getByText("100")).toBeInTheDocument();
    expect(within(table).getByText("50")).toBeInTheDocument();

    // Closing and reopening does not re-fetch automatically.
    fireEvent.click(usageToggle);
    fireEvent.click(usageToggle);
    expect(api.usageSummary).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle("Refresh usage"));
    await waitFor(() => {
      expect(api.usageSummary).toHaveBeenCalledTimes(2);
    });
  });

  it("shows loading, error, and empty states in the Usage body", async () => {
    let rejectUsage: (reason?: unknown) => void = () => undefined;
    vi.mocked(api.usageSummary).mockImplementationOnce(
      () =>
        new Promise<UsageSummary>((_resolve, reject) => {
          rejectUsage = reject;
        }),
    );
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    expect(await screen.findByText("Loading usage…")).toBeInTheDocument();

    rejectUsage(new Error("gateway offline"));
    expect(await screen.findByRole("alert")).toHaveTextContent("gateway offline");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();

    vi.mocked(api.usageSummary).mockResolvedValueOnce(makeUsage());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No builds recorded yet.")).toBeInTheDocument();
  });
});

describe("SettingsPage storage wording", () => {
  it("distinguishes local storage from external gateway processing", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });

    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(screen.getByText("data/course.db")).toBeInTheDocument();
    expect(screen.getByText("data/llm_settings.json")).toBeInTheDocument();
    expect(screen.getByText(/Courses, notes, progress, and settings stay on this machine/)).toBeInTheDocument();
    expect(screen.getByText(/External processing:/)).toHaveTextContent("OpenCode Zen gateway");
    expect(screen.getByText(/External processing:/)).toHaveTextContent(
      "Local ASR/OCR stay on this machine.",
    );
  });
});
