"""Self-contained printable HTML study guide renderer (Save as PDF via print)."""

from __future__ import annotations

from collections.abc import Sequence
from html import escape

from ..domain.models import CourseTopic, Note, NoteBlock, Question
from ..notes.visuals import visual_html_error
from .diagram import (
    DIAGRAM_BASE_CSS,
    decode_visual_caption,
    diagram_tokens_css,
    scope_visual_html,
)
from .structured_diagram import render_structured_diagram

_CSS_TEMPLATE = """
:root {
  color-scheme: light;
  --page-bg: #ffffff;
  --page-ink: #1f2328;
  --page-muted: #57606a;
  --page-line: #d0d7de;
  --page-surface: #f6f8fa;
  --page-accent: #285ab5;
  __DIAGRAM_LIGHT__
  /* Fragment compatibility aliases: stored visuals reference app token names. */
  --surface: var(--diagram-surface);
  --surface-2: var(--diagram-surface-2);
  --ink: var(--diagram-ink);
  --ink-2: var(--diagram-ink-2);
  --muted: var(--diagram-muted);
  --line: var(--diagram-line);
  --line-strong: var(--diagram-line);
  --accent: var(--diagram-accent);
  --accent-ink: var(--diagram-accent);
  --accent-contrast: var(--diagram-accent-ink);
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --page-bg: #121212;
    --page-ink: #f4f2ee;
    --page-muted: #b8b5af;
    --page-line: #4a4a4a;
    --page-surface: #1c1c1c;
    --page-accent: #f4ba65;
    __DIAGRAM_DARK__
  }
}
* { box-sizing: border-box; }
html { background: var(--page-bg); }
body { font-family: Georgia, "Times New Roman", serif; line-height: 1.55;
       color: var(--page-ink); background: var(--page-bg); max-width: 52rem;
       margin: 0 auto; padding: 2rem 1.25rem; }
h1, h2, h3 { font-family: "Segoe UI", Arial, sans-serif; line-height: 1.25; }
h1 { font-size: 2rem; border-bottom: 2px solid var(--page-line); padding-bottom: .5rem; }
h2 { font-size: 1.45rem; margin-top: 2.2rem; page-break-after: avoid; }
h3 { font-size: 1.1rem; margin-top: 1.4rem; page-break-after: avoid; }
.topic { page-break-inside: avoid; margin-bottom: 2rem; }
.summary { font-size: 1.05rem; }
pre { background: var(--page-surface); border: 1px solid var(--page-line);
      color: var(--page-ink); border-radius: 6px;
      padding: .75rem 1rem; overflow-x: auto; white-space: pre-wrap;
      font-family: Consolas, "Courier New", monospace; font-size: .88rem; }
code { font-family: Consolas, "Courier New", monospace; }
.key-points li { margin-bottom: .3rem; }
.example-title { font-weight: 600; margin-bottom: .25rem; }
.note-visual { margin: 1rem 0; overflow-x: auto; border: 1px solid var(--page-line);
               border-radius: 10px; padding: 14px; background: var(--page-bg);
               color: var(--page-ink); overflow-wrap: anywhere;
               font-family: "Segoe UI", Arial, sans-serif; line-height: 1.5; }
.note-visual * { max-width: 100%; }
.visual-caption { color: var(--page-muted); }
.visual-fallback { color: var(--page-muted); font-style: italic; }
__DIAGRAM_BASE__
.callout { border-left: 4px solid var(--page-line); background: var(--page-surface);
           margin: 1rem 0; padding: .6rem 1rem; }
.callout-title { margin: 0 0 .35rem; }
.callout p { margin: .35rem 0; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
th, td { border: 1px solid var(--page-line); padding: .35rem .55rem; text-align: left; }
.example-block, .self-check { margin: 1rem 0; }
.self-check { padding: .6rem .9rem; border: 1px solid var(--page-line); border-radius: 6px; }
.output-label { margin-bottom: .25rem; }
.quiz-answer { color: var(--page-muted); }
@media print {
  :root {
    color-scheme: light;
    --page-bg: #ffffff;
    --page-ink: #1f2328;
    --page-muted: #57606a;
    --page-line: #d0d7de;
    --page-surface: #f6f8fa;
    --page-accent: #285ab5;
    __DIAGRAM_LIGHT__
  }
  body { max-width: none; padding: 0; font-size: 11pt; }
  a { color: inherit; text-decoration: none; }
  .topic { page-break-inside: auto; }
  pre { white-space: pre-wrap; }
  .note-visual { break-inside: avoid; }
}
""".strip()


