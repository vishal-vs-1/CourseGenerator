"""Audio upload processor: transcribe uploaded audio files into segments."""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Protocol

from ..domain.enums import JobState, SegmentKind
from ..domain.errors import PermanentError
from ..domain.models import Job, Locator, Segment
from ..storage.repositories import SegmentRepository, SourceRepository, new_id
from .transcript import Cue

logger = logging.getLogger(__name__)


class AudioTranscriber(Protocol):
    """Transcriber surface needed by audio uploads (Sherpa Parakeet in prod)."""

    def transcribe(self, media_path: Path) -> list[Cue]: ...


class AudioProcessor:
    """Runs one uploaded-audio job through ingest and ASR transcription."""

    def __init__(
        self,
        sources: SourceRepository,
        segments: SegmentRepository,
        transcriber: AudioTranscriber | None = None,
        *,
        ml_lock: threading.Lock | None = None,
    ) -> None:
        self._sources = sources
        self._segments = segments
        self._transcriber = transcriber
        self._ml_lock = ml_lock

    def process(self, job: Job) -> JobState:
        """Advance one audio job by one stage and return the next state."""
        source = self._sources.get(job.source_id)
        path = Path(source.location)
        if job.state is JobState.PENDING:
            if not path.exists():
                raise PermanentError(f"audio file missing for source {source.id}")
            return JobState.MEDIA_PENDING
        if job.state is JobState.MEDIA_PENDING:
            return JobState.INGESTED
        if job.state is JobState.INGESTED:
            if self._segments.has_kind(source.id, SegmentKind.TRANSCRIPT):
                return JobState.EXTRACTED
            if self._transcriber is None:
                raise PermanentError("ASR transcriber is not configured for audio uploads")
            logger.info("source %s audio transcription started", source.id)
            if self._ml_lock is not None:
                with self._ml_lock:
                    cues = self._transcriber.transcribe(path)
            else:
                cues = self._transcriber.transcribe(path)
            if not cues:
                raise PermanentError("transcription produced no text")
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
            logger.info("source %s audio transcript ready: %d cues", source.id, len(cues))
            return JobState.EXTRACTED
        if job.state is JobState.EXTRACTED:
            return JobState.ENRICHED
        if job.state is JobState.ENRICHED:
            return JobState.TOPICS_DONE
        raise PermanentError(f"unexpected job state for audio: {job.state}")
