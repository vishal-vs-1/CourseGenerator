"""Manual curation routes: topics, notes, questions, single-topic regeneration."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...domain.enums import QuestionOrigin, QuestionType
from ...domain.models import Note, NoteExample, NoteSection, Question
from ...storage.repos.common import new_id
from ...storage.repos.curation import CurationRepository
from ..deps import AppContainer
from ..serializers import _note_json, _question_json


class _TopicPatch(BaseModel):
    """PATCH /api/courses/{id}/topics/{tid} body."""

    title: str | None = None
    summary: str | None = None


class _ReorderBody(BaseModel):
    """POST /api/courses/{id}/topics/reorder body."""

    topic_ids: list[str]


class _MergePreviewBody(BaseModel):
    """POST /api/courses/{id}/topics/merge/preview body."""

    source_topic_id: str
    target_topic_id: str


class _MergeBody(_MergePreviewBody):
    """POST /api/courses/{id}/topics/merge body."""

    content_mode: str = "combine"
    personal_notes_mode: str = "preserve_both"


class _NoteSectionBody(BaseModel):
    """One note section in a manual note edit."""

    heading: str
    body: str


class _NoteExampleBody(BaseModel):
    """One worked example in a manual note edit."""

    title: str
    body: str


class _NoteUpdateBody(BaseModel):
    """PUT /api/courses/{id}/topics/{tid}/note body or regenerate proposal note."""

    summary: str | None = None
    key_points: list[str] | None = None
    sections: list[_NoteSectionBody] | None = None
    examples: list[_NoteExampleBody] | None = None
    diagram: dict[str, str] | None = None
    gaps: dict[str, list[str]] | None = None
    timestamps: list[dict[str, str]] | None = None
    prompt_version: str | None = None


class _QuestionPatchBody(BaseModel):
    """PATCH /api/questions/{qid} body."""

    prompt: str | None = None
    options: list[str] | None = None
    answer: str | None = None
    explanation: str | None = None
    difficulty: int | None = Field(default=None, ge=1, le=5)
    flagged: bool | None = None
    topic_id: str | None = None


class _QuestionReportBody(BaseModel):
    """POST /api/questions/{qid}/report body."""

    reason: str = ""


class _ProposedQuestion(BaseModel):
    """One proposed question returned by preview and echoed on accept."""

    id: str | None = None
    origin: str = "video"
    type: str = "mcq"
    prompt: str
    options: list[str] = Field(default_factory=list)
    answer: str
    explanation: str = ""
    difficulty: int = Field(default=2, ge=1, le=5)
    topic_id: str | None = None


class _AcceptBody(BaseModel):
    """POST /api/courses/{id}/topics/{tid}/regenerate/accept body."""

    note: _NoteUpdateBody
    questions: list[_ProposedQuestion] = Field(default_factory=list)


class _RegenerateBody(BaseModel):
    """POST /api/courses/{id}/topics/{tid}/regenerate body."""

    instruction: str = Field(default="", max_length=2000)


def _note_from_body(topic_id: str, body: _NoteUpdateBody, *, default_version: str) -> Note:
    """Validate a proposed note body into a domain Note."""
    summary = (body.summary or "").strip()
    if not summary:
        raise ValueError("note summary must not be empty")
    return Note(
        topic_id=topic_id,
        summary=summary,
        key_points=tuple(body.key_points or ()),
        diagram=body.diagram,
        gaps=body.gaps or {},
        timestamps=tuple(body.timestamps or ()),
        prompt_version=body.prompt_version or default_version,
        sections=tuple(
            NoteSection(heading=section.heading, body=section.body)
            for section in (body.sections or ())
        ),
        examples=tuple(
            NoteExample(title=example.title, body=example.body) for example in (body.examples or ())
        ),
    )


def _questions_from_body(
    course_id: str, topic_id: str, items: list[_ProposedQuestion]
) -> list[Question]:
    """Validate proposed question bodies into domain Question objects."""
    normalized: list[Question] = []
    for index, item in enumerate(items):
        try:
            origin = QuestionOrigin(item.origin)
        except ValueError as exc:
            raise ValueError(f"invalid question origin: {item.origin}") from exc
        try:
            qtype = QuestionType(item.type)
        except ValueError as exc:
            raise ValueError(f"invalid question type: {item.type}") from exc
        qid = (item.id or "").strip() or _new_question_id()
        if not qid.startswith("q_"):
            qid = _new_question_id()
        normalized.append(
            Question(
                id=qid,
                course_id=course_id,
                topic_id=topic_id,
                origin=origin,
                type=qtype,
                prompt=item.prompt.strip() or f"Question {index + 1}",
                options=tuple(option.strip() for option in item.options if option.strip()),
                answer=item.answer.strip(),
                explanation=item.explanation,
                difficulty=item.difficulty,
                source_ref=None,
            )
        )
    return normalized


def _new_question_id() -> str:
    """Generate a fresh question id."""
    return new_id("q")


def build_curation_router(container: AppContainer) -> APIRouter:
    """Create the manual curation and single-topic regeneration route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing topic/note/question curation endpoints.
    """
    router = APIRouter()
    curation = CurationRepository(container.db)

    @router.patch("/api/courses/{course_id}/topics/{topic_id}")
    def api_update_topic(course_id: str, topic_id: str, body: _TopicPatch) -> dict[str, Any]:
        """Rename a topic and/or edit its summary."""
        container.courses.get(course_id)
        topic = curation.update_topic(course_id, topic_id, title=body.title, summary=body.summary)
        return {"topic": topic}

    @router.post("/api/courses/{course_id}/topics/reorder")
    def api_reorder_topics(course_id: str, body: _ReorderBody) -> dict[str, Any]:
        """Persist a full outline reorder."""
        container.courses.get(course_id)
        positions = curation.reorder_topics(course_id, body.topic_ids)
        return {"topics": positions}

    @router.post("/api/courses/{course_id}/topics/merge/preview")
    def api_preview_merge(course_id: str, body: _MergePreviewBody) -> dict[str, Any]:
        """Preview merge impact counts without mutating the database."""
        container.courses.get(course_id)
        return curation.preview_merge(course_id, body.source_topic_id, body.target_topic_id)

    @router.post("/api/courses/{course_id}/topics/merge")
    def api_merge_topics(course_id: str, body: _MergeBody) -> dict[str, Any]:
        """Merge source topic into target and return topic + undo snapshot ids."""
        container.courses.get(course_id)
        result = curation.merge_topics_with_snapshot(
            course_id,
            body.source_topic_id,
            body.target_topic_id,
            content_mode=body.content_mode,
            personal_notes_mode=body.personal_notes_mode,
        )
        return {"topic_id": result["topic_id"], "merge_id": result["merge_id"]}

    @router.post("/api/courses/{course_id}/topics/merge/{merge_id}/undo")
    def api_undo_merge(course_id: str, merge_id: str) -> dict[str, Any]:
        """Restore a previous topic merge from its pre-merge snapshot."""
        container.courses.get(course_id)
        source_id = curation.undo_topic_merge(course_id, merge_id)
        return {"ok": True, "topic_id": source_id}

    @router.delete("/api/courses/{course_id}/topics/{topic_id}")
    def api_delete_topic(course_id: str, topic_id: str) -> dict[str, Any]:
        """Delete a topic; notes/highlights/bookmarks cascade."""
        container.courses.get(course_id)
        curation.delete_topic(course_id, topic_id)
        return {"ok": True}

    @router.put("/api/courses/{course_id}/topics/{topic_id}/note")
    def api_update_note(course_id: str, topic_id: str, body: _NoteUpdateBody) -> dict[str, Any]:
        """Save manual note edits (stamps edited_at so rebuilds preserve them)."""
        container.courses.get(course_id)
        fields = body.model_fields_set
        kwargs: dict[str, Any] = {}
        if "summary" in fields:
            kwargs["summary"] = body.summary
        if "key_points" in fields:
            kwargs["key_points"] = [point for point in (body.key_points or [])]
        if "sections" in fields:
            kwargs["sections"] = [
                NoteSection(heading=section.heading, body=section.body)
                for section in (body.sections or [])
            ]
        if "examples" in fields:
            kwargs["examples"] = [
                NoteExample(title=example.title, body=example.body)
                for example in (body.examples or [])
            ]
        if "diagram" in fields:
            kwargs["diagram"] = body.diagram
        if "gaps" in fields:
            kwargs["gaps"] = body.gaps or {}
        if "timestamps" in fields:
            kwargs["timestamps"] = body.timestamps or []
        note = curation.update_note(course_id, topic_id, **kwargs)
        return {"note": _note_json(note)}

    @router.patch("/api/questions/{question_id}")
    def api_update_question(question_id: str, body: _QuestionPatchBody) -> dict[str, Any]:
        """Edit a question's prompt/options/answer/explanation/difficulty/flag/topic."""
        fields = body.model_fields_set
        kwargs: dict[str, Any] = {}
        for name in ("prompt", "options", "answer", "explanation", "difficulty", "flagged"):
            if name in fields:
                kwargs[name] = getattr(body, name)
        if "topic_id" in fields:
            kwargs["topic_id"] = body.topic_id
        question = curation.update_question(question_id, **kwargs)
        return {"question": _question_json(question)}

    @router.delete("/api/questions/{question_id}")
    def api_delete_question(question_id: str) -> dict[str, Any]:
        """Delete a question and its stats; sessions/drafts are preserved."""
        affected = curation.delete_question(question_id)
        return {"ok": True, "affected_sessions": affected}

    @router.post("/api/questions/{question_id}/report")
    def api_report_question(
        question_id: str, body: _QuestionReportBody | None = None
    ) -> dict[str, Any]:
        """Record a learner report and flag the question for review."""
        reason = body.reason if body is not None else ""
        curation.report_question(question_id, reason)
        return {"ok": True, "flagged": True}

    @router.post("/api/courses/{course_id}/topics/{topic_id}/regenerate")
    def api_regenerate_topic(
        course_id: str,
        topic_id: str,
        preview: bool = False,
        body: _RegenerateBody | None = None,
    ) -> dict[str, Any]:
        """Preview or apply single-topic regeneration (preview=true mutates nothing)."""
        container.courses.get(course_id)
        instruction = body.instruction if body is not None else ""
        result = container.builder.preview_topic_regenerate(
            course_id, topic_id, instruction=instruction
        )
        if preview:
            return {
                "preview": True,
                "topic": {"id": result["topic"].id, "title": result["topic"].title},
                "current_note": (
                    _note_json(result["current_note"]) if result["current_note"] else None
                ),
                "proposed_note": _note_json(result["proposed_note"]),
                "current_questions": [
                    _question_json(question) for question in result["current_questions"]
                ],
                "proposed_questions": [
                    _question_json(question) for question in result["proposed_questions"]
                ],
            }
        note, questions = curation.replace_note_and_questions(
            course_id, topic_id, result["proposed_note"], result["proposed_questions"]
        )
        return {
            "note": _note_json(note),
            "questions": [_question_json(question) for question in questions],
            "previous_version": curation.previous_version_info(course_id, topic_id),
        }

    @router.post("/api/courses/{course_id}/topics/{topic_id}/regenerate/accept")
    def api_accept_regeneration(course_id: str, topic_id: str, body: _AcceptBody) -> dict[str, Any]:
        """Persist a previewed proposal without another model call."""
        container.courses.get(course_id)
        from ...llm.prompts import PROMPT_VERSION

        note = _note_from_body(topic_id, body.note, default_version=PROMPT_VERSION)
        questions = _questions_from_body(course_id, topic_id, body.questions)
        saved_note, saved_questions = curation.replace_note_and_questions(
            course_id, topic_id, note, questions
        )
        return {
            "note": _note_json(saved_note),
            "questions": [_question_json(question) for question in saved_questions],
            "previous_version": curation.previous_version_info(course_id, topic_id),
        }

    @router.get("/api/courses/{course_id}/topics/{topic_id}/regenerate/previous")
    def api_previous_topic_version(course_id: str, topic_id: str) -> dict[str, Any]:
        """Report whether the topic has one stored previous version for Redo."""
        container.courses.get(course_id)
        return curation.previous_version_info(course_id, topic_id)

    @router.post("/api/courses/{course_id}/topics/{topic_id}/regenerate/redo")
    def api_redo_topic_version(course_id: str, topic_id: str) -> dict[str, Any]:
        """Swap the topic's current note/questions with the stored previous version."""
        container.courses.get(course_id)
        note, questions = curation.restore_previous_version(course_id, topic_id)
        return {
            "note": _note_json(note) if note is not None else None,
            "questions": [_question_json(question) for question in questions],
            "previous_version": curation.previous_version_info(course_id, topic_id),
        }

    return router
