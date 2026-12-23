"""Course outline ordering.

Deterministic ordering (the default) sorts topics by their earliest
provenance: source insertion order first, then the earliest subtopic ref
(timestamp or page) inside that source. An LLM proposal is available behind
``outline_mode="llm"``; it is accepted only when it is an exact permutation
of the course's topics, otherwise the deterministic order is used.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

from ..domain.errors import CourseGeneratorError
from ..domain.models import CourseTopic
from ..llm.prompts import PROMPT_VERSION, outline_messages
from ..llm.schemas import OutlineSchema
from ..ports.llm import LLMPort
from ..storage.repositories import TopicRepository

logger = logging.getLogger(__name__)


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
    """Order by earliest provenance (source order, then ref), then position."""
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
        if best is None:
            # No refs (model dropped them): fall back to coverage order.
            covered = [
                source_rank.get(sid, len(source_rank))
                for subtopic in topic.subtopics
                for sid in subtopic.covered_by
            ]
            best = (min(covered) if covered else len(source_rank), 0.0)
        return (best[0], best[1], topic.position)

    ordered = sorted(course_topics, key=earliest)
    return [topic.id for topic in ordered]


def _llm_order(llm: LLMPort, course_topics: Sequence[CourseTopic]) -> list[str] | None:
    """Return the model's permutation, or None when it is not one."""
    try:
        schema = llm.complete(
            task="outline",
            prompt_version=PROMPT_VERSION,
            messages=outline_messages([(topic.id, topic.title) for topic in course_topics]),
            schema=OutlineSchema,
        )
    except CourseGeneratorError as exc:
        logger.warning("LLM outline proposal failed (%s); using deterministic order", exc)
        return None
    ids = [topic.id for topic in course_topics]
    if set(schema.topic_ids) != set(ids) or len(schema.topic_ids) != len(ids):
        logger.warning("LLM outline proposal was not a permutation; using deterministic order")
        return None
    return list(schema.topic_ids)
