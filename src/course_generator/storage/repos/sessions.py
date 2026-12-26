"""Frozen quiz session, answer, draft, navigator-state, and result-snapshot persistence.

Also owns immutable question snapshots captured at session creation and
server-side timer/interaction enforcement used by session draft and submit
routes.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, Literal

from ...domain.models import QuizSession
from ..db import Database
from .common import new_id, utcnow


def is_timer_expired(expires_at: str | None, *, now: datetime | None = None) -> bool:
    """Return True when a stored ISO-8601 timer deadline has been reached.

    Args:
        expires_at: Stored ``timer_expires_at`` value (or None for untimed).
        now: Optional clock override for deterministic tests; defaults to UTC now.

    Returns:
        True when ``now`` is at or after the deadline; False for missing or
        unparseable deadlines so malformed legacy data never locks a session.
    """
    if not expires_at:
        return False
    try:
        deadline = datetime.fromisoformat(expires_at)
    except ValueError:
        return False
    if deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=UTC)
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    return current >= deadline


class SessionRepository:
    """Frozen quiz sessions: composition, seed, option permutations, snapshots."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def create(
        self,
        scope_json: str,
        seed: int,
        question_ids: Sequence[str],
        option_orders: dict[str, list[int]],
        *,
        scope_kind: str | None = None,
        scope_label: str | None = None,
        question_bank_size: int | None = None,
        timer_expires_at: str | None = None,
        question_snapshots: dict[str, dict[str, Any]] | None = None,
        created_at: str | None = None,
        last_interacted_at: str | None = None,
    ) -> QuizSession:
        """Persist a session so it can be replayed exactly from its seed.

        ``scope_kind``/``scope_label``/``question_bank_size`` freeze the
        original classification at creation time so later question-bank edits
        cannot reclassify history. ``timer_expires_at`` stores a server-side
        deadline for timed sessions. ``question_snapshots`` freezes each picked
        question's canonical JSON so later edits/deletions never change an
        active or submitted session. ``created_at``/``last_interacted_at`` let
        backup import restore original timestamps exactly.
        """
        session = QuizSession(
            id=new_id("sess"),
            seed=seed,
            question_ids=tuple(question_ids),
            option_orders=option_orders,
        )
        self._db.execute(
            "INSERT INTO quiz_sessions"
            " (id, scope_json, seed, question_ids_json, option_orders_json, created_at,"
            "  scope_kind, scope_label, question_bank_size, timer_expires_at,"
            "  question_snapshots_json, last_interacted_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                session.id,
                scope_json,
                session.seed,
                json.dumps(list(session.question_ids)),
                json.dumps(session.option_orders),
                created_at or utcnow(),
                scope_kind,
                scope_label,
                question_bank_size,
                timer_expires_at,
                json.dumps(question_snapshots) if question_snapshots is not None else None,
                last_interacted_at,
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

    @staticmethod
    def _parse_question_snapshots(raw: str | None) -> dict[str, dict[str, Any]]:
        """Parse a stored question-snapshots JSON map defensively."""
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        if not isinstance(parsed, dict):
            return {}
        result: dict[str, dict[str, Any]] = {}
        for key, value in parsed.items():
            if isinstance(value, dict):
                result[str(key)] = dict(value)
        return result

    def get_question_snapshots(self, session_id: str) -> dict[str, dict[str, Any]]:
        """Frozen question payloads captured when a session was created.

        Args:
            session_id: Session to inspect.

        Returns:
            Mapping question id -> canonical question JSON. Legacy rows written
            before migration 028 return an empty mapping so callers fall back to
            the live question bank.

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT question_snapshots_json FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_question_snapshots(row["question_snapshots_json"])

    def claim_submission(
        self,
        conn: sqlite3.Connection,
        session_id: str,
        now: str | None = None,
    ) -> bool:
        """Atomically claim the first-submit right inside an open transaction.

        Legacy submitted rows (non-empty ``answers_json`` without
        ``submitted_at``) are treated as already claimed, matching
        :meth:`is_submitted`. The conditional UPDATE is the transactional lock:
        only one caller can flip an unsubmitted row to submitted, and the row
        stays uncommitted until the whole grade/stats/save transaction commits.

        Args:
            conn: Connection from ``Database.transaction()``.
            session_id: Session being submitted.
            now: Optional submission timestamp override.

        Returns:
            True when this transaction owns the submission; False when the row
            is already submitted (or missing).
        """
        cursor = conn.execute(
            "UPDATE quiz_sessions SET submitted_at = ?, last_interacted_at = ?"
            " WHERE id = ? AND submitted_at IS NULL"
            " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))",
            (now or utcnow(), now or utcnow(), session_id),
        )
        return bool(cursor.rowcount)

    def finalize_submission(
        self,
        conn: sqlite3.Connection,
        session_id: str,
        answers: dict[str, str],
        results: list[dict[str, Any]],
        newly_mastered_topic_ids: Sequence[str],
        now: str | None = None,
    ) -> None:
        """Persist frozen answers/results inside the submit transaction.

        Args:
            conn: Connection from ``Database.transaction()``.
            session_id: Session being completed.
            answers: Final graded answers (draft answers for expired timers).
            results: Frozen graded result snapshot using snapshot payloads.
            newly_mastered_topic_ids: Mastery-transition ids for this submit.
            now: Optional submission timestamp override.
        """
        stamp = now or utcnow()
        conn.execute(
            "UPDATE quiz_sessions SET answers_json = ?, results_json = ?,"
            " draft_answers_json = '{}', submitted_at = ?, last_interacted_at = ?,"
            " newly_mastered_topic_ids_json = ? WHERE id = ?",
            (
                json.dumps(answers),
                json.dumps(results),
                stamp,
                stamp,
                json.dumps([str(topic_id) for topic_id in newly_mastered_topic_ids]),
                session_id,
            ),
        )

    def save_answers(
        self,
        session_id: str,
        answers: dict[str, str],
        results: list[dict[str, Any]] | None = None,
        *,
        newly_mastered_topic_ids: Sequence[str] | None = None,
        submitted_at: str | None = None,
        last_interacted_at: str | None = None,
    ) -> None:
        """Persist submitted answers so results survive refresh/revisit.

        When ``results`` is given, an immutable snapshot of the graded
        questions (serialized question dicts plus chosen/correct) is stored
        alongside the answers so later question edits or deletions cannot
        rewrite historical results. ``newly_mastered_topic_ids`` stores the
        first-submit mastery celebration payload (None preserves existing).
        Also clears any saved draft, marks the session submitted, and updates
        ``last_interacted_at`` (both timestamps default to now; backup import
        may pass original values).

        Args:
            session_id: Session being submitted.
            answers: Question id -> chosen answer text.
            results: Optional frozen grading snapshot; None leaves any stored
                snapshot untouched (legacy rows without snapshots).
            newly_mastered_topic_ids: Optional topic ids that transitioned to
                full mastery on this submit; None preserves the stored value.
            submitted_at: Optional original submission timestamp for imports.
            last_interacted_at: Optional original interaction timestamp.

        Raises:
            LookupError: No such session.
        """
        stamp = submitted_at or utcnow()
        interacted = last_interacted_at or stamp
        encoded_newly = (
            json.dumps([str(topic_id) for topic_id in newly_mastered_topic_ids])
            if newly_mastered_topic_ids is not None
            else None
        )
        if results is None:
            cursor = self._db.execute(
                "UPDATE quiz_sessions SET answers_json = ?, draft_answers_json = '{}',"
                " submitted_at = ?, last_interacted_at = ?, newly_mastered_topic_ids_json ="
                " COALESCE(?, newly_mastered_topic_ids_json) WHERE id = ?",
                (json.dumps(answers), stamp, interacted, encoded_newly, session_id),
            )
        else:
            cursor = self._db.execute(
                "UPDATE quiz_sessions SET answers_json = ?, results_json = ?,"
                " draft_answers_json = '{}', submitted_at = ?, last_interacted_at = ?,"
                " newly_mastered_topic_ids_json ="
                " COALESCE(?, newly_mastered_topic_ids_json) WHERE id = ?",
                (
                    json.dumps(answers),
                    json.dumps(results),
                    stamp,
                    interacted,
                    encoded_newly,
                    session_id,
                ),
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

    @staticmethod
    def _parse_results(raw: str | None) -> list[dict[str, Any]] | None:
        """Parse a stored results snapshot; None when absent, invalid, or empty."""
        if not raw:
            return None
        try:
            parsed = json.loads(raw)
        except ValueError:
            return None
        if not isinstance(parsed, list):
            return None
        items = [item for item in parsed if isinstance(item, dict)]
        return items or None

    def get_results_snapshot(self, session_id: str) -> list[dict[str, Any]] | None:
        """Frozen graded results snapshot for a session, or None when absent.

        Args:
            session_id: Session to inspect.

        Returns:
            List of ``{"question": dict, "chosen": str, "correct": bool}``
            entries stored at submit time, or None for legacy submitted rows
            that predate snapshots (callers re-grade stored answers).

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT results_json FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_results(row["results_json"])

    def save_draft(
        self,
        session_id: str,
        answers: dict[str, str],
        current_index: int | None = None,
        flags: list[str] | None = None,
        *,
        last_interacted_at: str | None = None,
    ) -> Literal["saved", "ignored", "locked"]:
        """Persist in-progress answers for resume (ignored after submission).

        Legacy submitted rows have non-empty ``answers_json`` with a NULL
        ``submitted_at``; treat those as submitted too so drafts can never
        overwrite submitted answers. ``current_index`` and ``flags`` update
        only when provided, preserving prior navigator state on partial saves.
        An expired server-side timer freezes all draft/navigator state:
        nothing is modified and ``"locked"`` is returned so the API can report
        ``{ok: true, locked: true}``. Successful saves stamp
        ``last_interacted_at``.

        Args:
            session_id: Session to save progress for.
            answers: Question id -> in-progress chosen answer text.
            current_index: Optional zero-based navigator position.
            flags: Optional flagged question ids; None keeps stored flags.
            last_interacted_at: Optional original interaction timestamp for
                backup imports; defaults to now.

        Returns:
            ``"saved"`` when progress was written, ``"ignored"`` when the
            session is already submitted, or ``"locked"`` when the timer has
            expired.

        Raises:
            LookupError: No such session.
        """
        encoded_flags = json.dumps([str(flag) for flag in flags]) if flags is not None else None
        # One transaction makes the timer/submission check and write atomic
        # against a simultaneous submission claiming the same session.
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT timer_expires_at, submitted_at, answers_json"
                " FROM quiz_sessions WHERE id = ?",
                (session_id,),
            ).fetchone()
            if row is None:
                raise LookupError(f"session not found: {session_id}")
            if is_timer_expired(row["timer_expires_at"]):
                return "locked"
            if bool(row["submitted_at"]) or bool(self._parse_answers(row["answers_json"])):
                return "ignored"
            stamp = last_interacted_at or utcnow()
            cursor = conn.execute(
                "UPDATE quiz_sessions SET draft_answers_json = ?,"
                " current_index = COALESCE(?, current_index),"
                " flags_json = COALESCE(?, flags_json), last_interacted_at = ?"
                " WHERE id = ? AND submitted_at IS NULL"
                " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))",
                (json.dumps(answers), current_index, encoded_flags, stamp, session_id),
            )
            return "saved" if cursor.rowcount else "ignored"

    def get_last_interacted_at(self, session_id: str) -> str | None:
        """Last meaningful draft/submission interaction timestamp, or None.

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT last_interacted_at FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return str(row["last_interacted_at"]) if row["last_interacted_at"] else None

    def get_draft(self, session_id: str) -> dict[str, str]:
        """Persisted in-progress answers for a session."""
        row = self._db.query_one(
            "SELECT draft_answers_json FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_answers(row["draft_answers_json"])

    @staticmethod
    def _parse_flags(raw: str | None) -> list[str]:
        """Parse a stored flags JSON array into strings (empty on bad input)."""
        if not raw:
            return []
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        if not isinstance(parsed, list):
            return []
        return [str(item) for item in parsed]

    def get_current_index(self, session_id: str) -> int:
        """Stored navigator position for a session (0 when unset).

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT current_index FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return int(row["current_index"] or 0)

    def get_flags(self, session_id: str) -> list[str]:
        """Stored flagged question ids for a session.

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one("SELECT flags_json FROM quiz_sessions WHERE id = ?", (session_id,))
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return self._parse_flags(row["flags_json"])

    def get_course_id(self, session_id: str) -> str:
        """Course id recorded in a session's scope (raises when absent)."""
        row = self._db.query_one("SELECT scope_json FROM quiz_sessions WHERE id = ?", (session_id,))
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        try:
            scope = json.loads(row["scope_json"] or "{}")
        except ValueError:
            scope = {}
        course_id = scope.get("course_id") if isinstance(scope, dict) else None
        if not course_id:
            raise LookupError(f"session has no course: {session_id}")
        return str(course_id)

    def get_timer_expires_at(self, session_id: str) -> str | None:
        """Stored server-side timer deadline for a session, or None."""
        row = self._db.query_one(
            "SELECT timer_expires_at FROM quiz_sessions WHERE id = ?", (session_id,)
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        return str(row["timer_expires_at"]) if row["timer_expires_at"] else None

    def get_newly_mastered_topic_ids(self, session_id: str) -> list[str]:
        """Stored first-submit newly-mastered topic ids ([] for legacy rows).

        Args:
            session_id: Session to inspect.

        Returns:
            Topic ids that transitioned to full mastery on the first submit;
            legacy rows without the column value and unsubmitted sessions
            return an empty list.

        Raises:
            LookupError: No such session.
        """
        row = self._db.query_one(
            "SELECT newly_mastered_topic_ids_json FROM quiz_sessions WHERE id = ?",
            (session_id,),
        )
        if row is None:
            raise LookupError(f"session not found: {session_id}")
        raw = row["newly_mastered_topic_ids_json"]
        if not raw:
            return []
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        if not isinstance(parsed, list):
            return []
        return [str(item) for item in parsed]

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
        """All sessions scoped to a course, newest first, with state and snapshot.

        Each row carries the parsed ``results`` snapshot (None for legacy
        rows), navigator ``current_index``, and ``flags`` list alongside the
        existing answers/draft/submission fields.
        """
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
                    "results": self._parse_results(row["results_json"]),
                    "current_index": int(row["current_index"] or 0),
                    "flags": self._parse_flags(row["flags_json"]),
                    "submitted": bool(row["submitted_at"]) or bool(answers),
                    "submitted_at": row["submitted_at"],
                    "created_at": row["created_at"],
                    "last_interacted_at": row["last_interacted_at"],
                    "scope_kind": row["scope_kind"],
                    "scope_label": row["scope_label"],
                    "question_bank_size": (
                        int(row["question_bank_size"])
                        if row["question_bank_size"] is not None
                        else None
                    ),
                    "timer_expires_at": row["timer_expires_at"],
                }
            )
        return result
