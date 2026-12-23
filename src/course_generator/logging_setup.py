"""Per-session file logging.

Every process run writes its logs to a fresh file under ``data/logs/``
(``session-<timestamp>-<pid>.log``) so a later session can be analysed after
the fact — "the playlist seemed stuck" should be answerable from the log
rather than guesswork. Console output mirrors the same records. Level comes
from ``COURSE_LOG_LEVEL`` (default INFO). Reconfiguring replaces this module's
own handlers instead of accumulating them (tests create many apps).
"""

from __future__ import annotations

import logging
import os
from datetime import datetime
from pathlib import Path

_FORMAT = logging.Formatter(
    "%(asctime)s %(levelname)-5s %(name)s: %(message)s", datefmt="%Y-%m-%d %H:%M:%S"
)
_owned_handlers: list[logging.Handler] = []
_console_added = False


def configure_logging(data_dir: Path, level_name: str | None = None) -> Path:
    """Point the root logger at the console and a new per-session file.

    Args:
        data_dir: Application data directory; logs go to ``<data_dir>/logs/``.
        level_name: Level override ("DEBUG"/"INFO"/...); None reads
            ``COURSE_LOG_LEVEL`` from the environment.

    Returns:
        Path of the session log file created for this run.
    """
    global _console_added
    requested = (level_name or os.environ.get("COURSE_LOG_LEVEL") or "INFO").upper()
    level = getattr(logging, requested, logging.INFO)
    root = logging.getLogger()
    root.setLevel(level)

    if not _console_added:
        console = logging.StreamHandler()
        console.setFormatter(_FORMAT)
        root.addHandler(console)
        _owned_handlers.append(console)
        _console_added = True

    # Replace any previous session file: one live file per process run.
    for handler in list(_owned_handlers):
        if isinstance(handler, logging.FileHandler):
            root.removeHandler(handler)
            handler.close()
            _owned_handlers.remove(handler)

    log_dir = data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    path = log_dir / f"session-{datetime.now():%Y%m%d-%H%M%S}-{os.getpid()}.log"
    file_handler = logging.FileHandler(path, encoding="utf-8")
    file_handler.setFormatter(_FORMAT)
    root.addHandler(file_handler)
    _owned_handlers.append(file_handler)

    # uvicorn installs its own handlers under its log_config; fold its loggers
    # into ours so server logs land in the session file too.
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
        uvicorn_logger.setLevel(level)

    logging.getLogger(__name__).info("logging session started (level=%s, file=%s)", requested, path)
    return path
