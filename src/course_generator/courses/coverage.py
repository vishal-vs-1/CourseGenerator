"""Cross-source coverage matrix data (pure domain assembly)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from ..domain.models import CourseTopic, Source


def build_coverage(topics: Sequence[CourseTopic], sources: Sequence[Source]) -> dict[str, Any]:
    """Build a subtopic-by-source coverage matrix for a course.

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
