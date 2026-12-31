"""Unit tests for render-time diagram tokens, normalization, and scoping."""

from __future__ import annotations

import pytest

from course_generator.render.diagram import (
    DIAGRAM_BASE_CSS,
    DIAGRAM_TOKENS_DARK,
    DIAGRAM_TOKENS_LIGHT,
    decode_visual_caption,
    normalize_visual_html,
    scope_visual_html,
)


def _luminance(hex_color: str) -> float:
    """WCAG relative luminance of a six-digit hex colour."""
    raw = hex_color.lstrip("#")
    channels = [int(raw[index : index + 2], 16) / 255 for index in (0, 2, 4)]
    linear = [
        value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
        for value in channels
    ]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def _contrast(first: str, second: str) -> float:
    """WCAG contrast ratio between two hex colours."""
    high, low = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (high + 0.05) / (low + 0.05)


@pytest.mark.parametrize("tokens", [DIAGRAM_TOKENS_LIGHT, DIAGRAM_TOKENS_DARK])
def test_diagram_palette_pairs_pass_aa_contrast(tokens: dict[str, str]) -> None:
    """Every paired diagram ink/surface combination is readable (>= 4.5:1)."""
    pairs = [
        ("ink", "surface"),
        ("ink", "surface-2"),
        ("ink-2", "surface"),
        ("ink-2", "surface-2"),
        ("muted", "surface"),
        ("muted", "surface-2"),
        ("accent-ink", "accent"),
        ("emphasis-ink", "emphasis-surface"),
        ("warning-ink", "warning-surface"),
        ("failure-ink", "failure-surface"),
        ("success-ink", "success-surface"),
    ]
    for ink, surface in pairs:
        ratio = _contrast(tokens[ink], tokens[surface])
        assert ratio >= 4.5, f"{ink} on {surface} is {ratio:.2f}:1"


@pytest.mark.parametrize("tokens", [DIAGRAM_TOKENS_LIGHT, DIAGRAM_TOKENS_DARK])
def test_accent_and_connector_graphics_are_legible(tokens: dict[str, str]) -> None:
    """Accent connectors/labels keep >= 4.5:1 on normal surfaces and fills."""
    assert _contrast(tokens["accent"], tokens["surface"]) >= 4.5
    assert _contrast(tokens["accent"], tokens["surface-2"]) >= 4.5
    assert _contrast(tokens["accent-ink"], tokens["accent"]) >= 4.5


def test_normalizes_known_incompatible_color_pairs_and_preserves_originals() -> None:
    """Stored fragments are normalized into paired diagram tokens on display."""
    stored = (
        "<style>"
        ".shared{background:var(--accent,#2563eb);color:var(--accent-ink,#fff)}"
        ".neutral{color:var(--accent-ink,#1e40af)}"
        ".bad{background:#fee2e2;border-color:#f87171}"
        ".pri{background:#dbeafe}"
        ".miss{background:#fdf6e9;border-color:#d97706}"
        ".cap .cut{color:#b91c1c}"
        ".small{font-size:11px;opacity:.45}"
        ".mc{background:#b7950b}"
        ".dc{background:#1e8449}"
        "</style><div class='shared'>A</div>"
    )
    normalized = normalize_visual_html(stored)

    assert ".shared{background:var(--accent,#2563eb);color:var(--diagram-accent-ink)}" in normalized
    assert ".neutral{color:var(--accent-ink,#1e40af)}" in normalized
    assert (
        ".bad{background:var(--diagram-failure-surface);border-color:var(--diagram-failure-line)}"
        in normalized
    )
    assert ".pri{background:var(--diagram-emphasis-surface)}" in normalized
    assert (
        ".miss{background:var(--diagram-warning-surface);border-color:var(--diagram-warning-line)}"
        in normalized
    )
    assert ".cap .cut{color:var(--diagram-failure-ink)}" in normalized
    assert ".small{font-size:12px;opacity:0.7}" in normalized
    assert ".mc{background:#7a5b00}" in normalized
    assert ".dc{background:#18754a}" in normalized
    # White labels on the adjusted field chips remain readable, including
    # the 92% opacity field sublabels.
    assert _contrast("#ffffff", "#7a5b00") >= 4.5
    assert _contrast("#ffffff", "#18754a") >= 4.5
    # Original stored HTML is untouched.
    assert ".shared{background:var(--accent,#2563eb);color:var(--accent-ink,#fff)}" in stored


