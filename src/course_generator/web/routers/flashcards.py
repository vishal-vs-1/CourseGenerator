"""Flashcards routes: deterministic deck assembly plus self-paced card rating.

Cards derive from existing note key points/sections and quiz questions without
extra LLM calls. Ratings persist in ``flashcard_stats`` keyed by card id; the
SPA filters by All / Needs review / Unseen, while ``due``/``due_count`` remain
honest compatibility flags (true only when a rated card's next_review_at <= now).

Boundaries:
- Deck assembly is pure (``quiz.flashcards.build_flashcards``).
- Scheduling math lives in ``quiz.scheduler``; persistence in
  ``storage.repos.flashcards.FlashcardRepository``.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ...quiz.flashcards import build_flashcards
from ...quiz.scheduler import ReviewRating, ReviewState, is_due
from ...storage.repos.flashcards import FlashcardRepository
from ..deps import AppContainer
from ..serializers import _review_state_json


class _FlashcardRateBody(BaseModel):
    """POST /api/courses/{id}/flashcards/rate body."""

    card_id: str
    rating: ReviewRating


def build_flashcards_router(
    container: AppContainer, *, clock: Callable[[], datetime] | None = None
) -> APIRouter:
    """Create the flashcards route group.

    Args:
        container: App dependency container.
        clock: Optional UTC clock override used by tests.

    Returns:
        APIRouter exposing deck fetch and rating routes.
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

    def _deck(course_id: str, topic_id: str | None) -> tuple[Any, list[dict[str, Any]]]:
        """Build deck payloads with per-card review state and scheduled due flags."""
        container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        if topic_id:
            topics = [topic for topic in topics if topic.id == topic_id]
        notes = container.notes.list_for_course(course_id)
        questions = container.questions.list_for_course(course_id)
        if topic_id:
            questions = [question for question in questions if question.topic_id == topic_id]
        cards = build_flashcards(topics, notes, questions)
        states = FlashcardRepository(container.db).states_for_course(course_id)
        now = _now()
        payloads: list[dict[str, Any]] = []
        for card in cards:
            state = states.get(card.id)
            if state is None:
                state = ReviewState()
            payloads.append(
                {
                    "id": card.id,
                    "front": card.front,
                    "back": card.back,
                    "topic_id": card.topic_id,
                    "topic_title": card.topic_title,
                    "source": card.source,
                    "state": _review_state_json(state),
                    "last_rating": state.last_rating,
                    "times_reviewed": state.repetitions,
                    "due": _scheduled_due(state, now),
                }
            )
        return container.courses.get(course_id), payloads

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
