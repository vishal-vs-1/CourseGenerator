"""Source media upload streaming, local file resolution, and cleanup helpers.

Owns the web-mediated source ingestion operations: streaming multipart uploads
to content-addressed files, registering single videos or batched playlist
chunks, resolving local media paths for the ``/file`` endpoint, and removing
per-source artifact directories on delete.

Boundaries:
- Persists through the repositories on ``AppContainer``; no HTTP routing here.
- Never deletes shared content-addressed uploads under ``data/uploads/``.
"""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import uuid
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from fastapi import UploadFile

from ..domain.enums import JobState, SourceKind
from ..domain.errors import PermanentError
from ..sources.web_article import validate_public_url_static
from ..storage.repos.playlists import PlaylistRepository
from .deps import AppContainer

logger = logging.getLogger(__name__)

_VIDEO_SUFFIXES = {".mp4", ".mkv", ".mov", ".webm", ".m4v", ".avi"}
_AUDIO_SUFFIXES = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus"}
_TEXT_SUFFIXES = {".md", ".markdown", ".txt"}
_CHUNK = 1024 * 1024


def enqueue_if_idle(container: AppContainer, source_id: str) -> None:
    """Queue a source only when it has no active or completed job.

    Args:
        container: Wired app dependencies.
        source_id: Source row id whose latest job is inspected.
    """
    latest = container.jobs.latest_for_source(source_id)
    if latest is None or latest.state is JobState.DEAD:
        container.jobs.enqueue(source_id)


def _stream_upload(upload: UploadFile, staging_dir: Path, max_bytes: int) -> tuple[str, Path]:
    """Stream an upload to a staging file, hashing as it goes; never whole in RAM.

    Args:
        upload: The uploaded file from the multipart form.
        staging_dir: Directory for the temporary file (must exist).
        max_bytes: Hard size cap; exceeding it rejects the upload.

    Returns:
        ``(sha256_hexdigest, staged_path)`` — the caller moves the file to
        its content-addressed final location.

    Raises:
        ValueError: The upload exceeds ``max_bytes``.
    """
    digest = hashlib.sha256()
    total = 0
    staged = staging_dir / f".upload-{uuid.uuid4().hex}.tmp"
    try:
        with staged.open("wb") as out:
            while chunk := upload.file.read(_CHUNK):
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"upload exceeds the {max_bytes // (1024 * 1024)} MB limit")
                digest.update(chunk)
                out.write(chunk)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    return digest.hexdigest(), staged


def resolve_source_file(data_dir: Path, raw: str | Path) -> Path | None:
    """Resolve a stored file path, accepting only existing files under data_dir.

    Args:
        data_dir: Root directory source artifacts must live under.
        raw: Stored absolute path, cwd-relative path, or data-dir-relative path.

    Returns:
        Resolved path when it names an existing file inside ``data_dir``,
        otherwise None.
    """
    try:
        candidate = Path(raw)
        if not candidate.is_absolute():
            candidate = Path.cwd() / candidate
        resolved = candidate.resolve()
        data_root = data_dir.resolve()
        if resolved.is_file() and resolved.is_relative_to(data_root):
            return resolved
        # Some rows store paths relative to data_dir itself (e.g. src_x/file).
        raw_path = Path(raw)
        if not raw_path.is_absolute():
            alternate = (data_dir / raw_path).resolve()
            if alternate.is_file() and alternate.is_relative_to(data_root):
                return alternate
    except OSError:
        return None
    return None


def source_media_path(container: AppContainer, source: Any) -> Path | None:
    """Local downloaded/uploaded file for a source, if present.

    PDFs live at ``data/<source_id>/book.pdf``, uploaded videos under
    ``data/uploads/`` via ``source.location``, and YouTube downloads in
    ``data/<source_id>/`` recorded in ``artifacts`` (video, then audio,
    then captions).
    """
    data_dir = container.settings.data_dir
    if source.kind is SourceKind.PDF:
        return resolve_source_file(data_dir, data_dir / source.id / "book.pdf")
    if source.kind in {
        SourceKind.LOCAL_VIDEO,
        SourceKind.AUDIO,
        SourceKind.TEXT_FILE,
    }:
        return resolve_source_file(data_dir, source.location)
    if source.kind is SourceKind.WEB_ARTICLE:
        return None
    for kind in ("video", "audio", "captions"):
        recorded = container.sources.artifact(source.id, kind)
        if recorded:
            path = resolve_source_file(data_dir, recorded)
            if path is not None:
                return path
    return None


def source_file_url(container: AppContainer, course_id: str, source: Any) -> str | None:
    """Relative URL for a source's local file, or None when not downloaded."""
    if source_media_path(container, source) is None:
        return None
    return f"/api/courses/{course_id}/sources/{source.id}/file"


