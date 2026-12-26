/* Material composer for the unified create-course modal.
 *
 * Responsibilities:
 * - Render material type tiles (YouTube, PDF, Video, Website, Audio, Text)
 *   with active state and arrow-key navigation.
 * - Render per-type inputs: URL fields for YouTube/website; file pickers,
 *   drag-and-drop with auto-detection, PDF page range fields, optional video
 *   captions, a paste-text textarea for text materials, and local object-URL
 *   previews for PDF/video files.
 * - Hand one validated draft candidate to `onStage` and clear the composer on
 *   success, keeping inline validation errors on failure.
 *
 * Boundaries:
 * - Purely presentational/local-input state: staged queue ownership, duplicate
 *   checks across the queue, API calls, and navigation stay in the modal and
 *   the pure `draft.ts` helpers. Object URLs are always revoked on cleanup.
 */

import { useEffect, useId, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  Clapperboard,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Globe,
  Headphones,
  Link2,
  MonitorPlay,
  Plus,
  Upload,
} from "lucide-react";

import {
  MATERIAL_TYPES,
  MATERIAL_TYPE_LABELS,
  classifyFile,
  emptyStagedMaterial,
  formatFileSize,
  isCaptionFile,
  newMaterialId,
  type MaterialType,
  type StageResult,
  type StagedMaterial,
} from "./draft";

/** Props for {@link MaterialComposer}. */
export interface MaterialComposerProps {
  /** Currently selected material type tile. */
  activeType: MaterialType;
  /** Called when the learner picks another tile or a drop auto-detects a type. */
  onTypeChange: (type: MaterialType) => void;
  /** Validate + append one candidate to the modal's staged queue. */
  onStage: (item: StagedMaterial) => StageResult;
  /**
   * Reports the material currently typed or chosen but not queued yet (null
   * when the fields are empty), so submitting the form never drops it.
   */
  onPendingChange?: (item: StagedMaterial | null) => void;
  /** Disable all inputs while the modal is submitting. */
  disabled?: boolean;
}

/** Icons used by the type tiles and queue chips. */
export const MATERIAL_TYPE_ICONS: Record<MaterialType, typeof FileText> = {
  youtube: MonitorPlay,
  pdf: FileText,
  video: Clapperboard,
  website: Globe,
  audio: Headphones,
  text: FileCode2,
};

/** Short tile labels (the "text" tile is compact to fit a six-column row). */
const TILE_LABELS: Record<MaterialType, string> = {
  youtube: "YouTube",
  pdf: "PDF",
  video: "Video",
  website: "Website",
  audio: "Audio",
  text: "Text",
};

/** Per-file-type input configuration (labels, accept filters, hints). */
const FILE_CONFIG: Record<
  "pdf" | "video" | "audio" | "text",
  { accept: string; inputLabel: string; dropTitle: string; dropHint: string; browseLabel: string }
> = {
  pdf: {
    accept: "application/pdf,.pdf",
    inputLabel: "Choose PDF file",
    dropTitle: "Drop a PDF book or chapter here",
    dropHint: "PDF files (.pdf). You can limit the upload to a page range below.",
    browseLabel: "Choose PDF",
  },
  video: {
    accept: "video/*",
    inputLabel: "Choose video file",
    dropTitle: "Drop a video file here",
    dropHint: "MP4, WebM, MKV, MOV, and similar video files.",
    browseLabel: "Choose video",
  },
  audio: {
    accept: ".mp3,.wav,.m4a,.flac,.ogg,.opus,audio/*",
    inputLabel: "Choose audio file",
    dropTitle: "Drop an audio file here",
    dropHint: "MP3, WAV, M4A, FLAC, OGG, or OPUS. Transcribed locally.",
    browseLabel: "Choose audio",
  },
  text: {
    accept: ".md,.markdown,.txt,text/markdown,text/plain",
    inputLabel: "Choose text file",
    dropTitle: "Drop a Markdown or text file here",
    dropHint: "Markdown (.md, .markdown) or plain text (.txt).",
    browseLabel: "Choose text",
  },
};

/** Render the icon for a material type at a given size. */
function TypeIcon({ type, className }: { type: MaterialType; className?: string }) {
  const Icon = MATERIAL_TYPE_ICONS[type];
  return <Icon className={className} strokeWidth={1.75} aria-hidden="true" />;
}

