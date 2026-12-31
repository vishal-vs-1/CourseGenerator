"""Highlights, sticky notes, and grounded chat persistence."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from ..db import Database
from ..repositories import new_id, utcnow

# Remaining fragments shorter than this are dropped instead of leaving tiny
# highlighted slivers when a larger highlight is partially replaced.
_MIN_QUOTE_FRAGMENT = 3
# Minimum shared suffix/prefix length to treat two non-contained quotes as
# overlapping; avoids trimming unrelated highlights on coincidental characters.
_MIN_PARTIAL_OVERLAP = 8


def _normalize_quote(value: str) -> str:
    """Collapse whitespace for overlap comparisons between stored quotes."""
    return " ".join(value.split())


def _trim_partial_overlap(
    existing: str, incoming: str, *, min_overlap: int = _MIN_PARTIAL_OVERLAP
) -> tuple[bool, str]:
    """Trim a suffix/prefix overlap from ``existing`` without containment cases."""
    max_size = min(len(existing), len(incoming))
    for size in range(max_size, min_overlap - 1, -1):
        if existing.endswith(incoming[:size]):
            return True, existing[:-size].strip()
    for size in range(max_size, min_overlap - 1, -1):
        if incoming.endswith(existing[:size]):
            return True, existing[size:].strip()
    return False, existing


def _split_remainder(existing: str, inner: str) -> list[str]:
    """Return non-trivial prefix/suffix fragments around a contained range."""
    index = existing.find(inner)
    if index < 0:
        return [existing]
    prefix = existing[:index].strip()
    suffix = existing[index + len(inner) :].strip()
    return [part for part in (prefix, suffix) if len(part) >= _MIN_QUOTE_FRAGMENT]


@dataclass(frozen=True)
class Highlight:
    """One highlighted quote inside a topic."""

    id: str
    course_id: str
    topic_id: str
    section_index: int
    quote: str
    color: str
    created_at: str


class HighlightRepository:
    """CRUD for highlights scoped to a course and topic."""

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
        color: str = "yellow",
    ) -> Highlight:
        """Create or replace a highlight; quotes must be non-empty.

        Exact matches recolor the existing row in place. Any other overlapping
        highlight in the same topic/section is replaced: covered highlights are
        deleted, while partially overlapped ones are trimmed to keep their
        non-overlapping remainder.
        """
        clean_quote = quote.strip()
        if not clean_quote:
            raise ValueError("highlight quote must not be empty")
        clean_color = color.strip() or "yellow"
        safe_section = max(0, int(section_index))
        normalized_new = _normalize_quote(clean_quote)
        now = utcnow()
        with self._db.transaction() as conn:
            rows = conn.execute(
                "SELECT * FROM highlights WHERE course_id = ? AND topic_id = ?"
                " AND section_index = ? ORDER BY created_at, rowid",
                (course_id, topic_id, safe_section),
            ).fetchall()
            exact_rows = [
                row for row in rows if _normalize_quote(str(row["quote"])) == normalized_new
            ]
            if exact_rows:
                primary_id = str(exact_rows[0]["id"])
                conn.execute(
                    "UPDATE highlights SET quote = ?, color = ? WHERE id = ?",
                    (clean_quote, clean_color, primary_id),
                )
                for duplicate in exact_rows[1:]:
                    conn.execute(
                        "DELETE FROM highlights WHERE id = ?",
                        (str(duplicate["id"]),),
                    )
            else:
                primary_id = new_id("hl")
                conn.execute(
                    "INSERT INTO highlights"
                    " (id, course_id, topic_id, section_index, quote, color, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        primary_id,
                        course_id,
                        topic_id,
                        safe_section,
                        clean_quote,
                        clean_color,
                        now,
                    ),
                )
            exact_ids = {str(row["id"]) for row in exact_rows}
            for row in rows:
                row_id = str(row["id"])
                if row_id in exact_ids:
                    continue
                normalized_old = _normalize_quote(str(row["quote"]))
                if not normalized_old:
                    continue
                if normalized_new in normalized_old:
                    fragments = _split_remainder(normalized_old, normalized_new)
                    if not fragments:
                        conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                    else:
                        conn.execute(
                            "UPDATE highlights SET quote = ? WHERE id = ?",
                            (fragments[0], row_id),
                        )
                        if len(fragments) > 1:
                            conn.execute(
                                "INSERT INTO highlights"
                                " (id, course_id, topic_id, section_index, quote, color,"
                                "  created_at)"
                                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                                (
                                    new_id("hl"),
                                    course_id,
                                    topic_id,
                                    safe_section,
                                    fragments[1],
                                    str(row["color"]),
                                    now,
                                ),
                            )
                    continue
                if normalized_old in normalized_new:
                    conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                    continue
                overlapped, trimmed = _trim_partial_overlap(normalized_old, normalized_new)
                if not overlapped:
                    continue
                if len(trimmed) < _MIN_QUOTE_FRAGMENT:
                    conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                else:
                    conn.execute(
                        "UPDATE highlights SET quote = ? WHERE id = ?",
                        (trimmed, row_id),
                    )
        return self.get(primary_id)

    def remove(
        self,
        course_id: str,
        topic_id: str,
        quote: str,
        *,
        section_index: int = 0,
        highlight_ids: list[str] | None = None,
    ) -> int:
        """Erase highlighted text over a range without adding a highlight.

        Exact matches and highlights fully inside ``quote`` are deleted;
        containing highlights are split around the erased range and partial
        overlaps are trimmed so non-overlapping text stays highlighted. Any
        remaining fragment shorter than the minimum fragment size is dropped.
        When ``highlight_ids`` is supplied (from rendered DOM range
        intersection), only those rows are targeted across sections and even
        short edge overlaps are trimmed; otherwise rows are matched by
        quote/section with the conservative create-time overlap floor.
        Returns the number of existing highlight rows changed.
        """
        clean_quote = quote.strip()
        if not clean_quote:
            raise ValueError("highlight quote must not be empty")
        target_ids = list(dict.fromkeys(highlight_ids)) if highlight_ids is not None else None
        if target_ids == []:
            return 0
        safe_section = max(0, int(section_index))
        partial_floor = 1 if target_ids is not None else _MIN_PARTIAL_OVERLAP
        normalized_new = _normalize_quote(clean_quote)
        now = utcnow()
        changed = 0
        with self._db.transaction() as conn:
            if target_ids is not None:
                placeholders = ",".join("?" for _ in target_ids)
                rows = conn.execute(
                    "SELECT * FROM highlights WHERE course_id = ? AND topic_id = ?"
                    f" AND id IN ({placeholders}) ORDER BY created_at, rowid",
                    (course_id, topic_id, *target_ids),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM highlights WHERE course_id = ? AND topic_id = ?"
                    " AND section_index = ? ORDER BY created_at, rowid",
                    (course_id, topic_id, safe_section),
                ).fetchall()
            for row in rows:
                row_id = str(row["id"])
                normalized_old = _normalize_quote(str(row["quote"]))
                if not normalized_old:
                    continue
                if normalized_old == normalized_new or normalized_old in normalized_new:
                    conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                    changed += 1
                    continue
                if normalized_new in normalized_old:
                    fragments = _split_remainder(normalized_old, normalized_new)
                    if not fragments:
                        conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                    else:
                        conn.execute(
                            "UPDATE highlights SET quote = ? WHERE id = ?",
                            (fragments[0], row_id),
                        )
                        if len(fragments) > 1:
                            conn.execute(
                                "INSERT INTO highlights"
                                " (id, course_id, topic_id, section_index, quote, color,"
                                "  created_at)"
                                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                                (
                                    new_id("hl"),
                                    course_id,
                                    topic_id,
                                    int(row["section_index"]),
                                    fragments[1],
                                    str(row["color"]),
                                    now,
                                ),
                            )
                    changed += 1
                    continue
                # Targeted DOM-overlapping rows trim any edge overlap so narrow
                # selected slivers never survive; untargeted fallback keeps the
                # conservative overlap floor to avoid coincidental matches.
                overlapped, trimmed = _trim_partial_overlap(
                    normalized_old, normalized_new, min_overlap=partial_floor
                )
                if not overlapped:
                    continue
                if len(trimmed) < _MIN_QUOTE_FRAGMENT:
                    conn.execute("DELETE FROM highlights WHERE id = ?", (row_id,))
                else:
                    conn.execute(
                        "UPDATE highlights SET quote = ? WHERE id = ?",
                        (trimmed, row_id),
                    )
                changed += 1
        return changed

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
        color: str | None = None,
        quote: str | None = None,
    ) -> Highlight:
        """Update editable highlight fields and return the stored row."""
        current = self.get(highlight_id)
        next_color = current.color if color is None else (color.strip() or "yellow")
        next_quote = current.quote
        if quote is not None:
            next_quote = quote.strip()
            if not next_quote:
                raise ValueError("highlight quote must not be empty")
        self._db.execute(
            "UPDATE highlights SET quote = ?, color = ? WHERE id = ?",
            (next_quote, next_color, highlight_id),
        )
        return self.get(highlight_id)

    def delete(self, highlight_id: str) -> None:
        """Delete a highlight (LookupError when missing)."""
        self.get(highlight_id)
        self._db.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))


@dataclass(frozen=True)
class StickyNote:
    """One sticky note anchored to a quoted passage inside a topic."""

    id: str
    course_id: str
    topic_id: str
    section_index: int
    quote: str
    note_text: str
    created_at: str
    updated_at: str


class StickyNoteRepository:
    """CRUD for sticky notes scoped to a course and topic."""

    def __init__(self, db: Database) -> None:
        self._db = db

    @staticmethod
    def _from_row(row: Any) -> StickyNote:
        return StickyNote(
            id=str(row["id"]),
            course_id=str(row["course_id"]),
            topic_id=str(row["topic_id"]),
            section_index=int(row["section_index"]),
            quote=str(row["quote"]),
            note_text=str(row["note_text"]),
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
        )

    def create(
        self,
        course_id: str,
        topic_id: str,
        quote: str,
        note_text: str,
        *,
        section_index: int = 0,
    ) -> StickyNote:
        """Create a sticky note; quote and note text must be non-empty."""
        clean_quote = quote.strip()
        clean_note = note_text.strip()
        if not clean_quote:
            raise ValueError("sticky note quote must not be empty")
        if not clean_note:
            raise ValueError("sticky note text must not be empty")
        now = utcnow()
        note = StickyNote(
            id=new_id("sn"),
            course_id=course_id,
            topic_id=topic_id,
            section_index=max(0, int(section_index)),
            quote=clean_quote,
            note_text=clean_note,
            created_at=now,
            updated_at=now,
        )
        self._db.execute(
            "INSERT INTO sticky_notes"
            " (id, course_id, topic_id, section_index, quote, note_text,"
            "  created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                note.id,
                note.course_id,
                note.topic_id,
                note.section_index,
                note.quote,
                note.note_text,
                note.created_at,
                note.updated_at,
            ),
        )
        return note

    def list_for_course(self, course_id: str, *, topic_id: str | None = None) -> list[StickyNote]:
        """Sticky notes for a course, optionally filtered to one topic."""
        if topic_id is None:
            rows = self._db.query(
                "SELECT * FROM sticky_notes WHERE course_id = ? ORDER BY created_at, rowid",
                (course_id,),
            )
        else:
            rows = self._db.query(
                "SELECT * FROM sticky_notes WHERE course_id = ? AND topic_id = ?"
                " ORDER BY created_at, rowid",
                (course_id, topic_id),
            )
        return [self._from_row(row) for row in rows]

    def get(self, note_id: str) -> StickyNote:
        """Fetch one sticky note or raise LookupError."""
        row = self._db.query_one("SELECT * FROM sticky_notes WHERE id = ?", (note_id,))
        if row is None:
            raise LookupError(f"sticky note not found: {note_id}")
        return self._from_row(row)

    def update(self, note_id: str, *, note_text: str) -> StickyNote:
        """Replace sticky note text and return the stored row."""
        clean_note = note_text.strip()
        if not clean_note:
            raise ValueError("sticky note text must not be empty")
        self.get(note_id)
        self._db.execute(
            "UPDATE sticky_notes SET note_text = ?, updated_at = ? WHERE id = ?",
            (clean_note, utcnow(), note_id),
        )
        return self.get(note_id)

    def delete(self, note_id: str) -> None:
        """Delete a sticky note (LookupError when missing)."""
        self.get(note_id)
        self._db.execute("DELETE FROM sticky_notes WHERE id = ?", (note_id,))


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
