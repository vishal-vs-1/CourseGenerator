"""Storage inspection, folder-opening, and safe cleanup routes.

Exposes resolved runtime storage locations (data directory, database, stored
LLM settings, logs, and effective ASR model directory), a category size
breakdown, and per-course usage. Also opens resolved folders through the OS
file manager and removes only regenerable files (logs, downloaded/uploaded
media, and generated per-source artifacts) while never touching the SQLite
database, stored settings, models, or database-backed learner data.

Boundaries:
- Read-only inspection plus tightly scoped file deletion under the resolved
  data directory; no pipeline processing or database mutations.
- The OS opener is the module-level ``open_in_file_manager`` helper so tests
  can inject a no-op without launching a real file manager.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ...domain.models import Course
from ..deps import AppContainer
from ..media import resolve_source_file

logger = logging.getLogger(__name__)

# Matches settings_store's persisted filename under the data directory.
_LLM_SETTINGS_FILE = "llm_settings.json"
_VIDEO_SUFFIXES = frozenset({".mp4", ".mkv", ".mov", ".webm", ".m4v", ".avi"})
_AUDIO_SUFFIXES = frozenset({".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus"})
_MEDIA_SUFFIXES = _VIDEO_SUFFIXES | _AUDIO_SUFFIXES | frozenset({".pdf"})
_RESERVED_DATA_DIRS = frozenset({"logs", "models", "uploads", "tmp"})
_DATABASE_SIDECAR_SUFFIXES = ("-wal", "-shm", "-journal")


class _OpenBody(BaseModel):
    """POST /api/storage/open body."""

    target: str
    course_id: str | None = None


class _CleanupBody(BaseModel):
    """POST /api/storage/cleanup body."""

    target: str
    course_id: str | None = None


def open_in_file_manager(path: Path) -> None:
    """Open one folder in the operating system's file manager.

    Args:
        path: Existing folder to open.

    Raises:
        OSError: The platform opener failed to launch.
        RuntimeError: The current platform exposes no supported opener.
    """
    if sys.platform.startswith("win"):
        startfile = getattr(os, "startfile", None)
        if startfile is None:  # pragma: no cover - non-Windows Python never hits this
            raise RuntimeError("os.startfile is unavailable on this platform")
        startfile(str(path))
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path)])


def _is_media(path: Path) -> bool:
    """True when the file suffix is downloaded/uploaded media or a PDF."""
    return path.suffix.lower() in _MEDIA_SUFFIXES


def _ignore_walk_error(_: OSError) -> None:
    """Ignore unreadable directories during best-effort size scans."""
    return None


def _file_size(path: Path) -> int:
    """Size of one regular non-symlink file, or 0 when missing/unreadable."""
    try:
        if path.is_symlink() or not path.is_file():
            return 0
        return path.stat().st_size
    except OSError:
        return 0


def _iter_regular_files(root: Path) -> Iterator[Path]:
    """Yield regular non-symlink files under ``root`` without following links."""
    try:
        if root.is_symlink() or not root.is_dir():
            return
    except OSError:
        return
    for dirpath, dirnames, filenames in os.walk(
        root, followlinks=False, onerror=_ignore_walk_error
    ):
        current = Path(dirpath)
        kept: list[str] = []
        for name in dirnames:
            child = current / name
            try:
                if child.is_symlink():
                    continue
            except OSError:
                continue
            kept.append(name)
        dirnames[:] = kept
        for name in filenames:
            candidate = current / name
            try:
                if candidate.is_symlink() or not candidate.is_file():
                    continue
            except OSError:
                continue
            yield candidate


def _dir_size(root: Path) -> int:
    """Recursively sum regular file sizes; missing paths count as 0."""
    total = 0
    for path in _iter_regular_files(root):
        total += _file_size(path)
    return total


def _resolved_data_dir(container: AppContainer) -> Path:
    """Resolved effective application data directory."""
    return Path(container.settings.data_dir).resolve()


def _resolved_db_path(container: AppContainer) -> Path:
    """Resolved effective SQLite database path."""
    return Path(container.settings.db_path).resolve()


def _resolved_logs_dir(container: AppContainer) -> Path:
    """Resolved logs directory under the effective data directory."""
    return (_resolved_data_dir(container) / "logs").resolve()


def _resolved_models_dir(container: AppContainer) -> Path:
    """Resolved effective ASR model directory (default under ``data/models``)."""
    return Path(container.asr_model_dir).resolve()


def _resolved_settings_path(container: AppContainer) -> Path:
    """Resolved path of the stored LLM settings file under the data directory."""
    return (_resolved_data_dir(container) / _LLM_SETTINGS_FILE).resolve()


def _storage_paths(container: AppContainer) -> dict[str, str]:
    """Resolved absolute effective storage paths exposed by the API."""
    return {
        "data_dir": str(_resolved_data_dir(container)),
        "db_path": str(_resolved_db_path(container)),
        "llm_settings_path": str(_resolved_settings_path(container)),
        "logs_dir": str(_resolved_logs_dir(container)),
        "models_dir": str(_resolved_models_dir(container)),
    }


def _database_files(container: AppContainer) -> set[Path]:
    """Resolved SQLite database file plus its WAL/SHM/journal sidecars."""
    db_path = _resolved_db_path(container)
    files = {db_path}
    for suffix in _DATABASE_SIDECAR_SUFFIXES:
        files.add(Path(f"{db_path}{suffix}").resolve())
    return files


def _database_bytes(container: AppContainer) -> int:
    """Combined size of the SQLite database and its sidecar files."""
    return sum(_file_size(path) for path in _database_files(container))


def _touches_reserved(path: Path, logs_dir: Path, models_dir: Path) -> bool:
    """True when ``path`` is, contains, or sits inside logs/models roots."""
    for reserved in (logs_dir, models_dir):
        if path == reserved or path.is_relative_to(reserved) or reserved.is_relative_to(path):
            return True
    return False


def _is_within(path: Path, root: Path) -> bool:
    """True when ``path`` equals or is nested under ``root``."""
    try:
        return path == root or path.is_relative_to(root)
    except ValueError:
        return False


def _scan_data_usage(container: AppContainer) -> tuple[int, int]:
    """Categorize media vs artifact bytes under the data directory.

    Files under the database, stored settings, logs, and models directories
    are excluded; those have their own buckets. Symlinks are never followed or
    counted. Unreadable entries are skipped so size reporting never fails.
    """
    data_root = _resolved_data_dir(container)
    logs_dir = _resolved_logs_dir(container)
    models_dir = _resolved_models_dir(container)
    settings_path = _resolved_settings_path(container)
    db_files = _database_files(container)
    media_bytes = 0
    artifacts_bytes = 0
    if not data_root.is_dir():
        return 0, 0
    for dirpath, dirnames, filenames in os.walk(
        data_root, followlinks=False, onerror=_ignore_walk_error
    ):
        current = Path(dirpath)
        kept: list[str] = []
        for name in dirnames:
            child = current / name
            try:
                if child.is_symlink():
                    continue
                resolved_child = child.resolve()
            except OSError:
                continue
            if name in {"logs", "models"} or _touches_reserved(
                resolved_child, logs_dir, models_dir
            ):
                continue
            kept.append(name)
        dirnames[:] = kept
        for name in filenames:
            candidate = current / name
            try:
                if candidate.is_symlink() or not candidate.is_file():
                    continue
                resolved = candidate.resolve()
                if not resolved.is_file():
                    continue
                if resolved in db_files or resolved == settings_path:
                    continue
                if resolved.is_relative_to(logs_dir) or resolved.is_relative_to(models_dir):
                    continue
                size = resolved.stat().st_size
            except OSError:
                continue
            if _is_media(resolved):
                media_bytes += size
            else:
                artifacts_bytes += size
    return media_bytes, artifacts_bytes


def _storage_breakdown(container: AppContainer) -> dict[str, int]:
    """Disjoint category sizes plus their total."""
    database_bytes = _database_bytes(container)
    logs_bytes = _dir_size(_resolved_logs_dir(container))
    models_bytes = _dir_size(_resolved_models_dir(container))
    media_bytes, artifacts_bytes = _scan_data_usage(container)
    total_bytes = database_bytes + media_bytes + models_bytes + artifacts_bytes + logs_bytes
    return {
        "database_bytes": database_bytes,
        "media_bytes": media_bytes,
        "models_bytes": models_bytes,
        "artifacts_bytes": artifacts_bytes,
        "logs_bytes": logs_bytes,
        "total_bytes": total_bytes,
    }


def _course_file_paths(container: AppContainer, course: Course) -> set[Path]:
    """Resolved files attributable to a course's sources.

    Includes files under each source's ``data/<source_id>/`` directory plus
    any uploaded/local source file referenced by ``source.location`` that
    resolves inside the data directory. Shared blobs are attributed to every
    course that references them; the global breakdown counts them once.
    """
    data_root = _resolved_data_dir(container)
    paths: set[Path] = set()
    for source in container.sources.list(course.id):
        source_dir = (data_root / source.id).resolve()
        if _is_within(source_dir, data_root) and source_dir.is_dir():
            for path in _iter_regular_files(source_dir):
                try:
                    resolved = path.resolve()
                except OSError:
                    continue
                if _is_within(resolved, data_root):
                    paths.add(resolved)
        located = resolve_source_file(data_root, source.location)
        if located is not None:
            paths.add(located.resolve())
    return paths


def _course_usage(container: AppContainer, course: Course) -> dict[str, Any]:
    """Storage usage payload for one course row."""
    total = 0
    media = 0
    for path in _course_file_paths(container, course):
        size = _file_size(path)
        total += size
        if _is_media(path):
            media += size
    return {
        "course_id": course.id,
        "title": course.title,
        "bytes": total,
        "media_bytes": media,
    }


def _storage_payload(container: AppContainer) -> dict[str, Any]:
    """Assemble the ``GET /api/storage`` response body."""
    courses = [_course_usage(container, course) for course in container.courses.list()]
    return {
        "paths": _storage_paths(container),
        "breakdown": _storage_breakdown(container),
        "courses": courses,
    }


def _normalize_course_id(raw: str | None) -> str | None:
    """Trim an optional course id; reject empty strings supplied explicitly."""
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        raise ValueError("course_id must not be empty")
    return cleaned


def _safe_source_dir(data_root: Path, source_id: str) -> Path | None:
    """Resolve ``data/<source_id>`` only when it stays inside the data root."""
    try:
        candidate = (data_root / source_id).resolve()
    except OSError:
        return None
    if candidate == data_root or not _is_within(candidate, data_root):
        return None
    try:
        if candidate.is_symlink() or not candidate.is_dir():
            return None
    except OSError:
        return None
    return candidate


def _course_source_dirs(container: AppContainer, course: Course) -> list[Path]:
    """Existing safe source artifact directories for one course."""
    data_root = _resolved_data_dir(container)
    dirs: list[Path] = []
    seen: set[Path] = set()
    for source in container.sources.list(course.id):
        directory = _safe_source_dir(data_root, source.id)
        if directory is not None and directory not in seen:
            seen.add(directory)
            dirs.append(directory)
    return dirs


def _course_folder(container: AppContainer, course_id: str) -> Path:
    """Resolve an existing folder to reveal for a course.

    Course files live under the shared data directory keyed by source id. If
    a dedicated ``data/<course_id>`` folder exists it is preferred; a course
    with a single existing source directory opens that directory; otherwise
    the shared data directory is opened because it holds every source folder.
    """
    course = container.courses.get(course_id)
    data_root = _resolved_data_dir(container)
    dedicated = (data_root / course_id).resolve()
    if _is_within(dedicated, data_root) and dedicated.is_dir():
        return dedicated
    source_dirs = _course_source_dirs(container, course)
    if len(source_dirs) == 1:
        return source_dirs[0]
    if data_root.is_dir():
        return data_root
    raise ValueError(f"storage folder for course does not exist: {course_id}")


def _open_target(container: AppContainer, target: str, raw_course_id: str | None) -> Path:
    """Validate an open-folder target and resolve its absolute folder path."""
    if target == "data":
        return _resolved_data_dir(container)
    if target == "logs":
        return _resolved_logs_dir(container)
    if target == "models":
        return _resolved_models_dir(container)
    if target == "course":
        course_id = _normalize_course_id(raw_course_id)
        if course_id is None:
            raise ValueError("course_id is required for course target")
        return _course_folder(container, course_id)
    raise ValueError(f"invalid storage open target: {target!r}")


def _protected_paths(container: AppContainer) -> set[Path]:
    """Files/directories cleanup must never delete."""
    protected = _database_files(container)
    protected.add(_resolved_settings_path(container))
    return protected


def _remove_file(
    path: Path,
    *,
    allowed_root: Path,
    protected_roots: Iterable[Path],
) -> int:
    """Delete one regular non-symlink file inside ``allowed_root``.

    Returns the freed byte count (0 when skipped or unlink fails) so cleanup
    is best-effort and cannot escape the data/logs directory via symlinks or
    traversal, nor remove protected database/settings/models paths.
    """
    try:
        if path.is_symlink():
            return 0
        resolved = path.resolve()
        if not _is_within(resolved, allowed_root) or not resolved.is_file():
            return 0
        for protected in protected_roots:
            if resolved == protected or resolved.is_relative_to(protected):
                return 0
        size = resolved.stat().st_size
        resolved.unlink()
        return size
    except OSError:
        logger.debug("storage cleanup skipped unremovable path %s", path, exc_info=True)
        return 0


def _top_level_dirs(
    container: AppContainer, *, include_uploads: bool, include_tmp: bool
) -> list[Path]:
    """Safe top-level data subdirectories eligible for global cleanup."""
    data_root = _resolved_data_dir(container)
    logs_dir = _resolved_logs_dir(container)
    models_dir = _resolved_models_dir(container)
    if not data_root.is_dir():
        return []
    try:
        children = sorted(data_root.iterdir(), key=lambda child: child.name)
    except OSError:
        return []
    dirs: list[Path] = []
    for child in children:
        try:
            if child.is_symlink() or not child.is_dir():
                continue
            resolved = child.resolve()
        except OSError:
            continue
        if child.name in {"logs", "models"} or _touches_reserved(resolved, logs_dir, models_dir):
            continue
        if child.name == "uploads" and not include_uploads:
            continue
        if child.name == "tmp" and not include_tmp:
            continue
        if not _is_within(resolved, data_root):
            continue
        dirs.append(child)
    return dirs


def _cleanup_logs(container: AppContainer) -> int:
    """Remove regular files under the logs directory; never models/db/settings."""
    logs_dir = _resolved_logs_dir(container)
    protected = _protected_paths(container)
    protected.add(_resolved_models_dir(container))
    freed = 0
    for path in _iter_regular_files(logs_dir):
        freed += _remove_file(path, allowed_root=logs_dir, protected_roots=protected)
    return freed


def _external_upload_references(container: AppContainer, course_id: str) -> set[Path]:
    """Resolved upload paths referenced by sources outside ``course_id``.

    Content-addressed uploads in ``data/uploads/`` are shared safely; media
    cleanup for one course must not break another course's source row.
    """
    data_root = _resolved_data_dir(container)
    refs: set[Path] = set()
    for course in container.courses.list():
        if course.id == course_id:
            continue
        for source in container.sources.list(course.id):
            located = resolve_source_file(data_root, source.location)
            if located is not None:
                refs.add(located.resolve())
    return refs


def _cleanup_course_media(container: AppContainer, course: Course) -> int:
    """Delete downloaded/uploaded media files belonging to one course.

    Removes media-suffix files under the course's source directories and
    local/uploaded source files referenced by its sources, unless another
    course also references the same shared upload file. Captions, generated
    artifacts, database rows, settings, models, and logs are preserved.
    """
    data_root = _resolved_data_dir(container)
    protected = _protected_paths(container)
    protected.add(_resolved_logs_dir(container))
    protected.add(_resolved_models_dir(container))
    external_refs = _external_upload_references(container, course.id)
    freed = 0
    deleted: set[Path] = set()
    for directory in _course_source_dirs(container, course):
        for path in _iter_regular_files(directory):
            if _is_media(path):
                freed += _remove_file(path, allowed_root=data_root, protected_roots=protected)
                deleted.add(path.resolve())
    for source in container.sources.list(course.id):
        located = resolve_source_file(data_root, source.location)
        if located is None or not _is_media(located):
            continue
        resolved = located.resolve()
        if resolved in external_refs or resolved in deleted:
            continue
        freed += _remove_file(resolved, allowed_root=data_root, protected_roots=protected)
        deleted.add(resolved)
    return freed


def _cleanup_all_media(container: AppContainer) -> int:
    """Delete media-suffix files under source directories and uploads."""
    data_root = _resolved_data_dir(container)
    protected = _protected_paths(container)
    protected.add(_resolved_logs_dir(container))
    protected.add(_resolved_models_dir(container))
    freed = 0
    for directory in _top_level_dirs(container, include_uploads=True, include_tmp=False):
        for path in _iter_regular_files(directory):
            if _is_media(path):
                freed += _remove_file(path, allowed_root=data_root, protected_roots=protected)
    return freed


def _cleanup_course_artifacts(container: AppContainer, course: Course) -> int:
    """Delete non-media generated files under one course's source directories."""
    data_root = _resolved_data_dir(container)
    protected = _protected_paths(container)
    protected.add(_resolved_logs_dir(container))
    protected.add(_resolved_models_dir(container))
    freed = 0
    for directory in _course_source_dirs(container, course):
        for path in _iter_regular_files(directory):
            if not _is_media(path):
                freed += _remove_file(path, allowed_root=data_root, protected_roots=protected)
    return freed


