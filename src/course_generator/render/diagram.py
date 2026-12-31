"""Theme tokens, caption decoding, and safe render-time visual normalization.

Responsibilities:
- Define the opaque light/dark ``--diagram-*`` palette tokens shared by the
  standalone HTML export (the SPA reader mirrors the same tokens in index.css).
- Decode literal ``\\uXXXX`` escapes in visual captions for display while
  leaving code blocks and stored source untouched.
- Normalize known incompatible color pairs, literal light-only backgrounds,
  tiny font sizes, and excessive opacity in stored HTML/CSS fragments at render
  time without mutating stored HTML or doing blind replacements in text/code.
- Scope fragment CSS selectors when multiple fragments share one HTML document.

Boundaries: pure string transforms/constants; no I/O, database, or rendering of
outer page structure.
"""

from __future__ import annotations

import re

from ..domain.note_blocks import display_visual_caption

# Opaque paired diagram tokens per theme. Values intentionally live as direct
# hex pairs (not translucent semantic tints) so sandboxed iframes and exported
# standalone files keep deterministic contrast without app CSS.
DIAGRAM_TOKENS_LIGHT: dict[str, str] = {
    "surface": "#ffffff",
    "surface-2": "#f0f2f5",
    "ink": "#171a20",
    "ink-2": "#2b303a",
    "muted": "#586170",
    "line": "#cdd2da",
    "accent": "#285ab5",
    "accent-ink": "#ffffff",
    "emphasis-surface": "#eaf0fb",
    "emphasis-ink": "#1f4692",
    "emphasis-line": "#c5d6f2",
    "warning-surface": "#fdf5e8",
    "warning-ink": "#7a4a08",
    "warning-line": "#eed8b0",
    "failure-surface": "#fdf0f0",
    "failure-ink": "#b22d2d",
    "failure-line": "#f1cccc",
    "success-surface": "#edf7f1",
    "success-ink": "#18754a",
    "success-line": "#c9e4d5",
}
DIAGRAM_TOKENS_DARK: dict[str, str] = {
    "surface": "#1c1c1c",
    "surface-2": "#252525",
    "ink": "#f4f2ee",
    "ink-2": "#b8b5af",
    "muted": "#969696",
    "line": "#4a4a4a",
    "accent": "#f4ba65",
    "accent-ink": "#121212",
    "emphasis-surface": "#2a2f36",
    "emphasis-ink": "#92b7f5",
    "emphasis-line": "#4b5a6e",
    "warning-surface": "#362f25",
    "warning-ink": "#f4ba65",
    "warning-line": "#6b5524",
    "failure-surface": "#352828",
    "failure-ink": "#f08080",
    "failure-line": "#7a3a3a",
    "success-surface": "#25322c",
    "success-ink": "#67d6a0",
    "success-line": "#2e5e43",
}

