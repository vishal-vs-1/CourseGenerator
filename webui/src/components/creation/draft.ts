/* Pure draft helpers for the unified course-creation modal.
 *
 * Responsibilities:
 * - Define the staged-material draft model, material types, and the persisted
 *   `cg-create-prefs` preference shape.
 * - Suggest course titles from file names and URLs, classify dropped files,
 *   canonicalize URLs for duplicate detection, validate staged materials and
 *   PDF page ranges, detect duplicates (including pasted text), and format
 *   queue labels/details.
 * - Execute one staged material addition against the shared `api` client after
 *   the course itself exists.
 *
 * Boundaries:
 * - No React state, DOM access beyond an injectable Storage, or navigation;
 *   `CreateCourseModal`/`MaterialComposer` own UI state and call these helpers.
 * - Only `addStagedMaterial` performs network calls, and only via `api`; pasted
 *   text is wrapped as a Markdown File before upload.
 */

import { api } from "../../api";
import type { PlaylistItem } from "../../types";

/** Material source kinds supported by the create-course workflow. */
export type MaterialType = "youtube" | "pdf" | "video" | "website" | "audio" | "text";

/** Ordered material types shown as tiles in the composer. */
export const MATERIAL_TYPES: readonly MaterialType[] = [
  "youtube",
  "pdf",
  "video",
  "website",
  "audio",
  "text",
];

/** Human-readable labels for material types (also used in chips and toasts). */
export const MATERIAL_TYPE_LABELS: Record<MaterialType, string> = {
  youtube: "YouTube",
  pdf: "PDF",
  video: "Video",
  website: "Website",
  audio: "Audio",
  text: "Text / Markdown",
};

/** One staged material draft waiting to be added after course creation. */
export interface StagedMaterial {
  /** Client-only stable id used for React keys, progress, and error maps. */
  id: string;
  type: MaterialType;
  /** YouTube/website URL; empty for file-based materials. */
  url: string;
  /** Primary upload file; null for URL-based materials. */
  file: File | null;
  /** Optional captions sidecar for videos (.vtt/.srt). */
  captions: File | null;
  /** Optional pasted Markdown/plain-text body for type "text" (uploaded as a File). */
  text?: string;
  /** Raw PDF start-page input kept as text so blank vs invalid stays explicit. */
  pageStart: string;
  /** Raw PDF end-page input kept as text so blank vs invalid stays explicit. */
  pageEnd: string;
}

/** Visual OCR ingestion timing supported per course. */
export type VisualTiming = "during" | "after";

/** Video frame heights offered for OCR (mirrors the Course settings card). */
export const VISUAL_HEIGHTS = [240, 360, 480, 720, 1080] as const;

/** Default OCR timing when no preference was stored. */
export const DEFAULT_VISUAL_TIMING: VisualTiming = "after";

/** Default OCR video frame height when no preference was stored. */
export const DEFAULT_VISUAL_HEIGHT = 480;

/** localStorage key remembering the last create-course advanced choices. */
export const CREATE_PREFS_KEY = "cg-create-prefs";

/** Persisted advanced-option choices reused for the next course creation. */
export interface CreatePrefs {
  visualEnabled: boolean;
  visualTiming: VisualTiming;
  visualHeight: number;
  lastSourceType: MaterialType;
}

/** Outcome of staging one material candidate in the modal queue. */
export type StageResult = { ok: true } | { ok: false; error: string };

/** Result of adding one staged material to a newly created course. */
export type AddMaterialResult =
  | { kind: "added"; title: string }
  | { kind: "playlist"; items: PlaylistItem[]; url: string };

/** One failed material addition recorded for the post-create error summary. */
export interface MaterialFailure {
  label: string;
  message: string;
}

let materialCounter = 0;

/**
 * Generate a unique client-side id for a staged material.
 *
 * Returns:
 *   A string id unique within this browser session.
 */
export function newMaterialId(): string {
  materialCounter += 1;
  return `material-${Date.now().toString(36)}-${materialCounter}`;
}

/**
 * Create an empty staged-material draft with a fresh id.
 *
 * Args:
 *   type: Material type the draft starts as.
 *
 * Returns:
 *   A blank staged material ready for composer field input.
 */