/**
 * Local object-URL preview for a PDF or video file.
 *
 * The blob URL is created only while the preview is open and revoked when the
 * preview closes, the file changes, or the component unmounts.
 *
 * Args:
 *   file: Selected local file to preview.
 *   kind: "pdf" renders an iframe; "video" renders a native video player.
 *   open: Whether the preview is expanded.
 *   onToggle: Toggle the preview open/closed.
 *   disabled: Disable the toggle while submitting.
 *
 * Returns:
 *   The preview toggle row plus the embedded player/document when open.
 */
function LocalPreview({
  file,
  kind,
  open,
  onToggle,
  disabled,
}: {
  file: File;
  kind: "pdf" | "video";
  open: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setObjectUrl(null);
      return;
    }
    if (typeof URL.createObjectURL !== "function") {
      setObjectUrl(null);
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setObjectUrl(nextUrl);
    // Revoke on close, file change, or unmount so blob URLs never leak.
    return () => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(nextUrl);
    };
  }, [open, file]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-ghost !px-2.5 !py-1.5 text-xs"
          aria-expanded={open}
          disabled={disabled}
          onClick={onToggle}
        >
          {open ? (
            <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          {open ? "Hide preview" : "Preview"}
        </button>
        {open && objectUrl ? (
          <a
            href={objectUrl}
            target="_blank"
            rel="noreferrer"
            className="text-accentink inline-flex items-center gap-1 text-xs font-medium hover:underline"
          >
            Open in new tab
            <ExternalLink className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
          </a>
        ) : null}
      </div>
      {open ? (
        objectUrl ? (
          kind === "pdf" ? (
            <iframe
              title={`PDF preview: ${file.name}`}
              src={objectUrl}
              className="border-line bg-surface2 h-64 w-full rounded-lg border"
            />
          ) : (
            <video
              controls
              src={objectUrl}
              aria-label={`Video preview: ${file.name}`}
              className="border-line max-h-64 w-full rounded-lg border bg-black"
            />
          )
        ) : (
          <p className="text-muted text-xs leading-relaxed">
            Local preview is not available in this browser — the file will still be uploaded when
            you create the course.
          </p>
        )
      ) : null}
    </div>
  );
}

/**
 * Render the material type tiles and the active type's input panel.
 *
 * Args:
 *   activeType: Selected material type.
 *   onTypeChange: Tile/auto-detect type change callback.
 *   onStage: Validation + staging callback returning an inline error on reject.
 *   onPendingChange: Receives the filled-in but unqueued material, or null.
 *   disabled: True while the parent modal is submitting.
 *
 * Returns:
 *   A `<section>` containing the type tablist and composer form.
 */
