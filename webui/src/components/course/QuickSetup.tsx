/* Inline Quick Setup shown on an empty course (no sources, no topics) instead
 * of dropping the learner on an empty Learn tab. Stages one piece of material
 * (YouTube/playlist URL or a dropped/selected PDF/video) and offers a one-click
 * "Build course" action that adds it and starts the background build; API
 * calls stay in CoursePage via callbacks. */

import { useState } from "react";
import type { DragEvent, FormEvent } from "react";
import { ChevronRight } from "lucide-react";

import { Spinner } from "../ui";

/** Material staged by Quick Setup and handed to CoursePage for upload. */
export interface QuickMaterialInput {
  url?: string;
  file?: File | null;
  kind?: "pdf" | "video";
}

/** Outcome of adding staged material: added, navigated to playlist select, or failed. */
export type QuickAddResult = "added" | "playlist" | "error";

export interface QuickSetupProps {
  courseTitle: string;
  palette: { from: string; to: string };
  /** True while a source upload/add request is in flight. */
  busy: boolean;
  /** True while a build is being started or is already running. */
  buildBusy: boolean;
  onAddOnly: (input: QuickMaterialInput) => Promise<QuickAddResult>;
  onBuild: (input: QuickMaterialInput) => Promise<void>;
  /** Open the Materials tab for full material options. */
  onOpenSettings: () => void;
}

const VIDEO_EXTENSIONS = /\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv)$/i;

/**
 * Classify a dropped/selected file as PDF or video.
 *
 * Args:
 *   file: Browser File from a drop event or file input.
 *
 * Returns:
 *   "pdf", "video", or null when unsupported.
 */
function fileKind(file: File): "pdf" | "video" | null {
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("video/") || VIDEO_EXTENSIONS.test(name)) return "video";
  return null;
}

