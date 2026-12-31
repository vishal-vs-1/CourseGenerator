/* Settings page: Appearance, AI configuration, Speech recognition, Storage,
 * and System sections. Appearance preferences stay local and apply instantly;
 * AI settings save through the gateway only on explicit Save; storage shows
 * real runtime paths and sizes with explicit cleanup confirmations; Usage is
 * intentionally absent from the user-facing UI (tracking stays backend-only). */

import { Select } from "../components/Select";
import { AnimatedDetails } from "../components/AnimatedDetails";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";

import { api } from "../api";
import { ModelCombobox } from "../components/ModelCombobox";
import type { ModelOption } from "../components/ModelCombobox";
import { loadReaderPrefs, saveReaderPrefs } from "../components/ReaderControls";
import type { ReaderFont, ReaderSize } from "../components/ReaderControls";
import { SetupCard } from "../components/SetupCard";
import { useToast } from "../components/ToastProvider";
import {
  THEME_CHANGE_EVENT,
  applyThemeMode,
  readThemeMode,
} from "../themeMode";
import type { ThemeMode } from "../themeMode";
import {
  ConfirmButton,
  ErrorBanner,
  InfoHint,
  ProgressBar,
  SettingRow,
  Spinner,
} from "../components/ui";
import type { AsrModelStatus, SettingsStatus, StorageInfo } from "../types";

/* Local appearance preference keys shared with App.tsx and main.tsx. */
type ReaderWidth = "normal" | "wide";
const READER_WIDTH_KEY = "cg-reader-width";
const READER_WIDTH_CHANGE_EVENT = "cg-reader-width-change";

/** Read a localStorage value without throwing when storage is blocked. */
function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Read the persisted reading-width preference. */
function readReaderWidth(): ReaderWidth {
  return safeGetItem(READER_WIDTH_KEY) === "wide" ? "wide" : "normal";
}

/** Apply the reading-width preference and optionally persist the choice. */
function applyReaderWidth(width: ReaderWidth, persist: boolean): void {
  document.documentElement.dataset.readerWidth = width;
  if (persist) {
    try {
      localStorage.setItem(READER_WIDTH_KEY, width);
    } catch {
      /* Private mode: width still applies for this session. */
    }
  }
  window.dispatchEvent(new Event(READER_WIDTH_CHANGE_EVENT));
}

