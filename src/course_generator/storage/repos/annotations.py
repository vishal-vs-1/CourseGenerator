"""Highlights, personal annotations, and grounded chat persistence."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from ..db import Database
from ..repositories import new_id, utcnow


@dataclass(frozen=True)
class Highlight:
    """One highlighted quote and optional personal note inside a topic."""

    id: str
    course_id: str
    topic_id: str
    section_index: int
    quote: str
    note_text: str
    color: str
    created_at: str


class HighlightRepository:
    """CRUD for highlights/annotations scoped to a course and topic."""

    def __init__(self, db: Database) -> None:
        self._db = db

    @staticmethod
    def _from_row(row: Any) -> Highlight:
        return Highlight(
            id=str(row["id"]),
            course_id=str(row["course_id"]),
            topic_id=str(row["topic_id"]),
            section_index=int(row["section_index"]),
            quote=str(row["quote"]),
            note_text=str(row["note_text"]),
            color=str(row["color"]),
            created_at=str(row["created_at"]),
        )

    def create(
        self,
        course_id: str,
        topic_id: str,
        quote: str,
        *,
        section_index: int = 0,
        note_text: str = "",
        color: str = "yellow",
    ) -> Highlight:
        """Create a highlight; quote must be non-empty."""
        clean_quote = quote.strip()
        if not clean_quote:
            raise ValueError("highlight quote must not be empty")
        highlight = Highlight(
            id=new_id("hl"),
            course_id=course_id,
            topic_id=topic_id,
            section_index=max(0, int(section_index)),
            quote=clean_quote,
            note_text=note_text.strip(),
            color=color.strip() or "yellow",
            created_at=utcnow(),
        )
        self._db.execute(
            "INSERT INTO highlights"
            " (id, course_id, topic_id, section_index, quote, note_text, color, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                highlight.id,
                highlight.course_id,
                highlight.topic_id,
                highlight.section_index,
                highlight.quote,
                highlight.note_text,
                highlight.color,
                highlight.created_at,
            ),
        )
        return highlight

    def list_for_course(self, course_id: str, *, topic_id: str | None = None) -> list[Highlight]:
        """Highlights for a course, optionally filtered to one topic."""
        if topic_id is None:
            rows = self._db.query(
                "SELECT * FROM highlights WHERE course_id = ? ORDER BY created_at, rowid",
                (course_id,),
            )
        else:
            rows = self._db.query(
                "SELECT * FROM highlights WHERE course_id = ? AND topic_id = ?"
                " ORDER BY created_at, rowid",
                (course_id, topic_id),
            )
        return [self._from_row(row) for row in rows]

    def get(self, highlight_id: str) -> Highlight:
        """Fetch one highlight or raise LookupError."""
        row = self._db.query_one("SELECT * FROM highlights WHERE id = ?", (highlight_id,))
        if row is None:
            raise LookupError(f"highlight not found: {highlight_id}")
        return self._from_row(row)

    def update(
        self,
        highlight_id: str,
        *,
        note_text: str | None = None,
        color: str | None = None,
        quote: str | None = None,
    ) -> Highlight:
        """Update editable highlight fields and return the stored row."""
        current = self.get(highlight_id)
        next_note = current.note_text if note_text is None else note_text.strip()
        next_color = current.color if color is None else (color.strip() or "yellow")
        next_quote = current.quote
        if quote is not None:
            next_quote = quote.strip()
            if not next_quote:
                raise ValueError("highlight quote must not be empty")
        self._db.execute(
            "UPDATE highlights SET quote = ?, note_text = ?, color = ? WHERE id = ?",
            (next_quote, next_note, next_color, highlight_id),
        )
        return self.get(highlight_id)

    def delete(self, highlight_id: str) -> None:
        """Delete a highlight (LookupError when missing)."""
        self.get(highlight_id)
        self._db.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))


class ChatRepository:
    """Persistence for "Ask this course" threads and messages."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def create_thread(
        self, course_id: str, title: str, *, topic_id: str | None = None
    ) -> dict[str, Any]:
        """Create a chat thread and return its JSON-friendly dict."""
        thread_id = new_id("chat")
        now = utcnow()
        self._db.execute(
            "INSERT INTO chat_threads (id, course_id, topic_id, title, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (thread_id, course_id, topic_id, title.strip() or "Course questions", now),
        )
        return {
            "id": thread_id,
            "course_id": course_id,
            "topic_id": topic_id,
            "title": title.strip() or "Course questions",
            "created_at": now,
        }

    def get_thread(self, thread_id: str) -> dict[str, Any]:
        """Fetch one chat thread or raise LookupError."""
        row = self._db.query_one("SELECT * FROM chat_threads WHERE id = ?", (thread_id,))
        if row is None:
            raise LookupError(f"chat thread not found: {thread_id}")
        return {
            "id": str(row["id"]),
            "course_id": str(row["course_id"]),
            "topic_id": row["topic_id"],
            "title": str(row["title"] or ""),
            "created_at": str(row["created_at"]),
        }

    def list_threads(self, course_id: str) -> list[dict[str, Any]]:
        """Threads for one course, newest first."""
        rows = self._db.query(
            "SELECT * FROM chat_threads WHERE course_id = ? ORDER BY created_at DESC, rowid DESC",
            (course_id,),
        )
        return [dict(row) for row in rows]

    def add_message(
        self,
        thread_id: str,
        role: str,
        content: str,
        citations: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Append a message to a thread; citations store as JSON."""
        thread = self._db.query_one("SELECT id FROM chat_threads WHERE id = ?", (thread_id,))
        if thread is None:
            raise LookupError(f"chat thread not found: {thread_id}")
        message_id = new_id("msg")
        now = utcnow()
        self._db.execute(
            "INSERT INTO chat_messages (id, thread_id, role, content, citations_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                message_id,
                thread_id,
                role,
                content,
                json.dumps(citations or []),
                now,
            ),
        )
        return {
            "id": message_id,
            "thread_id": thread_id,
            "role": role,
            "content": content,
            "citations": citations or [],
            "created_at": now,
        }

    def list_messages(self, thread_id: str) -> list[dict[str, Any]]:
        """Messages in a thread in chronological order."""
        rows = self._db.query(
            "SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at, rowid",
            (thread_id,),
        )
        messages: list[dict[str, Any]] = []
        for row in rows:
            try:
                citations = json.loads(row["citations_json"] or "[]")
            except ValueError:
                citations = []
            messages.append(
                {
                    "id": str(row["id"]),
                    "thread_id": str(row["thread_id"]),
                    "role": str(row["role"]),
                    "content": str(row["content"]),
                    "citations": citations if isinstance(citations, list) else [],
                    "created_at": str(row["created_at"]),
                }
            )
        return messages
