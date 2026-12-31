"""Obsidian vault ZIP renderer: interlinked Markdown notes with frontmatter."""

from __future__ import annotations

import io
import re
import zipfile
from collections.abc import Sequence

from ..domain.models import CourseTopic, Note, NoteBlock
from .diagram import decode_visual_caption
from .structured_diagram import render_structured_diagram

_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


def _fence_for(text: str) -> str:
    """Return a backtick fence long enough to wrap ``text`` without collisions."""
    fence = "```"
    while fence in text:
        fence += "`"
    return fence


def _fenced_lines(text: str, language: str = "") -> list[str]:
    """Render one fenced code block as Markdown lines."""
    body = text.rstrip("\n")
    fence = _fence_for(body)
    return [f"{fence}{language}", body, fence]


def _callout_heading(block: NoteBlock) -> str:
    """Build the callout label from variant and optional title."""
    variant = block.variant.strip().replace("_", " ")
    title = block.title.strip()
    if variant and title:
        return f"{variant.capitalize()}: {title}"
    if variant:
        return variant.capitalize()
    return title


def _blockquote_lines(text: str) -> list[str]:
    """Prefix every line of ``text`` as a Markdown blockquote line."""
    return [f"> {line}".rstrip() if line.strip() else ">" for line in text.splitlines() or [""]]


def _table_cell(value: object) -> str:
    """Escape one value for a Markdown table cell."""
    return str(value).replace("|", "\\|").replace("\n", " ").strip()


def _table_lines(block: NoteBlock) -> list[str]:
    """Render a table block as an Obsidian-compatible Markdown table."""
    headers = [str(cell) for cell in block.headers]
    rows = [[str(cell) for cell in row] for row in block.rows]
    if not headers and not rows:
        return []
    columns = max([len(headers), *(len(row) for row in rows)])
    if not headers:
        headers = [""] * columns
    elif len(headers) < columns:
        headers = [*headers, *([""] * (columns - len(headers)))]
    lines: list[str] = []
    if block.text.strip():
        lines += [f"**{block.text.strip()}**", ""]
    lines.append("| " + " | ".join(_table_cell(cell) for cell in headers) + " |")
    lines.append("| " + " | ".join("---" for _ in headers) + " |")
    for row in rows:
        padded = [*row, *([""] * max(0, len(headers) - len(row)))]
        lines.append("| " + " | ".join(_table_cell(cell) for cell in padded[: len(headers)]) + " |")
    return lines


def _block_lines(block: NoteBlock) -> list[str]:
    """Render one ordered note block as Obsidian Markdown lines."""
    if block.type == "paragraph":
        text = block.text.strip()
        return [text, ""] if text else []
    if block.type == "code":
        code = (block.code or block.text).strip("\n")
        if not code.strip():
            return []
        return [*_fenced_lines(code, block.language.strip()), ""]
    if block.type == "output":
        text = block.text.rstrip("\n")
        if not text.strip():
            return []
        return ["**Output:**", "", *_fenced_lines(text), ""]
    if block.type == "callout":
        text = block.text.strip()
        if not text:
            return []
        heading = _callout_heading(block)
        lines: list[str] = []
        if heading:
            lines += [f"> **{heading}**", ">"]
        lines += _blockquote_lines(text)
        return [*lines, ""]
    if block.type == "table":
        table_lines = _table_lines(block)
        return [*table_lines, ""] if table_lines else []
    if block.type == "example":
        text = block.text.strip()
        if not text:
            return []
        title = block.title.strip() or "Example"
        return [f"### Example: {title}", "", text, ""]
    if block.type == "visual":
        rendered = ""
        if block.diagram:
            rendered = render_structured_diagram(block.diagram)
        if not rendered and block.visual_html.strip():
            rendered = block.visual_html
        if not rendered:
            return []
        lines = [rendered, ""]
        if block.visual_caption.strip():
            caption = decode_visual_caption(block.visual_caption.strip())
            lines += [f"_{caption}_", ""]
        return lines
    if block.type == "self_check":
        question = (block.question or block.text).strip()
        if not question:
            return []
        lines = ["<details>", f"<summary>Check your understanding: {question}</summary>"]
        if block.answer.strip():
            lines += ["", block.answer.strip()]
        lines += ["</details>", ""]
        return lines
    text = block.text.strip()
    return [text, ""] if text else []


