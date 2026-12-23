"""Unit tests for the PyMuPDF adapter (faked without touching real PDFs)."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.sources import pdf as pdf_module
from course_generator.sources.pdf import PdfError, read_toc, render_page_image


class _FakePixmap:
    def __init__(self, data: bytes) -> None:
        self._data = data

    def tobytes(self, fmt: str) -> bytes:
        assert fmt == "png"
        return self._data


class _FakePage:
    def __init__(self, number: int) -> None:
        self._number = number

    def get_text(self) -> str:
        return f"page {self._number}"

    def get_pixmap(self, dpi: int) -> _FakePixmap:
        return _FakePixmap(f"png-{self._number}-{dpi}".encode())


class _FakeDoc:
    page_count = 3

    def __init__(self) -> None:
        self.closed = False

    def __getitem__(self, index: int) -> _FakePage:
        if index < 0 or index >= self.page_count:
            raise IndexError(index)
        return _FakePage(index + 1)

    def get_toc(self, simple: bool = True) -> list[list[object]]:
        assert simple is True
        return [
            [1, " Chapter 1 ", 1],
            [2, "Section 1.1", 2],
            [2, "Invalid page", 0],
            [1, "Broken row"],
        ]

    def close(self) -> None:
        self.closed = True


def test_read_toc_returns_clean_entries_and_closes_doc(monkeypatch: pytest.MonkeyPatch) -> None:
    """TOC entries keep level/title/page and skip invalid rows."""
    doc = _FakeDoc()
    monkeypatch.setattr(pdf_module, "_open", lambda path: doc)
    entries = read_toc(Path("book.pdf"))
    assert entries == [
        {"level": 1, "title": "Chapter 1", "page": 1},
        {"level": 2, "title": "Section 1.1", "page": 2},
    ]
    assert doc.closed is True


def test_render_page_image_uses_requested_dpi_and_checks_range(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Page rendering returns PNG bytes and rejects out-of-range pages."""
    doc = _FakeDoc()
    monkeypatch.setattr(pdf_module, "_open", lambda path: doc)
    assert render_page_image(Path("book.pdf"), 2, dpi=150) == b"png-2-150"
    with pytest.raises(PdfError, match="out of range"):
        render_page_image(Path("book.pdf"), 9)
    with pytest.raises(PdfError, match="invalid PDF page"):
        render_page_image(Path("book.pdf"), 0)
    assert doc.closed is True
