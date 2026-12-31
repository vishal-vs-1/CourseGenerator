"""Anki-compatible CSV/TSV export for questions and note-derived flashcards."""

from __future__ import annotations

import csv
import html
import io
import re
from collections.abc import Sequence

from ..domain.models import CourseTopic, Note, NoteBlock, Question
from ..domain.note_blocks import block_plain_text

_TAG_BAD = re.compile(r"[^a-z0-9]+")


def _section_card_text(section: object) -> str:
    """Return readable card text for a section from blocks or legacy body."""
    blocks = getattr(section, "blocks", ()) or ()
    if blocks:
        parts = [block_plain_text(block) for block in blocks if isinstance(block, NoteBlock)]
        return "\n\n".join(part for part in parts if part.strip())
    return str(getattr(section, "body", "") or "")


def _tag(text: str) -> str:
    """Normalize a label into an Anki-safe tag token."""
    cleaned = _TAG_BAD.sub("_", text.strip().lower()).strip("_")
    return cleaned or "general"


def _back(text: str) -> str:
    """Escape a card back for Anki HTML with line breaks preserved."""
    return html.escape(text.strip()).replace("\n", "<br>")


def render_anki(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
    questions: Sequence[Question],
    *,
    delimiter: str = ",",
) -> str:
    """Render quiz questions and note-derived flashcards as Anki CSV/TSV.

    Args:
        course_title: Course name used as the first tag.
        topics: Topics in outline order.
        notes: Notes keyed by topic id.
        questions: Quiz bank questions.
        delimiter: Field separator (``","`` for CSV, ``"\\t"`` for TSV).

    Returns:
        Delimited text with ``front, back, tags`` rows (no header row, matching
        Anki's import expectations).
    """
    topic_titles = {topic.id: topic.title for topic in topics}
    course_tag = _tag(course_title)
    buffer = io.StringIO()
    writer = csv.writer(buffer, delimiter=delimiter, lineterminator="\n")

    for question in questions:
        topic_title = topic_titles.get(question.topic_id or "", "General")
        tags = " ".join(dict.fromkeys([course_tag, _tag(topic_title), _tag(question.origin.value)]))
        back = question.answer
        if question.accepted_answers:
            accepted = ", ".join(question.accepted_answers)
            back = f"{back}\n\nAlso accepted: {accepted}"
        if question.explanation:
            back = f"{back}\n\n{question.explanation}"
        writer.writerow([html.escape(question.prompt), _back(back), tags])

    for topic in topics:
        note = notes.get(topic.id)
        if note is None:
            continue
        tags = " ".join(dict.fromkeys([course_tag, _tag(topic.title), "flashcard"]))
        for index, point in enumerate(note.key_points, start=1):
            writer.writerow([f"{topic.title} — key point {index}", _back(point), tags])
        for section in note.sections:
            card_text = _section_card_text(section)
            if not card_text.strip():
                continue
            writer.writerow([f"{topic.title}: {section.heading}", _back(card_text), tags])
    return buffer.getvalue()


def render_anki_tsv(
    course_title: str,
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
    questions: Sequence[Question],
) -> str:
    """Render the Anki deck as tab-separated values."""
    return render_anki(course_title, topics, notes, questions, delimiter="\t")
