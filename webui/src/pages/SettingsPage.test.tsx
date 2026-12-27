/* SettingsPage behavior tests: local settings load without an implicit model
 * refresh, Appearance preferences apply/persist immediately, pending AI edits
 * survive catalog Refresh, Usage is gone, Storage shows real runtime data with
 * explicit cleanup confirmations, and System diagnostics stay lightweight. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api";
import { ToastProvider } from "../components/ToastProvider";
import type { SetupItem, SettingsStatus, StorageInfo } from "../types";
import SettingsPage from "./SettingsPage";

vi.mock("../api", () => ({
  api: {
    getSettings: vi.fn(),
    refreshModels: vi.fn(),
    asrModelStatus: vi.fn(),
    setupItems: vi.fn(),
    saveSettings: vi.fn(),
    downloadAsrModel: vi.fn(),
    getStorage: vi.fn(),
    openStorageFolder: vi.fn(),
    cleanupStorage: vi.fn(),
  },
}));

const DATA_DIR = "C:\\Users\\Vishal\\Documents\\course generator\\data";
const DB_PATH = `${DATA_DIR}\\course.db`;
const LLM_SETTINGS_PATH = `${DATA_DIR}\\llm_settings.json`;
const LOGS_DIR = `${DATA_DIR}\\logs`;
const MODELS_DIR = `${DATA_DIR}\\models`;
const MB = 1024 * 1024;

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

function makeStorage(overrides: Partial<StorageInfo> = {}): StorageInfo {
  const breakdown = {
    database_bytes: 42 * MB,
    media_bytes: Math.round(2.3 * 1024 * MB),
    models_bytes: 650 * MB,
    artifacts_bytes: 120 * MB,
    logs_bytes: 4 * MB,
    total_bytes:
      42 * MB + Math.round(2.3 * 1024 * MB) + 650 * MB + 120 * MB + 4 * MB,
  };
  return {
    paths: {
      data_dir: DATA_DIR,
      db_path: DB_PATH,
      llm_settings_path: LLM_SETTINGS_PATH,
      logs_dir: LOGS_DIR,
      models_dir: MODELS_DIR,
    },
    breakdown,
    courses: [
      {
        course_id: "course-1",
        title: "Java Foundations",
        bytes: 8 * MB,
        media_bytes: 6 * MB,
      },
    ],
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ToastProvider>
        <SettingsPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

/** Replace matchMedia with a controllable prefers-color-scheme: dark query. */
function mockColorScheme(initiallyDark: boolean) {
  let matches = initiallyDark;
  const listeners: Array<() => void> = [];
  const query = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === "change") listeners.push(listener);
    }),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;
  vi.spyOn(window, "matchMedia").mockReturnValue(query);
  return {
    setDark(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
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
  vi.mocked(api.getStorage).mockResolvedValue(makeStorage());
  vi.mocked(api.openStorageFolder).mockResolvedValue({ ok: true, path: DATA_DIR });
  vi.mocked(api.cleanupStorage).mockResolvedValue({ freed_bytes: MB });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.glass;
  delete document.documentElement.dataset.readerWidth;
  delete document.documentElement.dataset.reduceMotion;
});

describe("SettingsPage loading and structure", () => {
  it("renders local settings without triggering a gateway model refresh", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI configuration" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Speech recognition" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Storage" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "System" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Default model" })).toHaveTextContent("model-a");
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(api.refreshModels).not.toHaveBeenCalled();
  });

  it("omits the Usage interface while keeping settings sections", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });

    expect(screen.queryByRole("button", { name: /usage/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /usage/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/tokens/i)).not.toBeInTheDocument();
  });

  it("shows only one model selector area without a duplicate saved-model summary", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    expect(screen.getAllByText("model-a")).toHaveLength(1);
    expect(screen.queryByText("No model selected")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Default model" })).toHaveLength(1);
  });
});

