"""Quiz generation services.

Functions that turn a merged topic into validated questions. They own the
question shape invariants and validation boundary; the builder only orchestrates
and persists. Quizzes do not carry source citations or dates; questions are
grounded in the lesson/evidence passed to the prompt and validated for usable
shape (four-option MCQs with per-option feedback, canonical true/false,
concise objective short answers with accepted alternatives, or rubric-graded
descriptive answers that are never string-matched).
"""

from __future__ import annotations

import hashlib
import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import uuid4

from ..domain.answers import is_rubric_answer
from ..domain.enums import QuestionOrigin, QuestionType
from ..domain.models import CourseTopic, Note, NoteBlock, Question
from ..domain.note_blocks import block_plain_text, section_blocks
from ..domain.refs import (
    LessonRefs,
    objective_pairs,
    resolved_section_id,
)
from ..llm.prompts import PROMPT_VERSION, quiz_messages
from ..llm.schemas import QuestionSchema, QuizSchema
from ..ports.llm import LLMPort

logger = logging.getLogger(__name__)
# At most one focused follow-up request may be made to cover missing lesson
# objectives/sections after deduplication; remaining gaps are reported.
MAX_COVERAGE_RETRIES = 1

# Embedding cosine at or above which a new question duplicates a banked one.
DEDUPE_COSINE = 0.9
# Generated exact-match short answers must stay objective and concise; longer
# answers are descriptive and would be unfair to string-match.
MAX_SHORT_ANSWER_WORDS = 8
# Cognitive categories the quiz prompt asks the model to choose from.
QUESTION_CATEGORIES: frozenset[str] = frozenset(
    {
        "recall",
        "understanding",
        "application",
        "prediction",
        "debugging",
        "comparison",
        "analysis",
        "design",
        "misconception",
    }
)
_CATEGORY_ALIASES: dict[str, str] = {
    "comprehension": "understanding",
    "concept": "understanding",
    "conceptual": "understanding",
    "apply": "application",
    "analyze": "analysis",
    "evaluate": "analysis",
    "synthesis": "design",
    "knowledge": "recall",
    "remember": "recall",
}
DEFAULT_CATEGORY = "understanding"


def _normalize_category(raw: str) -> str:
    """Normalize a model-supplied category to a known cognitive skill."""
    key = "_".join(str(raw or "").strip().casefold().replace("-", " ").split())
    key = _CATEGORY_ALIASES.get(key, key)
    return key if key in QUESTION_CATEGORIES else DEFAULT_CATEGORY


def balanced_option_order(options: Sequence[str], seed_text: str) -> list[str]:
    """Rotate MCQ options deterministically so the answer is not always first.

    The rotation offset comes from a SHA-256 digest of the question prompt, so
    regenerating the same question keeps the same option order while generated
    questions are spread across answer positions. Feedback keyed by exact
    option text stays attached and the stored answer text does not change.

    Args:
        options: Validated option texts in model order.
        seed_text: Stable seed text (the question prompt).

    Returns:
        The option texts rotated by a deterministic offset.
    """
    items = [str(option) for option in options]
    if len(items) <= 1:
        return items
    digest = hashlib.sha256(seed_text.strip().encode("utf-8")).digest()
    offset = int.from_bytes(digest[:4], "big") % len(items)
    return items[offset:] + items[:offset]


