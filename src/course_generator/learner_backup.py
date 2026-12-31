"""Backup and restore of what the learner added to a course.

Responsibilities:
- Collect highlights, sticky notes, personal notes, completions, topic views,
  custom flashcards, flashcard ratings, manual-edit marks, answer state, saved
  playlists, and library settings for one course.
- Write them back under the new topic/question ids created by an import.

Boundaries:
- The course content itself (sources, topics, notes, questions, sessions) stays
  in ``exporter.py``, which calls this module.
- Ask chats are not part of the backup.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Mapping, Sequence
from typing import Any

from .storage.db import Database
from .storage.repositories import new_id, utcnow


def _rows(db: Database, sql: str, params: Sequence[Any]) -> list[dict[str, Any]]:
    """Run a query and return plain dictionaries."""
    return [dict(row) for row in db.query(sql, tuple(params))]


def dump_learner_data(db: Database, course_id: str) -> dict[str, Any]:
    """Collect everything the learner added to one course.

    Args:
        db: Open database.
        course_id: Course to read.

    Returns:
        JSON-serializable dict stored under the backup's ``learner`` key.
    """
    one = (course_id,)
    library = _rows(
        db, "SELECT favorite, pinned, folder, cover_color FROM courses WHERE id = ?", one
    )
    return {
        "library": library[0] if library else {},
        "highlights": _rows(
            db,
            "SELECT topic_id, section_index, quote, color, created_at"
            " FROM highlights WHERE course_id = ? ORDER BY created_at, rowid",
            one,
        ),
        "sticky_notes": _rows(
            db,
            "SELECT topic_id, section_index, quote, note_text, created_at, updated_at"
            " FROM sticky_notes WHERE course_id = ? ORDER BY created_at, rowid",
            one,
        ),
        "personal_notes": _rows(
            db,
            "SELECT p.topic_id, p.content, p.updated_at FROM topic_personal_notes p"
            " JOIN topics t ON t.id = p.topic_id WHERE t.course_id = ?",
            one,
        ),
        "completions": _rows(
            db,
            "SELECT c.topic_id, c.completed_at FROM topic_completions c"
            " JOIN topics t ON t.id = c.topic_id WHERE t.course_id = ?",
            one,
        ),
        "views": _rows(
            db,
            "SELECT v.topic_id, v.viewed_at, v.last_viewed_at FROM topic_views v"
            " JOIN topics t ON t.id = v.topic_id WHERE t.course_id = ?",
            one,
        ),
        "edited_notes": _rows(
            db,
            "SELECT n.topic_id, n.edited_at FROM notes n JOIN topics t ON t.id = n.topic_id"
            " WHERE t.course_id = ? AND n.edited_at IS NOT NULL",
            one,
        ),
        "question_marks": _rows(
            db,
            "SELECT q.id AS question_id, q.flagged, q.edited_at, s.last_correct"
            " FROM questions q LEFT JOIN question_stats s ON s.question_id = q.id"
            " WHERE q.course_id = ? AND (q.flagged = 1 OR q.edited_at IS NOT NULL"
            " OR s.last_correct IS NOT NULL)",
            one,
        ),
        "custom_flashcards": _rows(
            db,
            "SELECT id, topic_id, front, back, created_at FROM custom_flashcards"
            " WHERE course_id = ? ORDER BY created_at, rowid",
            one,
        ),
        "flashcard_ratings": _rows(
            db,
            "SELECT card_id, ease_factor, interval_days, repetitions, next_review_at,"
            " last_rating, updated_at FROM flashcard_stats WHERE course_id = ?",
            one,
        ),
        "playlists": _rows(
            db, "SELECT url, title FROM source_playlists WHERE course_id = ? ORDER BY rowid", one
        ),
    }


def _items(raw: Mapping[str, Any], key: str) -> list[dict[str, Any]]:
    """Return the list stored under ``key``, ignoring malformed entries."""
    value = raw.get(key)
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _map_card_id(card_id: str, maps: Mapping[str, Mapping[str, str]]) -> str | None:
    """Translate ``note:<topic>:...``, ``question:<id>`` or ``custom:<id>``."""
    kind, _, rest = card_id.partition(":")
    old_id, separator, tail = rest.partition(":")
    mapped = maps.get(kind, {}).get(old_id)
    return f"{kind}:{mapped}{separator}{tail}" if mapped else None


def import_learner_data(
    db: Database,
    course_id: str,
    raw: Any,
    topic_map: Mapping[str, str],
    question_map: Mapping[str, str],
) -> None:
    """Restore learner data for a freshly imported course in one transaction.

    Args:
        db: Open database.
        course_id: New course id.
        raw: Value of the backup's ``learner`` key; None in older backups.
        topic_map: Old topic id to new topic id.
        question_map: Old question id to new question id.

    Raises:
        ValueError: ``raw`` is present but not an object.
    """
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise ValueError("course file learner section must be an object")
    with db.transaction() as conn:
        _import_topic_data(conn, course_id, raw, topic_map)
        _import_question_marks(conn, raw, question_map)
        _import_flashcards(conn, course_id, raw, topic_map, question_map)
        library = raw.get("library")
        if isinstance(library, dict):
            conn.execute(
                "UPDATE courses SET favorite = ?, pinned = ?, folder = ?, cover_color = ?"
                " WHERE id = ?",
                (
                    int(bool(library.get("favorite"))),
                    int(bool(library.get("pinned"))),
                    library.get("folder"),
                    library.get("cover_color"),
                    course_id,
                ),
            )
        for item in _items(raw, "playlists"):
            if item.get("url"):
                conn.execute(
                    "INSERT OR IGNORE INTO source_playlists"
                    " (id, course_id, url, title, last_checked_at, created_at)"
                    " VALUES (?, ?, ?, ?, NULL, ?)",
                    (
                        new_id("pl"),
                        course_id,
                        str(item["url"]),
                        str(item.get("title") or ""),
                        utcnow(),
                    ),
                )


def _import_topic_data(
    conn: sqlite3.Connection,
    course_id: str,
    raw: Mapping[str, Any],
    topic_map: Mapping[str, str],
) -> None:
    """Restore everything attached to a topic; unknown topics are skipped."""
    for item in _items(raw, "highlights"):
        topic_id = topic_map.get(str(item.get("topic_id")))
        if topic_id and item.get("quote"):
            created_at = str(item.get("created_at") or utcnow())
            conn.execute(
                "INSERT INTO highlights (id, course_id, topic_id, section_index, quote,"
                " color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    new_id("hl"),
                    course_id,
                    topic_id,
                    int(item.get("section_index") or 0),
                    str(item["quote"]),
                    str(item.get("color") or "yellow"),
                    created_at,
                ),
            )
            # Older backups stored note text on highlights; restore it as a
            # separate sticky note so legacy backups keep their annotations.
            legacy_note = str(item.get("note_text") or "").strip()
            if legacy_note:
                conn.execute(
                    "INSERT INTO sticky_notes (id, course_id, topic_id, section_index,"
                    " quote, note_text, created_at, updated_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        new_id("sn"),
                        course_id,
                        topic_id,
                        int(item.get("section_index") or 0),
                        str(item["quote"]),
                        legacy_note,
                        created_at,
                        created_at,
                    ),
                )
    for item in _items(raw, "sticky_notes"):
        topic_id = topic_map.get(str(item.get("topic_id")))
        note_text = str(item.get("note_text") or "").strip()
        if topic_id and item.get("quote") and note_text:
            created_at = str(item.get("created_at") or utcnow())
            conn.execute(
                "INSERT INTO sticky_notes (id, course_id, topic_id, section_index,"
                " quote, note_text, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    new_id("sn"),
                    course_id,
                    topic_id,
                    int(item.get("section_index") or 0),
                    str(item["quote"]),
                    note_text,
                    created_at,
                    str(item.get("updated_at") or created_at),
                ),
            )
    # (backup key, SQL, value column) for the one-row-per-topic tables.
    single_rows = (
        (
            "completions",
            "INSERT OR REPLACE INTO topic_completions (completed_at, topic_id) VALUES (?, ?)",
            "completed_at",
        ),
        ("edited_notes", "UPDATE notes SET edited_at = ? WHERE topic_id = ?", "edited_at"),
    )
    for key, sql, column in single_rows:
        for item in _items(raw, key):
            topic_id = topic_map.get(str(item.get("topic_id")))
            if topic_id:
                conn.execute(sql, (str(item.get(column) or utcnow()), topic_id))
    for item in _items(raw, "views"):
        topic_id = topic_map.get(str(item.get("topic_id")))
        if topic_id:
            viewed_at = str(item.get("viewed_at") or utcnow())
            last_viewed_at = str(item.get("last_viewed_at") or viewed_at)
            conn.execute(
                "INSERT OR REPLACE INTO topic_views (topic_id, viewed_at, last_viewed_at)"
                " VALUES (?, ?, ?)",
                (topic_id, viewed_at, last_viewed_at),
            )
    for item in _items(raw, "personal_notes"):
        topic_id = topic_map.get(str(item.get("topic_id")))
        if topic_id:
            conn.execute(
                "INSERT OR REPLACE INTO topic_personal_notes (topic_id, content, updated_at)"
                " VALUES (?, ?, ?)",
                (
                    topic_id,
                    str(item.get("content") or ""),
                    str(item.get("updated_at") or utcnow()),
                ),
            )


def _import_question_marks(
    conn: sqlite3.Connection, raw: Mapping[str, Any], question_map: Mapping[str, str]
) -> None:
    """Restore flagged/edited marks and the latest answer result."""
    for item in _items(raw, "question_marks"):
        question_id = question_map.get(str(item.get("question_id")))
        if not question_id:
            continue
        conn.execute(
            "UPDATE questions SET flagged = ?, edited_at = ? WHERE id = ?",
            (int(bool(item.get("flagged"))), item.get("edited_at"), question_id),
        )
        if item.get("last_correct") is not None:
            conn.execute(
                "UPDATE question_stats SET last_correct = ? WHERE question_id = ?",
                (int(bool(item["last_correct"])), question_id),
            )


def _import_flashcards(
    conn: sqlite3.Connection,
    course_id: str,
    raw: Mapping[str, Any],
    topic_map: Mapping[str, str],
    question_map: Mapping[str, str],
) -> None:
    """Restore custom cards first, then ratings that point at mapped cards."""
    custom_map: dict[str, str] = {}
    for item in _items(raw, "custom_flashcards"):
        if not item.get("front"):
            continue
        card_id = new_id("cf")
        custom_map[str(item.get("id"))] = card_id
        conn.execute(
            "INSERT INTO custom_flashcards (id, course_id, topic_id, front, back, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                card_id,
                course_id,
                topic_map.get(str(item.get("topic_id"))),
                str(item["front"]),
                str(item.get("back") or ""),
                str(item.get("created_at") or utcnow()),
            ),
        )
    maps = {"note": topic_map, "question": question_map, "custom": custom_map}
    for item in _items(raw, "flashcard_ratings"):
        mapped = _map_card_id(str(item.get("card_id") or ""), maps)
        if mapped is None:
            continue
        conn.execute(
            "INSERT OR REPLACE INTO flashcard_stats (card_id, course_id, ease_factor,"
            " interval_days, repetitions, next_review_at, last_rating, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                mapped,
                course_id,
                float(item.get("ease_factor") or 2.5),
                float(item.get("interval_days") or 0),
                int(item.get("repetitions") or 0),
                item.get("next_review_at"),
                item.get("last_rating"),
                str(item.get("updated_at") or utcnow()),
            ),
        )
