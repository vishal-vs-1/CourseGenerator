"""Coverage routes: cheap course summary plus on-demand per-topic detail."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ...courses.coverage import build_coverage_summary, build_topic_coverage_detail
from ..deps import AppContainer


def build_coverage_router(container: AppContainer) -> APIRouter:
    """Create the course coverage route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter exposing the coverage summary and per-topic detail routes.
    """
    router = APIRouter()

    @router.get("/api/courses/{course_id}/coverage")
    def api_coverage(course_id: str) -> dict[str, Any]:
        """Cheap coverage summary (topic/subtopic counts, no missing matrix)."""
        container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        sources = container.sources.list(course_id)
        questions = container.questions.list_for_course(course_id)
        return {
            "course_id": course_id,
            **build_coverage_summary(topics, sources, questions),
        }

    @router.get("/api/courses/{course_id}/coverage/topic/{topic_id}")
    def api_topic_coverage(course_id: str, topic_id: str) -> dict[str, Any]:
        """On-demand missing-source matrix for one topic in the course."""
        container.courses.get(course_id)
        topics = container.course_topics.course_topics(course_id)
        topic = next((item for item in topics if item.id == topic_id), None)
        if topic is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        sources = container.sources.list(course_id)
        questions = container.questions.list_for_course(course_id)
        return build_topic_coverage_detail(course_id, topic, sources, questions)

    return router
