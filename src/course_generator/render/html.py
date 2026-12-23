"""Self-contained printable HTML study guide renderer (Save as PDF via print)."""

from __future__ import annotations

from collections.abc import Sequence
from html import escape

from ..domain.models import CourseTopic, Note, Question

_CSS = """
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { font-family: Georgia, "Times New Roman", serif; line-height: 1.55;
       color: #1f2328; max-width: 52rem; margin: 0 auto; padding: 2rem 1.25rem; }
h1, h2, h3 { font-family: "Segoe UI", Arial, sans-serif; line-height: 1.25; }
h1 { font-size: 2rem; border-bottom: 2px solid #d0d7de; padding-bottom: .5rem; }
h2 { font-size: 1.45rem; margin-top: 2.2rem; page-break-after: avoid; }
h3 { font-size: 1.1rem; margin-top: 1.4rem; page-break-after: avoid; }
.topic { page-break-inside: avoid; margin-bottom: 2rem; }
.summary { font-size: 1.05rem; }
pre { background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 6px;
      padding: .75rem 1rem; overflow-x: auto; white-space: pre-wrap;
      font-family: Consolas, "Courier New", monospace; font-size: .88rem; }
code { font-family: Consolas, "Courier New", monospace; }
.key-points li { margin-bottom: .3rem; }
.example-title { font-weight: 600; margin-bottom: .25rem; }
.quiz-answer { color: #57606a; }
@media print {
  body { max-width: none; padding: 0; font-size: 11pt; }
  a { color: inherit; text-decoration: none; }
  .topic { page-break-inside: auto; }
  pre { white-space: pre-wrap; }
}
""".strip()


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
        Complete HTML document with inline print CSS and no external assets.
    """
    parts: list[str] = [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        f"<title>{escape(course_title)} — Study Guide</title>",
        f"<style>{_CSS}</style>",
        "</head>",
        "<body>",
        f"<h1>{escape(course_title)}</h1>",
    ]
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
            paragraphs = [p.strip() for p in section.body.split("\n\n") if p.strip()]
            for paragraph in paragraphs:
                parts.append(f"<p>{escape(paragraph).replace(chr(10), '<br>')}</p>")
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
                parts.append(f"<p><em>{escape(note.diagram['caption'])}</em></p>")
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
        parts.append("</section>")
    parts += ["</body>", "</html>"]
    return "\n".join(parts) + "\n"
