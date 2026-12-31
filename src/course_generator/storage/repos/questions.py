"""Quiz question bank and per-question statistics persistence."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Sequence
from typing import Any

from ...domain.enums import QuestionOrigin, QuestionType
from ...domain.models import Question
from ..db import Database
from .common import _citation_from_json, _citation_to_json, utcnow

# A rebuild may only replace questions the learner has not touched in any way.
_REPLACEABLE = (
    "edited_at IS NULL AND flagged = 0 AND id NOT IN"
    " (SELECT question_id FROM question_stats WHERE times_seen > 0)"
)


class QuestionRepository:
    """Quiz bank with per-question statistics."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def add_many(
        self,
        questions: Sequence[Question],
        prompt_version: str,
        *,
        lesson_hashes: dict[str, str] | None = None,
    ) -> int:
        """Insert questions, skipping exact duplicates; returns the row count.

        ``lesson_hashes`` maps topic id -> hash of the finished lesson the
        question was generated from, so a later build can tell when a note
        revision (including a manual edit) requires refreshing its quiz.
        """
        now = utcnow()
        hashes = lesson_hashes or {}
        rows = [
            (
                question.id,
                question.course_id,
                question.topic_id,
                question.origin.value,
                question.type.value,
                question.prompt,
                json.dumps(list(question.options)) if question.options else None,
                question.answer,
                question.explanation,
                question.difficulty,
                json.dumps(_citation_to_json(question.source_ref)) if question.source_ref else None,
                _content_hash(question),
                prompt_version,
                question.category,
                question.objective,
                question.section,
                question.section_id,
                question.objective_id,
                json.dumps(list(question.accepted_answers)) if question.accepted_answers else None,
                question.grading,
                json.dumps(list(question.rubric)) if question.rubric else None,
                json.dumps(question.option_feedback) if question.option_feedback else None,
                hashes.get(question.topic_id or "", ""),
                now,
            )
            for question in questions
        ]
        with self._db.transaction() as conn:
            cursor = conn.executemany(
                "INSERT OR IGNORE INTO questions"
                " (id, course_id, topic_id, origin, type, prompt, options_json, answer,"
                "  explanation, difficulty, source_ref_json, content_hash,"
                "  prompt_version, category, objective, section, section_id, objective_id,"
                "  accepted_answers_json, grading, rubric_json, option_feedback_json,"
                "  lesson_hash, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rows,
            )
            # rowcount counts only rows actually inserted (IGNOREd dupes excluded),
            # so build reports never overstate what dedupe dropped.
            return cursor.rowcount if cursor.rowcount and cursor.rowcount > 0 else 0

    def replaceable_ids(self, topic_id: str) -> set[str]:
        """Questions of a topic a rebuild may replace without losing anything.

        Args:
            topic_id: Topic to inspect.

        Returns:
            Ids of generated questions that were never edited, flagged, or
            answered.
        """
        rows = self._db.query(
            f"SELECT id FROM questions WHERE topic_id = ? AND {_REPLACEABLE}", (topic_id,)
        )
        return {str(row["id"]) for row in rows}

    def delete_for_topic(self, topic_id: str, *, preserve_manual: bool = False) -> int:
        """Delete a topic's questions (stats cascade); returns rows removed.

        Used when a topic is re-merged: questions generated against the old
        subtopics would otherwise be stale but indistinguishable from fresh.
        With ``preserve_manual=True``, edited, flagged, or answered questions
        stay in the bank so a rebuild never discards curation or progress.
        """
        if preserve_manual:
            cursor = self._db.execute(
                f"DELETE FROM questions WHERE topic_id = ? AND {_REPLACEABLE}", (topic_id,)
            )
        else:
            cursor = self._db.execute("DELETE FROM questions WHERE topic_id = ?", (topic_id,))
        return cursor.rowcount if cursor.rowcount and cursor.rowcount > 0 else 0

    def list_for_course(self, course_id: str) -> list[Question]:
        """All questions of a course, newest first."""
        rows = self._db.query(
            "SELECT * FROM questions WHERE course_id = ? ORDER BY created_at DESC",
            (course_id,),
        )
        return [self._question_from_row(row) for row in rows]

    def count_for_topic(self, topic_id: str) -> int:
        """How many questions already exist for a topic."""
        row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM questions WHERE topic_id = ?", (topic_id,)
        )
        return int(row["n"]) if row else 0

    def counts_for_course(self, course_id: str) -> dict[str, int]:
        """Question counts per topic in one grouped query (build hot path)."""
        rows = self._db.query(
            "SELECT topic_id, COUNT(*) AS n FROM questions"
            " WHERE course_id = ? AND topic_id IS NOT NULL GROUP BY topic_id",
            (course_id,),
        )
        return {row["topic_id"]: int(row["n"]) for row in rows}

    def get_many(self, question_ids: Sequence[str]) -> dict[str, Question]:
        """Fetch many questions in one query, keyed by id (session pages)."""
        if not question_ids:
            return {}
        placeholders = ",".join("?" for _ in question_ids)
        rows = self._db.query(
            f"SELECT * FROM questions WHERE id IN ({placeholders})",
            tuple(question_ids),
        )
        return {row["id"]: self._question_from_row(row) for row in rows}

    def get(self, question_id: str) -> Question:
        """Fetch one question or raise LookupError."""
        row = self._db.query_one("SELECT * FROM questions WHERE id = ?", (question_id,))
        if row is None:
            raise LookupError(f"question not found: {question_id}")
        return self._question_from_row(row)

    def record_answer(self, question_id: str, correct: bool) -> None:
        """Update the per-question counters after a session answer."""
        self._db.execute(
            "INSERT INTO question_stats"
            " (question_id, times_seen, correct, wrong, last_seen_at, last_correct)"
            " VALUES (?, 1, ?, ?, ?, ?)"
            " ON CONFLICT(question_id) DO UPDATE SET"
            "  times_seen = times_seen + 1,"
            "  correct = correct + excluded.correct,"
            "  wrong = wrong + excluded.wrong,"
            "  last_seen_at = excluded.last_seen_at,"
            "  last_correct = excluded.last_correct",
            (
                question_id,
                1 if correct else 0,
                0 if correct else 1,
                utcnow(),
                1 if correct else 0,
            ),
        )

    def mastery_details_for_course(self, course_id: str) -> dict[str, dict[str, Any]]:
        """Latest-attempt mastery and attempt counters per question.

        Returns a mapping ``question_id -> {last_correct, times_seen, correct,
        wrong, last_seen_at}``. Rows written before ``last_correct`` existed
        fall back to "all attempts were right" so legacy databases keep working.
        """
        rows = self._db.query(
            "SELECT s.question_id, s.times_seen, s.correct, s.wrong, s.last_correct,"
            " s.last_seen_at FROM question_stats s JOIN questions q ON q.id = s.question_id"
            " WHERE q.course_id = ?",
            (course_id,),
        )
        result: dict[str, dict[str, Any]] = {}
        for row in rows:
            raw_last = row["last_correct"]
            if raw_last is None:
                last_ok = int(row["wrong"]) == 0 and int(row["correct"]) > 0
            else:
                last_ok = bool(raw_last)
            result[str(row["question_id"])] = {
                "last_correct": last_ok,
                "times_seen": int(row["times_seen"]),
                "correct": int(row["correct"]),
                "wrong": int(row["wrong"]),
                "last_seen_at": row["last_seen_at"],
            }
        return result

    def mastery_for_course(self, course_id: str) -> dict[str, tuple[bool, int]]:
        """Latest mastery state per question: ``{question_id: (last_correct, seen)}``.

        Older rows without ``last_correct`` fall back to "most recent totals
        imply a clean answer" so existing databases keep working.
        """
        return {
            qid: (bool(details["last_correct"]), int(details["times_seen"]))
            for qid, details in self.mastery_details_for_course(course_id).items()
        }

    def outdated_count(self, course_id: str, prompt_version: str) -> int:
        """Number of stored questions generated by a different prompt version."""
        row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM questions WHERE course_id = ? AND prompt_version != ?",
            (course_id, prompt_version),
        )
        return int(row["n"]) if row else 0

    def stale_topic_ids(
        self,
        course_id: str,
        prompt_version: str,
        lesson_hashes: dict[str, str],
    ) -> set[str]:
        """Topics whose stored questions are missing, stale, or note-mismatched.

        Args:
            course_id: Course to inspect.
            prompt_version: Current generation prompt version.
            lesson_hashes: Current topic id -> finished-note hash map.

        Returns:
            Topic ids that need fresh questions because they have no questions,
            any question generated under another prompt version, or any
            question whose stored lesson hash differs from the current note.
        """
        rows = self._db.query(
            "SELECT topic_id, prompt_version, lesson_hash FROM questions"
            " WHERE course_id = ? AND topic_id IS NOT NULL",
            (course_id,),
        )
        by_topic: dict[str, list[tuple[str, str]]] = {}
        for row in rows:
            by_topic.setdefault(str(row["topic_id"]), []).append(
                (str(row["prompt_version"]), str(row["lesson_hash"] or ""))
            )
        stale: set[str] = set()
        for topic_id, note_hash in lesson_hashes.items():
            entries = by_topic.get(topic_id, [])
            if not entries:
                stale.add(topic_id)
                continue
            if any(version != prompt_version for version, _hash in entries):
                stale.add(topic_id)
                continue
            if note_hash and any(stored != note_hash for _version, stored in entries):
                stale.add(topic_id)
        return stale

    def stats_for_course(self, course_id: str) -> dict[str, tuple[int, int, int]]:
        """Per-question (times_seen, correct, wrong) used by weighted sampling."""
        rows = self._db.query(
            "SELECT s.question_id, s.times_seen, s.correct, s.wrong"
            " FROM question_stats s"
            " JOIN questions q ON q.id = s.question_id"
            " WHERE q.course_id = ?",
            (course_id,),
        )
        return {
            row["question_id"]: (
                int(row["times_seen"]),
                int(row["correct"]),
                int(row["wrong"]),
            )
            for row in rows
        }

    @staticmethod
    def _question_from_row(row: sqlite3.Row) -> Question:
        return Question(
            id=row["id"],
            course_id=row["course_id"],
            topic_id=row["topic_id"],
            origin=QuestionOrigin(row["origin"]),
            type=QuestionType(row["type"]),
            prompt=row["prompt"],
            options=tuple(json.loads(row["options_json"])) if row["options_json"] else (),
            answer=row["answer"],
            explanation=row["explanation"],
            difficulty=int(row["difficulty"]),
            source_ref=_citation_from_json(json.loads(row["source_ref_json"]))
            if row["source_ref_json"]
            else None,
            flagged=bool(row["flagged"]),
            edited_at=row["edited_at"],
            category=str(row["category"] or ""),
            objective=str(row["objective"] or ""),
            section=str(row["section"] or ""),
            section_id=str(row["section_id"] or ""),
            objective_id=str(row["objective_id"] or ""),
            accepted_answers=tuple(json.loads(row["accepted_answers_json"]))
            if row["accepted_answers_json"]
            else (),
            grading=str(row["grading"] or "exact"),
            rubric=tuple(json.loads(row["rubric_json"])) if row["rubric_json"] else (),
            option_feedback=(
                {
                    str(key): str(value)
                    for key, value in json.loads(row["option_feedback_json"]).items()
                }
                if row["option_feedback_json"]
                else {}
            ),
        )


def _content_hash(question: Question) -> str:
    """Stable dedupe identity: course, normalized prompt, and answer.

    The course is part of the hash because ``content_hash`` is globally unique
    in the schema: without it, the same prompt+answer in a *different* course
    would be silently dropped as a duplicate.
    """
    normalized = " ".join(question.prompt.lower().split())
    raw = f"{question.course_id}|{normalized}|{question.answer.lower()}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
