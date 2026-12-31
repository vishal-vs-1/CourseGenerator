"""JSON payload serializers shared by the web API routers.

Map domain objects (citations, jobs, sources, notes, questions, topics, and
playlist batches) to the exact JSON contracts the SPA consumes. Helpers are
pure payload builders; persistence and business rules stay in repositories and
services.

Boundaries:
- No database writes or business rules.
- ``_source_payload`` consults the media helper only to add ``file_url``.
"""

from __future__ import annotations

from typing import Any

from ..domain.answers import is_rubric_answer, short_answer_matches
from ..domain.enums import QuestionType
from ..domain.note_blocks import block_to_dict
from .deps import AppContainer
from .media import source_file_url


def _citation_json(ref: Any) -> dict[str, Any] | None:
    """Serialize a SourceCitation (or None) for the API."""
    if ref is None:
        return None
    return {
        "source_id": ref.source_id,
        "kind": ref.kind.value,
        "ts": ref.ts,
        "page": ref.page,
        "excerpt": ref.excerpt,
    }


def _ts_to_seconds(ts: str | None) -> int | None:
    """Parse a stored ``m:ss`` / ``h:mm:ss`` citation timestamp to seconds."""
    if not ts:
        return None
    total = 0.0
    for part in ts.split(":"):
        try:
            total = total * 60 + float(part)
        except ValueError:
            return None
    return int(total)


def _batch_json(batch: Any) -> dict[str, Any]:
    """Serialize playlist-batch progress for the course page.

    ``registered`` counts items already handed to sources (``next_index``);
    ``pending`` is what the feeder still owes. Without this, only the first
    chunk exists as sources and the queued batches look like they vanished.
    """
    return {
        "id": batch.id,
        "batch_size": batch.batch_size,
        "total": batch.total,
        "registered": batch.next_index,
        "pending": batch.total - batch.next_index,
        "running": len(batch.current_source_ids),
    }


def _job_json(job: Any) -> dict[str, Any] | None:
    """Serialize a pipeline Job (or None) for the API."""
    if job is None:
        return None
    return {
        "id": job.id,
        "state": job.state.value,
        "retry_count": job.retry_count,
        "error": job.error,
        "claimed_at": job.claimed_at,
        "next_attempt_at": job.next_attempt_at,
    }


def _source_json(source: Any, job: Any = None) -> dict[str, Any]:
    """Serialize a Source with its latest Job for the API."""
    return {
        "id": source.id,
        "course_id": source.course_id,
        "kind": source.kind.value,
        "title": source.title,
        "location": source.location,
        "duration_s": source.duration_s,
        "page_count": source.page_count,
        "page_start": source.page_start,
        "page_end": source.page_end,
        "job": _job_json(job),
    }


def _source_payload(container: AppContainer, source: Any, job: Any = None) -> dict[str, Any]:
    """Serialize a source with its local file URL when the file exists."""
    payload = _source_json(source, job)
    payload["file_url"] = source_file_url(container, source.course_id, source)
    return payload


def _question_json(question: Any) -> dict[str, Any]:
    """Serialize a quiz Question for the API (no source references).

    Assessment metadata is always emitted with safe legacy defaults so the SPA
    has a stable contract for both new and old rows.
    """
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
        "difficulty": question.difficulty,
        "flagged": bool(getattr(question, "flagged", False)),
        "edited": bool(getattr(question, "edited_at", None)),
        "category": str(getattr(question, "category", "") or ""),
        "objective": str(getattr(question, "objective", "") or ""),
        "objective_id": str(getattr(question, "objective_id", "") or ""),
        "section": str(getattr(question, "section", "") or ""),
        "section_id": str(getattr(question, "section_id", "") or ""),
        "accepted_answers": list(getattr(question, "accepted_answers", ()) or ()),
        "grading": str(getattr(question, "grading", "exact") or "exact"),
        "rubric": list(getattr(question, "rubric", ()) or ()),
        "option_feedback": dict(getattr(question, "option_feedback", {}) or {}),
    }


def _topic_json(topic: Any) -> dict[str, Any]:
    """Serialize a merged CourseTopic for the API (plain subtopic texts only)."""
    return {
        "id": topic.id,
        "course_id": topic.course_id,
        "title": topic.title,
        "summary": topic.summary,
        "position": topic.position,
        "subtopics": [{"text": subtopic.text} for subtopic in topic.subtopics],
    }


def _answers_match(question: Any, chosen: str) -> bool:
    """Grade one submitted answer.

    MCQ/true-false compare exact option text. Exact-graded typed answers use
    the forgiving rules in ``domain/answers.py`` including stored
    ``accepted_answers``. Rubric-graded short answers are never auto-graded
    through the string matcher.
    """
    if question.type is QuestionType.SHORT:
        if is_rubric_answer(getattr(question, "grading", "exact")):
            return False
        return short_answer_matches(
            str(question.answer),
            chosen,
            accepted_answers=getattr(question, "accepted_answers", ()) or (),
        )
    return bool(chosen == question.answer)


def _review_state_json(state: Any) -> dict[str, Any]:
    """Serialize a ReviewState for spaced-repetition payloads."""
    return {
        "ease_factor": state.ease_factor,
        "interval_days": state.interval_days,
        "repetitions": state.repetitions,
        "next_review_at": state.next_review_at,
        "last_rating": state.last_rating,
    }


def _note_json(note: Any) -> dict[str, Any]:
    """Serialize a generated Note for the API.

    New optional section keys are included only when present so legacy notes
    keep their existing API payload shape.
    """
    sections: list[dict[str, Any]] = []
    for section in note.sections:
        payload: dict[str, Any] = {"heading": section.heading, "body": section.body}
        if getattr(section, "id", ""):
            payload["id"] = section.id
        if getattr(section, "subtopic", ""):
            payload["subtopic"] = section.subtopic
        examples = list(getattr(section, "examples", ()) or ())
        if examples:
            payload["examples"] = [
                {"title": example.title, "body": example.body} for example in examples
            ]
        diagram = getattr(section, "diagram", None)
        if diagram:
            payload["diagram"] = diagram
        if getattr(section, "visual_html", ""):
            payload["visual_html"] = section.visual_html
        if getattr(section, "visual_caption", ""):
            payload["visual_caption"] = section.visual_caption
        blocks = list(getattr(section, "blocks", ()) or ())
        if blocks:
            payload["blocks"] = [block_to_dict(block) for block in blocks]
        sections.append(payload)
    return {
        "topic_id": note.topic_id,
        "summary": note.summary,
        "sections": sections,
        "examples": [{"title": example.title, "body": example.body} for example in note.examples],
        "key_points": list(note.key_points),
        "diagram": note.diagram,
        "prompt_version": note.prompt_version,
        "edited": bool(getattr(note, "edited_at", None)),
    }
