"""Local video adapter.

Captions come from a sidecar WebVTT file next to the video (same stem). When
there is none, the processor's ASR hook transcribes the file itself, and the
visual pass samples it directly — no downloading is ever needed locally.
"""

from __future__ import annotations

from pathlib import Path

from ..domain.errors import PermanentError
from .ytdlp import VideoInfo


class LocalVideoSource:
    """Media provider for uploaded video files."""

    def video_info(self, location: str) -> VideoInfo:
        """No chapters or duration are known without probing the file."""
        path = Path(location)
        return VideoInfo(video_id=path.stem, title=path.stem, duration_s=None, chapters=())

    def captions(self, location: str, out_dir: Path) -> Path | None:
        """Return the sidecar VTT if the user uploaded one."""
        sidecar = Path(location).with_suffix(".vtt")
        return sidecar if sidecar.exists() else None

    def audio(self, location: str, out_dir: Path) -> Path:
        """The uploaded file itself is the ASR input."""
        path = Path(location)
        if not path.exists():
            raise PermanentError(f"local video file is missing: {location}")
        return path

    def video(self, location: str, out_dir: Path, max_height: int = 480) -> Path:
        """The uploaded file itself feeds the visual pass."""
        return self.audio(location, out_dir)