export function emptyStagedMaterial(type: MaterialType): StagedMaterial {
  return {
    id: newMaterialId(),
    type,
    url: "",
    file: null,
    captions: null,
    text: "",
    pageStart: "",
    pageEnd: "",
  };
}

/** Check whether an arbitrary value is a supported material type. */
export function isMaterialType(value: unknown): value is MaterialType {
  return typeof value === "string" && (MATERIAL_TYPES as readonly string[]).includes(value);
}

/** Resolve localStorage without throwing in private/blocked storage modes. */
function defaultStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Read the remembered create-course preferences.
 *
 * Invalid JSON and unknown field values are dropped individually so a stale or
 * hand-edited entry never breaks modal startup.
 *
 * Args:
 *   storage: Optional Storage override (defaults to window.localStorage).
 *
 * Returns:
 *   A partial prefs object when at least one valid field was stored, else null.
 */
export function loadCreatePrefs(storage: Storage | null = defaultStorage()): Partial<CreatePrefs> | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(CREATE_PREFS_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const prefs: Partial<CreatePrefs> = {};
  if (typeof record.visualEnabled === "boolean") prefs.visualEnabled = record.visualEnabled;
  if (record.visualTiming === "during" || record.visualTiming === "after") {
    prefs.visualTiming = record.visualTiming;
  }
  if (
    typeof record.visualHeight === "number" &&
    (VISUAL_HEIGHTS as readonly number[]).includes(record.visualHeight)
  ) {
    prefs.visualHeight = record.visualHeight;
  }
  if (isMaterialType(record.lastSourceType)) prefs.lastSourceType = record.lastSourceType;
  return Object.keys(prefs).length > 0 ? prefs : null;
}

/**
 * Merge stored preferences with the server-provided Visual OCR default.
 *
 * Stored choices win over the server default because the user explicitly set
 * them in a previous creation; with nothing stored, `defaultVisualEnabled`
 * seeds the checkbox.
 *
 * Args:
 *   stored: Preferences returned by `loadCreatePrefs` (or null).
 *   defaultVisualEnabled: Server default Visual OCR flag for a new course.
 *
 * Returns:
 *   Complete preferences for initializing the modal.
 */
export function resolveInitialPrefs(
  stored: Partial<CreatePrefs> | null,
  defaultVisualEnabled?: boolean,
): CreatePrefs {
  return {
    visualEnabled: stored?.visualEnabled ?? defaultVisualEnabled ?? false,
    visualTiming: stored?.visualTiming ?? DEFAULT_VISUAL_TIMING,
    visualHeight: stored?.visualHeight ?? DEFAULT_VISUAL_HEIGHT,
    lastSourceType: stored?.lastSourceType ?? "youtube",
  };
}

/**
 * Persist create-course preferences, ignoring blocked storage.
 *
 * Args:
 *   prefs: Preferences to remember for the next modal open.
 *   storage: Optional Storage override (defaults to window.localStorage).
 */
export function saveCreatePrefs(
  prefs: CreatePrefs,
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(CREATE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode or quota: preferences are a convenience, not required */
  }
}

/** Extract a lowercase extension without the leading dot. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** Return a file name without directory segments or its final extension. */
export function fileStem(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  const dot = base.lastIndexOf(".");
  if (dot > 0) return base.slice(0, dot);
  if (dot === 0) return "";
  return base;
}

