"""Hybrid retrieval of real course segments for grounded "Ask this course"."""

from __future__ import annotations

from typing import Any

from ..storage.db import Database
from ..storage.repos.search import SearchRepository
from ..storage.repositories import TopicRepository

_SEARCHABLE_KINDS = ("transcript", "ocr", "pdf_text", "text")


def _format_ts(seconds: float) -> str:
    """Format seconds as m:ss or h:mm:ss."""
    total = max(0, int(seconds))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def _chunk_from_row(row: Any) -> dict[str, Any]:
    """Build one citation-ready context chunk from a joined segment/source row."""
    source_id = str(row["source_id"])
    title = str(row["title"] or source_id)
    start_s = row["start_s"]
    page_start = row["page_start"]
    if start_s is not None:
        locator = _format_ts(float(start_s))
        ts: str | None = locator
        page: int | None = None
    elif page_start is not None:
        page = int(page_start)
        locator = f"page {page}"
        ts = None
    else:
        locator = "segment"
        ts = None
        page = None
    return {
        "segment_id": str(row["id"]),
        "source_id": source_id,
        "title": title,
        "kind": str(row["kind"]),
        "ts": ts,
        "page": page,
        "locator": locator,
        "text": str(row["text"]),
    }


def retrieve_course_segments(
    db: Database,
    course_id: str,
    query: str,
    *,
    topic_id: str | None = None,
    limit: int = 6,
) -> list[dict[str, Any]]:
    """Retrieve ranked course segments matching a question/query.

    Uses the FTS5 index first (scoped to the course) and falls back to
    substring term matching when FTS returns too few hits. Results only include
    segments belonging to existing sources (deleted sources degrade cleanly).

    Args:
        db: Open database.
        course_id: Course scope.
        query: Natural-language question/query.
        topic_id: Optional topic scope restricting sources to that topic.
        limit: Maximum chunks returned.

    Returns:
        Context chunks with segment/source ids, locator, title, and text.
    """
    clean = query.strip()
    if not clean:
        return []
    allowed_sources: set[str] | None = None
    if topic_id:
        topic = next(
            (t for t in TopicRepository(db).course_topics(course_id) if t.id == topic_id),
            None,
        )
        if topic is None:
            return []
        allowed_sources = set(topic.source_ids)
        if not allowed_sources:
            return []

    chunks: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add_rows(rows: list[Any]) -> None:
        for row in rows:
            seg_id = str(row["id"])
            if seg_id in seen:
                continue
            if allowed_sources is not None and str(row["source_id"]) not in allowed_sources:
                continue
            seen.add(seg_id)
            chunks.append(_chunk_from_row(row))
            if len(chunks) >= limit:
                return

    hits = SearchRepository(db).search(
        clean, course_id=course_id, types={"segment"}, limit=max(limit * 4, 20)
    )
    ids = [hit["entity_id"] for hit in hits]
    if ids:
        placeholders = ",".join("?" for _ in ids)
        rows = db.query(
            "SELECT g.id, g.source_id, g.kind, g.text, g.start_s, g.page_start,"
            " s.title FROM segments g JOIN sources s ON s.id = g.source_id"
            f" WHERE g.id IN ({placeholders}) AND s.course_id = ?",
            (*ids, course_id),
        )
        by_id = {str(row["id"]): row for row in rows}
        add_rows([by_id[segment_id] for segment_id in ids if segment_id in by_id])

    if len(chunks) < limit:
        terms = [token for token in clean.split() if len(token) >= 3][:4]
        if terms:
            like_clauses = " OR ".join("g.text LIKE ?" for _ in terms)
            kinds = ",".join("?" for _ in _SEARCHABLE_KINDS)
            params: list[Any] = [f"%{term}%" for term in terms]
            params.append(course_id)
            params.extend(_SEARCHABLE_KINDS)
            rows = db.query(
                "SELECT g.id, g.source_id, g.kind, g.text, g.start_s, g.page_start,"
                " s.title FROM segments g JOIN sources s ON s.id = g.source_id"
                f" WHERE ({like_clauses}) AND s.course_id = ? AND g.kind IN ({kinds})"
                " ORDER BY g.rowid LIMIT ?",
                (*params, max(limit * 3, 12)),
            )
            add_rows(rows)
    return chunks[:limit]
