"""Unit tests for the Parakeet (sherpa-onnx) ASR adapter using a fake runtime.

ffmpeg/ffprobe are monkeypatched out (the default suite must not need them);
the recognizer itself is faked at the sherpa_onnx module boundary.
"""

import os
import sys
import types
import wave
from pathlib import Path
from types import SimpleNamespace
from typing import Any, ClassVar

import pytest

from course_generator.domain.errors import PermanentError
from course_generator.pipeline import asr as asr_module
from course_generator.pipeline.asr import (
    ASR_MODEL_FILES,
    SherpaParakeetTranscriber,
    asr_model_installed,
    download_asr_model,
)

# The fixture model dir holds the int8 names the CPU provider prefers.
_FAKE_MODEL_FILES = (
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
)


class FakeStream:
    """Collects samples; result is filled by the fake recognizer's decode."""

    def __init__(self) -> None:
        self.samples: list[float] = []
        self.sample_rate: int | None = None
        self.result: Any = None

    def accept_waveform(self, sample_rate: int, samples: list[float]) -> None:
        self.sample_rate = sample_rate
        self.samples = samples


class FakeRecognizer:
    """Records construction paths and returns canned token timestamps."""

    instances: ClassVar[list["FakeRecognizer"]] = []

    def __init__(self, kwargs: dict[str, Any]) -> None:
        self.kwargs = kwargs
        FakeRecognizer.instances.append(self)

    @classmethod
    def from_transducer(cls, **kwargs: Any) -> "FakeRecognizer":
        return cls(kwargs)

    def create_stream(self) -> FakeStream:
        return FakeStream()

    fail_first_decode = False

    def decode_stream(self, stream: FakeStream) -> None:
        if FakeRecognizer.fail_first_decode:
            FakeRecognizer.fail_first_decode = False
            raise RuntimeError("broadcast shape mismatch (simulated encoder limit)")
        stream.result = SimpleNamespace(
            text="hello there general kenobi",
            tokens=["hello", " there", " general", " kenobi"],
            timestamps=[0.5, 1.5, 2.5, 3.5],
        )