# Shared diagram stylesheet: named surface/text pair classes, semantic tones,
# connectors, labels, captions, responsive SVG defaults, accessible default
# SVG text, and static structured-diagram (flow/sequence/trace/ring) rules.
DIAGRAM_BASE_CSS = """
svg { max-width: 100%; height: auto; }
svg text:not([fill]) { fill: currentColor; }
small { font-size: max(12px, 0.85em); }
.diagram-node { background: var(--diagram-surface); color: var(--diagram-ink);
  border: 1px solid var(--diagram-line); border-radius: 8px; padding: 8px 10px;
  font-size: 14px; line-height: 1.35; }
.diagram-node--emphasis { background: var(--diagram-emphasis-surface);
  color: var(--diagram-emphasis-ink); border-color: var(--diagram-emphasis-line); }
.diagram-node--warning { background: var(--diagram-warning-surface);
  color: var(--diagram-warning-ink); border-color: var(--diagram-warning-line); }
.diagram-node--failure { background: var(--diagram-failure-surface);
  color: var(--diagram-failure-ink); border-color: var(--diagram-failure-line); }
.diagram-node--success { background: var(--diagram-success-surface);
  color: var(--diagram-success-ink); border-color: var(--diagram-success-line); }
.diagram-connector { color: var(--diagram-accent); stroke: var(--diagram-accent);
  fill: var(--diagram-accent); }
.diagram-label { color: var(--diagram-ink); font-size: 14px; }
.diagram-muted, .diagram-caption { color: var(--diagram-muted); font-size: 13px; }
.tone-active { color: var(--diagram-accent); }
.tone-success { color: var(--diagram-success-ink); }
.tone-failure { color: var(--diagram-failure-ink); }
.tone-warning { color: var(--diagram-warning-ink); }
.tone-alternative { color: var(--diagram-emphasis-ink); }
.tone-inactive { color: var(--diagram-muted); }
.structured-diagram-visual { color: var(--diagram-ink); font-size: 14px;
  line-height: 1.45; }
.structured-flow-svg, .structured-sequence-svg { display: block; width: 100%;
  height: auto; }
.structured-node-box { fill: var(--diagram-surface);
  stroke: var(--diagram-line); stroke-width: 1.5; }
.structured-node-label { fill: var(--diagram-ink); font-size: 13px;
  font-weight: 600; }
.structured-node-description { fill: var(--diagram-muted); font-size: 12px; }
.structured-node.tone-active .structured-node-box {
  fill: var(--diagram-emphasis-surface); stroke: var(--diagram-accent); }
.structured-node.tone-active .structured-node-label { fill: var(--diagram-ink); }
.structured-node.tone-alternative .structured-node-box {
  fill: var(--diagram-emphasis-surface);
  stroke: var(--diagram-emphasis-line); }
.structured-node.tone-alternative .structured-node-label {
  fill: var(--diagram-emphasis-ink); }
.structured-node.tone-success .structured-node-box {
  fill: var(--diagram-success-surface);
  stroke: var(--diagram-success-line); }
.structured-node.tone-success .structured-node-label {
  fill: var(--diagram-success-ink); }
.structured-node.tone-failure .structured-node-box {
  fill: var(--diagram-failure-surface);
  stroke: var(--diagram-failure-line); }
.structured-node.tone-failure .structured-node-label {
  fill: var(--diagram-failure-ink); }
.structured-node.tone-warning .structured-node-box {
  fill: var(--diagram-warning-surface);
  stroke: var(--diagram-warning-line); }
.structured-node.tone-warning .structured-node-label {
  fill: var(--diagram-warning-ink); }
.structured-node.tone-inactive .structured-node-box {
  fill: var(--diagram-surface-2); stroke: var(--diagram-line);
  stroke-dasharray: 4 3; }
.structured-node.tone-inactive .structured-node-label {
  fill: var(--diagram-muted); }
.structured-node.tone-inactive .structured-node-description {
  fill: var(--diagram-muted); }
.structured-group-box { fill: var(--diagram-surface-2);
  stroke: var(--diagram-line); stroke-dasharray: 5 4; }
.structured-group-label { fill: var(--diagram-muted); font-size: 12px;
  font-weight: 600; }
.structured-edge { fill: none; stroke: var(--diagram-accent);
  stroke-width: 1.8; stroke-linecap: round; }
.structured-arrow-head { fill: var(--diagram-accent); }
.structured-arrow-head.tone-active { fill: var(--diagram-accent); }
.structured-arrow-head.tone-success { fill: var(--diagram-success-ink); }
.structured-arrow-head.tone-failure { fill: var(--diagram-failure-ink); }
.structured-arrow-head.tone-warning { fill: var(--diagram-warning-ink); }
.structured-arrow-head.tone-alternative {
  fill: var(--diagram-emphasis-ink); }
.structured-arrow-head.tone-inactive { fill: var(--diagram-muted); }
.structured-edge-label-bg { fill: var(--diagram-surface);
  stroke: var(--diagram-line); }
.structured-edge-label { fill: var(--diagram-ink-2); font-size: 12px; }
.structured-participant-box { fill: var(--diagram-surface-2);
  stroke: var(--diagram-line); stroke-width: 1.5; }
.structured-participant-label { fill: var(--diagram-ink); font-size: 13px;
  font-weight: 600; }
.structured-lifeline { stroke: var(--diagram-line); stroke-width: 1.4;
  stroke-dasharray: 5 5; }
.structured-message-arrow { fill: none; stroke: var(--diagram-accent);
  stroke-width: 1.8; }
.structured-message.is-response .structured-message-arrow {
  stroke-dasharray: 6 4; }
.structured-message-label-bg { fill: var(--diagram-surface);
  stroke: var(--diagram-line); }
.structured-message-label { fill: var(--diagram-ink); font-size: 12px;
  font-weight: 600; }
.structured-message-badge { fill: var(--diagram-surface);
  stroke: var(--diagram-line); }
.structured-message-order { fill: var(--diagram-ink-2); font-size: 12px;
  font-weight: 700; }
.structured-message.tone-active .structured-message-arrow {
  stroke: var(--diagram-accent); }
.structured-message.tone-success .structured-message-arrow {
  stroke: var(--diagram-success-ink); }
.structured-message.tone-failure .structured-message-arrow {
  stroke: var(--diagram-failure-ink); }
.structured-message.tone-warning .structured-message-arrow {
  stroke: var(--diagram-warning-ink); }
.structured-message.tone-alternative .structured-message-arrow {
  stroke: var(--diagram-emphasis-ink); }
.structured-message.tone-inactive .structured-message-arrow {
  stroke: var(--diagram-muted); stroke-dasharray: 2 4; }
.structured-message.tone-success .structured-message-badge {
  fill: var(--diagram-success-surface);
  stroke: var(--diagram-success-line); }
.structured-message.tone-failure .structured-message-badge {
  fill: var(--diagram-failure-surface);
  stroke: var(--diagram-failure-line); }
.structured-message.tone-warning .structured-message-badge {
  fill: var(--diagram-warning-surface);
  stroke: var(--diagram-warning-line); }
.structured-message.tone-alternative .structured-message-badge {
  fill: var(--diagram-emphasis-surface);
  stroke: var(--diagram-emphasis-line); }
.structured-trace { display: grid; gap: 10px; }
.structured-state, .structured-outcome { margin: 0; color: var(--diagram-ink); }
.structured-state-text { color: var(--diagram-ink-2); }
.structured-meter { display: inline-flex; gap: 3px; margin-left: 8px;
  vertical-align: middle; }
.structured-meter-dot { display: inline-block; width: 9px; height: 9px;
  border-radius: 50%; border: 1px solid var(--diagram-line);
  background: var(--diagram-surface); }
.structured-meter-dot.is-filled { background: var(--diagram-accent);
  border-color: var(--diagram-accent); }
.structured-trace-table { width: 100%; border-collapse: collapse;
  font-size: 13px; }
.structured-trace-table th { text-align: left; color: var(--diagram-muted);
  font-size: 12px; font-weight: 600; padding: 4px 8px;
  border-bottom: 1px solid var(--diagram-line); }
.structured-trace-table td { padding: 7px 8px;
  border-bottom: 1px solid var(--diagram-line); color: var(--diagram-ink-2);
  vertical-align: top; }
.structured-event-index { width: 2em; color: var(--diagram-muted);
  font-variant-numeric: tabular-nums; }
.structured-event-label { color: var(--diagram-ink); font-weight: 600; }
.structured-event-state { color: var(--diagram-ink-2); }
.structured-delta-cell { white-space: nowrap; }
.structured-delta { font-weight: 700; color: var(--diagram-ink-2); }
.structured-delta.is-up { color: var(--diagram-success-ink); }
.structured-delta.is-down { color: var(--diagram-warning-ink); }
.structured-delta.is-same { color: var(--diagram-muted); }
.structured-delta-values { color: var(--diagram-muted); font-size: 12px; }
.structured-outcome { padding: 8px 10px; border: 1px solid var(--diagram-line);
  border-radius: 8px; background: var(--diagram-surface-2); }
.structured-outcome.tone-success { border-color: var(--diagram-success-line);
  background: var(--diagram-success-surface);
  color: var(--diagram-success-ink); }
.structured-outcome.tone-failure { border-color: var(--diagram-failure-line);
  background: var(--diagram-failure-surface);
  color: var(--diagram-failure-ink); }
.structured-outcome-badge { display: inline-block; margin-left: 8px;
  padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 700;
  border: 1px solid currentColor; }
.structured-outcome-badge.tone-success { color: var(--diagram-success-ink);
  background: var(--diagram-success-surface); }
.structured-outcome-badge.tone-failure { color: var(--diagram-failure-ink);
  background: var(--diagram-failure-surface); }
.structured-ring-wrap { display: flex; flex-wrap: wrap; gap: 14px;
  align-items: center; }
.structured-ring { display: block; width: 100%; max-width: 360px;
  height: auto; margin: 0 auto; }
.structured-ring-track { fill: none; stroke: var(--diagram-line);
  stroke-width: 2; }
.structured-ring-inner { fill: none; stroke: var(--diagram-line);
  stroke-width: 1; stroke-dasharray: 4 4; }
.structured-ring-server-circle { fill: var(--diagram-emphasis-surface);
  stroke: var(--diagram-emphasis-line); stroke-width: 2; }
.structured-ring-server-marker { fill: var(--diagram-emphasis-ink);
  font-size: 12px; font-weight: 700; }
.structured-ring-server-label { fill: var(--diagram-ink); font-size: 12px;
  font-weight: 600; }
.structured-ring-server.is-unavailable .structured-ring-server-circle {
  fill: var(--diagram-failure-surface); stroke: var(--diagram-failure-line);
  stroke-dasharray: 4 3; }
.structured-ring-server.is-unavailable .structured-ring-server-marker {
  fill: var(--diagram-failure-ink); }
.structured-ring-server.is-unavailable .structured-ring-server-label {
  fill: var(--diagram-muted); }
.structured-ring-server.is-owner-highlight .structured-ring-server-circle {
  stroke: var(--diagram-accent); stroke-width: 3; }
.structured-ring-unavailable-slash { stroke: var(--diagram-failure-ink);
  stroke-width: 2; stroke-linecap: round; }
.structured-ring-unavailable-label { fill: var(--diagram-failure-ink);
  font-size: 12px; font-weight: 600; }
.structured-ring-key-circle { fill: var(--diagram-accent);
  stroke: var(--diagram-accent); }
.structured-ring-key-marker { fill: var(--diagram-accent-ink); font-size: 12px;
  font-weight: 700; }
.structured-ring-key-label { fill: var(--diagram-ink); font-size: 12px;
  font-weight: 600; }
.structured-ring-key.is-moved .structured-ring-key-circle {
  stroke: var(--diagram-warning-ink); stroke-width: 2.5; }
.structured-ring-owner-link { fill: none; stroke: var(--diagram-accent);
  stroke-width: 2.4; }
.structured-ring-owner-label { fill: var(--diagram-accent); font-size: 12px;
  font-weight: 700; }
.structured-ring-direction-arc { fill: none; stroke: var(--diagram-muted);
  stroke-width: 1.8; }
.structured-ring-direction-head { fill: var(--diagram-muted); }
.structured-ring-direction { fill: var(--diagram-muted); font-size: 12px; }
.structured-ring-server-label { paint-order: stroke;
  stroke: var(--diagram-surface); stroke-width: 3px; stroke-linejoin: round; }
.structured-ring-key-label { paint-order: stroke;
  stroke: var(--diagram-surface); stroke-width: 3px; stroke-linejoin: round; }
.structured-ring-owner-label { paint-order: stroke;
  stroke: var(--diagram-surface); stroke-width: 3px; stroke-linejoin: round; }
.structured-ring-direction { paint-order: stroke;
  stroke: var(--diagram-surface); stroke-width: 3px; stroke-linejoin: round; }
.structured-ring-legend { flex: 1 1 220px; min-width: 0;
  color: var(--diagram-ink-2); font-size: 13px; }
.structured-ring-legend p { margin: 4px 0; color: var(--diagram-ink); }
.structured-ring-legend ul { margin: 0 0 8px; padding-left: 1.2em; }
.structured-ring-change { margin: 4px 0 0; color: var(--diagram-warning-ink);
  font-size: 12px; }
""".strip()

