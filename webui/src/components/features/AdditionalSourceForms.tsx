/* Additional material forms for audio files, Markdown/plain-text uploads, and
 * public web-article URLs (P4-07 UI).
 *
 * Responsibilities:
 * - Render tabs for audio upload, text upload, and web-article URL entry.
 * - Validate file types before upload and disable submissions while a request
 *   is in flight.
 * - Reset the chosen input on success, call `onAdded` so the course reloads,
 *   surface backend errors inline, and emit optional toasts.
 *
 * Boundaries:
 * - No course detail fetching or routing; the owning page passes `onAdded` and
 *   `onToast`. File selection state is local and never persisted. */

import { useId, useRef, useState } from "react";
import type { DragEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { FileText, Globe, Link2, Loader2, Music, Upload } from "lucide-react";

import { api } from "../../api";

/** Tab keys for the three additional source forms. */
export type AdditionalSourceTab = "audio" | "text" | "article";

/** Props for {@link AdditionalSourceForms}. */
export interface AdditionalSourceFormsProps {
  /** Owning course id used by the add-source endpoints. */
  courseId: string;
  /** Called after a source is added successfully so the page can reload. */
  onAdded: () => void;
  /** Optional transient feedback callback supplied by the host page. */
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
}

const AUDIO_EXTENSIONS: readonly string[] = ["mp3", "wav", "m4a", "flac", "ogg", "opus"];
const TEXT_EXTENSIONS: readonly string[] = ["md", "markdown", "txt"];
const AUDIO_ACCEPT = ".mp3,.wav,.m4a,.flac,.ogg,.opus";
const TEXT_ACCEPT = ".md,.markdown,.txt";

const TABS: Array<{ key: AdditionalSourceTab; label: string; icon: typeof Music }> = [
  { key: "audio", label: "Audio", icon: Music },
  { key: "text", label: "Markdown / text", icon: FileText },
  { key: "article", label: "Web article", icon: Globe },
];

/** Return a lower-cased file extension without the leading dot. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Format a byte count for the selected-file subtitle. */
function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

/** Normalize an unknown thrown value into a displayable message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Render tabs for adding audio, Markdown/text files, or a web article.
 *
 * Args:
 *   courseId: Course that receives the new source.
 *   onAdded: Callback invoked once a source was created.
 *   onToast: Optional toast hook for success feedback.
 *
 * Returns:
 *   A compact `panel` section with accessible tabs and per-tab forms.
 */
export function AdditionalSourceForms({
  courseId,
  onAdded,
  onToast,
}: AdditionalSourceFormsProps) {
  const baseId = useId();
  const [tab, setTab] = useState<AdditionalSourceTab>("audio");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [textFile, setTextFile] = useState<File | null>(null);
  const [articleUrl, setArticleUrl] = useState("");
  const [busyTab, setBusyTab] = useState<AdditionalSourceTab | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<"audio" | "text" | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const tabRefs = useRef<Record<AdditionalSourceTab, HTMLButtonElement | null>>({
    audio: null,
    text: null,
    article: null,
  });

  const busy = busyTab !== null;

  function switchTab(next: AdditionalSourceTab) {
    if (busy || next === tab) return;
    setTab(next);
    setError(null);
    setDragTarget(null);
  }

  /** Move focus with arrow keys across the tablist (WAI-ARIA tabs pattern). */
  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, current: AdditionalSourceTab) {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const order: AdditionalSourceTab[] = ["audio", "text", "article"];
    let index = order.indexOf(current);
    if (event.key === "ArrowRight") index = (index + 1) % order.length;
    else if (event.key === "ArrowLeft") index = (index - 1 + order.length) % order.length;
    else if (event.key === "Home") index = 0;
    else index = order.length - 1;
    const next = order[index];
    switchTab(next);
    tabRefs.current[next]?.focus();
  }

  function onAudioPicked(file: File) {
    if (!AUDIO_EXTENSIONS.includes(extensionOf(file.name))) {
      setAudioFile(null);
      setError(
        "Unsupported audio format. Choose an .mp3, .wav, .m4a, .flac, .ogg, or .opus file.",
      );
      return;
    }
    setError(null);
    setAudioFile(file);
  }

  function onTextPicked(file: File) {
    if (!TEXT_EXTENSIONS.includes(extensionOf(file.name))) {
      setTextFile(null);
      setError("Unsupported text format. Choose a .md, .markdown, or .txt file.");
      return;
    }
    setError(null);
    setTextFile(file);
  }

  function onDrop(event: DragEvent<HTMLDivElement>, target: "audio" | "text") {
    event.preventDefault();
    setDragTarget(null);
    if (busy) return;
    const dropped = event.dataTransfer.files?.[0];
    if (!dropped) return;
    if (target === "audio") onAudioPicked(dropped);
    else onTextPicked(dropped);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, target: "audio" | "text") {
    event.preventDefault();
    if (!busy) setDragTarget(target);
  }

  async function onAudioSubmit(event: FormEvent) {
    event.preventDefault();
    if (!audioFile || busy) return;
    setBusyTab("audio");
    setError(null);
    try {
      const result = await api.uploadAudio(courseId, audioFile);
      setAudioFile(null);
      onToast?.(`Added “${result.source.title}” — processing queued.`, "success");
      onAdded();
    } catch (err: unknown) {
      setError(messageOf(err));
    } finally {
      setBusyTab(null);
    }
  }

  async function onTextSubmit(event: FormEvent) {
    event.preventDefault();
    if (!textFile || busy) return;
    setBusyTab("text");
    setError(null);
    try {
      const result = await api.uploadText(courseId, textFile);
      setTextFile(null);
      onToast?.(`Added “${result.source.title}” — processing queued.`, "success");
      onAdded();
    } catch (err: unknown) {
      setError(messageOf(err));
    } finally {
      setBusyTab(null);
    }
  }

  async function onArticleSubmit(event: FormEvent) {
    event.preventDefault();
    const url = articleUrl.trim();
    if (!url || busy) return;
    setBusyTab("article");
    setError(null);
    try {
      const result = await api.addArticle(courseId, url);
      setArticleUrl("");
      onToast?.(`Added “${result.source.title}” — processing queued.`, "success");
      onAdded();
    } catch (err: unknown) {
      // Backend validation (public http/https URLs only, SSRF guard) surfaces here.
      setError(messageOf(err));
    } finally {
      setBusyTab(null);
    }
  }

  return (
    <section className="panel overflow-hidden" aria-label="Add audio, text, or web article">
      <div className="px-5 pt-5 sm:px-6">
        <p className="eyebrow">More material</p>
        <h3 className="text-ink mt-1 text-base font-semibold">
          Add audio, text, or a web article
        </h3>
        <p className="text-muted mt-1 text-xs leading-relaxed">
          Upload an audio recording or notes, or save a public article for the course.
        </p>
      </div>

      <div className="p-5 sm:px-6">
        <div
          className="border-line bg-surface2/50 flex flex-wrap gap-1 rounded-lg border p-1"
          role="tablist"
          aria-label="Additional source type"
        >
          {TABS.map(({ key, label, icon: Icon }) => {
            const selected = tab === key;
            return (
              <button
                key={key}
                ref={(el) => {
                  tabRefs.current[key] = el;
                }}
                id={`${baseId}-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${key}`}
                tabIndex={selected ? 0 : -1}
                disabled={busy}
                onClick={() => switchTab(key)}
                onKeyDown={(event) => onTabKeyDown(event, key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                  selected ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>

        <div
          id={`${baseId}-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${tab}`}
          className="mt-4"
        >
          {tab === "audio" ? (
            <form onSubmit={onAudioSubmit} className="space-y-3">
              <div
                onDragOver={(event) => onDragOver(event, "audio")}
                onDragLeave={() => setDragTarget((current) => (current === "audio" ? null : current))}
                onDrop={(event) => onDrop(event, "audio")}
                className={`rounded-xl border border-dashed px-4 py-5 text-center transition ${
                  dragTarget === "audio"
                    ? "border-accent bg-accentsoft"
                    : "border-line bg-surface2/40"
                }`}
              >
                <span className="bg-surface border-line text-muted mx-auto flex h-10 w-10 items-center justify-center rounded-lg border">
                  <Music className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <p className="text-ink mt-2.5 text-sm font-medium">Drop an audio file here</p>
                <p className="text-muted mt-1 text-xs">
                  MP3, WAV, M4A, FLAC, OGG, or OPUS.
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                    disabled={busy}
                    onClick={() => audioInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {audioFile ? "Choose another audio file" : "Choose audio file"}
                  </button>
                  <input
                    ref={audioInputRef}
                    type="file"
                    accept={AUDIO_ACCEPT}
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      // Clearing the native value lets the same file be picked
                      // again after success or removal; state holds the File.
                      event.target.value = "";
                      if (file) onAudioPicked(file);
                    }}
                  />
                </div>
              </div>

              {audioFile ? (
                <div className="border-line bg-surface2/50 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs">
                  <Music
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span
                    className="text-ink2 min-w-0 flex-1 truncate font-medium"
                    title={audioFile.name}
                  >
                    {audioFile.name}
                  </span>
                  <span className="text-faint shrink-0 tabular-nums">
                    {formatFileSize(audioFile.size)}
                  </span>
                  <button
                    type="button"
                    className="btn-quiet !px-1.5 !py-0.5 text-[11px]"
                    disabled={busy}
                    onClick={() => {
                      setAudioFile(null);
                      setError(null);
                    }}
                    aria-label={`Remove ${audioFile.name}`}
                  >
                    Remove
                  </button>
                </div>
              ) : null}

              {error ? (
                <p role="alert" className="text-roseink text-xs leading-relaxed">
                  {error}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  className="btn-primary !py-2 text-xs"
                  disabled={busy || !audioFile}
                >
                  {busyTab === "audio" ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  Upload audio
                </button>
                <span className="text-muted text-xs leading-relaxed">
                  Audio is transcribed locally with the Speech-to-Text model.
                </span>
              </div>
            </form>
          ) : null}

          {tab === "text" ? (
            <form onSubmit={onTextSubmit} className="space-y-3">
              <div
                onDragOver={(event) => onDragOver(event, "text")}
                onDragLeave={() => setDragTarget((current) => (current === "text" ? null : current))}
                onDrop={(event) => onDrop(event, "text")}
                className={`rounded-xl border border-dashed px-4 py-5 text-center transition ${
                  dragTarget === "text"
                    ? "border-accent bg-accentsoft"
                    : "border-line bg-surface2/40"
                }`}
              >
                <span className="bg-surface border-line text-muted mx-auto flex h-10 w-10 items-center justify-center rounded-lg border">
                  <FileText className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <p className="text-ink mt-2.5 text-sm font-medium">Drop a Markdown or text file here</p>
                <p className="text-muted mt-1 text-xs">
                  Markdown (.md, .markdown) or plain text (.txt).
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                    disabled={busy}
                    onClick={() => textInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {textFile ? "Choose another text file" : "Choose text file"}
                  </button>
                  <input
                    ref={textInputRef}
                    type="file"
                    accept={TEXT_ACCEPT}
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      event.target.value = "";
                      if (file) onTextPicked(file);
                    }}
                  />
                </div>
              </div>

              {textFile ? (
                <div className="border-line bg-surface2/50 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs">
                  <FileText
                    className="text-muted h-3.5 w-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span
                    className="text-ink2 min-w-0 flex-1 truncate font-medium"
                    title={textFile.name}
                  >
                    {textFile.name}
                  </span>
                  <span className="text-faint shrink-0 tabular-nums">
                    {formatFileSize(textFile.size)}
                  </span>
                  <button
                    type="button"
                    className="btn-quiet !px-1.5 !py-0.5 text-[11px]"
                    disabled={busy}
                    onClick={() => {
                      setTextFile(null);
                      setError(null);
                    }}
                    aria-label={`Remove ${textFile.name}`}
                  >
                    Remove
                  </button>
                </div>
              ) : null}

              {error ? (
                <p role="alert" className="text-roseink text-xs leading-relaxed">
                  {error}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  className="btn-primary !py-2 text-xs"
                  disabled={busy || !textFile}
                >
                  {busyTab === "text" ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : null}
                  Upload text
                </button>
                <span className="text-muted text-xs leading-relaxed">
                  Headings and paragraphs become structured study material.
                </span>
              </div>
            </form>
          ) : null}

          {tab === "article" ? (
            <form onSubmit={onArticleSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor={`${baseId}-article-url`}
                  className="text-ink text-sm font-medium"
                >
                  Article URL
                </label>
                <div className="mt-1.5 flex flex-col gap-2.5 sm:flex-row">
                  <div className="relative min-w-0 flex-1">
                    <Link2
                      className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id={`${baseId}-article-url`}
                      type="url"
                      className="input !pl-9"
                      placeholder="https://example.com/article"
                      value={articleUrl}
                      disabled={busy}
                      required
                      aria-describedby={`${baseId}-article-hint`}
                      aria-invalid={Boolean(error)}
                      onChange={(event) => {
                        setArticleUrl(event.target.value);
                        setError(null);
                      }}
                    />
                  </div>
                  <button
                    type="submit"
                    className="btn-primary shrink-0 !py-2 text-xs"
                    disabled={busy || !articleUrl.trim()}
                  >
                    {busyTab === "article" ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    Add article
                  </button>
                </div>
                <p
                  id={`${baseId}-article-hint`}
                  className="text-muted mt-1.5 text-xs leading-relaxed"
                >
                  Public web articles only — localhost, private network addresses, and non-HTTP
                  links are blocked.
                </p>
              </div>

              {error ? (
                <p role="alert" className="text-roseink text-xs leading-relaxed">
                  {error}
                </p>
              ) : null}
            </form>
          ) : null}
        </div>
      </div>
    </section>
  );
}
