"""Source ingestion routes: YouTube probes/selection, uploads, retry/delete/file.

Handles adding YouTube videos or playlists (duplicate-guarded), streaming
uploads for PDFs, videos, audio, and text files, web-article URLs, plus
per-source retry, deletion, and local-file serving. YouTube adds/selection
reject a URL or video id already registered as a course source. Upload/store
mechanics live in ``media``.

Boundaries:
- No pipeline processing; ingestion jobs are queued for the workers.
- Every route validates the course/source ownership before mutating.
"""

from __future__ import annotations

import logging
import mimetypes
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import parse_qs, urlparse

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ...domain.enums import JobState, SourceKind
from ...sources.pdf import PdfError, read_toc
from ...sources.pdf import page_count as pdf_page_count
from ...sources.playlist_sync import youtube_video_id_from_source
from ..deps import AppContainer
from ..media import (
    enqueue_if_idle,
    remove_source_files,
    select_playlist,
    source_media_path,
    store_article,
    store_audio,
    store_pdf,
    store_text_file,
    store_video,
)
from ..serializers import _source_payload

logger = logging.getLogger(__name__)


class _YouTubeAdd(BaseModel):
    """POST /api/courses/{id}/youtube body."""

    url: str


class _YouTubeSelect(BaseModel):
    """POST /api/courses/{id}/youtube/select body."""

    url: str
    video_ids: list[str] = Field(default_factory=list)
    # None falls back to COURSE_PLAYLIST_BATCH_SIZE; 0 means all at once.
    batch_size: int | None = Field(default=None, ge=0)


class _ArticleAdd(BaseModel):
    """POST /api/courses/{id}/article body."""

    url: str


def _youtube_video_id(location: str) -> str | None:
    """Extract a YouTube video id from a watch/youtu.be/shorts/embed URL."""
    cleaned = location.strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    host = (parsed.netloc or "").lower()
    if host.endswith("youtu.be"):
        candidate = parsed.path.strip("/").split("/")[0]
        return candidate or None
    values = parse_qs(parsed.query).get("v")
    if values and values[0]:
        return values[0]
    if host.endswith("youtube.com") or host.endswith("youtube-nocookie.com"):
        parts = [part for part in parsed.path.split("/") if part]
        if len(parts) >= 2 and parts[0] in {"shorts", "embed", "live", "v"}:
            return parts[1]
    return None


def _source_video_id(source: Any) -> str | None:
    """Best-effort video id for one stored YouTube source."""
    return youtube_video_id_from_source(source) or _youtube_video_id(source.location)


def _reject_duplicate_youtube(
    container: AppContainer, course_id: str, url: str, video_id: str | None = None
) -> None:
    """Raise ValueError when the URL or its video id is already a course source.

    Compares normalized trimmed locations (scheme/case/trailing slash folded
    for practical duplicates) and extracted video ids so watch?v=, youtu.be,
    and shorts links for the same video are all caught before creating a
    duplicate source row.
    """
    target_video_id = video_id or _youtube_video_id(url)
    normalized_url = url.strip().rstrip("/").casefold()
    for source in container.sources.list(course_id):
        if source.kind is not SourceKind.YOUTUBE_VIDEO:
            continue
        if source.location.strip().rstrip("/").casefold() == normalized_url:
            raise ValueError("this YouTube video is already in this course")
        if target_video_id and _source_video_id(source) == target_video_id:
            raise ValueError("this YouTube video is already in this course")


