"""YouTube adapter built on yt-dlp.

yt-dlp runs as a subprocess so network behavior stays isolated and tests can
inject a fake command runner. Every call passes a timeout (a hung download
must not wedge the single worker thread forever), separates options from the
URL with ``--`` (a URL is data, never flags), and classifies failures into
transient (retry the stage) vs permanent (park the job).
"""

from __future__ import annotations

import json
import logging
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, cast
from urllib.parse import quote

from ..domain.errors import PermanentError, TransientError
from ..domain.models import PlaylistItem

logger = logging.getLogger(__name__)


class CommandRunner(Protocol):
    """Runs one external command; faked in tests to avoid the network."""

    def run(
        self, args: Sequence[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[str]: ...


class SubprocessRunner:
    """Real runner used by the app; timeouts and missing binaries are domain errors."""

    def run(
        self, args: Sequence[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[str]:
        try:
            return subprocess.run(
                list(args),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise TransientError(f"command timed out after {timeout}s: {args[0]}") from exc
        except FileNotFoundError as exc:
            raise PermanentError(
                f"{args[0]} is not installed or not on PATH; install yt-dlp"
            ) from exc


@dataclass(frozen=True)
class VideoInfo:
    """Metadata needed to segment a video into topics."""

    video_id: str
    title: str
    duration_s: float | None
    chapters: tuple[tuple[float, float, str], ...]


@dataclass(frozen=True)
class _CaptionTrack:
    """The single English caption track chosen from a player payload."""

    video_id: str
    lang: str
    url: str


# Bounded waits: metadata is quick, media downloads may legitimately be long
# for full-length lectures on slow links, but never unbounded.
_METADATA_TIMEOUT_S = 120.0
_CAPTIONS_TIMEOUT_S = 600.0
_DOWNLOAD_TIMEOUT_S = 1800.0
# Parallel DASH/HLS fragments inside one file download (--concurrent-fragments).
# Modest on purpose: with a few download workers this caps fragment streams
# at ~32, which saturates a typical link without tripping throttling.
_CONCURRENT_FRAGMENTS = "4"
# Pause between requests inside every yt-dlp invocation (--sleep-requests):
# bursts of back-to-back requests are what trigger YouTube bot-checks.
_SLEEP_REQUESTS_S = "1"
# Process-wide pacing across all workers sharing this source:
# --sleep-requests only spaces requests inside one subprocess, so parallel
# subtitle/media workers could still burst together and earn 429s. Start
# invocations at most this often, and after any 429/bot-check pause every
# new invocation (exponentially, capped) instead of letting each worker
# retry independently into YouTube's throttle window.
_MIN_INVOCATION_INTERVAL_S = 2.0
_RATE_LIMIT_COOLDOWN_S = 60.0
_MAX_RATE_LIMIT_COOLDOWN_S = 600.0
_RATE_LIMIT_TOKENS = (
    "429",
    "too many requests",
    "sign in to confirm",
    "not a bot",
    "rate-limit",
    "rate limit",
)
# Direct timedtext fetches (one per video, see captions()): bounded like
# every other network call, with a browser-ish UA because timedtext wants
# one. The legacy yt-dlp captions path additionally sleeps before each
# subtitle download (--sleep-subtitles).
_CAPTION_FETCH_TIMEOUT_S = 120.0
_CAPTION_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
_SLEEP_SUBTITLES_S = "5"
# The video_info payload already lists every caption track; caching the one
# chosen English track per URL lets captions() skip a second player
# extraction. Bounded FIFO: workers ask immediately after video_info(), so
# a small cache is plenty and cannot grow without limit.
_CAPTION_CACHE_MAX = 128


def _newest(out_dir: Path, pattern: str) -> Path | None:
    """Most recently modified file matching ``pattern`` (fresh beats stale)."""
    files = [path for path in out_dir.glob(pattern) if path.is_file()]
    if not files:
        return None
    return max(files, key=lambda path: path.stat().st_mtime)


def _vtt_url(formats: object) -> str | None:
    """First ``vtt`` URL in a caption track's format list, if any."""
    if not isinstance(formats, list):
        return None
    for fmt in formats:
        url = fmt.get("url") if isinstance(fmt, dict) else None
        if isinstance(fmt, dict) and fmt.get("ext") == "vtt" and isinstance(url, str):
            return url
    return None


def _choose_english_caption(payload: dict[str, Any]) -> _CaptionTrack | None:
    """Pick the one English caption track worth a single timedtext request.

    Preference: creator-uploaded English first (human-checked), then the
    auto-generated original (``en-orig``), then any other English track.
    Never fetch a translated track when the original exists: for an
    English lecture ``en`` and ``en-orig`` are the same text, and fetching
    both (as ``--sub-langs "en.*"`` used to) doubles timedtext requests
    while translated tracks draw the strictest rate limits.
    """
    video_id = str(payload.get("id") or "video")
    raw_subtitles = payload.get("subtitles")
    subtitles: dict[str, Any] = raw_subtitles if isinstance(raw_subtitles, dict) else {}
    raw_automatic = payload.get("automatic_captions")
    automatic: dict[str, Any] = raw_automatic if isinstance(raw_automatic, dict) else {}
    manual_order = ["en"] + [lang for lang in sorted(subtitles) if lang.startswith("en-")]
    for lang in manual_order:
        url = _vtt_url(subtitles.get(lang))
        if url:
            return _CaptionTrack(video_id, lang, url)
    auto_order = ["en-orig", "en"] + [
        lang
        for lang in sorted(automatic)
        if lang.startswith("en-") and lang not in ("en-orig", "en")
    ]
    for lang in auto_order:
        url = _vtt_url(automatic.get(lang))
        if url:
            return _CaptionTrack(video_id, lang, url)
    return None


# Deterministic 16:9 preview used when yt-dlp's flat playlist omits thumbnails.
_YOUTUBE_THUMBNAIL_TEMPLATE = "https://i.ytimg.com/vi/{video_id}/mqdefault.jpg"


def _playlist_thumbnail(entry: Mapping[str, Any], video_id: str) -> str | None:
    """Best preview image URL for one flat-playlist entry.

    Prefers an explicit ``thumbnail`` URL, then the largest listed entry in
    ``thumbnails``, and finally YouTube's deterministic mqdefault image. The
    fallback keeps the selection UI useful even though flat playlists rarely
    include preview images; None is returned only when there is no video id.
    """
    direct = entry.get("thumbnail")
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    raw_thumbnails = entry.get("thumbnails")
    best_url: str | None = None
    best_score = -1.0
    if isinstance(raw_thumbnails, list):
        for thumb in raw_thumbnails:
            if not isinstance(thumb, dict):
                continue
            url = thumb.get("url")
            if not isinstance(url, str) or not url.strip():
                continue
            width = thumb.get("width")
            height = thumb.get("height")
            if isinstance(width, (int, float)) and isinstance(height, (int, float)):
                score = float(width) * float(height)
            elif isinstance(width, (int, float)):
                score = float(width)
            elif isinstance(height, (int, float)):
                score = float(height)
            else:
                score = 0.0
            # Strictly greater keeps the first URL on ties for determinism.
            if best_url is None or score > best_score:
                best_url = url.strip()
                best_score = score
    if best_url:
        return best_url
    if not video_id:
        return None
    return _YOUTUBE_THUMBNAIL_TEMPLATE.format(video_id=quote(video_id, safe=""))


def _cookie_header_from_file(path: Path) -> str:
    """Cookie header from a Netscape cookies.txt for youtube.com domains."""
    parts: list[str] = []
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not line or line.startswith("#"):
            continue
        fields = line.split("\t")
        if len(fields) < 7:
            continue
        domain, name, value = fields[0], fields[5], fields[6]
        if "youtube.com" in domain:
            parts.append(f"{name}={value}")
    return "; ".join(parts)


class YouTubeSource:
    """Thin yt-dlp wrapper: playlist enumeration, metadata, captions, media."""

    def __init__(
        self,
        runner: CommandRunner | None = None,
        executable: str = "yt-dlp",
        cookies_from_browser: str | None = None,
        cookies_file: str | None = None,
        proxies: Sequence[str] | None = None,
        proxy_rotate_every: int = 4,
        min_interval_s: float = _MIN_INVOCATION_INTERVAL_S,
        rate_limit_cooldown_s: float = _RATE_LIMIT_COOLDOWN_S,
        max_rate_limit_cooldown_s: float = _MAX_RATE_LIMIT_COOLDOWN_S,
        subtitle_reset_s: float = 900.0,
        caption_fetcher: Callable[[str, Mapping[str, str]], bytes] | None = None,
    ) -> None:
        self._runner = runner or SubprocessRunner()
        self._executable = executable
        self._cookies_from_browser = cookies_from_browser
        self._cookies_file = cookies_file
        self._proxies = list(proxies or [])
        self._proxy_rotate_every = max(1, proxy_rotate_every)
        self._invocation_count = 0
        self._proxy_lock = threading.Lock()
        # Shared gate state (see _wait_for_gate/_record_outcome). One
        # YouTubeSource serves every pool, so this is where cross-worker
        # pacing has to live; per-job retry backoff alone cannot see that
        # another worker is currently being throttled.
        self._min_interval_s = max(0.0, min_interval_s)
        self._rate_limit_cooldown_s = max(0.0, rate_limit_cooldown_s)
        self._max_rate_limit_cooldown_s = max(
            self._rate_limit_cooldown_s, max_rate_limit_cooldown_s
        )
        self._gate_lock = threading.Lock()
        self._next_invocation_at = 0.0
        # Cooldowns are per request kind: timedtext throttling must not
        # stall media downloads (different endpoint, no shared quota —
        # measured: audio/video kept flowing through subtitle blocks).
        self._subs_cooldown_until = 0.0
        self._other_cooldown_until = 0.0
        # Separate streaks per request kind: metadata successes must not
        # reset the subtitle escalation (timedtext has its own, longer
        # quota window; resetting on every video_info success kept the
        # pause pinned at 60s while timedtext stayed throttled).
        self._subtitle_streak = 0
        self._other_streak = 0
        # Timedtext quota latch: the first 429 stops subtitle attempts for
        # ``subtitle_reset_s`` (measured ~15-minute window), then attempts
        # resume until the next 429 re-latches. Probing a shut quota only
        # extends the block, and good auto-captions are not worth stalls
        # when GPU ASR agrees with them ~93% word-for-word.
        self._subtitle_reset_s = max(0.0, subtitle_reset_s)
        self._subtitles_exhausted_until = 0.0
        # Direct timedtext fetching (see captions()); injected in tests so
        # no network is needed. None here means the urllib default below.
        self._caption_fetcher = caption_fetcher
        self._caption_tracks: dict[str, _CaptionTrack | None] = {}
        self._caption_cache_lock = threading.Lock()

    def _next_proxy(self) -> str | None:
        """Round-robin proxy, advancing every ``proxy_rotate_every`` invocations.

        One invocation (one yt-dlp subprocess) uses one proxy for all its
        internal requests — consistency within a download matters more than
        per-HTTP-request rotation, which would also break session cookies.
        """
        if not self._proxies:
            return None
        with self._proxy_lock:
            index = (self._invocation_count // self._proxy_rotate_every) % len(self._proxies)
            self._invocation_count += 1
            return self._proxies[index]

    def _with_common_flags(self, args: Sequence[str]) -> list[str]:
        """Insert rate-limit, proxy, and cookie flags before ``--``.

        --sleep-requests keeps every invocation polite (YouTube has no
        published quota for yt-dlp; bursts trigger bot-checks). Browser
        cookies, when configured, are the standard escape from the bot-check
        under load; they are read locally by yt-dlp and never leave via this app.
        Proxy rotation is opt-in via configured proxy URLs; note cookies and
        rotating IPs can conflict (sessions look IP-bound to YouTube), so
        prefer one strategy at a time.
        """
        common_args: list[str] = ["--sleep-requests", _SLEEP_REQUESTS_S]
        proxy = self._next_proxy()
        if proxy:
            common_args += ["--proxy", proxy]
        if self._cookies_from_browser:
            common_args += ["--cookies-from-browser", self._cookies_from_browser]
        if self._cookies_file:
            common_args += ["--cookies", self._cookies_file]
        if "--" in args:
            index = list(args).index("--")
            return [*args[:index], *common_args, *args[index:]]
        return [*args, *common_args]

    @property
    def subtitles_exhausted(self) -> bool:
        """True while the timedtext quota latch is active (until its reset)."""
        return time.monotonic() < self._subtitles_exhausted_until

    def _wait_for_gate(self, kind: str = "other") -> None:
        """Reserve the next invocation start slot and wait until it arrives.

        The reservation happens under the lock but the sleep does not, so
        long downloads never serialize behind the gate; only their starts
        are spaced (shared ≥``min_interval``), plus any cooldown earned by
        this request kind. Cooldowns are per-kind: a subtitle block never
        delays media starts, and the shared spacing advances from the last
        start — not from a cooldown — so kinds cannot push each other out.
        """
        with self._gate_lock:
            now = time.monotonic()
            cooldown = self._subs_cooldown_until if kind == "subs" else self._other_cooldown_until
            start_at = max(now, self._next_invocation_at, cooldown)
            self._next_invocation_at = max(now, self._next_invocation_at) + self._min_interval_s
        delay_s = start_at - now
        if delay_s > 0:
            logger.info("yt-dlp pacing: waiting %.1fs before next invocation", delay_s)
            time.sleep(delay_s)

    def _record_success(self, kind: str = "other") -> None:
        """Reset one kind's rate-limit streak after a successful request."""
        with self._gate_lock:
            if kind == "subs":
                self._subtitle_streak = 0
            else:
                self._other_streak = 0

    def _record_rate_limit_text(self, text: str, kind: str = "other") -> None:
        """Extend this kind's cooldown if ``text`` signals 429/bot-check.

        Consecutive failures of one kind lengthen the pause (60s doubling
        to a 10-minute cap, matching the job-level backoff); the kinds'
        streaks — and now their cooldowns — are independent so metadata
        successes cannot shorten a subtitle cooldown and a subtitle block
        cannot stall media downloads. The first subtitle rate-limit also
        latches ``subtitles_exhausted`` until the reset window passes
        (see ``captions``). Shared by yt-dlp outcomes and direct timedtext
        fetches so both pace the same gate.
        """
        lowered = text.lower()
        if not any(token in lowered for token in _RATE_LIMIT_TOKENS):
            return
        with self._gate_lock:
            if kind == "subs":
                self._subtitle_streak += 1
                consecutive = self._subtitle_streak
            else:
                self._other_streak += 1
                consecutive = self._other_streak
            delay_s = min(
                self._max_rate_limit_cooldown_s,
                self._rate_limit_cooldown_s * 2 ** (consecutive - 1),
            )
            resume_at = time.monotonic() + delay_s
            if kind == "subs":
                self._subs_cooldown_until = max(self._subs_cooldown_until, resume_at)
                first_exhaustion = time.monotonic() >= self._subtitles_exhausted_until
                self._subtitles_exhausted_until = max(
                    self._subtitles_exhausted_until,
                    time.monotonic() + self._subtitle_reset_s,
                )
            else:
                self._other_cooldown_until = max(self._other_cooldown_until, resume_at)
                first_exhaustion = False
        logger.warning(
            "rate limit response (%s streak %d); pausing new invocations %.0fs",
            kind,
            consecutive,
            delay_s,
        )
        if first_exhaustion:
            logger.warning(
                "subtitle quota exhausted; remaining videos will use media + ASR "
                "until subtitles retry in %.0fs",
                self._subtitle_reset_s,
            )

    def _record_outcome(
        self, result: subprocess.CompletedProcess[str], kind: str = "other"
    ) -> None:
        """Feed one yt-dlp invocation's outcome into the shared gate."""
        if result.returncode == 0:
            self._record_success(kind)
            return
        self._record_rate_limit_text(result.stderr or "", kind)

    def _run(
        self, args: Sequence[str], *, timeout: float | None, kind: str = "other"
    ) -> subprocess.CompletedProcess[str]:
        """Run one gated yt-dlp invocation: common flags, pacing, outcome."""
        full_args = self._with_common_flags(args)
        self._wait_for_gate(kind)
        result = self._runner.run(full_args, timeout=timeout)
        self._record_outcome(result, kind)
        return result

    def _cache_caption_track(self, url: str, track: _CaptionTrack | None) -> None:
        """Remember the chosen track (or its absence) for a video URL."""
        with self._caption_cache_lock:
            self._caption_tracks[url] = track
            while len(self._caption_tracks) > _CAPTION_CACHE_MAX:
                oldest = next(iter(self._caption_tracks))
                del self._caption_tracks[oldest]

    def _known_caption_track(self, url: str) -> _CaptionTrack | None:
        """Chosen track for ``url``, fetching its player payload once if needed.

        ``video_info()`` normally caches the choice already (same payload);
        standalone captions() calls (backfill after a lost artifact) pay one
        metadata invocation here instead of a full subtitle re-extraction.
        """
        with self._caption_cache_lock:
            if url in self._caption_tracks:
                return self._caption_tracks[url]
        track = _choose_english_caption(self._info_payload(url))
        self._cache_caption_track(url, track)
        return track

    def _default_caption_fetch(self, url: str, headers: Mapping[str, str]) -> bytes:
        """Plain HTTPS GET for one timedtext track (stdlib only)."""
        request = urllib.request.Request(url, headers=dict(headers))
        with urllib.request.urlopen(request, timeout=_CAPTION_FETCH_TIMEOUT_S) as response:
            body: bytes = response.read()
            return body

    def _fetch_caption(self, url: str) -> bytes:
        """Fetch one timedtext track through the same gate as yt-dlp calls.

        A 429 here feeds the global cooldown exactly like a subprocess
        failure, and surfaces as a transient error containing "429" so the
        job-level rate-limit budget (12 attempts) applies to it.
        """
        headers: dict[str, str] = {"User-Agent": _CAPTION_USER_AGENT}
        self._wait_for_gate("subs")
        try:
            if self._cookies_file:
                cookie = _cookie_header_from_file(Path(self._cookies_file))
                if cookie:
                    headers["Cookie"] = cookie
            fetcher = self._caption_fetcher or self._default_caption_fetch
            body = fetcher(url, headers)
        except urllib.error.HTTPError as exc:
            self._record_rate_limit_text(f"HTTP {exc.code}", "subs")
            raise TransientError(f"timedtext HTTP Error {exc.code}: {exc.reason}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise TransientError(f"timedtext fetch failed: {exc}") from exc
        self._record_success("subs")
        if not body:
            raise TransientError("timedtext fetch returned an empty body")
        return body

    def playlist_items(self, url: str) -> list[PlaylistItem]:
        """Every entry of a playlist (or the single video) without downloading.

        Args:
            url: Video or playlist URL (passed after ``--``, never as flags).

        Returns:
            Playlist items in playlist order; a single video yields one item.

        Raises:
            TransientError: Network/429/5xx from yt-dlp (retryable).
            PermanentError: yt-dlp missing, invalid output, or a dead URL.
        """
        payload = self._json(
            [
                self._executable,
                "--flat-playlist",
                "--dump-single-json",
                "--no-warnings",
                "--",
                url,
            ],
            timeout=_METADATA_TIMEOUT_S,
        )
        entries = payload.get("entries")
        if not isinstance(entries, list):
            # A single video URL returns the video object itself, not a playlist.
            entries = [payload] if payload.get("id") else []
        logger.info("yt-dlp enumerated %d video(s) at %s", len(entries), url)
        items: list[PlaylistItem] = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            video_id = entry.get("id")
            if not video_id:
                continue
            items.append(
                PlaylistItem(
                    index=len(items),
                    video_id=str(video_id),
                    title=str(entry.get("title") or video_id),
                    duration_s=entry.get("duration"),
                    thumbnail_url=_playlist_thumbnail(entry, str(video_id)),
                )
            )
        return items

    def _info_payload(self, url: str) -> dict[str, Any]:
        """Full player payload for one video (metadata + caption tracks)."""
        return self._json(
            [self._executable, "--dump-single-json", "--no-warnings", "--skip-download", "--", url],
            timeout=_METADATA_TIMEOUT_S,
        )

    def video_info(self, url: str) -> VideoInfo:
        """Title, duration, and chapters for one video.

        Args:
            url: Video URL.

        Returns:
            Metadata with chapters as ``(start_s, end_s, title)`` tuples.

        Raises:
            PermanentError: No video id or malformed chapters in the payload.
            TransientError: Network/429/5xx from yt-dlp (retryable).
        """
        payload = self._info_payload(url)
        video_id = payload.get("id")
        if not video_id:
            raise PermanentError("yt-dlp returned no video id for the requested URL")
        try:
            chapters = tuple(
                (float(chapter["start_time"]), float(chapter["end_time"]), str(chapter["title"]))
                for chapter in payload.get("chapters") or []
                if isinstance(chapter, dict)
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise PermanentError(f"yt-dlp returned malformed chapters: {exc}") from exc
        # The same payload lists every caption track: cache the single
        # chosen English one now so captions() needs no second extraction.
        self._cache_caption_track(url, _choose_english_caption(payload))
        return VideoInfo(
            video_id=str(video_id),
            title=str(payload.get("title") or video_id),
            duration_s=payload.get("duration"),
            chapters=chapters,
        )

    def captions(self, url: str, out_dir: Path) -> Path | None:
        """Fetch the one preferred English caption track as VTT, if any.

        Preference (see ``_choose_english_caption``): creator-uploaded
        English, then auto-generated ``en-orig``, then other English. The
        track URL comes from the ``video_info()`` payload already fetched,
        so the common path is a single gated timedtext GET — no second
        player extraction and no duplicate translated-track request.
        Browser-cookie mode keeps the legacy yt-dlp download, because only
        yt-dlp can read the browser's cookie store. While the timedtext
        quota latch is active (``subtitles_exhausted``), returns None
        immediately: the caller falls back to media + ASR instead of
        probing a shut quota; attempts resume when the reset window passes.

        Args:
            url: Video URL.
            out_dir: Directory for the subtitle file (created if needed).

        Returns:
            Path of the written VTT file, or None when no English track exists.

        Raises:
            TransientError: Timedtext/metadata request failed (429, network);
                the caller retries the stage.
        """
        out_dir.mkdir(parents=True, exist_ok=True)
        if self.subtitles_exhausted:
            logger.info("yt-dlp captions for %s: subtitle quota exhausted, using ASR path", url)
            return None
        if self._cookies_from_browser:
            return self._captions_via_ytdlp(url, out_dir)
        track = self._known_caption_track(url)
        if track is None:
            logger.info("yt-dlp captions for %s: none found", url)
            return None
        body = self._fetch_caption(track.url)
        captions_path = out_dir / f"{track.video_id}.{track.lang}.vtt"
        captions_path.write_bytes(body)
        logger.info("yt-dlp captions for %s: %s (direct timedtext)", url, captions_path.name)
        return captions_path

    def _captions_via_ytdlp(self, url: str, out_dir: Path) -> Path | None:
        """Legacy subtitle download via yt-dlp (browser-cookie mode only).

        Picks the most recently modified VTT so a stale partial download from
        an earlier attempt cannot shadow the fresh track.
        """
        result = self._run(
            [
                self._executable,
                "--skip-download",
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs",
                "en.*",
                "--sleep-subtitles",
                _SLEEP_SUBTITLES_S,
                "--sub-format",
                "vtt",
                "--no-warnings",
                "-o",
                str(out_dir / "%(id)s.%(ext)s"),
                "--",
                url,
            ],
            timeout=_CAPTIONS_TIMEOUT_S,
            kind="subs",
        )
        if result.returncode != 0:
            raise _command_error(result)
        captions_path = _newest(out_dir, "*.vtt")
        logger.info(
            "yt-dlp captions for %s: %s",
            url,
            captions_path.name if captions_path else "none found",
        )
        return captions_path

    def audio(self, url: str, out_dir: Path) -> Path:
        """Download the audio track (for ASR) into ``out_dir``.

        Args:
            url: Video URL.
            out_dir: Directory for the audio file (created if needed).

        Returns:
            Path of the downloaded audio file.

        Raises:
            PermanentError: yt-dlp produced no audio file.
        """
        out_dir.mkdir(parents=True, exist_ok=True)
        result = self._run(
            [
                self._executable,
                "-x",
                "--audio-format",
                "m4a",
                "--concurrent-fragments",
                _CONCURRENT_FRAGMENTS,
                "--no-warnings",
                "-o",
                str(out_dir / "%(id)s.%(ext)s"),
                "--",
                url,
            ],
            timeout=_DOWNLOAD_TIMEOUT_S,
        )
        if result.returncode != 0:
            raise _command_error(result)
        path = _newest(out_dir, "*.m4a") or _newest(out_dir, "*.mp3")
        if path is None:
            raise PermanentError("yt-dlp audio download produced no audio file")
        logger.info("yt-dlp audio downloaded: %s (%.1f MB)", path, path.stat().st_size / 1e6)
        return path

    def video(self, url: str, out_dir: Path, max_height: int = 480) -> Path:
        """Download a low-resolution video (for the visual pass) into ``out_dir``.

        Args:
            url: Video URL.
            out_dir: Directory for the video file (created if needed).
            max_height: Maximum video height in pixels.

        Returns:
            Path of the downloaded mp4 file.

        Raises:
            PermanentError: yt-dlp produced no video file.
        """
        out_dir.mkdir(parents=True, exist_ok=True)
        result = self._run(
            [
                self._executable,
                "-f",
                f"bv*[height<={max_height}]+ba/b[height<={max_height}]",
                "--merge-output-format",
                "mp4",
                "--concurrent-fragments",
                _CONCURRENT_FRAGMENTS,
                "--no-warnings",
                "-o",
                str(out_dir / "%(id)s.%(ext)s"),
                "--",
                url,
            ],
            timeout=_DOWNLOAD_TIMEOUT_S,
        )
        if result.returncode != 0:
            raise _command_error(result)
        path = _newest(out_dir, "*.mp4")
        if path is None:
            raise PermanentError("yt-dlp video download produced no video file")
        logger.info(
            "yt-dlp video downloaded (max %dp): %s (%.1f MB)",
            max_height,
            path,
            path.stat().st_size / 1e6,
        )
        return path

    def _json(self, args: Sequence[str], *, timeout: float | None) -> dict[str, Any]:
        """Run yt-dlp and parse its single-JSON output."""
        result = self._run(args, timeout=timeout)
        if result.returncode != 0:
            raise _command_error(result)
        try:
            payload = json.loads(result.stdout)
        except json.JSONDecodeError as exc:
            raise PermanentError(f"yt-dlp returned invalid JSON: {exc}") from exc
        if not isinstance(payload, dict):
            raise PermanentError("yt-dlp returned an unexpected JSON shape")
        return cast(dict[str, Any], payload)


# stderr fragments that mean retrying cannot help: the video is gone,
# private, age-gated, or rights-blocked. Everything else is treated as
# transient (bounded by the job retry budget) — a one-off process crash
# must not park a healthy video dead.
_PERMANENT_TOKENS = (
    "private video",
    "video unavailable",
    "video is unavailable",
    "video no longer available",
    "has been removed",
    "removed by",
    "age-restricted",
    "age restricted",
    "copyright",
    "HTTP Error 404",
    "404 not found",
    "this account",
    "terminated",
)

_TRANSIENT_TOKENS = (
    "429",
    "503",
    "sign in to confirm",
    "not a bot",
    "timed out",
    "timeout",
    "network",
    "connection",
    "temporarily",
    "eof occurred",
    "urlerror",
    "rate-limit",
    "rate limit",
)


def _command_error(result: subprocess.CompletedProcess[str]) -> Exception:
    """Classify a yt-dlp failure as transient (retry) or permanent (park).

    Only explicit "this video can never be fetched" signals are permanent.
    Unknown failures — including Windows NTSTATUS crashes such as
    3221225786 (0xC000013A, one-off DLL load failure) with empty stderr —
    are transient: the bounded retry budget parks truly broken cases soon
    enough, without killing healthy jobs on a glitch.
    """
    stderr = (result.stderr or "").strip()
    lowered = stderr.lower()
    code = result.returncode
    if any(token in lowered for token in _PERMANENT_TOKENS):
        return PermanentError(stderr or f"yt-dlp exited with {code}")
    # NTSTATUS/signal-style termination (negative, or >= 0xC0000000).
    crashed = code < 0 or code >= 0xC0000000
    if crashed or not stderr or any(token in lowered for token in _TRANSIENT_TOKENS):
        return TransientError(stderr or f"yt-dlp exited with {code}")
    return TransientError(stderr or f"yt-dlp exited with {code}")