def _scoped_diagram_base_css() -> str:
    """Scope shared diagram base classes under the export's visual wrapper."""
    lines: list[str] = []
    for line in DIAGRAM_BASE_CSS.splitlines():
        if "{" not in line:
            lines.append(line)
            continue
        selector, rest = line.split("{", 1)
        scoped = ", ".join(
            f".note-visual {item.strip()}" for item in selector.split(",") if item.strip()
        )
        lines.append(f"{scoped} {{{rest}")
    return "\n".join(lines)


def _build_css() -> str:
    """Assemble export CSS with light/dark tokens and scoped diagram rules."""
    return (
        _CSS_TEMPLATE.replace("__DIAGRAM_LIGHT__", diagram_tokens_css("light"))
        .replace("__DIAGRAM_DARK__", diagram_tokens_css("dark"))
        .replace("__DIAGRAM_BASE__", _scoped_diagram_base_css())
    )


_CSS = _build_css()


def _callout_heading(block: NoteBlock) -> str:
    """Build the callout label from variant and optional title."""
    variant = block.variant.strip().replace("_", " ")
    title = block.title.strip()
    if variant and title:
        return f"{variant.capitalize()}: {title}"
    if variant:
        return variant.capitalize()
    return title


def _html_text(text: str) -> str:
    """Escape text and convert newlines to line breaks."""
    return escape(text).replace("\n", "<br>")


def _visual_parts(
    visual_html: str,
    caption: str,
    scope_id: str,
    diagram: object | None = None,
) -> list[str]:
    """Render one structured or scoped/safe legacy visual with caption/fallback."""
    if diagram is not None:
        rendered = render_structured_diagram(diagram)
        body = rendered or '<p class="visual-fallback">Visual unavailable.</p>'
    elif not visual_html.strip():
        return []
    elif visual_html_error(visual_html) is not None:
        body = '<p class="visual-fallback">Visual unavailable.</p>'
    else:
        body = scope_visual_html(visual_html, scope_id)
    parts = [f'<div class="note-visual" id="{escape(scope_id, quote=True)}">{body}</div>']
    clean_caption = caption.strip()
    if clean_caption:
        parts.append(
            f'<p class="visual-caption"><em>{escape(decode_visual_caption(clean_caption))}</em></p>'
        )
    return parts


def _html_table_parts(block: NoteBlock) -> list[str]:
    """Render a table block as escaped HTML table markup."""
    headers = [str(cell) for cell in block.headers]
    rows = [[str(cell) for cell in row] for row in block.rows]
    if not headers and not rows:
        return []
    parts: list[str] = []
    if block.text.strip():
        parts.append(f'<p class="table-title"><strong>{escape(block.text.strip())}</strong></p>')
    parts.append("<table>")
    if headers:
        parts.append("<thead><tr>")
        parts.extend(f"<th>{escape(cell)}</th>" for cell in headers)
        parts.append("</tr></thead>")
    parts.append("<tbody>")
    for row in rows:
        parts.append("<tr>")
        parts.extend(f"<td>{escape(cell)}</td>" for cell in row)
        parts.append("</tr>")
    parts.append("</tbody>")
    parts.append("</table>")
    return parts


