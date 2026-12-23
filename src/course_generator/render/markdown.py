"""Markdown renderers for notes and quiz banks.

Pure functions: domain objects in, Markdown out. The SPA downloads this output
through the export endpoints; the CLI and golden-file tests use it directly.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

from ..domain.enums import QuestionOrigin
from ..domain.models import CourseTopic, Note, Question

# Model-written worked examples often arrive as raw code without ``` fences.
# Recognise such bodies so the Markdown export renders them as code blocks too,
# while technical prose (words like "class" or "package" mid-sentence) stays prose.
_CODE_START = re.compile(
    r"^(//|/\*|\*|\.\w+|package\s|import\s|public\s|private\s|protected\s|class\s|"
    r"interface\s|enum\s|record\s|module\s|requires\s|exports\s|opens\s|uses\s|provides\s|"
    r"return\b|if\s*\(|for\s*\(|while\s*\(|try\b|catch\s*\(|throw\s|new\s|var\s|let\s|"
    r"const\s|function\s|def\s|SELECT\b|INSERT\b|UPDATE\b|DELETE\b|CREATE\b|</?[A-Za-z]|"
    r"[A-Za-z_]\w*\(|[A-Za-z_][\w.<>,\[\]?]*\s+[A-Za-z_]\w*\s*=\s*)"
)
_ANNOTATION_ONLY = re.compile(r"^@\w+(\s*\(.*\))?$")
_CODE_END = re.compile(r"[;{}]\s*(//.*)?$")
_PUNCT_ONLY = re.compile(r"^[\s{}()[\];,]+$")


def _is_code_line(line: str) -> bool:
    """True for one line that looks like source/markup rather than prose."""
    trimmed = line.strip()
    if not trimmed:
        return False
    if (
        _ANNOTATION_ONLY.match(trimmed)
        or _CODE_START.match(trimmed)
        or _CODE_END.search(trimmed)
        or _PUNCT_ONLY.match(trimmed)
    ):
        return True
    return bool(re.search(r"[{}]", trimmed) and re.search(r"[=;()]", trimmed))


def _example_language(text: str) -> str:
    """Best-effort language label for an unfenced code example."""
    if re.search(r"<dependency|<\?xml|<bean|<project", text, re.IGNORECASE):
        return "xml"
    if re.search(r"\b(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b", text, re.IGNORECASE):
        return "sql"
    if re.search(r"\b(def |from .+ import )\b", text):
        return "python"
    if re.search(
        r"\b(public|private|class|interface|void|package|import java|module|requires|"
        r"exports|System\.out)\b|@\w+",
        text,
    ):
        return "java"
    return ""


def _with_code_fence(body: str) -> str:
    """Wrap fence-free code-like example bodies in a fenced code block."""
    if "```" in body:
        return body
    lines = [line for line in body.splitlines() if line.strip()]
    if not lines:
        return body
    if len(lines) == 1:
        line = lines[0].strip()
        if not (_is_code_line(line) and len(line.split()) <= 18):
            return body
    else:
        code_lines = sum(1 for line in lines if _is_code_line(line))
        if code_lines < 2 or code_lines / len(lines) < 0.5:
            return body
    lang = _example_language(body)
    return f"```{lang}\n{body.strip()}\n```"


_ORIGIN_HEADINGS = (
    (QuestionOrigin.VIDEO, "Grounded in sources"),
    (QuestionOrigin.EXTENSION, "Extension questions"),
    (QuestionOrigin.GAPFILL, "Gap-fill questions"),
)


def render_notes(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
) -> str:
    """Render a course outline with one section per merged topic.

    Args:
        course_title: Document title.
        topics: Merged topics, in outline order.
        notes: Notes keyed by topic id.

    Returns:
        Complete Markdown document (golden-tested).
    """
    lines = [f"# {course_title}", ""]
    for index, topic in enumerate(topics, start=1):
        lines += [f"## {index}. {topic.title}", ""]
        note = notes.get(topic.id)
        if note is None:
            lines += ["_No notes yet._", ""]
            continue
        lines += [note.summary, ""]
        for section in note.sections:
            lines += [f"### {section.heading}", "", section.body, ""]
        if note.examples:
            lines += ["### Examples", ""]
            for example in note.examples:
                if example.title:
                    lines += [f"**{example.title}**", ""]
                lines += [_with_code_fence(example.body), ""]
        if note.key_points:
            lines += ["**Key points**", ""]
            lines += [f"- {point}" for point in note.key_points]
            lines.append("")
        if note.diagram:
            lines += ["```mermaid", note.diagram["mermaid"], "```", ""]
            if note.diagram.get("caption"):
                lines += [f"_{note.diagram['caption']}_", ""]
    return "\n".join(lines).rstrip() + "\n"


def render_quiz(course_title: str, questions: Sequence[Question]) -> str:
    """Render the quiz bank grouped by origin, answers collapsed at the end.

    Args:
        course_title: Document title.
        questions: Bank questions, any order (grouped by origin here).

    Returns:
        Complete Markdown document (golden-tested).
    """
    lines = [f"# {course_title} - Quiz", ""]
    index = 0
    for origin, heading in _ORIGIN_HEADINGS:
        group = [question for question in questions if question.origin is origin]
        if not group:
            continue
        lines += [f"## {heading}", ""]
        for question in group:
            index += 1
            lines += [f"### {index}. {question.prompt}", ""]
            if question.options:
                lines += [f"- [ ] {option}" for option in question.options]
                lines.append("")
    others = [q for q in questions if q.origin not in dict(_ORIGIN_HEADINGS)]
    if others:  # pragma: no cover - enum is closed; kept for forward safety
        lines += ["## More questions", ""]
        for question in others:
            index += 1
            lines += [f"### {index}. {question.prompt}", ""]
            if question.options:
                lines += [f"- [ ] {option}" for option in question.options]
                lines.append("")
    lines += [
        "# Answers and explanations",
        "",
        "<details>",
        "<summary>Reveal answers</summary>",
        "",
    ]
    for number, question in enumerate(questions, start=1):
        lines += [
            f"{number}. **Answer:** {question.answer}",
            "",
            f"   _{question.explanation}_",
            "",
        ]
    lines += ["</details>", ""]
    return "\n".join(lines).rstrip() + "\n"
