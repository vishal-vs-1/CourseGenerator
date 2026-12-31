"""Highlights, sticky notes, and grounded "Ask this course" chat routes.

Highlights persist learner-selected quotes per topic, separate sticky notes
anchor private note text to quoted passages, and the ask route retrieves real
course segments (FTS5 + fallback), asks the active LLM with a versioned
grounded prompt, verifies every citation against supplied segments, and stores
the conversation thread.

Boundaries:
- Retrieval/answer verification lives in ``research.retrieval``/``research.ask``.
- Persistence lives in ``storage.repos.annotations``.
"""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...research.ask import answer_course_question
from ...storage.repos.annotations import ChatRepository, HighlightRepository, StickyNoteRepository
from ..deps import AppContainer


class _HighlightCreate(BaseModel):
    """POST /api/courses/{id}/highlights body."""

    topic_id: str
    quote: str
    section_index: int = Field(default=0, ge=0)
    color: str = "yellow"


class _HighlightRemove(BaseModel):
    """POST /api/courses/{id}/highlights/remove body."""

    topic_id: str
    quote: str
    section_index: int = Field(default=0, ge=0)
    highlight_ids: list[str] | None = None


class _HighlightUpdate(BaseModel):
    """PATCH /api/highlights/{id} body (all fields optional)."""

    quote: str | None = None
    color: str | None = None


class _StickyNoteCreate(BaseModel):
    """POST /api/courses/{id}/sticky-notes body."""

    topic_id: str
    quote: str
    note_text: str
    section_index: int = Field(default=0, ge=0)


class _StickyNoteUpdate(BaseModel):
    """PATCH /api/sticky-notes/{id} body."""

    note_text: str


class _AskBody(BaseModel):
    """POST /api/courses/{id}/ask body."""

    question: str
    topic_id: str | None = None
    thread_id: str | None = None


