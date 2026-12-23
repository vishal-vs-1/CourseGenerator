"""Safe FTS5 query construction and global cross-course search."""

from __future__ import annotations

import re
from collections.abc import Collection
from typing import Any

from ..db import Database

_FTS_TOKEN = re.compile(r"[\w+#]+", re.UNICODE)
_FTS_TYPES = ("course", "topic", "note", "question", "segment")


def sanitize_fts_query(query: str) -> str | None:
    """Turn arbitrary user input into a safe FTS5 MATCH expression.

    Quotes, hyphens, operators, and empty input cannot produce syntax errors:
    tokens are limited to word characters plus ``+``/``#`` and each token is
    wrapped as a quoted FTS phrase joined with AND. Returns None when no usable
    tokens remain.
    """
    tokens = [token for token in _FTS_TOKEN.findall(query) if token.strip("+#")]
    if not tokens:
        return None
    quoted: list[str] = []
    for token in tokens[:12]:
        clean = token.replace('"', "")
        if clean:
            quoted.append(f'"{clean}"')
    return " AND ".join(quoted) if quoted else None


class SearchRepository:
    """Query the trigger-maintained ``search_index`` FTS5 table."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def search(
        self,
        query: str,
        *,
        course_id: str | None = None,
        types: Collection[str] | None = None,
        limit: int = 25,
    ) -> list[dict[str, Any]]:
        """Search across indexed entities and return ranked snippet hits."""
        match = sanitize_fts_query(query)
        if match is None:
            return []
        clauses = ["search_index MATCH ?"]
        params: list[Any] = [match]
        if course_id:
            clauses.append("course_id = ?")
            params.append(course_id)
        allowed = [kind for kind in _FTS_TYPES if kind in set(types)] if types else list(_FTS_TYPES)
        if not allowed:
            return []
        placeholders = ",".join("?" for _ in allowed)
        clauses.append(f"entity_type IN ({placeholders})")
        params.extend(allowed)
        capped = max(1, min(100, int(limit)))
        params.append(capped)
        rows = self._db.query(
            "SELECT entity_type, entity_id, course_id, topic_id, title,"
            " snippet(search_index, -1, '<mark>', '</mark>', '…', 18) AS snippet,"
            " bm25(search_index) AS rank"
            " FROM search_index WHERE " + " AND ".join(clauses) + " ORDER BY rank LIMIT ?",
            tuple(params),
        )
        return [
            {
                "entity_type": str(row["entity_type"]),
                "entity_id": str(row["entity_id"]),
                "course_id": str(row["course_id"]),
                "topic_id": row["topic_id"],
                "title": str(row["title"] or ""),
                "snippet": str(row["snippet"] or ""),
                "rank": float(row["rank"]),
            }
            for row in rows
        ]

    def search_grouped(
        self,
        query: str,
        *,
        course_id: str | None = None,
        types: Collection[str] | None = None,
        limit: int = 25,
    ) -> dict[str, Any]:
        """Search and group hits for the command palette (courses/topics/questions/transcripts)."""
        hits = self.search(query, course_id=course_id, types=types, limit=limit)
        groups: dict[str, list[dict[str, Any]]] = {
            "courses": [],
            "topics": [],
            "questions": [],
            "transcripts": [],
        }
        for hit in hits:
            kind = hit["entity_type"]
            if kind == "course":
                groups["courses"].append(hit)
            elif kind in {"topic", "note"}:
                groups["topics"].append(hit)
            elif kind == "question":
                groups["questions"].append(hit)
            else:
                groups["transcripts"].append(hit)
        return {"query": query, "groups": groups, "results": hits}

    def rebuild(self) -> int:
        """Rebuild the index and rowid lookup from current tables atomically."""
        with self._db.transaction() as conn:
            conn.execute("DELETE FROM search_index")
            conn.execute("DELETE FROM search_index_lookup")
            conn.execute(
                "INSERT INTO search_index"
                " (entity_type, entity_id, course_id, topic_id, title, body)"
                " SELECT 'course', id, id, NULL, title, '' FROM courses"
            )
            conn.execute(
                "INSERT INTO search_index"
                " (entity_type, entity_id, course_id, topic_id, title, body)"
                " SELECT 'topic', id, course_id, id, title, COALESCE(summary, '') FROM topics"
            )
            conn.execute(
                "INSERT INTO search_index"
                " (entity_type, entity_id, course_id, topic_id, title, body)"
                " SELECT 'note', n.id, t.course_id, n.topic_id, t.title,"
                " COALESCE(n.summary, '') || ' ' || COALESCE(n.key_points_json, '') || ' ' ||"
                " COALESCE(n.sections_json, '') || ' ' || COALESCE(n.examples_json, '')"
                " FROM notes n JOIN topics t ON t.id = n.topic_id"
            )
            conn.execute(
                "INSERT INTO search_index"
                " (entity_type, entity_id, course_id, topic_id, title, body)"
                " SELECT 'question', id, course_id, topic_id, prompt,"
                " COALESCE(options_json, '') || ' ' || COALESCE(answer, '') || ' ' ||"
                " COALESCE(explanation, '') FROM questions"
            )
            conn.execute(
                "INSERT INTO search_index"
                " (entity_type, entity_id, course_id, topic_id, title, body)"
                " SELECT 'segment', g.id, s.course_id, NULL, '', g.text"
                " FROM segments g JOIN sources s ON s.id = g.source_id"
                " WHERE g.kind IN ('transcript', 'ocr', 'pdf_text', 'text')"
            )
            conn.execute(
                "INSERT OR REPLACE INTO search_index_lookup (doc_rowid, entity_type, entity_id)"
                " SELECT rowid, entity_type, entity_id FROM search_index"
            )
            row = conn.execute("SELECT COUNT(*) AS n FROM search_index").fetchone()
        return int(row["n"]) if row else 0
