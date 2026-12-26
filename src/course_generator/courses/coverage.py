"""Cross-source coverage read models (pure domain assembly).

The default course coverage payload is a cheap per-topic summary; the detailed
subtopic-by-source missing matrix is assembled only for one requested topic.
No writes, I/O, or LLM calls live here.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from typing import Any

from ..domain.models import CourseTopic, Question, Source


def _source_column(source: Source) -> dict[str, str]:
    """Serialize a source into the coverage column identity shape."""
    return {"id": source.id, "title": source.title, "kind": source.kind.value}


def build_coverage_summary(
    topics: Sequence[CourseTopic],
    sources: Sequence[Source],
    questions: Sequence[Question] = (),
) -> dict[str, Any]:
    """Build a cheap course coverage summary without missing-source matrices.

    Args:
        topics: Merged course topics in outline order.
        sources: Course sources in insertion order.
        questions: Course questions used for per-topic practice counts.

    Returns:
        Summary mapping with topic/subtopic totals, supported versus unsupported
        subtopic counts, and per-topic counts. Only valid course source ids in
        ``covered_by`` count toward support or ``source_count``.
    """
    valid_source_ids = {source.id for source in sources}
    question_counts = Counter(
        question.topic_id for question in questions if question.topic_id is not None
    )
    topic_rows: list[dict[str, Any]] = []
    subtopic_count = 0
    supported_count = 0
    for topic in topics:
        topic_sources: set[str] = set()
        uncited_count = 0
        for subtopic in topic.subtopics:
            covered = {sid for sid in subtopic.covered_by if sid in valid_source_ids}
            if covered:
                supported_count += 1
                topic_sources.update(covered)
            else:
                uncited_count += 1
        subtopic_count += len(topic.subtopics)
        topic_rows.append(
            {
                "id": topic.id,
                "title": topic.title,
                "subtopic_count": len(topic.subtopics),
                "source_count": len(topic_sources),
                "question_count": question_counts.get(topic.id, 0),
                "uncited_count": uncited_count,
            }
        )
    return {
        "topic_count": len(topics),
        "subtopic_count": subtopic_count,
        "supported_subtopic_count": supported_count,
        "unsupported_subtopic_count": subtopic_count - supported_count,
        "topics": topic_rows,
    }


def build_topic_coverage_detail(
    course_id: str,
    topic: CourseTopic,
    sources: Sequence[Source],
    questions: Sequence[Question] = (),
) -> dict[str, Any]:
    """Build the on-demand missing-source detail for one topic.

    Args:
        course_id: Course the topic belongs to.
        topic: Merged topic selected by id within the course.
        sources: Course sources in insertion order.
        questions: Course questions used for the topic's practice count.

    Returns:
        Topic detail with source columns, source ids, question count, and one
        row per subtopic listing covered and missing course source ids.
    """
    source_ids = [source.id for source in sources]
    source_id_set = set(source_ids)
    subtopics: list[dict[str, Any]] = []
    for subtopic in topic.subtopics:
        covered = [sid for sid in subtopic.covered_by if sid in source_id_set]
        covered_set = set(covered)
        missing = [sid for sid in source_ids if sid not in covered_set]
        subtopics.append(
            {
                "text": subtopic.text,
                "covered_by": covered,
                "missing": missing,
            }
        )
    question_count = sum(1 for question in questions if question.topic_id == topic.id)
    return {
        "course_id": course_id,
        "topic": {"id": topic.id, "title": topic.title},
        "sources": [_source_column(source) for source in sources],
        "source_ids": source_ids,
        "question_count": question_count,
        "subtopics": subtopics,
    }


def build_coverage(topics: Sequence[CourseTopic], sources: Sequence[Source]) -> dict[str, Any]:
    """Build a full subtopic-by-source coverage matrix for a course.

    Legacy detailed matrix retained as an importable helper; HTTP routes serve
    ``build_coverage_summary`` and ``build_topic_coverage_detail`` instead so
    missing-source relationships are computed only on demand.

    Args:
        topics: Merged course topics in outline order.
        sources: Course sources in insertion order.

    Returns:
        JSON-friendly mapping with ``sources`` columns, ``topics`` rows (each
        subtopic lists covered source ids and missing source ids), gaps per
        source, and ``single_source_subtopics`` highlighting concepts covered
        by exactly one source.
    """
    source_ids = [source.id for source in sources]
    source_titles = {source.id: source.title for source in sources}
    matrix_topics: list[dict[str, Any]] = []
    gaps: dict[str, list[str]] = {source.id: [] for source in sources}
    single_source: list[dict[str, Any]] = []
    for topic in topics:
        subtopics: list[dict[str, Any]] = []
        for subtopic in topic.subtopics:
            covered = [sid for sid in subtopic.covered_by if sid in source_titles]
            # Source ids referenced but not in covered_by still count as
            # related columns, never as coverage.
            missing = [sid for sid in source_ids if sid not in covered]
            subtopics.append(
                {
                    "text": subtopic.text,
                    "covered_by": covered,
                    "missing": missing,
                }
            )
            for sid in missing:
                gaps[sid].append(subtopic.text)
            if len(covered) == 1:
                single_source.append(
                    {
                        "topic_id": topic.id,
                        "topic_title": topic.title,
                        "subtopic": subtopic.text,
                        "source_id": covered[0],
                        "source_title": source_titles[covered[0]],
                    }
                )
        matrix_topics.append(
            {
                "id": topic.id,
                "title": topic.title,
                "subtopics": subtopics,
            }
        )
    return {
        "sources": [
            {"id": source.id, "title": source.title, "kind": source.kind.value}
            for source in sources
        ],
        "topics": matrix_topics,
        "gaps_by_source": gaps,
        "single_source_subtopics": single_source,
        "source_ids": source_ids,
    }
