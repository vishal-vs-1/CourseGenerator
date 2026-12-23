"""Deterministic flashcard deck assembly from notes and questions (no LLM cost)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from ..domain.models import CourseTopic, Note, Question


@dataclass(frozen=True)
class Flashcard:
    """One flashcard derived from note key points/sections or a quiz question."""

    id: str
    front: str
    back: str
    topic_id: str | None
    topic_title: str
    source: str  # "note" | "question"


def build_flashcards(
    topics: Sequence[CourseTopic],
    notes: dict[str, Note],
    questions: Sequence[Question],
) -> list[Flashcard]:
    """Assemble a flashcard deck deterministically from existing content.

    Args:
        topics: Topics in outline order.
        notes: Notes keyed by topic id.
        questions: Quiz bank questions.

    Returns:
        Cards in topic order: note key points, note section headings, then quiz
        questions (skipping entries without front/back text).
    """
    topic_titles = {topic.id: topic.title for topic in topics}
    cards: list[Flashcard] = []
    seen: set[tuple[str, str]] = set()

    def add(
        card_id: str,
        front: str,
        back: str,
        topic_id: str | None,
        topic_title: str,
        source: str,
    ) -> None:
        front_clean = " ".join(front.split())
        back_clean = back.strip()
        key = (front_clean.lower(), back_clean.lower())
        if not front_clean or not back_clean or key in seen:
            return
        seen.add(key)
        cards.append(
            Flashcard(
                id=card_id,
                front=front_clean,
                back=back_clean,
                topic_id=topic_id,
                topic_title=topic_title,
                source=source,
            )
        )

    for topic in topics:
        note = notes.get(topic.id)
        if note is None:
            continue
        for index, point in enumerate(note.key_points, start=1):
            add(
                f"note:{topic.id}:kp:{index}",
                f"{topic.title} — key point {index}",
                point,
                topic.id,
                topic.title,
                "note",
            )
        for index, section in enumerate(note.sections, start=1):
            add(
                f"note:{topic.id}:sec:{index}",
                f"{topic.title}: {section.heading}",
                section.body,
                topic.id,
                topic.title,
                "note",
            )

    for question in questions:
        topic_title = topic_titles.get(question.topic_id or "", "General")
        back = question.answer
        if question.explanation:
            back = f"{question.answer}\n\n{question.explanation}"
        add(
            f"question:{question.id}",
            question.prompt,
            back,
            question.topic_id,
            topic_title,
            "question",
        )
    return cards