def remove_source_files(container: AppContainer, source_id: str) -> None:
    """Best-effort cleanup of a source's artifact directory.

    DB rows cascade in SQLite; files under ``data/<source_id>/`` do not,
    so remove them here. Shared upload blobs (content-addressed under
    ``data/uploads/``) are never touched: another source may reference
    the same file. Failures only warn: orphaned files are regenerable
    cache, never source of truth.
    """
    try:
        shutil.rmtree(container.settings.data_dir / source_id, ignore_errors=True)
    except OSError:
        logger.warning("could not remove artifact dir for source %s", source_id)


def register_playlist_items(
    container: AppContainer, course_id: str, items: Sequence[dict[str, str]]
) -> list[str]:
    """Create sources+jobs for playlist items; return their source ids."""
    source_ids: list[str] = []
    for item in items:
        location = f"https://www.youtube.com/watch?v={item['video_id']}"
        source = container.sources.add(course_id, SourceKind.YOUTUBE_VIDEO, item["title"], location)
        enqueue_if_idle(container, source.id)
        source_ids.append(source.id)
    return source_ids


def chunk_finished(container: AppContainer, source_ids: Sequence[str]) -> bool:
    """True when every source's latest job is terminal (or absent)."""
    for source_id in source_ids:
        job = container.jobs.latest_for_source(source_id)
        if job is not None and job.state not in (JobState.TOPICS_DONE, JobState.DEAD):
            return False
    return True


def select_playlist(
    container: AppContainer,
    course_id: str,
    url: str,
    video_ids: Sequence[str],
    batch_size: int | None,
) -> dict[str, Any]:
    """Register the selection now, or queue it in batches when sized.

    With an effective batch size > 0 smaller than the selection, only
    the first chunk registers immediately; the playlist-batch feeder
    registers each next chunk once the current chunk's jobs are all
    terminal — spacing bursts past the timedtext quota window.
    """
    selected = set(video_ids)
    items = [
        {"video_id": item.video_id, "title": item.title}
        for item in container.youtube.playlist_items(url)
        if item.video_id in selected
    ]
    if not items:
        raise ValueError("none of the selected videos match this playlist")
    PlaylistRepository(container.db).upsert(course_id, url)
    effective = container.settings.playlist_batch_size if batch_size is None else batch_size
    if effective > 0 and items:
        # Always queue through the feeder when batching is enabled (even
        # when the selection fits one chunk): that is what triggers the
        # per-batch auto-build after ingestion completes.
        batch = container.playlist_batches.create(course_id, url, effective, items)
        # Current chunk is empty, so advance registers the first chunk now;
        # the feeder registers each following chunk as jobs drain.
        container.playlist_batches.advance(
            batch,
            register_chunk=lambda chunk: register_playlist_items(container, course_id, chunk),
            chunk_finished=lambda source_ids: chunk_finished(container, source_ids),
        )
        # Report the actual split: a selection smaller than one batch
        # registers everything now and queues nothing (never negative).
        first_chunk = min(effective, len(items))
        logger.info(
            "API select: %d of %d selected video(s) registered, %d queued "
            "in batches of %d (course %s)",
            first_chunk,
            len(items),
            len(items) - first_chunk,
            effective,
            course_id,
        )
        return {
            "added": first_chunk,
            "queued": len(items) - first_chunk,
            "batch_size": effective,
            "batch_id": batch.id,
        }
    ids = register_playlist_items(container, course_id, items)
    logger.info("API select: %d video(s) added to course %s", len(ids), course_id)
    return {"added": len(ids), "queued": 0, "batch_size": effective, "batch_id": None}


def store_pdf(
    container: AppContainer,
    course_id: str,
    file: UploadFile,
    page_start: int | None = None,
    page_end: int | None = None,
) -> Any:
    """Validate, store, and queue an uploaded PDF; returns the Source."""
    container.courses.get(course_id)  # 404 early if the course does not exist
    filename = (file.filename or "Book").replace("\\", "/").rsplit("/", 1)[-1]
    if Path(filename).suffix.lower() != ".pdf":
        raise ValueError("only PDF files can be uploaded as books")
    if page_start is not None and page_start < 1:
        raise ValueError("page_start must be at least 1")
    if page_end is not None and page_end < 1:
        raise ValueError("page_end must be at least 1")
    if page_start is not None and page_end is not None and page_end < page_start:
        raise ValueError("page_end must be >= page_start")
    settings = container.settings
    staging = settings.data_dir / "uploads"
    staging.mkdir(parents=True, exist_ok=True)
    digest, staged = _stream_upload(file, staging, settings.max_upload_bytes)
    # The page range is part of the identity: two chapters of one book are two
    # sources, while the same range uploaded twice stays one.
    location = f"upload:{digest}"
    if page_start is not None or page_end is not None:
        location += f"#pages={page_start or 1}-{page_end or 'end'}"
    try:
        source = container.sources.add(
            course_id,
            SourceKind.PDF,
            filename,
            location,
            page_start=page_start,
            page_end=page_end,
        )
        target = settings.data_dir / source.id / "book.pdf"
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(staged, target)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    logger.info("uploaded PDF %r for course %s (source %s)", filename, course_id, source.id)
    enqueue_if_idle(container, source.id)
    return source


