"""Dependency-free Microsoft Word (.docx) study guide renderer.

Builds a minimal valid OOXML package with zipfile so Word export works without
requiring python-docx at runtime. Text is XML-escaped and paragraphs carry
simple heading/body styles.
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import Sequence
from xml.sax.saxutils import escape

from ..domain.models import CourseTopic, Note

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
            body.append(_paragraph(section.body))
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