_ESCAPE_RE = re.compile(r"\\u([0-9a-fA-F]{4})")

_SURFACE_LITERALS: dict[str, str] = {
    "#fee2e2": "failure",
    "#fdf0ef": "failure",
    "#fdf0f0": "failure",
    "#fecaca": "failure",
    "#dcfce7": "success",
    "#eaf7ef": "success",
    "#dbeafe": "emphasis",
    "#eef2ff": "emphasis",
    "#eaf2ff": "emphasis",
    "#fef3c7": "warning",
    "#fdf6e9": "warning",
    "#fff7e6": "warning",
}
_LINE_LITERALS: dict[str, str] = {
    "#c0392b": "failure",
    "#dc2626": "failure",
    "#b91c1c": "failure",
    "#b22d2d": "failure",
    "#f87171": "failure",
    "#fca5a5": "failure",
    "#1e8449": "success",
    "#16a34a": "success",
    "#4ade80": "success",
    "#86efac": "success",
    "#d97706": "warning",
    "#f59e0b": "warning",
    "#fcd34d": "warning",
}
_INK_LITERALS: dict[str, str] = {
    "#c0392b": "failure",
    "#dc2626": "failure",
    "#b91c1c": "failure",
    "#b22d2d": "failure",
    "#1e8449": "success",
    "#16a34a": "success",
    "#18754a": "success",
    "#d97706": "warning",
    "#b45309": "warning",
    "#945c0b": "warning",
}
_ACCENT_LITERALS = frozenset({"#2563eb", "#0b6e99", "#3366cc", "#4f46e5", "#1d4ed8", "#1e40af"})
# Literal gold chip background had white text at 2.87:1; #7a5b00 keeps white
# labels above 4.5:1 in both themes and preserves the original color cue.
_FIXED_BACKGROUNDS = {"#b7950b": "#7a5b00", "#1e8449": "#18754a"}


