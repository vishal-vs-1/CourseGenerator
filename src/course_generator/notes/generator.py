"""Notes generation for one merged topic.

Turns a course topic into a ``Note``: summary, explanation sections, worked
examples, key points, optional diagram, and internal per-source gaps (used for
gap-fill quiz generation, never rendered in notes). Notes carry no timestamps
or source references. Source excerpts + major subtopics ground the model.
Model-produced diagrams are validated (and repaired once, then dropped).
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

from ..domain.errors import ValidationError
from ..domain.models import CourseTopic, Note, NoteExample, NoteSection
from ..llm.prompts import (
    PROMPT_VERSION,
    diagram_repair_messages,
    notes_batch_messages,
    notes_messages,
)
from ..llm.schemas import BatchNotesSchema, DiagramSchema, NotesSchema
from ..ports.llm import LLMPort
from .diagrams import validate_mermaid

logger = logging.getLogger(__name__)


def compute_gaps(topic: CourseTopic) -> dict[str, list[str]]:
    """Subtopics not covered by each source the topic draws on.

    Args:
        topic: Merged topic whose subtopics define coverage.

    Returns:
        ``{source_id: [missing subtopic texts]}`` for every source named in
        the topic's coverage or refs.
    """
    return {
        source_id: [
            subtopic.text for subtopic in topic.subtopics if source_id not in subtopic.covered_by
        ]
        for source_id in topic.source_ids
    }


def _evidence(
    topic: CourseTopic,
    excerpts: dict[str, str] | None = None,
) -> str:
    """Source excerpts (all source kinds) plus major subtopics, no references.

    Source ids, timestamps, and coverage metadata are intentionally omitted so
    the model writes clean study prose with no citations to leak into notes.
    """
    lines: list[str] = []
    if excerpts:
        lines.append("SOURCE EXCERPTS:")
        for text in excerpts.values():
            if text:
                lines.append(text)
    if topic.subtopics:
        lines.append("MAJOR SUBTOPICS:")
        lines.extend(f"- {subtopic.text}" for subtopic in topic.subtopics)
    return "\n".join(lines)


def _valid_diagram(
    schema: NotesSchema,
    topic: CourseTopic,
    evidence: str,
    llm: LLMPort,
    existing_note: str = "",
) -> dict[str, str] | None:
    """The schema's diagram when valid, after one diagram-only repair; else None.

    Repair requests only ``DiagramSchema`` so the already-validated note prose
    (summary, sections, examples, key points) is never regenerated or altered.

    Args:
        schema: Already-validated notes whose optional diagram is checked.
        topic: Topic the notes belong to (used for logging and the repair prompt).
        evidence: Unused by the focused repair; kept for signature stability.
        llm: Structured-completion adapter.
        existing_note: Unused by the focused repair; kept for signature stability.

    Returns:
        The validated diagram as ``{kind, mermaid, caption}``, or None when the
        model omitted it or the one repair attempt did not yield a valid diagram.
    """
    if schema.diagram is None:
        return None
    error = validate_mermaid(schema.diagram.mermaid)
    if error is None:
        return schema.diagram.model_dump()
    logger.warning("topic %s diagram invalid (%s); asking for a repair", topic.id, error)
    try:
        repaired = llm.complete(
            task="notes",
            prompt_version=PROMPT_VERSION,
            messages=diagram_repair_messages(topic.title, schema.diagram.mermaid, error),
            schema=DiagramSchema,
        )
    except ValidationError as exc:
        # A failed repair must drop only the optional diagram, never the prose.
        logger.warning("topic %s diagram repair failed (%s); dropping it", topic.id, exc)
        return None
    if not repaired.mermaid.strip():
        logger.warning("topic %s diagram repair returned an empty diagram; dropping it", topic.id)
        return None
    if validate_mermaid(repaired.mermaid) is not None:
        logger.warning("topic %s diagram still invalid after repair; dropping it", topic.id)
        return None
    return repaired.model_dump()


def generate_note(
    topic: CourseTopic,
    llm: LLMPort,
    excerpts: dict[str, str] | None = None,
    existing_note: Note | None = None,
    instruction: str = "",
) -> Note:
    """Build one notes row from a merged topic.

    Args:
        topic: The merged topic to write notes for.
        llm: Structured-completion adapter.
        excerpts: Optional per-source transcript text grounding the notes
            (keyed by source id).
        existing_note: Previously generated note for this topic, handed to
            the model to revise/extend with the new evidence instead of
            regenerating blind from the topic name.
        instruction: Optional learner rewrite request controlling readability
            and presentation while keeping the note grounded in evidence.

    Returns:
        The note to persist with computed gaps, a validated diagram (or None),
        and no timestamp/source references.
    """
    gaps = compute_gaps(topic)
    evidence = _evidence(topic, excerpts)
    existing_text = _existing_note_text(existing_note)
    schema = llm.complete(
        task="notes",
        prompt_version=PROMPT_VERSION,
        messages=notes_messages(
            topic.title,
            evidence,
            existing_note=existing_text,
            instruction=instruction,
        ),
        schema=NotesSchema,
    )
    return _note_from_schema(topic, schema, evidence, gaps, llm, existing_text)


def _existing_note_text(existing_note: Note | None) -> str:
    """Render an existing note as compact Markdown context for revise/extend."""
    if existing_note is None:
        return ""
    parts: list[str] = [existing_note.summary]
    for section in existing_note.sections:
        parts.append(f"## {section.heading}\n{section.body}")
    if not existing_note.sections:
        parts.extend(f"- {point}" for point in existing_note.key_points)
    for example in existing_note.examples:
        label = example.title or "Example"
        parts.append(f"### Example: {label}\n{example.body}")
    return "\n".join(part for part in parts if part.strip()).strip()


def _note_from_schema(
    topic: CourseTopic,
    schema: NotesSchema,
    evidence: str,
    gaps: dict[str, list[str]],
    llm: LLMPort,
    existing_text: str,
) -> Note:
    """Assemble a Note from one validated schema item (single or batched)."""
    sections = tuple(
        NoteSection(heading=item.heading.strip(), body=item.body.strip())
        for item in schema.sections
        if item.heading.strip() and item.body.strip()
    )
    examples = tuple(
        NoteExample(title=item.title.strip(), body=item.body.strip())
        for item in schema.examples
        if item.body.strip()
    )
    return Note(
        topic_id=topic.id,
        summary=schema.summary,
        key_points=tuple(schema.key_points),
        diagram=_valid_diagram(schema, topic, evidence, llm, existing_text),
        gaps=gaps,
        # Notes never carry timestamps/source references; schema fields remain
        # tolerated for older model outputs but are discarded here.
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=sections,
        examples=examples,
    )


def generate_notes_batch(
    items: Sequence[tuple[CourseTopic, dict[str, str] | None, Note | None]],
    llm: LLMPort,
) -> dict[str, Note]:
    """Notes for a bounded chunk of topics in ONE model call.

    Args:
        items: ``(topic, excerpts, existing_note)`` per topic.
        llm: Structured-completion adapter.

    Returns:
        Notes keyed by topic id; topics the model omitted are absent
        (callers fall back to per-topic generation for those).
    """
    blocks: list[tuple[str, str, str, str]] = []
    prepared: list[tuple[CourseTopic, str, dict[str, list[str]], str]] = []
    aliases: dict[str, str] = {}
    for index, (topic, excerpts, existing_note) in enumerate(items, start=1):
        alias = f"T{index}"
        aliases[alias] = topic.id
        gaps = compute_gaps(topic)
        evidence = _evidence(topic, excerpts)
        existing_text = _existing_note_text(existing_note)
        blocks.append((alias, topic.title, evidence, existing_text))
        prepared.append((topic, evidence, gaps, existing_text))
    result = llm.complete(
        task="notes",
        prompt_version=PROMPT_VERSION,
        messages=notes_batch_messages(blocks),
        schema=BatchNotesSchema,
    )
    # Models echo short aliases ("T1") far more reliably than opaque ids.
    by_id = {aliases.get(item.topic_id, item.topic_id): item for item in result.notes}
    notes: dict[str, Note] = {}
    for topic, evidence, gaps, existing_text in prepared:
        item = by_id.get(topic.id)
        if item is None:
            logger.warning("batched notes response missing topic %s; caller falls back", topic.id)
            continue
        notes[topic.id] = _note_from_schema(topic, item, evidence, gaps, llm, existing_text)
    return notes
