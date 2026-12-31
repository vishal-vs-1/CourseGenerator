"""Dependency-free Microsoft Word (.docx) study guide renderer.

Builds a minimal valid OOXML package with zipfile so Word export works without
requiring python-docx at runtime. Text is XML-escaped and paragraphs carry
simple heading/body styles.
"""

from __future__ import annotations

import io
import re
import zipfile
from collections.abc import Sequence
from html import unescape
from xml.sax.saxutils import escape

from ..domain.models import CourseTopic, Note, NoteBlock
from ..notes.structured_diagram import structured_diagram_plain_text
from .diagram import decode_visual_caption

_CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
    '  <Default Extension="rels" '
    'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
    '  <Default Extension="xml" ContentType="application/xml"/>\n'
    '  <Override PartName="/word/document.xml" ContentType="'
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>\n'
    '  <Override PartName="/word/styles.xml" ContentType="'
    'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n'
    "</Types>\n"
)
_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
    '  <Relationship Id="rId1" '
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/'
    'relationships/officeDocument" Target="word/document.xml"/>\n'
    "</Relationships>\n"
)
_DOC_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
    '  <Relationship Id="rId1" '
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/'
    'relationships/styles" Target="styles.xml"/>\n'
    "</Relationships>\n"
)
_STYLES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">\n'
    '  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/>'
    '<w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>\n'
    '  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>'
    '<w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>\n'
    '  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/>'
    '<w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>\n'
    '  <w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/>'
    '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>'
    '<w:sz w:val="18"/></w:rPr></w:style>\n'
    "</w:styles>\n"
)


def _paragraph(text: str, style: str | None = None, *, bold: bool = False) -> str:
    """Build one WordprocessingML paragraph with escaped text."""
    props = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    run_props = "<w:rPr><w:b/></w:rPr>" if bold else ""
    lines = text.split("\n")
    runs: list[str] = []
    for index, line in enumerate(lines):
        if index:
            runs.append("<w:r><w:br/></w:r>")
        runs.append(f'<w:r>{run_props}<w:t xml:space="preserve">{escape(line)}</w:t></w:r>')
    return f"<w:p>{props}{''.join(runs)}</w:p>"


_STYLE_BLOCK_RE = re.compile(r"<style\b[^>]*>.*?</style>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")


def _plain_visual_text(visual_html: str) -> str:
    """Reduce an HTML/CSS visual to readable plain text for DOCX fallback.

    Args:
        visual_html: Validated self-contained HTML/CSS visual fragment.

    Returns:
        Whitespace-collapsed text content with style/tag markup stripped.
    """
    without_css = _STYLE_BLOCK_RE.sub(" ", visual_html)
    without_tags = _TAG_RE.sub(" ", without_css)
    return " ".join(unescape(without_tags).split())


def _callout_heading(block: NoteBlock) -> str:
    """Build the callout label from variant and optional title."""
    variant = block.variant.strip().replace("_", " ")
    title = block.title.strip()
    if variant and title:
        return f"{variant.capitalize()}: {title}"
    if variant:
        return variant.capitalize()
    return title


def _docx_table_paragraphs(block: NoteBlock) -> list[str]:
    """Render a table block as simple escaped Word paragraphs."""
    headers = [str(cell) for cell in block.headers]
    rows = [[str(cell) for cell in row] for row in block.rows]
    if not headers and not rows:
        return []
    paragraphs: list[str] = []
    if block.text.strip():
        paragraphs.append(_paragraph(block.text.strip(), bold=True))
    if headers:
        paragraphs.append(_paragraph(" | ".join(headers), bold=True))
    paragraphs.extend(_paragraph(" | ".join(row)) for row in rows)
    return paragraphs


