"""Pure helpers for ordered note blocks and legacy section compatibility.

Responsibilities:
- Define the canonical note block types and serialize/deserialize block
  dictionaries for storage, backups, and API payloads.
- Project legacy body/visual/examples sections into equivalent ordered blocks
  for text search, word counts, and renderers that do not need a separate
  legacy branch.
- Extract plain searchable text from blocks without any HTML/CSS markup.

Boundaries:
- No database, HTTP, LLM, or HTML rendering imports.
- Legacy diagram rendering stays a section-level fallback owned by renderers.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from .models import NoteBlock, NoteExample, NoteSection

BLOCK_TYPES: tuple[str, ...] = (
    "paragraph",
    "code",
    "output",
    "callout",
    "table",
    "example",
    "visual",
    "self_check",
)
CALLOUT_VARIANTS: frozenset[str] = frozenset(
    {"definition", "observation", "common_mistake", "tip", "note", "analogy", "counterexample"}
)
EXAMPLE_VARIANTS: frozenset[str] = frozenset(
    {
        "introductory",
        "worked",
        "progressive",
        "counterexample",
        "real_world",
        "predict_result",
        "incorrect_vs_corrected",
    }
)

_BLOCK_TYPE_ALIASES: dict[str, tuple[str, str]] = {
    # alias -> (canonical type, implied callout/example variant)
    "text": ("paragraph", ""),
    "definition": ("callout", "definition"),
    "analogy": ("callout", "analogy"),
    "observation": ("callout", "observation"),
    "common_mistake": ("callout", "common_mistake"),
    "commonmistake": ("callout", "common_mistake"),
    "counterexample": ("callout", "counterexample"),
    "tip": ("callout", "tip"),
    "note": ("callout", "note"),
    "worked_example": ("example", "worked"),
    "workedexample": ("example", "worked"),
    "process": ("paragraph", ""),
    "formula": ("paragraph", ""),
    "derivation": ("paragraph", ""),
    "checkpoint": ("self_check", ""),
    "exercise": ("self_check", ""),
    "summary": ("paragraph", ""),
}


def normalize_block_type(raw: str) -> tuple[str, str]:
    """Map common block type spellings to ``(canonical_type, implied_variant)``.

    Args:
        raw: Model/author supplied block type string.

    Returns:
        Canonical type in :data:`BLOCK_TYPES` and an optional implied variant
        (callout/example kind); unknown types fall back to ``paragraph``.
    """
    key = " ".join(str(raw).strip().lower().replace("-", "_").split())
    if key in BLOCK_TYPES:
        return key, ""
    alias = _BLOCK_TYPE_ALIASES.get(key)
    if alias is not None:
        return alias
    return "paragraph", ""


# Bounds imported or edited block ids so payloads cannot carry unbounded keys.
MAX_BLOCK_ID_LENGTH = 64


def normalize_block_id(value: object) -> str:
    """Return a trimmed, length-capped block id, or empty for non-strings.

    Args:
        value: Raw id from API, storage, or import input.

    Returns:
        Normalized block id capped at :data:`MAX_BLOCK_ID_LENGTH`; empty when
        the input is missing, not a string, or only whitespace.
    """
    return _as_text(value).strip()[:MAX_BLOCK_ID_LENGTH]


def block_to_dict(block: NoteBlock) -> dict[str, object]:
    """Serialize one block, omitting empty fields to stay compact.

    Args:
        block: Domain note block.

    Returns:
        JSON-ready dictionary carrying only populated fields; ``type`` is
        always included and ``id`` is included only when non-empty.
    """
    payload: dict[str, object] = {"type": block.type}
    if block.id:
        payload["id"] = block.id
    if block.text:
        payload["text"] = block.text
    if block.title:
        payload["title"] = block.title
    if block.variant:
        payload["variant"] = block.variant
    if block.language:
        payload["language"] = block.language
    if block.code:
        payload["code"] = block.code
    if block.headers:
        payload["headers"] = list(block.headers)
    if block.rows:
        payload["rows"] = [list(row) for row in block.rows]
    if block.visual_html:
        payload["visual_html"] = block.visual_html
    if block.visual_caption:
        payload["visual_caption"] = block.visual_caption
    if block.diagram:
        payload["diagram"] = block.diagram
    if block.question:
        payload["question"] = block.question
    if block.answer:
        payload["answer"] = block.answer
    return payload


def _as_text(value: object) -> str:
    """Return ``value`` when it is a string, else an empty string."""
    return value if isinstance(value, str) else ""


def block_from_dict(item: dict[str, object], *, validate_visual: bool = False) -> NoteBlock:
    """Deserialize one stored/imported block dictionary defensively.

    Args:
        item: Raw block mapping from storage, backup, or API input.
        validate_visual: When True, drop unsafe/empty visual HTML using the
            visual validation contract (callers in import/API use True).

    Returns:
        A normalized :class:`NoteBlock`; malformed rows become empty paragraphs
        so callers can skip them without crashing.
    """
    raw_type = _as_text(item.get("type"))
    block_type, implied_variant = normalize_block_type(raw_type)
    block_id = normalize_block_id(item.get("id"))
    text = _as_text(item.get("text"))
    if not text:
        text = _as_text(item.get("body")) or _as_text(item.get("content"))
    title = _as_text(item.get("title"))
    variant = _as_text(item.get("variant")) or implied_variant
    language = _as_text(item.get("language"))
    code = _as_text(item.get("code"))
    if block_type == "code" and not code:
        code = _as_text(item.get("content")) or text
        text = ""
    headers_raw = item.get("headers") or item.get("columns") or ()
    headers = tuple(str(value) for value in headers_raw) if isinstance(headers_raw, list) else ()
    rows_raw = item.get("rows") or ()
    rows: list[tuple[str, ...]] = []
    if isinstance(rows_raw, list):
        for row in rows_raw:
            if isinstance(row, dict):
                # Keyed rows are normalized against header order when possible.
                if headers:
                    rows.append(tuple(str(row.get(header, "")) for header in headers))
                else:
                    rows.append(tuple(str(value) for value in row.values()))
            elif isinstance(row, list):
                rows.append(tuple(str(value) for value in row))
    visual_html = _as_text(item.get("visual_html")) or _as_text(item.get("html"))
    visual_caption = _as_text(item.get("visual_caption")) or _as_text(item.get("caption"))
    raw_diagram = item.get("diagram")
    diagram: dict[str, object] | None = None
    if isinstance(raw_diagram, dict):
        if validate_visual:
            from ..notes.structured_diagram import normalize_structured_diagram

            normalized = normalize_structured_diagram(raw_diagram)
            if normalized is not None:
                diagram = {str(key): value for key, value in normalized.items()}
                visual_html = ""
        else:
            diagram = {str(key): value for key, value in raw_diagram.items()}
    if validate_visual and visual_html:
        from ..notes.visuals import safe_visual_html

        visual_html = safe_visual_html(visual_html)
        if not visual_html:
            visual_caption = ""
    question = _as_text(item.get("question")) or _as_text(item.get("prompt"))
    answer = _as_text(item.get("answer"))
    if block_type == "self_check" and not question:
        question = text
        text = ""
    return NoteBlock(
        id=block_id,
        type=block_type,
        text=text,
        title=title,
        variant=variant,
        language=language,
        code=code,
        headers=headers,
        rows=tuple(rows),
        visual_html=visual_html,
        visual_caption=visual_caption,
        diagram=diagram,
        question=question,
        answer=answer,
    )


def legacy_section_blocks(section: NoteSection) -> tuple[NoteBlock, ...]:
    """Project a legacy body/visual/examples section into ordered blocks.

    Args:
        section: Section without ``blocks`` (or with empty blocks).

    Returns:
        Equivalent ordered blocks: paragraph body, then optional visual, then
        each inline worked example. Legacy Mermaid diagrams stay section-level
        and are handled by renderers separately.
    """
    blocks: list[NoteBlock] = []
    if section.body.strip():
        blocks.append(NoteBlock(type="paragraph", text=section.body))
    if section.visual_html.strip():
        blocks.append(
            NoteBlock(
                type="visual",
                visual_html=section.visual_html,
                visual_caption=section.visual_caption,
            )
        )
    for example in section.examples:
        blocks.append(
            NoteBlock(type="example", title=example.title, text=example.body, variant="worked")
        )
    return tuple(blocks)


def section_blocks(section: NoteSection) -> tuple[NoteBlock, ...]:
    """Return ordered blocks for a section, adapting legacy sections.

    Args:
        section: Domain note section.

    Returns:
        ``section.blocks`` when present, otherwise its legacy projection.
    """
    return section.blocks if section.blocks else legacy_section_blocks(section)


def display_visual_caption(text: str) -> str:
    """Render literal ``\\uXXXX`` escapes in a visual caption as real text.

    Only captions use this display helper; code blocks keep their literal
    escape sequences unchanged.

    Args:
        text: Stored visual caption.

    Returns:
        Caption with four-digit unicode escapes decoded (for example
        ``K0\\u2192S1`` becomes ``K0→S1``).
    """
    return re.sub(r"\\u([0-9a-fA-F]{4})", lambda match: chr(int(match.group(1), 16)), text)


def block_plain_text(block: NoteBlock) -> str:
    """Return readable plain text for search, word count, and fallbacks.

    Args:
        block: Note block to flatten.

    Returns:
        Space-joined text fields; visual HTML markup is not included (its
        caption is), and table cells are joined row by row.
    """
    parts: list[str] = [block.title, block.text, block.code, block.question, block.answer]
    if block.visual_caption:
        parts.append(display_visual_caption(block.visual_caption))
    if block.diagram:
        from ..notes.structured_diagram import structured_diagram_plain_text

        parts.append(structured_diagram_plain_text(block.diagram))
    if block.headers:
        parts.append(" ".join(block.headers))
    for row in block.rows:
        parts.append(" ".join(row))
    return " ".join(part.strip() for part in parts if part and part.strip())


def section_plain_text(section: NoteSection) -> str:
    """Return searchable text for one section including blocks or legacy fields.

    Args:
        section: Domain note section.

    Returns:
        Space-joined subtopic/heading/block text plus caption/example text.
    """
    parts: list[str] = [section.subtopic, section.heading]
    if section.blocks:
        parts.extend(block_plain_text(block) for block in section.blocks)
    else:
        parts.append(section.body)
        parts.append(display_visual_caption(section.visual_caption))
        if section.diagram:
            parts.append(str(section.diagram.get("caption", "")))
        parts.extend(f"{example.title} {example.body}" for example in section.examples)
    return " ".join(part.strip() for part in parts if part and part.strip())


def note_plain_text(note_sections: Iterable[NoteSection]) -> str:
    """Return searchable text for all sections of a note.

    Args:
        note_sections: Sections from one note.

    Returns:
        Space-joined section plain text.
    """
    return " ".join(section_plain_text(section) for section in note_sections if section)


def example_blocks(examples: Iterable[NoteExample]) -> tuple[NoteBlock, ...]:
    """Convert legacy note-level examples into ordered example blocks."""
    return tuple(
        NoteBlock(type="example", title=example.title, text=example.body, variant="worked")
        for example in examples
    )