def _cleanup_all_artifacts(container: AppContainer) -> int:
    """Delete generated non-media files under source dirs and temp files.

    Uploaded source blobs under ``data/uploads/`` are deliberately excluded:
    they are user-supplied source files, not regenerable cache. PDFs and other
    media files are likewise preserved by the artifact cleanup target.
    """
    data_root = _resolved_data_dir(container)
    protected = _protected_paths(container)
    protected.add(_resolved_logs_dir(container))
    protected.add(_resolved_models_dir(container))
    freed = 0
    for directory in _top_level_dirs(container, include_uploads=False, include_tmp=True):
        is_tmp = directory.name == "tmp"
        for path in _iter_regular_files(directory):
            if is_tmp or not _is_media(path):
                freed += _remove_file(path, allowed_root=data_root, protected_roots=protected)
    return freed


def _course_for_cleanup(container: AppContainer, raw_course_id: str | None) -> Course | None:
    """Resolve an optional course id for cleanup; 404 when unknown."""
    course_id = _normalize_course_id(raw_course_id)
    if course_id is None:
        return None
    return container.courses.get(course_id)


def _cleanup_target(
    container: AppContainer, target: str, raw_course_id: str | None
) -> dict[str, int]:
    """Dispatch storage cleanup and return the freed byte count."""
    if target == "logs":
        return {"freed_bytes": _cleanup_logs(container)}
    if target == "media":
        course = _course_for_cleanup(container, raw_course_id)
        if course is None:
            return {"freed_bytes": _cleanup_all_media(container)}
        return {"freed_bytes": _cleanup_course_media(container, course)}
    if target == "artifacts":
        course = _course_for_cleanup(container, raw_course_id)
        if course is None:
            return {"freed_bytes": _cleanup_all_artifacts(container)}
        return {"freed_bytes": _cleanup_course_artifacts(container, course)}
    raise ValueError(f"invalid storage cleanup target: {target!r}")


def build_storage_router(container: AppContainer) -> APIRouter:
    """Create the storage inspection/open/cleanup route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with the three storage routes registered.
    """
    router = APIRouter()

    @router.get("/api/storage")
    def api_storage() -> dict[str, Any]:
        """Resolved storage paths, size breakdown, and per-course usage."""
        return _storage_payload(container)

    @router.post("/api/storage/open")
    def api_open_storage(body: _OpenBody) -> dict[str, Any]:
        """Open a resolved storage folder in the OS file manager."""
        path = _open_target(container, body.target, body.course_id)
        try:
            open_in_file_manager(path)
        except OSError as exc:
            raise ValueError(f"could not open folder: {exc}") from exc
        return {"ok": True, "path": str(path)}

    @router.post("/api/storage/cleanup")
    def api_cleanup_storage(body: _CleanupBody) -> dict[str, Any]:
        """Delete only regenerable files for the chosen target/course."""
        return _cleanup_target(container, body.target, body.course_id)

    return router
