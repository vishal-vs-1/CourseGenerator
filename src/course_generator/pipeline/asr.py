"""Local ASR adapter: NVIDIA Parakeet TDT 0.6B v2 via sherpa-onnx.

Parakeet matches or beats Whisper large-v3 accuracy on English while running
many times faster, and it is free and unlimited — no API quota. Exactly one
model export is supported: the FP32 v2 ONNX files (~2.4 GB), which run on
CUDA when a GPU is present and fall back to CPU otherwise. The model is
never downloaded implicitly: fetch it once with the web UI's "Download ASR
model" button (or place the files manually); transcription of a
caption-less video fails with a clear error until it is present. Recordings
are cut into 30-second WAV chunks (bounded memory, clean timestamps from the
recognizer's token times; the encoder rejects much longer inputs — see
``CHUNK_SECONDS``).

This replaced faster-whisper: same ``Transcriber`` protocol, local-only.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import sysconfig
import tempfile
import threading
import time
import wave
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

import httpx

from ..domain.errors import PermanentError, TransientError
from .transcript import Cue

logger = logging.getLogger(__name__)

# The single supported model export: Parakeet TDT 0.6B v2 in FP32. It runs
# on CUDA and on CPU (provider fallback), so there is exactly one model to
# download and manage — no int8/fp16 variants.
ASR_MODEL_URL = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2/resolve/main/"
)
ASR_MODEL_FILES = (
    "encoder.onnx",
    "encoder.weights",
    "decoder.onnx",
    "joiner.onnx",
    "tokens.txt",
)
# Export precision per execution provider. CPU accepts int8 or fp32 files;
# CUDA is limited to fp32: dynamic-int8 operators are not GPU-accelerated
# (measured: silent per-node fallback and dropped sentences) and fp16 crashes
# sherpa's transducer decoder (it expects fp32 tensors).
_PROVIDER_SUFFIXES: dict[str, tuple[str, ...]] = {
    "cpu": (".int8.onnx", ".onnx"),
    "cuda": (".onnx",),
}
# 30-second chunks: measured fast on both CPU (~0.12 RTF) and GPU (~0.3 s per
# chunk on a 4 GB card at 30 s, with stable VRAM); the encoder rejects much
# longer inputs (attention shape mismatch observed at 600 s) and
# _transcribe_range halves further on any encoder rejection.
CHUNK_SECONDS = 30.0
_MIN_CHUNK_SECONDS = 30.0
_MODEL_NAME = "parakeet-tdt-0.6b-v2"
_FFPROBE_TIMEOUT_S = 30.0
_FFMPEG_TIMEOUT_S = 300.0
_DOWNLOAD_TIMEOUT_S = 1800.0
_SENTENCE_ENDINGS = (".", "!", "?", "。")


class _Recognizer(Protocol):
    """The slice of sherpa-onnx's OfflineRecognizer this adapter uses."""

    def create_stream(self) -> Any: ...

    def decode_stream(self, stream: Any) -> None: ...


def default_model_dir(data_dir: Path) -> Path:
    """Where the Parakeet bundle lives under the app data directory."""
    return data_dir / "models" / _MODEL_NAME


def _register_cuda_dlls() -> None:
    """Expose pip-installed CUDA runtime DLLs to the CUDA execution provider.

    The ``nvidia-*-cu12`` wheels place cublas/cudnn/cudart under
    ``site-packages/nvidia/*/bin``, which is not on PATH. Without this the
    provider DLL fails to load and sherpa falls back to the CPU — which looks
    like "GPU enabled" in logs but transcribes at CPU speed.
    """
    site_packages = Path(sysconfig.get_paths()["purelib"])
    for bin_dir in (site_packages / "nvidia").glob("*/bin"):
        try:
            os.add_dll_directory(str(bin_dir))
        except OSError:  # pragma: no cover - platform dependent
            continue
        os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


def asr_model_installed(model_dir: Path, provider: str = "cpu") -> bool:
    """True when every Parakeet component for ``provider`` is present."""
    if provider not in _PROVIDER_SUFFIXES:
        return False
    if not (model_dir / "tokens.txt").exists():
        return False
    return all(
        any((model_dir / f"{stem}{suffix}").exists() for suffix in _PROVIDER_SUFFIXES[provider])
        for stem in ("encoder", "decoder", "joiner")
    )