export function QuickSetup({
  courseTitle,
  palette,
  busy,
  buildBusy,
  onAddOnly,
  onBuild,
  onOpenSettings,
}: QuickSetupProps) {
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<"pdf" | "video" | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [working, setWorking] = useState<"add" | "build" | null>(null);

  // Exactly one staged item keeps "Build course" unambiguous about what it adds.
  const staged: QuickMaterialInput | null = url.trim()
    ? { url: url.trim() }
    : file && kind
      ? { file, kind }
      : null;
  const workingAny = working !== null || busy || buildBusy;

  /** Validate and stage a chosen/dropped file, clearing any pending URL. */
  function stageFile(next: File | null) {
    if (!next) {
      setFile(null);
      setKind(null);
      return;
    }
    const detected = fileKind(next);
    if (!detected) {
      setLocalError("Only PDF books and video files can be added here.");
      return;
    }
    setLocalError(null);
    setFile(next);
    setKind(detected);
    setUrl("");
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (workingAny) return;
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) stageFile(dropped);
  }

  async function submitBuild() {
    if (!staged || workingAny) return;
    setLocalError(null);
    setWorking("build");
    try {
      await onBuild(staged);
    } finally {
      setWorking(null);
    }
  }

  async function submitAddOnly() {
    if (!staged || workingAny) return;
    setLocalError(null);
    setWorking("add");
    try {
      const result = await onAddOnly(staged);
      if (result === "added") {
        setFile(null);
        setKind(null);
        setUrl("");
      }
    } finally {
      setWorking(null);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submitBuild();
  }

  return (
    <section className="animate-rise mx-auto max-w-3xl" aria-labelledby="quick-setup-title">
      <div className="panel overflow-hidden">
        <div className="border-line flex items-start gap-4 border-b px-5 py-5 sm:px-7">
          <span
            className="text-accent-contrast flex h-11 w-11 shrink-0 items-center justify-center rounded-xl shadow-sm"
            style={{
              backgroundImage: `linear-gradient(135deg, ${palette.from}, ${palette.to})`,
            }}
            aria-hidden="true"
          >
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                d="M12 5v14M5 12h14"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <div className="min-w-0">
            <p className="eyebrow">Quick setup</p>
            <h2 id="quick-setup-title" className="text-ink mt-1 text-xl font-semibold">
              Add your first material to {courseTitle}
            </h2>
            <p className="text-muted mt-1.5 text-sm leading-relaxed">
              Paste a YouTube link or drop a PDF/video, then build. Nothing is generated until
              you press Build course.
            </p>
          </div>
        </div>

        <form onSubmit={onSubmit} className="space-y-5 p-5 sm:p-7">
          <div>
            <label htmlFor="quick-setup-url" className="text-ink block text-sm font-semibold">
              YouTube video or playlist URL
            </label>
            <p className="text-muted mt-0.5 text-xs">
              Playlists open a selection screen — nothing downloads by default.
            </p>
            <input
              id="quick-setup-url"
              type="url"
              className="input mt-2.5"
              placeholder="https://youtube.com/watch?v=… or a playlist URL"
              value={url}
              onChange={(event) => {
                const next = event.target.value;
                setUrl(next);
                // Typing a URL replaces any staged file so Build stays deterministic.
                if (next.trim()) {
                  setFile(null);
                  setKind(null);
                }
                setLocalError(null);
              }}
              disabled={workingAny}
              aria-label="YouTube or playlist URL"
            />
          </div>

          <div className="text-muted flex items-center gap-3 text-xs">
            <span className="bg-line h-px flex-1" />
            or add a file
            <span className="bg-line h-px flex-1" />
          </div>

          <div
            onDragOver={(event) => {
              event.preventDefault();
              if (!workingAny) setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
            className={`rounded-xl border-2 border-dashed px-5 py-6 text-center transition ${
              dragActive
                ? "border-accent bg-accentsoft"
                : "border-line bg-surface2/40"
            }`}
          >
            <p className="text-ink text-sm font-medium">
              Drop a PDF book or video file here
            </p>
            <p className="text-muted mt-1 text-xs">
              PDF page ranges, video captions, audio/text uploads, articles, and playlist sync
              are available in the Materials tab.
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label
                className={`btn-ghost !px-3 !py-1.5 text-xs ${
                  workingAny ? "pointer-events-none opacity-45" : "cursor-pointer"
                }`}
              >
                Choose PDF
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  disabled={workingAny}
                  aria-label="Choose PDF file"
                  onChange={(event) => {
                    stageFile(event.target.files?.[0] ?? null);
                    event.target.value = "";
                  }}
                />
              </label>
              <label
                className={`btn-ghost !px-3 !py-1.5 text-xs ${
                  workingAny ? "pointer-events-none opacity-45" : "cursor-pointer"
                }`}
              >
                Choose video
                <input
                  type="file"
                  accept="video/*"
                  className="hidden"
                  disabled={workingAny}
                  aria-label="Choose video file"
                  onChange={(event) => {
                    stageFile(event.target.files?.[0] ?? null);
                    event.target.value = "";
                  }}
                />
              </label>
            </div>

            {file && kind ? (
              <div className="border-line bg-surface mt-4 inline-flex max-w-full items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-xs">
                <span className={`chip ${kind === "pdf" ? "tint-rose" : "tint-indigo"}`}>
                  {kind === "pdf" ? "PDF" : "Video"}
                </span>
                <span className="text-ink2 truncate font-medium" title={file.name}>
                  {file.name}
                </span>
                <button
                  type="button"
                  className="btn-quiet !px-1.5 !py-0.5 text-[11px]"
                  disabled={workingAny}
                  onClick={() => {
                    setFile(null);
                    setKind(null);
                  }}
                  aria-label={`Remove ${file.name}`}
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>

          {localError ? (
            <p role="alert" className="text-roseink text-xs">
              {localError}
            </p>
          ) : null}

          <div className="border-line flex flex-wrap items-center gap-2 border-t pt-4">
            <button
              type="submit"
              className="btn-primary"
              disabled={!staged || workingAny}
              title={
                staged
                  ? "Add this material and start building notes and quiz"
                  : "Paste a URL or choose a PDF/video first"
              }
            >
              {working === "build" || buildBusy ? <Spinner className="h-4 w-4" /> : null}
              Build course
            </button>
            <button
              type="button"
              className="btn-ghost !py-2 text-sm"
              disabled={!staged || workingAny}
              onClick={() => void submitAddOnly()}
              title="Add this material only; build later from the status strip or the Generate tab"
            >
              {working === "add" ? <Spinner className="h-4 w-4" /> : null}
              Add without building
            </button>
            <button
              type="button"
              className="btn-quiet ml-auto text-xs"
              onClick={onOpenSettings}
            >
              More material options
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <p className="text-muted text-xs leading-relaxed">
            Build course adds this material and starts AI generation for notes and a quiz as
            soon as source processing finishes. You can keep adding more sources later in the
            Materials tab. Videos without captions use the local Speech-to-Text model (download
            it once in Global Settings → Speech-to-Text if a source fails).
          </p>
        </form>
      </div>
    </section>
  );
}