def _tokens_css(theme: str) -> str:
    """Render one theme's diagram custom properties as a CSS declaration list."""
    tokens = DIAGRAM_TOKENS_DARK if theme == "dark" else DIAGRAM_TOKENS_LIGHT
    return "\n  ".join(f"--diagram-{name}: {value};" for name, value in tokens.items())


def diagram_tokens_css(theme: str) -> str:
    """Return opaque ``--diagram-*`` declarations for ``light`` or ``dark``.

    Args:
        theme: ``"light"`` or ``"dark"``.

    Returns:
        CSS custom-property declarations (without surrounding braces).
    """
    return _tokens_css(theme)


def decode_visual_caption(text: str) -> str:
    """Expose the shared caption display decoder for renderers."""
    return display_visual_caption(text)


def _map_color(value: str, mapping: dict[str, str]) -> str:
    """Map literal colors in ``value`` while preserving ``var(...)`` tokens."""
    pattern = re.compile(r"var\([^()]*(?:\([^()]*\)[^()]*)*\)|#[0-9a-fA-F]{3,8}\b", re.IGNORECASE)

    def repl(match: re.Match[str]) -> str:
        token = match.group(0)
        if token.lower().startswith("var("):
            return token
        return mapping.get(token.lower(), token)

    return pattern.sub(repl, value)


