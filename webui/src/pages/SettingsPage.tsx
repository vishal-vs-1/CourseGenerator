/* Global Settings: tabbed Gateway & Models / Speech-to-Text / Defaults & Data / Usage.
 * Keeps the saved-model contract: no model is auto-substituted when obsolete,
 * explicit empty selection clears, omitted values keep server-side defaults.
 * Usage telemetry is fetched lazily the first time its tab is opened. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  Activity,
  BarChart3,
  Braces,
  Clock,
  Cpu,
  Database,
  Download,
  KeyRound,
  Layers,
  Mic,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

import { api } from "../api";
import { ModelCombobox } from "../components/ModelCombobox";
import type { ModelOption } from "../components/ModelCombobox";
import { SlidingPill } from "../components/motion";
import type { SegmentedOption } from "../components/motion";
import { useToast } from "../components/ToastProvider";
import { ErrorBanner, ProgressBar, Spinner } from "../components/ui";
import type { AsrModelStatus, SettingsStatus, UsageSummary } from "../types";

type SettingsTab = "gateway" | "stt" | "data" | "usage";

/* Settings tabs with their icons; labels stay stable for deep links and tests. */
const TABS: Array<{ key: SettingsTab; label: string; icon: typeof KeyRound }> = [
  { key: "gateway", label: "Gateway & Models", icon: KeyRound },
  { key: "stt", label: "Speech-to-Text", icon: Mic },
  { key: "data", label: "Defaults & Data", icon: Database },
  { key: "usage", label: "Usage", icon: BarChart3 },
];

/* SlidingPill option list: full labels plus icons, matching TABS keys 1:1. */
const TAB_OPTIONS: Array<SegmentedOption<SettingsTab>> = TABS.map(
  ({ key, label, icon: Icon }) => ({
    value: key,
    title: label,
    label: (
      <>
        <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        {label}
      </>
    ),
  }),
);

/** Narrow an arbitrary `?tab=` query value to a known Settings tab. */
function parseSettingsTab(value: string | null): SettingsTab | null {
  return TABS.some((entry) => entry.key === value) ? (value as SettingsTab) : null;
}

/** Format a token or build count with thousands separators (1234567 -> "1,234,567"). */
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

