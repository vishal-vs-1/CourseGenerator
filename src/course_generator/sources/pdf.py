"""PDF adapter built on PyMuPDF.

The heavy library is imported lazily so the web app can start without the PDF
extra installed. Everything here is pure extraction: page text. Business rules
(what becomes a segment or a topic) live in the pipeline.

All failures surface as ``PdfError``, a domain ``PermanentError``: a corrupt
or unreadable PDF will not heal on retry, so the worker parks the job at once
instead of burning the retry budget.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..domain.errors import PermanentError


@dataclass(frozen=True)
class PdfPage:
    """One page of text; page numbers are 1-based to match citations."""

    number: int
    text: str


class PdfError(PermanentError):
    """The PDF could not be read or PyMuPDF is missing (permanent: park the job)."""


def _open(path: Path) -> Any:
    """Import PyMuPDF lazily and open a document, raising a clear PdfError."""
    try:
        import fitz  # type: ignore[import-untyped]
    except ImportError as exc:  # pragma: no cover - depends on the environment
        raise PdfError("PyMuPDF is not installed; install the 'pdf' extra") from exc
    try:
        return fitz.open(str(path))
    except Exception as exc:  # PyMuPDF raises its own error types
        raise PdfError(f"cannot open PDF {path}: {exc}") from exc


def read_pages(path: Path) -> list[PdfPage]:
    """Extract text from every page, 1-based.

    Args:
        path: PDF file to read.

    Returns:
        One ``PdfPage`` per page, in order.

    Raises:
        PdfError: Missing PyMuPDF, unreadable/corrupt PDF (permanent).
    """
    doc = _open(path)
    try:
        return [PdfPage(number=index + 1, text=page.get_text()) for index, page in enumerate(doc)]
    except PdfError:
        raise
    except Exception as exc:  # PyMuPDF raises its own error types mid-document
        raise PdfError(f"cannot read pages of PDF {path}: {exc}") from exc
    finally:
        doc.close()


def render_page_image(path: Path, page_number: int, dpi: int = 200) -> bytes:
    """Render one 1-based PDF page to PNG bytes (for scanned-page OCR).

    Args:
        path: PDF file to read.
        page_number: 1-based page index.
        dpi: Rasterization resolution.

    Returns:
        PNG image bytes of the rendered page.

    Raises:
        PdfError: Missing PyMuPDF, invalid page number, or render failure.
    """
    if page_number < 1:
        raise PdfError(f"invalid PDF page number: {page_number}")
    doc = _open(path)
    try:
        if page_number > int(doc.page_count):
            raise PdfError(f"PDF page {page_number} out of range for {path}")
        pixmap = doc[page_number - 1].get_pixmap(dpi=dpi)
        data = pixmap.tobytes("png")
        return bytes(data)
    except PdfError:
        raise
    except Exception as exc:  # PyMuPDF raises its own error types
        raise PdfError(f"cannot render page {page_number} of PDF {path}: {exc}") from exc
    finally:
        doc.close()


def read_toc(path: Path) -> list[dict[str, object]]:
    """Return the PDF outline/TOC entries as ``{level, title, page}`` dicts.

    Args:
        path: PDF file to read.

    Returns:
        Outline entries in document order (pages are 1-based; entries without a
        valid positive page are skipped).

    Raises:
        PdfError: Missing PyMuPDF, unreadable/corrupt PDF (permanent).
    """
    doc = _open(path)
    try:
        raw = doc.get_toc(simple=True)
        entries: list[dict[str, object]] = []
        for item in raw:
            if not isinstance(item, (list, tuple)) or len(item) < 3:
                continue
            level, title, page = item[0], item[1], item[2]
            try:
                page_number = int(page)
                level_number = int(level)
            except (TypeError, ValueError):
                continue
            if page_number < 1:
                continue
            entries.append(
                {"level": level_number, "title": str(title).strip(), "page": page_number}
            )
        return entries
    except PdfError:
        raise
    except Exception as exc:  # PyMuPDF raises its own error types
        raise PdfError(f"cannot read table of contents of PDF {path}: {exc}") from exc
    finally:
        doc.close()


def page_count(path: Path) -> int:
    """Number of pages in the document.

    Args:
        path: PDF file to read.

    Returns:
        Page count.

    Raises:
        PdfError: Missing PyMuPDF, unreadable/corrupt PDF (permanent).
    """
    doc = _open(path)
    try:
        return int(doc.page_count)
    except PdfError:
        raise
    except Exception as exc:
        raise PdfError(f"cannot read page count of PDF {path}: {exc}") from exc
    finally:
        doc.close()
