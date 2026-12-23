"""Video ingestion rules: chapters and captions become timeline segments and topics.

Network access is confined to the injected ``YouTubeSource``; this module owns
the business rules (what a segment is, how transcript minutes group into topics).
"""

from __future__ import annotations

import hashlib
import logging
import subprocess
import threading
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Protocol

from ..domain.enums import JobState, SegmentKind, SourceKind
from ..domain.errors import PermanentError
from ..domain.models import Job, Locator, Segment, Source
from ..sources.ytdlp import VideoInfo
from ..storage.repositories import SegmentRepository, SourceRepository, new_id
from .transcript import Cue, caption_quality_ok, dedupe_cues, parse_vtt
from .visual import VisualAnalyzer

logger = logging.getLogger(__name__)


def _sha256_file(path: Path) -> str:
    """Streamed sha256 so large media files are never held whole in RAM."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _media_duration_seconds(path: Path) -> float:
    """Duration via ffprobe for cache validation; 0.0 when unprobeable.

    A download interrupted by a server restart (or a throttled stream) can
    leave a truncated/garbage file that was already recorded as an artifact.
    Reusing it blindly made ASR fail permanently on an unreadable file, so
    cached media is re-probed before reuse. Validation must never raise:
    any probe problem reads as "not usable" and triggers a re-download.
    """
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=30.0,
        )
        return float(result.stdout.strip())
    except (OSError, ValueError):
        return 0.0


class MediaProvider(Protocol):
    """Where media metadata, captions, audio, and video come from per kind."""

    def video_info(self, location: str) -> VideoInfo: ...

    def captions(self, location: str, out_dir: Path) -> Path | None: ...

    def audio(self, location: str, out_dir: Path) -> Path: ...

    def video(self, location: str, out_dir: Path, max_height: int = 480) -> Path: ...


class Transcriber(Protocol):
    """ASR hook: turns a media file into timestamped cues."""

    def transcribe(self, media_path: Path) -> list[Cue]: ...


class VideoProcessor:
    """Runs one video job through ingest, transcript, and enrich (no-op)."""

    def __init__(
        self,
        sources: SourceRepository,
        segments: SegmentRepository,
        providers: Mapping[SourceKind, MediaProvider],
        data_dir: Path,
        transcriber: Transcriber | None = None,
        visual: VisualAnalyzer | None = None,
        ml_lock: threading.Lock | None = None,
        visual_max_height: int = 480,
        visual_for_course: Callable[[str], bool] | None = None,
        visual_timing_for_course: Callable[[str], str] | None = None,
        visual_height_for_course: Callable[[str], int] | None = None,
    ) -> None:
        self._sources = sources
        self._segments = segments
        self._providers = providers
        self._data_dir = data_dir
        self._transcriber = transcriber
        self._visual = visual
        # Serializes ASR/OCR when several worker threads run jobs in parallel;
        # downloads and caption parsing stay concurrent. None = single-threaded.
        self._ml_lock = ml_lock
        self._visual_max_height = visual_max_height
        # Per-course visual switch; None means "analyzer configured = on".
        self._visual_for_course = visual_for_course
        # Per-course OCR timing ("during" inline / "after" deferred);
        # None means legacy inline behavior.
        self._visual_timing_for_course = visual_timing_for_course
        # Per-course video height cap; None means the processor default.
        self._visual_height_for_course = visual_height_for_course

    def process(self, job: Job) -> JobState:
        """Advance one video job by one stage and return the next state.

        Args:
            job: Claimed job; its ``state`` selects the stage to run.

        Returns:
            The state the job should transition to next.

        Raises:
            PermanentError: No provider/transcriber can produce the stage's
                output (missing captions without ASR, empty transcript, ...).
        """
        source = self._sources.get(job.source_id)
        provider = self._providers.get(source.kind)
        if provider is None:
            raise PermanentError(f"no media provider for source kind: {source.kind}")

        if job.state is JobState.PENDING:
            info: VideoInfo = provider.video_info(source.location)
            # Idempotent on retry: a failed first attempt may have stored chapters.
            if info.chapters and not self._segments.has_kind(source.id, SegmentKind.CHAPTER):
                self._segments.add_many(
                    source.id,
                    [
                        Segment(
                            id=new_id("seg"),
                            source_id=source.id,
                            kind=SegmentKind.CHAPTER,
                            text=title,
                            locator=Locator(start_s=start, end_s=end),
                        )
                        for start, end, title in info.chapters
                    ],
                )
            caption_file = provider.captions(source.location, self._data_dir / source.id)
            if caption_file is not None:
                self._sources.add_artifact(
                    source.id, "captions", str(caption_file), _sha256_file(caption_file)
                )
            logger.info(
                "source %s subtitles ready (job %s): '%s', chapters=%d, captions=%s",
                source.id,
                job.id,
                info.title,
                len(info.chapters),
                caption_file.name if caption_file else "none",
            )
            return JobState.MEDIA_PENDING

        if job.state is JobState.MEDIA_PENDING:
            # Media front-loaded here so the ML pool never waits on the
            # network for transcription: fetched when captions are
            # missing/unusable (ASR needs it). With the visual pass enabled
            # this is the low-res video (ASR reads its audio track, OCR
            # reuses the same file later); otherwise the audio track alone.
            # Subtitle workers raced ahead with the cheap caption fetches
            # for every queued video first — and once timedtext rate-limits
            # (see YouTubeSource.subtitles_exhausted), every remaining video
            # lands here for media+ASR instead of probing the shut quota.
            recorded = self._sources.artifact(source.id, "captions")
            caption_path = Path(recorded) if recorded else None
            if self._asr_available() and not self._captions_usable(caption_path):
                self._audio_path(source, provider)
            logger.info("source %s media ready (job %s)", source.id, job.id)
            return JobState.INGESTED

        if job.state is JobState.INGESTED:
            # Idempotent on retry: a previous attempt already stored the
            # transcript (segments insert atomically), so skip the ASR bill.
            if self._segments.has_kind(source.id, SegmentKind.TRANSCRIPT):
                return JobState.EXTRACTED
            cues = self._caption_cues(source, provider)
            transcript_origin = "captions"
            if cues is not None and caption_quality_ok(cues):
                pass  # cheap captions that look like real speech win
            elif self._asr_available():
                if cues is not None and cues:
                    logger.warning(
                        "caption quality gate failed for %s; falling back to ASR", source.id
                    )
                logger.info(
                    "source %s has no usable captions; starting ASR transcription", source.id
                )
                cues = self._transcribe(self._audio_path(source, provider))
                transcript_origin = "asr"
            elif cues:
                # Poor captions but no ASR configured: better than no transcript.
                logger.warning(
                    "caption quality gate failed for %s and ASR is not configured; "
                    "using captions anyway",
                    source.id,
                )
                transcript_origin = "captions (quality gate failed)"
            elif cues is not None:
                raise PermanentError("caption track is empty")
            else:
                raise PermanentError("no captions available and ASR is not configured")
            if not cues:
                raise PermanentError("transcription produced no text")
            logger.info(
                "source %s transcript ready: %d cues via %s",
                source.id,
                len(cues),
                transcript_origin,
            )
            self._segments.add_many(
                source.id,
                [
                    Segment(
                        id=new_id("seg"),
                        source_id=source.id,
                        kind=SegmentKind.TRANSCRIPT,
                        text=text,
                        locator=Locator(start_s=start, end_s=end),
                    )
                    for start, end, text in cues
                ],
            )
            return JobState.EXTRACTED

        if job.state is JobState.EXTRACTED:
            # Optional visual pass: keyframes -> OCR text on the same timeline.
            # The video is downloaded lazily here (only when the pass runs),
            # and a download failure degrades to "no visual pass" — the
            # transcript is already secured, so enrichment must not park the job.
            # With deferred timing ("after"), OCR is skipped here entirely so
            # topics/notes can build from transcripts first; an ocr_pending
            # job runs it later on request.
            if self._visual_timing_for(source) == "during":
                self._run_visual_pass(source, provider)
            return JobState.ENRICHED

        if job.state is JobState.OCR_PENDING:
            # Deferred visual pass, requested after topics already exist:
            # OCR now; the next course build re-extracts topics with the
            # slide text included.
            self._run_visual_pass(source, provider)
            return JobState.TOPICS_DONE

        if job.state is JobState.ENRICHED:
            # Topics are decided by the model at build time (see
            # courses.build); the pipeline never invents mechanical ones.
            return JobState.TOPICS_DONE

        raise PermanentError(f"unexpected job state for video: {job.state}")

    @staticmethod
    def _captions_usable(caption_file: Path | None) -> bool:
        """Whether a downloaded caption file passes the quality gate.

        Cheap parse only (no ASR): the INGESTED stage re-derives the same
        decision when it actually extracts the transcript.
        """
        if caption_file is None:
            return False
        try:
            cues = dedupe_cues(parse_vtt(caption_file.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            return False
        return caption_quality_ok(cues)

    def _caption_cues(self, source: Source, provider: MediaProvider) -> list[Cue] | None:
        """Caption cues for a source, re-downloading if the artifact vanished.

        Returns None when no caption track exists at all (the ASR case);
        an empty list means a track existed but carried no usable text.
        """
        recorded = self._sources.artifact(source.id, "captions")
        if recorded is not None:
            recorded_path = Path(recorded)
            if recorded_path.exists():
                return dedupe_cues(parse_vtt(recorded_path.read_text(encoding="utf-8")))
            logger.warning(
                "caption artifact for %s is missing (%s); re-downloading",
                source.id,
                recorded,
            )
        caption_file = provider.captions(source.location, self._data_dir / source.id)
        if caption_file is None:
            return None
        self._sources.add_artifact(
            source.id, "captions", str(caption_file), _sha256_file(caption_file)
        )
        return dedupe_cues(parse_vtt(caption_file.read_text(encoding="utf-8")))

    @staticmethod
    def _is_source_location(source: Source, path: Path) -> bool:
        """True when an artifact path is the source's own (local) file.

        Local uploads are their own media: the provider returns the uploaded
        file itself as the "download", so a recorded artifact can BE
        ``source.location``. Cache validation must never delete that file —
        there is no other copy to re-download.
        """
        return path.resolve() == Path(source.location).resolve()

    def _audio_path(self, source: Source, provider: MediaProvider) -> Path:
        """Media for ASR: a usable recorded artifact, or a fresh download.

        Reuse order: recorded audio, then recorded video (the transcriber
        strips the picture with ffmpeg ``-vn``, so a video file transcribes
        identically — measured 99.3% word agreement on the lower-bitrate
        audio inside a 480p file). Fresh downloads prefer the video when
        the visual pass is enabled for the course — at either OCR timing:
        the file is fetched once up front and reused by a later deferred
        OCR pass, instead of downloading audio now and video later (the
        480p file is also smaller than the best-audio track). A failed
        video fetch falls back to audio-only so transcription is never
        lost.
        """
        recorded = self._sources.artifact(source.id, "audio")
        if recorded is not None and Path(recorded).exists():
            recorded_path = Path(recorded)
            # A local upload is its own audio artifact: never discard it as
            # corrupt cache (there is no second copy to fetch). ASR probes
            # the file itself and surfaces real media errors from there.
            if self._is_source_location(source, recorded_path):
                return recorded_path
            if _media_duration_seconds(recorded_path) > 0:
                return recorded_path
            # Truncated/garbage cache from an interrupted download: drop it
            # and fetch again instead of failing ASR permanently on it.
            logger.warning(
                "discarding unusable cached audio for %s (%s); re-downloading",
                source.id,
                recorded,
            )
            recorded_path.unlink(missing_ok=True)
        recorded_video = self._sources.artifact(source.id, "video")
        if recorded_video is not None and Path(recorded_video).exists():
            video_path = Path(recorded_video)
            if self._is_source_location(source, video_path) or (
                _media_duration_seconds(video_path) > 0
            ):
                return video_path
        if self._visual_enabled_for(source):
            try:
                video_path = provider.video(
                    source.location, self._data_dir / source.id, self._visual_height_for(source)
                )
            except Exception as exc:  # fall back to audio-only below
                logger.warning(
                    "video download failed for %s (%s); falling back to audio for ASR",
                    source.id,
                    exc,
                )
            else:
                self._sources.add_artifact(
                    source.id, "video", str(video_path), _sha256_file(video_path)
                )
                return video_path
        path = provider.audio(source.location, self._data_dir / source.id)
        self._sources.add_artifact(source.id, "audio", str(path), _sha256_file(path))
        return path

    def _video_path(self, source: Source, provider: MediaProvider) -> Path | None:
        """Local video for the visual pass, or None when it cannot be obtained."""
        recorded = self._sources.artifact(source.id, "video")
        if recorded is not None and Path(recorded).exists():
            recorded_path = Path(recorded)
            # Same guard as audio: a local source file is never cache trash.
            if self._is_source_location(source, recorded_path):
                return recorded_path
            if _media_duration_seconds(recorded_path) > 0:
                return recorded_path
            logger.warning(
                "discarding unusable cached video for %s (%s); re-downloading",
                source.id,
                recorded,
            )
            recorded_path.unlink(missing_ok=True)
        if source.kind is SourceKind.LOCAL_VIDEO:
            return Path(source.location)
        try:
            path = provider.video(
                source.location, self._data_dir / source.id, self._visual_height_for(source)
            )
        except Exception as exc:  # visual is optional enrichment, never fatal here
            logger.warning("visual pass skipped for %s: video download failed (%s)", source.id, exc)
            return None
        self._sources.add_artifact(source.id, "video", str(path), _sha256_file(path))
        return path

    def _asr_available(self) -> bool:
        """True when a transcriber is configured (Gemini gateway reachable).

        Duck-typed: injected fakes without ``configured`` count as available.
        """
        if self._transcriber is None:
            return False
        configured = getattr(self._transcriber, "configured", True)
        return bool(configured() if callable(configured) else configured)

    def _visual_enabled_for(self, source: Source) -> bool:
        """Per-course visual switch (analyzer must also be configured)."""
        if self._visual is None:
            return False
        if self._visual_for_course is None:
            return True
        return self._visual_for_course(source.course_id)

    def _visual_timing_for(self, source: Source) -> str:
        """Per-course OCR timing: "during" inline, "after" deferred.

        No callback keeps the legacy inline behavior for direct callers.
        """
        if self._visual_timing_for_course is None:
            return "during"
        timing = self._visual_timing_for_course(source.course_id)
        return timing if timing in ("during", "after") else "during"

    def _visual_height_for(self, source: Source) -> int:
        """Per-course video height cap; falls back to the processor default."""
        if self._visual_height_for_course is None:
            return self._visual_max_height
        height = self._visual_height_for_course(source.course_id)
        return height if height > 0 else self._visual_max_height

    def _run_visual_pass(self, source: Source, provider: MediaProvider) -> None:
        """Run the OCR pass once (idempotent); failures degrade silently.

        Fetches the video lazily (or reuses the recorded artifact) and
        stores OCR segments on the timeline. A download failure leaves the
        source without OCR segments — the transcript already secured the
        job, so enrichment must never park it.
        """
        if not self._visual_enabled_for(source):
            return
        if self._segments.has_kind(source.id, SegmentKind.OCR):
            return
        video_path = self._video_path(source, provider)
        if video_path is None:
            return
        logger.info(
            "source %s visual pass starting on %s (max %dp)",
            source.id,
            video_path,
            self._visual_height_for(source),
        )
        ocr_segments = self._analyze(source.id, video_path)
        self._segments.add_many(source.id, ocr_segments)
        logger.info("source %s visual pass done: %d OCR segments", source.id, len(ocr_segments))

    def _transcribe(self, audio_path: Path) -> list[Cue]:
        """ASR under the shared ML lock when parallel workers are configured."""
        transcriber = self._transcriber
        assert transcriber is not None  # callers check configuration first
        if self._ml_lock is not None:
            with self._ml_lock:
                return transcriber.transcribe(audio_path)
        return transcriber.transcribe(audio_path)

    def _analyze(self, source_id: str, video_path: Path) -> list[Segment]:
        """Visual OCR under the shared ML lock when workers run in parallel."""
        visual = self._visual
        assert visual is not None  # callers check the pass is enabled first
        if self._ml_lock is not None:
            with self._ml_lock:
                return visual.analyze(source_id, video_path)
        return visual.analyze(source_id, video_path)
