"""WebVTT parsing and rolling-caption dedupe.

Auto-generated captions are emitted as a rolling window: each cue repeats the
tail of the previous one. Keeping only the new words is what makes transcripts
usable for notes and quizzes.
"""

from __future__ import annotations

import html
import re
from collections.abc import Sequence

_TIMESTAMP = re.compile(r"(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})")
_TAG = re.compile(r"<[^>]+>")

Cue = tuple[float, float, str]


def _parse_timestamp(value: str) -> float:
    """Seconds from a WebVTT timestamp (hh:mm:ss.mmm or mm:ss.mmm)."""
    match = _TIMESTAMP.search(value)
    if match is None:
        raise ValueError(f"invalid VTT timestamp: {value!r}")
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2))
    seconds = int(match.group(3))
    millis = int(match.group(4))
    return hours * 3600 + minutes * 60 + seconds + millis / 1000


def _clean(text: str) -> str:
    """Strip inline tags, unescape entities, and normalize whitespace."""
    return " ".join(html.unescape(_TAG.sub("", text)).split())


def parse_vtt(text: str) -> list[Cue]:
    """Parse cue blocks into (start, end, text); headers and notes are skipped.

    Args:
        text: Raw WebVTT document.

    Returns:
        ``(start_s, end_s, cleaned_text)`` cues in file order.

    Raises:
        ValueError: A cue timestamp cannot be parsed.
    """
    cues: list[Cue] = []
    lines = text.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index].strip()
        if "-->" not in line:
            index += 1
            continue
        start_raw, end_raw = line.split("-->", 1)
        start = _parse_timestamp(start_raw)
        end = _parse_timestamp(end_raw)
        body: list[str] = []
        index += 1
        while index < len(lines) and lines[index].strip():
            body.append(lines[index].strip())
            index += 1
        cue_text = _clean(" ".join(body))
        if cue_text:
            cues.append((start, end, cue_text))
    return cues


def _longest_overlap(previous: str, current: str) -> int:
    """Length of the longest suffix of ``previous`` that prefixes ``current``.

    The search is windowed to the last/first 500 characters: caption cues are
    short, and an unbounded suffix scan is O(n^2) on pathological long cues.
    """
    previous_tail = previous[-500:]
    current_head = current[:500]
    limit = min(len(previous_tail), len(current_head))
    for size in range(limit, 0, -1):
        if previous_tail[-size:] == current_head[:size]:
            return size
    return 0


def caption_quality_ok(cues: Sequence[Cue]) -> bool:
    """Whether a caption track looks like real speech rather than noise.

    Rejects tracks with an implausibly low words-per-minute rate or dominated
    by bracketed sound annotations (``[Music]``, ``[Applause]``); the caller
    falls back to ASR for those. Empty input is not OK.

    Args:
        cues: Parsed/deduped caption cues.

    Returns:
        True when the track looks like usable speech.
    """
    if not cues:
        return False
    words = [word for _, _, text in cues for word in text.split()]
    if not words:
        return False
    span_minutes = max(0.0, (cues[-1][1] - cues[0][0]) / 60.0)
    words_per_minute = len(words) / span_minutes if span_minutes > 0 else float("inf")
    bracketed = sum(1 for word in words if word.startswith("["))
    return words_per_minute >= 30.0 and bracketed / len(words) <= 0.3


def dedupe_cues(cues: Sequence[Cue]) -> list[Cue]:
    """Collapse rolling captions into one cue per genuinely new phrase.

    Args:
        cues: Raw parsed cues, possibly with rolling-window repetition.

    Returns:
        Cues with repeated tails stripped; fully repeated cues extend the
        previous cue's end time instead of emitting an empty cue.
    """
    result: list[Cue] = []
    last_text = ""
    for start, end, text in cues:
        overlap = _longest_overlap(last_text, text)
        new_text = text[overlap:].strip()
        last_text = text
        if not new_text:
            if result:
                # Extend the previous cue instead of emitting an empty one.
                prev_start, _, prev_text = result[-1]
                result[-1] = (prev_start, max(result[-1][1], end), prev_text)
            continue
        result.append((start, end, new_text))
    return result