def _safe_filename(title: str, fallback: str) -> str:
    """Turn a topic title into a filesystem-safe Markdown filename stem."""
    cleaned = _BAD_FILENAME.sub(" ", title).strip().rstrip(".")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:80] or fallback


def _yaml_quote(text: str) -> str:
    """Quote a YAML scalar safely."""
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def render_obsidian_zip(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
) -> bytes:
    """Render a ZIP of interlinked Obsidian Markdown notes.

    Args:
        course_title: Course name used in frontmatter and index.
        topics: Topics in outline order.
        notes: Notes keyed by topic id.

    Returns:
        Raw ZIP bytes containing one Markdown file per topic plus ``Index.md``.
    """
    stems: dict[str, str] = {}
    used: set[str] = set()
    for index, topic in enumerate(topics, start=1):
        stem = _safe_filename(topic.title, f"Topic {index}")
        candidate = stem
        suffix = 2
        while candidate.lower() in used:
            candidate = f"{stem} {suffix}"
            suffix += 1
        used.add(candidate.lower())
        stems[topic.id] = candidate

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        index_lines = [
            "---",
            f"course: {_yaml_quote(course_title)}",
            "type: index",
            "---",
            "",
            f"# {course_title}",
            "",
        ]
        for topic in topics:
            index_lines.append(f"- [[{stems[topic.id]}]]")
        archive.writestr("Index.md", "\n".join(index_lines) + "\n")

        for topic in topics:
            stem = stems[topic.id]
            lines = [
                "---",
                f"title: {_yaml_quote(topic.title)}",
                f"course: {_yaml_quote(course_title)}",
                "tags:",
                "  - course",
                f"  - {_yaml_quote(topic.title.lower().replace(' ', '-'))}",
                "---",
                "",
                f"# {topic.title}",
                "",
            ]
            note = notes.get(topic.id)
            if note is None:
                lines += ["_No notes yet._", ""]
            else:
                lines += [note.summary, ""]
                for section in note.sections:
                    lines += [f"## {section.heading}", ""]
                    if section.subtopic:
                        lines += [f"**Subtopic:** {section.subtopic}", ""]
                    if section.blocks:
                        for block in section.blocks:
                            lines += _block_lines(block)
                        if section.diagram and section.diagram.get("mermaid"):
                            lines += ["```mermaid", section.diagram["mermaid"], "```", ""]
                        continue
                    lines += [section.body, ""]
                    if section.visual_html:
                        lines += [section.visual_html, ""]
                        if section.visual_caption:
                            caption = decode_visual_caption(section.visual_caption)
                            lines += [f"_{caption}_", ""]
                    if section.diagram and section.diagram.get("mermaid"):
                        lines += ["```mermaid", section.diagram["mermaid"], "```", ""]
                    for example in section.examples:
                        if example.title:
                            lines += [f"### Example: {example.title}", ""]
                        lines += [example.body, ""]
                if note.examples:
                    lines += ["## Examples", ""]
                    for example in note.examples:
                        if example.title:
                            lines += [f"### {example.title}", ""]
                        lines += [example.body, ""]
                if note.key_points:
                    lines += ["## Key points", ""]
                    lines += [f"- {point}" for point in note.key_points]
                    lines.append("")
                if note.diagram and note.diagram.get("mermaid"):
                    lines += ["## Diagram", "", "```mermaid", note.diagram["mermaid"], "```", ""]
            related = [stems[other.id] for other in topics if other.id != topic.id]
            if related:
                lines += ["## Related topics", ""]
                lines += [f"- [[{other}]]" for other in related]
                lines.append("")
            archive.writestr(f"{stem}.md", "\n".join(lines).rstrip() + "\n")
    return buffer.getvalue()
