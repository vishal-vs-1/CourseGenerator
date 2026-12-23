import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { ImageOff, Play, Search } from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { api } from "../api";
import { EmptyState, ErrorBanner, Spinner, formatDuration } from "../components/ui";
import type { PlaylistItem } from "../types";

interface SelectState {
  items?: PlaylistItem[];
  url?: string;
  selectedIds?: string[];
}

interface RangeFeedback {
  tone: "error" | "ok";
  text: string;
}

const SHORTS_LIMIT_S = 120;
const LONG_LESSON_S = 900;
const INTEGER_TOKEN = /^[+-]?\d+$/;

/**
 * Parse a 1-based playlist selection spec into 0-based indices.
 *
 * Mirrors `selection/parse.py`: comma-separated indices and inclusive ranges,
 * ``all``/``none`` keywords, and an empty spec selects nothing. Returns a
 * discriminated result instead of throwing so the UI can show an inline error.
 */
function parseSelectionSpec(
  spec: string,
  count: number,
): { ok: true; indices: Set<number> } | { ok: false; error: string } {
  if (count < 0) return { ok: false, error: "count must be non-negative" };
  const text = spec.trim().toLowerCase();
  if (!text || text === "none") return { ok: true, indices: new Set() };
  if (text === "all") {
    return { ok: true, indices: new Set(Array.from({ length: count }, (_, index) => index)) };
  }
  const selected = new Set<number>();
  for (const rawToken of text.split(",")) {
    const token = rawToken.trim();
    if (!token) return { ok: false, error: `Empty token in selection: “${spec.trim()}”` };
    let start: number;
    let end: number;
    const dash = token.indexOf("-");
    if (dash >= 0) {
      const startRaw = token.slice(0, dash).trim();
      const endRaw = token.slice(dash + 1).trim();
      if (!INTEGER_TOKEN.test(startRaw) || !INTEGER_TOKEN.test(endRaw)) {
        return { ok: false, error: `Invalid selection token: “${token}”` };
      }
      start = Number(startRaw);
      end = Number(endRaw);
    } else {
      if (!INTEGER_TOKEN.test(token)) {
        return { ok: false, error: `Invalid selection token: “${token}”` };
      }
      start = Number(token);
      end = start;
    }
    if (start < 1 || end < 1 || start > count || end > count) {
      return { ok: false, error: `Selection out of range 1..${count}: “${token}”` };
    }
    if (end < start) return { ok: false, error: `Reversed range: “${token}”` };
    for (let index = start - 1; index < end; index += 1) selected.add(index);
  }
  return { ok: true, indices: selected };
}

/** True when two cached/live item lists describe the same playlist snapshot. */
function samePlaylist(a: PlaylistItem[], b: PlaylistItem[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => item.video_id === b[index].video_id);
}

