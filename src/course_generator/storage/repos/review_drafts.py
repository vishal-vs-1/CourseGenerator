"""Unpublished review-draft persistence for blocked or failed topic reviews.

Responsibilities:
- Store one recoverable draft (note + generated questions + review metadata) per
  topic whose reviewed output could not be published.
- Round-trip complete ``Note`` and ``Question`` domain objects through JSON
  without dropping section, block, diagram, feedback, or provenance fields.
- Provide atomic upsert, lookup, per-course listing, and deletion.

Boundaries:
- No review logic or LLM calls; ``courses.build`` owns when drafts are written
  or promoted, and drafts cascade when their topic or course is deleted.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from ...domain.enums import QuestionOrigin, QuestionType
from ...domain.models import Note, NoteBlock, NoteExample, NoteSection, Question
from ..db import Database
from .common import _citation_from_json, _citation_to_json, utcnow


@dataclass(frozen=True)
class ReviewDraft:
    """Recoverable unpublished content for one topic.

    Attributes:
        topic_id: Topic the draft belongs to.
        course_id: Course the topic (and draft) belongs to.
        note: Attempted generated/reviewed study note.
        questions: Attempted generated questions for the topic.
        review: Optional metadata such as ``mode``, ``status``, ``issues``, and
            ``error`` from the last failed/blocked review pass.
        created_at: UTC timestamp of the first draft save.
        updated_at: UTC timestamp of the latest draft save.
    """

    topic_id: str
    course_id: str
    note: Note
    questions: tuple[Question, ...]
    review: dict[str, Any] | None
    created_at: str
    updated_at: str


def _block_to_dict(block: NoteBlock) -> dict[str, Any]:
    """Serialize every ``NoteBlock`` field so drafts round-trip exactly."""
    return {
        "id": block.id,
        "type": block.type,
        "text": block.text,
        "title": block.title,
        "variant": block.variant,
        "language": block.language,
        "code": block.code,
        "headers": list(block.headers),
        "rows": [list(row) for row in block.rows],
        "visual_html": block.visual_html,
        "visual_caption": block.visual_caption,
        "diagram": block.diagram,
        "question": block.question,
        "answer": block.answer,
    }


def _block_from_dict(item: dict[str, Any]) -> NoteBlock:
    """Rebuild a ``NoteBlock`` defensively from stored draft JSON."""
    raw_headers = item.get("headers")
    headers = tuple(str(value) for value in raw_headers) if isinstance(raw_headers, list) else ()
    raw_rows = item.get("rows")
    rows: list[tuple[str, ...]] = []
    if isinstance(raw_rows, list):
        for row in raw_rows:
            if isinstance(row, list):
                rows.append(tuple(str(value) for value in row))
    raw_diagram = item.get("diagram")
    diagram = (
        {str(key): value for key, value in raw_diagram.items()}
        if isinstance(raw_diagram, dict)
        else None
    )
    return NoteBlock(
        id=str(item.get("id") or ""),
        type=str(item.get("type") or "paragraph"),
        text=str(item.get("text") or ""),
        title=str(item.get("title") or ""),
        variant=str(item.get("variant") or ""),
        language=str(item.get("language") or ""),
        code=str(item.get("code") or ""),
        headers=headers,
        rows=tuple(rows),
        visual_html=str(item.get("visual_html") or ""),
        visual_caption=str(item.get("visual_caption") or ""),
        diagram=diagram,
        question=str(item.get("question") or ""),
        answer=str(item.get("answer") or ""),
    )


def _section_to_dict(section: NoteSection) -> dict[str, Any]:
    """Serialize every ``NoteSection`` field, including ordered blocks."""
    return {
        "id": section.id,
        "heading": section.heading,
        "body": section.body,
        "subtopic": section.subtopic,
        "examples": [
            {"title": example.title, "body": example.body} for example in section.examples
        ],
        "diagram": section.diagram,
        "visual_html": section.visual_html,
        "visual_caption": section.visual_caption,
        "blocks": [_block_to_dict(block) for block in section.blocks],
    }


def _section_from_dict(item: dict[str, Any]) -> NoteSection:
    """Rebuild a ``NoteSection`` defensively from stored draft JSON."""
    raw_examples = item.get("examples")
    examples = tuple(
        NoteExample(
            title=str(example.get("title") or ""),
            body=str(example.get("body") or ""),
        )
        for example in (raw_examples if isinstance(raw_examples, list) else [])
        if isinstance(example, dict)
    )
    raw_diagram = item.get("diagram")
    diagram = (
        {str(key): str(value) for key, value in raw_diagram.items()}
        if isinstance(raw_diagram, dict)
        else None
    )
    raw_blocks = item.get("blocks")
    blocks = tuple(
        _block_from_dict(entry)
        for entry in (raw_blocks if isinstance(raw_blocks, list) else [])
        if isinstance(entry, dict)
    )
    return NoteSection(
        heading=str(item.get("heading") or ""),
        body=str(item.get("body") or ""),
        id=str(item.get("id") or ""),
        subtopic=str(item.get("subtopic") or ""),
        examples=examples,
        diagram=diagram,
        visual_html=str(item.get("visual_html") or ""),
        visual_caption=str(item.get("visual_caption") or ""),
        blocks=blocks,
    )


def _note_to_dict(note: Note) -> dict[str, Any]:
    """Serialize every ``Note`` field for draft storage."""
    return {
        "topic_id": note.topic_id,
        "summary": note.summary,
        "key_points": list(note.key_points),
        "diagram": note.diagram,
        "gaps": {str(key): [str(item) for item in values] for key, values in note.gaps.items()},
        "timestamps": [dict(item) for item in note.timestamps],
        "prompt_version": note.prompt_version,
        "sections": [_section_to_dict(section) for section in note.sections],
        "examples": [{"title": example.title, "body": example.body} for example in note.examples],
        "edited_at": note.edited_at,
    }


def _note_from_dict(data: dict[str, Any]) -> Note:
    """Rebuild a full ``Note`` defensively from stored draft JSON."""
    raw_key_points = data.get("key_points")
    key_points = (
        tuple(str(item) for item in raw_key_points) if isinstance(raw_key_points, list) else ()
    )
    raw_diagram = data.get("diagram")
    diagram = (
        {str(key): str(value) for key, value in raw_diagram.items()}
        if isinstance(raw_diagram, dict)
        else None
    )
    raw_gaps = data.get("gaps")
    gaps: dict[str, list[str]] = {}
    if isinstance(raw_gaps, dict):
        for key, values in raw_gaps.items():
            if isinstance(values, list):
                gaps[str(key)] = [str(item) for item in values]
    raw_timestamps = data.get("timestamps")
    timestamps = tuple(
        {str(key): str(value) for key, value in item.items()}
        for item in (raw_timestamps if isinstance(raw_timestamps, list) else [])
        if isinstance(item, dict)
    )
    raw_sections = data.get("sections")
    sections = tuple(
        _section_from_dict(item)
        for item in (raw_sections if isinstance(raw_sections, list) else [])
        if isinstance(item, dict)
    )
    raw_examples = data.get("examples")
    examples = tuple(
        NoteExample(
            title=str(example.get("title") or ""),
            body=str(example.get("body") or ""),
        )
        for example in (raw_examples if isinstance(raw_examples, list) else [])
        if isinstance(example, dict)
    )
    raw_edited_at = data.get("edited_at")
    return Note(
        topic_id=str(data.get("topic_id") or ""),
        summary=str(data.get("summary") or ""),
        key_points=key_points,
        diagram=diagram,
        gaps=gaps,
        timestamps=timestamps,
        prompt_version=str(data.get("prompt_version") or ""),
        sections=sections,
        examples=examples,
        edited_at=str(raw_edited_at) if raw_edited_at is not None else None,
    )


def _question_to_dict(question: Question) -> dict[str, Any]:
    """Serialize every ``Question`` field for draft storage."""
    return {
        "id": question.id,
        "course_id": question.course_id,
        "topic_id": question.topic_id,
        "origin": question.origin.value,
        "type": question.type.value,
        "prompt": question.prompt,
        "options": list(question.options),
        "answer": question.answer,
        "explanation": question.explanation,
        "difficulty": int(question.difficulty),
        "source_ref": (
            _citation_to_json(question.source_ref) if question.source_ref is not None else None
        ),
        "flagged": bool(question.flagged),
        "edited_at": question.edited_at,
        "category": question.category,
        "objective": question.objective,
        "section": question.section,
        "accepted_answers": list(question.accepted_answers),
        "grading": question.grading,
        "rubric": list(question.rubric),
        "option_feedback": {
            str(key): str(value) for key, value in question.option_feedback.items()
        },
        "section_id": question.section_id,
        "objective_id": question.objective_id,
    }


def _question_from_dict(data: dict[str, Any]) -> Question:
    """Rebuild a full ``Question`` defensively from stored draft JSON."""
    raw_options = data.get("options")
    options = tuple(str(item) for item in raw_options) if isinstance(raw_options, list) else ()
    raw_ref = data.get("source_ref")
    source_ref = _citation_from_json(raw_ref) if isinstance(raw_ref, dict) else None
    raw_accepted = data.get("accepted_answers")
    accepted_answers = (
        tuple(str(item) for item in raw_accepted) if isinstance(raw_accepted, list) else ()
    )
    raw_rubric = data.get("rubric")
    rubric = tuple(str(item) for item in raw_rubric) if isinstance(raw_rubric, list) else ()
    raw_feedback = data.get("option_feedback")
    option_feedback = (
        {str(key): str(value) for key, value in raw_feedback.items()}
        if isinstance(raw_feedback, dict)
        else {}
    )
    raw_topic = data.get("topic_id")
    raw_edited_at = data.get("edited_at")
    raw_difficulty = data.get("difficulty")
    return Question(
        id=str(data.get("id") or ""),
        course_id=str(data.get("course_id") or ""),
        topic_id=str(raw_topic) if raw_topic is not None else None,
        origin=QuestionOrigin(str(data.get("origin") or QuestionOrigin.VIDEO.value)),
        type=QuestionType(str(data.get("type") or QuestionType.MCQ.value)),
        prompt=str(data.get("prompt") or ""),
        options=options,
        answer=str(data.get("answer") or ""),
        explanation=str(data.get("explanation") or ""),
        difficulty=int(raw_difficulty) if raw_difficulty is not None else 0,
        source_ref=source_ref,
        flagged=bool(data.get("flagged", False)),
        edited_at=str(raw_edited_at) if raw_edited_at is not None else None,
        category=str(data.get("category") or ""),
        objective=str(data.get("objective") or ""),
        section=str(data.get("section") or ""),
        accepted_answers=accepted_answers,
        grading=str(data.get("grading") or "exact"),
        rubric=rubric,
        option_feedback=option_feedback,
        section_id=str(data.get("section_id") or ""),
        objective_id=str(data.get("objective_id") or ""),
    )


def _decode_review(raw: object) -> dict[str, Any] | None:
    """Parse the nullable review metadata JSON column safely."""
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


class ReviewDraftRepository:
    """CRUD for unpublished topic review drafts."""

    def __init__(self, db: Database) -> None:
        """Bind the repository to an open database."""
        self._db = db

    def save(
        self,
        topic_id: str,
        course_id: str,
        note: Note,
        questions: Sequence[Question],
        review: dict[str, Any] | None = None,
    ) -> None:
        """Insert or update one topic draft, preserving its original creation time.

        Args:
            topic_id: Topic the draft belongs to (foreign-key checked).
            course_id: Course the topic belongs to.
            note: Attempted note content to keep unpublished.
            questions: Attempted topic questions to keep unpublished.
            review: Optional status/issue/error metadata for the draft.
        """
        now = utcnow()
        note_json = json.dumps(_note_to_dict(note), ensure_ascii=False)
        questions_json = json.dumps(
            [_question_to_dict(question) for question in questions], ensure_ascii=False
        )
        review_json = json.dumps(review, ensure_ascii=False) if review is not None else None
        with self._db.transaction() as conn:
            # ON CONFLICT leaves created_at untouched so retries keep the
            # original draft timestamp while refreshing updated_at.
            conn.execute(
                "INSERT INTO review_drafts"
                " (topic_id, course_id, note_json, questions_json, review_json,"
                "  created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(topic_id) DO UPDATE SET"
                "  course_id = excluded.course_id,"
                "  note_json = excluded.note_json,"
                "  questions_json = excluded.questions_json,"
                "  review_json = excluded.review_json,"
                "  updated_at = excluded.updated_at",
                (topic_id, course_id, note_json, questions_json, review_json, now, now),
            )

    def get(self, topic_id: str) -> ReviewDraft | None:
        """Fetch one topic's draft, or None when no draft exists."""
        row = self._db.query_one("SELECT * FROM review_drafts WHERE topic_id = ?", (topic_id,))
        return self._draft_from_row(row) if row is not None else None

    def list_for_course(self, course_id: str) -> list[ReviewDraft]:
        """All drafts for one course, most recently updated first."""
        rows = self._db.query(
            "SELECT * FROM review_drafts WHERE course_id = ? ORDER BY updated_at DESC, topic_id",
            (course_id,),
        )
        return [self._draft_from_row(row) for row in rows]

    def delete(self, topic_id: str) -> bool:
        """Delete one topic's draft; returns True when a row was removed."""
        cursor = self._db.execute("DELETE FROM review_drafts WHERE topic_id = ?", (topic_id,))
        return bool(cursor.rowcount)

    @staticmethod
    def _draft_from_row(row: sqlite3.Row) -> ReviewDraft:
        """Deserialize one stored draft row into a ``ReviewDraft``."""
        note = _note_from_dict(json.loads(str(row["note_json"])))
        raw_questions = json.loads(str(row["questions_json"] or "[]"))
        questions = tuple(
            _question_from_dict(item)
            for item in (raw_questions if isinstance(raw_questions, list) else [])
            if isinstance(item, dict)
        )
        return ReviewDraft(
            topic_id=str(row["topic_id"]),
            course_id=str(row["course_id"]),
            note=note,
            questions=questions,
            review=_decode_review(row["review_json"]),
            created_at=str(row["created_at"]),
            updated_at=str(row["updated_at"]),
        )
