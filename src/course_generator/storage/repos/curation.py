"""Manual curation persistence: topic edits/merge/reorder/delete, notes, questions, reports."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from typing import Any

from ...domain.enums import QuestionType
from ...domain.models import (
    CourseTopic,
    Note,
    NoteExample,
    NoteSection,
    Question,
    SourceCitation,
    Subtopic,
)
from ...domain.note_blocks import block_from_dict, block_plain_text
from ...llm.prompts import PROMPT_VERSION
from ..db import Database
from .common import _citation_to_json, new_id, utcnow
from .notes import NotesRepository
from .questions import QuestionRepository
from .topics import TopicRepository

_UNSET: Any = object()
_CONTENT_MODES = frozenset({"combine", "keep_source", "keep_target"})
_PERSONAL_NOTES_MODES = frozenset({"preserve_both", "keep_source", "keep_target"})
# Visible boundary between two preserved personal notes; never silently join text.
_PERSONAL_NOTE_SEPARATOR = "\n\n---\n\n"


def _normalize_key(text: str) -> str:
    """Return a whitespace/case-insensitive identity for merge deduplication."""
    return " ".join(str(text).split()).casefold()


def _combine_summary(target: str, source: str) -> str:
    """Combine two lesson summaries without discarding distinct user content."""
    left = target.strip()
    right = source.strip()
    if not left:
        return right
    if not right:
        return left
    left_key = _normalize_key(left)
    right_key = _normalize_key(right)
    if left_key == right_key or right_key in left_key:
        return left
    if left_key in right_key:
        return right
    return f"{left}\n\n{right}"


def _dedupe_texts(target: Sequence[str], source: Sequence[str]) -> list[str]:
    """Preserve target order then append source strings not already present."""
    result: list[str] = []
    seen: set[str] = set()
    for raw in (*target, *source):
        text = str(raw).strip()
        key = _normalize_key(text)
        if not key or key in seen:
            continue
        seen.add(key)
        result.append(text)
    return result


def _block_entries(value: Any) -> list[dict[str, Any]]:
    """Copy raw block dictionaries from a stored section payload."""
    if not isinstance(value, list):
        return []
    return [dict(item) for item in value if isinstance(item, dict)]


def _section_block_text(item: dict[str, Any]) -> str:
    """Flatten block text for section dedupe keys without raw HTML markup."""
    parts: list[str] = []
    for raw in _block_entries(item.get("blocks")):
        text = block_plain_text(block_from_dict(raw))
        if text:
            parts.append(text)
    return " ".join(parts)


def _stabilize_section_ids(
    current: Sequence[NoteSection], incoming: Sequence[NoteSection]
) -> list[str]:
    """Return stable ids for incoming sections, preserving existing matches.

    Explicit ids from clients survive heading edits and reordering. Older
    clients that omit ids fall back to matching by subtopic/heading and then
    position; brand-new sections receive fresh ids.
    """
    current_ids = {section.id for section in current if section.id}
    used: set[str] = set()
    result: list[str] = []
    for index, section in enumerate(incoming):
        sid = section.id.strip()
        if sid and sid not in used:
            used.add(sid)
            result.append(sid)
            continue
        candidate = ""
        if section.subtopic.strip():
            candidate = next(
                (
                    existing.id
                    for existing in current
                    if existing.id
                    and existing.id not in used
                    and existing.subtopic.strip().casefold() == section.subtopic.strip().casefold()
                ),
                "",
            )
        if not candidate and section.heading.strip():
            candidate = next(
                (
                    existing.id
                    for existing in current
                    if existing.id
                    and existing.id not in used
                    and existing.heading.strip().casefold() == section.heading.strip().casefold()
                ),
                "",
            )
        if not candidate and index < len(current):
            positional = current[index].id
            if positional and positional not in used and positional in current_ids:
                candidate = positional
        if not candidate or candidate in used:
            candidate = new_id("sec")
        used.add(candidate)
        result.append(candidate)
    return result


def _dedupe_sections(
    target: Sequence[dict[str, Any]], source: Sequence[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Merge lesson sections, deduplicating on heading + body/block text.

    Per-section ``subtopic``/``examples``/``diagram``/``blocks`` payloads are
    preserved for new-format notes and omitted for legacy sections so old rows
    keep their exact serialized shape.
    """
    result: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    seen_ids: set[str] = set()
    for item in (*target, *source):
        heading = str(item.get("heading", "")).strip()
        body = str(item.get("body", ""))
        block_text = _section_block_text(item)
        key = (_normalize_key(heading), _normalize_key(f"{body}\n{block_text}"))
        if key in seen:
            continue
        seen.add(key)
        section: dict[str, Any] = {"heading": heading, "body": body}
        section_id = str(item.get("id", "")).strip()
        if section_id and section_id in seen_ids:
            section_id = new_id("sec")
        if section_id:
            seen_ids.add(section_id)
            section["id"] = section_id
        blocks = _block_entries(item.get("blocks"))
        if blocks:
            section["blocks"] = blocks
        subtopic = str(item.get("subtopic", "")).strip()
        if subtopic:
            section["subtopic"] = subtopic
        examples = item.get("examples")
        if isinstance(examples, list) and examples:
            section["examples"] = examples
        diagram = item.get("diagram")
        if isinstance(diagram, dict):
            section["diagram"] = diagram
        visual_html = str(item.get("visual_html", "")).strip()
        if visual_html:
            section["visual_html"] = visual_html
        visual_caption = str(item.get("visual_caption", "")).strip()
        if visual_caption:
            section["visual_caption"] = visual_caption
        result.append(section)
    return result


def _dedupe_examples(
    target: Sequence[dict[str, str]], source: Sequence[dict[str, str]]
) -> list[dict[str, str]]:
    """Merge worked examples, deduplicating on title + body text."""
    result: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in (*target, *source):
        title = str(item.get("title", "")).strip()
        body = str(item.get("body", ""))
        key = (_normalize_key(title), _normalize_key(body))
        if key in seen:
            continue
        seen.add(key)
        result.append({"title": title, "body": body})
    return result


def _merge_gaps(target: dict[str, list[str]], source: dict[str, list[str]]) -> dict[str, list[str]]:
    """Merge per-source gap lists while deduplicating identical entries."""
    merged: dict[str, list[str]] = {}
    for raw_key, values in (*target.items(), *source.items()):
        key = str(raw_key)
        existing = merged.setdefault(key, [])
        for value in values or []:
            text = str(value)
            if _normalize_key(text) not in {_normalize_key(item) for item in existing}:
                existing.append(text)
    return merged