def test_normalizes_inline_styles_svg_attributes_and_escaped_text_but_not_code() -> None:
    """SVG colors/font sizes and text escapes are fixed; code escapes survive."""
    stored = (
        "<div style='background:#fdf0ef;color:#c0392b'>"
        "<svg viewBox='0 0 10 10'>"
        "<rect fill='#fee2e2' stroke='#dc2626' font-size='11'/>"
        "<text>K0 \\u2192 S1</text>"
        "</svg></div>"
        "<pre><code>const arrow = '\\u2192'; const color = '#fee2e2';</code></pre>"
    )
    normalized = normalize_visual_html(stored)

    assert (
        "style='background:var(--diagram-failure-surface);color:var(--diagram-failure-ink)'"
        in normalized
    )
    assert "fill='var(--diagram-failure-surface)'" in normalized
    assert "stroke='var(--diagram-failure-line)'" in normalized
    assert "font-size='12'" in normalized
    assert "<text>K0 → S1</text>" in normalized
    assert "<code>const arrow = '\\u2192'; const color = '#fee2e2';</code>" in normalized


def test_diagram_base_css_exposes_structured_components_and_tones() -> None:
    """Shared stylesheet carries flow/sequence/trace/ring classes and tones."""
    for selector in [
        ".structured-flow-svg",
        ".structured-sequence-svg",
        ".structured-lifeline",
        ".structured-message-arrow",
        ".structured-trace-table",
        ".structured-ring-server",
        ".structured-ring-owner-link",
        ".structured-arrow-head.tone-success",
        ".structured-node.tone-failure",
        ".structured-message.tone-warning",
        ".structured-outcome.tone-success",
        "tone-alternative",
        "tone-inactive",
    ]:
        assert selector in DIAGRAM_BASE_CSS
    for variable in [
        "--diagram-success-surface",
        "--diagram-failure-line",
        "--diagram-warning-ink",
        "--diagram-emphasis-surface",
        "--diagram-accent-ink",
        "--diagram-muted",
    ]:
        assert variable in DIAGRAM_BASE_CSS
    # New structured visuals use paired theme variables, never light-only literals.
    assert "#fff" not in DIAGRAM_BASE_CSS.casefold()


def test_caption_decoding_renders_real_arrows() -> None:
    """Stored escaped caption arrows render as real arrow characters."""
    assert decode_visual_caption("K0\\u2192S1, K1\\u2192S2") == "K0→S1, K1→S2"
    assert decode_visual_caption("No escapes") == "No escapes"


def test_scope_visual_html_isolates_common_selectors_per_fragment() -> None:
    """Common fragment classes are scoped so multiple diagrams cannot collide."""
    html = (
        "<style>.box,.row b{background:#fee2e2}.wrap{color:#b91c1c}"
        "@media (max-width:400px){.box{font-size:11px}}</style>"
        "<div class='wrap'><div class='box'>A</div></div>"
    )
    first = scope_visual_html(html, "note-visual-1")
    second = scope_visual_html(html, "note-visual-2")

    assert "#note-visual-1 .box, #note-visual-1 .row b" in first
    assert "#note-visual-1 .wrap" in first
    assert "@media (max-width:400px){#note-visual-1 .box" in first
    assert "#note-visual-2 .box" in second
    assert "#note-visual-1 .box" not in second
    # Values normalized inside scoped rules too.
    assert "var(--diagram-failure-surface)" in first
    assert "font-size:12px" in first
