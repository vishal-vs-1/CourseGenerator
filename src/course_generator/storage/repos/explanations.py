"""Generated answer-explanation cache persistence."""

from __future__ import annotations

from ..db import Database
from .common import utcnow


class ExplanationRepository:
    """Cache of generated explanations keyed by question, style, and answer."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def get(
        self, question_id: str, style: str, answer_hash: str, prompt_version: str
    ) -> str | None:
        """Return a cached explanation or None."""
        row = self._db.query_one(
            "SELECT text FROM explanations WHERE question_id = ? AND style = ?"
            " AND answer_hash = ? AND prompt_version = ?",
            (question_id, style, answer_hash, prompt_version),
        )
        return row["text"] if row else None

    def put(
        self,
        question_id: str,
        style: str,
        answer_hash: str,
        prompt_version: str,
        text: str,
    ) -> None:
        """Store an explanation; identical keys are replaced."""
        self._db.execute(
            "INSERT OR REPLACE INTO explanations"
            " (question_id, style, answer_hash, prompt_version, text, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (question_id, style, answer_hash, prompt_version, text, utcnow()),
        )