def _dedupe_timestamps(target: Sequence[Any], source: Sequence[Any]) -> list[Any]:
    """Merge timestamp dictionaries, keeping one copy of identical entries."""
    result: list[Any] = []
    seen: set[str] = set()
    for item in (*target, *source):
        marker = json.dumps(item, sort_keys=True, ensure_ascii=False)
        if marker in seen:
            continue
        seen.add(marker)
        result.append(item)
    return result


def _parse_note_section(item: dict[str, Any]) -> dict[str, Any]:
    """Decode one stored section dict, preserving optional new fields."""
    section: dict[str, Any] = {
        "heading": str(item.get("heading", "")),
        "body": str(item.get("body", "")),
    }
    section_id = str(item.get("id", "")).strip()
    if section_id:
        section["id"] = section_id
    blocks = _block_entries(item.get("blocks"))
    if blocks:
        section["blocks"] = blocks
    subtopic = str(item.get("subtopic", "")).strip()
    if subtopic:
        section["subtopic"] = subtopic
    examples = item.get("examples")
    if isinstance(examples, list) and examples:
        section["examples"] = [
            {
                "title": str(example.get("title", "")),
                "body": str(example.get("body", "")),
            }
            for example in examples
            if isinstance(example, dict)
        ]
    diagram = item.get("diagram")
    if isinstance(diagram, dict):
        section["diagram"] = {
            "kind": str(diagram.get("kind", "")),
            "mermaid": str(diagram.get("mermaid", "")),
            "caption": str(diagram.get("caption", "")),
        }
    visual_html = str(item.get("visual_html", "")).strip()
    if visual_html:
        section["visual_html"] = visual_html
    visual_caption = str(item.get("visual_caption", "")).strip()
    if visual_caption:
        section["visual_caption"] = visual_caption
    return section


def _parse_note_row(row: sqlite3.Row) -> dict[str, Any]:
    """Decode one raw ``notes`` row into merge-friendly payload fields."""
    sections_raw = json.loads(row["sections_json"] or "[]")
    examples_raw = json.loads(row["examples_json"] or "[]")
    return {
        "id": str(row["id"]),
        "summary": str(row["summary"] or ""),
        "key_points": [str(item) for item in json.loads(row["key_points_json"] or "[]")],
        "diagram": json.loads(row["diagram_json"]) if row["diagram_json"] else None,
        "gaps": json.loads(row["gaps_json"] or "{}") or {},
        "timestamps": json.loads(row["timestamps_json"] or "[]") or [],
        "sections": [_parse_note_section(item) for item in sections_raw if isinstance(item, dict)],
        "examples": [
            {"title": str(item.get("title", "")), "body": str(item.get("body", ""))}
            for item in examples_raw
            if isinstance(item, dict)
        ],
        "prompt_version": str(row["prompt_version"]),
        "created_at": str(row["created_at"]),
        "edited_at": row["edited_at"],
    }


def _choose_note_payload(
    target: dict[str, Any] | None,
    source: dict[str, Any] | None,
    mode: str,
) -> dict[str, Any] | None:
    """Resolve the surviving lesson note for combine/keep modes.

    Chosen-side modes fall back to the other topic's note when the chosen
    topic has no note, so a merge never drops the only authored lesson note.
    """
    if target is None and source is None:
        return None
    if mode == "keep_source":
        selected = source if source is not None else target
        return dict(selected) if selected is not None else None
    if mode == "keep_target":
        selected = target if target is not None else source
        return dict(selected) if selected is not None else None
    if target is None:
        return dict(source) if source is not None else None
    if source is None:
        return dict(target)
    merged = dict(target)
    merged["summary"] = _combine_summary(str(target["summary"]), str(source["summary"]))
    merged["key_points"] = _dedupe_texts(target["key_points"], source["key_points"])
    merged["sections"] = _dedupe_sections(target["sections"], source["sections"])
    merged["examples"] = _dedupe_examples(target["examples"], source["examples"])
    merged["diagram"] = target["diagram"] if target["diagram"] is not None else source["diagram"]
    merged["gaps"] = _merge_gaps(target["gaps"], source["gaps"])
    merged["timestamps"] = _dedupe_timestamps(target["timestamps"], source["timestamps"])
    # Any manual edit on either side keeps the merged note protected from
    # incremental regeneration overwriting user-authored content.
    merged["edited_at"] = utcnow() if (target["edited_at"] or source["edited_at"]) else None
    return merged


def _choose_personal_note(
    target_row: sqlite3.Row | None,
    source_row: sqlite3.Row | None,
    mode: str,
) -> tuple[str, str] | None:
    """Resolve the merged personal note content and updated timestamp."""
    target_content = str(target_row["content"]) if target_row is not None else ""
    target_updated = str(target_row["updated_at"]) if target_row is not None else ""
    source_content = str(source_row["content"]) if source_row is not None else ""
    source_updated = str(source_row["updated_at"]) if source_row is not None else ""

    if mode == "preserve_both":
        if target_content.strip() and source_content.strip():
            if _normalize_key(target_content) == _normalize_key(source_content):
                return target_content, max(target_updated, source_updated)
            combined = (
                f"{target_content.rstrip()}{_PERSONAL_NOTE_SEPARATOR}{source_content.lstrip()}"
            )
            return combined, utcnow()
        if target_content.strip():
            return target_content, target_updated
        if source_content.strip():
            return source_content, source_updated
        if target_row is not None:
            return target_content, target_updated
        if source_row is not None:
            return source_content, source_updated
        return None

    chosen_row = source_row if mode == "keep_source" else target_row
    chosen_content = source_content if mode == "keep_source" else target_content
    chosen_updated = source_updated if mode == "keep_source" else target_updated
    other_row = target_row if mode == "keep_source" else source_row
    other_content = target_content if mode == "keep_source" else source_content
    other_updated = target_updated if mode == "keep_source" else source_updated
    if chosen_row is not None and chosen_content.strip():
        return chosen_content, chosen_updated
    if other_row is not None and other_content.strip():
        return other_content, other_updated
    if chosen_row is not None:
        return chosen_content, chosen_updated
    if other_row is not None:
        return other_content, other_updated
    return None


def _insert_note_row(conn: sqlite3.Connection, topic_id: str, payload: dict[str, Any]) -> None:
    """Insert one resolved lesson note row for the surviving target topic."""
    conn.execute(
        "INSERT INTO notes"
        " (id, topic_id, summary, key_points_json, diagram_json, gaps_json,"
        "  timestamps_json, sections_json, examples_json, prompt_version,"
        "  created_at, edited_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            str(payload.get("id") or new_id("note")),
            topic_id,
            str(payload.get("summary") or ""),
            json.dumps(list(payload.get("key_points") or [])),
            json.dumps(payload["diagram"]) if payload.get("diagram") else None,
            json.dumps(payload.get("gaps") or {}),
            json.dumps(list(payload.get("timestamps") or [])),
            json.dumps(list(payload.get("sections") or [])),
            json.dumps(list(payload.get("examples") or [])),
            str(payload.get("prompt_version") or PROMPT_VERSION),
            str(payload.get("created_at") or utcnow()),
            payload.get("edited_at"),
        ),
    )


