"""Plain text / Markdown upload processor.

Splits uploaded notes into bounded text segments (markdown headings start new
chunks; paragraphs are packed up to ``max_chars``) and stores them as
``SegmentKind.TEXT`` with 1-based section locators.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from pathlib import Path

from ..domain.enums import JobState, SegmentKind
from ..domain.errors import PermanentError
from ..domain.models import Job, Locator, Segment
from ..storage.repositories import SegmentRepository, SourceRepository, new_id

logger = logging.getLogger(__name__)

_HEADING = re.compile(r"^#{1,6}\s+\S", re.MULTILINE)


def split_text_chunks(text: str, *, max_chars: int = 4000) -> list[str]:
    """Split text/Markdown into ordered chunks suitable for extraction.

    Args:
        text: Raw document text.
        max_chars: Soft maximum chunks size in characters.

    Returns:
        Non-empty chunks; markdown headings start new chunks and long blocks
        are packed across paragraph boundaries (or split when indivisible).
    """
    clean = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not clean:
        return []
    blocks = [block.strip() for block in re.split(r"\n\s*\n", clean) if block.strip()]
    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    def flush() -> None:
        nonlocal current, current_len
        if current:
            chunks.append("\n\n".join(current))
        current = []
        current_len = 0

    for block in blocks:
        starts_section = bool(_HEADING.match(block))
        if starts_section:
            flush()
        if len(block) > max_chars:
            flush()
            for start in range(0, len(block), max_chars):
                piece = block[start : start + max_chars].strip()
                if piece:
                    chunks.append(piece)
            continue
        projected = current_len + len(block) + (2 if current else 0)
        if current and projected > max_chars:
            flush()
        current.append(block)
        current_len += len(block) + (2 if current_len else 0)
    flush()
    return chunks


class TextProcessor:
    """Runs one text/Markdown upload job through ingest and extraction."""

    def __init__(
        self,
        sources: SourceRepository,
        segments: SegmentRepository,
        *,
        max_chars: int = 4000,
    ) -> None:
        self._sources = sources
        self._segments = segments
        self._max_chars = max_chars

    def _build_segments(self, source_id: str, chunks: Sequence[str]) -> list[Segment]:
        """Create TEXT segments with sequential section locators."""
        return [
            Segment(
                id=new_id("seg"),
                source_id=source_id,
                kind=SegmentKind.TEXT,
                text=chunk,
                locator=Locator(page_start=index, page_end=index),
            )
            for index, chunk in enumerate(chunks, start=1)
        ]

    def process(self, job: Job) -> JobState:
        """Advance one text-file job by one stage and return the next state."""
        source = self._sources.get(job.source_id)
        path = Path(source.location)
        if job.state is JobState.PENDING:
            if not path.exists():
                raise PermanentError(f"text file missing for source {source.id}")
            return JobState.MEDIA_PENDING
        if job.state is JobState.MEDIA_PENDING:
            return JobState.INGESTED
        if job.state is JobState.INGESTED:
            if self._segments.count(source.id) > 0:
                return JobState.EXTRACTED
            try:
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError as exc:
                raise PermanentError(f"could not read text file: {exc}") from exc
            chunks = split_text_chunks(text, max_chars=self._max_chars)
            if not chunks:
                raise PermanentError("text file is empty")
            self._segments.add_many(source.id, self._build_segments(source.id, chunks))
            logger.info("source %s text segments stored: %d chunks", source.id, len(chunks))
            return JobState.EXTRACTED
        if job.state is JobState.EXTRACTED:
            return JobState.ENRICHED
        if job.state is JobState.ENRICHED:
            return JobState.TOPICS_DONE
        raise PermanentError(f"unexpected job state for text source: {job.state}")