def build_sources_router(container: AppContainer) -> APIRouter:
    """Create the source ingestion/management route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with all per-course source routes registered.
    """
    router = APIRouter()

    @router.post("/api/courses/{course_id}/youtube")
    def api_add_youtube(course_id: str, body: _YouTubeAdd) -> dict[str, Any]:
        """Add one video, or return playlist items for the selection screen."""
        container.courses.get(course_id)
        items = container.youtube.playlist_items(body.url)
        if not items:
            raise ValueError("no videos found at that URL")
        if len(items) == 1:
            item = items[0]
            _reject_duplicate_youtube(container, course_id, body.url, item.video_id)
            source = container.sources.add(
                course_id, SourceKind.YOUTUBE_VIDEO, item.title, body.url
            )
            enqueue_if_idle(container, source.id)
            return {
                "type": "single",
                "source": _source_payload(
                    container, source, container.jobs.latest_for_source(source.id)
                ),
            }
        return {
            "type": "playlist",
            "items": [
                {
                    "index": item.index,
                    "video_id": item.video_id,
                    "title": item.title,
                    "duration_s": item.duration_s,
                    "thumbnail_url": item.thumbnail_url,
                }
                for item in items
            ],
        }

    @router.post("/api/courses/{course_id}/youtube/select")
    def api_select_youtube(course_id: str, body: _YouTubeSelect) -> dict[str, Any]:
        """Register selected videos now, or queue them in playlist batches."""
        container.courses.get(course_id)
        existing_ids = {
            video_id
            for source in container.sources.list(course_id)
            if source.kind is SourceKind.YOUTUBE_VIDEO
            and (video_id := _source_video_id(source)) is not None
        }
        if any(video_id in existing_ids for video_id in body.video_ids):
            raise ValueError("this YouTube video is already in this course")
        return select_playlist(container, course_id, body.url, body.video_ids, body.batch_size)

    @router.post("/api/courses/{course_id}/pdf", status_code=201)
    def api_upload_pdf(
        course_id: str,
        file: Annotated[UploadFile, File()],
        page_start: Annotated[int | None, Form()] = None,
        page_end: Annotated[int | None, Form()] = None,
    ) -> dict[str, Any]:
        """Upload a PDF (optionally a page range) as a book source."""
        source = store_pdf(container, course_id, file, page_start=page_start, page_end=page_end)
        return {
            "source": _source_payload(
                container, source, container.jobs.latest_for_source(source.id)
            )
        }

    @router.post("/api/courses/{course_id}/video", status_code=201)
    def api_upload_video(
        course_id: str,
        file: Annotated[UploadFile, File()],
        captions: Annotated[UploadFile | None, File()] = None,
    ) -> dict[str, Any]:
        """Upload a local video (+ optional VTT); returns the created source."""
        source = store_video(container, course_id, file, captions)
        return {
            "source": _source_payload(
                container, source, container.jobs.latest_for_source(source.id)
            )
        }

    @router.post("/api/courses/{course_id}/audio", status_code=201)
    def api_upload_audio(
        course_id: str,
        file: Annotated[UploadFile, File()],
    ) -> dict[str, Any]:
        """Upload an audio file (mp3/wav/m4a/flac/ogg/opus) for local ASR."""
        source = store_audio(container, course_id, file)
        return {
            "source": _source_payload(
                container, source, container.jobs.latest_for_source(source.id)
            )
        }

    @router.post("/api/courses/{course_id}/text", status_code=201)
    def api_upload_text(
        course_id: str,
        file: Annotated[UploadFile, File()],
    ) -> dict[str, Any]:
        """Upload a Markdown/plain text document as a source."""
        source = store_text_file(container, course_id, file)
        return {
            "source": _source_payload(
                container, source, container.jobs.latest_for_source(source.id)
            )
        }

    @router.post("/api/courses/{course_id}/article", status_code=201)
    def api_add_article(course_id: str, body: _ArticleAdd) -> dict[str, Any]:
        """Queue a public web article URL as a source (SSRF-guarded)."""
        source = store_article(container, course_id, body.url)
        return {
            "source": _source_payload(
                container, source, container.jobs.latest_for_source(source.id)
            )
        }

    @router.post("/api/courses/{course_id}/pdf/inspect")
    def api_inspect_pdf(course_id: str, file: Annotated[UploadFile, File()]) -> dict[str, Any]:
        """Inspect an uploaded PDF without storing it: page count + outline/TOC tree."""
        container.courses.get(course_id)
        settings = container.settings
        raw = file.file.read(settings.max_upload_bytes + 1)
        if len(raw) > settings.max_upload_bytes:
            raise ValueError(
                f"upload exceeds the {settings.max_upload_bytes // (1024 * 1024)} MB limit"
            )
        if not raw.startswith(b"%PDF"):
            raise ValueError("upload is not a PDF file")
        temp_dir = Path(settings.data_dir) / "tmp"
        temp_dir.mkdir(parents=True, exist_ok=True)
        temp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf", dir=temp_dir) as handle:
                handle.write(raw)
                temp_path = Path(handle.name)
            try:
                total_pages = pdf_page_count(temp_path)
                toc = read_toc(temp_path)
            except PdfError as exc:
                raise ValueError(str(exc)) from exc
        finally:
            if temp_path is not None:
                with suppress(Exception):
                    temp_path.unlink(missing_ok=True)
        return {"page_count": total_pages, "toc": toc}

    @router.post("/api/courses/{course_id}/sources/{source_id}/retry")
    def api_retry_source(course_id: str, source_id: str) -> dict[str, Any]:
        """Re-queue a dead source's job."""
        container.courses.get(course_id)
        source = container.sources.get(source_id)
        if source.course_id != course_id:
            raise LookupError(f"source not found in course: {source_id}")
        container.jobs.enqueue(source_id)
        return {"ok": True}

    @router.post("/api/courses/{course_id}/sources/retry-dead")
    def api_retry_dead(course_id: str) -> dict[str, Any]:
        """Re-queue every dead source in the course at once."""
        container.courses.get(course_id)
        retried = 0
        for source, job in container.jobs.list_for_course(course_id):
            if job is not None and job.state is JobState.DEAD:
                container.jobs.enqueue(source.id)
                retried += 1
        logger.info("re-queued %d dead source(s) in course %s", retried, course_id)
        return {"retried": retried}

    @router.get("/api/courses/{course_id}/sources/{source_id}/file")
    def api_source_file(course_id: str, source_id: str) -> FileResponse:
        """Open the downloaded/uploaded source file directly in a browser tab."""
        container.courses.get(course_id)
        source = container.sources.get(source_id)
        if source.course_id != course_id:
            raise LookupError(f"source not found in course: {source_id}")
        path = source_media_path(container, source)
        if path is None:
            raise LookupError(f"source file not available for {source.title!r}")
        media_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        return FileResponse(
            path,
            media_type=media_type,
            filename=path.name,
            content_disposition_type="inline",
        )

    @router.delete("/api/courses/{course_id}/sources/{source_id}")
    def api_delete_source(course_id: str, source_id: str) -> dict[str, Any]:
        """Delete one source (jobs/segments/files); notes and quizzes stay.

        Merged topics, notes, and questions survive — they may draw on other
        sources — and the next build regenerates whatever changed. Source
        references pointing only at the removed source stop rendering.
        """
        container.courses.get(course_id)
        source = container.sources.get(source_id)
        if source.course_id != course_id:
            raise LookupError(f"source not found in course: {source_id}")
        container.sources.delete(source_id)
        remove_source_files(container, source_id)
        logger.info("deleted source %s (%s) from course %s", source_id, source.title, course_id)
        return {"ok": True}

    return router