def _surface_mapping() -> dict[str, str]:
    """Build background-surface literal mapping."""
    mapping = {key: f"var(--diagram-{tone}-surface)" for key, tone in _SURFACE_LITERALS.items()}
    mapping.update(_FIXED_BACKGROUNDS)
    for literal in _ACCENT_LITERALS:
        mapping[literal] = "var(--diagram-accent)"
    return mapping


def _line_mapping() -> dict[str, str]:
    """Build border/stroke literal mapping."""
    mapping = {key: f"var(--diagram-{tone}-line)" for key, tone in _LINE_LITERALS.items()}
    for literal in _ACCENT_LITERALS:
        mapping[literal] = "var(--diagram-accent)"
    return mapping


def _ink_mapping() -> dict[str, str]:
    """Build text/icon literal mapping."""
    mapping = {key: f"var(--diagram-{tone}-ink)" for key, tone in _INK_LITERALS.items()}
    for literal in _ACCENT_LITERALS:
        mapping[literal] = "var(--diagram-accent)"
    return mapping


_SURFACE_MAP = _surface_mapping()
_LINE_MAP = _line_mapping()
_INK_MAP = _ink_mapping()


def _normalize_declarations(declarations: str) -> str:
    """Normalize one CSS declaration list or inline style string safely."""
    parts = declarations.split(";")
    parsed: list[tuple[str, str]] = []
    for part in parts:
        if not part.strip():
            continue
        if ":" not in part:
            parsed.append(("", part))
            continue
        prop, value = part.split(":", 1)
        parsed.append((prop.strip(), value.strip()))

    has_accent_background = any(
        prop.casefold() in {"background", "background-color"}
        and (
            _map_color(value, _SURFACE_MAP) == "var(--diagram-accent)"
            or bool(re.search(r"var\(\s*--(?:diagram-)?accent(?:\s*[,)])", value, re.IGNORECASE))
            or any(literal in value.lower() for literal in _ACCENT_LITERALS)
        )
        for prop, value in parsed
        if prop
    )

    out: list[str] = []
    for prop, value in parsed:
        if not prop:
            out.append(value)
            continue
        lower = prop.casefold()
        updated = value
        if lower in {"background", "background-color"}:
            updated = _map_color(updated, _SURFACE_MAP)
        elif lower in {
            "border",
            "border-color",
            "border-inline",
            "border-block",
        } or lower.startswith("border-"):
            updated = _map_color(updated, _LINE_MAP)
        elif lower in {"color", "fill", "stroke"}:
            if lower == "color":
                updated = _map_color(updated, _INK_MAP)
            elif lower == "stroke":
                updated = _map_color(updated, _LINE_MAP)
            else:
                updated = _map_color(updated, _INK_MAP)
        elif lower == "font-size":
            match = re.fullmatch(r"(\d+(?:\.\d+)?)px", updated)
            if match and float(match.group(1)) < 12:
                updated = "12px"
        elif lower == "opacity":
            try:
                opacity = float(updated)
            except ValueError:
                opacity = 1.0
            if opacity < 0.7:
                updated = "0.7"
        if lower == "color" and has_accent_background:
            updated = "var(--diagram-accent-ink)"
        out.append(f"{prop}:{updated}")
    if has_accent_background and not any(prop.casefold() == "color" for prop, _ in parsed if prop):
        out.append("color:var(--diagram-accent-ink)")
    return ";".join(out)


