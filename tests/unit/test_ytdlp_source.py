"""Unit tests for the yt-dlp adapter using a fake command runner."""

import io
import json
import subprocess
import time
import urllib.error
from collections.abc import Sequence
from pathlib import Path

import pytest

from course_generator.domain.errors import PermanentError, TransientError
from course_generator.sources.ytdlp import YouTubeSource


class FakeRunner:
    """Returns one canned yt-dlp JSON payload, or a scripted failure."""

    def __init__(
        self,
        payload: dict | None = None,
        *,
        returncode: int = 0,
        stderr: str = "",
    ) -> None:
        self._payload = payload or {}
        self._returncode = returncode
        self._stderr = stderr

    def run(
        self, args: Sequence[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[str]:
        assert timeout is not None  # every yt-dlp call must be time-bounded
        return subprocess.CompletedProcess(
            args, self._returncode, stdout=json.dumps(self._payload), stderr=self._stderr
        )


def test_single_video_payload_is_one_item() -> None:
    source = YouTubeSource(FakeRunner({"id": "abc", "title": "Talk", "duration": 60}))

    items = source.playlist_items("https://youtu.be/abc")

    assert [item.video_id for item in items] == ["abc"]
    assert items[0].title == "Talk"


def test_playlist_payload_lists_entries() -> None:
    source = YouTubeSource(
        FakeRunner({"entries": [{"id": "a", "title": "A"}, {"id": "b", "title": "B"}]})
    )

    items = source.playlist_items("https://youtube.com/playlist?list=x")

    assert [item.video_id for item in items] == ["a", "b"]


def test_playlist_items_use_explicit_thumbnail() -> None:
    source = YouTubeSource(
        FakeRunner(
            {
                "entries": [
                    {
                        "id": "a",
                        "title": "A",
                        "thumbnail": "https://i.ytimg.com/vi/a/hqdefault.jpg",
                    }
                ]
            }
        )
    )

    items = source.playlist_items("https://youtube.com/playlist?list=x")

    assert items[0].thumbnail_url == "https://i.ytimg.com/vi/a/hqdefault.jpg"


def test_playlist_items_pick_largest_listed_thumbnail() -> None:
    source = YouTubeSource(
        FakeRunner(
            {
                "entries": [
                    {
                        "id": "a",
                        "title": "A",
                        "thumbnails": [
                            {"url": "https://img/small.jpg", "width": 120, "height": 68},
                            {"url": "https://img/large.jpg", "width": 480, "height": 270},
                            {"url": "https://img/medium.jpg", "width": 320, "height": 180},
                        ],
                    }
                ]
            }
        )
    )

    items = source.playlist_items("https://youtube.com/playlist?list=x")

    assert items[0].thumbnail_url == "https://img/large.jpg"


def test_playlist_items_fall_back_to_mqdefault_thumbnail() -> None:
    source = YouTubeSource(
        FakeRunner(
            {
                "entries": [
                    {"id": "a", "title": "A"},
                    {"id": "b", "title": "B", "thumbnail": "   "},
                ]
            }
        )
    )

    items = source.playlist_items("https://youtube.com/playlist?list=x")

    assert [item.thumbnail_url for item in items] == [
        "https://i.ytimg.com/vi/a/mqdefault.jpg",
        "https://i.ytimg.com/vi/b/mqdefault.jpg",
    ]


def test_single_video_payload_keeps_thumbnail() -> None:
    source = YouTubeSource(
        FakeRunner(
            {
                "id": "abc",
                "title": "Talk",
                "duration": 60,
                "thumbnail": "https://img/abc.jpg",
            }
        )
    )

    items = source.playlist_items("https://youtu.be/abc")

    assert items[0].thumbnail_url == "https://img/abc.jpg"


class RecordingRunner:
    """Captures argv and creates the expected output file in the -o directory."""

    def __init__(self, filename: str) -> None:
        self._filename = filename
        self.args: list[str] = []

    def run(
        self, args: Sequence[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[str]:
        self.args = list(args)
        out_template = Path(args[args.index("-o") + 1])
        (out_template.parent / self._filename).write_bytes(b"x")
        return subprocess.CompletedProcess(args, 0, stdout="", stderr="")


class ScriptedRunner:
    """Plays back scripted (returncode, stderr) outcomes, timing each start."""

    def __init__(self, outcomes: list[tuple[int, str]], filename: str = "video.en.vtt") -> None:
        self._outcomes = list(outcomes)
        self._filename = filename
        self.started_at: list[float] = []

    def run(
        self, args: Sequence[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[str]:
        assert timeout is not None
        self.started_at.append(time.monotonic())
        returncode, stderr = self._outcomes.pop(0)
        if returncode == 0:
            out_template = Path(args[args.index("-o") + 1])
            (out_template.parent / self._filename).write_bytes(b"x")
        return subprocess.CompletedProcess(args, returncode, stdout="", stderr=stderr)


def test_audio_download_uses_concurrent_fragments(tmp_path: Path) -> None:
    runner = RecordingRunner("video.m4a")
    source = YouTubeSource(runner)  # type: ignore[arg-type]

    path = source.audio("https://youtu.be/x", tmp_path)

    assert path.name == "video.m4a"
    index = runner.args.index("--concurrent-fragments")
    assert runner.args[index + 1] == "4"


def test_video_download_uses_concurrent_fragments(tmp_path: Path) -> None:
    runner = RecordingRunner("video.mp4")
    source = YouTubeSource(runner)  # type: ignore[arg-type]

    path = source.video("https://youtu.be/x", tmp_path)

    assert path.name == "video.mp4"
    index = runner.args.index("--concurrent-fragments")
    assert runner.args[index + 1] == "4"


def test_empty_stderr_crash_is_transient_not_permanent(tmp_path: Path) -> None:
    """Regression: a Windows NTSTATUS crash (0xC000013A = 3221225786) with no
    stderr parked a healthy job dead; unknown crashes must retry instead."""
    source = YouTubeSource(FakeRunner(returncode=3221225786, stderr=""))

    with pytest.raises(TransientError):
        source.captions("https://youtu.be/x", tmp_path)


def test_unavailable_video_is_permanent(tmp_path: Path) -> None:
    source = YouTubeSource(
        FakeRunner(returncode=1, stderr="ERROR: Private video. Sign in if you've been granted")
    )

    with pytest.raises(PermanentError):
        source.captions("https://youtu.be/x", tmp_path)


def test_bot_check_is_transient_not_permanent(tmp_path: Path) -> None:
    """YouTube's bot-check under parallel load must retry, not park dead."""
    source = YouTubeSource(
        FakeRunner(
            returncode=1,
            stderr="ERROR: Sign in to confirm you're not a bot. Use --cookies-from-browser",
        )
    )

    with pytest.raises(TransientError):
        source.captions("https://youtu.be/x", tmp_path)


def test_cookies_from_browser_flag_is_passed_when_configured(tmp_path: Path) -> None:
    runner = RecordingRunner("video.en.vtt")
    source = YouTubeSource(runner, cookies_from_browser="chrome")  # type: ignore[arg-type]

    source.captions("https://youtu.be/x", tmp_path)

    index = runner.args.index("--cookies-from-browser")
    assert runner.args[index + 1] == "chrome"
    # Cookies go before the "--" separator so the URL stays data.
    assert runner.args.index("--") > index


def test_every_invocation_sleeps_between_requests(tmp_path: Path) -> None:
    """Staying polite with YouTube: --sleep-requests on every yt-dlp call."""
    runner = RecordingRunner("video.en.vtt")
    # Browser-cookie mode keeps the legacy yt-dlp captions invocation.
    source = YouTubeSource(runner, cookies_from_browser="edge")  # type: ignore[arg-type]

    source.captions("https://youtu.be/x", tmp_path)

    index = runner.args.index("--sleep-requests")
    assert runner.args[index + 1] == "1"
    assert runner.args.index("--") > index


def test_proxy_rotates_every_four_invocations(tmp_path: Path) -> None:
    runner = RecordingRunner("video.en.vtt")
    source = YouTubeSource(
        runner,  # type: ignore[arg-type]
        cookies_from_browser="edge",  # legacy captions path: one invocation per call
        proxies=["http://p1:8080", "http://p2:8080"],
        proxy_rotate_every=4,
        min_interval_s=0.0,  # pacing is covered separately; keep this test instant
    )

    seen: list[str] = []
    for _ in range(9):
        source.captions("https://youtu.be/x", tmp_path)
        index = runner.args.index("--proxy")
        seen.append(runner.args[index + 1])

    assert seen == ["http://p1:8080"] * 4 + ["http://p2:8080"] * 4 + ["http://p1:8080"]


class FakeFetcher:
    """Direct timedtext fetcher stand-in: records calls, optionally fails."""

    def __init__(self, errors: list[Exception] | None = None) -> None:
        self.calls: list[tuple[str, dict[str, str], float]] = []
        self._errors = list(errors or [])

    def __call__(self, url: str, headers: dict[str, str]) -> bytes:
        self.calls.append((url, dict(headers), time.monotonic()))
        if self._errors:
            raise self._errors.pop(0)
        return b"WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n"


def _payload(subtitles: dict | None = None, automatic: dict | None = None) -> dict:
    return {
        "id": "vid1",
        "title": "Talk",
        "duration": 60,
        "subtitles": subtitles or {},
        "automatic_captions": automatic or {},
    }


def _track(url: str) -> list[dict]:
    return [{"ext": "vtt", "url": url}]


def test_cookies_file_header_is_sent_on_direct_fetch(tmp_path: Path) -> None:
    cookies = tmp_path / "cookies.txt"
    cookies.write_text(".youtube.com\tTRUE\t/\tFALSE\t0\tsession\tabc123\n", encoding="utf-8")
    fetcher = FakeFetcher()
    source = YouTubeSource(
        FakeRunner(_payload(automatic={"en-orig": _track("https://t/orig")})),
        cookies_file=str(cookies),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
    )

    path = source.captions("https://youtu.be/x", tmp_path / "subs")

    assert path is not None
    assert fetcher.calls[0][1].get("Cookie") == "session=abc123"


def test_captions_prefer_uploaded_english_over_auto(tmp_path: Path) -> None:
    """Uploaded English wins; exactly one timedtext request is made."""
    fetcher = FakeFetcher()
    source = YouTubeSource(
        FakeRunner(
            _payload(
                subtitles={"en": _track("https://t/manual")},
                automatic={
                    "en-orig": _track("https://t/orig"),
                    "en": _track("https://t/en"),
                },
            )
        ),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
    )

    source.video_info("https://youtu.be/x")  # caches the chosen track
    path = source.captions("https://youtu.be/x", tmp_path)

    assert path is not None
    assert path.name == "vid1.en.vtt"
    assert [call[0] for call in fetcher.calls] == ["https://t/manual"]


def test_captions_fall_back_to_en_orig_without_uploaded(tmp_path: Path) -> None:
    """No uploaded track: the auto-generated original, never translated duplicate."""
    fetcher = FakeFetcher()
    source = YouTubeSource(
        FakeRunner(
            _payload(
                subtitles={"live_chat": _track("https://t/chat")},
                automatic={
                    "en-orig": _track("https://t/orig"),
                    "en": _track("https://t/en"),
                },
            )
        ),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
    )

    path = source.captions("https://youtu.be/x", tmp_path)

    assert path is not None
    assert path.name == "vid1.en-orig.vtt"
    assert [call[0] for call in fetcher.calls] == ["https://t/orig"]


def test_no_english_track_returns_none_without_fetching(tmp_path: Path) -> None:
    fetcher = FakeFetcher()
    source = YouTubeSource(
        FakeRunner(_payload(subtitles={"live_chat": _track("https://t/chat")})),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
    )

    assert source.captions("https://youtu.be/x", tmp_path) is None
    assert fetcher.calls == []


def test_first_timedtext_429_latches_subtitles_exhausted(tmp_path: Path) -> None:
    """The first timedtext 429 switches the rest of the run to media+ASR.

    Regression (supersedes the old streak-escalation test): probing a shut
    quota only extends the block, so captions() must return None without
    fetching once latched — the job then proceeds to media+ASR instead of
    retrying subtitles for ~15 minutes.
    """
    error = urllib.error.HTTPError("https://t/orig", 429, "Too Many Requests", {}, io.BytesIO(b""))
    fetcher = FakeFetcher(errors=[error])
    source = YouTubeSource(
        FakeRunner(_payload(automatic={"en-orig": _track("https://t/orig")})),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
        rate_limit_cooldown_s=0.25,
        max_rate_limit_cooldown_s=0.25,
    )
    source.video_info("https://youtu.be/x")
    assert source.subtitles_exhausted is False

    with pytest.raises(TransientError, match="429"):
        source.captions("https://youtu.be/x", tmp_path)

    assert source.subtitles_exhausted is True
    # Latched: no further timedtext request, straight to the ASR path.
    assert source.captions("https://youtu.be/x", tmp_path) is None
    assert len(fetcher.calls) == 1


def test_subtitle_429_does_not_pause_other_invocations(tmp_path: Path) -> None:
    """A subtitle cooldown must not stall metadata/media starts (per-kind gate).

    Regression: the shared global cooldown parked a media download for
    1011s behind a timedtext block, even though media endpoints kept
    succeeding throughout.
    """
    error = urllib.error.HTTPError("https://t/orig", 429, "Too Many Requests", {}, io.BytesIO(b""))
    fetcher = FakeFetcher(errors=[error])
    source = YouTubeSource(
        FakeRunner(_payload(automatic={"en-orig": _track("https://t/orig")})),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
        rate_limit_cooldown_s=2.0,
        max_rate_limit_cooldown_s=2.0,
    )
    source.video_info("https://youtu.be/x")
    with pytest.raises(TransientError, match="429"):
        source.captions("https://youtu.be/x", tmp_path)

    started = time.monotonic()
    source.video_info("https://youtu.be/x")  # kind="other": must not wait 2s
    assert time.monotonic() - started < 1.0


def test_subtitle_latch_expires_and_attempts_resume(tmp_path: Path) -> None:
    """After the reset window, subtitle attempts resume (long-run saving).

    Measured timedtext quota is ~45 requests per ~15-minute window: with a
    900s latch the run cycles — captions for the next burst instead of ASR
    for every remaining video. A fresh 429 simply re-latches.
    """
    error = urllib.error.HTTPError("https://t/orig", 429, "Too Many Requests", {}, io.BytesIO(b""))
    fetcher = FakeFetcher(errors=[error])
    source = YouTubeSource(
        FakeRunner(_payload(automatic={"en-orig": _track("https://t/orig")})),
        caption_fetcher=fetcher,
        min_interval_s=0.0,
        rate_limit_cooldown_s=0.0,
        max_rate_limit_cooldown_s=0.0,
        subtitle_reset_s=0.05,
    )
    source.video_info("https://youtu.be/x")

    with pytest.raises(TransientError, match="429"):
        source.captions("https://youtu.be/x", tmp_path)
    assert source.subtitles_exhausted is True
    assert source.captions("https://youtu.be/x", tmp_path) is None
    assert len(fetcher.calls) == 1

    time.sleep(0.07)
    assert source.subtitles_exhausted is False
    path = source.captions("https://youtu.be/x", tmp_path)

    assert path is not None
    assert len(fetcher.calls) == 2


def test_rate_limit_is_transient(tmp_path: Path) -> None:
    source = YouTubeSource(
        FakeRunner(returncode=1, stderr="ERROR: Unable to download video subtitles: HTTP Error 429")
    )

    with pytest.raises(TransientError):
        source.captions("https://youtu.be/x", tmp_path)


def test_invocation_starts_are_spaced_globally(tmp_path: Path) -> None:
    """Starts are paced across calls, not just inside one yt-dlp process.

    Regression: --sleep-requests spaces requests within a single subprocess,
    but parallel workers sharing one source could still burst together and
    earn repeated 429s during the 80-video rerun.
    """
    runner = ScriptedRunner([(0, "")] * 3)
    source = YouTubeSource(
        runner,  # type: ignore[arg-type]
        cookies_from_browser="edge",  # legacy path: ScriptedRunner outcomes are invocations
        min_interval_s=0.05,
        rate_limit_cooldown_s=0.0,
    )

    for _ in range(3):
        source.captions("https://youtu.be/x", tmp_path)

    gaps = [b - a for a, b in zip(runner.started_at, runner.started_at[1:], strict=False)]
    assert len(gaps) == 2
    assert all(gap >= 0.04 for gap in gaps)


@pytest.mark.parametrize(
    "stderr",
    [
        "ERROR: Unable to download video subtitles: HTTP Error 429: Too Many Requests",
        "ERROR: Sign in to confirm you're not a bot. Use --cookies-from-browser",
    ],
)
def test_subs_rate_limit_in_legacy_path_latches(tmp_path: Path, stderr: str) -> None:
    """A subs-kind 429/bot-check latches exhaustion; no retry probe follows."""
    runner = ScriptedRunner([(1, stderr)])
    source = YouTubeSource(
        runner,  # type: ignore[arg-type]
        cookies_from_browser="edge",  # legacy path: ScriptedRunner outcomes are invocations
        min_interval_s=0.0,
        rate_limit_cooldown_s=0.25,
        max_rate_limit_cooldown_s=0.25,
    )

    with pytest.raises(TransientError):
        source.captions("https://youtu.be/x", tmp_path)
    # Latched: returns None without a second yt-dlp invocation.
    assert source.captions("https://youtu.be/x", tmp_path) is None
    assert source.subtitles_exhausted is True
    assert len(runner.started_at) == 1
