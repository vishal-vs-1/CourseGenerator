"""Unit tests for WebVTT parsing and rolling-caption dedupe."""

from course_generator.pipeline.transcript import dedupe_cues, parse_vtt

VTT = """WEBVTT

00:00:01.000 --> 00:00:03.000
hello

00:00:02.500 --> 00:00:04.000
hello world

00:00:03.500 --> 00:00:05.000
world there
"""


def test_parse_vtt_reads_cues() -> None:
    assert parse_vtt(VTT) == [
        (1.0, 3.0, "hello"),
        (2.5, 4.0, "hello world"),
        (3.5, 5.0, "world there"),
    ]


def test_dedupe_collapses_rolling_captions() -> None:
    assert [text for _, _, text in dedupe_cues(parse_vtt(VTT))] == ["hello", "world", "there"]


def test_parse_vtt_strips_tags_and_unescapes_entities() -> None:
    cues = parse_vtt("WEBVTT\n\n00:01.000 --> 00:02.000\n<v Bob>Hello &amp; welcome</v>\n")

    assert cues == [(1.0, 2.0, "Hello & welcome")]


def test_parse_vtt_ignores_headers_and_notes() -> None:
    cues = parse_vtt("WEBVTT\n\nNOTE a comment\n\n00:01.000 --> 00:02.000\nreal\n")

    assert cues == [(1.0, 2.0, "real")]