def build_annotations_router(container: AppContainer) -> APIRouter:
    """Create highlight and grounded-chat route groups.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing highlight CRUD, ask, and chat history endpoints.
    """
    router = APIRouter()

    def _require_topic(course_id: str, topic_id: str) -> None:
        topics = {topic.id for topic in container.course_topics.course_topics(course_id)}
        if topic_id not in topics:
            raise LookupError(f"topic not found in course: {topic_id}")

    @router.get("/api/courses/{course_id}/highlights")
    def api_list_highlights(course_id: str, topic_id: str | None = None) -> dict[str, Any]:
        """List highlights for a course (optionally one topic)."""
        container.courses.get(course_id)
        rows = HighlightRepository(container.db).list_for_course(course_id, topic_id=topic_id)
        return {"highlights": [asdict(row) for row in rows]}

    @router.post("/api/courses/{course_id}/highlights", status_code=201)
    def api_create_highlight(course_id: str, body: _HighlightCreate) -> dict[str, Any]:
        """Create one highlight."""
        container.courses.get(course_id)
        _require_topic(course_id, body.topic_id)
        highlight = HighlightRepository(container.db).create(
            course_id,
            body.topic_id,
            body.quote,
            section_index=body.section_index,
            color=body.color,
        )
        return {"highlight": asdict(highlight)}

    @router.post("/api/courses/{course_id}/highlights/remove")
    def api_remove_highlight(course_id: str, body: _HighlightRemove) -> dict[str, Any]:
        """Erase highlighted text over a selected range."""
        container.courses.get(course_id)
        _require_topic(course_id, body.topic_id)
        removed = HighlightRepository(container.db).remove(
            course_id,
            body.topic_id,
            body.quote,
            section_index=body.section_index,
            highlight_ids=body.highlight_ids,
        )
        return {"removed": removed}

    @router.patch("/api/highlights/{highlight_id}")
    def api_update_highlight(highlight_id: str, body: _HighlightUpdate) -> dict[str, Any]:
        """Update color/quote on one highlight."""
        updated = HighlightRepository(container.db).update(
            highlight_id,
            color=body.color,
            quote=body.quote,
        )
        return {"highlight": asdict(updated)}

    @router.delete("/api/highlights/{highlight_id}")
    def api_delete_highlight(highlight_id: str) -> dict[str, Any]:
        """Delete one highlight."""
        HighlightRepository(container.db).delete(highlight_id)
        return {"ok": True}

    @router.get("/api/courses/{course_id}/sticky-notes")
    def api_list_sticky_notes(course_id: str, topic_id: str | None = None) -> dict[str, Any]:
        """List sticky notes for a course (optionally one topic)."""
        container.courses.get(course_id)
        rows = StickyNoteRepository(container.db).list_for_course(course_id, topic_id=topic_id)
        return {"sticky_notes": [asdict(row) for row in rows]}

    @router.post("/api/courses/{course_id}/sticky-notes", status_code=201)
    def api_create_sticky_note(course_id: str, body: _StickyNoteCreate) -> dict[str, Any]:
        """Create one sticky note anchored to a quoted passage."""
        container.courses.get(course_id)
        _require_topic(course_id, body.topic_id)
        note = StickyNoteRepository(container.db).create(
            course_id,
            body.topic_id,
            body.quote,
            body.note_text,
            section_index=body.section_index,
        )
        return {"sticky_note": asdict(note)}

    @router.patch("/api/sticky-notes/{note_id}")
    def api_update_sticky_note(note_id: str, body: _StickyNoteUpdate) -> dict[str, Any]:
        """Replace the editable text of one sticky note."""
        updated = StickyNoteRepository(container.db).update(note_id, note_text=body.note_text)
        return {"sticky_note": asdict(updated)}

    @router.delete("/api/sticky-notes/{note_id}")
    def api_delete_sticky_note(note_id: str) -> dict[str, Any]:
        """Delete one sticky note."""
        StickyNoteRepository(container.db).delete(note_id)
        return {"ok": True}

    @router.post("/api/courses/{course_id}/ask")
    def api_ask_course(course_id: str, body: _AskBody) -> dict[str, Any]:
        """Answer a learner question grounded only in this course's segments."""
        course = container.courses.get(course_id)
        question = body.question.strip()
        if not question:
            raise ValueError("question must not be empty")
        if body.topic_id:
            _require_topic(course_id, body.topic_id)
        chat = ChatRepository(container.db)
        thread: dict[str, Any] | None = None
        if body.thread_id:
            thread = chat.get_thread(body.thread_id)
            if thread["course_id"] != course_id:
                raise LookupError(f"chat thread not found in course: {body.thread_id}")
        answer = answer_course_question(
            container.db,
            container.active_llm,
            course_id,
            question,
            topic_id=body.topic_id,
        )
        if thread is None:
            thread = chat.create_thread(
                course_id,
                question[:80],
                topic_id=body.topic_id,
            )
        user_message = chat.add_message(thread["id"], "user", question)
        assistant_message = chat.add_message(
            thread["id"],
            "assistant",
            str(answer["answer"]),
            citations=list(answer["citations"]),
        )
        return {
            "course_id": course.id,
            "thread_id": thread["id"],
            "thread_title": thread["title"],
            "answer": answer["answer"],
            "citations": answer["citations"],
            "grounded": answer["grounded"],
            "messages": [user_message, assistant_message],
        }

    @router.get("/api/courses/{course_id}/ask/threads")
    def api_chat_threads(course_id: str) -> dict[str, Any]:
        """List saved ask-chat threads for a course (newest first)."""
        container.courses.get(course_id)
        return {"threads": ChatRepository(container.db).list_threads(course_id)}

    @router.get("/api/ask/threads/{thread_id}")
    def api_chat_thread(thread_id: str) -> dict[str, Any]:
        """Fetch one chat thread with its chronological messages."""
        chat = ChatRepository(container.db)
        thread = chat.get_thread(thread_id)
        return {"thread": thread, "messages": chat.list_messages(thread_id)}

    return router
