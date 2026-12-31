"""Strict post-generation validation for newly generated notes.

Separates new-generation quality gates from permissive legacy reading: stored
rows are still deserialized by storage/domain code without running these rules,
while every fresh ``generate_note`` result must pass before it can be persisted
or used to schedule quiz generation.

Checks cover meaningful summaries and takeaways, one usable section per
intended subtopic in planned order, valid non-empty blocks, retained teaching
content after invalid visuals are dropped, and known placeholder artifacts.
"""

from __future__ import annotations

import re
from collections.abc import Iterator

from ..domain.models import CourseTopic, Note, NoteBlock, NoteSection

# Observed corruption markers are intentionally specific rather than rejecting
# the ordinary word "placeholder", which can be legitimate in programming
# lessons (e.g. a URL template placeholder).
_SENTINEL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("PLACEHOLDER_SUMMARY marker", re.compile(r"placeholder_summary(?:_will_be_replaced)?", re.I)),
    ("placeholder_never marker", re.compile(r"placeholder_never", re.I)),
    ("mentioned_placeholder marker", re.compile(r"mentioned_placeholder", re.I)),
    ("key_pointsshuffle marker", re.compile(r"key_pointsshuffle", re.I)),
    ("Unicode replacement character", re.compile("\ufffd")),
)
_BOILERPLATE_SUMMARIES = frozenset(
    {"summary", "no summary", "placeholder", "todo", "tbd", "n/a", "none"}
)
_MIN_SUMMARY_CHARS = 20
_MIN_SUMMARY_WORDS = 3
_MIN_KEY_POINT_CHARS = 8
_MIN_KEY_POINT_WORDS = 2


def _collapse(text: str) -> str:
    """Collapse whitespace for stable comparisons and sentinel scans."""
    return " ".join(str(text).split())


def _normalize_label(text: str) -> str:
    """Normalize a subtopic/section label for matching without case noise."""
    return _collapse(text).casefold().rstrip(" .:;!?")


def _sentinel_hit(text: str) -> str | None:
    """Return the label of a known placeholder artifact found in ``text``."""
    collapsed = _collapse(text)
    for label, pattern in _SENTINEL_PATTERNS:
        if pattern.search(collapsed):
            return label
    return None


def _summary_problem(summary: str) -> str | None:
    """Return why a generated summary is unusable, or None when meaningful."""
    cleaned = _collapse(summary)
    if not cleaned:
        return "summary is empty"
    hit = _sentinel_hit(cleaned)
    if hit is not None:
        return f"summary contains a known placeholder artifact ({hit})"
    if cleaned.strip(" .!?").casefold() in _BOILERPLATE_SUMMARIES:
        return "summary is not meaningful"
    if len(cleaned) < _MIN_SUMMARY_CHARS or len(cleaned.split()) < _MIN_SUMMARY_WORDS:
        return "summary is not meaningful"
    return None


def _key_point_problem(point: str) -> str | None:
    """Return why one takeaway is unusable, or None when meaningful."""
    cleaned = _collapse(point)
    if not cleaned:
        return "is empty"
    hit = _sentinel_hit(cleaned)
    if hit is not None:
        return f"contains a known placeholder artifact ({hit})"
    if (
        len(cleaned) < _MIN_KEY_POINT_CHARS
        or len(cleaned.split()) < _MIN_KEY_POINT_WORDS
        or cleaned.strip(" .!?").casefold() in _BOILERPLATE_SUMMARIES
    ):
        return "is not meaningful"
    return None


def _block_problem(block: NoteBlock) -> str | None:
    """Return a structural error for an empty/malformed normalized block."""
    if block.type == "paragraph":
        return None if block.text.strip() else "paragraph block is empty"
    if block.type == "code":
        return None if (block.code.strip() or block.text.strip()) else "code block is empty"
    if block.type in {"output", "callout"}:
        return None if block.text.strip() else f"{block.type} block is empty"
    if block.type == "example":
        return None if block.text.strip() else "example block is empty"
    if block.type == "table":
        if not block.headers or not any(header.strip() for header in block.headers):
            return "table block has no headers"
        if not block.rows or not any(any(str(cell).strip() for cell in row) for row in block.rows):
            return "table block has no rows"
        return None
    if block.type == "visual":
        return (
            None
            if block.visual_html.strip() or block.diagram is not None
            else "visual block is empty"
        )
    if block.type == "self_check":
        return None if block.question.strip() else "self_check block is empty"
    return None if block.text.strip() else "block is empty"


def _block_has_teaching_content(block: NoteBlock) -> bool:
    """True when a block teaches something without relying on a visual."""
    return block.type != "visual" and _block_problem(block) is None