def _docx_block_paragraphs(block: NoteBlock) -> list[str]:
    """Render one ordered note block as WordprocessingML paragraphs."""
    if block.type == "paragraph":
        return [_paragraph(block.text)] if block.text.strip() else []
    if block.type == "code":
        code = block.code or block.text
        return [_paragraph(code.rstrip("\n"), "Code")] if code.strip() else []
    if block.type == "output":
        text = block.text.rstrip("\n")
        if not text.strip():
            return []
        return [_paragraph("Output", bold=True), _paragraph(text, "Code")]
    if block.type == "callout":
        text = block.text.strip()
        if not text:
            return []
        paragraphs: list[str] = []
        heading = _callout_heading(block)
        if heading:
            paragraphs.append(_paragraph(heading, bold=True))
        paragraphs.append(_paragraph(text))
        return paragraphs
    if block.type == "table":
        return _docx_table_paragraphs(block)
    if block.type == "example":
        text = block.text.strip()
        if not text:
            return []
        title = block.title.strip() or "Example"
        return [_paragraph(f"Example: {title}", bold=True), _paragraph(text, "Code")]
    if block.type == "visual":
        paragraphs = []
        if block.visual_caption.strip():
            caption = decode_visual_caption(block.visual_caption.strip())
            paragraphs.append(_paragraph(f"Visual: {caption}", bold=True))
        if block.diagram:
            visual_text = structured_diagram_plain_text(block.diagram)
        elif block.visual_html.strip():
            visual_text = _plain_visual_text(block.visual_html)
        else:
            visual_text = ""
        if visual_text:
            paragraphs.append(_paragraph(visual_text))
        return paragraphs
    if block.type == "self_check":
        question = (block.question or block.text).strip()
        if not question:
            return []
        paragraphs = [_paragraph(f"Check your understanding: {question}", bold=True)]
        if block.answer.strip():
            paragraphs.append(_paragraph(f"Answer: {block.answer.strip()}", bold=True))
        return paragraphs
    return [_paragraph(block.text)] if block.text.strip() else []


def render_docx(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
) -> bytes:
    """Render notes as a minimal valid .docx package.

    Args:
        course_title: Document title.
        topics: Topics in outline order.
        notes: Notes keyed by topic id.

    Returns:
        Raw bytes of the generated ``.docx`` file.
    """
    body: list[str] = [_paragraph(course_title, "Title")]
    for index, topic in enumerate(topics, start=1):
        body.append(_paragraph(f"{index}. {topic.title}", "Heading1"))
        note = notes.get(topic.id)
        if note is None:
            body.append(_paragraph("No notes yet."))
            continue
        body.append(_paragraph(note.summary))
        for section in note.sections:
            body.append(_paragraph(section.heading, "Heading2"))
            if section.subtopic:
                body.append(_paragraph(f"Subtopic: {section.subtopic}", bold=True))
            if section.blocks:
                for block in section.blocks:
                    body.extend(_docx_block_paragraphs(block))
                if section.diagram and section.diagram.get("mermaid"):
                    body.append(_paragraph("Diagram", bold=True))
                    body.append(_paragraph(section.diagram["mermaid"], "Code"))
                continue
            body.append(_paragraph(section.body))
            if section.visual_html:
                if section.visual_caption:
                    caption = decode_visual_caption(section.visual_caption)
                    body.append(_paragraph(f"Visual: {caption}", bold=True))
                visual_text = _plain_visual_text(section.visual_html)
                if visual_text:
                    body.append(_paragraph(visual_text))
            if section.diagram and section.diagram.get("mermaid"):
                body.append(_paragraph("Diagram", bold=True))
                body.append(_paragraph(section.diagram["mermaid"], "Code"))
            for example in section.examples:
                if example.title:
                    body.append(_paragraph(f"Example: {example.title}", bold=True))
                body.append(_paragraph(example.body, "Code"))
        if note.examples:
            body.append(_paragraph("Examples", "Heading2"))
            for example in note.examples:
                if example.title:
                    body.append(_paragraph(example.title, bold=True))
                body.append(_paragraph(example.body, "Code"))
        if note.key_points:
            body.append(_paragraph("Key points", "Heading2"))
            for point in note.key_points:
                body.append(_paragraph(f"• {point}"))
        if note.diagram and note.diagram.get("mermaid"):
            body.append(_paragraph("Diagram", "Heading2"))
            body.append(_paragraph(note.diagram["mermaid"], "Code"))
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{''.join(body)}"
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>'
        "</w:sectPr></w:body></w:document>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        entries = {
            "[Content_Types].xml": _CONTENT_TYPES,
            "_rels/.rels": _RELS,
            "word/_rels/document.xml.rels": _DOC_RELS,
            "word/styles.xml": _STYLES,
            "word/document.xml": document,
        }
        for name, content in entries.items():
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, content)
    return buffer.getvalue()
