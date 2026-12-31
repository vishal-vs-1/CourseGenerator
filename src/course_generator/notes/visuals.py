"""Validation rules for LLM-generated per-section HTML/CSS visuals.

The model returns a small self-contained HTML fragment plus optional scoped CSS
(``<style>``) to visualize a subtopic. This module owns the security/size
contract enforced before persistence/import and before rendering in a sandboxed
iframe: no scripts, event handlers, forms/iframes, external URLs/resources, or
oversized payloads. It validates and rejects (the caller may repair once); it is
not a general HTML sanitizer.
"""

from __future__ import annotations

import re

# Prompt asks for ~6000 chars; allow headroom but keep stored notes bounded.
MAX_VISUAL_HTML_CHARS = 12_000

_FORBIDDEN_TAG = re.compile(
    r"<\s*/?\s*(script|iframe|object|embed|link|meta|base|form|input|button|"
    r"select|textarea|option|audio|video|source|track|canvas|html|head|body|"
    r"foreignobject)\b",
    re.IGNORECASE,
)
_EVENT_ATTR = re.compile(r"[\s\"']on[a-z]+\s*=", re.IGNORECASE)
_CSS_EXTERNAL = re.compile(
    r"(?:@import|url\s*\(|expression\s*\(|behavior\s*:|-moz-binding|javascript:|"
    r"vbscript:|data:)",
    re.IGNORECASE,
)
_EXTERNAL_URL = re.compile(r"\bhttps?://", re.IGNORECASE)
_PROTOCOL_RELATIVE_ATTR = re.compile(
    r"\b(?:src|href|action|poster|xlink:href)\s*=\s*[\"']?\s*//",
    re.IGNORECASE,
)
_DOCTYPE = re.compile(r"<!doctype", re.IGNORECASE)


def visual_html_error(html: str) -> str | None:
    """Return a validation error for one visual HTML fragment, or None when safe.

    Args:
        html: Candidate HTML/CSS fragment from an LLM, backup import, or API.

    Returns:
        A short human-readable error when the fragment is too large or contains
        forbidden executable/external content; None when acceptable.
    """
    cleaned = html.strip()
    if not cleaned:
        return "visual_html is empty"
    if len(cleaned) > MAX_VISUAL_HTML_CHARS:
        return f"visual_html exceeds {MAX_VISUAL_HTML_CHARS} characters"
    if _DOCTYPE.search(cleaned):
        return "visual_html must be a fragment without a doctype"
    match = _FORBIDDEN_TAG.search(cleaned)
    if match is not None:
        return f"visual_html must not contain <{match.group(1).lower()}> elements"
    if _EVENT_ATTR.search(cleaned):
        return "visual_html must not contain inline event handlers"
    if _CSS_EXTERNAL.search(cleaned):
        return "visual_html must not use external resources or CSS urls"
    if _EXTERNAL_URL.search(cleaned):
        return "visual_html must not contain external URLs"
    if _PROTOCOL_RELATIVE_ATTR.search(cleaned):
        return "visual_html must not contain protocol-relative resource URLs"
    return None


def safe_visual_html(html: str) -> str:
    """Return the trimmed visual when valid, else an empty string.

    Args:
        html: Candidate HTML/CSS fragment.

    Returns:
        The trimmed safe fragment, or "" when validation rejects it.
    """
    return html.strip() if visual_html_error(html) is None else ""