/** Extract the YouTube video id from a source location URL, if any. */
function youtubeVideoId(location: string): string | null {
  if (!location) return null;
  try {
    const url = new URL(location);
    const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "");
    if (host === "youtu.be") {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id ? decodeURIComponent(id) : null;
    }
    if (
      !host.endsWith("youtube.com") &&
      host !== "youtube-nocookie.com" &&
      !host.endsWith(".youtube-nocookie.com")
    ) {
      return null;
    }
    const queryId = url.searchParams.get("v");
    if (queryId) return queryId;
    const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    const match = location.match(/[?&]v=([^&#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }
}

/** Clock-style duration (m:ss / h:mm:ss) so short/long filters read clearly. */
function formatClock(totalSeconds: number): string {
  const whole = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`;
}

/** Lazy 16:9 preview with a quiet icon placeholder when missing or offline. */
function PlaylistThumbnail({ src, videoId }: { src: string; videoId: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src, videoId]);
  const resolved =
    src.trim() ||
    (videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg` : "");
  return (
    <span className="border-line bg-surface2 relative block aspect-video w-24 shrink-0 overflow-hidden rounded-md border sm:w-28">
      {resolved && !failed ? (
        <img
          src={resolved}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className="text-faint flex h-full w-full items-center justify-center"
          aria-hidden="true"
        >
          {failed ? (
            <ImageOff className="h-5 w-5" strokeWidth={1.75} />
          ) : (
            <Play className="h-5 w-5" strokeWidth={1.75} />
          )}
        </span>
      )}
    </span>
  );
}

export default function SelectPage() {
  const { courseId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const storageKey = `cg-select:${courseId}`;
  const cached = useMemo<SelectState | null>(() => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<SelectState> | null;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) return null;
      return {
        items: parsed.items as PlaylistItem[],
        url: typeof parsed.url === "string" ? parsed.url : "",
        selectedIds: Array.isArray(parsed.selectedIds)
          ? parsed.selectedIds.map(String)
          : undefined,
      };
    } catch {
      return null;
    }
  }, [storageKey]);
  const incoming = (location.state as SelectState | null) ?? null;
  // The create-course modal (and deep links) may hand off just a playlist URL
  // via `?url=`; prefer route-state items, then a cached snapshot for that URL.
  const queryUrl = useMemo(() => {
    const raw = new URLSearchParams(location.search).get("url");
    return raw ? raw.trim() : "";
  }, [location.search]);
  const hasIncoming = Boolean(
    incoming && Array.isArray(incoming.items) && incoming.items.length > 0,
  );
  const incomingUrl = ((hasIncoming ? incoming?.url : "") ?? "").trim() || queryUrl;
  // Reuse a cached snapshot only when it belongs to the requested playlist URL
  // (or no URL was supplied), so a handoff never shows a different playlist.
  const cachedForUrl =
    cached && (!incomingUrl || (cached.url ?? "").trim() === incomingUrl) ? cached : null;
  const items = useMemo<PlaylistItem[]>(() => {
    if (hasIncoming && incoming?.items) return incoming.items;
    return cachedForUrl?.items ?? [];
  }, [hasIncoming, incoming, cachedForUrl]);
  const url = (hasIncoming ? incoming?.url?.trim() || queryUrl : cachedForUrl?.url || queryUrl) || "";
  const [selected, setSelected] = useState<Set<string>>(() => {
    const validIds = new Set(items.map((item) => item.video_id));
    // A reload keeps history.state (items/url) but not React state; reuse the
    // cached checks only when they belong to the same playlist snapshot.
    const cachedMatches =
      cached !== null &&
      cached.url === url &&
      cached.items !== undefined &&
      samePlaylist(cached.items, items);
    let initialIds: string[] = [];
    if (cachedMatches) {
      initialIds =
        cached?.selectedIds ?? (hasIncoming ? incoming?.selectedIds : undefined) ?? [];
    } else if (hasIncoming) {
      initialIds = incoming?.selectedIds ?? [];
    }
    return new Set(initialIds.filter((id) => validIds.has(id)));
  });
  const [existingIds, setExistingIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [hideShorts, setHideShorts] = useState(false);
  const [longOnly, setLongOnly] = useState(false);
  const [rangeInput, setRangeInput] = useState("");
  const [rangeFeedback, setRangeFeedback] = useState<RangeFeedback | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Keep the playlist and checked boxes around so a refresh or deep-link does
  // not lose selection context.
  useEffect(() => {
    if (!items.length || !url) return;
    try {
      window.sessionStorage.setItem(
        storageKey,
        JSON.stringify({ items, url, selectedIds: [...selected] } satisfies SelectState),
      );
    } catch {
      /* private mode: state remains available for this page only */
    }
  }, [items, url, selected, storageKey]);

  // Cross-reference the course's existing sources to disable videos that were
  // already added (comparison is by YouTube video id parsed from location).
  useEffect(() => {
    let active = true;
    api
      .getCourse(courseId)
      .then((detail) => {
        if (!active) return;
        const ids = new Set<string>();
        for (const source of detail.sources) {
          if (source.kind !== "youtube_video") continue;
          const parsed = youtubeVideoId(source.location);
          if (parsed) ids.add(parsed);
          else if (/^[A-Za-z0-9_-]{11}$/.test(source.location)) ids.add(source.location);
        }
        setExistingIds(ids);
      })
      .catch(() => {
        /* Existing-source check is best-effort; selection still works. */
      });
    return () => {
      active = false;
    };
  }, [courseId]);

  // Drop any restored checks that turn out to be already in the course.
  useEffect(() => {
    if (existingIds.size === 0) return;
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (existingIds.has(id)) changed = true;
        else next.add(id);
      }
      return changed ? next : prev;
    });
  }, [existingIds]);

  const selectableItems = useMemo(
    () => items.filter((item) => !existingIds.has(item.video_id)),
    [items, existingIds],
  );
  const existingCount = items.length - selectableItems.length;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (q && !item.title.toLowerCase().includes(q)) return false;
      const duration = item.duration_s;
      if (hideShorts && duration !== null && duration < SHORTS_LIMIT_S) return false;
      if (longOnly && !(duration !== null && duration > LONG_LESSON_S)) return false;
      return true;
    });
  }, [items, query, hideShorts, longOnly]);
  const filteredSelectable = useMemo(
    () => filtered.filter((item) => !existingIds.has(item.video_id)),
    [filtered, existingIds],
  );
  const newSelectableCount = filteredSelectable.filter(
    (item) => !selected.has(item.video_id),
  ).length;
  const filtersActive = query.trim() !== "" || hideShorts || longOnly;

  const selectedSeconds = useMemo(
    () =>
      items
        .filter((item) => selected.has(item.video_id) && !existingIds.has(item.video_id))
        .reduce((sum, item) => sum + (item.duration_s ?? 0), 0),
    [items, selected, existingIds],
  );
  // Known durations across every loaded item (unknown durations count as 0).
  const totalSeconds = useMemo(
    () => items.reduce((sum, item) => sum + (item.duration_s ?? 0), 0),
    [items],
  );
  const totalDurationLabel = totalSeconds > 0 ? formatDuration(totalSeconds) : "";
  const allChecked =
    selectableItems.length > 0 &&
    selectableItems.every((item) => selected.has(item.video_id));

  function toggle(videoId: string) {
    if (existingIds.has(videoId)) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(videoId)) next.delete(videoId);
      else next.add(videoId);
      return next;
    });
  }

  function clearFilters() {
    setQuery("");
    setHideShorts(false);
    setLongOnly(false);
  }

  function applyRange(event: FormEvent) {
    event.preventDefault();
    if (!rangeInput.trim()) {
      setRangeFeedback({ tone: "error", text: "Enter a range like 1-10, 14." });
      return;
    }
    const parsed = parseSelectionSpec(rangeInput, items.length);
    if (!parsed.ok) {
      setRangeFeedback({ tone: "error", text: parsed.error });
      return;
    }
    const matchingIds: string[] = [];
    for (const index of parsed.indices) {
      const item = items[index];
      if (item && !existingIds.has(item.video_id)) matchingIds.push(item.video_id);
    }
    const newIds = matchingIds.filter((id) => !selected.has(id));
    if (newIds.length > 0) {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of newIds) next.add(id);
        return next;
      });
      setRangeFeedback({
        tone: "ok",
        text: `Added ${newIds.length} video${newIds.length === 1 ? "" : "s"}.`,
      });
    } else {
      setRangeFeedback({ tone: "error", text: "No new selectable videos in that range." });
    }
  }

  async function onSubmit() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.selectYouTube(courseId, url, [...selected]);
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        /* ignore storage cleanup */
      }
      const queued = result.queued ?? 0;
      navigate(`/courses/${courseId}`, {
        state: {
          notice:
            queued > 0
              ? `Added ${result.added} video(s); ${queued} more will be queued automatically as batches finish.`
              : `Added ${result.added} video(s).`,
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title="No playlist loaded"
        hint="Paste the playlist URL again from Course settings to choose videos."
        action={
          <Link to={`/courses/${courseId}?tab=settings`} className="btn-primary">
            Back to course settings
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-5 pb-4">
      <header>
        <p className="text-muted flex items-center gap-1.5 text-sm">
          <Link to="/" className="hover:text-ink transition">
            Courses
          </Link>
          <span className="text-faint">/</span>
          <Link to={`/courses/${courseId}`} className="hover:text-ink transition">
            Course
          </Link>
          <span className="text-faint">/</span>
          <span className="text-ink2">Select videos</span>
        </p>
        <h1 className="text-ink mt-2 text-3xl font-semibold tracking-tight">Select videos</h1>
        <p className="text-muted mt-1.5 text-sm">
          {items.length} video{items.length === 1 ? "" : "s"} found
          {totalDurationLabel ? ` · ${totalDurationLabel} total` : ""}
          {existingCount > 0 ? ` · ${existingCount} already in this course` : ""}. Nothing is
          selected by default — choose only the lessons you want to study.
        </p>
      </header>

      <ErrorBanner message={error} />

      <div className="panel sticky top-16 z-10 space-y-2.5 p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-48 flex-1">
            <Search
              className="text-faint pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              className="input !py-2 !pl-9 text-sm"
              placeholder="Search titles…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search playlist titles"
            />
          </div>
          <span className="text-muted hidden text-xs sm:inline">
            {filtersActive ? `${filtered.length} of ${items.length}` : `${items.length} videos`}
          </span>
          <label
            className={`flex items-center gap-2 text-sm font-medium ${
              selectableItems.length === 0
                ? "text-faint cursor-not-allowed"
                : "text-ink2 cursor-pointer"
            }`}
          >
            <input
              type="checkbox"
              className="accent-accent h-4 w-4 rounded"
              checked={allChecked}
              disabled={selectableItems.length === 0}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && !allChecked;
              }}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? new Set(selectableItems.map((item) => item.video_id))
                    : new Set(),
                )
              }
            />
            Select all
          </label>
          {filtersActive ? (
            <button
              type="button"
              className="btn-quiet text-xs"
              disabled={newSelectableCount === 0}
              onClick={() =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  for (const item of filteredSelectable) next.add(item.video_id);
                  return next;
                })
              }
            >
              Select shown ({newSelectableCount} new)
            </button>
          ) : null}
          <button
            type="button"
            className="btn-quiet text-xs"
            onClick={() => setSelected(new Set())}
          >
            Clear
          </button>
          <span className="text-muted ml-auto text-sm">
            <span className="text-ink font-semibold tabular-nums">{selected.size}</span> of{" "}
            {selectableItems.length} selected
            {selectedSeconds > 0
              ? ` · ${formatDuration(selectedSeconds)}${totalDurationLabel ? ` of ${totalDurationLabel}` : ""}`
              : totalDurationLabel
                ? ` · ${totalDurationLabel} total`
                : ""}
          </span>
        </div>

        <div className="border-line flex flex-wrap items-center gap-2 border-t pt-2.5">
          <button
            type="button"
            aria-pressed={hideShorts}
            onClick={() => setHideShorts((prev) => !prev)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              hideShorts
                ? "border-accent bg-accent text-[color:var(--accent-contrast)]"
                : "border-line text-ink2 hover:border-linestrong hover:bg-hover"
            }`}
          >
            Hide Shorts (&lt; 2 min)
          </button>
          <button
            type="button"
            aria-pressed={longOnly}
            onClick={() => setLongOnly((prev) => !prev)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              longOnly
                ? "border-accent bg-accent text-[color:var(--accent-contrast)]"
                : "border-line text-ink2 hover:border-linestrong hover:bg-hover"
            }`}
          >
            Long lessons (&gt; 15 min)
          </button>
          {hideShorts || longOnly ? (
            <button
              type="button"
              className="btn-quiet text-xs"
              onClick={() => {
                setHideShorts(false);
                setLongOnly(false);
              }}
            >
              Reset filters
            </button>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <form onSubmit={applyRange} className="flex items-center gap-1.5">
              <div className="w-36 sm:w-44">
                <input
                  className="input !py-1.5 text-xs"
                  placeholder="Range e.g. 1-10, 14"
                  value={rangeInput}
                  onChange={(e) => {
                    setRangeInput(e.target.value);
                    setRangeFeedback(null);
                  }}
                  aria-label="Select playlist range"
                  aria-invalid={rangeFeedback?.tone === "error"}
                />
              </div>
              <button type="submit" className="btn-ghost !px-2.5 !py-1.5 text-xs">
                Select range
              </button>
            </form>
            {rangeFeedback ? (
              <span
                className={`text-xs ${
                  rangeFeedback.tone === "error" ? "text-roseink" : "text-muted"
                }`}
                role={rangeFeedback.tone === "error" ? "alert" : "status"}
              >
                {rangeFeedback.text}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title="No videos match"
          hint={
            filtersActive
              ? "Nothing matches the current search and filters. Clear them to see the full playlist again."
              : "This playlist has no selectable videos."
          }
          action={
            <button type="button" className="btn-ghost" onClick={clearFilters}>
              Clear filters
            </button>
          }
        />
      ) : (
        <ul className="space-y-1.5">
          {filtered.map((item) => {
            const already = existingIds.has(item.video_id);
            const isChecked = !already && selected.has(item.video_id);
            const duration = item.duration_s;
            const isShort = duration !== null && duration < SHORTS_LIMIT_S;
            const isLong = duration !== null && duration > LONG_LESSON_S;
            return (
              <li key={item.video_id}>
                <label
                  className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 transition sm:px-4 ${
                    already
                      ? "border-line bg-surface2/60 cursor-not-allowed opacity-75"
                      : isChecked
                        ? "border-accentline bg-accentsoft cursor-pointer"
                        : "border-line bg-surface hover:border-linestrong cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    className="accent-accent h-4 w-4 shrink-0 rounded disabled:cursor-not-allowed"
                    checked={isChecked}
                    disabled={already}
                    onChange={() => toggle(item.video_id)}
                    aria-label={already ? `${item.title} (already in course)` : item.title}
                  />
                  <PlaylistThumbnail src={item.thumbnail_url ?? ""} videoId={item.video_id} />
                  <span className="min-w-0 flex-1">
                    <span
                      className={`line-clamp-2 block text-sm leading-snug ${
                        already ? "text-muted" : "text-ink"
                      }`}
                      title={item.title}
                    >
                      {item.title}
                    </span>
                    <span className="text-muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="tabular-nums">#{item.index + 1}</span>
                      {duration !== null ? (
                        <span className="tabular-nums">{formatClock(duration)}</span>
                      ) : null}
                      {isShort ? (
                        <span className="chip tint-amber !px-1.5 !py-0 text-[10px]">Short</span>
                      ) : null}
                      {isLong ? (
                        <span className="chip tint-sky !px-1.5 !py-0 text-[10px]">Long</span>
                      ) : null}
                      {already ? (
                        <span className="chip tint-green !px-2 !py-0 text-[10px]">
                          Already in course
                        </span>
                      ) : null}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      <div className="panel sticky bottom-4 flex flex-wrap items-center gap-3 p-4">
        <p className="text-muted text-sm">
          {selectableItems.length === 0
            ? "All videos in this playlist are already in this course."
            : selected.size === 0
              ? "Select at least one video to continue."
              : `${selected.size} video${selected.size === 1 ? "" : "s"} selected${
                  selectedSeconds > 0 ? ` · ${formatDuration(selectedSeconds)}` : ""
                }${totalDurationLabel ? ` of ${totalDurationLabel}` : ""}. Large playlists are queued automatically in batches.`}
        </p>
        <div className="ml-auto flex gap-2">
          <Link to={`/courses/${courseId}`} className="btn-ghost">
            Cancel
          </Link>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || selected.size === 0}
            onClick={() => void onSubmit()}
          >
            {busy ? <Spinner className="h-4 w-4" /> : null}
            Add selected videos
          </button>
        </div>
      </div>
    </div>
  );
}