/** Format a byte count compactly (for example "2.3 GB"). */
function formatBytes(value: number): string {
  if (!value || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const formatted = size >= 100 || unit === 0 ? Math.round(size) : Number(size.toFixed(1));
  return `${formatted} ${units[unit]}`;
}

/** Format an ASR download ETA. */
function formatEta(seconds: number | null): string | null {
  if (seconds == null || seconds < 0) return null;
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))}s left`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `~${minutes}m ${rem}s left`;
}

export default function SettingsPage() {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [keyEditing, setKeyEditing] = useState(false);
  const [model, setModel] = useState("");
  const [initialModel, setInitialModel] = useState("");
  const [thinking, setThinking] = useState("off");
  const [initialThinking, setInitialThinking] = useState("off");
  const [reviewMode, setReviewMode] = useState<"off" | "standard" | "thorough">("standard");
  const [initialReviewMode, setInitialReviewMode] =
    useState<"off" | "standard" | "thorough">("standard");
  const [lastEnabledReviewMode, setLastEnabledReviewMode] =
    useState<"standard" | "thorough">("standard");
  const [reviewerModel, setReviewerModel] = useState("");
  const [initialReviewerModel, setInitialReviewerModel] = useState("");
  const [reviewerThinking, setReviewerThinking] = useState("off");
  const [initialReviewerThinking, setInitialReviewerThinking] = useState("off");
  const [asrStatus, setAsrStatus] = useState<AsrModelStatus | null>(null);
  const [asrOpen, setAsrOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pushToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [readerPrefs, setReaderPrefs] = useState(loadReaderPrefs);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readThemeMode);
  const [readerWidth, setReaderWidth] = useState<ReaderWidth>(readReaderWidth);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [manageOpen, setManageOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    // Opening Settings only reads locally persisted settings. The gateway
    // catalog refreshes at app startup or via the explicit Refresh button.
    api
      .getSettings()
      .then((payload) => {
        if (!alive) return;
        setStatus(payload);
        const saved = payload.stored_model ?? payload.env_model ?? "";
        const listed = payload.models.length === 0 || payload.models.includes(saved);
        const nextModel = listed ? saved : "";
        const nextThinking = payload.thinking_mode ?? "off";
        setModel(nextModel);
        setInitialModel(nextModel);
        setThinking(nextThinking);
        setInitialThinking(nextThinking);
        const nextReviewMode = payload.review_mode ?? "standard";
        const nextReviewerModel = payload.reviewer_model ?? "";
        const nextReviewerThinking = payload.reviewer_thinking ?? "off";
        setReviewMode(nextReviewMode);
        setInitialReviewMode(nextReviewMode);
        if (nextReviewMode !== "off") setLastEnabledReviewMode(nextReviewMode);
        setReviewerModel(nextReviewerModel);
        setInitialReviewerModel(nextReviewerModel);
        setReviewerThinking(nextReviewerThinking);
        setInitialReviewerThinking(nextReviewerThinking);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    api
      .asrModelStatus()
      .then((payload) => {
        if (alive) setAsrStatus(payload);
      })
      .catch(() => {
        if (alive) setAsrStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Apply stored appearance preferences on mount and mirror OS color-scheme
  // changes while System mode is selected. App.tsx also applies these at
  // startup; applying again here keeps standalone Settings rendering exact.
  useEffect(() => {
    applyThemeMode(readThemeMode(), false);
    applyReaderWidth(readReaderWidth(), false);
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onSystemThemeChange = () => {
      if (readThemeMode() === "system") applyThemeMode("system", false);
    };
    const onStoredThemeChange = () => setThemeMode(readThemeMode());
    media?.addEventListener?.("change", onSystemThemeChange);
    window.addEventListener(THEME_CHANGE_EVENT, onStoredThemeChange);
    window.addEventListener("storage", onStoredThemeChange);
    return () => {
      media?.removeEventListener?.("change", onSystemThemeChange);
      window.removeEventListener(THEME_CHANGE_EVENT, onStoredThemeChange);
      window.removeEventListener("storage", onStoredThemeChange);
    };
  }, []);

  async function loadStorage() {
    setStorageLoading(true);
    setStorageError(null);
    try {
      setStorage(await api.getStorage());
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : String(err));
    } finally {
      setStorageLoading(false);
    }
  }

  useEffect(() => {
    void loadStorage();
  }, []);

  // Close the storage manager on Escape; backdrop click also closes it.
  useEffect(() => {
    if (!manageOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setManageOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [manageOpen]);

  async function refreshModels() {
    setRefreshingModels(true);
    setError(null);
    try {
      const payload = await api.refreshModels();
      // Refresh only updates catalog/status metadata. Pending model, thinking,
      // and API-key edits stay intact, as does the persisted baseline used to
      // decide whether Save is enabled.
      setStatus(payload);
      pushToast({
        message:
          payload.added === 0 && payload.removed === 0
            ? "Model list is already up to date."
            : `Model list refreshed: ${payload.added} added, ${payload.removed} removed.`,
        tone: "success",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingModels(false);
    }
  }

  async function onDownloadAsr() {
    try {
      const started = await api.downloadAsrModel();
      setAsrStatus(started);
      pushToast({ message: "ASR model download started.", tone: "info" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (!asrStatus?.downloading) return;
    const timer = setInterval(() => {
      api
        .asrModelStatus()
        .then(setAsrStatus)
        .catch(() => undefined);
    }, 1500);
    return () => clearInterval(timer);
  }, [asrStatus?.downloading]);

  async function onSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = await api.saveSettings(apiKey, model, thinking, {
        review_mode: reviewMode,
        reviewer_model: reviewerModel,
        reviewer_thinking: reviewerThinking,
      });
      setStatus(payload);
      const saved = payload.stored_model ?? payload.env_model ?? "";
      const nextModel =
        saved && (payload.models.length === 0 || payload.models.includes(saved)) ? saved : "";
      const nextThinking = payload.thinking_mode ?? thinking;
      setModel(nextModel);
      setInitialModel(nextModel);
      setThinking(nextThinking);
      setInitialThinking(nextThinking);
      const nextReviewMode = payload.review_mode ?? reviewMode;
      const nextReviewerModel = payload.reviewer_model ?? reviewerModel;
      const nextReviewerThinking = payload.reviewer_thinking ?? reviewerThinking;
      setReviewMode(nextReviewMode);
      setInitialReviewMode(nextReviewMode);
      if (nextReviewMode !== "off") setLastEnabledReviewMode(nextReviewMode);
      setReviewerModel(nextReviewerModel);
      setInitialReviewerModel(nextReviewerModel);
      setReviewerThinking(nextReviewerThinking);
      setInitialReviewerThinking(nextReviewerThinking);
      setApiKey("");
      setKeyEditing(false);
      pushToast({ message: "Settings saved. New output uses the updated key/model.", tone: "success" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  /** Copy a displayed runtime path and confirm with a toast. */
  async function copyPath(label: string, value: string) {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      pushToast({ message: `${label} copied to clipboard.`, tone: "success" });
    } catch {
      pushToast({ message: "Could not copy path to clipboard.", tone: "error" });
    }
  }

  /** Ask the backend to open a storage folder in the OS file manager. */
  async function openStorageFolder(
    target: "data" | "models" | "logs" | "course",
    courseId?: string,
  ) {
    try {
      if (courseId === undefined) await api.openStorageFolder(target);
      else await api.openStorageFolder(target, courseId);
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : "Could not open the folder.",
        tone: "error",
      });
    }
  }

  /** Run a confirmed cleanup, toast freed bytes, then reload runtime sizes. */
  async function runCleanup(target: "logs" | "artifacts") {
    try {
      const result = await api.cleanupStorage(target);
      pushToast({ message: `Cleaned up ${formatBytes(result.freed_bytes)}.`, tone: "success" });
      await loadStorage();
    } catch (err) {
      pushToast({
        message: err instanceof Error ? err.message : "Cleanup failed.",
        tone: "error",
      });
    }
  }

  function changeThemeMode(next: ThemeMode) {
    setThemeMode(next);
    applyThemeMode(next, true);
  }

  function changeReaderWidth(next: ReaderWidth) {
    setReaderWidth(next);
    applyReaderWidth(next, true);
  }

  /** Update review mode while remembering the last enabled choice. */
  function changeReviewMode(next: "off" | "standard" | "thorough") {
    setReviewMode(next);
    if (next !== "off") setLastEnabledReviewMode(next);
  }

  const modelOptions = useMemo<ModelOption[]>(() => {
    if (!status) return [];
    if (status.model_catalog.length > 0) {
      const options: ModelOption[] = status.model_catalog.map((item) => ({ ...item }));
      if (model && !options.some((option) => option.id === model)) options.push({ id: model });
      return options;
    }
    const values = [
      ...(status.models.length > 0 ? status.models : []),
      ...[status.stored_model, status.env_model, model].filter(
        (value): value is string => Boolean(value),
      ),
    ];
    return Array.from(new Set(values)).map((id) => ({ id }));
  }, [status, model]);

  if (!status && !error) {
    return (
      <div className="text-muted flex items-center gap-3 text-sm">
        <Spinner /> Loading settings…
      </div>
    );
  }
  if (!status) return <ErrorBanner message={error} />;

  const dirty =
    Boolean(apiKey) ||
    model !== initialModel ||
    thinking !== initialThinking ||
    reviewMode !== initialReviewMode ||
    reviewerModel !== initialReviewerModel ||
    reviewerThinking !== initialReviewerThinking;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header>
        <h1 className="text-ink text-2xl font-semibold tracking-tight sm:text-3xl">Settings</h1>
      </header>

      {!status.configured ? (
        <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
          <strong className="font-semibold">Connect an AI model to build courses.</strong> Save
          your API key and pick a model below.
        </div>
      ) : null}
      <ErrorBanner message={error} />

      <section className="panel px-4 py-2 sm:px-6" aria-label="Appearance">
        <div className="flex items-center gap-1.5 pt-3">
          <h2 className="text-ink text-base font-semibold">Appearance</h2>
          <InfoHint label="About Appearance">
            Reading size and typeface apply to lesson notes; Wide gives lesson notes more
            horizontal room.
          </InfoHint>
        </div>
        <SettingRow label="Theme">
          <Select
            className="input !w-auto !py-1.5 text-sm"
            aria-label="Theme"
            value={themeMode}
            onChange={(event) => changeThemeMode(event.target.value as ThemeMode)}
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="dark-glass">Dark Glass</option>
          </Select>
        </SettingRow>
        <SettingRow label="Reading size">
          <Select
            className="input !w-auto !py-1.5 text-sm"
            aria-label="Reading size"
            value={readerPrefs.size}
            onChange={(event) => {
              const next = { ...readerPrefs, size: event.target.value as ReaderSize };
              setReaderPrefs(next);
              saveReaderPrefs(next);
            }}
          >
            <option value="sm">Small</option>
            <option value="md">Medium</option>
            <option value="lg">Large</option>
          </Select>
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => {
              window.localStorage.removeItem("cg-reader-prefs");
              setReaderPrefs(loadReaderPrefs());
              pushToast({ message: "Reader preferences reset to defaults.", tone: "success" });
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Reset
          </button>
        </SettingRow>
        <SettingRow label="Typeface">
          <Select
            className="input !w-auto !py-1.5 text-sm"
            aria-label="Reading typeface"
            value={readerPrefs.font}
            onChange={(event) => {
              const next = { ...readerPrefs, font: event.target.value as ReaderFont };
              setReaderPrefs(next);
              saveReaderPrefs(next);
            }}
          >
            <option value="sans">Inter</option>
            <option value="serif">Newsreader</option>
          </Select>
        </SettingRow>
        <SettingRow label="Reading width">
          <Select
            className="input !w-auto !py-1.5 text-sm"
            aria-label="Reading width"
            value={readerWidth}
            onChange={(event) => changeReaderWidth(event.target.value as ReaderWidth)}
          >
            <option value="normal">Normal</option>
            <option value="wide">Wide</option>
          </Select>
        </SettingRow>
      </section>

      <form onSubmit={onSave} className="panel px-4 py-2 sm:px-6" aria-label="AI configuration">
        <div className="flex items-center gap-1.5 pt-3">
          <h2 className="text-ink text-base font-semibold">AI configuration</h2>
          <InfoHint label="About AI configuration">
            {status.env_key
              ? "An environment key is also present; a saved key takes precedence. "
              : ""}
            Thinking sets the reasoning effort sent when the model advertises efforts.
          </InfoHint>
        </div>
        <SettingRow label="API key">
          <span
            className={`text-sm font-medium whitespace-nowrap ${
              status.key_configured ? "text-greenink" : "text-roseink"
            }`}
          >
            {status.key_configured ? "Configured" : "Not set"}
          </span>
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => setKeyEditing((value) => !value)}
          >
            {keyEditing ? "Done" : status.key_configured ? "Change" : "Set key"}
          </button>
        </SettingRow>
        {keyEditing || !status.key_configured ? (
          <div className="border-line border-b py-3">
            <label htmlFor="api-key" className="text-muted mb-1 block text-xs font-medium">
              OpenCode Zen API key
            </label>
            <input
              id="api-key"
              type="password"
              autoComplete="off"
              className="input"
              placeholder={status.key_configured ? "Leave blank to keep the saved key" : "oc_sk_…"}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </div>
        ) : null}

        <div className="border-line grid gap-3 border-b py-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <div className="min-w-0">
            <div className="mb-1.5 flex h-7 items-center justify-between gap-2">
              <span className="text-ink text-sm font-medium">Model</span>
              <button
                type="button"
                className="btn-quiet text-xs"
                disabled={refreshingModels}
                onClick={() => void refreshModels()}
                title="Re-query the gateway model catalog"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshingModels ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                Refresh
              </button>
            </div>
            {modelOptions.length > 0 ? (
              <ModelCombobox
                value={model}
                options={modelOptions}
                onChange={setModel}
                placeholder="No model selected"
                ariaLabel="Default model"
              />
            ) : (
              <input
                id="model"
                className="input"
                placeholder={status.env_model || "Model id"}
                value={model}
                onChange={(event) => setModel(event.target.value)}
                aria-label="Default model"
              />
            )}
            {status.model_error ? (
              <p className="text-roseink mt-1.5 text-xs">
                Could not load models: {status.model_error}
              </p>
            ) : null}
          </div>
          <div className="min-w-0">
            <label
              htmlFor="thinking"
              className="text-ink mb-1.5 flex h-7 items-center text-sm font-medium"
            >
              Thinking
            </label>
            <Select
              id="thinking"
              className="input w-full !py-2 text-sm"
              value={thinking}
              onChange={(event) => setThinking(event.target.value)}
              aria-label="Thinking level"
            >
              <option value="off">Off</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="xhigh">Max</option>
            </Select>
          </div>
        </div>

        <div className="border-line space-y-3 border-b py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink text-sm font-medium">Content review</span>
            <InfoHint label="About content review">
              Reviews lessons and quiz questions, repairs specific issues, and reports unresolved
              problems.
            </InfoHint>
          </div>
          <label
            htmlFor="review-enabled"
            className="flex cursor-pointer items-center gap-2.5 text-sm"
          >
            <input
              id="review-enabled"
              type="checkbox"
              className="accent-accent h-4 w-4 shrink-0 rounded"
              checked={reviewMode !== "off"}
              onChange={(event) =>
                changeReviewMode(event.target.checked ? lastEnabledReviewMode : "off")
              }
            />
            <span className="text-ink font-medium">Review generated content</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_9rem]">
            <div className="min-w-0">
              <label
                htmlFor="review-mode"
                className="text-ink mb-1.5 flex h-7 items-center text-sm font-medium"
              >
                Mode
              </label>
              <Select
                id="review-mode"
                className="input w-full !py-2 text-sm"
                value={reviewMode}
                onChange={(event) =>
                  changeReviewMode(event.target.value as "off" | "standard" | "thorough")
                }
                aria-label="Review mode"
              >
                <option value="off">Off</option>
                <option value="standard">Standard</option>
                <option value="thorough">Thorough</option>
              </Select>
            </div>
            <div className="min-w-0">
              <span className="text-ink mb-1.5 flex h-7 items-center text-sm font-medium">
                Reviewer model
              </span>
              <ModelCombobox
                value={reviewerModel}
                options={modelOptions}
                onChange={setReviewerModel}
                placeholder="Same as build model"
                ariaLabel="Reviewer model"
                disabled={reviewMode === "off"}
              />
            </div>
            <div className="min-w-0">
              <label
                htmlFor="reviewer-thinking"
                className="text-ink mb-1.5 flex h-7 items-center text-sm font-medium"
              >
                Reviewer thinking
              </label>
              <Select
                id="reviewer-thinking"
                className="input w-full !py-2 text-sm"
                value={reviewerThinking}
                onChange={(event) => setReviewerThinking(event.target.value)}
                aria-label="Reviewer thinking"
                disabled={reviewMode === "off"}
              >
                <option value="off">Off</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Max</option>
              </Select>
            </div>
          </div>
        </div>

        <div className="py-4">
          <button type="submit" className="btn-primary !py-2" disabled={busy || !dirty}>
            {busy ? <Spinner className="h-4 w-4" /> : null}
            Save
          </button>
        </div>
      </form>

      <section className="panel px-4 py-2 sm:px-6" aria-label="Speech recognition">
        <h2 className="text-ink pt-3 text-base font-semibold">Speech recognition</h2>
        <div className="border-line flex flex-col gap-3 border-b py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <p className="text-ink text-sm font-medium">Local model</p>
            <p className="text-muted mt-0.5 text-xs leading-relaxed">
              {asrStatus && !asrStatus.installed && !asrStatus.downloading
                ? "Missing — videos without subtitles and audio uploads need this model."
                : "Parakeet TDT 0.6B v2 runs locally; nothing is downloaded automatically."}
            </p>
          </div>
          {asrStatus ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
              <span
                className={`text-sm font-medium whitespace-nowrap ${
                  asrStatus.installed
                    ? "text-greenink"
                    : asrStatus.error
                      ? "text-roseink"
                      : "text-amberink"
                }`}
              >
                {asrStatus.installed
                  ? "Installed"
                  : asrStatus.downloading
                    ? "Downloading…"
                    : asrStatus.error
                      ? "Download failed"
                      : "Not installed"}
              </span>
              {!asrStatus.installed ? (
                <button
                  type="button"
                  className="btn-primary !py-1.5 text-xs whitespace-nowrap"
                  disabled={asrStatus.downloading}
                  onClick={() => void onDownloadAsr()}
                >
                  {asrStatus.downloading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {asrStatus.downloading ? "Downloading…" : "Download"}
                </button>
              ) : null}
              <button
                type="button"
                className="btn-quiet text-xs whitespace-nowrap"
                aria-expanded={asrOpen}
                onClick={() => setAsrOpen((value) => !value)}
              >
                {asrOpen ? "Hide" : "Manage"}
              </button>
            </div>
          ) : (
            <span className="text-muted text-xs">Could not load ASR model status.</span>
          )}
        </div>
        {asrOpen && asrStatus ? (
          <div className="space-y-3 py-4 text-xs">
            <p className="text-muted break-all">
              Provider: {asrStatus.provider} · {asrStatus.model_dir}
            </p>
            {asrStatus.downloading || asrStatus.installed ? (
              <>
                <p className="text-muted tabular-nums">
                  {formatBytes(asrStatus.bytes_downloaded)} / {formatBytes(asrStatus.total_bytes)} ·{" "}
                  {asrStatus.percent}%
                  {asrStatus.downloading && formatEta(asrStatus.eta_seconds)
                    ? ` · ${formatEta(asrStatus.eta_seconds)}`
                    : ""}
                </p>
                <ProgressBar pct={asrStatus.installed ? 100 : asrStatus.percent} />
              </>
            ) : null}
            {asrStatus.error ? <p className="text-roseink">{asrStatus.error}</p> : null}
          </div>
        ) : null}
      </section>

      <section className="panel min-w-0 px-4 py-4 sm:px-6" aria-labelledby="storage-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="storage-title" className="text-ink text-base font-semibold">
            Storage
          </h2>
          <button
            type="button"
            className="btn-quiet text-xs"
            aria-label="Refresh storage"
            title="Refresh storage"
            disabled={storageLoading}
            onClick={() => void loadStorage()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${storageLoading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Refresh
          </button>
        </div>

        {storageError ? (
          <div className="mt-3 space-y-2">
            <ErrorBanner message={storageError} />
            <button
              type="button"
              className="btn-quiet text-xs"
              disabled={storageLoading}
              onClick={() => void loadStorage()}
            >
              {storageLoading ? "Loading…" : "Try again"}
            </button>
          </div>
        ) : null}

        {storageLoading && !storage ? (
          <p className="text-muted mt-3 flex items-center gap-2 text-xs">
            <Spinner className="h-3.5 w-3.5" /> Loading storage…
          </p>
        ) : null}

        {!storageLoading && !storage && !storageError ? (
          <p className="text-muted mt-3 text-xs">No storage information available.</p>
        ) : null}

        {storage ? (
          <div className="mt-3 min-w-0 space-y-4">
            <div className="bg-surface2/60 border-line rounded-lg border p-3">
              <p className="eyebrow">Data folder</p>
              <p className="text-ink mt-1 font-mono text-xs break-all select-all">
                {storage.paths.data_dir}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-quiet text-xs whitespace-nowrap"
                  onClick={() => void openStorageFolder("data")}
                >
                  <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  Open folder
                </button>
                <button
                  type="button"
                  className="btn-quiet text-xs whitespace-nowrap"
                  onClick={() => void copyPath("Data folder path", storage.paths.data_dir)}
                >
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  Copy path
                </button>
              </div>
            </div>

            <ul className="min-w-0 space-y-1.5 text-xs" aria-label="Runtime paths">
              {(
                [
                  ["Database file", storage.paths.db_path],
                  ["LLM settings file", storage.paths.llm_settings_path],
                  ["Logs folder", storage.paths.logs_dir],
                  ["Models folder", storage.paths.models_dir],
                ] as Array<[string, string]>
              ).map(([label, path]) => (
                <li
                  key={label}
                  className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                >
                  <span className="text-muted shrink-0">{label}</span>
                  <span className="flex min-w-0 flex-1 items-start gap-2 sm:justify-end">
                    <code className="text-ink2 min-w-0 flex-1 font-mono break-all select-all sm:text-right">
                      {path}
                    </code>
                    <button
                      type="button"
                      className="btn-quiet shrink-0 text-[11px] whitespace-nowrap"
                      aria-label={`Copy ${label} path`}
                      onClick={() => void copyPath(`${label} path`, path)}
                    >
                      <Copy className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      Copy
                    </button>
                  </span>
                </li>
              ))}
            </ul>

            <dl className="divide-line border-line divide-y border-t text-sm" aria-label="Storage breakdown">
              {(
                [
                  ["Database", storage.breakdown.database_bytes],
                  ["Downloaded media", storage.breakdown.media_bytes],
                  ["Speech recognition models", storage.breakdown.models_bytes],
                  ["Generated artifacts", storage.breakdown.artifacts_bytes],
                  ["Logs", storage.breakdown.logs_bytes],
                ] as Array<[string, number]>
              ).map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-muted min-w-0">{label}</dt>
                  <dd className="text-ink shrink-0 tabular-nums">{formatBytes(value)}</dd>
                </div>
              ))}
              <div className="flex items-center justify-between gap-3 py-2 font-medium">
                <dt className="text-ink">Total</dt>
                <dd className="text-ink shrink-0 tabular-nums">
                  {formatBytes(storage.breakdown.total_bytes)}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/"
                className="btn-quiet text-xs whitespace-nowrap"
                title="Open Library to export a course backup"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Export backup
              </Link>
              <button
                type="button"
                className="btn-quiet text-xs whitespace-nowrap"
                onClick={() => setManageOpen(true)}
              >
                <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Manage storage
              </button>
            </div>
            <p className="text-muted text-xs leading-relaxed">
              Backups are per course: open Library, choose a course menu, then Export → JSON
              backup.
            </p>

            <p className="text-muted border-line border-t pt-3 text-xs leading-relaxed">
              Courses, notes, progress, settings, and media stay on this machine. When you generate
              content or use AI actions, the relevant transcripts, notes, questions, and prompts are
              sent to your configured OpenCode Zen gateway. Local speech recognition and OCR run
              on this machine.
            </p>
          </div>
        ) : null}
      </section>

      {manageOpen && storage ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setManageOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="manage-storage-title"
            className="border-line bg-surface max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-xl border p-4 shadow-xl sm:rounded-xl sm:p-6"
          >
            <div className="border-line flex items-start justify-between gap-3 border-b pb-3">
              <div className="min-w-0">
                <h2 id="manage-storage-title" className="text-ink text-base font-semibold">
                  Manage storage
                </h2>
                <p className="text-muted mt-1 text-xs">
                  Total on disk: {formatBytes(storage.breakdown.total_bytes)}
                </p>
              </div>
              <button
                type="button"
                className="btn-quiet shrink-0 text-xs"
                aria-label="Close"
                title="Close"
                onClick={() => setManageOpen(false)}
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>

            <div className="bg-surface2/60 border-line mt-3 rounded-lg border p-3 text-xs leading-relaxed">
              <p className="text-ink2 flex items-center gap-1.5 font-medium">
                <Check className="text-greenink h-3.5 w-3.5" aria-hidden="true" />
                Personal data stays unless you delete a course
              </p>
              <p className="text-muted mt-1">
                Courses, notes, quiz progress, bookmarks, highlights, flashcards, and settings are
                stored in the database. The cleanups below only remove regenerable files.
              </p>
            </div>

            <h3 className="text-ink mt-4 text-sm font-semibold">Course storage</h3>
            {storage.courses.length === 0 ? (
              <p className="text-muted mt-2 text-xs">No course files recorded yet.</p>
            ) : (
              <ul className="divide-line border-line mt-1 divide-y border-b" aria-label="Course storage">
                {storage.courses.map((course) => (
                  <li
                    key={course.course_id}
                    className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-ink text-sm font-medium break-words">{course.title}</p>
                      <p className="text-muted mt-0.5 text-xs tabular-nums">
                        Storage: {formatBytes(course.bytes)} · Media: {formatBytes(course.media_bytes)}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-quiet shrink-0 text-xs whitespace-nowrap"
                      aria-label={`Open folder for ${course.title}`}
                      onClick={() => void openStorageFolder("course", course.course_id)}
                    >
                      <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                      Open folder
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <h3 className="text-ink mt-4 text-sm font-semibold">Clean up regenerable files</h3>
            <ul className="divide-line border-line mt-1 divide-y border-b" aria-label="Cleanup actions">
              <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="text-ink text-sm font-medium">Logs</p>
                  <p className="text-muted mt-0.5 text-xs leading-relaxed">
                    Application log files only. Safe to remove; new logs are written as the app
                    runs. Course data and settings are not touched.
                  </p>
                </div>
                <ConfirmButton
                  label="Clear logs"
                  confirmLabel="Confirm: clear logs"
                  className="btn-danger-ghost shrink-0 text-xs whitespace-nowrap"
                  onConfirm={() => runCleanup("logs")}
                />
              </li>
              <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="text-ink text-sm font-medium">Generated artifacts</p>
                  <p className="text-muted mt-0.5 text-xs leading-relaxed">
                    Regenerable processing caches (transcripts, OCR text, and extracted material).
                    Courses, notes, quiz progress, bookmarks, highlights, flashcards, and settings
                    are not touched.
                  </p>
                </div>
                <ConfirmButton
                  label="Clear artifacts"
                  confirmLabel="Confirm: clear artifacts"
                  className="btn-danger-ghost shrink-0 text-xs whitespace-nowrap"
                  onConfirm={() => runCleanup("artifacts")}
                />
              </li>
            </ul>
          </div>
        </div>
      ) : null}

      <section className="panel px-4 py-4 sm:px-6" aria-labelledby="system-title">
        <h2 id="system-title" className="text-ink text-base font-semibold">
          System
        </h2>
        <div className="mt-3 space-y-2">
          <div
            id="dependencies-section"
            className="border-line border-b pb-3"
            aria-labelledby="dependencies-title"
          >
            <div className="flex items-baseline justify-between gap-2">
              <h3 id="dependencies-title" className="text-ink text-sm font-semibold">
                Dependencies
              </h3>
              <span className="text-muted text-xs">Optional tools</span>
            </div>
            <div className="mt-1.5">
              <SetupCard embedded />
            </div>
          </div>
          <AnimatedDetails
            className="border-line border-b pb-2"
            summaryClassName="text-muted hover:text-ink inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium"
            summary="Diagnostics"
          >
            <div className="text-muted mt-2 space-y-1.5 text-xs leading-relaxed">
              <p>
                AI configuration: {status.configured ? "configured" : "not configured"} · API key:{" "}
                {status.key_configured
                  ? "saved"
                  : status.env_key
                    ? "environment"
                    : "not set"}{" "}
                · Model: {initialModel || status.env_model || "not set"} · Thinking:{" "}
                {initialThinking}
              </p>
              <p>
                Environment key: {status.env_key ? "present" : "not set"} · Environment model:{" "}
                {status.env_model || "not set"}.
              </p>
              {storage ? (
                <p className="break-all">
                  Runtime paths: data {storage.paths.data_dir} · database {storage.paths.db_path} ·
                  logs {storage.paths.logs_dir} · models {storage.paths.models_dir}
                </p>
              ) : (
                <p>Runtime paths load with Storage.</p>
              )}
            </div>
          </AnimatedDetails>
        </div>
      </section>
    </div>
  );
}
