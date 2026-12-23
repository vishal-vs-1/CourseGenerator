"""Integration tests for the video processor driven by a fake YouTube adapter."""

from pathlib import Path

import pytest

from course_generator.domain.enums import JobState, SourceKind
from course_generator.pipeline.video_processing import VideoProcessor
from course_generator.pipeline.worker import Worker
from course_generator.sources.local import LocalVideoSource
from course_generator.sources.ytdlp import VideoInfo
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    SegmentRepository,
    SourceRepository,
)

VTT = """WEBVTT

00:00:01.000 --> 00:00:05.000
ownership matters

00:00:09.000 --> 00:00:12.000
borrow checker
"""


class FakeYouTube:
    """Offline stand-in for the yt-dlp adapter."""

    def __init__(self, info: VideoInfo, vtt: str) -> None:
        self._info = info
        self._vtt = vtt

    def video_info(self, url: str) -> VideoInfo:
        return self._info

    def captions(self, url: str, out_dir: Path) -> Path:
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / "video.en.vtt"
        path.write_text(self._vtt, encoding="utf-8")
        return path

    def audio(self, url: str, out_dir: Path) -> Path:
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / "video.m4a"
        path.write_bytes(b"fake audio")
        return path

    def video(self, url: str, out_dir: Path, max_height: int = 480) -> Path:
        assert max_height == 480
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / "video.mp4"
        path.write_bytes(b"fake video")
        return path


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


