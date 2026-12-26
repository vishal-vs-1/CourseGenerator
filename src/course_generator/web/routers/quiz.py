"""Quiz bank, course progress, mistake notebook, extension/gap-fill, and session routes.

Exposes the course question bank with unseen/missed counts, learner progress,
the mistake notebook (questions whose latest attempt is wrong), LLM-backed
bank extension/gap-fill, and seeded randomized practice-session creation
respecting topic, mode, and explicit-question scopes.

Boundaries:
- Grading/session persistence lives in ``sessions`` routes and repositories.
- Progress calculations live in ``progress``; payload mapping in ``serializers``.
"""

from __future__ import annotations

import json
import random
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...quiz.sampler import make_session
from ...storage.repos.spaced_repetition import ReviewRepository
from ..deps import AppContainer
from ..progress import classify_session_scope, course_progress
from ..serializers import _question_json, _source_payload


class _ExtensionRequest(BaseModel):
    """POST /api/courses/{id}/quiz/extension body."""

    focus: str
    count: int = Field(default=3, ge=1, le=50)


class _GapFillRequest(BaseModel):
    """POST /api/courses/{id}/quiz/gapfill body."""

    count: int = Field(default=2, ge=1, le=50)


class _SessionCreate(BaseModel):
    """POST /api/courses/{id}/session body."""

    # Omitted count draws every question in scope; explicit counts stay capped.
    count: int | None = Field(default=None, ge=1, le=100)
    # Optional topic scope; empty means the whole course bank.
    topic_ids: list[str] = Field(default_factory=list)
    # Pool filter: all questions, currently missed (latest attempt wrong), or
    # never-seen ones. "due" is accepted for legacy clients.
    mode: Literal["all", "missed", "unseen", "due"] = "all"
    # Explicit question ids (used by "Retry missed" from a results page).
    question_ids: list[str] = Field(default_factory=list)
    # Optional server-persisted timer duration in seconds (60 s/question in UI).
    timer_seconds: int | None = Field(default=None, ge=1, le=86400)


def _create_session(
    container: AppContainer,
    course_id: str,
    count: int | None = None,
    topic_ids: list[str] | None = None,
    mode: str = "all",
    question_ids: list[str] | None = None,
    timer_seconds: int | None = None,
) -> Any:
    """Draw and persist a randomized session; returns the QuizSession.

    When ``topic_ids`` is non-empty, only questions from those topics are
    eligible so a session stays within the learner's selection. Selecting
    every course topic is normalized to the whole-course scope so checking all
    boxes behaves exactly like leaving the filter empty. ``mode`` can restrict
    to currently missed (seen and last answered wrong) or never-seen
    questions; legacy ``due`` only draws explicitly scheduled reviews.
    ``question_ids`` pins an exact retry pool (e.g. retry missed from results).
    Omitting ``count`` includes every eligible question.
    """
    container.courses.get(course_id)
    selected = list(dict.fromkeys(topic_ids or []))
    requested = list(dict.fromkeys(question_ids or []))
    merged_topics = container.course_topics.course_topics(course_id)
    topic_titles = {topic.id: topic.title for topic in merged_topics}
    all_topic_ids = set(topic_titles)
    if selected and set(selected) == all_topic_ids:
        # No artificial topic scope when the learner picked the entire course.
        selected = []
    all_questions = container.questions.list_for_course(course_id)
    pool = list(all_questions)
    if selected:
        allowed = set(selected)
        pool = [question for question in pool if question.topic_id in allowed]
    if requested:
        wanted = set(requested)
        pool = [question for question in pool if question.id in wanted]
        if not pool:
            raise ValueError("none of the requested questions are available; start a new practice")
    elif mode != "all":
        if mode in ("missed", "unseen"):
            # Latest-attempt mastery: once a missed question is answered
            # correctly it leaves the missed pool immediately.
            mastery = container.questions.mastery_for_course(course_id)
            if mode == "missed":
                pool = [
                    q
                    for q in pool
                    if mastery.get(q.id, (False, 0))[1] > 0 and not mastery.get(q.id, (False, 0))[0]
                ]
            else:
                pool = [q for q in pool if mastery.get(q.id, (False, 0))[1] == 0]
        elif mode == "due":
            due_ids = {
                str(item["id"]) for item in ReviewRepository(container.db).due_questions(course_id)
            }
            pool = [q for q in pool if q.id in due_ids]
        if not pool:
            label = mode
            raise ValueError(f"no {label} questions in the selected topics")
    if not pool:
        if selected:
            raise ValueError(
                "no questions for the selected topics; choose another topic or build the course"
            )
        raise ValueError("no questions yet; build the course first")
    seed = random.SystemRandom().randrange(2**31)
    picked, orders = make_session(
        pool,
        len(pool) if count is None else count,
        seed,
        container.questions.stats_for_course(course_id),
        recent_ids=container.sessions.recent_question_ids(container.settings.no_repeat_sessions),
    )
    scope: dict[str, Any] = {"course_id": course_id}
    if selected:
        scope["topic_ids"] = selected
    if requested:
        scope["question_ids"] = requested
    elif mode != "all":
        scope["mode"] = mode
    picked_ids = [question.id for question in picked]
    # Freeze the original classification + bank size now so later question-bank
    # additions/deletions cannot rewrite historical scope labels.
    classification = classify_session_scope(scope, picked_ids, len(all_questions), topic_titles)
    timer_expires_at = None
    if timer_seconds is not None:
        timer_expires_at = (datetime.now(UTC) + timedelta(seconds=int(timer_seconds))).isoformat(
            timespec="microseconds"
        )
    return container.sessions.create(
        json.dumps(scope),
        seed,
        picked_ids,
        orders,
        scope_kind=classification["scope_kind"],
        scope_label=classification["scope_label"],
        question_bank_size=len(all_questions),
        timer_expires_at=timer_expires_at,
    )


