"""Flashcards routes: deterministic deck, custom cards, and self-paced rating.

Cards derive from existing note key points/sections and quiz questions without
extra LLM calls, plus selection-created custom cards stored in
``custom_flashcards``. Ratings persist in ``flashcard_stats`` keyed by deck
card id; the SPA filters by All / Needs review / Unseen, while
``due``/``due_count`` remain honest compatibility flags (true only when a
rated card's next_review_at <= now).

Boundaries:
- Deck assembly is pure (``quiz.flashcards.build_flashcards``).
- Scheduling math lives in ``quiz.scheduler``; persistence in
  ``storage.repos.flashcards.FlashcardRepository`` and ``custom_flashcards``.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ...quiz.flashcards import build_flashcards
from ...quiz.scheduler import ReviewRating, ReviewState, is_due
from ...storage.repos.common import new_id, utcnow
from ...storage.repos.flashcards import FlashcardRepository
from ..deps import AppContainer
from ..serializers import _review_state_json


class _FlashcardRateBody(BaseModel):
    """POST /api/courses/{id}/flashcards/rate body."""

    card_id: str
    rating: ReviewRating


class _CustomCardCreate(BaseModel):
    """POST /api/courses/{id}/flashcards/custom body."""

    front: str
    back: str = ""
    topic_id: str | None = None


def _custom_card_rows(
    container: AppContainer, course_id: str, topic_id: str | None
) -> list[dict[str, Any]]:
    """Selection-created custom cards for a course (optionally one topic).

    Args:
        container: App dependency container.
        course_id: Course whose custom cards are loaded.
        topic_id: Optional topic filter; None loads every custom card.

    Returns:
        Row dicts (``id``, ``topic_id``, ``front``, ``back``, ``created_at``)
        oldest first so deck order stays stable across requests.
    """
    if topic_id:
        rows = container.db.query(
            "SELECT id, topic_id, front, back, created_at FROM custom_flashcards"
            " WHERE course_id = ? AND topic_id = ? ORDER BY created_at, rowid",
            (course_id, topic_id),
        )
    else:
        rows = container.db.query(
            "SELECT id, topic_id, front, back, created_at FROM custom_flashcards"
            " WHERE course_id = ? ORDER BY created_at, rowid",
            (course_id,),
        )
    return [dict(row) for row in rows]


def build_flashcards_router(
    container: AppContainer, *, clock: Callable[[], datetime] | None = None
) -> APIRouter:
    """Create the flashcards route group.

    Args:
        container: App dependency container.
        clock: Optional UTC clock override used by tests.

    Returns:
        APIRouter exposing deck fetch, custom-card creation, and rating routes.
    """
    router = APIRouter()
    now_utc = clock or (lambda: datetime.now(UTC))

    def _now() -> datetime:
        current = now_utc()
        return current if current.tzinfo is not None else current.replace(tzinfo=UTC)

    def _scheduled_due(state: ReviewState, now: datetime) -> bool:
        """True only for rated cards whose scheduled next_review_at is <= now.

        Never-reviewed cards have no next_review_at and are not "due"; the SPA
        uses explicit All/Needs review/Unseen filters instead.
        """
        return state.next_review_at is not None and is_due(state, now)

    def _card_payload(
        card_id: str,
        front: str,
        back: str,
        topic_id: str | None,
        topic_title: str,
        source: str,
        states: dict[str, ReviewState],
        now: datetime,
    ) -> dict[str, Any]:
        """One deck card payload with review state and scheduled due flag."""
        state = states.get(card_id)
        if state is None:
            state = ReviewState()
        return {
            "id": card_id,
            "front": front,
            "back": back,
            "topic_id": topic_id,
            "topic_title": topic_title,
            "source": source,
            "state": _review_state_json(state),
            "last_rating": state.last_rating,
            "times_reviewed": state.repetitions,
            "due": _scheduled_due(state, now),
        }

    def _deck(course_id: str, topic_id: str | None) -> tuple[Any, list[dict[str, Any]]]:
        """Build deck payloads with per-card review state and scheduled due flags."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        topic_titles = {topic.id: topic.title for topic in topics}
        if topic_id:
            topics = [topic for topic in topics if topic.id == topic_id]
        notes = container.notes.list_for_course(course_id)
        questions = container.questions.list_for_course(course_id)
        if topic_id:
            questions = [question for question in questions if question.topic_id == topic_id]
        cards = build_flashcards(topics, notes, questions)
        states = FlashcardRepository(container.db).states_for_course(course_id)
        now = _now()
        payloads = [
            _card_payload(
                card.id,
                card.front,
                card.back,
                card.topic_id,
                card.topic_title,
                card.source,
                states,
                now,
            )
            for card in cards
        ]
        # Selection-created cards sort after generated cards, oldest first.
        for row in _custom_card_rows(container, course_id, topic_id):
            row_topic_id = row["topic_id"]
            row_topic_title = (
                topic_titles.get(str(row_topic_id), "General") if row_topic_id else "General"
            )
            payloads.append(
                _card_payload(
                    f"custom:{row['id']}",
                    str(row["front"]),
                    str(row["back"]),
                    str(row_topic_id) if row_topic_id else None,
                    row_topic_title,
                    "custom",
                    states,
                    now,
                )
            )
        return course, payloads

    @router.get("/api/courses/{course_id}/flashcards")
    def api_flashcards(course_id: str, topic_id: str | None = None) -> dict[str, Any]:
        """Deterministic flashcard deck with review state and due flags."""
        course, cards = _deck(course_id, topic_id)
        return {
            "course": {"id": course.id, "title": course.title},
            "cards": cards,
            "count": len(cards),
            "due_count": sum(1 for card in cards if card["due"]),
        }

    @router.post("/api/courses/{course_id}/flashcards/custom", status_code=201)
    def api_create_custom_flashcard(course_id: str, body: _CustomCardCreate) -> dict[str, Any]:
        """Create a study-selection flashcard and return its deck payload."""
        container.courses.get(course_id)
        front = body.front.strip()
        if not front:
            raise ValueError("flashcard front must not be empty")
        back = body.back.strip()
        topic_id = body.topic_id or None
        topic_titles = {
            topic.id: topic.title for topic in container.course_topics.course_topics(course_id)
        }
        if topic_id is not None and topic_id not in topic_titles:
            raise LookupError(f"topic not found in course: {topic_id}")
        card_row_id = new_id("cf")
        container.db.execute(
            "INSERT INTO custom_flashcards (id, course_id, topic_id, front, back, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (card_row_id, course_id, topic_id, front, back, utcnow()),
        )
        _course, cards = _deck(course_id, None)
        card_id = f"custom:{card_row_id}"
        card = next(item for item in cards if item["id"] == card_id)
        return {"card": card}

    @router.post("/api/courses/{course_id}/flashcards/rate")
    def api_rate_flashcard(course_id: str, body: _FlashcardRateBody) -> dict[str, Any]:
        """Rate one flashcard and persist its next spaced-repetition interval."""
        _course, cards = _deck(course_id, None)
        if body.card_id not in {card["id"] for card in cards}:
            raise LookupError(f"flashcard not found in course: {body.card_id}")
        now = _now()
        updated = FlashcardRepository(container.db).rate(
            course_id, body.card_id, body.rating, now=now
        )
        return {
            "card_id": body.card_id,
            "rating": int(body.rating),
            "state": _review_state_json(updated),
            "due": _scheduled_due(updated, now),
        }

    return router