@pytest.fixture(autouse=True)
def _fake_media_is_usable(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fake downloads are dummy bytes; treat them as probeable media.

    The cache-validation probe shells out to ffprobe, which the default
    suite must not depend on; tests for corrupt caches override this.
    """
    monkeypatch.setattr(
        "course_generator.pipeline.video_processing._media_duration_seconds",
        lambda path: 60.0,
    )


def test_video_processor_reaches_topics(tmp_path: Path, db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Ownership", "https://youtu.be/x")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)
    youtube = FakeYouTube(
        VideoInfo(
            video_id="x",
            title="Ownership",
            duration_s=20.0,
            chapters=((0.0, 8.0, "Ownership"), (8.0, 20.0, "Borrowing")),
        ),
        VTT,
    )
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.YOUTUBE_VIDEO: youtube},
        data_dir=tmp_path,
    )
    worker = Worker(jobs, processor)

    for _ in range(5):
        assert worker.run_once()

    row = db.query_one("SELECT state FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.TOPICS_DONE.value
    # Topics are model-decided at build time; ingestion never invents them.
    assert db.query_one("SELECT COUNT(*) AS n FROM topics")["n"] == 0
    assert SegmentRepository(db).count(source.id) >= 2


def test_video_without_captions_is_parked(tmp_path: Path, db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/y")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    class NoCaptions(FakeYouTube):
        def captions(self, url: str, out_dir: Path) -> None:
            return None

    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={
            SourceKind.YOUTUBE_VIDEO: NoCaptions(VideoInfo("y", "No captions", 10.0, ()), VTT)
        },
        data_dir=tmp_path,
    )
    worker = Worker(jobs, processor)

    for _ in range(3):  # pending -> media_pending -> ingested (transcript fails)
        assert worker.run_once()

    row = db.query_one("SELECT state, error FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.DEAD.value
    assert "ASR" in row["error"]


class FakeVisual:
    """Visual analyzer stand-in: records the path it was given, returns no OCR."""

    def __init__(self) -> None:
        self.paths: list[Path] = []

    def analyze(self, source_id: str, video_path: Path) -> list:
        self.paths.append(video_path)
        return []


def test_pending_stage_front_loads_audio_and_video(tmp_path: Path, db: Database) -> None:
    """Visual off: audio front-loads in MEDIA_PENDING; video is never fetched."""
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/z")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    class NoCaptions(FakeYouTube):
        def captions(self, url: str, out_dir: Path) -> None:
            return None

    visual = FakeVisual()
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={
            SourceKind.YOUTUBE_VIDEO: NoCaptions(VideoInfo("z", "No captions", 10.0, ()), VTT)
        },
        data_dir=tmp_path,
        transcriber=FakeTranscriber(),
        visual=visual,  # type: ignore[arg-type]
        visual_for_course=lambda _cid: False,
    )
    worker = Worker(jobs, processor)

    assert worker.run_once()  # PENDING: metadata + captions only (fast pass)
    row = db.query_one("SELECT state FROM jobs WHERE source_id = ?", (source.id,))
    assert row["state"] == JobState.MEDIA_PENDING.value
    assert sources.artifact(source.id, "audio") is None

    assert worker.run_once()  # MEDIA_PENDING: audio front-loaded
    assert sources.artifact(source.id, "audio") is not None
    assert sources.artifact(source.id, "video") is None
    row = db.query_one("SELECT state FROM jobs WHERE source_id = ?", (source.id,))
    assert row["state"] == JobState.INGESTED.value

    assert worker.run_once()  # INGESTED: transcript via ASR hook
    assert worker.run_once()  # EXTRACTED: visual off -> still no video download
    assert sources.artifact(source.id, "video") is None


def test_corrupt_cached_audio_is_redownloaded(
    tmp_path: Path, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An unprobeable cached audio file is discarded and fetched again.

    Regression: a download interrupted by a server restart left a garbage
    file recorded as the audio artifact; ASR then failed permanently on it
    instead of re-downloading.
    """
    monkeypatch.setattr(
        "course_generator.pipeline.video_processing._media_duration_seconds",
        lambda path: 0.0,
    )
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/z")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    class CountingNoCaptions(FakeYouTube):
        def __init__(self, *args: object) -> None:
            super().__init__(*args)  # type: ignore[arg-type]
            self.audio_calls = 0

        def captions(self, url: str, out_dir: Path) -> None:
            return None

        def audio(self, url: str, out_dir: Path) -> Path:
            self.audio_calls += 1
            return super().audio(url, out_dir)

    provider = CountingNoCaptions(VideoInfo("z", "No captions", 10.0, ()), VTT)
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.YOUTUBE_VIDEO: provider},
        data_dir=tmp_path,
        transcriber=FakeTranscriber(),
        visual=FakeVisual(),  # type: ignore[arg-type]
        visual_for_course=lambda _cid: False,  # isolate the audio-only path
    )
    worker = Worker(jobs, processor)

    assert worker.run_once()  # PENDING
    assert worker.run_once()  # MEDIA_PENDING: audio download #1
    assert provider.audio_calls == 1
    assert worker.run_once()  # INGESTED: cache unusable -> download #2, then ASR
    assert provider.audio_calls == 2


def test_visual_mode_downloads_video_once_for_asr_and_ocr(tmp_path: Path, db: Database) -> None:
    """Visual on + no captions: one video download serves ASR and OCR.

    The transcriber receives the mp4 (it strips audio via ffmpeg -vn), and
    the visual pass reuses the same recorded artifact instead of fetching
    a second copy — and no separate audio download happens at all.
    """
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/z")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    class CountingNoCaptions(FakeYouTube):
        def __init__(self, *args: object) -> None:
            super().__init__(*args)  # type: ignore[arg-type]
            self.audio_calls = 0
            self.video_calls = 0

        def captions(self, url: str, out_dir: Path) -> None:
            return None

        def audio(self, url: str, out_dir: Path) -> Path:
            self.audio_calls += 1
            return super().audio(url, out_dir)

        def video(self, url: str, out_dir: Path, max_height: int = 480) -> Path:
            self.video_calls += 1
            return super().video(url, out_dir, max_height)

    class RecordingTranscriber(FakeTranscriber):
        def __init__(self) -> None:
            self.paths: list[Path] = []

        def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
            self.paths.append(media_path)
            return super().transcribe(media_path)

    provider = CountingNoCaptions(VideoInfo("z", "No captions", 10.0, ()), VTT)
    transcriber = RecordingTranscriber()
    visual = FakeVisual()
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.YOUTUBE_VIDEO: provider},
        data_dir=tmp_path,
        transcriber=transcriber,
        visual=visual,  # type: ignore[arg-type]
    )
    worker = Worker(jobs, processor)

    assert worker.run_once()  # PENDING: no captions
    assert worker.run_once()  # MEDIA_PENDING: video front-loaded for ASR
    assert provider.video_calls == 1
    assert provider.audio_calls == 0
    assert sources.artifact(source.id, "video") is not None
    assert sources.artifact(source.id, "audio") is None

    assert worker.run_once()  # INGESTED: ASR reads the video file
    assert transcriber.paths[-1].name == "video.mp4"

    assert worker.run_once()  # EXTRACTED: OCR reuses the same download
    assert [path.name for path in visual.paths] == ["video.mp4"]
    assert provider.video_calls == 1
    assert provider.audio_calls == 0