def build_quiz_router(container: AppContainer) -> APIRouter:
    """Create the quiz/progress/session-creation route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with quiz-bank, progress, extension, gap-fill, and session
        creation routes registered.
    """
    router = APIRouter()

    @router.get("/api/courses/{course_id}/progress")
    def api_course_progress(course_id: str) -> dict[str, Any]:
        """Learner progress, mastery per topic, and recent practice sessions."""
        return course_progress(container, course_id)

    @router.get("/api/courses/{course_id}/quiz")
    def api_quiz(course_id: str) -> dict[str, Any]:
        """The course's full question bank plus lightweight topic metadata."""
        course = container.courses.get(course_id)
        rows = container.jobs.list_for_course(course_id)
        merged = container.course_topics.course_topics(course_id)
        question_rows = container.questions.list_for_course(course_id)
        mastery = container.questions.mastery_for_course(course_id)
        topic_counts: dict[str, dict[str, int]] = {}
        for topic in merged:
            topic_questions = [q for q in question_rows if q.topic_id == topic.id]
            topic_counts[topic.id] = {
                "questions": len(topic_questions),
                "unseen": sum(1 for q in topic_questions if mastery.get(q.id, (False, 0))[1] == 0),
                "missed": sum(
                    1
                    for q in topic_questions
                    if mastery.get(q.id, (False, 0))[1] > 0 and not mastery.get(q.id, (False, 0))[0]
                ),
            }
        counts = {
            "all": sum(item["questions"] for item in topic_counts.values()),
            "unseen": sum(item["unseen"] for item in topic_counts.values()),
            "missed": sum(item["missed"] for item in topic_counts.values()),
        }
        return {
            "course": {"id": course.id, "title": course.title},
            "topics": [{"id": topic.id, "title": topic.title} for topic in merged],
            "topic_counts": topic_counts,
            "counts": counts,
            "questions": [_question_json(q) for q in question_rows],
            "sources": [_source_payload(container, source, job) for source, job in rows],
        }

    @router.post("/api/courses/{course_id}/quiz/extension")
    def api_extend(course_id: str, body: _ExtensionRequest) -> dict[str, Any]:
        """Generate extension questions; returns how many were inserted."""
        container.courses.get(course_id)
        added = container.builder.extend(course_id, body.focus, body.count)
        return {"added": added}

    @router.get("/api/courses/{course_id}/mistakes")
    def api_mistakes(course_id: str) -> dict[str, Any]:
        """Mistake notebook: questions whose latest attempt is still wrong."""
        course = container.courses.get(course_id)
        topic_titles = {
            topic.id: topic.title for topic in container.course_topics.course_topics(course_id)
        }
        mastery = container.questions.mastery_for_course(course_id)
        details_map = container.questions.mastery_details_for_course(course_id)
        items: list[dict[str, Any]] = []
        for question in container.questions.list_for_course(course_id):
            last_correct, times_seen = mastery.get(question.id, (False, 0))
            if times_seen <= 0 or last_correct:
                continue
            details = details_map.get(question.id, {})
            topic_title = topic_titles.get(question.topic_id or "") or "Unassigned"
            items.append(
                {
                    **_question_json(question),
                    "topic_title": topic_title,
                    "times_seen": times_seen,
                    "wrong_count": int(details.get("wrong", 0)),
                }
            )
        return {
            "course": {"id": course.id, "title": course.title},
            "count": len(items),
            "questions": items,
        }

    @router.post("/api/courses/{course_id}/quiz/gapfill")
    def api_gapfill(course_id: str, body: _GapFillRequest) -> dict[str, Any]:
        """Generate gap-fill questions; returns how many were inserted."""
        container.courses.get(course_id)
        added = container.builder.fill_gaps(course_id, body.count)
        return {"added": added}

    @router.post("/api/courses/{course_id}/session", status_code=201)
    def api_create_session(course_id: str, body: _SessionCreate) -> dict[str, Any]:
        """Create a seeded randomized session; returns its id and composition."""
        session = _create_session(
            container,
            course_id,
            body.count,
            body.topic_ids,
            body.mode,
            body.question_ids,
            body.timer_seconds,
        )
        expires = container.sessions.get_timer_expires_at(session.id)
        return {
            "session_id": session.id,
            "seed": session.seed,
            "question_ids": list(session.question_ids),
            "timer_expires_at": expires,
        }

    return router