describe("SettingsPage appearance", () => {
  it("applies and persists theme, reading size/typeface, width, and motion", async () => {
    window.localStorage.setItem(
      "cg-reader-prefs",
      JSON.stringify({ size: "lg", font: "serif" }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const appearance = screen.getByRole("region", { name: "Appearance" });

    expect(within(appearance).getByLabelText("Theme")).toHaveValue("system");
    expect(within(appearance).getByLabelText("Reading size")).toHaveValue("lg");
    expect(within(appearance).getByLabelText("Reading typeface")).toHaveValue("serif");
    expect(within(appearance).getByLabelText("Reading width")).toHaveValue("normal");
    expect(within(appearance).getByLabelText("Reduce motion")).not.toBeChecked();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.readerWidth).toBe("normal");
    expect(document.documentElement.dataset.reduceMotion).toBe("false");

    fireEvent.change(within(appearance).getByLabelText("Theme"), {
      target: { value: "dark" },
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.glass).toBe("false");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("dark");
    expect(window.localStorage.getItem("cg-theme")).toBe("dark");

    fireEvent.change(within(appearance).getByLabelText("Theme"), {
      target: { value: "dark-glass" },
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.glass).toBe("true");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("dark-glass");
    expect(window.localStorage.getItem("cg-theme")).toBe("dark");

    fireEvent.change(within(appearance).getByLabelText("Reading size"), {
      target: { value: "sm" },
    });
    expect(JSON.parse(window.localStorage.getItem("cg-reader-prefs") ?? "{}")).toEqual({
      size: "sm",
      font: "serif",
    });

    fireEvent.change(within(appearance).getByLabelText("Reading typeface"), {
      target: { value: "sans" },
    });
    expect(JSON.parse(window.localStorage.getItem("cg-reader-prefs") ?? "{}")).toEqual({
      size: "sm",
      font: "sans",
    });

    fireEvent.change(within(appearance).getByLabelText("Reading width"), {
      target: { value: "wide" },
    });
    expect(document.documentElement.dataset.readerWidth).toBe("wide");
    expect(window.localStorage.getItem("cg-reader-width")).toBe("wide");

    const reduce = within(appearance).getByLabelText("Reduce motion");
    fireEvent.click(reduce);
    expect(reduce).toBeChecked();
    expect(document.documentElement.dataset.reduceMotion).toBe("true");
    expect(window.localStorage.getItem("cg-reduce-motion")).toBe("true");

    fireEvent.click(reduce);
    expect(document.documentElement.dataset.reduceMotion).toBe("false");
    expect(window.localStorage.getItem("cg-reduce-motion")).toBe("false");

    fireEvent.click(within(appearance).getByRole("button", { name: "Reset" }));
    expect(within(appearance).getByLabelText("Reading size")).toHaveValue("md");
    expect(within(appearance).getByLabelText("Reading typeface")).toHaveValue("sans");
    expect(window.localStorage.getItem("cg-reader-prefs")).toBeNull();
  });

  it("follows OS color-scheme changes in System mode and removes legacy cg-theme", async () => {
    window.localStorage.setItem("cg-theme-mode", "system");
    window.localStorage.setItem("cg-theme", "dark");
    const scheme = mockColorScheme(false);
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const appearance = screen.getByRole("region", { name: "Appearance" });

    expect(document.documentElement.dataset.theme).toBe("light");
    act(() => scheme.setDark(true));
    expect(document.documentElement.dataset.theme).toBe("dark");

    fireEvent.change(within(appearance).getByLabelText("Theme"), {
      target: { value: "light" },
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.glass).toBe("false");
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("light");
    expect(window.localStorage.getItem("cg-theme")).toBe("light");

    fireEvent.change(within(appearance).getByLabelText("Theme"), {
      target: { value: "system" },
    });
    expect(window.localStorage.getItem("cg-theme-mode")).toBe("system");
    expect(window.localStorage.getItem("cg-theme")).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});

describe("SettingsPage AI configuration", () => {
  it("keeps pending model, thinking, and API key edits through model Refresh", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      makeSettings({ models: ["model-a", "model-b"] }),
    );
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const keyInput = screen.getByLabelText("OpenCode Zen API key");
    fireEvent.change(keyInput, { target: { value: "oc_sk_pending" } });
    fireEvent.change(screen.getByLabelText("Thinking level"), {
      target: { value: "high" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Default model" }));
    fireEvent.click(screen.getByText("model-b"));
    expect(screen.getByRole("button", { name: "Default model" })).toHaveTextContent("model-b");
    expect(save).toBeEnabled();

    vi.mocked(api.refreshModels).mockResolvedValue({
      ...makeSettings({
        stored_model: "model-a",
        thinking_mode: "off",
        models: ["model-a", "model-b", "model-c"],
      }),
      added: 1,
      removed: 0,
    });
    fireEvent.click(screen.getByTitle("Re-query the gateway model catalog"));
    expect(
      await screen.findByText("Model list refreshed: 1 added, 0 removed."),
    ).toBeInTheDocument();

    expect(api.refreshModels).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Default model" })).toHaveTextContent("model-b");
    expect(screen.getByLabelText("Thinking level")).toHaveValue("high");
    expect(screen.getByLabelText("OpenCode Zen API key")).toHaveValue("oc_sk_pending");
    expect(save).toBeEnabled();

    // Refreshed catalog models become available without changing the selection.
    fireEvent.click(screen.getByRole("button", { name: "Default model" }));
    expect(screen.getByText("model-c")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText("Search models"), { key: "Escape" });

    vi.mocked(api.saveSettings).mockResolvedValue(
      makeSettings({
        stored_model: "model-b",
        thinking_mode: "high",
        models: ["model-a", "model-b", "model-c"],
      }),
    );
    fireEvent.click(save);
    await waitFor(() => {
      expect(api.saveSettings).toHaveBeenCalledWith("oc_sk_pending", "model-b", "high");
    });
    expect(await screen.findByText(/Settings saved/)).toBeInTheDocument();
    expect(save).toBeDisabled();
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
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("keeps Save disabled until a setting changes", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Default model" });

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const keyInput = screen.getByLabelText("OpenCode Zen API key");
    fireEvent.change(keyInput, { target: { value: "oc_sk_new" } });
    expect(save).toBeEnabled();

    fireEvent.change(keyInput, { target: { value: "" } });
    expect(save).toBeDisabled();
  });
});

describe("SettingsPage speech recognition", () => {
  it("stacks the local model controls and wraps them for narrow screens", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Speech recognition" });
    const speech = screen.getByRole("region", { name: "Speech recognition" });

    const row = speech.querySelector("h2")?.nextElementSibling;
    expect(row).toHaveClass("flex-col", "sm:flex-row");
    const controls = within(speech).getByText("Installed").parentElement;
    expect(controls).toHaveClass("flex-wrap", "min-w-0");

    fireEvent.click(within(speech).getByRole("button", { name: "Manage" }));
    expect(screen.getByText(/Provider:/)).toHaveClass("break-all");
  });
});

describe("SettingsPage storage", () => {
  it("shows real runtime paths, dynamic breakdown totals, and copy/open actions", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const storage = screen.getByRole("region", { name: "Storage" });

    expect(await within(storage).findByText(DATA_DIR)).toBeInTheDocument();
    expect(within(storage).getByText(DB_PATH)).toBeInTheDocument();
    expect(within(storage).getByText(LLM_SETTINGS_PATH)).toBeInTheDocument();
    expect(within(storage).getByText(LOGS_DIR)).toBeInTheDocument();
    expect(within(storage).getByText(MODELS_DIR)).toBeInTheDocument();

    // Long Windows paths must shrink/wrap inside the panel instead of
    // stretching the Storage section horizontally.
    const runtimePaths = within(storage).getByRole("list", { name: "Runtime paths" });
    expect(runtimePaths).toHaveClass("min-w-0");
    const dbPath = within(runtimePaths).getByText(DB_PATH);
    expect(dbPath.parentElement).toHaveClass("min-w-0", "flex-1");
    expect(dbPath).toHaveClass("min-w-0", "flex-1", "break-all");
    expect(dbPath.closest("li")).toHaveClass("min-w-0");

    for (const size of ["42 MB", "2.3 GB", "650 MB", "120 MB", "4 MB", "3.1 GB"]) {
      expect(within(storage).getByText(size)).toBeInTheDocument();
    }

    fireEvent.click(within(storage).getByRole("button", { name: "Copy path" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(DATA_DIR);
    });
    expect(await screen.findByText("Data folder path copied to clipboard.")).toBeInTheDocument();

    fireEvent.click(within(storage).getByRole("button", { name: "Open folder" }));
    await waitFor(() => {
      expect(api.openStorageFolder).toHaveBeenCalledWith("data");
    });

    fireEvent.click(within(storage).getByRole("button", { name: "Refresh storage" }));
    await waitFor(() => {
      expect(api.getStorage).toHaveBeenCalledTimes(2);
    });
  });

  it("shows storage loading and recovers from an error via Try again", async () => {
    let resolveStorage: (value: StorageInfo) => void = () => undefined;
    vi.mocked(api.getStorage).mockImplementationOnce(
      () =>
        new Promise<StorageInfo>((resolve) => {
          resolveStorage = resolve;
        }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const storage = screen.getByRole("region", { name: "Storage" });
    expect(within(storage).getByText("Loading storage…")).toBeInTheDocument();

    await act(async () => {
      resolveStorage(makeStorage());
    });
    expect(await within(storage).findByText(DATA_DIR)).toBeInTheDocument();

    // Release the first load, then trigger a failing refresh.
    vi.mocked(api.getStorage).mockRejectedValueOnce(new Error("storage offline"));
    fireEvent.click(within(storage).getByRole("button", { name: "Refresh storage" }));
    expect(await within(storage).findByText("storage offline")).toBeInTheDocument();

    vi.mocked(api.getStorage).mockResolvedValueOnce(makeStorage());
    fireEvent.click(within(storage).getByRole("button", { name: "Try again" }));
    expect(await within(storage).findByText(DATA_DIR)).toBeInTheDocument();
  });

  it("manages course storage and confirms log/artifact cleanup distinctly", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const storage = screen.getByRole("region", { name: "Storage" });
    await within(storage).findByText(DATA_DIR);

    fireEvent.click(within(storage).getByRole("button", { name: "Manage storage" }));
    const dialog = screen.getByRole("dialog", { name: "Manage storage" });
    expect(within(dialog).getByText(/Personal data stays/)).toBeInTheDocument();
    expect(within(dialog).getByText(/only remove regenerable files/)).toBeInTheDocument();
    expect(within(dialog).getByText("Java Foundations")).toBeInTheDocument();
    expect(within(dialog).getByText("Storage: 8 MB · Media: 6 MB")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Open folder for Java Foundations" }));
    await waitFor(() => {
      expect(api.openStorageFolder).toHaveBeenCalledWith("course", "course-1");
    });

    // Cleanup requires an explicit second confirmation click.
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear logs" }));
    expect(api.cleanupStorage).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm: clear logs" }));
    await waitFor(() => {
      expect(api.cleanupStorage).toHaveBeenCalledWith("logs");
    });
    expect(await screen.findByText("Cleaned up 1 MB.")).toBeInTheDocument();
    await waitFor(() => {
      expect(api.getStorage).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear artifacts" }));
    expect(api.cleanupStorage).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm: clear artifacts" }));
    await waitFor(() => {
      expect(api.cleanupStorage).toHaveBeenCalledWith("artifacts");
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Manage storage" })).not.toBeInTheDocument();
  });

  it("keeps concise local-vs-gateway privacy wording accurate", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    const storage = screen.getByRole("region", { name: "Storage" });

    expect(
      await within(storage).findByText(
        /Courses, notes, progress, settings, and media stay on this machine/,
      ),
    ).toBeInTheDocument();
    const privacy = within(storage).getByText(/stay on this machine/);
    expect(privacy).toHaveTextContent("OpenCode Zen gateway");
    expect(privacy).toHaveTextContent("Local speech recognition and OCR run on this machine.");
  });
});

describe("SettingsPage system", () => {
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

  it("shows lightweight diagnostics for configured AI state and runtime paths", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      makeSettings({ env_key: true, env_model: "env-model" }),
    );
    renderPage();
    await screen.findByRole("heading", { name: "Settings" });
    await screen.findByText(DATA_DIR);

    expect(screen.getByText("Diagnostics")).toBeInTheDocument();
    expect(
      screen.getByText(/AI configuration: configured · API key: saved · Model: model-a/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Environment key: present · Environment model: env-model/)).toBeInTheDocument();
    expect(screen.getByText(/Runtime paths: data /)).toBeInTheDocument();
  });
});