/** Format a byte count for compact file metadata rows. */
export function formatFileSize(bytes: number): string {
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

/**
 * Turn a raw slug/file stem into readable title-cased words.
 *
 * Args:
 *   raw: Raw slug, file stem, or URL segment (may be percent-encoded).
 *
 * Returns:
 *   Title-cased words joined by single spaces (empty when no words exist).
 */
export function wordsToTitle(raw: string): string {
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    /* malformed percent escapes: keep the raw text */
  }
  const words = text
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .split(/[^A-Za-z0-9+#]+/)
    .filter(Boolean);
  // Resolution tags like "1080p" add noise without describing the subject.
  const cleaned = words.filter((word) => !/^\d{3,4}p$/i.test(word));
  const source = cleaned.length > 0 ? cleaned : words;
  return source
    .map((word) => {
      if (word === word.toLowerCase() || word === word.toUpperCase()) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      return word;
    })
    .join(" ")
    .slice(0, 120)
    .trim();
}

/**
 * Suggest a course title from a file name (extension stripped, words cleaned).
 *
 * Args:
 *   name: Browser file name.
 *
 * Returns:
 *   A readable title candidate, or an empty string when none can be derived.
 */
export function suggestTitleFromFile(name: string): string {
  return wordsToTitle(fileStem(name));
}

/** Parse a URL leniently, accepting scheme-less inputs like "example.com/a". */
function parseUrlLoose(raw: string): URL | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    return new URL(text);
  } catch {
    // A scheme like "javascript:" or "mailto:" must not be prefixed with https.
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
    try {
      return new URL(`https://${text}`);
    } catch {
      return null;
    }
  }
}

/** True when a hostname belongs to YouTube (including youtu.be and nocookie). */
export function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  return (
    host === "youtu.be" ||
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtube-nocookie.com" ||
    host.endsWith(".youtube-nocookie.com")
  );
}

/** Parsed YouTube reference used for duplicate detection and labels. */
export interface YouTubeRef {
  kind: "video" | "playlist";
  id: string;
}

/**
 * Parse a YouTube video or playlist URL into its canonical reference.
 *
 * Args:
 *   raw: YouTube URL (watch, youtu.be, shorts, embed, live, playlist).
 *
 * Returns:
 *   `{ kind, id }` for recognized YouTube links, else null.
 */
export function parseYouTubeUrl(raw: string): YouTubeRef | null {
  const url = parseUrlLoose(raw);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (!isYouTubeHost(url.hostname)) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0];
    return id ? { kind: "video", id: decodeURIComponent(id) } : null;
  }
  const videoId = url.searchParams.get("v");
  if (videoId) return { kind: "video", id: videoId };
  const listId = url.searchParams.get("list");
  const parts = url.pathname.split("/").filter(Boolean);
  const first = parts[0]?.toLowerCase();
  if (first === "playlist") {
    return listId ? { kind: "playlist", id: listId } : null;
  }
  if (first === "watch" && listId) return { kind: "playlist", id: listId };
  const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
  if (match) return { kind: "video", id: decodeURIComponent(match[1]) };
  return null;
}

/** Common second-level public suffixes skipped when guessing a domain name. */
const SECOND_LEVEL_SUFFIXES = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "ne", "or"]);

/**
 * Suggest a course title from a YouTube or website URL.
 *
 * YouTube links use the video/playlist id (URLs carry no title); websites use
 * the most specific readable path slug, falling back to the registrable domain.
 *
 * Args:
 *   raw: URL text from the composer.
 *
 * Returns:
 *   A readable title candidate, or an empty string for unusable input.
 */
export function suggestTitleFromUrl(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  const youtube = parseYouTubeUrl(text);
  if (youtube) {
    return youtube.kind === "playlist" ? "YouTube playlist" : `YouTube video ${youtube.id}`;
  }
  const url = parseUrlLoose(text);
  if (!url) return "";
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host || !host.includes(".")) return "";
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    // Generic index pages say nothing about the subject; keep walking up.
    if (/^(index|default|home)\.(html?|php|aspx?)$/i.test(segment)) continue;
    const title = wordsToTitle(segment);
    if (title.length >= 3 && /[a-z]/i.test(title)) return title;
  }
  const labels = host.split(".").filter(Boolean);
  let domainIndex = labels.length - 2;
  if (domainIndex > 0 && SECOND_LEVEL_SUFFIXES.has(labels[domainIndex])) domainIndex -= 1;
  const domainWord = domainIndex >= 0 ? labels[domainIndex] : host;
  return wordsToTitle(domainWord);
}

/**
 * Derive a course title suggestion from the first staged material that yields
 * one (file names for files, slug/domain/id heuristics for URLs).
 *
 * Args:
 *   items: Staged materials in queue order.
 *
 * Returns:
 *   A suggested course title, or an empty string when nothing is staged yet.
 */
