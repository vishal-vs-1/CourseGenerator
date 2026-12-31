"""Generated study-note persistence, one row per merged topic."""

from __future__ import annotations

import json
import sqlite3

from ...domain.models import Note, NoteExample, NoteSection
from ...domain.note_blocks import block_from_dict, block_to_dict
from ..db import Database
from .common import new_id, utcnow


def _section_to_dict(section: NoteSection) -> dict[str, object]:
    """Serialize a section, adding new fields only when present.

    Conditional keys keep legacy rows byte-compatible while persisting ordered
    blocks and the legacy per-subtopic fields for older readers.
    """
    payload: dict[str, object] = {"heading": section.heading, "body": section.body}
    if section.id:
        payload["id"] = section.id
    if section.blocks:
        payload["blocks"] = [block_to_dict(block) for block in section.blocks]
    if section.subtopic:
        payload["subtopic"] = section.subtopic
    if section.examples:
        payload["examples"] = [
            {"title": example.title, "body": example.body} for example in section.examples
        ]
    if section.diagram:
        payload["diagram"] = section.diagram
    if section.visual_html:
        payload["visual_html"] = section.visual_html
    if section.visual_caption:
        payload["visual_caption"] = section.visual_caption
    return payload


def _section_from_dict(item: dict[str, object]) -> NoteSection:
    """Deserialize one section dict, defaulting absent new fields safely."""
    raw_examples = item.get("examples")
    examples = tuple(
        NoteExample(title=str(example.get("title", "")), body=str(example.get("body", "")))
        for example in (raw_examples if isinstance(raw_examples, list) else [])
        if isinstance(example, dict)
    )
    raw_diagram = item.get("diagram")
    diagram = raw_diagram if isinstance(raw_diagram, dict) else None
    raw_blocks = item.get("blocks")
    blocks = tuple(
        block_from_dict(entry)
        for entry in (raw_blocks if isinstance(raw_blocks, list) else [])
        if isinstance(entry, dict)
    )
    return NoteSection(
        heading=str(item.get("heading", "")),
        body=str(item.get("body", "")),
        id=str(item.get("id", "")),
        subtopic=str(item.get("subtopic", "")),
        examples=examples,
        diagram=diagram,
        visual_html=str(item.get("visual_html", "")),
        visual_caption=str(item.get("visual_caption", "")),
        blocks=blocks,
    )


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
                json.dumps([_section_to_dict(section) for section in note.sections]),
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

    def delete(self, topic_id: str) -> bool:
        """Remove the stored note for one topic.

        Used by review rollback paths that discard a note they just built.

        Args:
            topic_id: Topic whose note row should be removed.

        Returns:
            True when a note row was removed, False when none existed.
        """
        cursor = self._db.execute("DELETE FROM notes WHERE topic_id = ?", (topic_id,))
        return bool(cursor.rowcount)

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
                _section_from_dict(item) for item in sections_raw if isinstance(item, dict)
            ),
            examples=tuple(
                NoteExample(title=str(item.get("title", "")), body=str(item.get("body", "")))
                for item in examples_raw
                if isinstance(item, dict)
            ),
            edited_at=row["edited_at"],
        )
