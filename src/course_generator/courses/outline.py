"""Course outline ordering.

Deterministic ordering (the default) sorts topics by their earliest
provenance: source insertion order first, then the earliest subtopic ref
(timestamp or page) inside that source, and then applies prerequisite-aware
topological ordering while keeping that provenance order as the tie-break.
An LLM proposal is available behind ``outline_mode="llm"``; it is accepted
only when it is an exact permutation of the course's topics and respects
every resolvable prerequisite edge, otherwise the deterministic topological
order is used.
"""

from __future__ import annotations

import heapq
import logging
import re
from collections.abc import Sequence

from ..domain.errors import CourseGeneratorError
from ..domain.models import CourseTopic
from ..llm.prompts import PROMPT_VERSION, outline_messages
from ..llm.schemas import OutlineSchema
from ..ports.llm import LLMPort
from ..storage.repositories import TopicRepository

logger = logging.getLogger(__name__)
_TITLE_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def _normalized_title(title: str) -> str:
    """Case/whitespace/punctuation-insensitive key for prerequisite matching."""
    return _TITLE_NON_ALNUM.sub("", title.casefold())


def _resolved_prerequisite_edges(
    course_topics: Sequence[CourseTopic],
) -> list[tuple[str, str]]:
    """Resolve prerequisite titles to ``(prerequisite_id, topic_id)`` edges.

    Prerequisites match another topic's title ignoring case, whitespace, and
    punctuation. Unknown prerequisites and self-references are ignored, and
    duplicate edges appear once in first-seen order.

    Args:
        course_topics: Topics in the course carrying titles and prerequisites.

    Returns:
        Directed prerequisite edges where the prerequisite id must precede the
        dependent topic id.
    """
    ids_by_title: dict[str, list[str]] = {}
    for topic in course_topics:
        key = _normalized_title(topic.title)
        if key:
            ids_by_title.setdefault(key, []).append(topic.id)
    edges: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for topic in course_topics:
        for prerequisite in topic.prerequisites:
            key = _normalized_title(prerequisite)
            if not key:
                continue
            for prerequisite_id in ids_by_title.get(key, ()):
                if prerequisite_id == topic.id:
                    continue
                edge = (prerequisite_id, topic.id)
                if edge not in seen:
                    seen.add(edge)
                    edges.append(edge)
    return edges


def prerequisite_order(
    course_topics: Sequence[CourseTopic],
    base_order: Sequence[str] | None = None,
) -> list[str]:
    """Return a prerequisite-respecting deterministic permutation of topic ids.

    Prerequisite titles resolve against the course's topic titles; unresolved
    or self prerequisites are ignored. Kahn's algorithm emits ready topics in
    ``base_order`` (or ``course_topics`` order when omitted), so courses with
    no prerequisites keep their provenance order. A cycle is broken by
    emitting the remaining topic with the smallest base rank, logging a
    warning and continuing, so the result always contains every topic id once.

    Args:
        course_topics: Topics in the course, carrying title and prerequisites.
        base_order: Preferred tie-break order of topic ids, usually the
            provenance order from ``_deterministic_order``.

    Returns:
        Every topic id exactly once in prerequisite-aware order.
    """
    ids = [topic.id for topic in course_topics]
    id_set = set(ids)
    ordered_base: list[str]
    if base_order is None:
        ordered_base = list(ids)
    else:
        ordered_base = []
        seen_base: set[str] = set()
        for topic_id in base_order:
            if topic_id in id_set and topic_id not in seen_base:
                seen_base.add(topic_id)
                ordered_base.append(topic_id)
        for topic_id in ids:
            if topic_id not in seen_base:
                seen_base.add(topic_id)
                ordered_base.append(topic_id)
    rank = {topic_id: index for index, topic_id in enumerate(ordered_base)}
    dependents: dict[str, set[str]] = {topic_id: set() for topic_id in ids}
    indegree = {topic_id: 0 for topic_id in ids}
    for prerequisite_id, topic_id in _resolved_prerequisite_edges(course_topics):
        if topic_id in dependents[prerequisite_id]:
            continue
        dependents[prerequisite_id].add(topic_id)
        indegree[topic_id] += 1
    ready: list[tuple[int, str]] = [
        (rank[topic_id], topic_id) for topic_id in ids if indegree[topic_id] == 0
    ]
    heapq.heapify(ready)
    remaining = set(ids)
    result: list[str] = []
    while remaining:
        if ready:
            _rank, current = heapq.heappop(ready)
            if current not in remaining:
                continue
        else:
            current = min(remaining, key=lambda topic_id: rank[topic_id])
            logger.warning(
                "prerequisite cycle detected; breaking outline order at topic %s",
                current,
            )
        result.append(current)
        remaining.remove(current)
        for dependent in dependents[current]:
            if dependent not in remaining:
                continue
            indegree[dependent] -= 1
            if indegree[dependent] == 0:
                heapq.heappush(ready, (rank[dependent], dependent))
    return result