export function suggestCourseTitle(
  items: ReadonlyArray<Pick<StagedMaterial, "type" | "url" | "file">>,
): string {
  for (const item of items) {
    if (item.file && item.type !== "youtube" && item.type !== "website") {
      const fromFile = suggestTitleFromFile(item.file.name);
      if (fromFile) return fromFile;
    } else if ((item.type === "youtube" || item.type === "website") && item.url.trim()) {
      const fromUrl = suggestTitleFromUrl(item.url);
      if (fromUrl) return fromUrl;
    }
  }
  return "";
}

/**
 * Validate that a string is an absolute http(s) URL with a hostname.
 *
 * Args:
 *   raw: Candidate URL text.
 *
 * Returns:
 *   True when `new URL(raw)` is http/https with a non-empty host.
 */
export function isValidHttpUrl(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** Sort query parameters so cosmetically different URLs compare equal. */
function stableQuery(params: URLSearchParams): string {
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const sorted = new URLSearchParams();
  for (const [key, value] of entries) sorted.append(key, value);
  return sorted.toString();
}

/** YouTube tracking params that do not change which video/playlist is targeted. */
const YOUTUBE_NOISE_PARAMS = new Set(["si", "feature", "t", "ab_channel", "pp"]);

/**
 * Canonicalize a YouTube URL for duplicate detection.
 *
 * @param raw: YouTube URL text.
 * @returns: `video:<id>` / `playlist:<id>` when parseable, else a normalized
 *   host+path+query fallback so repeated raw strings still collide.
 */
export function canonicalYouTubeKey(raw: string): string {
  const text = raw.trim();
  const parsed = parseYouTubeUrl(text);
  if (parsed) return `${parsed.kind}:${parsed.id}`;
  const url = parseUrlLoose(text);
  if (!url) return `raw:${text.toLowerCase().replace(/\/+$/, "")}`;
  const filtered = new URLSearchParams();
  for (const [key, value] of url.searchParams.entries()) {
    if (!YOUTUBE_NOISE_PARAMS.has(key)) filtered.append(key, value);
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const query = stableQuery(filtered);
  return `url:${host}${path}${query ? `?${query}` : ""}`;
}

/**
 * Canonicalize a website URL for duplicate detection (drops `www.`, trailing
 * slashes, and fragments; keeps sorted query parameters).
 *
 * @param raw: Website URL text.
 * @returns: Normalized key string.
 */
export function canonicalWebsiteKey(raw: string): string {
  const text = raw.trim();
  const url = parseUrlLoose(text);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return `raw:${text.toLowerCase().replace(/\/+$/, "")}`;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const query = stableQuery(url.searchParams);
  return `url:${host}${path}${query ? `?${query}` : ""}`;
}

/**
 * Compute a duplicate-detection key for a material draft, or null when the
 * draft has no identifying content yet.
 *
 * Args:
 *   item: Material draft with a type and either a URL or a file.
 *
 * Returns:
 *   Stable key string, or null for empty drafts.
 */
export function materialDuplicateKey(
  item: Pick<StagedMaterial, "type" | "url" | "file" | "text">,
): string | null {
  if (item.type === "youtube") {
    const url = item.url.trim();
    return url ? `youtube:${canonicalYouTubeKey(url)}` : null;
  }
  if (item.type === "website") {
    const url = item.url.trim();
    return url ? `website:${canonicalWebsiteKey(url)}` : null;
  }
  if (item.file) {
    return `${item.type}:file:${item.file.name}:${item.file.size}:${item.file.lastModified}`;
  }
  // Pasted text has no File metadata, so its normalized body is the identity.
  if (item.type === "text") {
    const text = item.text?.replace(/\r\n?/g, "\n").trim() ?? "";
    if (text) return `text:pasted:${text}`;
  }
  return null;
}

/**
 * Find an already-staged material equivalent to `candidate`.
 *
 * Args:
 *   items: Current staged queue.
 *   candidate: Draft about to be staged (its own id is ignored).
 *
 * Returns:
 *   The matching staged material, or null when the candidate is unique.
 */
export function duplicateOf(
  items: readonly StagedMaterial[],
  candidate: Pick<StagedMaterial, "id" | "type" | "url" | "file" | "text">,
): StagedMaterial | null {
  const key = materialDuplicateKey(candidate);
  if (!key) return null;
  return items.find((item) => item.id !== candidate.id && materialDuplicateKey(item) === key) ?? null;
}

/** Outcome of parsing optional PDF start/end page inputs. */
export type PageRangeResult =
  | { ok: true; start: number | null; end: number | null }
  | { ok: false; error: string };

/**
 * Parse optional PDF page start/end inputs.
 *
 * Args:
 *   startRaw: Raw start-page input (blank means "from the first page").
 *   endRaw: Raw end-page input (blank means "through the last page").
 *
 * Returns:
 *   Parsed 1-based page numbers, or an inline error message.
 */
export function parsePageRange(startRaw: string, endRaw: string): PageRangeResult {
  const parseOne = (
    value: string,
    label: string,
  ): { ok: true; value: number | null } | { ok: false; error: string } => {
    const text = value.trim();
    if (!text) return { ok: true, value: null };
    if (!/^[+-]?\d+$/.test(text)) return { ok: false, error: `${label} must be a whole number.` };
    const page = Number(text);
    if (!Number.isInteger(page) || page < 1) {
      return { ok: false, error: `${label} must be at least 1.` };
    }
    return { ok: true, value: page };
  };
  const start = parseOne(startRaw, "Start page");
  if (!start.ok) return start;
  const end = parseOne(endRaw, "End page");
  if (!end.ok) return end;
  if (start.value !== null && end.value !== null && start.value > end.value) {
    return { ok: false, error: "Start page must be on or before end page." };
  }
  return { ok: true, start: start.value, end: end.value };
}

/** True for PDF files (MIME type or .pdf extension). */
export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

/** True for audio files accepted by the backend uploader. */
export function isAudioFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return (
    file.type.startsWith("audio/") ||
    /\.(mp3|wav|m4a|flac|ogg|opus)$/i.test(name)
  );
}

/** True for Markdown/plain-text files accepted by the backend uploader. */
export function isTextFile(file: File): boolean {
  const name = file.name.toLowerCase();
  if (/\.(md|markdown|txt)$/i.test(name)) return true;
  return file.type === "text/markdown";
}

/** True for .vtt/.srt caption sidecar files. */
export function isCaptionFile(file: File): boolean {
  const name = file.name.toLowerCase();
  if (/\.(vtt|srt)$/i.test(name)) return true;
  return file.type === "text/vtt" || file.type === "application/x-subrip";
}

/** True for video files accepted by the backend uploader. */
export function isVideoFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return (
    file.type.startsWith("video/") ||
    /\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv)$/i.test(name)
  );
}