def _html_block_parts(block: NoteBlock, *, visual_scope_id: str = "note-visual") -> list[str]:
    """Render one ordered note block as escaped HTML fragments."""
    if block.type == "paragraph":
        paragraphs = [part.strip() for part in block.text.split("\n\n") if part.strip()]
        return [f"<p>{_html_text(paragraph)}</p>" for paragraph in paragraphs]
    if block.type == "code":
        code = block.code or block.text
        if not code.strip():
            return []
        language = block.language.strip()
        class_attr = f' class="language-{escape(language, quote=True)}"' if language else ""
        return [f"<pre><code{class_attr}>{escape(code)}</code></pre>"]
    if block.type == "output":
        text = block.text.rstrip("\n")
        if not text.strip():
            return []
        return [
            '<div class="block-output">',
            '<p class="output-label"><strong>Output:</strong></p>',
            f"<pre>{escape(text)}</pre>",
            "</div>",
        ]
    if block.type == "callout":
        text = block.text.strip()
        if not text:
            return []
        variant = escape(block.variant.strip() or "note", quote=True)
        parts = [f'<blockquote class="callout callout-{variant}">']
        heading = _callout_heading(block)
        if heading:
            parts.append(f'<p class="callout-title"><strong>{escape(heading)}</strong></p>')
        parts.append(f"<p>{_html_text(text)}</p>")
        parts.append("</blockquote>")
        return parts
    if block.type == "table":
        return _html_table_parts(block)
    if block.type == "example":
        text = block.text.strip()
        if not text:
            return []
        title = block.title.strip() or "Example"
        return [
            '<div class="example-block">',
            f'<p class="example-title">{escape(title)}</p>',
            f"<pre><code>{escape(text)}</code></pre>",
            "</div>",
        ]
    if block.type == "visual":
        return _visual_parts(
            block.visual_html, block.visual_caption, visual_scope_id, block.diagram
        )
    if block.type == "self_check":
        question = (block.question or block.text).strip()
        if not question:
            return []
        parts = [
            '<details class="self-check">',
            f"<summary><strong>Check your understanding:</strong> {escape(question)}</summary>",
        ]
        if block.answer.strip():
            parts.append(f"<p>{_html_text(block.answer.strip())}</p>")
        parts.append("</details>")
        return parts
    text = block.text.strip()
    return [f"<p>{_html_text(text)}</p>"] if text else []


