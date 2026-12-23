"""Generated study-note persistence, one row per merged topic."""

from __future__ import annotations

import json
import sqlite3

from ...domain.models import Note, NoteExample, NoteSection
from ..db import Database
from .common import new_id, utcnow


class NotesRepository:
    """Generated notes, one row per merged topic."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def upsert(self, note: Note, *, overwrite_manual: bool = False) -> None:
        """Insert or regenerate notes for a topic (idempotent builds).

        Manually edited notes (``edited_at`` set) are preserved by default so
        incremental/rebuild runs never silently discard learner edits. Pass
        ``overwrite_manual=True`` when explicitly accepting regenerated content.
        """
        existing = self._db.query_one(
            "SELECT edited_at FROM notes WHERE topic_id = ?", (note.topic_id,)
        )
        if existing is not None and existing["edited_at"] and not overwrite_manual:
            return
        self._db.execute(
            "INSERT INTO notes (id, topic_id, summary, key_points_json, diagram_json,"
            " gaps_json, timestamps_json, sections_json, examples_json,"
            " prompt_version, created_at, edited_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)"
            " ON CONFLICT(topic_id) DO UPDATE SET"
            "  summary = excluded.summary,"
            "  key_points_json = excluded.key_points_json,"
            "  diagram_json = excluded.diagram_json,"
            "  gaps_json = excluded.gaps_json,"
            "  timestamps_json = excluded.timestamps_json,"
            "  sections_json = excluded.sections_json,"
            "  examples_json = excluded.examples_json,"
            "  prompt_version = excluded.prompt_version,"
            "  created_at = excluded.created_at,"
            "  edited_at = NULL",
            (
                new_id("note"),
                note.topic_id,
                note.summary,
                json.dumps(list(note.key_points)),
                json.dumps(note.diagram) if note.diagram else None,
                json.dumps(note.gaps),
                json.dumps(list(note.timestamps)),
                json.dumps(
                    [
                        {"heading": section.heading, "body": section.body}
                        for section in note.sections
                    ]
                ),
                json.dumps(
                    [{"title": example.title, "body": example.body} for example in note.examples]
                ),
                note.prompt_version,
                utcnow(),
            ),
        )

    def save_manual(self, note: Note) -> None:
        """Persist a learner-edited note and stamp ``edited_at``."""
        self.upsert(note, overwrite_manual=True)
        self._db.execute(
            "UPDATE notes SET edited_at = ? WHERE topic_id = ?",
            (utcnow(), note.topic_id),
        )

    def manual_topic_ids(self, course_id: str) -> set[str]:
        """Topics in a course whose notes were manually edited (``edited_at`` set)."""
        rows = self._db.query(
            "SELECT n.topic_id FROM notes n JOIN topics t ON t.id = n.topic_id"
            " WHERE t.course_id = ? AND n.edited_at IS NOT NULL",
            (course_id,),
        )
        return {str(row["topic_id"]) for row in rows}

    def get(self, topic_id: str) -> Note | None:
        """Notes for one topic, if generated."""
        row = self._db.query_one("SELECT * FROM notes WHERE topic_id = ?", (topic_id,))
        return self._note_from_row(row) if row else None

    def list_for_course(self, course_id: str) -> dict[str, Note]:
        """Notes keyed by topic id for a whole course."""
        rows = self._db.query(
            "SELECT n.* FROM notes n JOIN topics t ON t.id = n.topic_id WHERE t.course_id = ?",
            (course_id,),
        )
        return {row["topic_id"]: self._note_from_row(row) for row in rows}

    @staticmethod
    def _note_from_row(row: sqlite3.Row) -> Note:
        sections_raw = json.loads(row["sections_json"]) if row["sections_json"] else []
        examples_raw = json.loads(row["examples_json"]) if row["examples_json"] else []
        return Note(
            topic_id=row["topic_id"],
            summary=row["summary"],
            key_points=tuple(json.loads(row["key_points_json"])),
            diagram=json.loads(row["diagram_json"]) if row["diagram_json"] else None,
            gaps=json.loads(row["gaps_json"]) if row["gaps_json"] else {},
            timestamps=tuple(json.loads(row["timestamps_json"])),
            prompt_version=row["prompt_version"],
            sections=tuple(
                NoteSection(heading=str(item.get("heading", "")), body=str(item.get("body", "")))
                for item in sections_raw
                if isinstance(item, dict)
            ),
            examples=tuple(
                NoteExample(title=str(item.get("title", "")), body=str(item.get("body", "")))
                for item in examples_raw
                if isinstance(item, dict)
            ),
            edited_at=row["edited_at"],
        )