/**
 * Auto-detect a supported file-based material type from a dropped/picked file.
 *
 * Args:
 *   file: Browser File from a drop event or file input.
 *
 * Returns:
 *   `"pdf" | "video" | "audio" | "text"`, or null when unsupported (caption
 *   files are handled separately via `isCaptionFile`).
 */
export function classifyFile(file: File): MaterialType | null {
  if (isPdfFile(file)) return "pdf";
  if (isVideoFile(file)) return "video";
  if (isAudioFile(file)) return "audio";
  if (isTextFile(file)) return "text";
  return null;
}

/**
 * Validate one staged material (including duplicate checks against `existing`).
 *
 * Args:
 *   item: Candidate staged material.
 *   existing: Materials already in the queue (or earlier in the draft).
 *
 * Returns:
 *   The first validation error message, or null when the item is valid.
 */
export function validateMaterial(
  item: StagedMaterial,
  existing: readonly StagedMaterial[] = [],
): string | null {
  switch (item.type) {
    case "youtube": {
      const url = item.url.trim();
      if (!url) return "Enter a YouTube URL.";
      if (!isValidHttpUrl(url)) {
        return "Enter a valid YouTube URL starting with http:// or https://.";
      }
      const host = parseUrlLoose(url)?.hostname ?? "";
      if (!isYouTubeHost(host)) {
        return "That link is not a YouTube URL (use youtube.com or youtu.be).";
      }
      break;
    }
    case "website": {
      const url = item.url.trim();
      if (!url) return "Enter a website URL.";
      if (!isValidHttpUrl(url)) {
        return "Enter a valid website URL starting with http:// or https://.";
      }
      break;
    }
    case "pdf": {
      if (!item.file) return "Choose a PDF file.";
      if (!isPdfFile(item.file)) return "Choose a PDF file (.pdf).";
      const range = parsePageRange(item.pageStart, item.pageEnd);
      if (!range.ok) return range.error;
      break;
    }
    case "video": {
      if (!item.file) return "Choose a video file.";
      if (!isVideoFile(item.file)) {
        return "Unsupported video format. Choose an .mp4, .m4v, .mkv, .webm, .mov, .avi, .wmv, or .flv file.";
      }
      if (item.captions && !isCaptionFile(item.captions)) {
        return "Captions must be a .vtt or .srt file.";
      }
      break;
    }
    case "audio": {
      if (!item.file) return "Choose an audio file.";
      if (!isAudioFile(item.file)) {
        return "Unsupported audio format. Choose an .mp3, .wav, .m4a, .flac, .ogg, or .opus file.";
      }
      break;
    }
    case "text": {
      const pasted = item.text?.trim() ?? "";
      if (!item.file && !pasted) return "Choose a Markdown or text file.";
      if (item.file && !isTextFile(item.file)) {
        return "Unsupported text format. Choose a .md, .markdown, or .txt file.";
      }
      break;
    }
  }
  const duplicate = duplicateOf(existing, item);
  if (duplicate) {
    if (item.type === "youtube") return "That YouTube URL is already in your materials.";
    if (item.type === "website") {
      return "That website URL is already in your materials.";
    }
    return `“${materialLabel(item)}” is already in your materials.`;
  }
  return null;
}