function formatEta(seconds: number | null): string | null {
  if (seconds == null || seconds < 0) return null;
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))}s left`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `~${minutes}m ${rem}s left`;
}

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL is the source of truth for the active tab so refresh and deep
  // links (for example /settings?tab=stt) reopen the same section.
  const tab: SettingsTab = parseSettingsTab(searchParams.get("tab")) ?? "gateway";
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState("off");
  const [asrStatus, setAsrStatus] = useState<AsrModelStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pushToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const usageRequested = useRef(false);

  function selectTab(next: SettingsTab) {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        // Keep the URL clean for the default tab; other tabs stay deep-linkable.
        if (next === "gateway") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true },
    );
  }

  useEffect(() => {
    api
      .getFreshSettings()
      .then((payload) => {
        setStatus(payload);
        const saved = payload.stored_model ?? payload.env_model ?? "";
        const listed = payload.models.length === 0 || payload.models.includes(saved);
        // Never auto-select a replacement: an obsolete saved model leaves the
        // field at "No model selected" until the user picks explicitly.
        setModel(listed ? saved : "");
        setThinking(payload.thinking_mode ?? "off");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    api
      .asrModelStatus()
      .then(setAsrStatus)
      .catch(() => setAsrStatus(null));
  }, []);

  async function refreshModels() {
    setRefreshingModels(true);
    setError(null);
    try {
      const payload = await api.refreshModels();
      setStatus(payload);
      // Keep a still-listed selection; clear a vanished one instead of
      // substituting another model behind the user's back.
      setModel((prev) =>
        prev && (payload.models.length === 0 || payload.models.includes(prev)) ? prev : "",
      );
      setThinking(payload.thinking_mode ?? "off");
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

  /* Fetch persisted usage telemetry; used by the Refresh button and retry. */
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

  // Fetch usage lazily the first time its tab opens; later visits reuse the
  // snapshot until the user explicitly refreshes. The ref guard keeps
  // StrictMode's double-invoked effect from firing two requests.
  useEffect(() => {
    if (tab !== "usage" || usageRequested.current) return;
    usageRequested.current = true;
    void loadUsage();
  }, [tab]);

  async function onSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = await api.saveSettings(apiKey, model, thinking);
      setStatus(payload);
      const saved = payload.stored_model ?? payload.env_model ?? "";
      setModel(
        saved && (payload.models.length === 0 || payload.models.includes(saved)) ? saved : "",
      );
      setThinking(payload.thinking_mode ?? thinking);
      setApiKey("");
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
      if (model && !options.some((option) => option.id === model)) {
        options.push({ id: model });
      }
      return options;
    }
    const ids = status.models.length > 0 ? status.models : [];
    const values = [
      ...ids,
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

  // Show "No model selected" when the saved default left the catalog; never
  // present an obsolete id as active or substitute another model silently.
  const storedCandidate = status.stored_model ?? status.env_model ?? "";
  const savedModel =
    storedCandidate &&
    (status.models.length === 0 || status.models.includes(storedCandidate))
      ? storedCandidate
      : "";

  const totalTokens = usage
    ? usage.by_model.reduce((sum, row) => sum + (row.total_tokens || 0), 0)
    : 0;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-ink text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted mt-1.5 text-sm">
          Gateway key and model, speech-to-text, local defaults, and usage telemetry.
        </p>
      </header>

      {/* Shared sliding-pill tab bar; flex-wrap + max-w-full keeps all four
          full labels readable on 375px viewports without horizontal overflow. */}
      <SlidingPill<SettingsTab>
        options={TAB_OPTIONS}
        value={tab}
        onChange={selectTab}
        ariaLabel="Settings sections"
        className="max-w-full flex-wrap"
      />

      {!status.configured && tab === "gateway" ? (
        <div className="border-amberline bg-amberbg text-amberink rounded-lg border px-4 py-3 text-sm">
          <strong className="font-semibold">No gateway model configured.</strong> Builds and
          explanations stay disabled until you save a key and model below; nothing is fabricated
          offline.
        </div>
      ) : null}

      <ErrorBanner message={error} />

      {tab === "gateway" ? (
        <>
          <div className="panel divide-line divide-y">
            {[
              {
                label: "API key",
                value: status.key_configured ? "Configured" : "Not set",
                tone: status.key_configured ? "text-greenink" : "text-roseink",
                title: "",
              },
              {
                label: "Saved model",
                value: savedModel || "No model selected",
                tone: savedModel ? "text-ink" : "text-muted",
                title: savedModel,
              },
              {
                label: "Environment key",
                value: status.env_key ? "Present" : "Not set",
                tone: "text-ink",
                title: "",
              },
            ].map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
              >
                <span className="text-muted">{row.label}</span>
                <span className={`truncate font-medium ${row.tone}`} title={row.title}>
                  {row.value}
                </span>
              </div>
            ))}
          </div>

          <form onSubmit={onSave} className="panel space-y-6 p-6">
            <div>
              <label htmlFor="api-key" className="text-ink mb-2 block text-sm font-medium">
                Gateway API key
              </label>
              <input
                id="api-key"
                type="password"
                autoComplete="off"
                className="input"
                placeholder={status.key_configured ? "Configured — leave blank to keep" : "oc_sk_…"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
              <p className="text-faint mt-1.5 text-xs">
                Stored locally in <code className="text-ink2">data/llm_settings.json</code>{" "}
                (gitignored), never rendered back.
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2">
                <label htmlFor="model" className="text-ink text-sm font-medium">
                  Model
                </label>
                <button
                  type="button"
                  className="btn-quiet ml-auto text-xs"
                  disabled={refreshingModels}
                  onClick={() => void refreshModels()}
                  title="Re-query the gateway model catalog"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshingModels ? "animate-spin" : ""}`}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  Refresh list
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
                  onChange={(e) => setModel(e.target.value)}
                />
              )}
              <p className="text-faint mt-1.5 text-xs">
                Search by model id or name; badges show reasoning, vision, context window, and
                free models. The list refreshes from the gateway when you open the app or this
                page.
              </p>
              {status.model_error ? (
                <p className="text-roseink mt-1.5 text-xs">
                  Could not load models: {status.model_error}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="thinking" className="text-ink mb-2 block text-sm font-medium">
                Thinking level
              </label>
              <select
                id="thinking"
                className="input"
                value={thinking}
                onChange={(e) => setThinking(e.target.value)}
              >
                <option value="off">Off</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">XHigh (max)</option>
              </select>
              <p className="text-faint mt-1.5 text-xs">
                Sent as reasoning effort when the selected model advertises efforts in the gateway
                catalog; mapped onto each model's own levels.
              </p>
            </div>

            <div className="border-line flex flex-wrap items-center gap-3 border-t pt-5">
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? <Spinner className="h-4 w-4" /> : null}
                Save settings
              </button>
              <p className="text-faint max-w-sm text-xs leading-relaxed">
                Blank API key/thinking keep their saved values; choosing “No model selected”
                clears the saved default. Cached explanations clear only when the key or model
                changes.
              </p>
            </div>
          </form>
        </>
      ) : null}

      {tab === "stt" ? (
        <section className="panel space-y-4 p-6">
          <div>
            <p className="eyebrow">Speech-to-Text</p>
            <h2 className="text-ink mt-1 text-base font-semibold">
              Local Parakeet TDT 0.6B v2
            </h2>
            <p className="text-muted mt-1 text-xs leading-relaxed">
              FP32 ONNX export (~2.4 GB) running locally through sherpa-onnx — no API quota.
              Videos without subtitles and audio uploads use this model; nothing is downloaded
              automatically.
            </p>
          </div>
          {asrStatus ? (
            <div className="border-line bg-surface2/50 space-y-3 rounded-lg border p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ink font-medium">
                  {asrStatus.installed
                    ? "Model installed"
                    : asrStatus.downloading
                      ? "Downloading model…"
                      : asrStatus.error
                        ? "Download failed"
                        : "Model not downloaded"}
                </span>
                <span className="text-muted text-xs tabular-nums">
                  {formatBytes(asrStatus.bytes_downloaded)}
                  {asrStatus.total_bytes > 0
                    ? ` / ${formatBytes(asrStatus.total_bytes)}`
                    : ""}{" "}
                  · {asrStatus.percent}%
                  {asrStatus.downloading && formatEta(asrStatus.eta_seconds)
                    ? ` · ${formatEta(asrStatus.eta_seconds)}`
                    : ""}
                </span>
              </div>
              <ProgressBar pct={asrStatus.installed ? 100 : asrStatus.percent} />
              {asrStatus.error ? (
                <p className="text-roseink text-xs">{asrStatus.error}</p>
              ) : !asrStatus.installed && !asrStatus.downloading ? (
                <p className="text-muted text-xs leading-relaxed">
                  Videos without subtitles and uploaded audio cannot be transcribed until the
                  model is present.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-primary !py-2 text-xs"
                  disabled={asrStatus.installed || asrStatus.downloading}
                  onClick={() => void onDownloadAsr()}
                >
                  {asrStatus.downloading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                  {asrStatus.downloading ? "Downloading…" : "Download ASR model"}
                </button>
                <span className="text-faint text-xs">
                  Provider: {asrStatus.provider} · {asrStatus.model_dir}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-muted text-xs">Could not load ASR model status.</p>
          )}
        </section>
      ) : null}

      {tab === "data" ? (
        <div className="space-y-4">
          <section className="panel p-6">
            <p className="eyebrow">Reader preferences</p>
            <h2 className="text-ink mt-1 text-base font-semibold">Reading comfort</h2>
            <p className="text-muted mt-1 text-xs leading-relaxed">
              Font size and serif/sans choices are stored locally in this browser
              (<code className="text-ink2">cg-reader-prefs</code>).
            </p>
            <button
              type="button"
              className="btn-ghost mt-3 !px-3 !py-1.5 text-xs"
              onClick={() => {
                window.localStorage.removeItem("cg-reader-prefs");
                pushToast({ message: "Reader preferences reset to defaults.", tone: "success" });
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Reset reader preferences
            </button>
          </section>
          <section className="panel p-6">
            <p className="eyebrow">Storage &amp; data</p>
            <h2 className="text-ink mt-1 text-base font-semibold">Where your data lives</h2>
            <ul className="text-muted mt-3 space-y-1.5 text-xs leading-relaxed">
              <li>
                <span className="text-ink2 font-medium">Database:</span>{" "}
                <code>data/course.db</code> (SQLite source of truth)
              </li>
              <li>
                <span className="text-ink2 font-medium">Gateway settings:</span>{" "}
                <code>data/llm_settings.json</code> (gitignored)
              </li>
              <li>
                <span className="text-ink2 font-medium">Downloaded media / PDFs:</span>{" "}
                <code>data/&lt;source_id&gt;/</code>; uploads under{" "}
                <code>data/uploads/</code>
              </li>
              <li>
                <span className="text-ink2 font-medium">Session logs:</span>{" "}
                <code>data/logs/</code> (opt-in debug logging)
              </li>
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link to="/" className="btn-ghost !px-3.5 !py-2 text-xs">
                Open courses &amp; backup
              </Link>
            </div>
          </section>
        </div>
      ) : null}

      {tab === "usage" ? (
        <div className="space-y-4">
          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="eyebrow">Usage</p>
                <h2 className="text-ink mt-1 text-base font-semibold">
                  Token usage &amp; build duration
                </h2>
                <p className="text-muted mt-1 text-xs leading-relaxed">
                  Aggregated from build runs saved on this machine. Only recorded token counts
                  and runtimes are shown — no estimated prices.
                </p>
              </div>
              <button
                type="button"
                className="btn-ghost shrink-0 !px-3 !py-1.5 text-xs"
                disabled={usageLoading}
                onClick={() => void loadUsage()}
                title="Reload usage telemetry"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${usageLoading ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                {usageLoading ? (usage ? "Refreshing…" : "Loading…") : "Refresh"}
              </button>
            </div>

            {usageError ? (
              <div className="mt-4 space-y-3">
                <ErrorBanner message={usageError} />
                {!usage && !usageLoading ? (
                  <button
                    type="button"
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                    onClick={() => void loadUsage()}
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            ) : null}

            {!usage && !usageError ? (
              <div className="text-muted mt-4 flex items-center gap-3 text-sm" role="status">
                <Spinner className="h-4 w-4" /> Loading usage…
              </div>
            ) : null}

            {usage ? (
              <div className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="border-line bg-surface2/50 rounded-lg border p-4">
                    <div className="text-muted flex items-center gap-1.5 text-xs font-medium">
                      <Activity
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      Total tokens
                    </div>
                    <p className="text-ink mt-1.5 text-xl font-semibold tabular-nums">
                      {formatTokens(totalTokens)}
                    </p>
                    <p className="text-faint mt-0.5 text-[11px]">
                      Prompt and completion combined
                    </p>
                  </div>
                  <div className="border-line bg-surface2/50 rounded-lg border p-4">
                    <div className="text-muted flex items-center gap-1.5 text-xs font-medium">
                      <Clock
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      Avg. build duration
                    </div>
                    <p className="text-ink mt-1.5 text-xl font-semibold tabular-nums">
                      {formatBuildDuration(usage.avg_build_seconds)}
                    </p>
                    <p className="text-faint mt-0.5 text-[11px]">Across completed builds</p>
                  </div>
                  <div className="border-line bg-surface2/50 rounded-lg border p-4">
                    <div className="text-muted flex items-center gap-1.5 text-xs font-medium">
                      <Layers
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      Builds counted
                    </div>
                    <p className="text-ink mt-1.5 text-xl font-semibold tabular-nums">
                      {formatTokens(usage.runs_counted)}
                    </p>
                    <p className="text-faint mt-0.5 text-[11px]">Saved build runs</p>
                  </div>
                </div>

                {usage.runs_counted === 0 ? (
                  <div className="border-line bg-surface rounded-xl border border-dashed px-6 py-8 text-center">
                    <BarChart3
                      className="text-faint mx-auto h-6 w-6"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <p className="text-ink mt-2 text-sm font-semibold">No builds recorded yet</p>
                    <p className="text-muted mx-auto mt-1 max-w-md text-xs leading-relaxed">
                      Token usage and build duration will appear here after your next build
                      finishes.
                    </p>
                  </div>
                ) : usage.by_model.length === 0 ? (
                  <p className="text-muted text-xs leading-relaxed">
                    No token usage has been recorded for these builds yet.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          {usage && usage.by_model.length > 0 ? (
            <section className="panel overflow-hidden">
              <div className="flex items-center gap-2 px-5 pt-4 pb-3">
                <Cpu
                  className="text-muted h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <h3 className="text-ink text-sm font-semibold">By model</h3>
              </div>
              <div className="divide-line divide-y border-t border-line">
                {usage.by_model.map((row) => (
                  <div key={row.model} className="px-5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="text-ink font-mono text-xs break-all">{row.model}</span>
                      <span className="text-ink shrink-0 text-sm font-semibold tabular-nums">
                        {formatTokens(row.total_tokens)}{" "}
                        <span className="text-muted text-xs font-normal">total</span>
                      </span>
                    </div>
                    <div className="text-muted mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                      <span>
                        Prompt:{" "}
                        <span className="text-ink2 font-medium tabular-nums">
                          {formatTokens(row.prompt_tokens)}
                        </span>
                      </span>
                      <span>
                        Completion:{" "}
                        <span className="text-ink2 font-medium tabular-nums">
                          {formatTokens(row.completion_tokens)}
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {usage && usage.by_model_task.length > 0 ? (
            <section className="panel overflow-hidden">
              <div className="flex items-center gap-2 px-5 pt-4 pb-3">
                <Braces
                  className="text-muted h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <h3 className="text-ink text-sm font-semibold">By task</h3>
              </div>
              <div className="divide-line divide-y border-t border-line">
                {usage.by_model_task.map((row) => (
                  <div key={`${row.model}::${row.task}`} className="px-5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="chip tint-indigo !px-2 !py-0.5 !text-[10px]">
                          {row.task}
                        </span>
                        <span className="text-muted font-mono text-[11px] break-all">
                          {row.model}
                        </span>
                      </div>
                      <span className="text-ink shrink-0 text-sm font-semibold tabular-nums">
                        {formatTokens(row.total_tokens)}{" "}
                        <span className="text-muted text-xs font-normal">total</span>
                      </span>
                    </div>
                    <div className="text-muted mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                      <span>
                        Prompt:{" "}
                        <span className="text-ink2 font-medium tabular-nums">
                          {formatTokens(row.prompt_tokens)}
                        </span>
                      </span>
                      <span>
                        Completion:{" "}
                        <span className="text-ink2 font-medium tabular-nums">
                          {formatTokens(row.completion_tokens)}
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