def normalize_visual_css(css: str) -> str:
    """Normalize declarations in CSS rules without touching selectors/text."""
    rule_re = re.compile(r"([^{}]+)\{([^{}]*)\}")

    def repl(match: re.Match[str]) -> str:
        selector, declarations = match.group(1), match.group(2)
        normalized = _normalize_declarations(declarations)
        return f"{selector}{{{normalized}}}"

    return rule_re.sub(repl, css)


def _decode_html_text_escapes(html: str) -> str:
    """Decode literal unicode escapes in HTML text, skipping code/pre/style."""
    parts = re.split(r"(<[^>]+>)", html)
    skip_stack: list[str] = []
    out: list[str] = []
    tag_re = re.compile(r"^<\s*(/?)\s*([a-zA-Z0-9-]+)")
    for part in parts:
        if part.startswith("<") and part.endswith(">"):
            match = tag_re.match(part)
            if match:
                closing, name = match.group(1), match.group(2).lower()
                if name in {"code", "pre", "style"}:
                    self_closing = part.rstrip().endswith("/>")
                    if closing:
                        if skip_stack and skip_stack[-1] == name:
                            skip_stack.pop()
                    elif not self_closing:
                        skip_stack.append(name)
            out.append(part)
            continue
        out.append(
            _ESCAPE_RE.sub(lambda m: chr(int(m.group(1), 16)), part) if not skip_stack else part
        )
    return "".join(out)