/** Result of validating the whole create-course draft before submitting. */
export interface DraftValidation {
  ok: boolean;
  titleError: string | null;
  /** Validation errors keyed by staged material id. */
  itemErrors: Record<string, string>;
  /** First error suitable for a single inline alert near the submit button. */
  summary: string | null;
}

/**
 * Validate the course name and every staged material before creation.
 *
 * Args:
 *   title: Course name input.
 *   items: Staged materials in queue order.
 *
 * Returns:
 *   Validation result with per-field errors and a first-error summary.
 */
export function validateDraft(title: string, items: readonly StagedMaterial[]): DraftValidation {
  const titleError = title.trim() ? null : "Enter a course name.";
  const itemErrors: Record<string, string> = {};
  let firstItemError: string | null = null;
  items.forEach((item, index) => {
    // Compare each item only with earlier items so the first copy stays valid
    // and the duplicate row carries the inline error.
    const error = validateMaterial(item, items.slice(0, index));
    if (error) {
      itemErrors[item.id] = error;
      if (!firstItemError) firstItemError = error;
    }
  });
  const summary = titleError ?? firstItemError;
  return {
    ok: !titleError && Object.keys(itemErrors).length === 0,
    titleError,
    itemErrors,
    summary,
  };
}

/**
 * Derive a short display label for pasted text from its first non-empty line.
 *
 * Args:
 *   text: Pasted Markdown or plain-text body.
 *
 * Returns:
 *   First meaningful line without leading heading markers, else "Pasted text".
 */
