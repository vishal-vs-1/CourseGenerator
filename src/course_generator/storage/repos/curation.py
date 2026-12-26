"""Manual curation persistence: topic edits/merge/reorder/delete, notes, questions, reports."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from ...domain.enums import QuestionType
from ...domain.models import (
    Note,
    NoteExample,
    NoteSection,
    Question,
    SourceCitation,
    Subtopic,
)
from ...llm.prompts import PROMPT_VERSION
from ..db import Database
from .common import new_id, utcnow
from .notes import NotesRepository
from .questions import QuestionRepository
from .topics import TopicRepository

_UNSET: Any = object()


class CurationRepository:
    """Atomic manual edits across topics, generated notes, and quiz questions."""

    def __init__(self, db: Database) -> None:
        self._db = db
        self._topics = TopicRepository(db)
        self._notes = NotesRepository(db)
        self._questions = QuestionRepository(db)

    def _require_topic(self, course_id: str, topic_id: str) -> Any:
        """Return a course topic or raise LookupError."""
        for topic in self._topics.course_topics(course_id):
            if topic.id == topic_id:
                return topic
        raise LookupError(f"topic not found in course: {topic_id}")

    def update_topic(
        self,
        course_id: str,
        topic_id: str,
        *,
        title: str | None = None,
        summary: str | None = None,
    ) -> dict[str, str]:
        """Rename a topic and/or replace its summary."""
        topic = self._require_topic(course_id, topic_id)
        next_title = topic.title if title is None else title.strip()
        if not next_title:
            raise ValueError("topic title must not be empty")
        next_summary = topic.summary if summary is None else summary.strip()
        self._topics.update_topic(topic_id, next_title, next_summary)
        return {"id": topic_id, "title": next_title, "summary": next_summary}

    def reorder_topics(self, course_id: str, ordered_ids: Sequence[str]) -> list[dict[str, Any]]:
        """Persist a full outline reorder; ids must be an exact permutation."""
        existing = self._topics.course_topics(course_id)
        existing_ids = [topic.id for topic in existing]
        if len(ordered_ids) != len(existing_ids) or set(ordered_ids) != set(existing_ids):
            raise ValueError("topic_ids must list every topic of the course exactly once")
        self._topics.set_positions(ordered_ids)
        return [{"id": topic_id, "position": index} for index, topic_id in enumerate(ordered_ids)]

    def delete_topic(self, course_id: str, topic_id: str) -> None:
        """Delete one topic (notes/highlights/bookmarks cascade; questions keep bank)."""
        self._require_topic(course_id, topic_id)
        with self._db.transaction() as conn:
            # Explicit note delete triggers FTS cleanup; question topic_id is
            # nulled explicitly so FTS triggers refresh their indexed topic id.
            conn.execute("DELETE FROM notes WHERE topic_id = ?", (topic_id,))
            conn.execute(
                "UPDATE questions SET topic_id = NULL WHERE course_id = ? AND topic_id = ?",
                (course_id, topic_id),
            )
            conn.execute("DELETE FROM topics WHERE id = ? AND course_id = ?", (topic_id, course_id))
            remaining = conn.execute(
                "SELECT id FROM topics WHERE course_id = ? ORDER BY position, rowid",
                (course_id,),
            ).fetchall()
            for index, row in enumerate(remaining):
                conn.execute(
                    "UPDATE topics SET position = ? WHERE id = ?",
                    (index, str(row["id"])),
                )

    def merge_topics(self, course_id: str, source_topic_id: str, target_topic_id: str) -> str:
        """Fold source into target (subtopics, questions, note, history) and delete source.

        Learner history attached to source topic ids (views, completions,
        personal notes, custom flashcards) transfers to the target before the
        source row is deleted; existing target rows are merged or preserved.
        """
        if source_topic_id == target_topic_id:
            raise ValueError("cannot merge a topic into itself")
        topics = self._topics.course_topics(course_id)
        by_id = {topic.id: topic for topic in topics}
        source = by_id.get(source_topic_id)
        target = by_id.get(target_topic_id)
        if source is None:
            raise LookupError(f"topic not found in course: {source_topic_id}")
        if target is None:
            raise LookupError(f"topic not found in course: {target_topic_id}")

        merged_order: list[str] = []
        merged_data: dict[str, tuple[list[str], list[str], list[SourceCitation]]] = {}
        ref_markers: dict[str, set[tuple[str, str, str | None, int | None]]] = {}
        for subtopic in (*target.subtopics, *source.subtopics):
            key = " ".join(subtopic.text.split()).casefold()
            if not key:
                continue
            if key not in merged_data:
                merged_order.append(key)
                merged_data[key] = ([subtopic.text], [], [])
                ref_markers[key] = set()
            texts, covered, refs = merged_data[key]
            for source_id in subtopic.covered_by:
                if source_id not in covered:
                    covered.append(source_id)
            for ref in subtopic.refs:
                marker = (ref.source_id, ref.kind.value, ref.ts, ref.page)
                if marker not in ref_markers[key]:
                    ref_markers[key].add(marker)
                    refs.append(ref)
            if subtopic.text not in texts:
                texts.append(subtopic.text)
        merged_subtopics = [
            Subtopic(
                text=merged_data[key][0][0],
                covered_by=tuple(merged_data[key][1]),
                refs=tuple(merged_data[key][2]),
            )
            for key in merged_order
        ]

        with self._db.transaction() as conn:
            conn.execute(
                "UPDATE questions SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            target_note = conn.execute(
                "SELECT id FROM notes WHERE topic_id = ?", (target_topic_id,)
            ).fetchone()
            if target_note is None:
                conn.execute(
                    "UPDATE notes SET topic_id = ? WHERE topic_id = ?",
                    (target_topic_id, source_topic_id),
                )
            else:
                conn.execute("DELETE FROM notes WHERE topic_id = ?", (source_topic_id,))
            conn.execute(
                "UPDATE highlights SET topic_id = ? WHERE topic_id = ?",
                (target_topic_id, source_topic_id),
            )
            conn.execute(
                "INSERT OR IGNORE INTO bookmarks (course_id, topic_id, created_at)"
                " SELECT course_id, ?, created_at FROM bookmarks"
                " WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute(
                "DELETE FROM bookmarks WHERE course_id = ? AND topic_id = ?",
                (course_id, source_topic_id),
            )
            # Preserve learner history attached to the source topic before the
            # topic row is deleted (FKs would otherwise cascade or null it).
            source_view = conn.execute(
                "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?",
                (source_topic_id,),
            ).fetchone()
            if source_view is not None:
                source_first = str(source_view["viewed_at"])
                source_last = str(source_view["last_viewed_at"] or source_first)
                target_view = conn.execute(
                    "SELECT viewed_at, last_viewed_at FROM topic_views WHERE topic_id = ?",
                    (target_topic_id,),
                ).fetchone()
                if target_view is None:
                    conn.execute(
                        "INSERT INTO topic_views (topic_id, viewed_at, last_viewed_at)"
                        " VALUES (?, ?, ?)",
                        (target_topic_id, source_first, source_last),
                    )
                else:
                    target_first = str(target_view["viewed_at"])
                    target_last = str(target_view["last_viewed_at"] or target_first)
                    conn.execute(
                        "UPDATE topic_views SET viewed_at = ?, last_viewed_at = ?"
                        " WHERE topic_id = ?",
                        (
                            min(target_first, source_first),
                            max(target_last, source_last),
                            target_topic_id,
                        ),
                    )
            source_completion = conn.execute(
                "SELECT completed_at FROM topic_completions WHERE topic_id = ?",
                (source_topic_id,),
            ).fetchone()
            if source_completion is not None:
                target_completion = conn.execute(
                    "SELECT completed_at FROM topic_completions WHERE topic_id = ?",
                    (target_topic_id,),
                ).fetchone()
                if target_completion is None:
                    conn.execute(
                        "INSERT INTO topic_completions (topic_id, completed_at) VALUES (?, ?)",
                        (target_topic_id, str(source_completion["completed_at"])),
                    )
            source_note = conn.execute(
                "SELECT content, updated_at FROM topic_personal_notes WHERE topic_id = ?",
                (source_topic_id,),
            ).fetchone()
            if source_note is not None:
                target_note = conn.execute(
                    "SELECT content FROM topic_personal_notes WHERE topic_id = ?",
                    (target_topic_id,),
                ).fetchone()
                if target_note is None:
                    conn.execute(
                        "INSERT INTO topic_personal_notes (topic_id, content, updated_at)"
                        " VALUES (?, ?, ?)",
                        (
                            target_topic_id,
                            str(source_note["content"]),
                            str(source_note["updated_at"]),
                        ),
                    )
                elif (
                    not str(target_note["content"]).strip() and str(source_note["content"]).strip()
                ):
                    conn.execute(
                        "UPDATE topic_personal_notes SET content = ?, updated_at = ?"
                        " WHERE topic_id = ?",
                        (
                            str(source_note["content"]),
                            str(source_note["updated_at"]),
                            target_topic_id,
                        ),
                    )
            conn.execute(
                "UPDATE custom_flashcards SET topic_id = ? WHERE course_id = ? AND topic_id = ?",
                (target_topic_id, course_id, source_topic_id),
            )
            conn.execute("DELETE FROM topic_views WHERE topic_id = ?", (source_topic_id,))
            conn.execute("DELETE FROM topic_completions WHERE topic_id = ?", (source_topic_id,))
            conn.execute("DELETE FROM topic_personal_notes WHERE topic_id = ?", (source_topic_id,))
            conn.execute(
                "DELETE FROM topics WHERE id = ? AND course_id = ?",
                (source_topic_id, course_id),
            )
        self._topics.replace_subtopics(target_topic_id, merged_subtopics)
        remaining_ids = [topic.id for topic in topics if topic.id != source_topic_id]
        self._topics.set_positions(remaining_ids)
        return target_topic_id

    def update_note(
        self,
        course_id: str,
        topic_id: str,
        *,
        summary: str | None = None,
        key_points: Sequence[str] | None = None,
        sections: Sequence[NoteSection] | None = None,
        examples: Sequence[NoteExample] | None = None,
        diagram: dict[str, str] | Any | None = _UNSET,
        gaps: dict[str, list[str]] | None = None,
        timestamps: Sequence[dict[str, str]] | None = None,
    ) -> Note:
        """Save manual note edits, preserving untouched fields and stamping edited_at."""
        self._require_topic(course_id, topic_id)
        current = self._notes.get(topic_id)
        base_summary = current.summary if current else ""
        next_summary = base_summary if summary is None else summary.strip()
        if not next_summary:
            raise ValueError("note summary must not be empty")
        next_key_points = (
            tuple(key_points) if key_points is not None else (current.key_points if current else ())
        )
        next_sections = (
            tuple(sections) if sections is not None else (current.sections if current else ())
        )
        next_examples = (
            tuple(examples) if examples is not None else (current.examples if current else ())
        )
        next_diagram: dict[str, str] | None = (
            (current.diagram if current else None) if diagram is _UNSET else diagram
        )
        next_gaps = gaps if gaps is not None else (current.gaps if current else {})
        next_timestamps = (
            tuple(timestamps) if timestamps is not None else (current.timestamps if current else ())
        )
        note = Note(
            topic_id=topic_id,
            summary=next_summary,
            key_points=tuple(str(point).strip() for point in next_key_points if str(point).strip()),
            diagram=next_diagram,
            gaps={str(k): [str(v) for v in values] for k, values in (next_gaps or {}).items()},
            timestamps=next_timestamps,
            prompt_version=current.prompt_version if current else PROMPT_VERSION,
            sections=tuple(
                NoteSection(heading=section.heading.strip(), body=section.body)
                for section in next_sections
                if section.heading.strip()
            ),
            examples=tuple(
                NoteExample(title=example.title.strip(), body=example.body)
                for example in next_examples
                if example.title.strip()
            ),
        )
        self._notes.save_manual(note)
        return self._notes.get(topic_id) or note

    def update_question(
        self,
        question_id: str,
        *,
        prompt: str | None = None,
        options: Sequence[str] | None = None,
        answer: str | None = None,
        explanation: str | None = None,
        difficulty: int | None = None,
        flagged: bool | None = None,
        topic_id: str | Any | None = _UNSET,
    ) -> Question:
        """Patch one question's editable fields, validating MCQ answer invariants."""
        current = self._questions.get(question_id)
        next_prompt = current.prompt if prompt is None else prompt.strip()
        if not next_prompt:
            raise ValueError("question prompt must not be empty")
        next_options = tuple(current.options) if options is None else tuple(str(o) for o in options)
        next_answer = current.answer if answer is None else str(answer)
        next_explanation = current.explanation if explanation is None else explanation
        next_difficulty = current.difficulty if difficulty is None else int(difficulty)
        if not 1 <= next_difficulty <= 5:
            raise ValueError("difficulty must be between 1 and 5")
        if current.type is QuestionType.MCQ:
            if len(next_options) < 2:
                raise ValueError("MCQ questions need at least two options")
            if next_answer not in next_options:
                raise ValueError("MCQ answer must be one of the options")
        next_topic_id = current.topic_id if topic_id is _UNSET else topic_id
        if next_topic_id is not None:
            self._require_topic(current.course_id, str(next_topic_id))
        next_flagged = current.flagged if flagged is None else bool(flagged)
        now = utcnow()
        self._db.execute(
            "UPDATE questions SET prompt = ?, options_json = ?, answer = ?,"
            " explanation = ?, difficulty = ?, flagged = ?, topic_id = ?, edited_at = ?"
            " WHERE id = ?",
            (
                next_prompt,
                json.dumps(list(next_options)) if next_options else None,
                next_answer,
                next_explanation,
                next_difficulty,
                1 if next_flagged else 0,
                next_topic_id,
                now,
                question_id,
            ),
        )
        return self._questions.get(question_id)

    def delete_question(self, question_id: str) -> None:
        """Delete one question, its stats, and unsubmitted sessions freezing it.

        Submitted sessions keep their frozen results snapshot, so historical
        results, scores, and progress survive question deletion; only
        unsubmitted sessions/drafts referencing the question are removed.

        Raises:
            LookupError: No such question.
        """
        self._questions.get(question_id)  # LookupError -> 404
        with self._db.transaction() as conn:
            # Unsubmitted = no submitted_at AND no legacy non-empty answers.
            conn.execute(
                "DELETE FROM quiz_sessions WHERE submitted_at IS NULL"
                " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))"
                " AND EXISTS (SELECT 1 FROM json_each(quiz_sessions.question_ids_json)"
                " WHERE value = ?)",
                (question_id,),
            )
            conn.execute("DELETE FROM questions WHERE id = ?", (question_id,))

    def report_question(self, question_id: str, reason: str = "") -> dict[str, Any]:
        """Record a learner report for one question and flag it for review.

        Args:
            question_id: Question being reported.
            reason: Optional free-text reason (truncated to 500 characters).

        Returns:
            The stored report row as a dict (``id``, ``question_id``,
            ``course_id``, ``reason``, ``created_at``).

        Raises:
            LookupError: No such question.
        """
        question = self._questions.get(question_id)
        report_id = new_id("qr")
        created_at = utcnow()
        clean_reason = str(reason or "")[:500]
        with self._db.transaction() as conn:
            conn.execute(
                "INSERT INTO question_reports (id, question_id, course_id, reason, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (report_id, question_id, question.course_id, clean_reason, created_at),
            )
            conn.execute("UPDATE questions SET flagged = 1 WHERE id = ?", (question_id,))
        return {
            "id": report_id,
            "question_id": question_id,
            "course_id": question.course_id,
            "reason": clean_reason,
            "created_at": created_at,
        }

    def replace_note_and_questions(
        self,
        course_id: str,
        topic_id: str,
        note: Note,
        questions: Sequence[Question],
    ) -> tuple[Note, list[Question]]:
        """Persist an accepted single-topic regeneration proposal.

        Submitted sessions keep their frozen results snapshots; only
        unsubmitted sessions referencing the topic's replaced questions are
        removed.
        """
        from ...llm.prompts import PROMPT_VERSION

        self._require_topic(course_id, topic_id)
        stored_note = Note(
            topic_id=topic_id,
            summary=note.summary,
            key_points=tuple(note.key_points),
            diagram=note.diagram,
            gaps=note.gaps,
            timestamps=note.timestamps,
            prompt_version=note.prompt_version or PROMPT_VERSION,
            sections=note.sections,
            examples=note.examples,
        )
        normalized: list[Question] = []
        for question in questions:
            normalized.append(
                Question(
                    id=question.id,
                    course_id=course_id,
                    topic_id=topic_id,
                    origin=question.origin,
                    type=question.type,
                    prompt=question.prompt,
                    options=tuple(question.options),
                    answer=question.answer,
                    explanation=question.explanation,
                    difficulty=question.difficulty,
                    source_ref=question.source_ref,
                )
            )
        with self._db.transaction() as conn:
            conn.execute(
                "DELETE FROM quiz_sessions WHERE submitted_at IS NULL"
                " AND (answers_json IS NULL OR trim(answers_json) IN ('', '{}'))"
                " AND EXISTS (SELECT 1 FROM json_each(quiz_sessions.question_ids_json)"
                " WHERE value IN (SELECT id FROM questions WHERE topic_id = ?))",
                (topic_id,),
            )
            conn.execute("DELETE FROM questions WHERE topic_id = ?", (topic_id,))
        self._notes.upsert(stored_note, overwrite_manual=True)
        if normalized:
            self._questions.add_many(normalized, stored_note.prompt_version or PROMPT_VERSION)
        final_note = self._notes.get(topic_id) or stored_note
        final_questions = [
            question
            for question in self._questions.list_for_course(course_id)
            if question.topic_id == topic_id
        ]
        return final_note, final_questions

    def list_questions_with_meta(self, course_id: str) -> list[Question]:
        """Questions for a course (convenience wrapper for routes/tests)."""
        return self._questions.list_for_course(course_id)
