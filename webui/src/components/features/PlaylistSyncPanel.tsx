/* Saved YouTube playlist sync panel (P4-09 UI).
 *
 * Responsibilities:
 * - Load saved playlist URLs for a course via `api.listPlaylists`.
 * - Let the learner check every saved playlist for newly added videos via
 *   `api.checkPlaylists`, showing per-playlist errors, last-checked times, and
 *   new video previews with thumbnails and durations.
 * - Send playlists with new items to the existing video selection page so the
 *   learner can pick which ones to add.
 *
 * Boundaries:
 * - Does not add sources directly; navigation to `/courses/:id/select` hands
 *   the new items to `SelectPage`. No polling loops. */

import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, ExternalLink, ListMusic, RefreshCw, Video } from "lucide-react";

import { api } from "../../api";
import { Spinner } from "../ui";
import type {
  PlaylistCheckPayload,
  PlaylistItem,
  PlaylistSyncItem,
  SavedPlaylist,
} from "../../types";

/** Props for {@link PlaylistSyncPanel}. */
export interface PlaylistSyncPanelProps {
  /** Course whose saved playlists should be listed and checked. */
  courseId: string;
  /** Optional transient feedback callback supplied by the host page. */
  onToast?: (message: string, tone?: "success" | "info" | "error") => void;
}

/** Normalize an unknown thrown value into a displayable message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Format a duration in seconds as a clock (`m:ss` or `h:mm:ss`). */
function formatClock(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds)) return "";
  const whole = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`;
}

/** Format an ISO timestamp in the learner's local timezone. */
function formatCheckedAt(value: string | null): string {
  if (!value) return "Not checked yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Type guard distinguishing a check-result row from a plain saved playlist. */
function isSyncRow(row: SavedPlaylist | PlaylistSyncItem): row is PlaylistSyncItem {
  return "new_items" in row;
}

/** Lazy 16:9 playlist thumbnail with a quiet placeholder on failure/offline. */
function PlaylistThumbnail({ src, videoId }: { src?: string | null; videoId: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src, videoId]);
  const resolved =
    (src ?? "").trim() ||
    (videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg` : "");

  return (
    <span className="border-line bg-surface2 relative block aspect-video w-16 shrink-0 overflow-hidden rounded-md border">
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
        <span className="text-faint flex h-full w-full items-center justify-center" aria-hidden="true">
          <Video className="h-4 w-4" strokeWidth={1.6} />
        </span>
      )}
    </span>
  );
}

/** One newly found playlist video with thumbnail, title, and duration. */
function PlaylistNewItem({ item }: { item: PlaylistItem }) {
  const title = item.title.trim() || `Video ${item.video_id}`;
  const duration = formatClock(item.duration_s);
  return (
    <li className="border-line bg-surface2/40 flex items-center gap-2.5 rounded-lg border px-2.5 py-2">
      <PlaylistThumbnail src={item.thumbnail_url} videoId={item.video_id} />
      <div className="min-w-0 flex-1">
        <p className="text-ink line-clamp-2 text-xs leading-snug font-medium" title={title}>
          {title}
        </p>
        <p className="text-muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
          <span>#{item.index + 1}</span>
          {duration ? (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              {duration}
            </span>
          ) : null}
        </p>
      </div>
    </li>
  );
}

/**
 * Render the compact saved-playlist sync panel.
 *
 * Args:
 *   courseId: Active course id.
 *   onToast: Optional toast callback for check completion/failure feedback.
 *
 * Returns:
 *   A panel with loading/error/empty states, a check button, and per-playlist
 *   rows with "Add new videos" navigation when new items are found.
 */
