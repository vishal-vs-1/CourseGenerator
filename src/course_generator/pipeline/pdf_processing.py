"""PDF ingestion rules.

Turns page text into timeline segments. Topics are decided by the model at
build time (``courses.build``), so this module never invents chapter or window
titles; extraction itself lives in ``sources.pdf``.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

from ..domain.enums import JobState, SegmentKind
from ..domain.errors import PermanentError
from ..domain.models import Job, Locator, Segment
from ..sources.pdf import PdfPage, read_pages, render_page_image
from ..storage.repositories import SegmentRepository, SourceRepository, new_id
from .visual import OcrEngine

logger = logging.getLogger(__name__)

# Pages with less native text than this are treated as scanned/near-empty and
# routed through OCR when the course has the visual/OCR switch enabled.
_MIN_NATIVE_TEXT_CHARS = 20


class PdfReader(Protocol):
    """The extraction surface the processor needs; faked in tests."""

    def read_pages(self, path: Path) -> list[PdfPage]: ...


class PyMuPdfReader:
    """Real reader backed by the PyMuPDF adapter."""

    def read_pages(self, path: Path) -> list[PdfPage]:
        return read_pages(path)

    def render_page_image(self, path: Path, page_number: int, dpi: int = 200) -> bytes:
        """Render one page to PNG bytes for OCR fallback."""
        return render_page_image(path, page_number, dpi=dpi)


class PdfProcessor:
    """Runs one PDF job through ingest and extract; topics happen at build."""

    def __init__(
        self,
        sources: SourceRepository,
        segments: SegmentRepository,
        reader: PdfReader,
        data_dir: Path,
        *,
        ocr: OcrEngine | None = None,
        ocr_enabled: Callable[[str], bool] | None = None,
        ml_lock: threading.Lock | None = None,
    ) -> None:
        """Wire the PDF processor.

        Args:
            sources: Source repository.
            segments: Segment repository.
            reader: PDF text/image reader (PyMuPDF in production, fake in tests).
            data_dir: Data directory containing ``<source_id>/book.pdf``.
            ocr: Optional OCR engine used for scanned/near-empty pages.
            ocr_enabled: Optional ``course_id -> bool`` switch deciding whether
                OCR fallback is allowed for that course.
            ml_lock: Optional shared lock serializing heavy OCR/ASR work.
        """
        self._sources = sources
        self._segments = segments
        self._reader = reader
        self._data_dir = data_dir
        self._ocr = ocr
        self._ocr_enabled = ocr_enabled
        self._ml_lock = ml_lock

    def process(self, job: Job) -> JobState:
        """Advance one job by one stage and return the next state.

        Args:
            job: Claimed job; its ``state`` selects the stage to run.

        Returns:
            The state the job should transition to next.

        Raises:
            PermanentError: The PDF file is missing or has no extractable text
                (``PdfError`` from the reader qualifies).
        """
        source = self._sources.get(job.source_id)
        path = self._data_dir / source.id / "book.pdf"

        if job.state is JobState.PENDING:
            if not path.exists():
                raise PermanentError(f"PDF file missing for source {source.id}")
            return JobState.MEDIA_PENDING

        if job.state is JobState.MEDIA_PENDING:
            # PDFs have no media to download; keep the state machine uniform.
            return JobState.INGESTED

        if job.state is JobState.INGESTED:
            # Idempotent on retry: skip if a previous attempt already stored pages.
            if self._segments.count(source.id) > 0:
                return JobState.EXTRACTED
            start = source.page_start or 1
            end = source.page_end
            all_pages = self._reader.read_pages(path)
            pages = [
                page
                for page in all_pages
                if page.number >= start and (end is None or page.number <= end)
            ]
            use_ocr = bool(
                self._ocr is not None
                and self._ocr_enabled is not None
                and self._ocr_enabled(source.course_id)
            )
            render_page = getattr(self._reader, "render_page_image", None)
            segments: list[Segment] = []
            for page in pages:
                original = page.text.strip()
                text = original
                kind = SegmentKind.PDF_TEXT
                if (
                    len(text) < _MIN_NATIVE_TEXT_CHARS
                    and use_ocr
                    and callable(render_page)
                    and self._ocr is not None
                ):
                    try:
                        image = render_page(path, page.number)
                        if self._ml_lock is not None:
                            with self._ml_lock:
                                ocr_text = self._ocr.text(image)
                        else:
                            ocr_text = self._ocr.text(image)
                    except PermanentError:
                        raise
                    except Exception as exc:  # unexpected OCR/render failure degrades per page
                        logger.warning(
                            "PDF OCR failed for %s page %d: %s", source.id, page.number, exc
                        )
                        ocr_text = ""
                    cleaned = " ".join(str(ocr_text).split())
                    if cleaned:
                        text = cleaned
                        kind = SegmentKind.OCR
                if not text:
                    continue
                segments.append(
                    Segment(
                        id=new_id("seg"),
                        source_id=source.id,
                        kind=kind,
                        text=text,
                        locator=Locator(page_start=page.number, page_end=page.number),
                    )
                )
            logger.info(
                "source %s PDF pages extracted: %d with text (range %s-%s, ocr=%s)",
                source.id,
                len(segments),
                start,
                end if end is not None else "end",
                use_ocr,
            )
            if not segments:
                if source.page_start is not None or source.page_end is not None:
                    raise PermanentError(
                        f"PDF has no extractable text in the selected page range "
                        f"({start}-{end if end is not None else 'end'})"
                    )
                raise PermanentError("PDF has no extractable text (scanned?)")
            self._segments.add_many(source.id, segments)
            return JobState.EXTRACTED

        if job.state is JobState.EXTRACTED:
            # Documents have no visual/audio pass; keep the state machine uniform.
            return JobState.ENRICHED

        if job.state is JobState.ENRICHED:
            # Topics are model-decided at build time (courses.build); the
            # pipeline only guarantees that page text exists.
            return JobState.TOPICS_DONE

        raise PermanentError(f"unexpected job state for PDF: {job.state}")
