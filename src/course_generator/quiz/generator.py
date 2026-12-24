"""Quiz generation services.

Functions that turn a merged topic into validated questions. They own the
question shape invariants and validation boundary; the builder only orchestrates
and persists. Quizzes do not carry source citations or dates; questions are
grounded in the evidence passed to the prompt and validated for usable shape
(multiple-choice options/answer, true/false normalization, short answers).
"""

from __future__ import annotations

import logging
import math
from collections.abc import Sequence
from uuid import uuid4

from ..domain.enums import QuestionOrigin, QuestionType
from ..domain.models import CourseTopic, Question
from ..llm.prompts import PROMPT_VERSION, quiz_batch_messages, quiz_messages
from ..llm.schemas import BatchQuizSchema, QuestionSchema, QuizSchema
from ..ports.llm import LLMPort

logger = logging.getLogger(__name__)

# Embedding cosine at or above which a new question duplicates a banked one.
DEDUPE_COSINE = 0.9


def to_question(
    course_id: str,
    topic_id: str,
    item: QuestionSchema,
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
) -> Question | None:
    """Validate and normalize one generated question; drop anything unusable.

    * ``mcq`` needs at least two options and the answer among them.
    * ``truefalse`` normalizes to canonical options ``("True", "False")``.
    * ``short`` drops any options (rendered as a text input) and needs a
      non-empty concise answer.
    Empty prompts/explanations or invalid types are dropped individually so a
    bad item never sinks a whole batch.

    Args:
        course_id: Owning course.
        topic_id: Owning merged topic.
        item: Model-produced question schema.
        origin: Origin label to stamp on the question (video/extension/gapfill).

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
    options = [str(option).strip() for option in item.options if str(option).strip()]
    if not prompt or not explanation or not answer:
        return None
    if question_type is QuestionType.MCQ:
        if len(options) < 2 or answer not in options:
            return None
    elif question_type is QuestionType.TRUE_FALSE:
        lowered = answer.casefold()
        if lowered not in {"true", "false"}:
            return None
        answer = "True" if lowered == "true" else "False"
        options = ["True", "False"]
    else:  # SHORT
        options = []
        answer = answer[:300]
    difficulty = max(1, min(3, int(item.difficulty)))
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
) -> list[Question]:
    """Keep only generated questions that pass validation."""
    return [
        question
        for item in schema.questions
        if (question := to_question(course_id, topic_id, item, origin)) is not None
    ]


def _evidence(
    topic: CourseTopic,
    excerpts: dict[str, str] | None = None,
) -> str:
    """Evidence handed to the model: source excerpts plus major subtopics.

    Citations/source ids are deliberately omitted: questions do not carry or
    display references. Excerpts cover every linked source kind (video
    transcripts, OCR, PDF page text), so adding books or other sources simply
    enriches the evidence.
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
    return "\n".join(lines)


def generate_questions(
    course_id: str,
    topic: CourseTopic,
    llm: LLMPort,
    count: int,
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
    excerpts: dict[str, str] | None = None,
    existing_questions: Sequence[Question] | None = None,
) -> list[Question]:
    """Varied questions for one merged topic.

    Args:
        course_id: Owning course.
        topic: Merged topic to question.
        llm: Structured-completion adapter.
        count: Number of questions requested.
        origin: Origin label (VIDEO normally; EXTENSION for extension calls).
        excerpts: Optional per-source transcript/page text grounding the
            questions.
        existing_questions: Previously generated questions for this topic,
            handed to the model to keep/extend instead of duplicating.

    Returns:
        Validated questions; invalid model items are dropped individually.
    """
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
        ),
        schema=QuizSchema,
    )
    return _from_schema(course_id, topic.id, schema, origin)


def generate_questions_batch(
    course_id: str,
    items: Sequence[
        tuple[
            CourseTopic,
            dict[str, str] | None,
            Sequence[Question] | None,
        ]
    ],
    llm: LLMPort,
    count: int,
    origin: QuestionOrigin = QuestionOrigin.VIDEO,
) -> dict[str, list[Question]]:
    """Questions for a bounded chunk of topics in ONE model call.

    Args:
        course_id: Owning course.
        items: ``(topic, excerpts, existing_questions)`` per topic.
        llm: Structured-completion adapter.
        count: Questions requested per topic.
        origin: Origin label for the produced questions.

    Returns:
        Questions keyed by topic id; topics the model omitted are absent
        (callers fall back per-topic for those).
    """
    blocks: list[tuple[str, str, str, str]] = []
    prepared: list[CourseTopic] = []
    aliases: dict[str, str] = {}
    for index, (topic, excerpts, existing_questions) in enumerate(items, start=1):
        alias = f"T{index}"
        aliases[alias] = topic.id
        existing_text = ""
        if existing_questions:
            existing_text = "\n".join(
                f"- {question.prompt} (answer: {question.answer})"
                for question in existing_questions[:20]
            )
        blocks.append((alias, topic.title, _evidence(topic, excerpts), existing_text))
        prepared.append(topic)
    result = llm.complete(
        task="quiz",
        prompt_version=PROMPT_VERSION,
        messages=quiz_batch_messages(blocks, count),
        schema=BatchQuizSchema,
    )
    by_id = {aliases.get(item.topic_id, item.topic_id): item for item in result.topics}
    questions_by_topic: dict[str, list[Question]] = {}
    for topic in prepared:
        item = by_id.get(topic.id)
        if item is None:
            logger.warning("batched quiz response missing topic %s; caller falls back", topic.id)
            continue
        questions_by_topic[topic.id] = _from_schema(
            course_id,
            topic.id,
            QuizSchema(questions=item.questions),
            origin,
        )
    return questions_by_topic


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