export function PlaylistSyncPanel({ courseId, onToast }: PlaylistSyncPanelProps) {
  const navigate = useNavigate();
  const [playlists, setPlaylists] = useState<SavedPlaylist[] | null>(null);
  const [result, setResult] = useState<PlaylistCheckPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const courseRef = useRef(courseId);

  // Load saved playlists on mount, course change, and Retry.
  useEffect(() => {
    courseRef.current = courseId;
    let cancelled = false;
    setPlaylists(null);
    setResult(null);
    setLoading(true);
    setLoadError(null);
    setCheckError(null);
    setChecking(false);

    api
      .listPlaylists(courseId)
      .then((payload) => {
        if (cancelled) return;
        setPlaylists(payload.playlists);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(messageOf(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [courseId, reloadNonce]);

  async function runCheck() {
    if (checking || loading) return;
    const requestedCourse = courseId;
    setChecking(true);
    setCheckError(null);
    try {
      const payload = await api.checkPlaylists(requestedCourse);
      if (courseRef.current !== requestedCourse) return;
      setResult(payload);
      const failed = payload.playlists.filter((playlist) => Boolean(playlist.error)).length;
      if (payload.count > 0) {
        onToast?.(
          `Found ${payload.count} new video${payload.count === 1 ? "" : "s"} across saved playlists.`,
          failed > 0 ? "info" : "success",
        );
      } else if (failed > 0) {
        onToast?.(`Checked playlists; ${failed} could not be checked.`, "error");
      } else {
        onToast?.("All saved playlists are up to date.", "info");
      }
    } catch (error: unknown) {
      if (courseRef.current !== requestedCourse) return;
      const message = messageOf(error);
      setCheckError(message);
      onToast?.(message, "error");
    } finally {
      if (courseRef.current === requestedCourse) setChecking(false);
    }
  }

  if (loading && playlists === null && !loadError) {
    return (
      <section
        className="panel text-muted flex items-center gap-2 px-4 py-3 text-xs sm:px-5"
        aria-label="Playlist sync"
        role="status"
      >
        <Spinner className="h-3.5 w-3.5" /> Loading saved playlists…
      </section>
    );
  }

  if (loadError && playlists === null) {
    return (
      <section className="panel px-4 py-3 sm:px-5" aria-label="Playlist sync">
        <div className="flex flex-wrap items-center gap-2">
          <p
            role="alert"
            className="tint-rose min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs leading-relaxed"
          >
            Could not load saved playlists: {loadError}
          </p>
          <button
            type="button"
            className="btn-ghost shrink-0 !px-2.5 !py-1.5 text-xs"
            onClick={() => setReloadNonce((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  const rows: Array<SavedPlaylist | PlaylistSyncItem> = result
    ? result.playlists
    : (playlists ?? []);

  if (rows.length === 0 && !checking) {
    return (
      <section className="panel px-4 py-3.5 sm:px-5" aria-label="Playlist sync">
        <p className="eyebrow">Playlist sync</p>
        <p className="text-muted mt-1 flex items-start gap-1.5 text-xs leading-relaxed">
          <ListMusic
            className="text-faint mt-0.5 h-3.5 w-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          No saved playlists yet. Add a YouTube playlist from the YouTube / playlist tab, then
          check back here for newly added videos.
        </p>
      </section>
    );
  }

  const playlistCount = rows.length;
  const failedCount = result
    ? result.playlists.filter((playlist) => Boolean(playlist.error)).length
    : 0;

  return (
    <section className="panel overflow-hidden" aria-label="Playlist sync">
      <div className="flex flex-wrap items-start gap-3 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Playlist sync</p>
          <h3 className="text-ink mt-1 text-base font-semibold">Check saved playlists</h3>
          <p className="text-muted mt-1 text-xs leading-relaxed">
            Re-check saved YouTube playlists for videos added after you first selected them.
          </p>
        </div>
        <button
          type="button"
          className="btn-primary shrink-0 !py-2 text-xs"
          disabled={checking || loading}
          onClick={() => void runCheck()}
          title="Check every saved playlist for new videos"
        >
          {checking ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          {checking ? "Checking…" : "Check playlists for new videos"}
        </button>
      </div>

      {result ? (
        <div
          className="border-line bg-surface2/40 border-t px-4 py-2.5 text-xs sm:px-5"
          role="status"
          aria-live="polite"
        >
          {result.count > 0 ? (
            <span className="text-ink font-medium">
              Found {result.count} new video{result.count === 1 ? "" : "s"} across{" "}
              {playlistCount} saved playlist{playlistCount === 1 ? "" : "s"}
              {failedCount > 0 ? ` (${failedCount} could not be checked)` : ""}.
            </span>
          ) : failedCount > 0 ? (
            <span className="text-roseink">
              {failedCount} playlist{failedCount === 1 ? "" : "s"} could not be checked.
            </span>
          ) : (
            <span className="text-muted">
              All {playlistCount} saved playlist{playlistCount === 1 ? "" : "s"} up to date.
            </span>
          )}
        </div>
      ) : null}

      {checkError ? (
        <div className="border-line border-t px-4 py-3 sm:px-5">
          <p
            role="alert"
            className="tint-rose rounded-lg border px-3 py-2 text-xs leading-relaxed"
          >
            {checkError}
          </p>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <p className="text-muted border-line border-t px-4 py-4 text-xs sm:px-5">
          No saved playlists to show.
        </p>
      ) : (
        <ul className="divide-line divide-y border-t border-line">
          {rows.map((playlist) => {
            const syncRow = isSyncRow(playlist);
            const newItems = syncRow ? playlist.new_items : [];
            const error = syncRow ? playlist.error : undefined;
            const title = playlist.title.trim() || "Untitled playlist";
            return (
              <li key={playlist.id} className="px-4 py-3.5 sm:px-5">
                <div className="flex flex-wrap items-start gap-2.5">
                  <div className="min-w-0 flex-1">
                    <a
                      href={playlist.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-ink hover:text-accentink inline-flex max-w-full items-center gap-1.5 text-sm font-medium hover:underline"
                      title={`Open playlist on YouTube: ${title}`}
                    >
                      <span className="truncate">{title}</span>
                      <ExternalLink
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </a>
                    <p className="text-muted mt-0.5 truncate text-xs" title={playlist.url}>
                      {playlist.url}
                    </p>
                    <p className="text-faint mt-0.5 text-[11px]">
                      Last checked:{" "}
                      <time
                        dateTime={playlist.last_checked_at ?? undefined}
                        title={playlist.last_checked_at ?? undefined}
                      >
                        {formatCheckedAt(playlist.last_checked_at)}
                      </time>
                    </p>
                  </div>

                  {newItems.length > 0 ? (
                    <button
                      type="button"
                      className="btn-primary shrink-0 !px-3 !py-1.5 text-xs"
                      onClick={() =>
                        navigate(`/courses/${courseId}/select`, {
                          state: { items: newItems, url: playlist.url },
                        })
                      }
                      title="Choose which new videos to add to this course"
                    >
                      Add new videos
                    </button>
                  ) : syncRow && !error ? (
                    <span className="chip tint-green shrink-0">Up to date</span>
                  ) : null}
                </div>

                {error ? (
                  <p role="alert" className="text-roseink mt-2 text-xs leading-relaxed">
                    Could not check playlist: {error}
                  </p>
                ) : null}

                {newItems.length > 0 ? (
                  <ul
                    className="mt-2.5 space-y-1.5"
                    aria-label={`New videos in ${title}`}
                  >
                    {newItems.map((item) => (
                      <PlaylistNewItem key={item.video_id} item={item} />
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