def download_asr_model(
    model_dir: Path,
    progress_callback: Callable[[int, int], None] | None = None,
) -> Path:
    """Download the supported Parakeet export (FP32 v2, ~2.4 GB) into ``model_dir``.

    This is the *only* model the app uses. Files already present are
    skipped, so invoking it again after an interrupted download resumes
    cheaply. Nothing is downloaded automatically anywhere else: callers
    (the web UI button) trigger this explicitly.

    Args:
        model_dir: Destination directory for the ONNX bundle.
        progress_callback: Optional ``(bytes_downloaded, total_bytes)`` callback
            invoked after each streamed chunk. ``total_bytes`` grows as files
            report ``Content-Length`` and is 0 when the server omits it.

    Returns:
        The model directory.

    Raises:
        TransientError: A file could not be downloaded (network/HTTP).
    """
    model_dir.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    skipped_bytes = 0
    downloaded_bytes = 0
    total_bytes = 0
    for name in ASR_MODEL_FILES:
        dest = model_dir / name
        if dest.exists() and dest.stat().st_size > 0:
            skipped_bytes += dest.stat().st_size
            continue
        # Write to a .part sibling and rename, so a killed download never
        # leaves a truncated file that looks installed.
        tmp = dest.with_suffix(dest.suffix + ".part")
        logger.info("downloading Parakeet model file %s ...", name)
        try:
            with httpx.stream(
                "GET", ASR_MODEL_URL + name, follow_redirects=True, timeout=_DOWNLOAD_TIMEOUT_S
            ) as response:
                response.raise_for_status()
                headers = getattr(response, "headers", None) or {}
                raw_length = headers.get("content-length") if hasattr(headers, "get") else None
                try:
                    file_total = int(raw_length) if raw_length is not None else 0
                except (TypeError, ValueError):
                    file_total = 0
                total_bytes += max(0, file_total)
                with tmp.open("wb") as handle:
                    for chunk in response.iter_bytes(1024 * 1024):
                        handle.write(chunk)
                        downloaded_bytes += len(chunk)
                        if progress_callback is not None:
                            progress_callback(
                                skipped_bytes + downloaded_bytes,
                                skipped_bytes + total_bytes,
                            )
        except httpx.HTTPError as exc:
            tmp.unlink(missing_ok=True)
            raise TransientError(f"Parakeet model download failed for {name}: {exc}") from exc
        tmp.replace(dest)
    logger.info("Parakeet model ready in %.0fs (%s)", time.monotonic() - started, model_dir)
    return model_dir


