"""Frozen quiz session, answer, draft, and option-order persistence."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from ...domain.models import QuizSession
from ..db import Database
from .common import new_id, utcnow


class SessionRepository:
    """Frozen quiz sessions: composition, seed, and option permutations."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def create(
        self,
        scope_json: str,
        seed: int,
        question_ids: Sequence[str],
        option_orders: dict[str, list[int]],
    ) -> QuizSession:
        """Persist a session so it can be replayed exactly from its seed."""
        session = QuizSession(
            id=new_id("sess"),
            seed=seed,
            question_ids=tuple(question_ids),
            option_orders=option_orders,
        )
        self._db.execute(
            "INSERT INTO quiz_sessions"
            " (id, scope_json, seed, question_ids_json, option_orders_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (
                session.id,
                scope_json,
                session.seed,
                json.dumps(list(session.question_ids)),
                json.dumps(session.option_orders),
                utcnow(),
            ),
        )
        return session

    def recent_question_ids(self, limit: int) -> set[str]:
        """Question ids used by the most recent sessions (newest first).

        Sessions carry no course column, so recency is global; callers
        intersect with their pool, which scopes the exclusion to the course.
        """
        if limit < 1:
            return set()
        rows = self._db.query(
            "SELECT question_ids_json FROM quiz_sessions ORDER BY created_at DESC LIMIT ?",
            (limit,),
        )
        seen: set[str] = set()
        for row in rows:
            seen.update(str(item) for item in json.loads(row["question_ids_json"]))
        return seen

    def get(self, session_id: str) -> QuizSession:
        """Fetch a session or raise LookupError."""
        row = self._db.query_one("SELECT * FROM quiz_sessions WHERE id = ?", (session_id,))
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return QuizSession(
            id=row["id"],
            seed=int(row["seed"]),
            question_ids=tuple(json.loads(row["question_ids_json"])),
            option_orders=json.loads(row["option_orders_json"]),
        )

    def save_answers(self, session_id: str, answers: dict[str, str]) -> None:
        """Persist submitted answers so results survive refresh/revisit.

        Also clears any saved draft and marks the session submitted.

        Raises:
            LookupError: No such session.
        """
        cursor = self._db.execute(
            "UPDATE quiz_sessions SET answers_json = ?, draft_answers_json = '{}',"
            " submitted_at = ? WHERE id = ?",
            (json.dumps(answers), utcnow(), session_id),
        )
        if cursor.rowcount == 0:
            raise LookupError(f"session not found: {session_id}")

    @staticmethod
    def _parse_answers(raw: str | None) -> dict[str, str]:
        """Parse one answers JSON column safely."""
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        if not isinstance(parsed, dict):
            return {}
        return {str(k): str(v) for k, v in parsed.items()}

    def get_answers(self, session_id: str) -> dict[str, str]:
        """Stored submitted answers for a session ({} when never submitted).

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT answers_json FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_answers(row["answers_json"])

    def save_draft(self, session_id: str, answers: dict[str, str]) -> None:
        """Persist in-progress answers for resume (ignored after submission).

        Legacy submitted rows have non-empty ``answers_json`` with a NULL
        ``submitted_at``; treat those as submitted too so drafts can never
        overwrite submitted answers.
        """
        cursor = self._db.execute(
            "UPDATE quiz_sessions SET draft_answers_json = ?"
            " WHERE id = ? AND submitted_at IS NULL"
            " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))",
            (json.dumps(answers), session_id),
        )
        if cursor.rowcount == 0:
            row = self._db.query_one("SELECT id FROM quiz_sessions WHERE id = ?", (session_id,))
            if row is None:
                raise LookupError(f"session not found: {session_id}")

    def get_draft(self, session_id: str) -> dict[str, str]:
        """Persisted in-progress answers for a session."""
        row = self._db.query_one(
            "SELECT draft_answers_json FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_answers(row["draft_answers_json"])

    def is_submitted(self, session_id: str) -> bool:
        """True once answers have been submitted (legacy rows included)."""
        row = self._db.query_one(
            "SELECT submitted_at, answers_json FROM quiz_sessions WHERE id = ?",
            (session_id,),
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return bool(row["submitted_at"]) or bool(self._parse_answers(row["answers_json"]))

    def list_for_course(self, course_id: str) -> list[dict[str, Any]]:
        """All sessions scoped to a course, newest first, with draft/submission state."""
        rows = self._db.query(
            "SELECT * FROM quiz_sessions"
            " WHERE json_extract(scope_json, '$.course_id') = ?"
            " ORDER BY created_at DESC, rowid DESC",
            (course_id,),
        )
        result: list[dict[str, Any]] = []
        for row in rows:
            try:
                scope = json.loads(row["scope_json"] or "{}")
            except ValueError:
                scope = {}
            try:
                qids = [str(qid) for qid in json.loads(row["question_ids_json"] or "[]")]
            except ValueError:
                qids = []
            try:
                orders = json.loads(row["option_orders_json"] or "{}")
            except ValueError:
                orders = {}
            answers = self._parse_answers(row["answers_json"])
            draft = self._parse_answers(row["draft_answers_json"])
            result.append(
                {
                    "id": row["id"],
                    "scope": scope if isinstance(scope, dict) else {},
                    "seed": int(row["seed"]),
                    "question_ids": qids,
                    "option_orders": orders if isinstance(orders, dict) else {},
                    "answers": answers,
                    "draft_answers": draft,
                    "submitted": bool(row["submitted_at"]) or bool(answers),
                    "submitted_at": row["submitted_at"],
                    "created_at": row["created_at"],
                }
            )
        return result