export function MaterialComposer({
  activeType,
  onTypeChange,
  onStage,
  onPendingChange,
  disabled = false,
}: MaterialComposerProps) {
  const baseId = useId();
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const captionsInputRef = useRef<HTMLInputElement | null>(null);

  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState("");
  const [captions, setCaptions] = useState<File | null>(null);
  const [pageStart, setPageStart] = useState("");
  const [pageEnd, setPageEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const isUrlType = activeType === "youtube" || activeType === "website";
  const fileConfig = !isUrlType ? FILE_CONFIG[activeType] : null;

  /** Clear every dynamic field (used when the active type switches). */
  function clearFields() {
    setUrl("");
    setFile(null);
    setPastedText("");
    setCaptions(null);
    setPageStart("");
    setPageEnd("");
    setPreviewOpen(false);
  }

  /** Switch the active material tile and reset type-specific inputs. */
  function selectType(next: MaterialType) {
    if (disabled || next === activeType) return;
    onTypeChange(next);
    clearFields();
    setError(null);
    setDragActive(false);
  }

  /** Move focus and selection with arrow keys across the tile tablist. */
  function onTabListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    if (disabled) return;
    const current = MATERIAL_TYPES.indexOf(activeType);
    let nextIndex = current;
    if (event.key === "ArrowRight") nextIndex = (current + 1) % MATERIAL_TYPES.length;
    else if (event.key === "ArrowLeft") {
      nextIndex = (current - 1 + MATERIAL_TYPES.length) % MATERIAL_TYPES.length;
    } else if (event.key === "Home") nextIndex = 0;
    else nextIndex = MATERIAL_TYPES.length - 1;
    const nextType = MATERIAL_TYPES[nextIndex];
    selectType(nextType);
    document.getElementById(`${baseId}-tab-${nextType}`)?.focus();
  }

  /** Accept a file from a browse input or drop, auto-switching types if needed. */
  function acceptFile(next: File) {
    setError(null);
    // Captions are a sidecar for videos, never a replacement for the video file.
    if (activeType === "video" && isCaptionFile(next)) {
      setCaptions(next);
      return;
    }
    const detected = classifyFile(next);
    if (!detected) {
      setError(
        "Unsupported file. Choose or drop a PDF, video, audio, or Markdown/text file (captions must be .vtt or .srt).",
      );
      return;
    }
    if (detected !== activeType) {
      // Auto-detect: switch the active tile and prefill the matching file field.
      onTypeChange(detected);
      setUrl("");
      setPastedText("");
      setCaptions(null);
      setPageStart("");
      setPageEnd("");
      setPreviewOpen(false);
    }
    setFile(next);
  }

  /** Accept a captions sidecar for the active video. */
  function acceptCaptions(next: File) {
    if (!isCaptionFile(next)) {
      setError("Captions must be a .vtt or .srt file.");
      return;
    }
    setError(null);
    setCaptions(next);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!disabled && !dragActive) setDragActive(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && event.currentTarget.contains(nextTarget)) return;
    setDragActive(false);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (disabled) return;
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (dropped.length === 0) return;
    acceptFile(dropped[0]);
    // Batch drops queue extra supported files directly with default options.
    for (const extra of dropped.slice(1)) {
      const detected = classifyFile(extra);
      if (!detected) continue;
      const candidate: StagedMaterial = { ...emptyStagedMaterial(detected), file: extra };
      const result = onStage(candidate);
      if (!result.ok) {
        setError(`${extra.name}: ${result.error}`);
        break;
      }
    }
  }

  /** Build the candidate draft from the composer's current fields. */
  function buildCandidate(): StagedMaterial {
    return {
      id: newMaterialId(),
      type: activeType,
      url: isUrlType ? url.trim() : "",
      file: isUrlType ? null : file,
      captions: activeType === "video" ? captions : null,
      text: activeType === "text" ? pastedText : "",
      pageStart: activeType === "pdf" ? pageStart : "",
      pageEnd: activeType === "pdf" ? pageEnd : "",
    };
  }

  useEffect(() => {
    const hasInput = isUrlType
      ? url.trim() !== ""
      : activeType === "text"
        ? file !== null || pastedText.trim() !== ""
        : file !== null;
    onPendingChange?.(hasInput ? buildCandidate() : null);
    // buildCandidate only reads the fields listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeType, url, file, pastedText, captions, pageStart, pageEnd, onPendingChange]);

  /** Validate + stage the current fields; clears them on success. */
  function stageCurrent(focusInput = false): boolean {
    if (disabled) return false;
    const candidate = buildCandidate();
    const result = onStage(candidate);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    setError(null);
    clearFields();
    if (focusInput) urlInputRef.current?.focus();
    return true;
  }

  // The composer lives inside the modal's single <form> (nested forms are
  // invalid HTML), so Enter inside a text/number field stages explicitly.
  function onPanelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement | null;
    if (target?.tagName !== "INPUT") return;
    event.preventDefault();
    stageCurrent(isUrlType);
  }

  const urlIcon =
    activeType === "youtube" ? (
      <MonitorPlay className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" strokeWidth={1.75} aria-hidden="true" />
    ) : (
      <Link2 className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" strokeWidth={1.75} aria-hidden="true" />
    );

  return (
    <section className="space-y-3" aria-label="Add material">
      <div
        role="tablist"
        aria-label="Material type"
        className="grid grid-cols-3 gap-2 sm:grid-cols-6"
        onKeyDown={onTabListKeyDown}
      >
        {MATERIAL_TYPES.map((type) => {
          const active = type === activeType;
          return (
            <button
              key={type}
              id={`${baseId}-tab-${type}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${baseId}-panel`}
              aria-label={MATERIAL_TYPE_LABELS[type]}
              tabIndex={active ? 0 : -1}
              disabled={disabled}
              title={MATERIAL_TYPE_LABELS[type]}
              onClick={() => selectType(type)}
              className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                active
                  ? "border-accent bg-accentsoft text-accentink shadow-sm"
                  : "border-line bg-surface text-muted hover:border-linestrong hover:text-ink"
              }`}
            >
              <TypeIcon type={type} className="h-4 w-4 shrink-0" />
              <span className="max-w-full truncate">{TILE_LABELS[type]}</span>
            </button>
          );
        })}
      </div>

      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${activeType}`}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onKeyDown={onPanelKeyDown}
        className={`rounded-xl border p-3.5 transition ${
          dragActive ? "border-accent bg-accentsoft" : "border-line bg-surface2/40"
        }`}
      >
        <div className="space-y-3">
          {isUrlType ? (
            <>
              <div>
                <label
                  htmlFor={`${baseId}-url`}
                  className="text-ink block text-sm font-medium"
                >
                  Link
                </label>
                <div className="relative mt-1.5">
                  {urlIcon}
                  <input
                    id={`${baseId}-url`}
                    ref={urlInputRef}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    className="input !py-2 !pl-9 text-sm"
                    placeholder={
                      activeType === "youtube"
                        ? "https://youtube.com/watch?v=… or playlist URL"
                        : "https://example.com/article"
                    }
                    value={url}
                    disabled={disabled}
                    aria-describedby={`${baseId}-hint`}
                    onChange={(event) => {
                      const next = event.target.value;
                      setUrl(next);
                      setError(null);
                      // Auto-detect YouTube vs website links as soon as a URL is pasted.
                      if (/^https?:\/\//i.test(next.trim())) {
                        const isYouTube = /(?:youtube\.com|youtu\.be)/i.test(next);
                        if (isYouTube && activeType !== "youtube") onTypeChange("youtube");
                        if (!isYouTube && activeType !== "website") onTypeChange("website");
                      }
                    }}
                  />
                </div>
                <p id={`${baseId}-hint`} className="text-muted mt-1.5 text-xs leading-relaxed">
                  {activeType === "youtube"
                    ? "Paste a video or playlist URL. Playlists open the selection screen so you pick which videos to add — nothing downloads by default."
                    : "Public web articles only — localhost, private network addresses, and non-HTTP links are blocked."}
                </p>
              </div>
              <p className="text-faint border-line flex items-center gap-1.5 rounded-lg border border-dashed px-2.5 py-2 text-xs leading-relaxed">
                <Upload className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                Or drop a PDF, video, audio, or text file here to switch type automatically.
              </p>
            </>
          ) : fileConfig ? (
            <>
              <div className="text-center">
                <span className="bg-surface border-line text-muted mx-auto flex h-10 w-10 items-center justify-center rounded-lg border">
                  <TypeIcon type={activeType} className="h-4 w-4" />
                </span>
                <p className="text-ink mt-2 text-sm font-medium">{fileConfig.dropTitle}</p>
                <p className="text-muted mt-0.5 text-xs leading-relaxed">{fileConfig.dropHint}</p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {fileConfig.browseLabel}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={fileConfig.accept}
                    className="hidden"
                    disabled={disabled}
                    aria-label={fileConfig.inputLabel}
                    onChange={(event) => {
                      const next = event.target.files?.[0] ?? null;
                      // Reset native value so picking the same file again still fires change.
                      event.target.value = "";
                      if (next) acceptFile(next);
                    }}
                  />
                  {activeType === "video" ? (
                    <>
                      <button
                        type="button"
                        className="btn-ghost !px-3 !py-1.5 text-xs"
                        disabled={disabled}
                        onClick={() => captionsInputRef.current?.click()}
                      >
                        <FileText className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        {captions ? "Change captions" : "Add captions (.vtt/.srt)"}
                      </button>
                      <input
                        ref={captionsInputRef}
                        type="file"
                        accept=".vtt,.srt,text/vtt"
                        className="hidden"
                        disabled={disabled}
                        aria-label="Choose captions file"
                        onChange={(event) => {
                          const next = event.target.files?.[0] ?? null;
                          event.target.value = "";
                          if (next) acceptCaptions(next);
                        }}
                      />
                    </>
                  ) : null}
                </div>
              </div>

              {activeType === "text" ? (
                <div>
                  <label
                    htmlFor={`${baseId}-pasted-text`}
                    className="text-ink block text-xs font-medium"
                  >
                    Or paste text
                  </label>
                  <textarea
                    id={`${baseId}-pasted-text`}
                    className="input mt-1.5 min-h-24 resize-y !py-2 text-xs"
                    placeholder="Paste Markdown or plain text here…"
                    value={pastedText}
                    disabled={disabled}
                    onChange={(event) => {
                      setPastedText(event.target.value);
                      setError(null);
                    }}
                  />
                  <p className="text-muted mt-1 text-xs leading-relaxed">
                    Pasted text is uploaded as a Markdown file.
                  </p>
                </div>
              ) : null}

              {activeType === "pdf" ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor={`${baseId}-page-start`}
                        className="text-ink block text-xs font-medium"
                      >
                        From page <span className="text-faint font-normal">(optional)</span>
                      </label>
                      <input
                        id={`${baseId}-page-start`}
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        className="input mt-1 !py-1.5 text-xs"
                        placeholder="e.g. 1"
                        value={pageStart}
                        disabled={disabled}
                        onChange={(event) => {
                          setPageStart(event.target.value);
                          setError(null);
                        }}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${baseId}-page-end`}
                        className="text-ink block text-xs font-medium"
                      >
                        To page <span className="text-faint font-normal">(optional)</span>
                      </label>
                      <input
                        id={`${baseId}-page-end`}
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        className="input mt-1 !py-1.5 text-xs"
                        placeholder="e.g. 12"
                        value={pageEnd}
                        disabled={disabled}
                        onChange={(event) => {
                          setPageEnd(event.target.value);
                          setError(null);
                        }}
                      />
                    </div>
                  </div>
                  <p className="text-muted text-xs leading-relaxed">
                    Leave both page fields blank for the whole book, or set a range to ingest just
                    one chapter.
                  </p>
                </div>
              ) : null}

              {file ? (
                <div className="border-line bg-surface space-y-2.5 rounded-lg border px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <TypeIcon type={activeType} className="text-muted h-3.5 w-3.5 shrink-0" />
                    <span
                      className="text-ink2 min-w-0 flex-1 truncate font-medium"
                      title={file.name}
                    >
                      {file.name}
                    </span>
                    <span className="text-faint shrink-0 tabular-nums">
                      {formatFileSize(file.size)}
                    </span>
                    <button
                      type="button"
                      className="btn-quiet !px-1.5 !py-0.5 text-xs"
                      disabled={disabled}
                      aria-label={`Remove selected file ${file.name}`}
                      onClick={() => {
                        setFile(null);
                        setPreviewOpen(false);
                        setError(null);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                  {activeType === "pdf" || activeType === "video" ? (
                    <LocalPreview
                      file={file}
                      kind={activeType}
                      open={previewOpen}
                      disabled={disabled}
                      onToggle={() => setPreviewOpen((prev) => !prev)}
                    />
                  ) : null}
                </div>
              ) : null}

              {activeType === "video" && captions ? (
                <div className="border-line bg-surface flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs">
                  <FileText className="text-muted h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="text-ink2 min-w-0 flex-1 truncate font-medium" title={captions.name}>
                    {captions.name}
                  </span>
                  <span className="text-faint shrink-0 tabular-nums">
                    {formatFileSize(captions.size)}
                  </span>
                  <button
                    type="button"
                    className="btn-quiet !px-1.5 !py-0.5 text-xs"
                    disabled={disabled}
                    aria-label={`Remove captions file ${captions.name}`}
                    onClick={() => {
                      setCaptions(null);
                      setError(null);
                    }}
                  >
                    Remove
                  </button>
                </div>
              ) : null}

              {activeType === "video" ? (
                <p className="text-muted text-xs leading-relaxed">
                  Captions are optional (.vtt or .srt). Without captions, speech-to-text runs
                  automatically once the ASR model is downloaded in Settings.
                </p>
              ) : null}
            </>
          ) : null}

          {error ? (
            <p role="alert" className="text-roseink text-xs leading-relaxed">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-ghost !py-2 text-xs"
              disabled={disabled}
              onClick={() => stageCurrent(isUrlType)}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              Add another material
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
