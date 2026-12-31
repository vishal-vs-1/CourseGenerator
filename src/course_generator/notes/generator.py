"""Notes generation for one merged topic.

Turns a course topic into a ``Note``: per-subtopic sections with model-ordered
content blocks (paragraphs, code/output, callouts, tables, examples, optional
visual, self-checks), summary generated last, key points, and internal
per-source gaps (used for gap-fill quiz generation, never rendered in notes).
Notes carry no timestamps or source references. Source content, major subtopics,
learning objectives, and an advisory subject teaching strategy ground the
model. Legacy body/examples/visual/diagram fields remain supported for older
prompts/rows and manual notes; invalid visuals are repaired once then dropped.
Every fresh result is checked by ``notes/validation.py`` after normalization and
retried up to two times with specific validation errors before raising.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from uuid import uuid4

from ..domain.errors import ValidationError
from ..domain.models import CourseTopic, Note, NoteBlock, NoteExample, NoteSection
from ..domain.note_blocks import (
    CALLOUT_VARIANTS,
    EXAMPLE_VARIANTS,
    normalize_block_type,
)
from ..llm.prompts import (
    PROMPT_VERSION,
    diagram_repair_messages,
    notes_messages,
    visual_repair_messages,
)
from ..llm.schemas import (
    DiagramSchema,
    NoteBlockSchema,
    NotesSchema,
    VisualSchema,
)
from ..ports.llm import LLMPort
from .diagrams import validate_mermaid
from .validation import validate_generated_note
from .visuals import visual_html_error

logger = logging.getLogger(__name__)
# One initial notes call plus two repair attempts with specific validation
# errors, matching the gateway's two-retry schema-repair budget.
_MAX_NOTE_ATTEMPTS = 3


def _new_section_id() -> str:
    """Return a stable section id stored with a generated note section."""
    return f"sec_{uuid4().hex[:12]}"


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
    """Full source content plus numbered major subtopics, without references.

    Source ids, timestamps, and coverage metadata are intentionally omitted so
    the model writes clean study prose with no citations to leak into notes.
    The numbered subtopic checklist is echoed back verbatim in each section's
    ``subtopic`` field so no subtopic is lost.
    """
    lines: list[str] = []
    if excerpts:
        lines.append("SOURCE CONTENT:")
        for text in excerpts.values():
            if text:
                lines.append(text)
    if topic.subtopics:
        lines.append(
            "MAJOR SUBTOPICS (create exactly one section per item in this order, "
            "echoing each text verbatim in `subtopic`):"
        )
        lines.extend(
            f"{index}. {subtopic.text}" for index, subtopic in enumerate(topic.subtopics, start=1)
        )
    if topic.learning_objectives:
        lines.append("LEARNING OBJECTIVES:")
        lines.extend(f"- {objective}" for objective in topic.learning_objectives)
    if topic.prerequisites:
        lines.append("PREREQUISITES (assume these are already known; connect to them briefly):")
        lines.extend(f"- {prerequisite}" for prerequisite in topic.prerequisites)
    return "\n".join(lines)


def _validate_diagram(
    diagram: DiagramSchema | None,
    *,
    topic_title: str,
    log_context: str,
    llm: LLMPort,
) -> dict[str, str] | None:
    """Validate one Mermaid diagram and repair it once before dropping it.

    Args:
        diagram: Model-produced diagram schema, or None when omitted.
        topic_title: Topic/section label used in the focused repair prompt.
        log_context: Short log identifier (topic id + section position).
        llm: Structured-completion adapter used for the repair call.

    Returns:
        Validated diagram ``{kind, mermaid, caption}``, or None when absent or
        still invalid after one focused repair.
    """
    if diagram is None:
        return None
    error = validate_mermaid(diagram.mermaid)
    if error is None:
        return diagram.model_dump()
    logger.warning("%s diagram invalid (%s); asking for a repair", log_context, error)
    try:
        repaired = llm.complete(
            task="notes",
            prompt_version=PROMPT_VERSION,
            messages=diagram_repair_messages(topic_title, diagram.mermaid, error),
            schema=DiagramSchema,
        )
    except ValidationError as exc:
        # A failed repair must drop only the optional diagram, never prose.
        logger.warning("%s diagram repair failed (%s); dropping it", log_context, exc)
        return None
    if not repaired.mermaid.strip():
        logger.warning("%s diagram repair returned an empty diagram; dropping it", log_context)
        return None
    if validate_mermaid(repaired.mermaid) is not None:
        logger.warning("%s diagram still invalid after repair; dropping it", log_context)
        return None
    return repaired.model_dump()


def _valid_diagram(
    schema: NotesSchema,
    topic: CourseTopic,
    evidence: str,
    llm: LLMPort,
    existing_note: str = "",
) -> dict[str, str] | None:
    """Validate the legacy note-level diagram after one focused repair.

    Args:
        schema: Already-validated notes whose optional diagram is checked.
        topic: Topic the notes belong to (used for logging and repair prompt).
        evidence: Unused by the focused repair; kept for signature stability.
        llm: Structured-completion adapter.
        existing_note: Unused by the focused repair; kept for signature stability.

    Returns:
        The validated diagram as ``{kind, mermaid, caption}``, or None when the
        model omitted it or the one repair attempt did not yield a valid diagram.
    """
    del evidence, existing_note
    return _validate_diagram(
        schema.diagram,
        topic_title=topic.title,
        log_context=f"topic {topic.id}",
        llm=llm,
    )


def _validate_visual(
    visual_html: str,
    visual_caption: str,
    *,
    topic_title: str,
    log_context: str,
    llm: LLMPort,
) -> tuple[str, str]:
    """Validate one HTML/CSS section visual, repairing it once when invalid.

    Args:
        visual_html: Model-produced HTML/CSS fragment (empty when omitted).
        visual_caption: Caption for the visual.
        topic_title: Topic/section label used in the focused repair prompt.
        log_context: Short log identifier (topic id + section position).
        llm: Structured-completion adapter used for the focused repair call.

    Returns:
        ``(visual_html, visual_caption)``; both empty when absent or still
        invalid after one repair (prose/examples stay untouched).
    """
    raw = visual_html.strip()
    caption = visual_caption.strip()
    if not raw:
        return "", ""
    error = visual_html_error(raw)
    if error is not None:
        logger.warning("%s visual HTML invalid (%s); asking for a repair", log_context, error)
        try:
            repaired = llm.complete(
                task="notes",
                prompt_version=PROMPT_VERSION,
                messages=visual_repair_messages(topic_title, raw, error),
                schema=VisualSchema,
            )
        except ValidationError as exc:
            logger.warning("%s visual repair failed (%s); dropping visual", log_context, exc)
            return "", ""
        raw = repaired.visual_html.strip()
        caption = (repaired.visual_caption or caption).strip()
        if not raw:
            logger.warning("%s visual repair returned empty HTML; dropping visual", log_context)
            return "", ""
        remaining = visual_html_error(raw)
        if remaining is not None:
            logger.warning(
                "%s visual still invalid after repair (%s); dropping visual",
                log_context,
                remaining,
            )
            return "", ""
    return raw, caption


def _block_markdown(block: NoteBlock) -> str:
    """Render one ordered block as compact Markdown context for prompts."""
    if block.type == "code":
        language = block.language.strip()
        return f"```{language}\n{block.code}\n```"
    if block.type == "output":
        return f"Output:\n```\n{block.text}\n```"
    if block.type == "example":
        label = block.variant.replace("_", " ") if block.variant else "worked"
        title = block.title or "Worked example"
        return f"#### Example ({label}): {title}\n{block.text}"
    if block.type == "callout":
        label = (block.variant or "note").replace("_", " ").title()
        prefix = f"{label}: {block.title}" if block.title else label
        return f"> **{prefix}**\n> {block.text}".replace("\n", "\n> ")
    if block.type == "table":
        header = " | ".join(block.headers)
        divider = " | ".join("---" for _ in block.headers)
        rows = "\n".join(" | ".join(row) for row in block.rows)
        return "\n".join(part for part in (header, divider, rows) if part)
    if block.type == "visual":
        caption = block.visual_caption or "visual"
        return f"[Visual: {caption}]"
    if block.type == "self_check":
        answer = f"\nAnswer: {block.answer}" if block.answer else ""
        return f"**Check your understanding:** {block.question}{answer}"
    return block.text


def _existing_note_text(existing_note: Note | None) -> str:
    """Render an existing note as compact Markdown context for revise/extend."""
    if existing_note is None:
        return ""
    parts: list[str] = [existing_note.summary]
    for section in existing_note.sections:
        if section.subtopic:
            parts.append(f"Subtopic: {section.subtopic}")
        heading = f"## {section.heading}"
        if section.blocks:
            body = "\n\n".join(_block_markdown(block) for block in section.blocks)
            parts.append(f"{heading}\n{body}".strip())
            if section.diagram and section.diagram.get("mermaid"):
                parts.append(f"```mermaid\n{section.diagram['mermaid']}\n```")
            continue
        parts.append(f"{heading}\n{section.body}")
        for example in section.examples:
            label = example.title or "Example"
            parts.append(f"### Example: {label}\n{example.body}")
        if section.diagram and section.diagram.get("mermaid"):
            parts.append(f"```mermaid\n{section.diagram['mermaid']}\n```")
        if section.visual_caption or section.visual_html:
            parts.append(f"Visual caption: {section.visual_caption or 'unnamed visual'}")
    if not existing_note.sections:
        parts.extend(f"- {point}" for point in existing_note.key_points)
    for example in existing_note.examples:
        label = example.title or "Example"
        parts.append(f"### Example: {label}\n{example.body}")
    if existing_note.diagram and existing_note.diagram.get("mermaid"):
        parts.append(f"```mermaid\n{existing_note.diagram['mermaid']}\n```")
    return "\n".join(part for part in parts if part.strip()).strip()


def _build_block(
    item: NoteBlockSchema,
    *,
    topic_title: str,
    log_context: str,
    llm: LLMPort,
) -> NoteBlock | None:
    """Validate and normalize one model-produced content block.

    Invalid or empty blocks are dropped individually so one malformed table or
    unsafe visual never discards a section's prose. Visual blocks get one
    focused repair attempt through ``_validate_visual``.
    """
    block_type, implied_variant = normalize_block_type(item.type)
    variant = (item.variant.strip().lower().replace(" ", "_") or implied_variant).strip()
    text = item.text.strip()
    title = item.title.strip()
    if block_type == "paragraph":
        return NoteBlock(type="paragraph", text=text) if text else None
    if block_type == "code":
        code = item.code.strip() or text
        return NoteBlock(type="code", language=item.language.strip(), code=code) if code else None
    if block_type == "output":
        return NoteBlock(type="output", text=text) if text else None
    if block_type == "callout":
        if not text:
            return None
        if variant not in CALLOUT_VARIANTS:
            variant = "note"
        return NoteBlock(type="callout", text=text, title=title, variant=variant)
    if block_type == "table":
        headers = tuple(header.strip() for header in item.headers if header.strip())
        if not headers:
            return None
        rows: list[tuple[str, ...]] = []
        for raw_row in item.rows:
            cells = [str(cell).strip() for cell in raw_row]
            if not any(cells):
                continue
            cells = (cells + [""] * len(headers))[: len(headers)]
            rows.append(tuple(cells))
        if not rows:
            return None
        return NoteBlock(type="table", headers=headers, rows=tuple(rows), title=title)
    if block_type == "example":
        if not text:
            return None
        if variant not in EXAMPLE_VARIANTS:
            variant = "worked"
        return NoteBlock(
            type="example",
            title=title or "Worked example",
            text=text,
            variant=variant,
        )
    if block_type == "visual":
        caption = item.visual_caption.strip()
        if item.diagram is not None:
            # Prefer validated structured diagram data; renderers show one
            # representation and ignore any legacy visual_html on the same block.
            return NoteBlock(
                type="visual",
                visual_caption=caption,
                diagram=item.diagram.normalized(),
            )
        visual_html, visual_caption = _validate_visual(
            item.visual_html,
            caption,
            topic_title=topic_title,
            log_context=log_context,
            llm=llm,
        )
        if not visual_html:
            return None
        return NoteBlock(type="visual", visual_html=visual_html, visual_caption=visual_caption)
    if block_type == "self_check":
        question = (item.question or text).strip()
        if not question:
            return None
        return NoteBlock(
            type="self_check",
            question=question,
            answer=item.answer.strip(),
        )
    return None


def _assign_block_ids(blocks: list[NoteBlock]) -> tuple[NoteBlock, ...]:
    """Assign deterministic per-section ids ``b1``..``bn`` in final order.

    Args:
        blocks: Validated blocks of one section after invalid/empty blocks
            were filtered out.

    Returns:
        The blocks copied with ids ``b1``, ``b2``, ... in order. Ids are
        assigned server-side so model output can never omit or collide them.
    """
    return tuple(replace(block, id=f"b{index}") for index, block in enumerate(blocks, start=1))


def generate_note(
    topic: CourseTopic,
    llm: LLMPort,
    excerpts: dict[str, str] | None = None,
    existing_note: Note | None = None,
    instruction: str = "",
    *,
    strategy: str = "general",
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
        strategy: Advisory subject teaching strategy from
            ``domain.teaching.detect_subject_strategy``.

    Returns:
        The note to persist with computed gaps, per-subtopic sections with
        ordered blocks (legacy fields only for old model output), and no
        timestamp/source references.

    Raises:
        ValidationError: The final normalized note still failed semantic
            validation after three total attempts.
    """
    gaps = compute_gaps(topic)
    evidence = _evidence(topic, excerpts)
    existing_text = _existing_note_text(existing_note)
    errors: list[str] = []
    for attempt in range(1, _MAX_NOTE_ATTEMPTS + 1):
        schema = llm.complete(
            task="notes",
            prompt_version=PROMPT_VERSION,
            messages=notes_messages(
                topic.title,
                evidence,
                existing_note=existing_text,
                instruction=instruction,
                strategy=strategy,
                validation_errors=errors,
            ),
            schema=NotesSchema,
        )
        note = _note_from_schema(topic, schema, evidence, gaps, llm, existing_text)
        errors = validate_generated_note(topic, note)
        if not errors:
            return note
        logger.warning(
            "generated note for topic %s failed validation (attempt %d/%d): %s",
            topic.id,
            attempt,
            _MAX_NOTE_ATTEMPTS,
            "; ".join(errors),
        )
    raise ValidationError(
        f"note for {topic.title!r} failed validation after {_MAX_NOTE_ATTEMPTS} "
        f"attempts: {'; '.join(errors)}"
    )