def test_deferred_visual_runs_ocr_only_on_request(tmp_path: Path, db: Database) -> None:
    """Timing 'after': video downloads up front, OCR waits for the request.

    The initial phase (transcript -> topics -> notes) must not pay for OCR
    compute, but the video is fetched anyway for ASR — so the deferred OCR
    pass reuses that same file instead of downloading twice.
    """
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/z")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    class CountingNoCaptions(FakeYouTube):
        def __init__(self, *args: object) -> None:
            super().__init__(*args)  # type: ignore[arg-type]
            self.audio_calls = 0
            self.video_calls = 0

        def captions(self, url: str, out_dir: Path) -> None:
            return None

        def audio(self, url: str, out_dir: Path) -> Path:
            self.audio_calls += 1
            return super().audio(url, out_dir)

        def video(self, url: str, out_dir: Path, max_height: int = 480) -> Path:
            self.video_calls += 1
            return super().video(url, out_dir, max_height)

    class RecordingTranscriber(FakeTranscriber):
        def __init__(self) -> None:
            self.paths: list[Path] = []

        def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
            self.paths.append(media_path)
            return super().transcribe(media_path)

    provider = CountingNoCaptions(VideoInfo("z", "No captions", 10.0, ()), VTT)
    transcriber = RecordingTranscriber()
    visual = FakeVisual()
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.YOUTUBE_VIDEO: provider},
        data_dir=tmp_path,
        transcriber=transcriber,
        visual=visual,  # type: ignore[arg-type]
        visual_timing_for_course=lambda _cid: "after",
    )
    worker = Worker(jobs, processor)

    assert worker.run_once()  # PENDING: no captions
    assert worker.run_once()  # MEDIA_PENDING: video front-loaded, OCR deferred
    assert provider.video_calls == 1
    assert provider.audio_calls == 0

    assert worker.run_once()  # INGESTED: ASR reads the video file
    assert transcriber.paths[-1].name == "video.mp4"
    assert worker.run_once()  # EXTRACTED: OCR skipped (deferred)
    assert visual.paths == []
    assert worker.run_once()  # ENRICHED -> topics_done
    row = db.query_one("SELECT state FROM jobs WHERE source_id = ?", (source.id,))
    assert row["state"] == JobState.TOPICS_DONE.value

    # Pictures requested later: ocr_pending reuses the downloaded video.
    jobs.enqueue_ocr(source.id)
    assert worker.run_once()
    assert [path.name for path in visual.paths] == ["video.mp4"]
    assert provider.video_calls == 1  # no second download
    assert provider.audio_calls == 0
    row = db.query_one(
        "SELECT state FROM jobs WHERE source_id = ? ORDER BY created_at DESC LIMIT 1",
        (source.id,),
    )
    assert row["state"] == JobState.TOPICS_DONE.value