def render_html(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
    questions: Sequence[Question] = (),
) -> str:
    """Render a self-contained printable HTML study guide.

    Args:
        course_title: Document title.
        topics: Topics in outline order.
        notes: Notes keyed by topic id.
        questions: Optional quiz bank appended as a printable quiz section.

    Returns:
        Complete HTML document with inline light/dark/print CSS, scoped visual
        fragments, and no external assets.
    """
    parts: list[str] = [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="color-scheme" content="light dark">',
        f"<title>{escape(course_title)} — Study Guide</title>",
        f"<style>{_CSS}</style>",
        "</head>",
        "<body>",
        f"<h1>{escape(course_title)}</h1>",
    ]
    visual_count = 0

    def next_visual_scope() -> str:
        nonlocal visual_count
        visual_count += 1
        return f"note-visual-{visual_count}"

    for index, topic in enumerate(topics, start=1):
        parts.append(f'<section class="topic" id="topic-{index}">')
        parts.append(f"<h2>{index}. {escape(topic.title)}</h2>")
        note = notes.get(topic.id)
        if note is None:
            parts.append('<p class="summary"><em>No notes yet.</em></p>')
            parts.append("</section>")
            continue
        parts.append(f'<p class="summary">{escape(note.summary)}</p>')
        for section in note.sections:
            parts.append(f"<h3>{escape(section.heading)}</h3>")
            if section.subtopic:
                parts.append(f'<p class="subtopic"><em>{escape(section.subtopic)}</em></p>')
            if section.blocks:
                for block in section.blocks:
                    if block.type == "visual":
                        parts.extend(_html_block_parts(block, visual_scope_id=next_visual_scope()))
                    else:
                        parts.extend(_html_block_parts(block))
                if section.diagram and section.diagram.get("mermaid"):
                    parts.append("<h4>Diagram</h4>")
                    parts.append(f'<pre class="mermaid">{escape(section.diagram["mermaid"])}</pre>')
                    if section.diagram.get("caption"):
                        caption = decode_visual_caption(str(section.diagram["caption"]))
                        parts.append(f'<p class="visual-caption"><em>{escape(caption)}</em></p>')
                continue
            paragraphs = [p.strip() for p in section.body.split("\n\n") if p.strip()]
            for paragraph in paragraphs:
                parts.append(f"<p>{escape(paragraph).replace(chr(10), '<br>')}</p>")
            if section.visual_html:
                parts.extend(
                    _visual_parts(
                        section.visual_html,
                        section.visual_caption,
                        next_visual_scope(),
                    )
                )
            if section.diagram and section.diagram.get("mermaid"):
                parts.append("<h4>Diagram</h4>")
                parts.append(f'<pre class="mermaid">{escape(section.diagram["mermaid"])}</pre>')
                if section.diagram.get("caption"):
                    caption = decode_visual_caption(str(section.diagram["caption"]))
                    parts.append(f'<p class="visual-caption"><em>{escape(caption)}</em></p>')
            for example in section.examples:
                if example.title:
                    parts.append(f'<p class="example-title">{escape(example.title)}</p>')
                parts.append(f"<pre><code>{escape(example.body)}</code></pre>")
        if note.examples:
            parts.append("<h3>Examples</h3>")
            for example in note.examples:
                if example.title:
                    parts.append(f'<p class="example-title">{escape(example.title)}</p>')
                parts.append(f"<pre><code>{escape(example.body)}</code></pre>")
        if note.key_points:
            parts.append("<h3>Key points</h3>")
            parts.append('<ul class="key-points">')
            parts.extend(f"<li>{escape(point)}</li>" for point in note.key_points)
            parts.append("</ul>")
        if note.diagram and note.diagram.get("mermaid"):
            parts.append("<h3>Diagram</h3>")
            parts.append(f'<pre class="mermaid">{escape(note.diagram["mermaid"])}</pre>')
            if note.diagram.get("caption"):
                caption = decode_visual_caption(str(note.diagram["caption"]))
                parts.append(f'<p class="visual-caption"><em>{escape(caption)}</em></p>')
        parts.append("</section>")
    if questions:
        parts.append('<section class="quiz">')
        parts.append("<h2>Quiz</h2>")
        for number, question in enumerate(questions, start=1):
            parts.append(f"<h3>{number}. {escape(question.prompt)}</h3>")
            if question.options:
                parts.append("<ul>")
                parts.extend(f"<li>{escape(option)}</li>" for option in question.options)
                parts.append("</ul>")
            parts.append(
                f'<p class="quiz-answer"><strong>Answer:</strong> '
                f"{escape(question.answer)} — {escape(question.explanation)}</p>"
            )
            if question.accepted_answers:
                accepted = ", ".join(question.accepted_answers)
                parts.append(
                    f'<p class="quiz-answer"><strong>Also accepted:</strong> {escape(accepted)}</p>'
                )
            if question.rubric:
                parts.append('<p class="quiz-answer"><strong>Rubric:</strong></p>')
                parts.append('<ul class="quiz-answer">')
                parts.extend(f"<li>{escape(point)}</li>" for point in question.rubric)
                parts.append("</ul>")
            feedback_items = [
                (option, feedback)
                for option, feedback in question.option_feedback.items()
                if feedback.strip()
            ]
            if feedback_items:
                parts.append('<ul class="quiz-answer quiz-feedback">')
                parts.extend(
                    f"<li><strong>{escape(option)}:</strong> {escape(feedback)}</li>"
                    for option, feedback in feedback_items
                )
                parts.append("</ul>")
        parts.append("</section>")
    parts += ["</body>", "</html>"]
    return "\n".join(parts) + "\n"