def order_topics(topics: TopicRepository, course_id: str, llm: LLMPort | None = None) -> None:
    """Persist the outline order for one course.

    Args:
        topics: Topic repository holding the course's merged topics.
        course_id: Course to order.
        llm: Optional adapter for an LLM-proposed permutation; None (the
            default) means deterministic ordering only.
    """
    course_topics = topics.course_topics(course_id)
    if not course_topics:
        return
    if llm is not None:
        proposal = _llm_order(llm, course_topics)
        if proposal is not None:
            topics.set_positions(proposal)
            return
    topics.set_positions(_deterministic_order(topics, course_id, course_topics))


def _ref_value(ts: str | None, page: int | None) -> float:
    """Numeric position of one ref: seconds for media, page for books."""
    if page is not None:
        return float(page)
    if ts:
        total = 0.0
        for part in ts.split(":"):
            try:
                total = total * 60 + float(part)
            except ValueError:
                return 0.0
        return total
    return 0.0


def _deterministic_order(
    topics: TopicRepository, course_id: str, course_topics: Sequence[CourseTopic]
) -> list[str]:
    """Order by earliest provenance, then apply prerequisite-aware topological order."""
    source_rank = {sid: index for index, sid in enumerate(topics.source_order(course_id))}

    def earliest(topic: CourseTopic) -> tuple[int, float, int]:
        best: tuple[int, float] | None = None
        for subtopic in topic.subtopics:
            for ref in subtopic.refs:
                candidate = (
                    source_rank.get(ref.source_id, len(source_rank)),
                    _ref_value(ref.ts, ref.page),
                )
                if best is None or candidate < best:
                    best = candidate
        if best is not None:
            return (best[0], best[1], topic.position)
        # No usable provenance: keep the topic after referenced topics of its
        # source (using coverage order, then creation position) instead of
        # pretending it starts at page 0 and jumping ahead of chapter one.
        covered = [
            source_rank.get(sid, len(source_rank))
            for subtopic in topic.subtopics
            for sid in subtopic.covered_by
        ]
        source_index = min(covered) if covered else len(source_rank)
        return (source_index, float("inf"), topic.position)

    ordered = sorted(course_topics, key=earliest)
    base_order = [topic.id for topic in ordered]
    return prerequisite_order(course_topics, base_order)


def _llm_order(llm: LLMPort, course_topics: Sequence[CourseTopic]) -> list[str] | None:
    """Return the model's prerequisite-respecting permutation, or None when invalid."""
    try:
        schema = llm.complete(
            task="outline",
            prompt_version=PROMPT_VERSION,
            messages=outline_messages(
                [(topic.id, topic.title, topic.prerequisites) for topic in course_topics]
            ),
            schema=OutlineSchema,
        )
    except CourseGeneratorError as exc:
        logger.warning("LLM outline proposal failed (%s); using deterministic order", exc)
        return None
    ids = [topic.id for topic in course_topics]
    if set(schema.topic_ids) != set(ids) or len(schema.topic_ids) != len(ids):
        logger.warning("LLM outline proposal was not a permutation; using deterministic order")
        return None
    positions = {topic_id: index for index, topic_id in enumerate(schema.topic_ids)}
    for prerequisite_id, topic_id in _resolved_prerequisite_edges(course_topics):
        if positions[prerequisite_id] > positions[topic_id]:
            logger.warning(
                "LLM outline proposal violated prerequisite %s before %s; "
                "using deterministic order",
                prerequisite_id,
                topic_id,
            )
            return None
    return list(schema.topic_ids)
