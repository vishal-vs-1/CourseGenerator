"""Merged course topic and subtopic persistence."""

from __future__ import annotations

import json
from collections.abc import Iterable, Sequence

from ...domain.models import CourseTopic, Subtopic
from ...domain.refs import (
    assign_objective_ids,
    dedupe_objective_texts,
    resolved_objective_ids,
)
from ..db import Database
from .common import _citation_from_json, _citation_to_json, new_id, utcnow


class TopicRepository:
    """Merged course topics and their subtopics."""

    def __init__(self, db: Database) -> None:
        self._db = db

    def course_topics(self, course_id: str) -> list[CourseTopic]:
        """Merged topics with their subtopics, in outline order.

        Two queries total (topics, then all their subtopics grouped in Python)
        instead of one query per topic.
        """
        rows = self._db.query(
            "SELECT * FROM topics WHERE course_id = ? ORDER BY position", (course_id,)
        )
        if not rows:
            return []
        sub_rows = self._db.query(
            "SELECT s.* FROM topic_subtopics s"
            " JOIN topics t ON t.id = s.topic_id"
            " WHERE t.course_id = ? ORDER BY s.topic_id, s.rowid",
            (course_id,),
        )
        by_topic: dict[str, list[Subtopic]] = {}
        for sub in sub_rows:
            by_topic.setdefault(sub["topic_id"], []).append(
                Subtopic(
                    text=sub["text"],
                    covered_by=tuple(json.loads(sub["covered_by_json"])),
                    refs=tuple(_citation_from_json(item) for item in json.loads(sub["refs_json"])),
                )
            )

        def _strings(raw: object) -> tuple[str, ...]:
            if not raw:
                return ()
            try:
                parsed = json.loads(str(raw))
            except ValueError:
                return ()
            if not isinstance(parsed, list):
                return ()
            return tuple(str(item).strip() for item in parsed if str(item).strip())

        topics: list[CourseTopic] = []
        for row in rows:
            objectives = _strings(row["learning_objectives_json"])
            stored_ids = _strings(row["learning_objective_ids_json"])
            topics.append(
                CourseTopic(
                    id=row["id"],
                    course_id=row["course_id"],
                    title=row["title"],
                    summary=row["summary"] or "",
                    position=int(row["position"]),
                    subtopics=tuple(by_topic.get(row["id"], [])),
                    learning_objectives=objectives,
                    prerequisites=_strings(row["prerequisites_json"]),
                    learning_objective_ids=resolved_objective_ids(objectives, stored_ids),
                )
            )
        return topics

    def create_topic(
        self,
        course_id: str,
        title: str,
        summary: str,
        *,
        learning_objectives: Sequence[str] = (),
        prerequisites: Sequence[str] = (),
        learning_objective_ids: Sequence[str] | None = None,
    ) -> str:
        """Create a merged topic at the end of the course outline.

        Position is computed in the INSERT itself (``MAX(position)+1`` as a
        subquery) so two concurrent creates cannot read the same next slot.
        Objective IDs are freshly assigned unless an import supplies stable
        ones (legacy rows derive deterministic fallbacks).
        """
        topic_id = new_id("topic")
        deduped_objectives = dedupe_objective_texts(learning_objectives)
        objective_ids = (
            assign_objective_ids(deduped_objectives)
            if learning_objective_ids is None
            else resolved_objective_ids(deduped_objectives, learning_objective_ids)
        )
        self._db.execute(
            "INSERT INTO topics (id, course_id, title, summary, position,"
            " learning_objectives_json, learning_objective_ids_json, prerequisites_json)"
            " VALUES (?, ?, ?, ?,"
            "  (SELECT COALESCE(MAX(position), -1) + 1 FROM topics WHERE course_id = ?),"
            "  ?, ?, ?)",
            (
                topic_id,
                course_id,
                title,
                summary,
                course_id,
                json.dumps(deduped_objectives),
                json.dumps(list(objective_ids)),
                json.dumps(list(dict.fromkeys(prerequisites))),
            ),
        )
        return topic_id

    def mark_viewed(self, course_id: str, topic_id: str) -> None:
        """Record that the learner opened a topic (idempotent upsert).

        Keeps the first ``viewed_at`` while refreshing ``last_viewed_at`` on
        every reopen so "last studied" stays honest. Viewing never touches quiz
        mastery.

        Args:
            course_id: Course the topic must belong to.
            topic_id: Topic that was opened.

        Raises:
            LookupError: The topic does not exist in the given course.
        """
        exists = self._db.query_one(
            "SELECT 1 FROM topics WHERE id = ? AND course_id = ?",
            (topic_id, course_id),
        )
        if exists is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        now = utcnow()
        self._db.execute(
            "INSERT INTO topic_views (topic_id, viewed_at, last_viewed_at)"
            " VALUES (?, ?, ?)"
            " ON CONFLICT(topic_id) DO UPDATE SET last_viewed_at = excluded.last_viewed_at",
            (topic_id, now, now),
        )

    def view_timestamps(self, course_id: str) -> dict[str, tuple[str, str]]:
        """Map topic id -> ``(first_viewed_at, last_viewed_at)`` for a course."""
        rows = self._db.query(
            "SELECT v.topic_id, v.viewed_at, COALESCE(v.last_viewed_at, v.viewed_at) AS last_viewed"
            " FROM topic_views v JOIN topics t ON t.id = v.topic_id"
            " WHERE t.course_id = ?",
            (course_id,),
        )
        return {
            str(row["topic_id"]): (str(row["viewed_at"]), str(row["last_viewed"])) for row in rows
        }

    def completion_timestamps(self, course_id: str) -> dict[str, str]:
        """Map manually completed (read) topic id -> completed_at timestamp."""
        rows = self._db.query(
            "SELECT c.topic_id, c.completed_at FROM topic_completions c"
            " JOIN topics t ON t.id = c.topic_id WHERE t.course_id = ?",
            (course_id,),
        )
        return {str(row["topic_id"]): str(row["completed_at"]) for row in rows}

    def viewed_topic_ids(self, course_id: str) -> set[str]:
        """Return ids of topics in ``course_id`` that were opened at least once.

        Args:
            course_id: Course whose viewed topics are read.

        Returns:
            Set of topic ids with a recorded view row.
        """
        rows = self._db.query(
            "SELECT v.topic_id FROM topic_views v"
            " JOIN topics t ON t.id = v.topic_id"
            " WHERE t.course_id = ?",
            (course_id,),
        )
        return {str(row["topic_id"]) for row in rows}

    def _require_topic(self, course_id: str, topic_id: str) -> None:
        """Raise LookupError when the topic is not part of the course."""
        exists = self._db.query_one(
            "SELECT 1 FROM topics WHERE id = ? AND course_id = ?",
            (topic_id, course_id),
        )
        if exists is None:
            raise LookupError(f"topic not found in course: {topic_id}")

    def completed_topic_ids(self, course_id: str) -> set[str]:
        """Return ids of topics in ``course_id`` manually marked complete.

        Args:
            course_id: Course whose manual completions are read.

        Returns:
            Set of topic ids with a ``topic_completions`` row.
        """
        rows = self._db.query(
            "SELECT c.topic_id FROM topic_completions c"
            " JOIN topics t ON t.id = c.topic_id"
            " WHERE t.course_id = ?",
            (course_id,),
        )
        return {str(row["topic_id"]) for row in rows}

    def set_completed(self, course_id: str, topic_id: str, completed: bool) -> None:
        """Manually mark a topic complete or incomplete (idempotent).

        Args:
            course_id: Course the topic must belong to.
            topic_id: Topic being toggled.
            completed: True inserts a completion row if missing; False removes it.

        Raises:
            LookupError: The topic does not exist in the given course.
        """
        self._require_topic(course_id, topic_id)
        if completed:
            # INSERT OR IGNORE keeps the first completion timestamp on repeat.
            self._db.execute(
                "INSERT OR IGNORE INTO topic_completions (topic_id, completed_at) VALUES (?, ?)",
                (topic_id, utcnow()),
            )
        else:
            self._db.execute("DELETE FROM topic_completions WHERE topic_id = ?", (topic_id,))

    def last_viewed_at(self, course_id: str) -> str | None:
        """Latest topic-open timestamp in a course, or None when never viewed."""
        row = self._db.query_one(
            "SELECT MAX(COALESCE(v.last_viewed_at, v.viewed_at)) AS last_viewed"
            " FROM topic_views v JOIN topics t ON t.id = v.topic_id"
            " WHERE t.course_id = ?",
            (course_id,),
        )
        if row is None or row["last_viewed"] is None:
            return None
        return str(row["last_viewed"])

    def get_personal_note(self, course_id: str, topic_id: str) -> tuple[str, str | None]:
        """Return the learner's personal note for a topic.

        Args:
            course_id: Course the topic must belong to.
            topic_id: Topic whose personal note is fetched.

        Returns:
            ``(content, updated_at)``; ``("", None)`` when no note was saved.

        Raises:
            LookupError: The topic does not exist in the given course.
        """
        self._require_topic(course_id, topic_id)
        row = self._db.query_one(
            "SELECT content, updated_at FROM topic_personal_notes WHERE topic_id = ?",
            (topic_id,),
        )
        if row is None:
            return "", None
        return str(row["content"]), (str(row["updated_at"]) if row["updated_at"] else None)

    def save_personal_note(
        self, course_id: str, topic_id: str, content: str
    ) -> tuple[str, str | None]:
        """Upsert the learner's personal note for a topic.

        Args:
            course_id: Course the topic must belong to.
            topic_id: Topic whose personal note is saved.
            content: Note text (up to 100,000 characters; empty allowed).

        Returns:
            ``(content, updated_at)`` for the persisted note.

        Raises:
            LookupError: The topic does not exist in the given course.
            ValueError: Content exceeds the 100,000-character limit.
        """
        self._require_topic(course_id, topic_id)
        if len(content) > 100_000:
            raise ValueError("personal note must be at most 100000 characters")
        updated_at = utcnow()
        self._db.execute(
            "INSERT INTO topic_personal_notes (topic_id, content, updated_at)"
            " VALUES (?, ?, ?)"
            " ON CONFLICT(topic_id) DO UPDATE SET"
            " content = excluded.content, updated_at = excluded.updated_at",
            (topic_id, content, updated_at),
        )
        return content, updated_at

    def source_order(self, course_id: str) -> list[str]:
        """Source ids of a course in insertion order (outline ranking)."""
        rows = self._db.query(
            "SELECT id FROM sources WHERE course_id = ? ORDER BY created_at, rowid",
            (course_id,),
        )
        return [str(row["id"]) for row in rows]

    def update_topic(
        self,
        topic_id: str,
        title: str,
        summary: str,
        *,
        learning_objectives: Sequence[str] | None = None,
        prerequisites: Sequence[str] | None = None,
    ) -> None:
        """Refresh the merged title/summary after new links arrive.

        ``learning_objectives`` and ``prerequisites`` replace the stored lists
        when provided; ``None`` leaves existing curriculum metadata untouched.
        """
        assignments = ["title = ?", "summary = ?"]
        params: list[object] = [title, summary]
        if learning_objectives is not None:
            row = self._db.query_one(
                "SELECT learning_objectives_json, learning_objective_ids_json"
                " FROM topics WHERE id = ?",
                (topic_id,),
            )
            previous_objectives: tuple[str, ...] = ()
            previous_ids: tuple[str, ...] = ()
            if row is not None:
                try:
                    parsed_objectives = json.loads(row["learning_objectives_json"] or "[]")
                    parsed_ids = json.loads(row["learning_objective_ids_json"] or "[]")
                except ValueError:
                    parsed_objectives, parsed_ids = [], []
                if isinstance(parsed_objectives, list):
                    previous_objectives = tuple(
                        str(item).strip() for item in parsed_objectives if str(item).strip()
                    )
                if isinstance(parsed_ids, list):
                    previous_ids = tuple(str(item).strip() for item in parsed_ids)
            deduped_objectives = dedupe_objective_texts(learning_objectives)
            objective_ids = assign_objective_ids(
                deduped_objectives, previous_objectives, previous_ids
            )
            assignments.append("learning_objectives_json = ?")
            params.append(json.dumps(deduped_objectives))
            assignments.append("learning_objective_ids_json = ?")
            params.append(json.dumps(list(objective_ids)))
        if prerequisites is not None:
            assignments.append("prerequisites_json = ?")
            params.append(json.dumps(list(dict.fromkeys(prerequisites))))
        params.append(topic_id)
        self._db.execute(
            f"UPDATE topics SET {', '.join(assignments)} WHERE id = ?",
            tuple(params),
        )

    def replace_subtopics(self, topic_id: str, subtopics: Sequence[Subtopic]) -> None:
        """Atomically replace a topic's subtopics and their coverage."""
        with self._db.transaction() as conn:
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

    def add_pending_work(self, topic_ids: Iterable[str]) -> None:
        """Record that these topics need new notes and a new quiz.

        Args:
            topic_ids: Topics created or changed by a merge.
        """
        with self._db.transaction() as conn:
            conn.executemany(
                "INSERT OR IGNORE INTO topic_pending_work (topic_id, stage) VALUES (?, ?)",
                [(topic_id, stage) for topic_id in topic_ids for stage in ("notes", "quiz")],
            )

    def pending_topic_ids(self, course_id: str, stage: str) -> set[str]:
        """Topics of a course still waiting for one generation stage.

        Args:
            course_id: Course to inspect.
            stage: ``notes`` or ``quiz``.

        Returns:
            Topic ids left over from this build or an interrupted one.
        """
        rows = self._db.query(
            "SELECT p.topic_id FROM topic_pending_work p JOIN topics t ON t.id = p.topic_id"
            " WHERE t.course_id = ? AND p.stage = ?",
            (course_id, stage),
        )
        return {str(row["topic_id"]) for row in rows}

    def mark_pending_stage(self, topic_id: str, stage: str) -> None:
        """Record that one generation stage of a topic still needs work.

        Args:
            topic_id: Topic to keep pending.
            stage: ``notes`` or ``quiz``.
        """
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO topic_pending_work (topic_id, stage) VALUES (?, ?)",
                (topic_id, stage),
            )

    def clear_pending_work(self, topic_id: str, stage: str) -> None:
        """Mark one generation stage of a topic as saved.

        Args:
            topic_id: Topic whose stage finished.
            stage: ``notes`` or ``quiz``.
        """
        self._db.execute(
            "DELETE FROM topic_pending_work WHERE topic_id = ? AND stage = ?", (topic_id, stage)
        )

    def set_positions(self, ordered_ids: Sequence[str]) -> None:
        """Persist the outline order."""
        with self._db.transaction() as conn:
            for position, topic_id in enumerate(ordered_ids):
                conn.execute("UPDATE topics SET position = ? WHERE id = ?", (position, topic_id))