@pytest.fixture()
def fake_sherpa(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Fake sherpa_onnx module + pre-populated model dir + stubbed ffmpeg."""
    model_dir = tmp_path / "model"
    model_dir.mkdir()
    for name in _FAKE_MODEL_FILES:
        (model_dir / name).write_bytes(b"x")
    monkeypatch.setitem(
        sys.modules,
        "sherpa_onnx",
        types.SimpleNamespace(OfflineRecognizer=FakeRecognizer),
    )
    FakeRecognizer.instances.clear()

    def fake_cut(media_path: Path, start_s: float, length_s: float, out_path: Path) -> None:
        with wave.open(str(out_path), "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(16000)
            handle.writeframes(b"\x00\x00" * 16000)

    monkeypatch.setattr(asr_module, "_cut_chunk_wav", fake_cut)
    monkeypatch.setattr(asr_module, "_probe_duration_seconds", lambda _path: 1500.0)
    return model_dir


def test_transcribe_chunks_and_offsets(fake_sherpa: Path, tmp_path: Path) -> None:
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")
    transcriber = SherpaParakeetTranscriber(fake_sherpa, chunk_seconds=600.0)

    cues = transcriber.transcribe(media)

    assert transcriber.configured is True
    assert len(FakeRecognizer.instances) == 1
    # Tokens at +0.5/+1.5/+2.5/+3.5s in each 600s chunk; 1.0s gaps split cues,
    # so each chunk yields 4 cues starting at chunk_start + 0.5s.
    assert len(cues) == 12
    assert cues[0] == (0.5, 1.5, "hello")
    assert cues[1] == (1.5, 2.5, "there")
    assert cues[4][0] == 600.5  # second chunk offset
    assert cues[8][0] == 1200.5  # third chunk offset
    assert cues[-1][2].endswith("kenobi")


def test_encoder_rejection_splits_chunk_and_recovers(fake_sherpa: Path, tmp_path: Path) -> None:
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")
    FakeRecognizer.fail_first_decode = True
    transcriber = SherpaParakeetTranscriber(fake_sherpa, chunk_seconds=600.0)

    cues = transcriber.transcribe(media)

    # First 600s chunk split into halves (0-300, 300-600) which then succeed;
    # second half timestamps offset by 300s.
    assert cues[0][0] == 0.5
    assert any(cue[0] == 300.5 for cue in cues)
    assert cues[-1][2].endswith("kenobi")


def test_num_threads_defaults_to_cpu_count(
    fake_sherpa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Default ONNX threads follow the logical CPU count (measured ~1.2x here)."""
    monkeypatch.setattr(os, "cpu_count", lambda: 6)
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")
    transcriber = SherpaParakeetTranscriber(fake_sherpa, chunk_seconds=600.0)

    transcriber.transcribe(media)

    assert FakeRecognizer.instances[-1].kwargs["num_threads"] == 6


def test_num_threads_explicit_override_wins(
    fake_sherpa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An explicit num_threads is used verbatim, ignoring the CPU count."""
    monkeypatch.setattr(os, "cpu_count", lambda: 6)
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")
    transcriber = SherpaParakeetTranscriber(fake_sherpa, chunk_seconds=600.0, num_threads=2)

    transcriber.transcribe(media)

    assert FakeRecognizer.instances[-1].kwargs["num_threads"] == 2


def test_num_threads_rejects_zero(fake_sherpa: Path) -> None:
    """Zero/negative thread counts are a configuration error, not a silent default."""
    with pytest.raises(ValueError, match="num_threads"):
        SherpaParakeetTranscriber(fake_sherpa, num_threads=0)


def test_unknown_provider_is_rejected(fake_sherpa: Path) -> None:
    """Only the supported execution providers are accepted."""
    with pytest.raises(ValueError, match="provider"):
        SherpaParakeetTranscriber(fake_sherpa, provider="gpu")


def test_cuda_provider_uses_fp32_export(fake_sherpa: Path, tmp_path: Path) -> None:
    """CUDA must load the fp32 files; int8 ops are not GPU-accelerated."""
    model_dir = tmp_path / "fp32"
    model_dir.mkdir()
    (model_dir / "tokens.txt").write_bytes(b"x")
    for stem in ("encoder", "decoder", "joiner"):
        (model_dir / f"{stem}.onnx").write_bytes(b"x")
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    transcriber = SherpaParakeetTranscriber(model_dir, chunk_seconds=600.0, provider="cuda")
    transcriber.transcribe(media)

    kwargs = FakeRecognizer.instances[-1].kwargs
    assert kwargs["provider"] == "cuda"
    assert kwargs["encoder"].endswith("encoder.onnx")


def test_cpu_provider_prefers_int8_export(fake_sherpa: Path, tmp_path: Path) -> None:
    """When both precisions exist, CPU picks the faster int8 files."""
    model_dir = tmp_path / "both"
    model_dir.mkdir()
    (model_dir / "tokens.txt").write_bytes(b"x")
    for stem in ("encoder", "decoder", "joiner"):
        (model_dir / f"{stem}.int8.onnx").write_bytes(b"x")
        (model_dir / f"{stem}.onnx").write_bytes(b"x")
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    transcriber = SherpaParakeetTranscriber(model_dir, chunk_seconds=600.0)
    transcriber.transcribe(media)

    kwargs = FakeRecognizer.instances[-1].kwargs
    assert kwargs["provider"] == "cpu"
    assert kwargs["encoder"].endswith("encoder.int8.onnx")


def test_missing_model_files_raise_permanent_error(fake_sherpa: Path, tmp_path: Path) -> None:
    """A custom model dir without exports fails clearly instead of downloading."""
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    transcriber = SherpaParakeetTranscriber(empty_dir)

    with pytest.raises(PermanentError, match="not downloaded"):
        transcriber.transcribe(media)


def test_cuda_provider_registers_nvidia_dlls(
    fake_sherpa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CUDA needs the pip NVIDIA DLL dirs on the loader path before init.

    Regression: without registration the provider fails to load and sherpa
    silently falls back to CPU at CPU speed.
    """
    calls: list[int] = []
    monkeypatch.setattr(asr_module, "_register_cuda_dlls", lambda: calls.append(1))
    model_dir = tmp_path / "fp32"
    model_dir.mkdir()
    (model_dir / "tokens.txt").write_bytes(b"x")
    for stem in ("encoder", "decoder", "joiner"):
        (model_dir / f"{stem}.onnx").write_bytes(b"x")
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    SherpaParakeetTranscriber(model_dir, chunk_seconds=600.0, provider="cuda").transcribe(media)

    assert calls == [1]


def test_cpu_provider_skips_dll_registration(
    fake_sherpa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CPU runs must not touch CUDA loader state."""
    calls: list[int] = []
    monkeypatch.setattr(asr_module, "_register_cuda_dlls", lambda: calls.append(1))
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    SherpaParakeetTranscriber(fake_sherpa, chunk_seconds=600.0).transcribe(media)

    assert calls == []


def test_missing_model_is_never_auto_downloaded(
    fake_sherpa: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A missing model fails the video with instructions; no implicit fetch."""

    def _boom(_dir: Path) -> Path:
        raise AssertionError("download_asr_model must not be called implicitly")

    monkeypatch.setattr(asr_module, "download_asr_model", _boom)
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    media = tmp_path / "lecture.m4a"
    media.write_bytes(b"fake")

    with pytest.raises(PermanentError, match="Download ASR model"):
        SherpaParakeetTranscriber(empty_dir).transcribe(media)


def test_download_asr_model_fetches_every_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The explicit download writes each expected file via streamed HTTP."""

    class _FakeResponse:
        def __init__(self, payload: bytes) -> None:
            self._payload = payload

        def __enter__(self) -> "_FakeResponse":
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

        def raise_for_status(self) -> None:
            pass

        def iter_bytes(self, _chunk_size: int) -> Any:
            yield self._payload

    def fake_stream(_method: str, url: str, **_kwargs: Any) -> _FakeResponse:
        return _FakeResponse(url.rsplit("/", 1)[-1].encode())

    monkeypatch.setattr(asr_module.httpx, "stream", fake_stream)
    model_dir = tmp_path / "model"

    result = download_asr_model(model_dir)

    assert result == model_dir
    for name in ASR_MODEL_FILES:
        assert (model_dir / name).read_bytes() == name.encode()
    assert asr_model_installed(model_dir, "cuda") is True
    assert asr_model_installed(model_dir, "cpu") is True


def test_download_asr_model_reports_streamed_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Progress callback receives cumulative byte counts per streamed chunk."""

    class _FakeResponse:
        def __init__(self, payload: bytes) -> None:
            self._payload = payload
            self.headers = {"content-length": str(len(payload))}

        def __enter__(self) -> "_FakeResponse":
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

        def raise_for_status(self) -> None:
            pass

        def iter_bytes(self, chunk_size: int) -> Any:
            for index in range(0, len(self._payload), chunk_size):
                yield self._payload[index : index + chunk_size]

    def fake_stream(_method: str, url: str, **_kwargs: Any) -> _FakeResponse:
        return _FakeResponse(b"x" * 4096)

    monkeypatch.setattr(asr_module.httpx, "stream", fake_stream)
    events: list[tuple[int, int]] = []
    model_dir = tmp_path / "model"

    download_asr_model(
        model_dir, progress_callback=lambda done, total: events.append((done, total))
    )

    assert events
    assert events[-1][0] == events[-1][1]
    assert events[-1][1] == len(ASR_MODEL_FILES) * 4096
    assert [done for done, _total in events] == sorted(done for done, _total in events)


def test_asr_model_installed_checks_provider_files(tmp_path: Path) -> None:
    """Installed means tokens plus every component in a supported precision."""
    assert asr_model_installed(tmp_path, "cuda") is False
    (tmp_path / "tokens.txt").write_bytes(b"x")
    for stem in ("encoder", "decoder", "joiner"):
        (tmp_path / f"{stem}.int8.onnx").write_bytes(b"x")
    assert asr_model_installed(tmp_path, "cpu") is True
    assert asr_model_installed(tmp_path, "cuda") is False
