/* Dockable in-app source player drawer (P4-08 UI).
 *
 * Responsibilities:
 * - Open the original source behind a reference: local video/audio with HTML5
 *   seek to the cited timestamp, YouTube embed fallback when no local media is
 *   downloaded, PDF iframe at `#page=<n>`, or metadata + link for web articles
 *   and text files.
 * - Support "side by side" mode (right-hand fixed panel on wide screens, full
 *   overlay on mobile) and a bottom dock toggle, persisted in localStorage
 *   under "cg-source-dock"; "Open in new tab"; and Esc-to-close without
 *   hijacking Esc while the learner is typing in an input.
 * - Keep the drawer mounted and stable while references change: media seeks
 *   in place and iframes update their embed/page URL.
 *
 * Boundaries:
 * - Presentational only; the host page owns which reference is open and the
 *   source list (CoursePage portals it to document.body). Never iframes
 *   arbitrary web articles. */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertCircle,
  ExternalLink,
  FileAudio,
  FileText,
  Globe,
  PanelBottom,
  PanelRight,
  X,
} from "lucide-react";

import { DURATION_PANEL, EASE_OUT_EXPO } from "../motion";
import type { SourceItem } from "../../types";

/** Preferred placement of the source player; persisted across sessions. */
export type SourceDockMode = "side" | "bottom";

/** localStorage key holding the learner's dock preference. */
export const SOURCE_DOCK_STORAGE_KEY = "cg-source-dock";

/** Read the persisted dock preference, defaulting to the side panel. */
function readStoredDock(): SourceDockMode {
  try {
    return window.localStorage.getItem(SOURCE_DOCK_STORAGE_KEY) === "bottom"
      ? "bottom"
      : "side";
  } catch {
    // Blocked storage falls back to the side-by-side panel.
    return "side";
  }
}

/** Reference descriptor passed to {@link SourcePlayer}. */
export interface SourcePlayerReference {
  source_id: string;
  ts?: string | null;
  page?: number | null;
}

/** Props for {@link SourcePlayer}. */
export interface SourcePlayerProps {
  /** Owning course id; keeps playback state scoped per course. */
  courseId: string;
  /** Course sources available for resolving `reference.source_id`. */
  sources: SourceItem[];
  /** Reference to show, or null when the player is closed. */
  reference: SourcePlayerReference | null;
  /** Close the drawer (Esc, close button, or host action). */
  onClose: () => void;
}

/** Decode a URI component without throwing on malformed input. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parse a citation timestamp (`m:ss` or `h:mm:ss`) into whole seconds.
 *
 * Bare numeric strings are also treated as seconds for robustness, matching
 * the backend's timestamp conversion helper.
 *
 * Args:
 *   ts: Timestamp text such as `1:05` or `1:02:03`, or null/undefined.
 *
 * Returns:
 *   Non-negative whole seconds, or null when the text is not a timestamp.
 */
export function parseTimestampSeconds(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const cleaned = ts.trim();
  if (!cleaned) return null;
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const bare = Number(cleaned);
    return Number.isFinite(bare) ? Math.max(0, Math.floor(bare)) : null;
  }
  // Optional hour group distinguishes `m:ss` from `h:mm:ss`.
  const match = cleaned.match(/^(?:(\d+):)?(\d+):(\d{1,2})(?:\.\d+)?$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return null;
  }
  return Math.max(0, Math.floor(hours * 3600 + minutes * 60 + seconds));
}