export function pastedTextLabel(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return "Pasted text";
  const withoutHeading = firstLine.replace(/^#{1,6}\s+/, "").trim();
  return withoutHeading || firstLine;
}

/** Primary display label for a staged material (URL, file name, or pasted text). */
export function materialLabel(
  item: Pick<StagedMaterial, "type" | "url" | "file" | "text">,
): string {
  if (item.type === "youtube") return item.url.trim() || "YouTube URL";
  if (item.type === "website") return item.url.trim() || "Website URL";
  if (item.type === "text" && !item.file && item.text?.trim()) {
    return pastedTextLabel(item.text);
  }
  return item.file?.name ?? `${MATERIAL_TYPE_LABELS[item.type]} file`;
}

/**
 * Short detail line for a staged material row (page range, size, captions…).
 *
 * Args:
 *   item: Staged material draft.
 *
 * Returns:
 *   Human-readable detail text for the queue row.
 */
export function materialDetails(item: StagedMaterial): string {
  switch (item.type) {
    case "youtube": {
      const ref = parseYouTubeUrl(item.url);
      if (!ref) return "YouTube link";
      return ref.kind === "playlist"
        ? `Playlist ${ref.id} · choose videos next`
        : `Video ${ref.id}`;
    }
    case "website": {
      const url = parseUrlLoose(item.url);
      return url ? url.hostname.replace(/^www\./, "") : "Web article";
    }
    case "pdf": {
      const size = item.file ? formatFileSize(item.file.size) : "";
      const start = item.pageStart.trim();
      const end = item.pageEnd.trim();
      const range =
        start && end
          ? `pages ${start}–${end}`
          : start
            ? `from page ${start}`
            : end
              ? `up to page ${end}`
              : "whole book";
      return size ? `${size} · ${range}` : range;
    }
    case "video": {
      const size = item.file ? formatFileSize(item.file.size) : "";
      const captions = item.captions ? `captions ${item.captions.name}` : "no captions";
      return size ? `${size} · ${captions}` : captions;
    }
    case "audio":
      return item.file ? formatFileSize(item.file.size) : "";
    case "text": {
      if (item.file) return formatFileSize(item.file.size);
      const text = item.text?.trim() ?? "";
      if (!text) return "";
      return `Pasted text · ${text.length} character${text.length === 1 ? "" : "s"}`;
    }
  }
}

/** Normalize an unknown thrown value into a displayable message. */
export function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Add one staged material to an existing course through the shared API client.
 *
 * Args:
 *   courseId: Newly created course id.
 *   item: Staged material draft to add.
 *
 * Returns:
 *   `{ kind: "added", title }` for a registered source, or
 *   `{ kind: "playlist", items, url }` when a YouTube URL expands to a playlist
 *   that must be confirmed on the Select page.
 *
 * Raises:
 *   Error: Any API/validation failure for this material.
 */
export async function addStagedMaterial(
  courseId: string,
  item: StagedMaterial,
): Promise<AddMaterialResult> {
  switch (item.type) {
    case "youtube": {
      const url = item.url.trim();
      const result = await api.addYouTube(courseId, url);
      if (result.type === "playlist") return { kind: "playlist", items: result.items, url };
      return { kind: "added", title: result.source.title };
    }
    case "pdf": {
      if (!item.file) throw new Error("Choose a PDF file.");
      const range = parsePageRange(item.pageStart, item.pageEnd);
      if (!range.ok) throw new Error(range.error);
      const result = await api.uploadPdf(courseId, item.file, range.start, range.end);
      return { kind: "added", title: result.source.title };
    }
    case "video": {
      if (!item.file) throw new Error("Choose a video file.");
      const result = await api.uploadVideo(courseId, item.file, item.captions ?? undefined);
      return { kind: "added", title: result.source.title };
    }
    case "website": {
      const result = await api.addArticle(courseId, item.url.trim());
      return { kind: "added", title: result.source.title };
    }
    case "audio": {
      if (!item.file) throw new Error("Choose an audio file.");
      const result = await api.uploadAudio(courseId, item.file);
      return { kind: "added", title: result.source.title };
    }
    case "text": {
      const pasted = item.text?.trim() ?? "";
      // The backend only accepts file uploads, so wrap pasted text as a File.
      const file =
        item.file ??
        (pasted
          ? new File([pasted], "pasted-text.md", { type: "text/markdown" })
          : null);
      if (!file) throw new Error("Choose a Markdown or text file.");
      const result = await api.uploadText(courseId, file);
      return { kind: "added", title: result.source.title };
    }
  }
}

/**
 * Build a concise, readable error summary for failed material additions.
 *
 * Args:
 *   failures: Failed additions in queue order.
 *
 * Returns:
 *   Summary naming the first failure and how many others failed.
 */
export function failureSummary(failures: readonly MaterialFailure[]): string {
  if (failures.length === 0) return "";
  const first = failures[0];
  const more = failures.length > 1 ? ` (+${failures.length - 1} more)` : "";
  return `${failures.length} material${failures.length === 1 ? "" : "s"} could not be added: ${first.label} — ${first.message}${more}`;
}