def _clean_rubric(items: Sequence[str]) -> tuple[str, ...]:
    """Trim, de-duplicate, and bound rubric criteria."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in items:
        value = str(raw).strip()
        if not value:
            continue
        key = " ".join(value.casefold().split())
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(value[:500])
    return tuple(cleaned)


def _clean_accepted_answers(answer: str, items: Sequence[str]) -> tuple[str, ...]:
    """Trim and de-duplicate accepted short-answer alternatives.

    Falls back to the canonical answer when the model supplied no usable
    alternatives, or when the stored list would otherwise be empty.
    """
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in items:
        value = str(raw).strip()
        if not value:
            continue
        key = " ".join(value.casefold().split())
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(value[:300])
    return tuple(cleaned) if cleaned else (answer[:300],)


def to_question(
    course_id: str,
    topic_id: str,
    item: QuestionSchema,
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
    *,
    lesson_refs: LessonRefs | None = None,
) -> Question | None:
    """Validate and normalize one generated question; drop anything unusable.

    * ``mcq`` needs exactly four non-empty, distinct options (case-insensitive)
      with the answer among them; options are deterministically rotated and
      per-option feedback is kept keyed by exact option text.
    * ``truefalse`` normalizes to canonical options ``("True", "False")`` and
      ignores options/accepted answers/rubric.
    * ``short`` drops any options. Exact-graded answers must be concise
      (``MAX_SHORT_ANSWER_WORDS`` or fewer) and carry cleaned accepted answers
      (falling back to the canonical answer). Rubric-graded short answers need a
      non-empty rubric and are marked for manual self-assessment instead of
      string matching.
    Empty prompts/explanations or invalid types are dropped individually so a
    bad item never sinks a whole batch.

    Args:
        course_id: Owning course.
        topic_id: Owning merged topic.
        item: Model-produced question schema.
        origin: Origin label to stamp on the question (video/extension/gapfill).
        lesson_refs: Valid lesson section/objective references; when supplied,
            question references are resolved/validated against the finished
            lesson and unknown IDs/labels are cleared instead of fabricated.

    Returns:
        The validated domain question, or None when it must be dropped.
    """
    try:
        question_type = QuestionType(item.type)
    except ValueError:
        return None
    prompt = item.prompt.strip()
    explanation = item.explanation.strip()
    answer = item.answer.strip()
    if not prompt or not explanation or not answer:
        return None
    options: list[str] = []
    accepted_answers: tuple[str, ...] = ()
    grading = "exact"
    rubric: tuple[str, ...] = ()
    option_feedback: dict[str, str] = {}
    if question_type is QuestionType.MCQ:
        raw_options = [
            (str(option.text).strip(), str(option.feedback).strip()) for option in item.options
        ]
        if len(raw_options) != 4 or any(not text for text, _ in raw_options):
            return None
        options = [text for text, _ in raw_options]
        if len({text.casefold() for text in options}) != 4:
            return None
        if answer not in options:
            return None
        option_feedback = {text: feedback for text, feedback in raw_options if feedback}
        options = balanced_option_order(options, prompt)
    elif question_type is QuestionType.TRUE_FALSE:
        lowered = answer.casefold()
        if lowered not in {"true", "false"}:
            return None
        answer = "True" if lowered == "true" else "False"
        options = ["True", "False"]
    else:  # SHORT
        if is_rubric_answer(item.grading):
            rubric = _clean_rubric(item.rubric)
            if not rubric:
                return None
            grading = "rubric"
            # Descriptive model answers are shown for self-assessment, never
            # passed through the exact string matcher.
            answer = answer[:2000]
        else:
            if len(answer.split()) > MAX_SHORT_ANSWER_WORDS:
                return None
            accepted_answers = _clean_accepted_answers(answer, item.accepted_answers)
            answer = answer[:300]
    difficulty = max(1, min(3, int(item.difficulty)))
    category = _normalize_category(item.category)
    objective = item.objective.strip()
    objective_id = item.objective_id.strip()
    section = item.section.strip()
    section_id = item.section_id.strip()
    if lesson_refs is not None:
        resolved_section = lesson_refs.resolve_section(section_id, section)
        if resolved_section is None:
            section_id, section = "", ""
        else:
            section_id, section = resolved_section
        resolved_objective = lesson_refs.resolve_objective(objective_id, objective)
        if resolved_objective is None:
            objective_id, objective = "", ""
        else:
            objective_id, objective = resolved_objective
    try:
        return Question(
            id=f"q_{uuid4().hex[:12]}",
            course_id=course_id,
            topic_id=topic_id,
            origin=origin,
            type=question_type,
            prompt=prompt,
            options=tuple(options),
            answer=answer,
            explanation=explanation,
            difficulty=difficulty,
            source_ref=None,
            category=category,
            objective=objective,
            section=section,
            accepted_answers=accepted_answers,
            grading=grading,
            rubric=rubric,
            option_feedback=option_feedback,
            section_id=section_id,
            objective_id=objective_id,
        )
    except ValueError:
        # Domain invariants rejected it despite the checks above; dropping one
        # question must never abort the batch.
        logger.debug("dropping quiz question that failed domain validation")
        return None


def _from_schema(
    course_id: str,
    topic_id: str,
    schema: QuizSchema,
    origin: QuestionOrigin,
    lesson_refs: LessonRefs | None = None,
) -> list[Question]:
    """Keep only generated questions that pass validation."""
    return [
        question
        for item in schema.questions
        if (question := to_question(course_id, topic_id, item, origin, lesson_refs=lesson_refs))
        is not None
    ]


def _evidence(
    topic: CourseTopic,
    excerpts: dict[str, str] | None = None,
) -> str:
    """Evidence handed to the model: excerpts, subtopics, objectives, prereqs.

    Citations/source ids are deliberately omitted: questions do not carry or
    display references. Excerpts cover every linked source kind (video
    transcripts, OCR, PDF page text), so adding books or other sources simply
    enriches the evidence. Learning objectives and prerequisites anchor the
    question set to what the topic is meant to teach.
    """
    lines: list[str] = []
    if excerpts:
        lines.append("Source excerpts:")
        for text in excerpts.values():
            if text:
                lines.append(text)
    if topic.subtopics:
        lines.append("Major subtopics:")
        lines.extend(f"- {subtopic.text}" for subtopic in topic.subtopics)
    if topic.learning_objectives:
        lines.append("Learning objectives:")
        for objective_id, objective in objective_pairs(topic):
            lines.append(f"- {objective} [objective_id: {objective_id}]")
    if topic.prerequisites:
        lines.append("Prerequisites:")
        lines.extend(f"- {prerequisite}" for prerequisite in topic.prerequisites)
    return "\n".join(lines)


def _lesson_block_text(block: NoteBlock) -> str:
    """Render one note block as compact plain text for quiz grounding."""
    if block.type == "code":
        code = block.code.strip()
        if not code:
            return ""
        language = block.language.strip()
        return f"Code ({language}):\n{code}" if language else f"Code:\n{code}"
    if block.type == "output":
        text = block.text.strip()
        return f"Output:\n{text}" if text else ""
    if block.type == "callout":
        text = block.text.strip()
        if not text:
            return ""
        variant = block.variant.replace("_", " ").strip() or "note"
        title = block.title.strip()
        label = f"{variant}: {title}" if title else variant
        return f"[{label}] {text}"
    if block.type == "table":
        parts: list[str] = []
        if block.text.strip():
            parts.append(block.text.strip())
        if block.headers:
            parts.append(" | ".join(block.headers))
        parts.extend(" | ".join(row) for row in block.rows)
        return "\n".join(parts)
    if block.type == "example":
        text = block.text.strip()
        if not text:
            return ""
        title = block.title.strip() or "Example"
        variant = block.variant.replace("_", " ").strip()
        label = f"Example ({variant}): {title}" if variant else f"Example: {title}"
        return f"{label}\n{text}"
    if block.type == "visual":
        caption = block.visual_caption.strip() or block.title.strip()
        if block.diagram:
            from ..notes.structured_diagram import structured_diagram_plain_text

            diagram_text = structured_diagram_plain_text(block.diagram)
            if caption and diagram_text:
                return f"[Visual: {caption}] {diagram_text}"
            return f"[Visual: {caption}]" if caption else diagram_text
        return f"[Visual: {caption}]" if caption else ""
    if block.type == "self_check":
        question = block.question.strip() or block.text.strip()
        if not question:
            return ""
        answer = block.answer.strip()
        return f"Self-check: {question}\nAnswer: {answer}" if answer else f"Self-check: {question}"
    return block_plain_text(block)


def note_to_lesson_text(note: Note | None, *, topic: CourseTopic | None = None) -> str:
    """Serialize a finished Note as compact plain text for the quiz prompt.

    Every section heading/subtopic, stable ``section_id`` marker, and ordered
    block (paragraphs, code, output, callouts, tables, examples, visual
    captions/structured text, self-checks) is included so generated questions
    can be grounded in the learner's actual lesson. When ``topic`` is given,
    stable objective IDs are included alongside objective texts.

    Args:
        note: Generated note for one topic, or None when not available.
        topic: Optional topic supplying learning objective IDs.

    Returns:
        Deterministic lesson text (empty when the note has no content).
    """
    if note is None:
        return ""
    parts: list[str] = []
    summary = note.summary.strip()
    if summary:
        parts.append(f"Summary: {summary}")
    if topic is not None:
        objective_lines = [
            f"- {text} [objective_id: {oid}]" for oid, text in objective_pairs(topic)
        ]
        if objective_lines:
            parts.append("Learning objectives:\n" + "\n".join(objective_lines))
    for index, section in enumerate(note.sections):
        heading = section.heading.strip()
        subtopic = section.subtopic.strip()
        lines: list[str] = []
        if heading and subtopic and subtopic.casefold() != heading.casefold():
            lines.append(f"## {heading} (subtopic: {subtopic})")
        elif heading or subtopic:
            lines.append(f"## {heading or subtopic}")
        lines.append(f"[section_id: {resolved_section_id(section, index)}]")
        for block in section_blocks(section):
            rendered = _lesson_block_text(block)
            if rendered:
                lines.append(rendered)
        if section.diagram and str(section.diagram.get("caption", "")).strip():
            lines.append(f"[Diagram: {str(section.diagram['caption']).strip()}]")
        if lines:
            parts.append("\n".join(lines))
    key_points = [str(point).strip() for point in note.key_points if str(point).strip()]
    if key_points:
        parts.append("Key points:\n" + "\n".join(f"- {point}" for point in key_points))
    for example in note.examples:
        title = example.title.strip() or "Example"
        body = example.body.strip()
        if body:
            parts.append(f"Example: {title}\n{body}")
    return "\n\n".join(parts).strip()


def question_target(topic: CourseTopic, note: Note | None = None) -> int:
    """Adaptive question count for one topic based on its teaching concepts.

    Concepts are the lesson sections when a finished note is available (else
    the topic subtopics) plus the topic's learning objectives; each concept is
    targeted by three questions, clamped to 3..20 to balance coverage against
    prompt/response size.

    Args:
        topic: Merged topic being quizzed.
        note: Optional finished lesson note for the topic.

    Returns:
        Target number of questions in the range 3..20.
    """
    coverage = len(note.sections) if note is not None and note.sections else len(topic.subtopics)
    concepts = max(1, coverage, len(topic.learning_objectives))
    return max(3, min(20, 3 * concepts))


@dataclass(frozen=True)
class CoverageReport:
    """Uncovered lesson sections and objectives after question dedupe.

    Pairs are ``(stable_id, label_text)`` so focused retries can reference the
    exact lesson IDs and explicit reporting can show human labels.
    """

    missing_sections: tuple[tuple[str, str], ...] = ()
    missing_objectives: tuple[tuple[str, str], ...] = ()

    @property
    def is_clear(self) -> bool:
        """True when every usable lesson section and objective is covered."""
        return not self.missing_sections and not self.missing_objectives

    def labels(self) -> list[str]:
        """Human-readable uncovered labels (sections first, then objectives)."""
        return [label for _sid, label in self.missing_sections] + [
            text for _oid, text in self.missing_objectives
        ]


def coverage_report(
    topic: CourseTopic, note: Note | None, questions: Sequence[Question]
) -> CoverageReport:
    """Check section and objective coverage against a finished lesson.

    Questions with invalid/missing references do not satisfy any gap. Legacy
    questions with only textual section/objective labels still count through
    the same normalized fallback used for old stored rows. For backward
    compatibility a question whose objective text matches a section label
    still counts as covering that section (older prompts stored that shape).

    Args:
        topic: Topic carrying stable learning objective IDs/texts.
        note: Completed lesson note, or None to check objectives only.
        questions: All questions that will remain for the topic, including
            newly generated and retained valid questions.

    Returns:
        Coverage report listing uncovered sections and objectives.
    """
    refs = LessonRefs.from_lesson(topic, note)
    missing_sections: list[tuple[str, str]] = []
    missing_objectives: list[tuple[str, str]] = []
    for section in refs.sections:
        covered = any(
            refs.covers_section(question, section)
            or _normalize_ref(getattr(question, "objective", "")) in section.labels
            for question in questions
        )
        if not covered:
            missing_sections.append((section.id, section.label))
    for objective in refs.objectives:
        if not any(refs.covers_objective(question, objective) for question in questions):
            missing_objectives.append((objective.id, objective.text))
    return CoverageReport(
        missing_sections=tuple(missing_sections),
        missing_objectives=tuple(missing_objectives),
    )


def _normalize_ref(value: object) -> str:
    """Normalize a reference label for coverage matching."""
    return " ".join(str(value or "").split()).casefold().rstrip(" .:;!?")


def coverage_gaps(note: Note, questions: Sequence[Question]) -> list[str]:
    """List lesson section labels that no question covers.

    A section is covered when a question's validated ``section_id``/``section``
    or legacy ``objective`` text matches its subtopic or heading.

    Args:
        note: Finished lesson note with sections.
        questions: Questions generated for the topic.

    Returns:
        Uncovered section labels (subtopic preferred, else heading), in note
        order, without duplicates.
    """
    topic = CourseTopic(
        id="__coverage__",
        course_id="__coverage__",
        title="",
        summary="",
        position=0,
        subtopics=(),
    )
    report = coverage_report(topic, note, questions)
    gaps: list[str] = []
    for _sid, label in report.missing_sections:
        if label and label not in gaps:
            gaps.append(label)
    return gaps


def _quiz_questions(
    course_id: str,
    topic: CourseTopic,
    llm: LLMPort,
    count: int,
    *,
    origin: QuestionOrigin,
    excerpts: dict[str, str] | None,
    existing_questions: Sequence[Question] | None,
    lesson: str,
    note: Note | None,
    target_sections: Sequence[tuple[str, str]] = (),
    target_objectives: Sequence[tuple[str, str]] = (),
) -> list[Question]:
    """Run one quiz LLM call, validate refs against the lesson, and drop bad items."""
    existing_text = ""
    if existing_questions:
        existing_text = "\n".join(
            f"- {question.prompt} (answer: {question.answer})"
            for question in existing_questions[:20]
        )
    schema = llm.complete(
        task="quiz",
        prompt_version=PROMPT_VERSION,
        messages=quiz_messages(
            topic.title,
            _evidence(topic, excerpts),
            count,
            existing_questions=existing_text,
            lesson=lesson,
            target_sections=target_sections,
            target_objectives=target_objectives,
        ),
        schema=QuizSchema,
    )
    lesson_refs = LessonRefs.from_lesson(topic, note) if note is not None else None
    return _from_schema(course_id, topic.id, schema, origin, lesson_refs)


def generate_questions(
    course_id: str,
    topic: CourseTopic,
    llm: LLMPort,
    count: int | None,
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
    excerpts: dict[str, str] | None = None,
    existing_questions: Sequence[Question] | None = None,
    lesson: str = "",
    *,
    note: Note | None = None,
) -> list[Question]:
    """Varied questions for one merged topic.

    Args:
        course_id: Owning course.
        topic: Merged topic to question.
        llm: Structured-completion adapter.
        count: Number of questions requested; None uses ``question_target``.
        origin: Origin label (VIDEO normally; EXTENSION for extension calls).
        excerpts: Optional per-source transcript/page text grounding the
            questions.
        existing_questions: Previously generated questions for this topic,
            handed to the model to keep/extend instead of duplicating.
        lesson: Finished lesson text (rendered note) the learner studied; when
            given it is authoritative for the questions.
        note: Finished lesson model; when given, question section/objective
            references are validated against its stable IDs and labels.

    Returns:
        Validated questions; invalid model items are dropped individually.
    """
    if count is None:
        count = question_target(topic, note)
    return _quiz_questions(
        course_id,
        topic,
        llm,
        count,
        origin=origin,
        excerpts=excerpts,
        existing_questions=existing_questions,
        lesson=lesson,
        note=note,
    )


def generate_coverage_questions(
    course_id: str,
    topic: CourseTopic,
    llm: LLMPort,
    count: int,
    *,
    missing_sections: Sequence[tuple[str, str]],
    missing_objectives: Sequence[tuple[str, str]],
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
    excerpts: dict[str, str] | None = None,
    existing_questions: Sequence[Question] | None = None,
    lesson: str = "",
    note: Note | None = None,
) -> list[Question]:
    """Focused bounded-retry questions targeting only uncovered lesson items.

    Args:
        course_id: Owning course.
        topic: Merged topic to question.
        llm: Structured-completion adapter.
        count: Number of focused questions requested.
        missing_sections: ``(section_id, label)`` pairs needing coverage.
        missing_objectives: ``(objective_id, text)`` pairs needing coverage.
        origin: Origin label for generated questions.
        excerpts: Optional source excerpts.
        existing_questions: Already accepted/retained questions (to avoid
            duplicates and repeat material).
        lesson: Finished lesson text with stable ID markers.
        note: Finished lesson model for reference validation.

    Returns:
        Validated questions; invalid model items are dropped individually.
    """
    return _quiz_questions(
        course_id,
        topic,
        llm,
        max(1, count),
        origin=origin,
        excerpts=excerpts,
        existing_questions=existing_questions,
        lesson=lesson,
        note=note,
        target_sections=missing_sections,
        target_objectives=missing_objectives,
    )


def generate_extension_questions(
    course_id: str,
    topic: CourseTopic,
    source_ids: Sequence[str],
    focus: str,
    count: int,
    llm: LLMPort,
    evidence: str | None = None,
) -> list[Question]:
    """Questions about a related focus area beyond the sources.

    Args:
        course_id: Owning course.
        topic: Topic the questions attach to.
        source_ids: Sources in scope (kept for interface compatibility).
        focus: Related topic to extend into.
        count: Number of questions requested.
        llm: Structured-completion adapter.
        evidence: Retrieved timeline text, or None to use ``focus`` alone.

    Returns:
        Validated extension questions.
    """
    del source_ids  # extensions are not tied to source provenance
    schema = llm.complete(
        task="quiz",
        prompt_version=PROMPT_VERSION,
        messages=quiz_messages(f"Extension: {focus}", evidence or focus, count),
        schema=QuizSchema,
    )
    return _from_schema(course_id, topic.id, schema, QuestionOrigin.EXTENSION)


def generate_gap_questions(
    course_id: str,
    topic: CourseTopic,
    missing: Sequence[str],
    count: int,
    llm: LLMPort,
) -> list[Question]:
    """Questions for ideas that some sources do not cover.

    Args:
        course_id: Owning course.
        topic: Merged topic with coverage gaps.
        missing: Subtopic texts missing from at least one source.
        count: Number of questions requested per call.
        llm: Structured-completion adapter.

    Returns:
        Validated gap-fill questions.
    """
    schema = llm.complete(
        task="quiz",
        prompt_version=PROMPT_VERSION,
        messages=quiz_messages(
            f"Missing ideas: {', '.join(missing)}",
            "\n".join(missing),
            count,
        ),
        schema=QuizSchema,
    )
    return _from_schema(course_id, topic.id, schema, QuestionOrigin.GAPFILL)


def _cosine(left: Sequence[float], right: Sequence[float]) -> float:
    """Cosine similarity of two equal-length vectors (0.0 for zero vectors)."""
    if len(left) != len(right):
        return 0.0
    dot = sum(a * b for a, b in zip(left, right, strict=True))
    left_norm = math.sqrt(sum(a * a for a in left))
    right_norm = math.sqrt(sum(b * b for b in right))
    if left_norm == 0 or right_norm == 0:
        return 0.0
    return dot / (left_norm * right_norm)


def dedupe_against_bank(
    new_questions: Sequence[Question],
    bank: Sequence[Question],
    llm: LLMPort,
    *,
    threshold: float = DEDUPE_COSINE,
    vectors: dict[str, Sequence[float]] | None = None,
) -> list[Question]:
    """Drop new questions that near-duplicate banked (or earlier new) ones.

    Embeddings make reworded duplicates catchable, which the exact
    ``content_hash`` cannot. Dedupe is best-effort: if embeddings are
    unavailable the questions pass through (the exact hash still applies at
    insert time) rather than failing quiz generation.

    Args:
        new_questions: Freshly generated questions to filter.
        bank: Questions already in the bank to dedupe against.
        llm: Embedding adapter.
        threshold: Cosine similarity at/above which a question is a duplicate.
        vectors: Embeddings by question text, shared by the caller across calls
            so each question is embedded once per build instead of once per
            topic. Updated in place.

    Returns:
        The subset of ``new_questions`` that are not near-duplicates.
    """
    if not new_questions:
        return []
    known = vectors if vectors is not None else {}
    new_texts = [f"{q.prompt}\n{q.answer}" for q in new_questions]
    bank_texts = [f"{q.prompt}\n{q.answer}" for q in bank]
    missing = [text for text in dict.fromkeys(new_texts + bank_texts) if text not in known]
    try:
        if missing:
            known.update(zip(missing, llm.embed(missing), strict=True))
    except Exception:  # embeddings are an optimisation here, never fatal
        logger.warning("embedding dedupe unavailable; keeping all new questions", exc_info=True)
        return list(new_questions)
    kept: list[Question] = []
    kept_vectors: list[Sequence[float]] = [known[text] for text in bank_texts]
    for question, text in zip(new_questions, new_texts, strict=True):
        vector = known[text]
        if any(_cosine(vector, other) >= threshold for other in kept_vectors):
            continue
        kept.append(question)
        kept_vectors.append(vector)
    return kept