def _fetch_rows(
    conn: sqlite3.Connection, sql: str, params: Sequence[Any] = ()
) -> list[dict[str, Any]]:
    """Fetch rows as plain dicts suitable for JSON snapshot storage."""
    return [dict(row) for row in conn.execute(sql, params).fetchall()]


def _insert_dict_row(conn: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    """Insert one snapshot row using its recorded column names."""
    columns = list(row.keys())
    placeholders = ", ".join("?" for _ in columns)
    conn.execute(
        f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({placeholders})",
        [row[column] for column in columns],
    )


def _update_dict_row(
    conn: sqlite3.Connection, table: str, row: dict[str, Any], key_column: str
) -> None:
    """Update one snapshot row by key using its recorded column names."""
    columns = [column for column in row if column != key_column]
    assignments = ", ".join(f"{column} = ?" for column in columns)
    conn.execute(
        f"UPDATE {table} SET {assignments} WHERE {key_column} = ?",
        [row[column] for column in columns] + [row[key_column]],
    )


def _restore_row(
    conn: sqlite3.Connection, table: str, row: dict[str, Any], key_column: str = "id"
) -> None:
    """Insert or update one snapshot row without REPLACE cascading deletes."""
    exists = conn.execute(
        f"SELECT 1 FROM {table} WHERE {key_column} = ?", (row[key_column],)
    ).fetchone()
    if exists is None:
        _insert_dict_row(conn, table, row)
    else:
        _update_dict_row(conn, table, row, key_column)


def _snapshot_merge_state(
    conn: sqlite3.Connection, course_id: str, source_id: str, target_id: str
) -> dict[str, Any]:
    """Capture every row a topic merge can touch so undo can restore it."""
    source_and_target = (source_id, target_id)
    questions = _fetch_rows(
        conn,
        "SELECT * FROM questions"
        " WHERE course_id = ? AND topic_id IN (?, ?) ORDER BY created_at, rowid",
        (course_id, *source_and_target),
    )
    question_ids = [str(row["id"]) for row in questions]
    question_stats: list[dict[str, Any]] = []
    if question_ids:
        placeholders = ", ".join("?" for _ in question_ids)
        question_stats = _fetch_rows(
            conn,
            f"SELECT * FROM question_stats WHERE question_id IN ({placeholders})",
            tuple(question_ids),
        )
    return {
        "topics": _fetch_rows(
            conn,
            "SELECT * FROM topics WHERE course_id = ? AND id IN (?, ?) ORDER BY position, rowid",
            (course_id, *source_and_target),
        ),
        "topic_positions": _fetch_rows(
            conn,
            "SELECT id, position FROM topics WHERE course_id = ? ORDER BY position, rowid",
            (course_id,),
        ),
        "topic_subtopics": _fetch_rows(
            conn,
            "SELECT * FROM topic_subtopics WHERE topic_id IN (?, ?) ORDER BY topic_id, rowid",
            source_and_target,
        ),
        "notes": _fetch_rows(
            conn,
            "SELECT * FROM notes WHERE topic_id IN (?, ?) ORDER BY topic_id, rowid",
            source_and_target,
        ),
        "questions": questions,
        "question_stats": question_stats,
        "highlights": _fetch_rows(
            conn,
            "SELECT * FROM highlights WHERE course_id = ? AND topic_id IN (?, ?)"
            " ORDER BY created_at, rowid",
            (course_id, *source_and_target),
        ),
        "sticky_notes": _fetch_rows(
            conn,
            "SELECT * FROM sticky_notes WHERE course_id = ? AND topic_id IN (?, ?)"
            " ORDER BY created_at, rowid",
            (course_id, *source_and_target),
        ),
        "bookmarks": _fetch_rows(
            conn,
            "SELECT * FROM bookmarks WHERE course_id = ? AND topic_id IN (?, ?)",
            (course_id, *source_and_target),
        ),
        "topic_views": _fetch_rows(
            conn,
            "SELECT * FROM topic_views WHERE topic_id IN (?, ?)",
            source_and_target,
        ),
        "topic_completions": _fetch_rows(
            conn,
            "SELECT * FROM topic_completions WHERE topic_id IN (?, ?)",
            source_and_target,
        ),
        "topic_personal_notes": _fetch_rows(
            conn,
            "SELECT * FROM topic_personal_notes WHERE topic_id IN (?, ?)",
            source_and_target,
        ),
        "custom_flashcards": _fetch_rows(
            conn,
            "SELECT * FROM custom_flashcards WHERE course_id = ? AND topic_id IN (?, ?)"
            " ORDER BY created_at, rowid",
            (course_id, *source_and_target),
        ),
        "chat_threads": _fetch_rows(
            conn,
            "SELECT * FROM chat_threads WHERE course_id = ? AND topic_id IN (?, ?)"
            " ORDER BY created_at, rowid",
            (course_id, *source_and_target),
        ),
        "topic_pending_work": _fetch_rows(
            conn,
            "SELECT * FROM topic_pending_work WHERE topic_id IN (?, ?)",
            source_and_target,
        ),
    }


def _restore_merge_snapshot(
    conn: sqlite3.Connection, course_id: str, snapshot: dict[str, Any]
) -> None:
    """Restore a pre-merge snapshot atomically inside the caller's transaction."""
    topic_ids = tuple(str(row["id"]) for row in snapshot.get("topics", []) if isinstance(row, dict))
    if not topic_ids:
        return
    # Topics must exist before dependent notes/subtopics are reinserted.
    for row in snapshot.get("topics", []):
        _restore_row(conn, "topics", row)
    for topic_id in topic_ids:
        conn.execute("DELETE FROM topic_subtopics WHERE topic_id = ?", (topic_id,))
    for row in snapshot.get("topic_subtopics", []):
        _insert_dict_row(conn, "topic_subtopics", row)

    for topic_id in topic_ids:
        conn.execute("DELETE FROM notes WHERE topic_id = ?", (topic_id,))
    for row in snapshot.get("notes", []):
        _insert_dict_row(conn, "notes", row)

    for row in snapshot.get("questions", []):
        _restore_row(conn, "questions", row)
    for row in snapshot.get("question_stats", []):
        _restore_row(conn, "question_stats", row, key_column="question_id")

    for row in snapshot.get("highlights", []):
        _restore_row(conn, "highlights", row)
    for row in snapshot.get("sticky_notes", []):
        _restore_row(conn, "sticky_notes", row)
    for row in snapshot.get("custom_flashcards", []):
        _restore_row(conn, "custom_flashcards", row)
    for row in snapshot.get("chat_threads", []):
        _restore_row(conn, "chat_threads", row)

    for topic_id in topic_ids:
        conn.execute(
            "DELETE FROM bookmarks WHERE course_id = ? AND topic_id = ?",
            (course_id, topic_id),
        )
        conn.execute("DELETE FROM topic_views WHERE topic_id = ?", (topic_id,))
        conn.execute("DELETE FROM topic_completions WHERE topic_id = ?", (topic_id,))
        conn.execute("DELETE FROM topic_personal_notes WHERE topic_id = ?", (topic_id,))
        conn.execute("DELETE FROM topic_pending_work WHERE topic_id = ?", (topic_id,))
    for row in snapshot.get("bookmarks", []):
        _insert_dict_row(conn, "bookmarks", row)
    for row in snapshot.get("topic_views", []):
        _insert_dict_row(conn, "topic_views", row)
    for row in snapshot.get("topic_completions", []):
        _insert_dict_row(conn, "topic_completions", row)
    for row in snapshot.get("topic_personal_notes", []):
        _insert_dict_row(conn, "topic_personal_notes", row)
    for row in snapshot.get("topic_pending_work", []):
        _insert_dict_row(conn, "topic_pending_work", row)

    for row in snapshot.get("topic_positions", []):
        conn.execute(
            "UPDATE topics SET position = ? WHERE id = ? AND course_id = ?",
            (row["position"], row["id"], course_id),
        )


class CurationRepository:
    """Atomic manual edits across topics, generated notes, and quiz questions."""

    def __init__(self, db: Database) -> None:
        self._db = db
        self._topics = TopicRepository(db)
        self._notes = NotesRepository(db)
        self._questions = QuestionRepository(db)

    def _require_topic(self, course_id: str, topic_id: str) -> Any:
        """Return a course topic or raise LookupError."""
        for topic in self._topics.course_topics(course_id):
            if topic.id == topic_id:
                return topic
        raise LookupError(f"topic not found in course: {topic_id}")

    def _merge_pair(
        self, course_id: str, source_topic_id: str, target_topic_id: str
    ) -> tuple[list[CourseTopic], CourseTopic, CourseTopic]:
        """Validate merge endpoints and return the outline, source, and target."""
        if source_topic_id == target_topic_id:
            raise ValueError("cannot merge a topic into itself")
        topics = self._topics.course_topics(course_id)
        by_id = {topic.id: topic for topic in topics}
        source = by_id.get(source_topic_id)
        target = by_id.get(target_topic_id)
        if source is None:
            raise LookupError(f"topic not found in course: {source_topic_id}")
        if target is None:
            raise LookupError(f"topic not found in course: {target_topic_id}")
        return topics, source, target

    def _merge_topic_summary(self, course_id: str, topic: CourseTopic) -> dict[str, Any]:
        """Collect read-only merge preview counts and note metadata for one topic."""
        note_row = self._db.query_one(
            "SELECT summary, sections_json FROM notes WHERE topic_id = ?", (topic.id,)
        )
        note_summary: str | None = None
        note_section_count = 0
        if note_row is not None:
            raw_summary = note_row["summary"]
            note_summary = str(raw_summary) if raw_summary is not None else None
            try:
                sections = json.loads(note_row["sections_json"] or "[]")
            except ValueError:
                sections = []
            note_section_count = len(sections) if isinstance(sections, list) else 0
        personal_row = self._db.query_one(
            "SELECT content FROM topic_personal_notes WHERE topic_id = ?", (topic.id,)
        )
        personal_note = str(personal_row["content"]) if personal_row is not None else ""
        questions_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM questions WHERE course_id = ? AND topic_id = ?",
            (course_id, topic.id),
        )
        bookmarks_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM bookmarks WHERE course_id = ? AND topic_id = ?",
            (course_id, topic.id),
        )
        highlights_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM highlights WHERE course_id = ? AND topic_id = ?",
            (course_id, topic.id),
        )
        sticky_notes_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM sticky_notes WHERE course_id = ? AND topic_id = ?",
            (course_id, topic.id),
        )
        views_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM topic_views WHERE topic_id = ?", (topic.id,)
        )
        return {
            "id": topic.id,
            "title": topic.title,
            "note_summary": note_summary,
            "note_section_count": note_section_count,
            "personal_note": personal_note,
            "questions_count": int(questions_row["n"]) if questions_row else 0,
            "bookmarks_count": int(bookmarks_row["n"]) if bookmarks_row else 0,
            "highlights_count": int(highlights_row["n"]) if highlights_row else 0,
            "sticky_notes_count": int(sticky_notes_row["n"]) if sticky_notes_row else 0,
            "views_count": int(views_row["n"]) if views_row else 0,
        }

    def preview_merge(
        self, course_id: str, source_topic_id: str, target_topic_id: str
    ) -> dict[str, dict[str, Any]]:
        """Return impact counts for both topics without writing anything.

        Args:
            course_id: Owning course id.
            source_topic_id: Topic that would be folded into the target.
            target_topic_id: Topic that would survive the merge.

        Returns:
            ``{"source": {...}, "target": {...}}`` preview payloads.

        Raises:
            ValueError: Source and target are the same topic.
            LookupError: Either topic is not part of the course.
        """
        _, source, target = self._merge_pair(course_id, source_topic_id, target_topic_id)
        return {
            "source": self._merge_topic_summary(course_id, source),
            "target": self._merge_topic_summary(course_id, target),
        }

    def update_topic(
        self,
        course_id: str,
        topic_id: str,
        *,
        title: str | None = None,
        summary: str | None = None,
    ) -> dict[str, str]:
        """Rename a topic and/or replace its summary."""
        topic = self._require_topic(course_id, topic_id)
        next_title = topic.title if title is None else title.strip()
        if not next_title:
            raise ValueError("topic title must not be empty")
        next_summary = topic.summary if summary is None else summary.strip()
        self._topics.update_topic(topic_id, next_title, next_summary)
        return {"id": topic_id, "title": next_title, "summary": next_summary}

    def reorder_topics(self, course_id: str, ordered_ids: Sequence[str]) -> list[dict[str, Any]]:
        """Persist a full outline reorder; ids must be an exact permutation."""
        existing = self._topics.course_topics(course_id)
        existing_ids = [topic.id for topic in existing]
        if len(ordered_ids) != len(existing_ids) or set(ordered_ids) != set(existing_ids):
            raise ValueError("topic_ids must list every topic of the course exactly once")
        self._topics.set_positions(ordered_ids)
        return [{"id": topic_id, "position": index} for index, topic_id in enumerate(ordered_ids)]

    def delete_topic(self, course_id: str, topic_id: str) -> None:
        """Delete one topic (notes/highlights/bookmarks cascade; questions keep bank)."""
        self._require_topic(course_id, topic_id)
        with self._db.transaction() as conn:
            # Explicit note delete triggers FTS cleanup; question topic_id is
            # nulled explicitly so FTS triggers refresh their indexed topic id.
            conn.execute("DELETE FROM notes WHERE topic_id = ?", (topic_id,))
            conn.execute(
                "UPDATE questions SET topic_id = NULL WHERE course_id = ? AND topic_id = ?",
                (course_id, topic_id),
            )
            conn.execute("DELETE FROM topics WHERE id = ? AND course_id = ?", (topic_id, course_id))
            remaining = conn.execute(
                "SELECT id FROM topics WHERE course_id = ? ORDER BY position, rowid",
                (course_id,),
            ).fetchall()
            for index, row in enumerate(remaining):
                conn.execute(
                    "UPDATE topics SET position = ? WHERE id = ?",
                    (index, str(row["id"])),
                )

    def _replace_topic_subtopics(
        self, conn: sqlite3.Connection, topic_id: str, subtopics: Sequence[Subtopic]
    ) -> None:
        """Replace target subtopics inside the caller's merge transaction."""
        conn.execute("DELETE FROM topic_subtopics WHERE topic_id = ?", (topic_id,))
        conn.executemany(
            "INSERT INTO topic_subtopics"
            " (id, topic_id, text, covered_by_json, refs_json)"
            " VALUES (?, ?, ?, ?, ?)",
            [
                (
                    new_id("sub"),
                    topic_id,
                    subtopic.text,
                    json.dumps(list(subtopic.covered_by)),
                    json.dumps([_citation_to_json(ref) for ref in subtopic.refs]),
                )
                for subtopic in subtopics
            ],
        )

    def merge_topics(
        self,
        course_id: str,
        source_topic_id: str,
        target_topic_id: str,
        *,
        content_mode: str = "combine",
        personal_notes_mode: str = "preserve_both",
    ) -> str:
        """Fold source into target and return the surviving topic id.

        Kept as a string-returning convenience wrapper for existing callers;
        the API uses :meth:`merge_topics_with_snapshot` to also receive the
        undo snapshot id.
        """
        result = self.merge_topics_with_snapshot(
            course_id,
            source_topic_id,
            target_topic_id,
            content_mode=content_mode,
            personal_notes_mode=personal_notes_mode,
        )
        return result["topic_id"]

    def merge_topics_with_snapshot(
        self,
        course_id: str,
        source_topic_id: str,
        target_topic_id: str,
        *,
        content_mode: str = "combine",
        personal_notes_mode: str = "preserve_both",
    ) -> dict[str, str]:
        """Merge source into target atomically and return topic + snapshot ids.

        All reads for the snapshot and every write (questions, notes,
        highlights, bookmarks, views, completions, personal notes, custom
        flashcards, subtopics, deletion, positions) happen in one SQLite
        transaction so any failure rolls the whole merge back.

        Args:
            course_id: Owning course id.
            source_topic_id: Topic folded into the target and deleted.
            target_topic_id: Surviving topic id.
            content_mode: Lesson note strategy: combine, keep_source, or
                keep_target.
            personal_notes_mode: Personal note strategy: preserve_both,
                keep_source, or keep_target.

        Returns:
            ``{"topic_id": <target>, "merge_id": <snapshot id>}``.

        Raises:
            ValueError: Self-merge or unknown content mode.
            LookupError: Either topic is missing from the course.
        """
        if content_mode not in _CONTENT_MODES:
            raise ValueError(f"invalid content_mode: {content_mode}")
        if personal_notes_mode not in _PERSONAL_NOTES_MODES:
            raise ValueError(f"invalid personal_notes_mode: {personal_notes_mode}")
        topics, source, target = self._merge_pair(course_id, source_topic_id, target_topic_id)

        merged_order: list[str] = []
        merged_data: dict[str, tuple[list[str], list[str], list[SourceCitation]]] = {}
        ref_markers: dict[str, set[tuple[str, str, str | None, int | None]]] = {}
        for subtopic in (*target.subtopics, *source.subtopics):
            key = " ".join(subtopic.text.split()).casefold()
            if not key:
                continue
            if key not in merged_data:
                merged_order.append(key)
                merged_data[key] = ([subtopic.text], [], [])
                ref_markers[key] = set()
            texts, covered, refs = merged_data[key]
            for source_id in subtopic.covered_by:
                if source_id not in covered:
                    covered.append(source_id)
            for ref in subtopic.refs:
                marker = (ref.source_id, ref.kind.value, ref.ts, ref.page)
                if marker not in ref_markers[key]:
                    ref_markers[key].add(marker)
                    refs.append(ref)
            if subtopic.text not in texts:
                texts.append(subtopic.text)
        merged_subtopics = [
            Subtopic(
                text=merged_data[key][0][0],
                covered_by=tuple(merged_data[key][1]),
                refs=tuple(merged_data[key][2]),
            )
            for key in merged_order
        ]

        with self._db.transaction() as conn:
            snapshot = _snapshot_merge_state(conn, course_id, source_topic_id, target_topic_id)
            merge_id = new_id("merge")
            conn.execute(
                "INSERT INTO topic_merge_snapshots"
                " (id, course_id, source_topic_id, target_topic_id, snapshot_json, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (
                    merge_id,
                    course_id,
                    source_topic_id,
                    target_topic_id,
                    json.dumps(snapshot, ensure_ascii=False),
                    utcnow(),
                ),
            )
            conn.execute(
                "UPDATE questions SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            target_note_row = conn.execute(
                "SELECT * FROM notes WHERE topic_id = ?", (target_topic_id,)
            ).fetchone()
            source_note_row = conn.execute(
                "SELECT * FROM notes WHERE topic_id = ?", (source_topic_id,)
            ).fetchone()
            target_payload = (
                _parse_note_row(target_note_row) if target_note_row is not None else None
            )
            source_payload = (
                _parse_note_row(source_note_row) if source_note_row is not None else None
            )
            note_payload = _choose_note_payload(target_payload, source_payload, content_mode)
            conn.execute(
                "DELETE FROM notes WHERE topic_id IN (?, ?)",
                (source_topic_id, target_topic_id),
            )
            if note_payload is not None:
                _insert_note_row(conn, target_topic_id, note_payload)

            target_personal = conn.execute(
                "SELECT * FROM topic_personal_notes WHERE topic_id = ?", (target_topic_id,)
            ).fetchone()
            source_personal = conn.execute(
                "SELECT * FROM topic_personal_notes WHERE topic_id = ?", (source_topic_id,)
            ).fetchone()
            resolved_personal = _choose_personal_note(
                target_personal, source_personal, personal_notes_mode
            )
            conn.execute(
                "DELETE FROM topic_personal_notes WHERE topic_id IN (?, ?)",
                (source_topic_id, target_topic_id),
            )
            if resolved_personal is not None:
                conn.execute(
                    "INSERT INTO topic_personal_notes (topic_id, content, updated_at)"
                    " VALUES (?, ?, ?)",
                    (target_topic_id, resolved_personal[0], resolved_personal[1]),
                )

            conn.execute(
                "UPDATE highlights SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute(
                "UPDATE sticky_notes SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute(
                "UPDATE chat_threads SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute(
                "INSERT OR IGNORE INTO bookmarks (course_id, topic_id, created_at)"
                " SELECT course_id, ?, created_at FROM bookmarks"
                " WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute(
                "DELETE FROM bookmarks WHERE course_id = ? AND topic_id = ?",
                (course_id, source_topic_id),
            )
            # Preserve learner history attached to the source topic before the
            # topic row is deleted (FKs would otherwise cascade or null it).
            source_view = conn.execute(
                "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?",
                (source_topic_id,),
            ).fetchone()
            if source_view is not None:
                source_first = str(source_view["viewed_at"])
                source_last = str(source_view["last_viewed_at"] or source_first)
                target_view = conn.execute(
                    "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?",
                    (target_topic_id,),
                ).fetchone()
                if target_view is None:
                    conn.execute(
                        "INSERT INTO topic_views (topic_id, viewed_at, last_viewed_at)"
                        " VALUES (?, ?, ?)",
                        (target_topic_id, source_first, source_last),
                    )
                else:
                    target_first = str(target_view["viewed_at"])
                    target_last = str(target_view["last_viewed_at"] or target_first)
                    conn.execute(
                        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ?"
                        " WHERE topic_id = ?",
                        (
                            min(target_first, source_first),
                            max(target_last, source_last),
                            target_topic_id,
                        ),
                    )
            source_completion = conn.execute(
                "SELECT completed_at FROM topic_completions WHERE topic_id = ?",
                (source_topic_id,),
            ).fetchone()
            if source_completion is not None:
                target_completion = conn.execute(
                    "SELECT completed_at FROM topic_completions WHERE topic_id = ?",
                    (target_topic_id,),
                ).fetchone()
                if target_completion is None:
                    conn.execute(
                        "INSERT INTO topic_completions (topic_id, completed_at) VALUES (?, ?)",
                        (target_topic_id, str(source_completion["completed_at"])),
                    )
            conn.execute(
                "UPDATE custom_flashcards SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute("DELETE FROM topic_views WHERE topic_id = ?", (source_topic_id,))
            conn.execute("DELETE FROM topic_completions WHERE topic_id = ?", (source_topic_id,))
            conn.execute(
                "DELETE FROM topics WHERE id = ? AND course_id = ?",
                (source_topic_id, course_id),
            )
            self._replace_topic_subtopics(conn, target_topic_id, merged_subtopics)
            remaining_ids = [topic.id for topic in topics if topic.id != source_topic_id]
            for position, topic_id in enumerate(remaining_ids):
                conn.execute(
                    "UPDATE topics SET position = ? WHERE id = ? AND course_id = ?",
                    (position, topic_id, course_id),
                )
        return {"topic_id": target_topic_id, "merge_id": merge_id}

    def undo_topic_merge(self, course_id: str, merge_id: str) -> str:
        """Restore the pre-merge snapshot for a merge.

        Args:
            course_id: Owning course id.
            merge_id: Snapshot id returned by the merge endpoint.

        Returns:
            The restored source topic id.

        Raises:
            LookupError: No snapshot with that id belongs to the course.
        """
        row = self._db.query_one(
            "SELECT source_topic_id, snapshot_json FROM topic_merge_snapshots"
            " WHERE id = ? AND course_id = ?",
            (merge_id, course_id),
        )
        if row is None:
            raise LookupError(f"merge snapshot not found: {merge_id}")
        snapshot = json.loads(str(row["snapshot_json"]))
        source_id = str(row["source_topic_id"])
        with self._db.transaction() as conn:
            _restore_merge_snapshot(conn, course_id, snapshot)
        return source_id

    def update_note(
        self,
        course_id: str,
        topic_id: str,
        *,
        summary: str | None = None,
        key_points: Sequence[str] | None = None,
        sections: Sequence[NoteSection] | None = None,
        examples: Sequence[NoteExample] | None = None,
        diagram: dict[str, str] | Any | None = _UNSET,
        gaps: dict[str, list[str]] | None = None,
        timestamps: Sequence[dict[str, str]] | None = None,
    ) -> Note:
        """Save manual note edits, preserving untouched fields and stamping edited_at."""
        self._require_topic(course_id, topic_id)
        current = self._notes.get(topic_id)
        base_summary = current.summary if current else ""
        next_summary = base_summary if summary is None else summary.strip()
        if not next_summary:
            raise ValueError("note summary must not be empty")
        next_key_points = (
            tuple(key_points) if key_points is not None else (current.key_points if current else ())
        )
        next_sections = (
            tuple(sections) if sections is not None else (current.sections if current else ())
        )
        kept_sections = tuple(section for section in next_sections if section.heading.strip())
        stable_ids = _stabilize_section_ids(current.sections if current else (), kept_sections)
        next_examples = (
            tuple(examples) if examples is not None else (current.examples if current else ())
        )
        next_diagram: dict[str, str] | None = (
            (current.diagram if current else None) if diagram is _UNSET else diagram
        )
        next_gaps = gaps if gaps is not None else (current.gaps if current else {})
        next_timestamps = (
            tuple(timestamps) if timestamps is not None else (current.timestamps if current else ())
        )
        note = Note(
            topic_id=topic_id,
            summary=next_summary,
            key_points=tuple(str(point).strip() for point in next_key_points if str(point).strip()),
            diagram=next_diagram,
            gaps={str(k): [str(v) for v in values] for k, values in (next_gaps or {}).items()},
            timestamps=next_timestamps,
            prompt_version=current.prompt_version if current else PROMPT_VERSION,
            sections=tuple(
                NoteSection(
                    heading=section.heading.strip(),
                    body=section.body,
                    id=section_id,
                    subtopic=section.subtopic.strip(),
                    examples=tuple(
                        NoteExample(title=example.title.strip(), body=example.body)
                        for example in section.examples
                        if example.body.strip()
                    ),
                    diagram=section.diagram,
                    visual_html=section.visual_html,
                    visual_caption=section.visual_caption,
                    blocks=section.blocks,
                )
                for section, section_id in zip(kept_sections, stable_ids, strict=True)
            ),
            examples=tuple(
                NoteExample(title=example.title.strip(), body=example.body)
                for example in next_examples
                if example.title.strip()
            ),
        )
        self._notes.save_manual(note)
        return self._notes.get(topic_id) or note

    def update_question(
        self,
        question_id: str,
        *,
        prompt: str | None = None,
        options: Sequence[str] | None = None,
        answer: str | None = None,
        explanation: str | None = None,
        difficulty: int | None = None,
        flagged: bool | None = None,
        topic_id: str | Any | None = _UNSET,
        category: str | None = None,
        objective: str | None = None,
        objective_id: str | None = None,
        section: str | None = None,
        section_id: str | None = None,
        accepted_answers: Sequence[str] | None = None,
        grading: str | None = None,
        rubric: Sequence[str] | None = None,
        option_feedback: dict[str, str] | None = None,
    ) -> Question:
        """Patch one question's editable fields, validating MCQ answer invariants."""
        current = self._questions.get(question_id)
        next_prompt = current.prompt if prompt is None else prompt.strip()
        if not next_prompt:
            raise ValueError("question prompt must not be empty")
        next_options = tuple(current.options) if options is None else tuple(str(o) for o in options)
        next_answer = current.answer if answer is None else str(answer)
        next_explanation = current.explanation if explanation is None else explanation
        next_difficulty = current.difficulty if difficulty is None else int(difficulty)
        if not 1 <= next_difficulty <= 5:
            raise ValueError("difficulty must be between 1 and 5")
        if current.type is QuestionType.MCQ:
            if len(next_options) < 2:
                raise ValueError("MCQ questions need at least two options")
            if next_answer not in next_options:
                raise ValueError("MCQ answer must be one of the options")
        next_topic_id = current.topic_id if topic_id is _UNSET else topic_id
        if next_topic_id is not None:
            self._require_topic(current.course_id, str(next_topic_id))
        next_flagged = current.flagged if flagged is None else bool(flagged)
        next_category = current.category if category is None else str(category)
        next_objective = current.objective if objective is None else str(objective)
        next_objective_id = current.objective_id if objective_id is None else str(objective_id)
        next_section = current.section if section is None else str(section)
        next_section_id = current.section_id if section_id is None else str(section_id)
        next_accepted = (
            current.accepted_answers
            if accepted_answers is None
            else tuple(str(item) for item in accepted_answers if str(item).strip())
        )
        if grading is None:
            next_grading = current.grading
        else:
            normalized_grading = grading.strip().lower().replace("-", "_").replace(" ", "_")
            next_grading = (
                "rubric"
                if normalized_grading in {"rubric", "descriptive", "self_assess", "self_assessment"}
                else "exact"
            )
        next_rubric = (
            current.rubric
            if rubric is None
            else tuple(str(item) for item in rubric if str(item).strip())
        )
        next_feedback = (
            current.option_feedback
            if option_feedback is None
            else {
                str(key): str(value) for key, value in option_feedback.items() if str(key).strip()
            }
        )
        now = utcnow()
        self._db.execute(
            "UPDATE questions SET prompt = ?, options_json = ?, answer = ?,"
            " explanation = ?, difficulty = ?, flagged = ?, topic_id = ?,"
            " category = ?, objective = ?, objective_id = ?, section = ?,"
            " section_id = ?, accepted_answers_json = ?,"
            " grading = ?, rubric_json = ?, option_feedback_json = ?, edited_at = ?"
            " WHERE id = ?",
            (
                next_prompt,
                json.dumps(list(next_options)) if next_options else None,
                next_answer,
                next_explanation,
                next_difficulty,
                1 if next_flagged else 0,
                next_topic_id,
                next_category,
                next_objective,
                next_objective_id,
                next_section,
                next_section_id,
                json.dumps(list(next_accepted)) if next_accepted else None,
                next_grading,
                json.dumps(list(next_rubric)) if next_rubric else None,
                json.dumps(next_feedback) if next_feedback else None,
                now,
                question_id,
            ),
        )
        return self._questions.get(question_id)

    def delete_question(self, question_id: str) -> int:
        """Delete one question and its stats without deleting quiz sessions.

        Draft and submitted sessions are preserved and keep referencing the
        question id; immutable session snapshots keep historical results
        readable. Returns the count of active (unsubmitted) sessions that
        referenced the deleted question so the UI can warn the learner.

        Args:
            question_id: Question to delete.

        Returns:
            Number of active unsubmitted sessions referencing the question.

        Raises:
            LookupError: No such question.
        """
        self._questions.get(question_id)  # LookupError -> 404
        with self._db.transaction() as conn:
            # Unsubmitted = no submitted_at AND no legacy non-empty answers.
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM quiz_sessions WHERE submitted_at IS NULL"
                " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))"
                " AND EXISTS (SELECT 1 FROM json_each(quiz_sessions.question_ids_json)"
                " WHERE value = ?)",
                (question_id,),
            ).fetchone()
            affected = int(row["n"]) if row is not None else 0
            conn.execute("DELETE FROM questions WHERE id = ?", (question_id,))
        return affected

    def report_question(self, question_id: str, reason: str = "") -> dict[str, Any]:
        """Record a learner report for one question and flag it for review.

        Args:
            question_id: Question being reported.
            reason: Optional free-text reason (truncated to 500 characters).

        Returns:
            The stored report row as a dict (``id``, ``question_id``,
            ``course_id``, ``reason``, ``created_at``).

        Raises:
            LookupError: No such question.
        """
        question = self._questions.get(question_id)
        report_id = new_id("qr")
        created_at = utcnow()
        clean_reason = str(reason or "")[:500]
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO question_reports (id, question_id, course_id, reason, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (report_id, question_id, question.course_id, clean_reason, created_at),
            )
            conn.execute("UPDATE questions SET flagged = 1 WHERE id = ?", (question_id,))
        return {
            "id": report_id,
            "question_id": question_id,
            "course_id": question.course_id,
            "reason": clean_reason,
            "created_at": created_at,
        }

    def _snapshot_topic_content(self, topic_id: str) -> dict[str, Any]:
        """Capture raw note and question rows for the single previous version."""
        note_row = self._db.query_one("SELECT * FROM notes WHERE topic_id = ?", (topic_id,))
        question_rows = self._db.query(
            "SELECT * FROM questions WHERE topic_id = ? ORDER BY created_at, id", (topic_id,)
        )
        return {
            "note": dict(note_row) if note_row is not None else None,
            "questions": [dict(row) for row in question_rows],
        }

    def _save_previous_snapshot(self, course_id: str, topic_id: str) -> None:
        """Replace the stored previous version with the current topic content."""
        snapshot = self._snapshot_topic_content(topic_id)
        if snapshot["note"] is None and not snapshot["questions"]:
            self._db.execute("DELETE FROM topic_previous_versions WHERE topic_id = ?", (topic_id,))
            return
        self._db.execute(
            "INSERT INTO topic_previous_versions"
            " (topic_id, course_id, snapshot_json, saved_at) VALUES (?, ?, ?, ?)"
            " ON CONFLICT(topic_id) DO UPDATE SET"
            "  course_id = excluded.course_id,"
            "  snapshot_json = excluded.snapshot_json,"
            "  saved_at = excluded.saved_at",
            (topic_id, course_id, json.dumps(snapshot), utcnow()),
        )

    def previous_version_info(self, course_id: str, topic_id: str) -> dict[str, Any]:
        """Return whether one previous version is stored for a topic."""
        self._require_topic(course_id, topic_id)
        row = self._db.query_one(
            "SELECT saved_at FROM topic_previous_versions WHERE course_id = ? AND topic_id = ?",
            (course_id, topic_id),
        )
        return {
            "available": row is not None,
            "saved_at": row["saved_at"] if row is not None else None,
        }

    @staticmethod
    def _restore_snapshot_row(
        conn: sqlite3.Connection, table: str, row: dict[str, Any], *, ignore: bool
    ) -> None:
        """Insert a raw snapshot row using the current table column order."""
        columns = [str(info[1]) for info in conn.execute(f"PRAGMA table_info({table})")]
        present = [column for column in columns if column in row]
        if not present:
            return
        placeholders = ", ".join("?" for _ in present)
        verb = "INSERT OR IGNORE" if ignore else "INSERT OR REPLACE"
        conn.execute(
            f"{verb} INTO {table} ({', '.join(present)}) VALUES ({placeholders})",
            tuple(row[column] for column in present),
        )

    def restore_previous_version(
        self, course_id: str, topic_id: str
    ) -> tuple[Note | None, list[Question]]:
        """Swap the current topic content with the stored previous version.

        Exactly one previous version is kept: after the swap the old current
        content becomes the stored previous version so redo can toggle back.
        Raises ValueError when no previous version exists for the topic.
        """
        self._require_topic(course_id, topic_id)
        row = self._db.query_one(
            "SELECT snapshot_json FROM topic_previous_versions"
            " WHERE course_id = ? AND topic_id = ?",
            (course_id, topic_id),
        )
        if row is None:
            raise ValueError("no previous version stored for this topic")
        previous = json.loads(row["snapshot_json"])
        current = self._snapshot_topic_content(topic_id)
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM questions WHERE topic_id = ?", (topic_id,))
            conn.execute("DELETE FROM notes WHERE topic_id = ?", (topic_id,))
            previous_note = previous.get("note")
            if isinstance(previous_note, dict):
                self._restore_snapshot_row(conn, "notes", previous_note, ignore=False)
            for question_row in previous.get("questions", []):
                if isinstance(question_row, dict):
                    self._restore_snapshot_row(conn, "questions", question_row, ignore=True)
            if current["note"] is None and not current["questions"]:
                conn.execute("DELETE FROM topic_previous_versions WHERE topic_id = ?", (topic_id,))
            else:
                conn.execute(
                    "INSERT INTO topic_previous_versions"
                    " (topic_id, course_id, snapshot_json, saved_at) VALUES (?, ?, ?, ?)"
                    " ON CONFLICT(topic_id) DO UPDATE SET"
                    "  course_id = excluded.course_id,"
                    "  snapshot_json = excluded.snapshot_json,"
                    "  saved_at = excluded.saved_at",
                    (topic_id, course_id, json.dumps(current), utcnow()),
                )
        final_note = self._notes.get(topic_id)
        final_questions = [
            question
            for question in self._questions.list_for_course(course_id)
            if question.topic_id == topic_id
        ]
        return final_note, final_questions

    def replace_note_and_questions(
        self,
        course_id: str,
        topic_id: str,
        note: Note,
        questions: Sequence[Question],
    ) -> tuple[Note, list[Question]]:
        """Persist an accepted single-topic regeneration proposal.

        The current content is first snapshotted as the topic's single previous
        version so Redo can swap it back. Sessions are never deleted here:
        drafts and submitted results stay intact even though their old question
        ids may no longer resolve, so learner history and in-progress work are
        preserved.
        """
        from ...llm.prompts import PROMPT_VERSION

        self._require_topic(course_id, topic_id)
        self._save_previous_snapshot(course_id, topic_id)
        stored_note = Note(
            topic_id=topic_id,
            summary=note.summary,
            key_points=tuple(note.key_points),
            diagram=note.diagram,
            gaps=note.gaps,
            timestamps=note.timestamps,
            prompt_version=note.prompt_version or PROMPT_VERSION,
            sections=note.sections,
            examples=note.examples,
        )
        normalized: list[Question] = []
        for question in questions:
            normalized.append(
                Question(
                    id=question.id,
                    course_id=course_id,
                    topic_id=topic_id,
                    origin=question.origin,
                    type=question.type,
                    prompt=question.prompt,
                    options=tuple(question.options),
                    answer=question.answer,
                    explanation=question.explanation,
                    difficulty=question.difficulty,
                    source_ref=question.source_ref,
                    category=question.category,
                    objective=question.objective,
                    objective_id=question.objective_id,
                    section=question.section,
                    section_id=question.section_id,
                    accepted_answers=tuple(question.accepted_answers),
                    grading=question.grading,
                    rubric=tuple(question.rubric),
                    option_feedback=dict(question.option_feedback),
                )
            )
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM questions WHERE topic_id = ?", (topic_id,))
        self._notes.upsert(stored_note, overwrite_manual=True)
        if normalized:
            self._questions.add_many(normalized, stored_note.prompt_version or PROMPT_VERSION)
        final_note = self._notes.get(topic_id) or stored_note
        final_questions = [
            question
            for question in self._questions.list_for_course(course_id)
            if question.topic_id == topic_id
        ]
        return final_note, final_questions

    def list_questions_with_meta(self, course_id: str) -> list[Question]:
        """Questions for a course (convenience wrapper for routes/tests)."""
        return self._questions.list_for_course(course_id)
