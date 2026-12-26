"""Course CRUD, settings, detail, notes, references, and export routes.

Owns the ``/api/courses`` collection and per-course content endpoints that are
not source ingestion, builds, or quiz practice. Handlers validate via
repositories, delegate progress/read models to ``progress``/``serializers``,
and return the exact JSON payload contracts consumed by the SPA.

Boundaries:
- No pipeline or worker logic; only repository/service calls.
- Routes receive dependencies through the ``AppContainer`` closure.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Annotated, Any

from fastapi import APIRouter, File, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from ...courses.duplicates import find_duplicate_topics
from ...domain.enums import SourceKind
from ...exporter import dump_course, import_course
from ...render.anki import render_anki, render_anki_tsv
from ...render.docx import render_docx
from ...render.html import render_html
from ...render.markdown import render_notes, render_quiz
from ...render.obsidian import render_obsidian_zip
from ..deps import AppContainer
from ..media import remove_source_files, source_file_url
from ..progress import (
    COURSE_LEARNING_STAT_FIELDS,
    course_progress,
    course_summary,
    generation_info,
    topic_status_data,
)
from ..serializers import (
    _batch_json,
    _note_json,
    _source_payload,
    _topic_json,
    _ts_to_seconds,
)

logger = logging.getLogger(__name__)


def _export_stem(title: str, fallback: str) -> str:
    """Filesystem-safe ASCII stem for export download filenames."""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", title).strip("-")
    return cleaned[:60] or fallback


def _course_meta_json(course: Any) -> dict[str, Any]:
    """Library metadata fields shared by course list, detail, and patch payloads."""
    return {
        "favorite": bool(course.favorite),
        "pinned": bool(course.pinned),
        "archived": course.archived_at is not None,
        "folder": course.folder,
        "cover_color": course.cover_color,
    }


def _detail_topic_json(topic: Any, progress_item: dict[str, Any], has_note: bool) -> dict[str, Any]:
    """Course-detail topic summary with full per-topic learning stats.

    Args:
        topic: Merged course topic row.
        progress_item: Per-topic progress dict (status/accuracy/counts/quiz).
        has_note: Whether a stored note exists for the topic.

    Returns:
        TopicSummary-shaped mapping including topic quiz scope stats.
    """
    return {
        "id": topic.id,
        "title": topic.title,
        "summary": topic.summary,
        "position": topic.position,
        "subtopics": len(topic.subtopics),
        "has_note": has_note,
        "status": progress_item.get("status", "not_started"),
        "reading_status": progress_item.get("reading_status", "not_started"),
        "accuracy": progress_item.get("accuracy"),
        "coverage_pct": progress_item.get("coverage_pct"),
        "answered": progress_item.get("answered", 0),
        "total": progress_item.get("total", 0),
        "mastered": progress_item.get("mastered", 0),
        "missed": progress_item.get("missed", 0),
        "wrong_count": progress_item.get("wrong_count", 0),
        "manually_completed": bool(progress_item.get("manually_completed", False)),
        "read": bool(progress_item.get("read", False)),
        "completed_at": progress_item.get("completed_at"),
        "first_viewed_at": progress_item.get("first_viewed_at"),
        "last_viewed_at": progress_item.get("last_viewed_at"),
        "last_practiced_at": progress_item.get("last_practiced_at"),
        "weak": bool(progress_item.get("weak", False)),
        "topic_quiz_best_score": progress_item.get("topic_quiz_best_score"),
        "topic_quiz_latest_score": progress_item.get("topic_quiz_latest_score"),
        "topic_quiz_best_correct": progress_item.get("topic_quiz_best_correct"),
        "topic_quiz_best_total": progress_item.get("topic_quiz_best_total"),
        "topic_quiz_latest_correct": progress_item.get("topic_quiz_latest_correct"),
        "topic_quiz_latest_total": progress_item.get("topic_quiz_latest_total"),
        "topic_quiz_count": progress_item.get("topic_quiz_count", 0),
    }


class _CourseCreate(BaseModel):
    """POST /api/courses body."""

    title: str
    visual_enabled: bool | None = None
    visual_timing: str | None = None
    visual_height: int | None = None


class _CourseSettings(BaseModel):
    """POST /api/courses/{id}/settings body (per-course switches)."""

    visual_enabled: bool | None = None
    visual_timing: str | None = None
    visual_height: int | None = None


class _CoursePatch(BaseModel):
    """PATCH /api/courses/{id} body: title and library metadata updates."""

    title: str | None = None
    favorite: bool | None = None
    pinned: bool | None = None
    archived: bool | None = None
    folder: str | None = None
    cover_color: str | None = None


class _TopicComplete(BaseModel):
    """PUT /api/courses/{id}/topics/{topic_id}/complete body."""

    completed: bool


class _PersonalNoteBody(BaseModel):
    """PUT /api/courses/{id}/topics/{topic_id}/personal-note body."""

    content: str


def build_courses_router(container: AppContainer) -> APIRouter:
    """Create the course route group bound to wired dependencies.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with all ``/api/courses`` CRUD/content routes registered.
    """
    router = APIRouter()

    @router.get("/api/courses")
    def api_list_courses() -> dict[str, Any]:
        """Course summaries with source/job/topic counts for the dashboard."""
        summaries = []
        for course in container.courses.list():
            rows = container.jobs.list_for_course(course.id)
            counts: dict[str, int] = {}
            for _source, job in rows:
                if job is not None:
                    counts[job.state.value] = counts.get(job.state.value, 0) + 1
            summary = course_summary(container, course.id)
            summaries.append(
                {
                    "id": course.id,
                    "title": course.title,
                    "visual_enabled": course.visual_enabled,
                    "visual_timing": course.visual_timing,
                    "visual_height": course.visual_height,
                    **_course_meta_json(course),
                    "source_count": len(rows),
                    "topic_count": summary["topic_count"],
                    "job_counts": counts,
                    "status": summary["status"],
                    "completed_topics": summary["completed_topics"],
                    **{key: summary[key] for key in COURSE_LEARNING_STAT_FIELDS},
                }
            )
        return {
            "courses": summaries,
            "default_visual_enabled": container.settings.visual_enabled,
        }

    @router.post("/api/courses", status_code=201)
    def api_create_course(body: _CourseCreate) -> dict[str, Any]:
        """Create a course; per-course visual defaults to the server setting."""
        settings = container.settings
        visual = body.visual_enabled if body.visual_enabled is not None else settings.visual_enabled
        timing = body.visual_timing if body.visual_timing is not None else settings.visual_timing
        height = (
            body.visual_height if body.visual_height is not None else settings.visual_max_height
        )
        course = container.courses.create(
            body.title, visual_enabled=visual, visual_timing=timing, visual_height=height
        )
        return {
            "id": course.id,
            "title": course.title,
            "visual_enabled": course.visual_enabled,
            "visual_timing": course.visual_timing,
            "visual_height": course.visual_height,
        }

    @router.post("/api/courses/import", status_code=201)
    def api_import_course(file: Annotated[UploadFile, File()]) -> dict[str, Any]:
        """Import a full-course JSON backup as a new course."""
        settings = container.settings
        raw = file.file.read(settings.max_upload_bytes + 1)
        if len(raw) > settings.max_upload_bytes:
            raise ValueError(
                f"upload exceeds the {settings.max_upload_bytes // (1024 * 1024)} MB limit"
            )
        try:
            snapshot = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"course file is not valid JSON: {exc}") from exc
        new_course_id = import_course(container.db, snapshot)
        course = container.courses.get(new_course_id)
        logger.info("imported course %s (%s)", course.id, course.title)
        return {
            "id": course.id,
            "title": course.title,
            "visual_enabled": course.visual_enabled,
            "visual_timing": course.visual_timing,
            "visual_height": course.visual_height,
        }

    @router.patch("/api/courses/{course_id}")
    def api_patch_course(course_id: str, body: _CoursePatch) -> dict[str, Any]:
        """Update course title and library metadata (favorite/pin/archive/folder/cover)."""
        updates: dict[str, Any] = {}
        if body.title is not None:
            updates["title"] = body.title
        if body.favorite is not None:
            updates["favorite"] = body.favorite
        if body.pinned is not None:
            updates["pinned"] = body.pinned
        if body.archived is not None:
            updates["archived"] = body.archived
        # Folder/cover color accept explicit null to clear; omitted fields stay.
        if "folder" in body.model_fields_set:
            updates["folder"] = body.folder
        if "cover_color" in body.model_fields_set:
            updates["cover_color"] = body.cover_color
        course = container.courses.update_metadata(course_id, **updates)
        logger.info("updated course %s library metadata", course_id)
        return {
            "course": {
                "id": course.id,
                "title": course.title,
                **_course_meta_json(course),
            }
        }

    @router.post("/api/courses/{course_id}/settings")
    def api_course_settings(course_id: str, body: _CourseSettings) -> dict[str, Any]:
        """Persist per-course switches (visual toggle + OCR timing)."""
        course = container.courses.get(course_id)
        if body.visual_enabled is not None:
            course = container.courses.set_visual_enabled(course_id, body.visual_enabled)
        if body.visual_timing is not None:
            course = container.courses.set_visual_timing(course_id, body.visual_timing)
        if body.visual_height is not None:
            course = container.courses.set_visual_height(course_id, body.visual_height)
        logger.info(
            "course %s visual_enabled=%s visual_timing=%s visual_height=%s",
            course_id,
            course.visual_enabled,
            course.visual_timing,
            course.visual_height,
        )
        return {
            "visual_enabled": course.visual_enabled,
            "visual_timing": course.visual_timing,
            "visual_height": course.visual_height,
        }

    @router.post("/api/courses/{course_id}/visual")
    def api_course_visual(course_id: str) -> dict[str, Any]:
        """Queue deferred OCR (pictures) for every video in the course.

        Other source kinds have no video frames; queueing them would only mark
        a healthy source as failed.
        """
        container.courses.get(course_id)
        queued = 0
        for source in container.sources.list(course_id):
            if source.kind not in (SourceKind.YOUTUBE_VIDEO, SourceKind.LOCAL_VIDEO):
                continue
            container.jobs.enqueue_ocr(source.id)
            queued += 1
        logger.info("course %s: queued %d deferred visual job(s)", course_id, queued)
        return {"queued": queued}

    @router.delete("/api/courses/{course_id}")
    def api_delete_course(course_id: str) -> dict[str, Any]:
        """Delete a course and everything under it (sources cascade).

        A running build for the course keeps its thread but finds no rows;
        the next build would simply have nothing to do. Artifact directories
        of the removed sources are cleaned best-effort.
        """
        course = container.courses.get(course_id)
        doomed = container.sources.list(course_id)
        container.courses.delete(course_id)
        # Files go only after the rows are gone: a failed delete must never
        # leave a course pointing at artifact directories that no longer exist.
        for source in doomed:
            remove_source_files(container, source.id)
        logger.info("deleted course %s (%s)", course_id, course.title)
        return {"ok": True}

    @router.get("/api/courses/{course_id}")
    def api_get_course(course_id: str) -> dict[str, Any]:
        """Course detail: sources with jobs, build state, and lightweight topics.

        Topics carry summary metadata plus full per-topic learning stats
        (including single-topic quiz scores); full notes are fetched separately
        from ``/api/courses/{id}/notes`` so the polled payload stays small
        while a build runs.
        """
        course = container.courses.get(course_id)
        rows = container.jobs.list_for_course(course_id)
        notes_by_topic = container.notes.list_for_course(course_id)
        note_ids = set(notes_by_topic)
        status_data = topic_status_data(container, course_id)
        merged, _question_list, _progress_by_topic, course_status = status_data[:4]
        progress = course_progress(
            container,
            course_id,
            precomputed=status_data,
            notes_by_topic=notes_by_topic,
        )
        progress_topics = {item["id"]: item for item in progress["topics"]}
        return {
            "course": {"id": course.id, "title": course.title},
            **_course_meta_json(course),
            "sources": [_source_payload(container, source, job) for source, job in rows],
            "building": container.builds.is_building(course_id),
            "topic_count": len(merged),
            "status": course_status,
            "completed_topics": progress["completed_topics"],
            **{key: progress[key] for key in COURSE_LEARNING_STAT_FIELDS},
            "generation": generation_info(
                container, course_id, len(merged), rows, notes_by_topic=notes_by_topic
            ),
            "build_progress": container.builds.snapshot(course_id),
            "topics": [
                _detail_topic_json(
                    topic,
                    progress_topics.get(topic.id, {}),
                    topic.id in note_ids,
                )
                for topic in merged
            ],
            "visual_enabled": course.visual_enabled,
            "visual_timing": course.visual_timing,
            "visual_height": course.visual_height,
            # Chunks the feeder has not registered yet are not sources, so
            # without this the pending batches are invisible on the page.
            "playlist_batches": [
                _batch_json(batch)
                for batch in container.playlist_batches.list_for_course(course_id)
            ],
        }

    @router.get("/api/courses/{course_id}/duplicate-topics")
    def api_duplicate_topics(course_id: str) -> dict[str, Any]:
        """On-demand duplicate-topic groups computed from titles and lesson content.

        Loaded explicitly by the Materials review UI instead of riding along on
        every polled course-detail response.
        """
        container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes_by_topic = container.notes.list_for_course(course_id)
        return {"groups": find_duplicate_topics(topics, notes=notes_by_topic)}

    @router.get("/api/courses/{course_id}/notes")
    def api_notes(course_id: str) -> dict[str, Any]:
        """Merged topics (with subtopics), their notes, and source titles.

        Sources ride along so the UI can show titles instead of raw ids in
        gaps, coverage, and citation chips.
        """
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes_by_topic = container.notes.list_for_course(course_id)
        rows = container.jobs.list_for_course(course_id)
        return {
            "course": {"id": course.id, "title": course.title},
            "topics": [_topic_json(topic) for topic in topics],
            "notes": {tid: _note_json(note) for tid, note in notes_by_topic.items()},
            "sources": [_source_payload(container, source, job) for source, job in rows],
        }

    @router.post("/api/courses/{course_id}/topics/{topic_id}/view")
    def api_mark_topic_viewed(course_id: str, topic_id: str) -> dict[str, Any]:
        """Mark a topic as opened so the topic and course become Started.

        Idempotent and side-effect free for quiz mastery: opening notes never
        counts questions as seen or mastered.
        """
        container.courses.get(course_id)
        container.course_topics.mark_viewed(course_id, topic_id)
        return {"ok": True, "topic_id": topic_id}

    @router.put("/api/courses/{course_id}/topics/{topic_id}/complete")
    def api_set_topic_complete(
        course_id: str, topic_id: str, body: _TopicComplete
    ) -> dict[str, Any]:
        """Manually mark a topic read/unread without touching mastery.

        Kept under the historical ``/complete`` path for compatibility; this is
        reading completion only and never grants quiz mastery.
        """
        container.courses.get(course_id)
        container.course_topics.set_completed(course_id, topic_id, body.completed)
        return {"ok": True, "topic_id": topic_id, "completed": body.completed}

    @router.put("/api/courses/{course_id}/topics/{topic_id}/read")
    def api_set_topic_read(course_id: str, topic_id: str, body: _TopicComplete) -> dict[str, Any]:
        """Alias for Mark as read (reading completion independent of mastery)."""
        container.courses.get(course_id)
        container.course_topics.set_completed(course_id, topic_id, body.completed)
        return {"ok": True, "topic_id": topic_id, "completed": body.completed}

    @router.get("/api/courses/{course_id}/topics/{topic_id}/personal-note")
    def api_get_personal_note(course_id: str, topic_id: str) -> dict[str, Any]:
        """Learner's personal note for one topic (empty content when never saved)."""
        container.courses.get(course_id)
        content, updated_at = container.course_topics.get_personal_note(course_id, topic_id)
        return {"topic_id": topic_id, "content": content, "updated_at": updated_at}

    @router.put("/api/courses/{course_id}/topics/{topic_id}/personal-note")
    def api_save_personal_note(
        course_id: str, topic_id: str, body: _PersonalNoteBody
    ) -> dict[str, Any]:
        """Save the learner's personal note for one topic (max 100,000 chars)."""
        container.courses.get(course_id)
        content, updated_at = container.course_topics.save_personal_note(
            course_id, topic_id, body.content
        )
        return {"topic_id": topic_id, "content": content, "updated_at": updated_at}

    @router.get("/api/courses/{course_id}/topics/{topic_id}/references")
    def api_topic_references(course_id: str, topic_id: str) -> dict[str, Any]:
        """Topic/subtopic source references (titles, timestamps, pages, links)."""
        container.courses.get(course_id)
        topic = next(
            (
                item
                for item in container.course_topics.course_topics(course_id)
                if item.id == topic_id
            ),
            None,
        )
        if topic is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        source_map = {source.id: source for source in container.sources.list(course_id)}
        items: list[dict[str, Any]] = []
        for subtopic in topic.subtopics:
            refs: list[dict[str, Any]] = []
            for ref in subtopic.refs:
                source = source_map.get(ref.source_id)
                if source is None:
                    # Source was deleted; keep notes/quizzes but drop dead refs.
                    continue
                url = None
                local_url = source_file_url(container, course_id, source)
                seconds = _ts_to_seconds(ref.ts)
                if local_url is not None:
                    if ref.page is not None:
                        url = f"{local_url}#page={ref.page}"
                    elif seconds is not None:
                        url = f"{local_url}#t={max(0, seconds)}"
                    else:
                        url = local_url
                elif (
                    source.kind is SourceKind.YOUTUBE_VIDEO
                    and seconds is not None
                    and source.location.startswith(("http://", "https://"))
                ):
                    sep = "&" if "?" in source.location else "?"
                    url = f"{source.location}{sep}t={max(0, seconds)}s"
                refs.append(
                    {
                        "source_id": ref.source_id,
                        "title": source.title,
                        "kind": source.kind.value,
                        "ts": ref.ts,
                        "page": ref.page,
                        "url": url,
                    }
                )
            if not refs:
                for source_id in subtopic.covered_by:
                    source = source_map.get(source_id)
                    if source is None:
                        continue
                    refs.append(
                        {
                            "source_id": source_id,
                            "title": source.title,
                            "kind": source.kind.value,
                            "ts": None,
                            "page": None,
                            "url": None,
                        }
                    )
            if refs:
                items.append({"subtopic": subtopic.text, "refs": refs})
        return {"topic_id": topic.id, "items": items}

    @router.get("/api/courses/{course_id}/export/notes")
    def api_export_notes(course_id: str) -> Response:
        """Download the rendered notes Markdown (same renderer as the CLI)."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        rendered = render_notes(course.title, topics, container.notes.list_for_course(course_id))
        return Response(
            content=rendered,
            media_type="text/markdown",
            headers={"Content-Disposition": f"attachment; filename=notes-{course.id}.md"},
        )

    @router.get("/api/courses/{course_id}/export/quiz")
    def api_export_quiz(course_id: str) -> Response:
        """Download the rendered quiz-bank Markdown (answers collapsed)."""
        course = container.courses.get(course_id)
        rendered = render_quiz(course.title, container.questions.list_for_course(course_id))
        return Response(
            content=rendered,
            media_type="text/markdown",
            headers={"Content-Disposition": f"attachment; filename=quiz-{course.id}.md"},
        )

    @router.get("/api/courses/{course_id}/export/json")
    def api_export_json(course_id: str) -> Response:
        """Download the full offline snapshot (every stored row) as JSON."""
        snapshot = dump_course(container.db, course_id)  # LookupError -> 404
        return Response(
            content=json.dumps(snapshot, indent=2, ensure_ascii=False),
            media_type="application/json",
            headers={"Content-Disposition": f"attachment; filename={course_id}.json"},
        )

    @router.get("/api/courses/{course_id}/export/html")
    def api_export_html(course_id: str) -> Response:
        """Printable self-contained HTML study guide (Save as PDF via browser print)."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes = container.notes.list_for_course(course_id)
        questions = container.questions.list_for_course(course_id)
        html_text = render_html(course.title, topics, notes, questions)
        stem = _export_stem(course.title, course.id)
        return Response(
            content=html_text,
            media_type="text/html; charset=utf-8",
            headers={"Content-Disposition": f"inline; filename={stem}-study-guide.html"},
        )

    @router.get("/api/courses/{course_id}/export/docx")
    def api_export_docx(course_id: str) -> Response:
        """Download a Word (.docx) study guide built as minimal OOXML."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes = container.notes.list_for_course(course_id)
        payload = render_docx(course.title, topics, notes)
        stem = _export_stem(course.title, course.id)
        return Response(
            content=payload,
            media_type=("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            headers={"Content-Disposition": f"attachment; filename={stem}.docx"},
        )

    @router.get("/api/courses/{course_id}/export/anki")
    def api_export_anki(course_id: str, format: str = "tsv") -> Response:
        """Download Anki-compatible CSV/TSV of questions and note flashcards."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes = container.notes.list_for_course(course_id)
        questions = container.questions.list_for_course(course_id)
        fmt = format.strip().lower()
        if fmt == "tsv":
            content = render_anki_tsv(course.title, topics, notes, questions)
            media_type = "text/tab-separated-values; charset=utf-8"
            extension = "tsv"
        elif fmt == "csv":
            content = render_anki(course.title, topics, notes, questions)
            media_type = "text/csv; charset=utf-8"
            extension = "csv"
        else:
            raise ValueError("format must be 'tsv' or 'csv'")
        stem = _export_stem(course.title, course.id)
        return Response(
            content=content,
            media_type=media_type,
            headers={"Content-Disposition": f"attachment; filename={stem}-anki.{extension}"},
        )

    @router.get("/api/courses/{course_id}/export/obsidian")
    def api_export_obsidian(course_id: str) -> Response:
        """Download a ZIP vault of interlinked Obsidian Markdown notes."""
        course = container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        notes = container.notes.list_for_course(course_id)
        payload = render_obsidian_zip(course.title, topics, notes)
        stem = _export_stem(course.title, course.id)
        return Response(
            content=payload,
            media_type="application/zip",
            headers={"Content-Disposition": f"attachment; filename={stem}-obsidian.zip"},
        )

    return router
