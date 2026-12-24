"""Optional visual analysis: scene keyframes -> OCR text on the timeline.

The stage is off by default (``visual.enabled``). It is split into two ports so
tests never need ffmpeg or tesseract:

- ``KeyframeExtractor`` streams timestamped frame images from a video (one at
  a time, so a long lecture never materialises every frame in RAM).
- ``OcrEngine`` turns one frame image into text.

``VisualAnalyzer`` owns the business rule: keep only new, non-empty OCR text and
place it on the same timeline as transcripts and chapters. Every subprocess
call is time-bounded, and missing/failed binaries surface as ``VisualError``
(a permanent failure) instead of an unclassified retry loop.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import sys
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from ..domain.enums import SegmentKind
from ..domain.errors import PermanentError
from ..domain.models import Locator, Segment
from ..storage.repositories import new_id

logger = logging.getLogger(__name__)

# Per-call subprocess bounds: a wedged ffmpeg/tesseract must not stall the
# single worker thread indefinitely.
_FFPROBE_TIMEOUT_S = 30.0
_FFMPEG_TIMEOUT_S = 120.0
_TESSERACT_TIMEOUT_S = 120.0


class VisualError(PermanentError):
    """The visual pass could not run (missing ffmpeg/tesseract, bad input).

    Subclasses the domain ``PermanentError`` so the worker parks the job as
    dead instead of leaving it claimed when a binary is missing.
    """


@dataclass(frozen=True)
class Keyframe:
    """One sampled frame with its position in the video."""

    timestamp_s: float
    image: bytes


class KeyframeExtractor(Protocol):
    """Samples frames from a video file, streaming one at a time."""

    def keyframes(self, video_path: Path) -> Iterable[Keyframe]: ...


class OcrEngine(Protocol):
    """Reads text from one frame image."""

    def text(self, image: bytes) -> str: ...


class VisualAnalyzer:
    """Turns keyframes into deduplicated OCR segments."""

    def __init__(self, extractor: KeyframeExtractor, ocr: OcrEngine) -> None:
        self._extractor = extractor
        self._ocr = ocr

    def analyze(self, source_id: str, video_path: Path) -> list[Segment]:
        """OCR every keyframe, dropping empty and repeated slide text.

        Args:
            source_id: Owning source for the produced segments.
            video_path: Video file to sample frames from.

        Returns:
            OCR segments on the media timeline, in timestamp order.

        Raises:
            VisualError: A required binary is missing or extraction failed.
        """
        segments: list[Segment] = []
        previous = ""
        for frame in self._extractor.keyframes(video_path):
            text = " ".join(self._ocr.text(frame.image).split())
            if not text or text == previous:
                continue
            previous = text
            segments.append(
                Segment(
                    id=new_id("seg"),
                    source_id=source_id,
                    kind=SegmentKind.OCR,
                    text=text,
                    locator=Locator(start_s=frame.timestamp_s, end_s=frame.timestamp_s + 1.0),
                )
            )
        return segments


class FfmpegKeyframeExtractor:
    """Samples one JPEG frame every ``interval_s`` seconds via ffmpeg (streaming)."""

    def __init__(self, interval_s: float = 30.0) -> None:
        self._interval_s = interval_s

    def keyframes(self, video_path: Path) -> Iterator[Keyframe]:
        """Probe the duration, then yield frames one by one.

        Raises:
            VisualError: ffprobe failed, or every extraction failed.
        """
        duration = self._duration(video_path)
        yielded = 0
        failed = 0
        timestamp = 0.0
        while timestamp < duration:
            try:
                result = subprocess.run(
                    [
                        "ffmpeg",
                        "-v",
                        "error",
                        "-ss",
                        str(timestamp),
                        "-i",
                        str(video_path),
                        "-frames:v",
                        "1",
                        "-f",
                        "image2pipe",
                        "-vcodec",
                        "mjpeg",
                        "-",
                    ],
                    capture_output=True,
                    check=False,
                    timeout=_FFMPEG_TIMEOUT_S,
                )
            except FileNotFoundError as exc:
                raise VisualError(
                    "ffmpeg is not installed or not on PATH; install it or disable visual"
                ) from exc
            except subprocess.TimeoutExpired:
                logger.warning("ffmpeg frame extraction timed out at %.0fs", timestamp)
                failed += 1
                timestamp += self._interval_s
                continue
            if result.returncode == 0 and result.stdout:
                yielded += 1
                yield Keyframe(timestamp, result.stdout)
            else:
                failed += 1
                logger.warning(
                    "ffmpeg frame extraction failed at %.0fs: %s",
                    timestamp,
                    result.stderr.decode("utf-8", "replace").strip()[:200],
                )
            timestamp += self._interval_s
        if yielded == 0 and failed > 0:
            raise VisualError(
                f"ffmpeg could not extract any frames from {video_path} ({failed} attempts failed)"
            )

    @staticmethod
    def _duration(video_path: Path) -> float:
        """Duration in seconds via ffprobe."""
        try:
            result = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(video_path),
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=_FFPROBE_TIMEOUT_S,
            )
        except FileNotFoundError as exc:
            raise VisualError(
                "ffprobe is not installed or not on PATH; install ffmpeg or disable visual"
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise VisualError(f"ffprobe timed out for {video_path}") from exc
        if result.returncode != 0:
            raise VisualError(f"ffprobe failed for {video_path}: {result.stderr.strip()}")
        try:
            return float(result.stdout.strip())
        except ValueError as exc:
            raise VisualError(f"invalid duration from ffprobe: {result.stdout!r}") from exc


# Standard Windows install location when the binary is not on PATH.
_WINDOWS_TESSERACT = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")


def tesseract_path(platform: str | None = None) -> str | None:
    """Find tesseract on PATH or, on Windows, in its standard folder.

    Args:
        platform: Optional ``sys.platform`` value used by diagnostics/tests
            simulating another system; defaults to the running platform.

    Returns:
        Executable path, or None when tesseract is not installed.
    """
    found = shutil.which("tesseract")
    if found:
        return found
    target = sys.platform if platform is None else platform
    if target == "win32" and _WINDOWS_TESSERACT.exists():
        return str(_WINDOWS_TESSERACT)
    return None


class TesseractOcr:
    """OCR through the tesseract binary (stdin image, stdout text)."""

    def _executable(self) -> str:
        """Fall back to the bare name so the failure message says what to install."""
        return tesseract_path() or "tesseract"

    def text(self, image: bytes) -> str:
        try:
            result = subprocess.run(
                [self._executable(), "stdin", "stdout"],
                input=image,
                capture_output=True,
                check=False,
                timeout=_TESSERACT_TIMEOUT_S,
            )
        except FileNotFoundError as exc:
            raise VisualError(
                "tesseract is not installed; install it or disable visual analysis"
            ) from exc
        except subprocess.TimeoutExpired as exc:
            raise VisualError("tesseract timed out on a keyframe") from exc
        if result.returncode != 0:
            raise VisualError(
                "tesseract failed; install it or disable visual analysis: "
                + result.stderr.decode("utf-8", "replace").strip()
            )
        return result.stdout.decode("utf-8", "replace")
