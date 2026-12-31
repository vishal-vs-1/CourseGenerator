"""Unit tests for the per-section HTML/CSS visual validation contract."""

from __future__ import annotations

import pytest

from course_generator.notes.visuals import (
    MAX_VISUAL_HTML_CHARS,
    safe_visual_html,
    visual_html_error,
)


def test_safe_html_visual_with_inline_svg_and_style_is_accepted() -> None:
    """A compact self-contained HTML+CSS+SVG visual passes validation."""
    html = (
        '<div class="flow"><svg viewBox="0 0 120 30"><rect width="100" height="20" '
        'fill="var(--accent)"/></svg><p>Load balancer routes traffic.</p></div>'
        "<style>.flow { display: grid; gap: 8px; } .flow p { color: var(--ink); }</style>"
    )
    assert visual_html_error(html) is None
    assert safe_visual_html(html) == html.strip()


@pytest.mark.parametrize(
    "html",
    [
        "<script>alert(1)</script>",
        '<div onclick="alert(1)">click</div>',
        '<iframe src="https://example.com"></iframe>',
        '<img src="https://example.com/x.png">',
        '<link rel="stylesheet" href="https://example.com/x.css">',
        "<style>@import 'https://example.com/x.css';</style>",
        "<style>.x { background: url(https://example.com/a.png); }</style>",
        "<div>See https://example.com</div>",
        '<form action="/submit"><input name="x"></form>',
        "<!doctype html><div>x</div>",
        "<div>" + "x" * MAX_VISUAL_HTML_CHARS + "</div>",
    ],
)
def test_unsafe_or_oversized_visual_html_is_rejected(html: str) -> None:
    """Scripts, handlers, external resources/URLs, forms, and bloat are rejected."""
    assert visual_html_error(html) is not None
    assert safe_visual_html(html) == ""
