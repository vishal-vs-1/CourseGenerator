"""Integration tests for scanned-PDF OCR fallback in the PDF processor."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.domain.enums import JobState, SegmentKind, SourceKind
from course_generator.domain.errors import PermanentError
from course_generator.pipeline.pdf_processing import PdfProcessor
from course_generator.pipeline.worker import Worker
from course_generator.sources.pdf import PdfPage
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    SegmentRepository,
    SourceRepository,
)


class FakeOcrReader:
    """Reader exposing optional PDF page rendering for OCR tests."""

    def __init__(self, pages: list[PdfPage], images: dict[int, bytes] | None = None) -> None:
        self._pages = pages
        self._images = images or {}
        self.rendered: list[int] = []

    def read_pages(self, path: Path) -> list[PdfPage]:
        return self._pages

    def render_page_image(self, path: Path, page_number: int, dpi: int = 200) -> bytes:
        self.rendered.append(page_number)
        return self._images.get(page_number, f"image-{page_number}".encode())


class FakeOcr:
    """OCR engine returning deterministic text and recording lock usage."""

    def __init__(self, text: str, lock: RecordingLock | None = None) -> None:
        self._text = text
        self._lock = lock
        self.calls: list[bytes] = []
        self.saw_lock = False

    def text(self, image: bytes) -> str:
        if self._lock is not None:
            self.saw_lock = self._lock.acquired
        self.calls.append(image)
        return self._text


class RecordingLock:
    """Minimal lock-like context manager tracking acquisition depth."""

    def __init__(self) -> None:
        self.acquired = 0
        self.max_acquired = 0

    def __enter__(self) -> RecordingLock:
        self.acquired += 1
        self.max_acquired = max(self.max_acquired, self.acquired)
        return self

    def __exit__(self, *_args: object) -> bool:
        self.acquired -= 1
        return False


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "pdf-ocr.db")
    yield database
    database.close()


def _setup(tmp_path: Path, db: Database) -> tuple[SourceRepository, JobRepository, str, Path]:
    course = CourseRepository(db).create("Scan course")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.PDF, "Scanned Book", "upload:scan")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    pdf_dir = tmp_path / source.id
    pdf_dir.mkdir()
    (pdf_dir / "book.pdf").write_bytes(b"%PDF-1.4 fake")
    return sources, jobs, source.id, pdf_dir


def test_mixed_text_and_scanned_pdf_uses_ocr_under_lock(tmp_path: Path, db: Database) -> None:
    """Empty/near-empty pages are OCR'd and stored as OCR segments."""
    sources, jobs, source_id, _pdf_dir = _setup(tmp_path, db)
    lock = RecordingLock()
    ocr = FakeOcr("scanned page text from image", lock=lock)
    reader = FakeOcrReader(
        pages=[
            PdfPage(1, "Native text page with enough content to keep as PDF text."),
            PdfPage(2, ""),
            PdfPage(3, "  "),
        ]
    )
    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=reader,
        data_dir=tmp_path,
        ocr=ocr,
        ocr_enabled=lambda course_id: True,
        ml_lock=lock,  # type: ignore[arg-type]
    )

    worker = Worker(jobs, processor)
    for _ in range(5):
        assert worker.run_once()
    assert not worker.run_once()

    segments = SegmentRepository(db).list(source_id)
    assert [segment.kind for segment in segments] == [
        SegmentKind.PDF_TEXT,
        SegmentKind.OCR,
        SegmentKind.OCR,
    ]
    assert segments[0].text.startswith("Native text")
    assert segments[1].text == "scanned page text from image"
    assert segments[1].locator.page_start == 2
    assert segments[1].locator.page_end == 2
    assert reader.rendered == [2, 3]
    assert len(ocr.calls) == 2
    assert ocr.saw_lock == 1
    assert lock.max_acquired == 1
    assert lock.acquired == 0


def test_scanned_pdf_without_ocr_switch_stays_permanent_error(tmp_path: Path, db: Database) -> None:
    """With OCR disabled, an image-only PDF still fails permanently."""
    sources, jobs, source_id, _pdf_dir = _setup(tmp_path, db)
    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=FakeOcrReader(pages=[PdfPage(1, "")]),
        data_dir=tmp_path,
        ocr=FakeOcr("unused"),
        ocr_enabled=lambda _course_id: False,
    )

    worker = Worker(jobs, processor)
    for _ in range(5):
        if not worker.run_once():
            break

    row = db.query_one(
        "SELECT state, error FROM jobs WHERE source_id = ? ORDER BY rowid DESC LIMIT 1",
        (source_id,),
    )
    assert row["state"] == JobState.DEAD.value
    assert "no extractable text" in row["error"]
    assert SegmentRepository(db).count(source_id) == 0


def test_all_scanned_pdf_with_ocr_enabled_succeeds(tmp_path: Path, db: Database) -> None:
    """An all-scanned PDF becomes OCR segments when the switch is on."""
    sources, jobs, source_id, _pdf_dir = _setup(tmp_path, db)
    ocr = FakeOcr("OCR recovered lecture notes")
    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=FakeOcrReader(pages=[PdfPage(1, ""), PdfPage(2, "x")]),
        data_dir=tmp_path,
        ocr=ocr,
        ocr_enabled=lambda _course_id: True,
    )

    worker = Worker(jobs, processor)
    for _ in range(5):
        assert worker.run_once()

    segments = SegmentRepository(db).list(source_id)
    assert len(segments) == 2
    assert all(segment.kind is SegmentKind.OCR for segment in segments)
    assert [segment.locator.page_start for segment in segments] == [1, 2]


def test_ocr_permanent_error_propagates(tmp_path: Path, db: Database) -> None:
    """A missing OCR binary (PermanentError) fails instead of silently dropping pages."""
    sources, jobs, source_id, _pdf_dir = _setup(tmp_path, db)

    class FailingOcr:
        def text(self, image: bytes) -> str:
            raise PermanentError("tesseract not installed")

    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=FakeOcrReader(pages=[PdfPage(1, "")]),
        data_dir=tmp_path,
        ocr=FailingOcr(),
        ocr_enabled=lambda _course_id: True,
    )
    worker = Worker(jobs, processor)
    for _ in range(5):
        if not worker.run_once():
            break
    row = db.query_one(
        "SELECT state, error FROM jobs WHERE source_id = ? ORDER BY rowid DESC LIMIT 1",
        (source_id,),
    )
    assert row["state"] == JobState.DEAD.value
    assert "tesseract not installed" in row["error"]