def test_video_download_failure_falls_back_to_audio_for_asr(tmp_path: Path, db: Database) -> None:
    """Visual on but the video fetch fails: ASR still gets audio."""
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "No captions", "https://youtu.be/z")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    class NoCaptionsNoVideo(FakeYouTube):
        def captions(self, url: str, out_dir: Path) -> None:
            return None

        def video(self, url: str, out_dir: Path, max_height: int = 480) -> Path:
            raise RuntimeError("no formats available")

    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={
            SourceKind.YOUTUBE_VIDEO: NoCaptionsNoVideo(
                VideoInfo("z", "No captions", 10.0, ()), VTT
            )
        },
        data_dir=tmp_path,
        transcriber=FakeTranscriber(),
        visual=FakeVisual(),  # type: ignore[arg-type]
    )
    worker = Worker(jobs, processor)

    assert worker.run_once()  # PENDING
    assert worker.run_once()  # MEDIA_PENDING: video fails -> audio fallback
    assert sources.artifact(source.id, "audio") is not None
    assert sources.artifact(source.id, "video") is None
    assert worker.run_once()  # INGESTED: ASR hook ran on the audio file


def test_visual_off_for_course_skips_video_download(tmp_path: Path, db: Database) -> None:
    """Per-course switch off: no 480p download even though an analyzer exists."""
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Ownership", "https://youtu.be/x")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={
            SourceKind.YOUTUBE_VIDEO: FakeYouTube(VideoInfo("x", "Ownership", 20.0, ()), VTT)
        },
        data_dir=tmp_path,
        visual=FakeVisual(),  # type: ignore[arg-type]
        visual_for_course=lambda _cid: False,
    )

    worker = Worker(jobs, processor)
    assert worker.run_once()  # PENDING stage only
    assert worker.run_once()  # MEDIA_PENDING: visual off -> still no download

    assert sources.artifact(source.id, "video") is None


class FakeTranscriber:
    """ASR hook stand-in: returns fixed cues without loading a model."""

    def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
        return [(0.0, 5.0, "transcribed words are long enough to keep")]


def test_local_video_uses_asr_hook_when_no_captions(tmp_path: Path, db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    media = tmp_path / "lecture.mp4"
    media.write_bytes(b"fake video")
    source = sources.add(course.id, SourceKind.LOCAL_VIDEO, "Lecture", str(media))
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.LOCAL_VIDEO: LocalVideoSource()},
        data_dir=tmp_path,
        transcriber=FakeTranscriber(),
    )
    worker = Worker(jobs, processor)

    for _ in range(5):
        assert worker.run_once()

    row = db.query_one("SELECT state FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.TOPICS_DONE.value
    assert SegmentRepository(db).count(source.id) == 1


def test_unprobeable_local_upload_is_never_deleted_as_cache(
    tmp_path: Path, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cache validation must not delete a local source file.

    Regression: for LOCAL_VIDEO the recorded "audio" artifact IS the
    uploaded file (the provider returns it directly). Treating an
    unprobeable upload as corrupt cache deleted the user's only copy and
    then failed to "re-download" it, parking the job dead.
    """
    monkeypatch.setattr(
        "course_generator.pipeline.video_processing._media_duration_seconds",
        lambda path: 0.0,
    )
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    media = tmp_path / "lecture.mp4"
    media.write_bytes(b"fake video")
    source = sources.add(course.id, SourceKind.LOCAL_VIDEO, "Lecture", str(media))
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)
    processor = VideoProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        providers={SourceKind.LOCAL_VIDEO: LocalVideoSource()},
        data_dir=tmp_path,
        transcriber=FakeTranscriber(),
    )
    worker = Worker(jobs, processor)

    for _ in range(5):
        assert worker.run_once()

    row = db.query_one("SELECT state FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.TOPICS_DONE.value
    assert media.read_bytes() == b"fake video"
    assert SegmentRepository(db).count(source.id) == 1
