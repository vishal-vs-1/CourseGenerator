/* Settings page: a calm single-screen layout with Model & API, Speech
 * recognition, Reading, and System sections. Healthy dependencies and storage
 * paths stay collapsed; missing dependencies remain prominent. Save stays
 * disabled until a model/API-key/thinking value actually changes, and the
 * privacy note accurately distinguishes local storage from external LLM calls. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  BarChart3,
  Clock,
  Cpu,
  Download,
  KeyRound,
  Layers,
  RefreshCw,
  RotateCcw,
} from "lucide-react";

import { api } from "../api";
import { ModelCombobox } from "../components/ModelCombobox";
import type { ModelOption } from "../components/ModelCombobox";
import { loadReaderPrefs, saveReaderPrefs } from "../components/ReaderControls";
import type { ReaderFont, ReaderSize } from "../components/ReaderControls";
import { SetupCard } from "../components/SetupCard";
import { useToast } from "../components/ToastProvider";
import {
  CollapsibleSection,
  ErrorBanner,
  ProgressBar,
  SettingRow,
  Spinner,
} from "../components/ui";
import type { AsrModelStatus, SettingsStatus, UsageSummary } from "../types";

/** Format a token or build count with thousands separators. */
function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return Math.round(value).toLocaleString("en-US");
}

/** Format a build duration in seconds as "1m 30s" (or "—" when unknown). */
function formatBuildDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (rest > 0 || parts.length === 0) parts.push(`${rest}s`);
  return parts.join(" ");
}