def _probe_duration_seconds(media_path: Path) -> float:
    """Duration in seconds via ffprobe.

    Raises:
        PermanentError: ffprobe missing or the media is unreadable.
        TransientError: ffprobe timed out.
    """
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
                str(media_path),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=_FFPROBE_TIMEOUT_S,
        )
    except FileNotFoundError as exc:
        raise PermanentError(
            "ffprobe is not installed or not on PATH; install ffmpeg for transcription"
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise TransientError(f"ffprobe timed out for {media_path}") from exc
    if result.returncode != 0:
        raise PermanentError(f"ffprobe could not read {media_path}: {result.stderr.strip()[:200]}")
    try:
        return float(result.stdout.strip())
    except ValueError as exc:
        raise PermanentError(f"invalid duration from ffprobe: {result.stdout!r}") from exc


def _cut_chunk_wav(media_path: Path, start_s: float, length_s: float, out_path: Path) -> None:
    """Cut one mono 16 kHz WAV chunk (the recognizer's native format).

    Raises:
        PermanentError: ffmpeg missing or cutting failed.
        TransientError: ffmpeg timed out.
    """
    try:
        result = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-ss",
                str(start_s),
                "-t",
                str(length_s),
                "-i",
                str(media_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-y",
                str(out_path),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=_FFMPEG_TIMEOUT_S,
        )
    except FileNotFoundError as exc:
        raise PermanentError(
            "ffmpeg is not installed or not on PATH; install ffmpeg for transcription"
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise TransientError(f"ffmpeg chunk cut timed out at {start_s:.0f}s") from exc
    if result.returncode != 0:
        raise PermanentError(
            f"ffmpeg could not cut audio at {start_s:.0f}s: {result.stderr.strip()[:200]}"
        )


def _read_wav_samples(wav_path: Path) -> list[float]:
    """Decode a 16-bit PCM WAV file to float samples in [-1, 1]."""
    import numpy as np

    with wave.open(str(wav_path), "rb") as handle:
        frames = handle.readframes(handle.getnframes())
    samples: list[float] = (
        np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    ).tolist()
    return samples


def _cues_from_result(result: Any, chunk_start_s: float, chunk_end_s: float) -> list[Cue]:
    """Build cues from a sherpa-onnx offline result.

    Uses token timestamps when present (grouped like Whisper segments:
    split on >0.6 s gaps, sentence endings, or 30 s spans); otherwise the
    whole chunk becomes one cue.
    """
    text = str(getattr(result, "text", "") or "").strip()
    tokens = [str(token) for token in (getattr(result, "tokens", None) or [])]
    timestamps = [float(value) for value in (getattr(result, "timestamps", None) or [])]
    if not text or len(tokens) != len(timestamps) or not tokens:
        cleaned = " ".join(text.split())
        return [(chunk_start_s, chunk_end_s, cleaned)] if cleaned else []

    cues: list[Cue] = []
    start_s = chunk_start_s + timestamps[0]
    parts: list[str] = []
    previous_s = chunk_start_s + timestamps[0]
    for token, stamp in zip(tokens, timestamps, strict=True):
        at_s = chunk_start_s + stamp
        joined = "".join(parts)
        if parts and (
            at_s - previous_s > 0.6
            or at_s - start_s >= 30.0
            or joined.rstrip().endswith(_SENTENCE_ENDINGS)
        ):
            cues.append((start_s, at_s, " ".join(joined.replace("▁", " ").split())))
            start_s = at_s
            parts = []
        parts.append(token)
        previous_s = at_s
    if parts:
        joined = "".join(parts)
        cues.append((start_s, chunk_end_s, " ".join(joined.replace("▁", " ").split())))
    return [(s, max(e, s + 0.1), text_) for s, e, text_ in cues if text_.strip()]


class SherpaParakeetTranscriber:
    """Transcribes media files locally with Parakeet TDT 0.6B v3 (sherpa-onnx)."""

    def __init__(
        self,
        model_dir: Path,
        *,
        chunk_seconds: float = CHUNK_SECONDS,
        num_threads: int | None = None,
        provider: str = "cpu",
    ) -> None:
        if num_threads is not None and num_threads < 1:
            raise ValueError("num_threads must be >= 1 when given")
        if provider not in _PROVIDER_SUFFIXES:
            raise ValueError(f"unsupported ASR provider: {provider!r}")
        self._model_dir = model_dir
        self._chunk_seconds = chunk_seconds
        self._num_threads = num_threads
        self._provider = provider
        self._recognizer: _Recognizer | None = None
        self._lock = threading.Lock()

    def _component_path(self, stem: str) -> Path | None:
        """Locate one ONNX component in the provider's preferred precision."""
        for suffix in _PROVIDER_SUFFIXES[self._provider]:
            candidate = self._model_dir / f"{stem}{suffix}"
            if candidate.exists():
                return candidate
        return None

    @property
    def configured(self) -> bool:
        """True when sherpa-onnx is importable (model downloads on first use)."""
        import importlib.util

        try:
            return importlib.util.find_spec("sherpa_onnx") is not None
        except (ImportError, ValueError):
            # A stub module without __spec__ (tests) still counts as present.
            return "sherpa_onnx" in sys.modules

    def _load(self) -> _Recognizer:
        """Import sherpa-onnx and build the recognizer once (thread-safe)."""
        with self._lock:
            if self._recognizer is not None:
                return self._recognizer
            if self._provider == "cuda":
                _register_cuda_dlls()
            try:
                import sherpa_onnx
            except ImportError as exc:
                raise PermanentError(
                    "sherpa-onnx is not installed; install the 'ml' extra"
                ) from exc
            encoder = self._component_path("encoder")
            decoder = self._component_path("decoder")
            joiner = self._component_path("joiner")
            if encoder is None or decoder is None or joiner is None:
                # Never download implicitly: an unrequested 2.4 GB fetch
                # during a batch run surprises the user. The video's job
                # fails with instructions; the web UI button (or manually
                # placing the files) is the one supported path in.
                raise PermanentError(
                    f"Parakeet ASR model is not downloaded in {self._model_dir}. "
                    "Download it from the web UI Settings page "
                    "('Download ASR model'), then retry this video. Expected "
                    f"encoder/decoder/joiner ONNX files "
                    f"({', '.join(_PROVIDER_SUFFIXES[self._provider])}) plus tokens.txt."
                )
            logger.info(
                "loading Parakeet recognizer from %s (provider=%s, chunk=%.0fs)",
                self._model_dir,
                self._provider,
                self._chunk_seconds,
            )
            # model_type="nemo_transducer" is required for Parakeet (TDT
            # decoder metadata); the default "transducer" aborts in C++.
            # ONNX intra-op threads default to the logical CPU count: ASR
            # decodes one stream at a time (callers hold the ML lock), and
            # on a 4-core/8-thread machine that measured ~1.2x faster than
            # a fixed 4 threads with bit-identical output.
            num_threads = (
                self._num_threads if self._num_threads is not None else (os.cpu_count() or 4)
            )
            self._recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
                encoder=str(encoder),
                decoder=str(decoder),
                joiner=str(joiner),
                tokens=str(self._model_dir / "tokens.txt"),
                num_threads=num_threads,
                provider=self._provider,
                model_type="nemo_transducer",
            )
            return self._recognizer

    def close(self) -> None:
        """Drop the recognizer handle (next transcription rebuilds it)."""
        with self._lock:
            self._recognizer = None

    def transcribe(self, media_path: Path) -> list[Cue]:
        """Transcribe media into cues, chunking long recordings for the recognizer.

        Args:
            media_path: Audio/video file to transcribe.

        Returns:
            Timestamped cues in absolute media time.

        Raises:
            PermanentError: sherpa-onnx/ffprobe/ffmpeg missing or media unreadable.
            TransientError: Probe/cut timeouts or model download failure.
        """
        recognizer = self._load()
        duration_s = _probe_duration_seconds(media_path)
        if duration_s <= 0:
            raise PermanentError(f"could not determine duration of {media_path}")
        logger.info(
            "Parakeet transcribing %s (%.0fs, chunks of %.0fs)",
            media_path.name,
            duration_s,
            self._chunk_seconds,
        )
        started = time.monotonic()
        cues: list[Cue] = []
        with tempfile.TemporaryDirectory(prefix="parakeet-") as tmp:
            start_s = 0.0
            while start_s < duration_s:
                length_s = min(self._chunk_seconds, duration_s - start_s)
                chunk_cues = self._transcribe_range(
                    recognizer, media_path, start_s, length_s, Path(tmp)
                )
                cues.extend(chunk_cues)
                logger.info(
                    "chunk %.0fs-%.0fs done: +%d cues (total %d)",
                    start_s,
                    start_s + length_s,
                    len(chunk_cues),
                    len(cues),
                )
                start_s += length_s
        logger.info(
            "Parakeet done for %s: %d cues in %.1fs",
            media_path.name,
            len(cues),
            time.monotonic() - started,
        )
        return cues

    def _transcribe_range(
        self,
        recognizer: _Recognizer,
        media_path: Path,
        start_s: float,
        length_s: float,
        tmp_dir: Path,
    ) -> list[Cue]:
        """Transcribe one range, halving it if the encoder rejects its length.

        Parakeet's ONNX encoder fails on very long inputs (attention shape
        mismatch at ~10 min chunks observed in practice); splitting keeps
        long lectures working regardless of the exact safe length.
        """
        chunk_path = tmp_dir / f"chunk-{start_s:.0f}-{length_s:.0f}.wav"
        _cut_chunk_wav(media_path, start_s, length_s, chunk_path)
        samples = _read_wav_samples(chunk_path)
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        try:
            recognizer.decode_stream(stream)
        except RuntimeError as exc:
            if length_s <= _MIN_CHUNK_SECONDS:
                raise TransientError(
                    f"Parakeet decode failed at {start_s:.0f}s even at "
                    f"{length_s:.0f}s chunks: {exc}"
                ) from exc
            half = length_s / 2
            logger.warning(
                "chunk %.0fs-%.0fs rejected by encoder (%s); splitting in half",
                start_s,
                start_s + length_s,
                str(exc)[:120],
            )
            return self._transcribe_range(
                recognizer, media_path, start_s, half, tmp_dir
            ) + self._transcribe_range(
                recognizer, media_path, start_s + half, length_s - half, tmp_dir
            )
        return _cues_from_result(stream.result, start_s, start_s + length_s)


# Backwards-compatible alias: the transcriber factory wiring uses this name.
ParakeetTranscriber = SherpaParakeetTranscriber