/** Extract a YouTube video id from watch/youtu.be/shorts/embed/live URLs. */
function extractYouTubeId(location: string): string | null {
  if (!location) return null;
  try {
    const url = new URL(location);
    const host = url.hostname.replace(/^www\./i, "").replace(/^m\./i, "");
    if (host === "youtu.be") {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id ? safeDecode(id) : null;
    }
    const isYouTubeHost =
      host === "youtube.com" ||
      host.endsWith(".youtube.com") ||
      host === "youtube-nocookie.com" ||
      host.endsWith(".youtube-nocookie.com");
    if (!isYouTubeHost) return null;
    const fromQuery = url.searchParams.get("v");
    if (fromQuery) return fromQuery;
    const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
    return match ? safeDecode(match[1]) : null;
  } catch {
    const queryMatch = location.match(/[?&]v=([^&#]+)/);
    if (queryMatch) return safeDecode(queryMatch[1]);
    const shortMatch = location.match(/youtu\.be\/([^/?#]+)/);
    return shortMatch ? safeDecode(shortMatch[1]) : null;
  }
}

/** Format whole seconds as `m:ss` or `h:mm:ss`. */
function formatClock(totalSeconds: number): string {
  const whole = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`;
}

/** True when a string is an absolute http(s) URL safe to open in a new tab. */
function isHttpUrl(value: string | null | undefined): value is string {
  return Boolean(value && /^https?:\/\//i.test(value.trim()));
}

/** Human-readable label for a source kind. */
function kindLabel(kind: string): string {
  switch (kind.toLowerCase()) {
    case "youtube_video":
      return "YouTube video";
    case "local_video":
      return "Local video";
    case "pdf":
      return "PDF book";
    case "audio":
      return "Audio";
    case "web_article":
      return "Web article";
    case "text_file":
      return "Text file";
    default:
      return kind ? kind.replace(/_/g, " ") : "Source";
  }
}

/** Seek a media element to a timestamp, tolerating pre-metadata state. */
function seekMedia(element: HTMLMediaElement, seconds: number | null): void {
  if (seconds === null || !Number.isFinite(seconds)) return;
  const target = Math.max(0, seconds);
  try {
    if (Number.isFinite(element.duration) && element.duration > 0) {
      element.currentTime = Math.min(target, element.duration);
    } else {
      element.currentTime = target;
    }
  } catch {
    // Some browsers reject seeks before metadata arrives; the
    // onLoadedMetadata handler retries once the file is ready.
  }
}

/** Friendly dashed placeholder card used for missing sources or fallbacks. */
function SourceNotice({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="border-line bg-surface rounded-xl border border-dashed px-5 py-8 text-center">
      <AlertCircle className="text-faint mx-auto h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
      <p className="text-ink mt-2.5 text-sm font-semibold">{title}</p>
      <p className="text-muted mx-auto mt-1 max-w-sm text-xs leading-relaxed">{hint}</p>
      {action ? <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/**
 * Render the dockable source player drawer for the active reference.
 *
 * Args:
 *   courseId: Owning course id (scopes playback state).
 *   sources: Course sources used to resolve the reference's `source_id`.
 *   reference: Reference with optional timestamp/page, or null to stay hidden.
 *   onClose: Close callback used by the close button and Esc key.
 *
 * Returns:
 *   A fixed right/bottom drawer, or null when `reference` is null.
 */
export function SourcePlayer({ courseId, sources, reference, onClose }: SourcePlayerProps) {
  const titleId = useId();
  const [dock, setDock] = useState<SourceDockMode>(readStoredDock);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const reduce = useReducedMotion();

  // Remember the chosen placement so the next reference opens the same way.
  useEffect(() => {
    try {
      window.localStorage.setItem(SOURCE_DOCK_STORAGE_KEY, dock);
    } catch {
      // Storage failures only lose the preference, not playback.
    }
  }, [dock]);

  const hasReference = reference !== null;
  const source = useMemo(
    () => (reference ? (sources.find((item) => item.id === reference.source_id) ?? null) : null),
    [reference, sources],
  );
  const ts = reference?.ts ?? null;
  const page = reference?.page ?? null;
  const seconds = useMemo(() => parseTimestampSeconds(ts), [ts]);
  const sourceId = source?.id ?? null;
  const fileUrl = source?.file_url ?? null;
  const rawKind = (source?.kind ?? "").toLowerCase();
  const isPdf = rawKind === "pdf" || rawKind.includes("pdf");
  const isAudio = rawKind === "audio" || rawKind.includes("audio");
  const isYouTube = rawKind === "youtube_video" || rawKind.includes("youtube");
  const isLocalVideo = rawKind === "local_video" || (!isYouTube && rawKind.includes("video"));
  const isTextLike =
    rawKind === "web_article" ||
    rawKind === "text_file" ||
    rawKind.includes("article") ||
    rawKind.includes("text");
  const youTubeId = isYouTube ? extractYouTubeId(source?.location ?? "") : null;
  const hasInlineMedia = Boolean(fileUrl) && (isAudio || isLocalVideo || isYouTube);

  // Key playback errors by course/source/file so switching references starts
  // clean without an effect-driven flash of stale error UI.
  const mediaKey = `${courseId}:${sourceId ?? ""}:${fileUrl ?? ""}`;
  const [mediaErrorKey, setMediaErrorKey] = useState<string | null>(null);
  const mediaError = mediaErrorKey === mediaKey;

  // Esc closes the drawer unless the learner is typing in a control or another
  // handler (for example a modal) already consumed the key.
  useEffect(() => {
    if (!hasReference) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasReference, onClose]);

  // Seek in place when the reference timestamp changes for the same media, and
  // resume playback after the seek. First loads are handled again by
  // onLoadedMetadata because metadata may not be ready during this effect.
  useEffect(() => {
    if (!hasInlineMedia || mediaError) return;
    const element = isAudio ? audioRef.current : videoRef.current;
    if (!element) return;
    seekMedia(element, seconds);
    void element.play().catch(() => undefined);
  }, [hasInlineMedia, mediaError, isAudio, sourceId, fileUrl, seconds, mediaKey]);

  const title = source?.title ?? "Source unavailable";
  const timestampLabel = ts ? (seconds !== null ? formatClock(seconds) : ts) : null;

  // Preserve played timestamps/pages when opening the local file in a new tab.
  let openHref: string | null = null;
  if (fileUrl) {
    if (isPdf && page !== null) openHref = `${fileUrl}#page=${page}`;
    else if (!isTextLike && seconds !== null) openHref = `${fileUrl}#t=${seconds}`;
    else openHref = fileUrl;
  }

  // Side mode is a full-screen overlay on mobile and a fixed right-hand panel
  // on md+ screens (kept beside the reader without covering the full page);
  // bottom mode remains a wide docked sheet on every breakpoint.
  const dockClasses =
    dock === "side"
      ? "border-line bg-surface fixed inset-0 z-50 flex w-full flex-col shadow-[var(--shadow-pop)] md:inset-y-0 md:left-auto md:right-0 md:w-[min(30rem,45vw)] md:border-l"
      : "border-line bg-surface fixed inset-x-0 bottom-0 z-50 flex max-h-[78vh] w-full flex-col border-t shadow-[var(--shadow-pop)]";

  let body: ReactNode;

  if (!source) {
    body = (
      <SourceNotice
        title="Source unavailable"
        hint="This source is no longer part of the course, or the reference points to a deleted item."
      />
    );
  } else if (isPdf) {
    if (fileUrl) {
      const pdfSrc = page !== null ? `${fileUrl}#page=${page}` : fileUrl;
      body = (
        <iframe
          key={`${source.id}-${page ?? "all"}`}
          title={`PDF preview: ${source.title}`}
          src={pdfSrc}
          className="border-line h-[70vh] w-full rounded-lg border"
        />
      );
    } else {
      const externalUrl = isHttpUrl(source.location) ? source.location : null;
      body = (
        <SourceNotice
          title="PDF file not available"
          hint="The uploaded PDF is not available locally yet. It will open here once the upload finishes."
          action={
            externalUrl ? (
              <a
                href={externalUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-primary !py-2 text-xs"
              >
                Open PDF link
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </a>
            ) : undefined
          }
        />
      );
    }
  } else if (isTextLike) {
    const externalUrl = isHttpUrl(source.location) ? source.location : null;
    const isArticle = rawKind.includes("article") || rawKind.includes("web");
    body = (
      <div className="border-line bg-surface rounded-xl border p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="bg-surface2 text-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
            {isArticle ? (
              <Globe className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <FileText className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="eyebrow">{kindLabel(source.kind)}</p>
            <h3 className="text-ink mt-1 text-sm font-semibold break-words">{source.title}</h3>
            <p className="text-muted mt-1 text-xs break-all">
              {externalUrl ?? "Local uploaded text file"}
            </p>
          </div>
        </div>
        {externalUrl || fileUrl ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {externalUrl ? (
              <a
                href={externalUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-primary !py-2 text-xs"
              >
                Open original page
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </a>
            ) : null}
            {fileUrl ? (
              <a
                href={fileUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost !py-2 text-xs"
              >
                <span>{`Open ${isArticle ? "saved text" : "text file"}`}</span>
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </a>
            ) : null}
          </div>
        ) : (
          <p className="text-muted mt-3 text-xs leading-relaxed">
            No local file or public link is available for this source yet.
          </p>
        )}
        <p className="text-faint mt-3 text-[11px] leading-relaxed">
          Web articles and text files open in a new tab instead of being embedded here.
        </p>
      </div>
    );
  } else if (fileUrl && (isAudio || isLocalVideo || isYouTube) && !mediaError) {
    if (isAudio) {
      body = (
        <div className="space-y-3">
          <div className="border-line bg-surface flex items-center gap-3 rounded-xl border p-4">
            <span className="bg-surface2 text-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
              <FileAudio className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Audio</p>
              <p className="text-ink mt-0.5 text-sm font-medium break-words">{source.title}</p>
              {seconds !== null ? (
                <p className="text-muted mt-0.5 text-xs tabular-nums">
                  Resuming at {formatClock(seconds)}
                </p>
              ) : null}
            </div>
          </div>
          <audio
            key={`${courseId}:${source.id}`}
            ref={audioRef}
            controls
            autoPlay
            aria-label={`Audio: ${source.title}`}
            src={fileUrl}
            onLoadedMetadata={(event) => seekMedia(event.currentTarget, seconds)}
            onError={() => setMediaErrorKey(mediaKey)}
            className="w-full"
          />
        </div>
      );
    } else {
      body = (
        <div className="space-y-2.5">
          <video
            key={`${courseId}:${source.id}`}
            ref={videoRef}
            controls
            autoPlay
            playsInline
            aria-label={`Video: ${source.title}`}
            src={fileUrl}
            onLoadedMetadata={(event) => seekMedia(event.currentTarget, seconds)}
            onError={() => setMediaErrorKey(mediaKey)}
            className="border-line max-h-[65vh] w-full rounded-lg border bg-black"
          />
          {seconds !== null ? (
            <p className="text-muted text-xs tabular-nums">
              Starting at {formatClock(seconds)}
            </p>
          ) : null}
        </div>
      );
    }
  } else if (isYouTube && youTubeId) {
    // No local media (or local playback failed): embed the privacy-friendly
    // YouTube player and update the start parameter as references change.
    const start = Math.max(0, Math.floor(seconds ?? 0));
    const embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(
      youTubeId,
    )}?start=${start}&autoplay=1`;
    body = (
      <div className="space-y-2.5">
        <div className="border-line aspect-video w-full overflow-hidden rounded-xl border bg-black">
          <iframe
            key={`${source.id}-${youTubeId}`}
            title={`YouTube player: ${source.title}`}
            src={embedUrl}
            className="h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        {seconds !== null ? (
          <p className="text-muted text-xs tabular-nums">
            Starting at {formatClock(seconds)}
          </p>
        ) : null}
      </div>
    );
  } else if (mediaError) {
    body = (
      <SourceNotice
        title="Could not play this file"
        hint="The browser could not play the local media file. Open it in a new tab to try the system player."
        action={
          fileUrl ? (
            <a
              href={fileUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-primary !py-2 text-xs"
            >
              Open file
              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </a>
          ) : undefined
        }
      />
    );
  } else {
    const externalUrl = isHttpUrl(source.location) ? source.location : null;
    if (fileUrl || externalUrl) {
      body = (
        <SourceNotice
          title="Preview not available inline"
          hint="This source can't be played or embedded here. Open it in a new tab to view it."
          action={
            <>
              {fileUrl ? (
                <a
                  href={fileUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-primary !py-2 text-xs"
                >
                  Open file
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </a>
              ) : null}
              {externalUrl ? (
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-ghost !py-2 text-xs"
                >
                  Open original link
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </a>
              ) : null}
            </>
          }
        />
      );
    } else {
      body = (
        <SourceNotice
          title="File not available yet"
          hint="This source doesn't have a local playable file yet. It will become available here once processing finishes."
        />
      );
    }
  }

  return (
    <AnimatePresence>
      {reference ? (
        <motion.aside
          key="source-player"
          className={dockClasses}
          aria-labelledby={titleId}
          data-dock={dock}
          initial={reduce ? false : dock === "side" ? { x: "100%" } : { y: "100%" }}
          animate={{ x: 0, y: 0 }}
          exit={
            reduce
              ? { opacity: 0, transition: { duration: 0 } }
              : dock === "side"
                ? {
                    x: "100%",
                    transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
                  }
                : {
                    y: "100%",
                    transition: { duration: DURATION_PANEL, ease: EASE_OUT_EXPO },
                  }
          }
          transition={
            reduce
              ? { duration: 0 }
              : { type: "spring", stiffness: 320, damping: 34, mass: 0.9 }
          }
        >
      <header className="border-line bg-surface flex flex-wrap items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-ink truncate text-sm font-semibold" title={title}>
            {title}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {source ? (
              <span className="chip tint-neutral !py-0 text-[10px]">
                {kindLabel(source.kind)}
              </span>
            ) : null}
            {timestampLabel ? (
              <span className="chip tint-indigo !py-0 text-[10px] tabular-nums">
                {timestampLabel}
              </span>
            ) : null}
            {page !== null ? (
              <span className="chip tint-violet !py-0 text-[10px] tabular-nums">p. {page}</span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="btn-ghost min-h-9 touch-manipulation !px-2.5 !py-1.5 text-xs"
            aria-label={dock === "side" ? "Dock player to bottom" : "Show side by side"}
            title={
              dock === "side"
                ? "Dock player to the bottom of the screen"
                : "Show the player side by side with the reader"
            }
            onClick={() => setDock((prev) => (prev === "side" ? "bottom" : "side"))}
          >
            {dock === "side" ? (
              <PanelBottom className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <PanelRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            {dock === "side" ? "Dock" : "Side by side"}
          </button>
          {openHref ? (
            <a
              href={openHref}
              target="_blank"
              rel="noreferrer"
              className="btn-ghost !px-2.5 !py-1.5 text-xs"
              title="Open the source file in a new tab"
            >
              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Open in new tab
            </a>
          ) : null}
          <button
            type="button"
            className="text-muted hover:bg-hover hover:text-ink flex h-8 w-8 items-center justify-center rounded-lg transition"
            aria-label="Close source player"
            title="Close (Esc)"
            onClick={onClose}
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="bg-surface2/30 min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-4 sm:p-5">
        {body}
      </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
