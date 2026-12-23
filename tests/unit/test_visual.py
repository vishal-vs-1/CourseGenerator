"""Unit tests for the visual analysis stage using fake frames and OCR."""

from pathlib import Path

from course_generator.pipeline.visual import Keyframe, VisualAnalyzer


class FakeExtractor:
    """Returns prepared frames instead of running ffmpeg."""

    def __init__(self, frames: list[Keyframe]) -> None:
        self._frames = frames

    def keyframes(self, video_path: Path) -> list[Keyframe]:
        return self._frames


class FakeOcr:
    """Returns prepared texts in order instead of running tesseract."""

    def __init__(self, texts: list[str]) -> None:
        self._texts = iter(texts)

    def text(self, image: bytes) -> str:
        return next(self._texts)


def test_analyze_keeps_new_text_and_skips_empty_and_repeats() -> None:
    frames = [
        Keyframe(0.0, b"a"),
        Keyframe(30.0, b"b"),
        Keyframe(60.0, b"c"),
        Keyframe(90.0, b"d"),
    ]
    ocr = FakeOcr(["Slide one", "Slide one", "   ", "Slide two"])

    segments = VisualAnalyzer(FakeExtractor(frames), ocr).analyze("src_1", Path("x.mp4"))

    assert [segment.text for segment in segments] == ["Slide one", "Slide two"]
    assert segments[0].locator.start_s == 0.0
    assert segments[1].locator.start_s == 90.0


def test_analyze_returns_nothing_for_a_silent_video() -> None:
    analyzer = VisualAnalyzer(FakeExtractor([]), FakeOcr([]))

    assert analyzer.analyze("src_1", Path("x.mp4")) == []
