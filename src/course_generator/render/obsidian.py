"""Obsidian vault ZIP renderer: interlinked Markdown notes with frontmatter."""

from __future__ import annotations

import io
import re
import zipfile
from collections.abc import Sequence

from ..domain.models import CourseTopic, Note

_BAD_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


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
                    lines += [f"## {section.heading}", "", section.body, ""]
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