def _iter_section_text(section: NoteSection) -> Iterator[str]:
    """Yield persistent text fields of a section that must be artifact-free."""
    yield section.heading
    yield section.subtopic
    if section.blocks:
        for block in section.blocks:
            yield block.text
            yield block.title
            yield block.code
            yield block.question
            yield block.answer
            yield block.visual_caption
            yield block.visual_html
            if block.diagram is not None:
                from .structured_diagram import structured_diagram_plain_text

                yield structured_diagram_plain_text(block.diagram)
                yield str(block.diagram)
            yield from block.headers
            for row in block.rows:
                yield from (str(cell) for cell in row)
    else:
        yield section.body
        yield section.visual_caption
        yield section.visual_html
        for example in section.examples:
            yield example.title
            yield example.body
    for example in section.examples:
        yield example.title
        yield example.body
    if section.diagram:
        yield str(section.diagram.get("caption", ""))
        yield str(section.diagram.get("mermaid", ""))


def _section_problems(section: NoteSection, label: str) -> list[str]:
    """Validate one normalized section has a heading and usable content."""
    errors: list[str] = []
    if not section.heading.strip():
        errors.append(f"{label} has an empty heading")
    if section.blocks:
        for index, block in enumerate(section.blocks, start=1):
            problem = _block_problem(block)
            if problem is not None:
                errors.append(f"{label} block {index}: {problem}")
        if not any(_block_has_teaching_content(block) for block in section.blocks):
            errors.append(f"{label} has no teaching content beyond visual/diagrams")
    else:
        body = section.body.strip()
        examples = [example for example in section.examples if example.body.strip()]
        for index, example in enumerate(section.examples, start=1):
            if not example.body.strip():
                errors.append(f"{label} example {index} is empty")
        if not body and not examples:
            errors.append(f"{label} has no teaching content")
    return errors


def _coverage_problems(topic: CourseTopic, note: Note) -> list[str]:
    """Require one section per planned subtopic in the exact planned order."""
    sections = list(note.sections)
    if not topic.subtopics:
        return [] if sections else ["note has no sections"]

    expected = [subtopic.text.strip() for subtopic in topic.subtopics]
    expected_labels = [_normalize_label(text) for text in expected]
    expected_by_label = {_normalize_label(text): text for text in expected}
    errors: list[str] = []
    if not sections:
        return ["note has no sections"]

    if len(sections) != len(expected):
        errors.append(
            f"expected {len(expected)} sections (one per intended subtopic), got {len(sections)}"
        )

    seen: dict[str, int] = {}
    observed_order: list[str] = []
    for index, section in enumerate(sections, start=1):
        raw_label = section.subtopic.strip()
        label = _normalize_label(raw_label)
        heading = section.heading.strip() or "untitled"
        if not label:
            errors.append(f"section {index} ({heading}) is missing its subtopic label")
            continue
        if label not in expected_by_label:
            errors.append(f"section {index} ({heading}) has unexpected subtopic {raw_label!r}")
            continue
        if label in seen:
            errors.append(f"duplicate section for subtopic {expected_by_label[label]!r}")
            continue
        seen[label] = index
        observed_order.append(label)

    missing = [
        text for text, label in zip(expected, expected_labels, strict=True) if label not in seen
    ]
    if missing:
        errors.append(
            "missing section for subtopic(s): " + ", ".join(repr(text) for text in missing)
        )

    if not errors and observed_order != expected_labels:
        # All intended labels exist; report a clear order mismatch instead of
        # silently reordering generated content.
        got = [expected_by_label[label] for label in observed_order]
        errors.append(
            "sections are not in the planned subtopic order: expected "
            + "; ".join(expected)
            + ", got "
            + "; ".join(got)
        )
    return errors


def validate_generated_note(topic: CourseTopic, note: Note) -> list[str]:
    """Return every way a freshly generated note violates the lesson contract.

    Args:
        topic: Merged topic whose subtopics define the planned sections.
        note: Final normalized note produced by ``generate_note`` (after block
            filtering, visual repair/drop, and legacy field projection).

    Returns:
        A list of human-readable validation errors; empty when the note can be
        saved and used to schedule quiz generation. Legacy stored notes are
        never passed through this strict new-generation gate.
    """
    errors: list[str] = []

    summary_problem = _summary_problem(note.summary)
    if summary_problem is not None:
        errors.append(summary_problem)

    if not note.key_points:
        errors.append("key_points is empty; at least one takeaway is required")
    else:
        for index, point in enumerate(note.key_points, start=1):
            problem = _key_point_problem(point)
            if problem is not None:
                errors.append(f"key_points[{index}] {problem}")

    sections = list(note.sections)
    for index, section in enumerate(sections, start=1):
        heading = section.heading.strip() or "untitled"
        label = f"section {index} ({heading})"
        errors.extend(_section_problems(section, label))
        for text in _iter_section_text(section):
            hit = _sentinel_hit(text)
            if hit is not None:
                errors.append(f"{label} contains a known placeholder artifact ({hit})")
                break

    for index, example in enumerate(note.examples, start=1):
        for text in (example.title, example.body):
            hit = _sentinel_hit(text)
            if hit is not None:
                errors.append(f"note example {index} contains a known placeholder artifact ({hit})")
                break
    if note.diagram:
        for text in (
            str(note.diagram.get("caption", "")),
            str(note.diagram.get("mermaid", "")),
        ):
            hit = _sentinel_hit(text)
            if hit is not None:
                errors.append(f"note diagram contains a known placeholder artifact ({hit})")
                break

    errors.extend(_coverage_problems(topic, note))
    return errors