def store_video(
    container: AppContainer, course_id: str, file: UploadFile, captions: UploadFile | None
) -> Any:
    """Validate, store, and queue an uploaded video (+captions); returns the Source."""
    container.courses.get(course_id)
    settings = container.settings
    suffix = Path(file.filename or "video.mp4").suffix.lower() or ".mp4"
    if suffix not in _VIDEO_SUFFIXES:
        raise ValueError(f"unsupported video type '{suffix}'; use one of {sorted(_VIDEO_SUFFIXES)}")
    uploads = settings.data_dir / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    digest, staged = _stream_upload(file, uploads, settings.max_upload_bytes)
    try:
        # Content-addressed so re-uploading the same file is a no-op.
        video_path = uploads / f"{digest}{suffix}"
        if video_path.exists():
            staged.unlink(missing_ok=True)
        else:
            os.replace(staged, video_path)
        if captions is not None and captions.filename:
            # Sidecar VTT: the local adapter picks it up by matching stem.
            # Caption files are text; cap them far below the video limit.
            _, staged_captions = _stream_upload(
                captions, uploads, min(settings.max_upload_bytes, 16 * 1024 * 1024)
            )
            try:
                os.replace(staged_captions, video_path.with_suffix(".vtt"))
            except BaseException:
                staged_captions.unlink(missing_ok=True)
                raise
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    source = container.sources.add(
        course_id,
        SourceKind.LOCAL_VIDEO,
        file.filename or video_path.name,
        str(video_path),
    )
    enqueue_if_idle(container, source.id)
    return source


def store_audio(container: AppContainer, course_id: str, file: UploadFile) -> Any:
    """Validate, store, and queue an uploaded audio file; returns Source."""
    container.courses.get(course_id)
    settings = container.settings
    suffix = Path(file.filename or "audio.mp3").suffix.lower() or ".mp3"
    if suffix not in _AUDIO_SUFFIXES:
        raise ValueError(f"unsupported audio type '{suffix}'; use one of {sorted(_AUDIO_SUFFIXES)}")
    uploads = settings.data_dir / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    digest, staged = _stream_upload(file, uploads, settings.max_upload_bytes)
    try:
        audio_path = uploads / f"{digest}{suffix}"
        if audio_path.exists():
            staged.unlink(missing_ok=True)
        else:
            os.replace(staged, audio_path)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    source = container.sources.add(
        course_id,
        SourceKind.AUDIO,
        file.filename or audio_path.name,
        str(audio_path),
    )
    enqueue_if_idle(container, source.id)
    logger.info("uploaded audio %r for course %s (source %s)", source.title, course_id, source.id)
    return source


def store_text_file(container: AppContainer, course_id: str, file: UploadFile) -> Any:
    """Validate, store, and queue an uploaded Markdown/plain text file."""
    container.courses.get(course_id)
    settings = container.settings
    filename = (file.filename or "notes.md").replace("\\", "/").rsplit("/", 1)[-1]
    suffix = Path(filename).suffix.lower() or ".txt"
    if suffix not in _TEXT_SUFFIXES:
        raise ValueError(f"unsupported text type '{suffix}'; use one of {sorted(_TEXT_SUFFIXES)}")
    uploads = settings.data_dir / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    digest, staged = _stream_upload(file, uploads, settings.max_upload_bytes)
    try:
        text_path = uploads / f"{digest}{suffix}"
        if text_path.exists():
            staged.unlink(missing_ok=True)
        else:
            os.replace(staged, text_path)
    except BaseException:
        staged.unlink(missing_ok=True)
        raise
    source = container.sources.add(
        course_id,
        SourceKind.TEXT_FILE,
        filename,
        str(text_path),
    )
    enqueue_if_idle(container, source.id)
    logger.info("uploaded text file %r for course %s (source %s)", filename, course_id, source.id)
    return source


def store_article(container: AppContainer, course_id: str, url: str) -> Any:
    """Validate a public article URL and queue it as a web-article source."""
    container.courses.get(course_id)
    try:
        clean_url = validate_public_url_static(url)
    except PermanentError as exc:
        raise ValueError(str(exc)) from exc
    source = container.sources.add(course_id, SourceKind.WEB_ARTICLE, clean_url, clean_url)
    enqueue_if_idle(container, source.id)
    logger.info("queued web article %s for course %s (source %s)", clean_url, course_id, source.id)
    return source