def normalize_visual_html(html: str) -> str:
    """Return a render-safe normalized copy of one stored visual fragment.

    Preserves the original stored string; callers render the returned copy.
    Only targeted CSS declarations, color presentation attributes, safe font
    sizing/opacity, and unicode escapes outside code/pre/style are normalized.

    Args:
        html: Stored or newly generated HTML/CSS visual fragment.

    Returns:
        Normalized HTML fragment; empty input returns empty string.
    """
    if not html.strip():
        return ""
    result = re.sub(
        r"(<style\b[^>]*>)(.*?)(</style>)",
        lambda match: f"{match.group(1)}{normalize_visual_css(match.group(2))}{match.group(3)}",
        html,
        flags=re.IGNORECASE | re.DOTALL,
    )

    def normalize_inline(match: re.Match[str]) -> str:
        quote = match.group(2)
        return f"{match.group(1)}{quote}{_normalize_declarations(match.group(3))}{quote}"

    result = re.sub(
        r"(\bstyle\s*=\s*)([\"'])(.*?)\2",
        normalize_inline,
        result,
        flags=re.IGNORECASE | re.DOTALL,
    )

    def normalize_attr(match: re.Match[str]) -> str:
        name, quote, value = match.group(1), match.group(2), match.group(3)
        lower = name.lower()
        if lower == "font-size":
            stripped = value.strip()
            if re.fullmatch(r"\d+(?:\.\d+)?", stripped) and float(stripped) < 12:
                value = "12"
        else:
            mapping = _LINE_MAP if lower == "stroke" else _INK_MAP
            if lower == "fill":
                # Surface fills (SVG rectangles) take surface tokens first.
                mapped_surface = _map_color(value, _SURFACE_MAP)
                value = mapped_surface if mapped_surface != value else _map_color(value, _LINE_MAP)
            else:
                value = _map_color(value, mapping)
        return f"{name}={quote}{value}{quote}"

    result = re.sub(
        r"\b(fill|stroke|font-size)\s*=\s*([\"'])(.*?)\2",
        normalize_attr,
        result,
        flags=re.IGNORECASE | re.DOTALL,
    )
    return _decode_html_text_escapes(result)


def _scope_css(css: str, prefix: str) -> str:
    """Prefix CSS selectors with a fragment scope id, descending into @media."""
    out: list[str] = []
    i = 0
    length = len(css)
    while i < length:
        while i < length and css[i].isspace():
            i += 1
        if i >= length:
            break
        open_brace = css.find("{", i)
        if open_brace == -1:
            out.append(css[i:])
            break
        selector = css[i:open_brace].strip()
        depth = 1
        j = open_brace + 1
        while j < length and depth:
            if css[j] == "{":
                depth += 1
            elif css[j] == "}":
                depth -= 1
            j += 1
        body = css[open_brace + 1 : j - 1]
        if selector.startswith("@"):
            if selector.split(None, 1)[0].split("(", 1)[0].lower() in {
                "@media",
                "@supports",
                "@layer",
                "@container",
            }:
                out.append(f"{selector}{{{_scope_css(body, prefix)}}}")
            else:
                out.append(f"{selector}{{{body}}}")
        else:
            scoped_selectors: list[str] = []
            for part in selector.split(","):
                item = part.strip()
                if not item:
                    continue
                if item in {"html", "body", ":root"}:
                    scoped_selectors.append(prefix)
                elif item.startswith(prefix):
                    scoped_selectors.append(item)
                else:
                    scoped_selectors.append(f"{prefix} {item}")
            out.append(f"{', '.join(scoped_selectors)} {{{body}}}")
        i = j
    return "".join(out)


def scope_visual_html(html: str, scope_id: str) -> str:
    """Normalize and scope CSS selectors under one wrapper id.

    Args:
        html: Stored HTML/CSS visual fragment.
        scope_id: Wrapper element id (without ``#``) unique in the document.

    Returns:
        Normalized fragment with each `<style>` rule prefixed by
        ``#<scope_id>`` so common classes like ``.box``/``.row``/``.wrap``
        cannot affect other diagrams or the exported document.
    """
    normalized = normalize_visual_html(html)
    if not normalized:
        return ""
    prefix = f"#{scope_id}"
    return re.sub(
        r"(<style\b[^>]*>)(.*?)(</style>)",
        lambda match: f"{match.group(1)}{_scope_css(match.group(2), prefix)}{match.group(3)}",
        normalized,
        flags=re.IGNORECASE | re.DOTALL,
    )