def _note_from_schema(
    topic: CourseTopic,
    schema: NotesSchema,
    evidence: str,
    gaps: dict[str, list[str]],
    llm: LLMPort,
    existing_text: str,
) -> Note:
    """Assemble a Note from one validated schema item.

    New-format sections carry their own inline examples and optional diagram.
    Legacy model outputs that only fill note-level ``examples``/``diagram``
    still work through the fallback branches below. The final note is then
    checked by ``validate_generated_note`` before ``generate_note`` returns it.
    """
    del evidence, existing_text  # kept for signature stability with callers
    sections_list: list[NoteSection] = []
    has_section_examples = False
    has_section_diagrams = False
    for index, item in enumerate(schema.sections, start=1):
        heading = item.heading.strip()
        body = item.body.strip()
        if not heading:
            continue
        section_topic = (
            f"{topic.title} - {item.subtopic.strip() or heading}"
            if item.subtopic.strip()
            else topic.title
        )
        blocks: list[NoteBlock] = []
        if item.blocks:
            for block_index, raw_block in enumerate(item.blocks, start=1):
                built = _build_block(
                    raw_block,
                    topic_title=section_topic,
                    log_context=f"topic {topic.id} section {index} block {block_index}",
                    llm=llm,
                )
                if built is not None:
                    blocks.append(built)
            # A section with blocks does not need legacy body/visual fields.
            if not blocks:
                continue
            # Stable ids are assigned after filtering so kept blocks are b1..bn.
            blocks = list(_assign_block_ids(blocks))
            # Derive legacy convenience fields for older API consumers/tests;
            # renderers and the SPA prefer ordered blocks and never duplicate.
            legacy_body = "\n\n".join(
                block.text for block in blocks if block.type == "paragraph" and block.text
            )
            legacy_examples = tuple(
                NoteExample(title=block.title, body=block.text)
                for block in blocks
                if block.type == "example" and block.text
            )
            legacy_visual = next((block for block in blocks if block.type == "visual"), None)
            if legacy_examples:
                has_section_examples = True
            sections_list.append(
                NoteSection(
                    heading=heading,
                    body=legacy_body,
                    id=_new_section_id(),
                    subtopic=item.subtopic.strip(),
                    examples=legacy_examples,
                    visual_html=legacy_visual.visual_html if legacy_visual else "",
                    visual_caption=legacy_visual.visual_caption if legacy_visual else "",
                    blocks=tuple(blocks),
                )
            )
            continue
        if not body:
            continue
        examples = tuple(
            NoteExample(title=example.title.strip(), body=example.body.strip())
            for example in item.examples
            if example.body.strip()
        )
        if examples:
            has_section_examples = True
        visual_html, visual_caption = _validate_visual(
            item.visual_html,
            item.visual_caption,
            topic_title=section_topic,
            log_context=f"topic {topic.id} section {index}",
            llm=llm,
        )
        diagram = _validate_diagram(
            item.diagram,
            topic_title=section_topic,
            log_context=f"topic {topic.id} section {index}",
            llm=llm,
        )
        if diagram is not None:
            has_section_diagrams = True
        sections_list.append(
            NoteSection(
                heading=heading,
                body=body,
                id=_new_section_id(),
                subtopic=item.subtopic.strip(),
                examples=examples,
                diagram=diagram,
                visual_html=visual_html,
                visual_caption=visual_caption,
            )
        )
    legacy_examples = tuple(
        NoteExample(title=example.title.strip(), body=example.body.strip())
        for example in schema.examples
        if example.body.strip()
    )
    # Keep note-level examples/diagram only when no section-level content was
    # returned, so new notes render inline and legacy notes still render.
    examples = () if has_section_examples else legacy_examples
    diagram = None if has_section_diagrams else _valid_diagram(schema, topic, "", llm, "")
    return Note(
        topic_id=topic.id,
        summary=schema.summary,
        key_points=tuple(schema.key_points),
        diagram=diagram,
        gaps=gaps,
        # Notes never carry timestamps/source references; schema fields remain
        # tolerated for older model outputs but are discarded here.
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=tuple(sections_list),
        examples=examples,
    )
