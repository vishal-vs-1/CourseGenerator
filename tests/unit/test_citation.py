"""Unit tests for SourceCitation provenance invariants."""

import pytest

from course_generator.domain.enums import SourceKind
from course_generator.domain.models import SourceCitation


def test_media_citation_requires_timestamp() -> None:
    citation = SourceCitation(source_id="s1", kind=SourceKind.YOUTUBE_VIDEO, ts="12:34")

    assert citation.ts == "12:34"
    assert citation.page is None


def test_media_citation_rejects_missing_timestamp() -> None:
    with pytest.raises(ValueError, match="requires a timestamp"):
        SourceCitation(source_id="s1", kind=SourceKind.LOCAL_VIDEO)


def test_media_citation_rejects_page() -> None:
    with pytest.raises(ValueError, match="cannot carry a page"):
        SourceCitation(source_id="s1", kind=SourceKind.YOUTUBE_VIDEO, ts="12:34", page=4)


def test_pdf_citation_requires_page() -> None:
    citation = SourceCitation(source_id="s1", kind=SourceKind.PDF, page=42)

    assert citation.page == 42
    assert citation.ts is None


def test_pdf_citation_rejects_missing_page() -> None:
    with pytest.raises(ValueError, match="requires a page"):
        SourceCitation(source_id="s1", kind=SourceKind.PDF)


def test_pdf_citation_rejects_timestamp() -> None:
    with pytest.raises(ValueError, match="cannot carry a timestamp"):
        SourceCitation(source_id="s1", kind=SourceKind.PDF, page=4, ts="12:34")


def test_text_and_article_citations_use_page_locators() -> None:
    """Uploaded text and web articles are document sources carrying a page/section."""
    for kind in (SourceKind.TEXT_FILE, SourceKind.WEB_ARTICLE):
        citation = SourceCitation(source_id="s1", kind=kind, page=2)
        assert citation.page == 2
        with pytest.raises(ValueError, match="requires a page"):
            SourceCitation(source_id="s1", kind=kind)
        with pytest.raises(ValueError, match="cannot carry a timestamp"):
            SourceCitation(source_id="s1", kind=kind, page=1, ts="0:10")