/** Format a byte count compactly. */
function formatBytes(value: number): string {
  if (!value || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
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
  const [asrStatus, setAsrStatus] = useState<AsrModelStatus | null>(null);
  const [asrOpen, setAsrOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pushToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageRequested = useRef(false);
  const [readerPrefs, setReaderPrefs] = useState(loadReaderPrefs);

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

  async function refreshModels() {
    setRefreshingModels(true);
    setError(null);
    try {
      const payload = await api.refreshModels();
      setStatus(payload);
      // Keep the current selection only if the refreshed catalog still lists it;
      // compute outside the state updater so no side effects run inside it.
      const kept = model && (payload.models.length === 0 || payload.models.includes(model)) ? model : "";
      setModel(kept);
      setInitialModel(kept);
      setThinking(payload.thinking_mode ?? "off");
      setInitialThinking(payload.thinking_mode ?? "off");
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

  async function loadUsage() {
    setUsageLoading(true);
    setUsageError(null);
    try {
      setUsage(await api.usageSummary());
    } catch (err) {
      setUsageError(err instanceof Error ? err.message : String(err));
    } finally {
      setUsageLoading(false);
    }
  }

  function onToggleUsage(open: boolean) {
    setUsageOpen(open);
    if (open && !usageRequested.current) {
      usageRequested.current = true;
      void loadUsage();
    }
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = await api.saveSettings(apiKey, model, thinking);
      setStatus(payload);
      const saved = payload.stored_model ?? payload.env_model ?? "";
      const nextModel =
        saved && (payload.models.length === 0 || payload.models.includes(saved)) ? saved : "";
      const nextThinking = payload.thinking_mode ?? thinking;
      setModel(nextModel);
      setInitialModel(nextModel);
      setThinking(nextThinking);
      setInitialThinking(nextThinking);
      setApiKey("");
      setKeyEditing(false);
      pushToast({ message: "Settings saved. New output uses the updated key/model.", tone: "success" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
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

  const dirty = Boolean(apiKey) || model !== initialModel || thinking !== initialThinking;
  const totalTokens = usage
    ? usage.by_model.reduce((sum, row) => sum + (row.total_tokens || 0), 0)
    : 0;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header>
        <h1 className="text-ink text-3xl font-semibold tracking-tight">Settings</h1>
      </header>

      {!status.configured ? (
        <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
          <strong className="font-semibold">Connect an AI model to build courses.</strong> Save
          your API key and pick a model below.
        </div>
      ) : null}
      <ErrorBanner message={error} />

      <form onSubmit={onSave} className="panel px-5 py-2 sm:px-6" aria-label="Model & API">
        <h2 className="text-ink pt-3 text-base font-semibold">Model &amp; API</h2>
        <SettingRow
          label="API key"
          hint={
            status.env_key
              ? "An environment key is also present; a saved key takes precedence."
              : undefined
          }
        >
          <span className={`text-sm font-medium ${status.key_configured ? "text-greenink" : "text-roseink"}`}>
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

        <div className="border-line border-b py-3">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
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
            <p className="text-roseink mt-1.5 text-xs">Could not load models: {status.model_error}</p>
          ) : null}
        </div>

        <SettingRow label="Thinking" hint="Reasoning effort sent when the model advertises efforts.">
          <select
            id="thinking"
            className="input !w-auto !py-1.5 text-sm"
            value={thinking}
            onChange={(event) => setThinking(event.target.value)}
            aria-label="Thinking level"
          >
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="xhigh">Max</option>
          </select>
        </SettingRow>

        <div className="flex flex-wrap items-center gap-3 py-4">
          <button type="submit" className="btn-primary !py-2" disabled={busy || !dirty}>
            {busy ? <Spinner className="h-4 w-4" /> : null}
            Save
          </button>
          <p className="text-muted max-w-md text-xs leading-relaxed">
            Clearing the model removes the saved default. Cached explanations reset only when the
            key or model changes.
          </p>
        </div>
      </form>

      <section className="panel px-5 py-2 sm:px-6" aria-label="Speech recognition">
        <h2 className="text-ink pt-3 text-base font-semibold">Speech recognition</h2>
        <SettingRow
          label="Local model"
          hint={
            asrStatus && !asrStatus.installed && !asrStatus.downloading
              ? "Missing — videos without subtitles and audio uploads need this model."
              : "Parakeet TDT 0.6B v2 runs locally; nothing is downloaded automatically."
          }
        >
          {asrStatus ? (
            <>
              <span
                className={`text-sm font-medium ${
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
                  className="btn-primary !py-1.5 text-xs"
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
                className="btn-quiet text-xs"
                aria-expanded={asrOpen}
                onClick={() => setAsrOpen((value) => !value)}
              >
                {asrOpen ? "Hide" : "Manage"}
              </button>
            </>
          ) : (
            <span className="text-muted text-xs">Could not load ASR model status.</span>
          )}
        </SettingRow>
        {asrOpen && asrStatus ? (
          <div className="border-line space-y-3 border-t py-4 text-xs">
            <p className="text-muted">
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

      <section className="panel px-5 py-2 sm:px-6" aria-label="Reading">
        <h2 className="text-ink pt-3 text-base font-semibold">Reading</h2>
        <SettingRow label="Font">
          <select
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
          </select>
        </SettingRow>
        <SettingRow label="Text size">
          <select
            className="input !w-auto !py-1.5 text-sm"
            aria-label="Reading text size"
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
          </select>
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
      </section>

      <section className="panel px-5 py-4 sm:px-6" aria-labelledby="system-title">
        <h2 id="system-title" className="text-ink text-base font-semibold">
          System
        </h2>
        <div className="mt-3 space-y-2">
          <div id="dependencies-section" className="border-line border-b pb-3" aria-labelledby="dependencies-title">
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
          <CollapsibleSection title="Storage">
            <div className="text-muted space-y-2 text-xs leading-relaxed">
              <p>
                Courses, notes, progress, and settings stay on this machine in{" "}
                <code className="text-ink2">data/course.db</code> and{" "}
                <code className="text-ink2">data/llm_settings.json</code> (gitignored). Downloaded
                media, PDFs, and uploads live under <code className="text-ink2">data/</code>; logs
                under <code className="text-ink2">data/logs/</code>.
              </p>
              <p className="text-ink2">
                External processing: transcripts, notes, questions, and text you ask about are sent
                to your configured OpenCode Zen gateway when you generate content or use AI
                actions. Local ASR/OCR stay on this machine.
              </p>
            </div>
          </CollapsibleSection>
          <CollapsibleSection
            title="Usage"
            summary={usage ? `${formatTokens(totalTokens)} tokens` : undefined}
            open={usageOpen}
            onToggle={onToggleUsage}
          >
            <div className="space-y-3 pb-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">Tokens used by builds and AI tasks.</span>
                <button
                  type="button"
                  className="btn-quiet text-xs"
                  disabled={usageLoading}
                  onClick={() => void loadUsage()}
                  title="Refresh usage"
                >
                  {usageLoading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <RefreshCw
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  Refresh
                </button>
              </div>
              {usageError ? (
                <div className="space-y-2">
                  <ErrorBanner message={usageError} />
                  <button
                    type="button"
                    className="btn-quiet text-xs"
                    disabled={usageLoading}
                    onClick={() => void loadUsage()}
                  >
                    {usageLoading ? "Loading…" : "Try again"}
                  </button>
                </div>
              ) : null}
              {usageLoading && !usage ? (
                <p className="text-muted flex items-center gap-2 py-2">
                  <Spinner className="h-3.5 w-3.5" /> Loading usage…
                </p>
              ) : null}
              {!usage && !usageLoading && !usageError ? (
                <p className="text-muted py-2">No usage data yet.</p>
              ) : null}
              {usage ? (
                <>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="bg-surface2/60 rounded-lg p-3">
                      <div className="text-muted flex items-center gap-1">
                        <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" /> Total tokens
                      </div>
                      <p className="text-ink mt-1 text-lg font-semibold tabular-nums">
                        {formatTokens(totalTokens)}
                      </p>
                    </div>
                    <div className="bg-surface2/60 rounded-lg p-3">
                      <div className="text-muted flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Avg. build
                      </div>
                      <p className="text-ink mt-1 text-lg font-semibold tabular-nums">
                        {formatBuildDuration(usage.avg_build_seconds)}
                      </p>
                    </div>
                    <div className="bg-surface2/60 rounded-lg p-3">
                      <div className="text-muted flex items-center gap-1">
                        <Layers className="h-3.5 w-3.5" aria-hidden="true" /> Builds
                      </div>
                      <p className="text-ink mt-1 text-lg font-semibold tabular-nums">
                        {formatTokens(usage.runs_counted)}
                      </p>
                    </div>
                  </div>
                  {usage.by_model.map((row) => (
                    <div key={row.model} className="border-line flex items-center justify-between gap-2 border-b py-2 last:border-b-0">
                      <span className="text-ink2 flex items-center gap-1.5 font-mono break-all">
                        <Cpu className="text-muted h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {row.model}
                      </span>
                      <span className="text-ink shrink-0 tabular-nums">
                        {formatTokens(row.total_tokens)} tokens
                      </span>
                    </div>
                  ))}
                  {usage.by_model_task.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <caption className="text-muted pb-1 text-left font-medium">
                          Usage by model and task
                        </caption>
                        <thead>
                          <tr className="text-muted border-line border-b">
                            <th scope="col" className="py-1.5 pr-2 font-medium">
                              Model
                            </th>
                            <th scope="col" className="py-1.5 pr-2 font-medium">
                              Task
                            </th>
                            <th scope="col" className="py-1.5 text-right font-medium">
                              Total tokens
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-line divide-y">
                          {usage.by_model_task.map((row) => (
                            <tr key={`${row.model}:${row.task}`}>
                              <td className="text-ink2 py-1.5 pr-2 font-mono break-all">
                                {row.model}
                              </td>
                              <td className="text-ink2 py-1.5 pr-2">{row.task}</td>
                              <td className="text-ink py-1.5 text-right tabular-nums">
                                {formatTokens(row.total_tokens)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  {usage.runs_counted === 0 ? (
                    <p className="text-muted">No builds recorded yet.</p>
                  ) : null}
                </>
              ) : null}
            </div>
          </CollapsibleSection>
          <details className="border-line border-t pt-2">
            <summary className="text-muted hover:text-ink cursor-pointer text-xs font-medium">
              <span className="inline-flex items-center gap-1">
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Advanced
              </span>
            </summary>
            <div className="text-muted mt-2 space-y-2 text-xs leading-relaxed">
              <p>
                Environment key fallback: {status.env_key ? "present" : "not set"}. Environment
                model: {status.env_model || "not set"}.
              </p>
            </div>
          </details>
        </div>
      </section>
    </div>
  );
}
