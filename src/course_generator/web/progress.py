"""Learner progress, mastery, and generation-freshness calculations.

Derives per-topic mastery status, scope-aware course learning stats, practice-
session history, dashboard summaries, and prompt-version staleness from
repository rows. Pure read-side calculations used by course list/detail and
progress endpoints.

Boundaries:
- No writes, caching, or HTTP concerns.
- Consumes repositories through ``AppContainer``; serializers stay separate.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from ..domain.enums import JobState
from ..llm.prompts import PROMPT_VERSION
from .deps import AppContainer
from .serializers import _answers_match

# CourseLearningStats payload keys shared by list, detail, and progress routes.
COURSE_LEARNING_STAT_FIELDS: tuple[str, ...] = (
    "question_count",
    "questions_mastered",
    "questions_seen",
    "questions_missed",
    "mastery_pct",
    "full_quiz_best_score",
    "full_quiz_latest_score",
    "full_quiz_count",
    "mixed_sample_best_score",
    "mixed_sample_latest_score",
    "mixed_sample_avg_score",
    "mixed_sample_count",
    "sessions_submitted",
    "has_draft_session",
    "best_score",
)

# (topics, questions, per-topic progress, course status, mastery map).
TopicStatusData = tuple[
    list[Any],
    list[Any],
    dict[str, dict[str, Any]],
    str,
    dict[str, tuple[bool, int]],
]


def classify_session_scope(
    scope: Mapping[str, Any] | None,
    valid_question_ids: Sequence[str],
    question_count: int,
    topic_titles: Mapping[str, str],
) -> dict[str, Any]:
    """Classify a session's progress scope from parsed ``scope_json``.

    Explicit retry ids win, then pool modes (missed/unseen/legacy due), then
    topic scopes, and finally all-topic sessions split into full-course vs
    mixed-sample by whether the session covered the entire question bank.

    Args:
        scope: Parsed ``scope_json`` mapping (``None``/malformed treated as {}).
        valid_question_ids: Session question ids that still exist in the bank.
        question_count: Total number of questions in the course bank.
        topic_titles: Mapping of existing course topic id -> title.

    Returns:
        Dict with ``scope_kind``, ``scope_label``, ``topic_ids``, and ``mode``
        (defaults to ``"all"`` when the scope did not record a mode).
    """
    data: Mapping[str, Any] = scope if isinstance(scope, Mapping) else {}
    raw_mode = data.get("mode")
    mode = raw_mode.strip() if isinstance(raw_mode, str) and raw_mode.strip() else "all"
    existing_ids = set(topic_titles)
    raw_topics = data.get("topic_ids")
    normalized_topics: list[str] = []
    if isinstance(raw_topics, (list, tuple)):
        for raw_topic in raw_topics:
            topic_id = str(raw_topic)
            if topic_id not in normalized_topics:
                normalized_topics.append(topic_id)
    effective_topics = [tid for tid in normalized_topics if tid in existing_ids]
    if existing_ids and set(effective_topics) == existing_ids:
        # Selecting every topic is equivalent to no topic filter.
        effective_topics = []
    raw_requested = data.get("question_ids")
    if isinstance(raw_requested, (list, tuple)) and raw_requested:
        return {
            "scope_kind": "retry",
            "scope_label": "Retry missed",
            "topic_ids": [],
            "mode": mode,
        }
    if mode == "missed":
        return {
            "scope_kind": "missed",
            "scope_label": "Missed practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    if mode == "unseen":
        return {
            "scope_kind": "unseen",
            "scope_label": "Unseen practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    if mode == "due":
        return {
            "scope_kind": "due",
            "scope_label": "Review practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    if len(effective_topics) == 1:
        topic_id = effective_topics[0]
        return {
            "scope_kind": "single_topic",
            "scope_label": f"Topic: {topic_titles[topic_id]}",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    if len(effective_topics) > 1:
        return {
            "scope_kind": "multi_topic",
            "scope_label": f"{len(effective_topics)} topics",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    total = len(valid_question_ids)
    if question_count > 0 and total == question_count:
        return {
            "scope_kind": "full_course",
            "scope_label": "Full course",
            "topic_ids": [],
            "mode": mode,
        }
    return {
        "scope_kind": "mixed_sample",
        "scope_label": f"Mixed sample ({total}/{question_count})",
        "topic_ids": [],
        "mode": mode,
    }


def topic_status_data(
    container: AppContainer,
    course_id: str,
) -> TopicStatusData:
    """Topics, questions, per-topic progress, course status, and mastery map.

    Opening a topic (recorded in ``topic_views``) marks it and its course as
    Started. Quiz mastery drives the rest: a topic is Complete only once every
    question in it was answered correctly on the latest attempt (100%), and
    the course is complete when every topic is complete. Unanswered or
    partially correct topics are never complete.
    """
    topics = container.course_topics.course_topics(course_id)
    question_list = container.questions.list_for_course(course_id)
    mastery = container.questions.mastery_for_course(course_id)
    viewed_topic_ids = container.course_topics.viewed_topic_ids(course_id)
    by_topic: dict[str | None, list[Any]] = {}
    for question in question_list:
        by_topic.setdefault(question.topic_id, []).append(question)
    progress_by_topic: dict[str, dict[str, Any]] = {}
    any_started = False
    all_complete = bool(topics)
    for topic in topics:
        topic_questions = by_topic.get(topic.id, [])
        total = len(topic_questions)
        seen = 0
        mastered = 0
        for question in topic_questions:
            last_ok, times_seen = mastery.get(question.id, (False, 0))
            if times_seen > 0:
                seen += 1
                if last_ok:
                    mastered += 1
        viewed = topic.id in viewed_topic_ids
        if viewed or seen > 0:
            any_started = True
        accuracy = round(100 * mastered / total) if total and seen > 0 else None
        if total > 0 and mastered == total:
            status = "complete"
        elif viewed or seen > 0:
            status = "started"
        else:
            status = "not_started"
        if status != "complete":
            all_complete = False
        progress_by_topic[topic.id] = {
            "status": status,
            "accuracy": accuracy,
            "answered": seen,
            "total": total,
            "mastered": mastered,
            "missed": seen - mastered,
        }
    if all_complete:
        course_status = "complete"
    elif any_started:
        course_status = "started"
    else:
        course_status = "not_started"
    return topics, question_list, progress_by_topic, course_status, mastery


def topic_statuses(
    container: AppContainer, course_id: str
) -> tuple[list[Any], dict[str, dict[str, Any]], str]:
    """Learner status per topic and overall course status (compat wrapper)."""
    topics, _question_list, progress_by_topic, course_status, _mastery = topic_status_data(
        container, course_id
    )
    return topics, progress_by_topic, course_status


def _learning_totals(
    question_list: Sequence[Any],
    mastery: Mapping[str, tuple[bool, int]],
) -> dict[str, Any]:
    """Course-wide latest-attempt mastery counts and percentage.

    Args:
        question_list: All existing questions in the course bank.
        mastery: Question id -> (last_ok, times_seen) from latest attempts.

    Returns:
        Course learning fields: question_count, questions_mastered,
        questions_seen, questions_missed, and mastery_pct.
    """
    question_count = len(question_list)
    seen = 0
    mastered = 0
    for question in question_list:
        last_ok, times_seen = mastery.get(question.id, (False, 0))
        if times_seen > 0:
            seen += 1
            if last_ok:
                mastered += 1
    return {
        "question_count": question_count,
        "questions_mastered": mastered,
        "questions_seen": seen,
        "questions_missed": seen - mastered,
        "mastery_pct": round(100 * mastered / question_count) if question_count else None,
    }


def _session_analytics(
    container: AppContainer,
    course_id: str,
    question_list: Sequence[Any],
    topic_titles: Mapping[str, str],
    *,
    include_history: bool,
) -> dict[str, Any]:
    """Aggregate scope-aware quiz stats and optional session history.

    ``container.sessions.list_for_course`` returns newest-first rows, so the
    first submitted score seen for a scope (or topic) is that scope's latest.
    Aggregates always cover every session, even when history is later sliced.

    Args:
        container: App dependency container.
        course_id: Course whose sessions are aggregated.
        question_list: Existing bank questions used for validity and grading.
        topic_titles: Existing course topic id -> title mapping.
        include_history: Whether to build the per-session history entries.

    Returns:
        Dict with ``session_stats``, ``topic_quiz`` mapping, and ``history``.
    """
    question_by_id = {question.id: question for question in question_list}
    question_count = len(question_list)
    rows = container.sessions.list_for_course(course_id)
    full_scores: list[int] = []
    mixed_scores: list[int] = []
    topic_quiz: dict[str, dict[str, Any]] = {}
    sessions_submitted = 0
    has_draft_session = False
    history: list[dict[str, Any]] = []
    for row in rows:
        submitted = bool(row["submitted"])
        if not submitted and bool(row["draft_answers"]):
            has_draft_session = True
        if not include_history and not submitted:
            continue
        qids = [qid for qid in row["question_ids"] if qid in question_by_id]
        scope = classify_session_scope(row["scope"], qids, question_count, topic_titles)
        score: int | None = None
        if submitted and qids:
            answers = row["answers"]
            correct = sum(
                1 for qid in qids if _answers_match(question_by_id[qid], answers.get(qid, ""))
            )
            score = round(100 * correct / len(qids))
            sessions_submitted += 1
            kind = scope["scope_kind"]
            if kind == "full_course":
                full_scores.append(score)
            elif kind == "mixed_sample":
                mixed_scores.append(score)
            elif kind == "single_topic":
                topic_id = scope["topic_ids"][0]
                bucket = topic_quiz.get(topic_id)
                if bucket is None:
                    # Newest-first rows: the first submitted single-topic
                    # session for this topic is its latest score.
                    topic_quiz[topic_id] = {
                        "topic_quiz_best_score": score,
                        "topic_quiz_latest_score": score,
                        "topic_quiz_count": 1,
                    }
                else:
                    bucket["topic_quiz_best_score"] = max(
                        int(bucket["topic_quiz_best_score"]), score
                    )
                    bucket["topic_quiz_count"] = int(bucket["topic_quiz_count"]) + 1
        if not include_history:
            continue
        source_answers = row["answers"] if submitted else row["draft_answers"]
        answered = sum(1 for qid in qids if str(source_answers.get(qid, "")).strip())
        if not submitted and answered == 0:
            continue
        history.append(
            {
                "id": row["id"],
                "created_at": row["created_at"],
                "submitted_at": row["submitted_at"],
                "submitted": submitted,
                "answered": answered,
                "total": len(qids),
                "score": score,
                "has_draft": bool(row["draft_answers"]),
                "scope_kind": scope["scope_kind"],
                "scope_label": scope["scope_label"],
                "topic_ids": list(scope["topic_ids"]),
                "mode": scope["mode"],
            }
        )
    full_best = max(full_scores) if full_scores else None
    mixed_best = max(mixed_scores) if mixed_scores else None
    mixed_avg = round(sum(mixed_scores) / len(mixed_scores)) if mixed_scores else None
    return {
        "session_stats": {
            "full_quiz_best_score": full_best,
            "full_quiz_latest_score": full_scores[0] if full_scores else None,
            "full_quiz_count": len(full_scores),
            "mixed_sample_best_score": mixed_best,
            "mixed_sample_latest_score": mixed_scores[0] if mixed_scores else None,
            "mixed_sample_avg_score": mixed_avg,
            "mixed_sample_count": len(mixed_scores),
            "sessions_submitted": sessions_submitted,
            "has_draft_session": has_draft_session,
        },
        "topic_quiz": topic_quiz,
        "history": history,
    }


def course_progress(
    container: AppContainer,
    course_id: str,
    precomputed: TopicStatusData | None = None,
) -> dict[str, Any]:
    """Learner progress, scope-aware quiz stats, and session history.

    ``precomputed`` accepts an already-computed ``topic_status_data`` tuple
    so callers such as course detail avoid deriving topic statuses twice.
    """
    container.courses.get(course_id)
    if precomputed is None:
        topics, question_list, progress_by_topic, status, mastery = topic_status_data(
            container, course_id
        )
    else:
        topics, question_list, progress_by_topic, status, mastery = precomputed
    topic_titles = {topic.id: topic.title for topic in topics}
    analytics = _session_analytics(
        container, course_id, question_list, topic_titles, include_history=True
    )
    topic_quiz: dict[str, dict[str, Any]] = analytics["topic_quiz"]
    stats = {**_learning_totals(question_list, mastery), **analytics["session_stats"]}
    # Deprecated compatibility alias; never crosses scopes.
    stats["best_score"] = stats["full_quiz_best_score"]
    completed_topics = sum(1 for item in progress_by_topic.values() if item["status"] == "complete")
    next_topic = next(
        (t.id for t in topics if progress_by_topic[t.id]["status"] != "complete"),
        topics[0].id if topics else None,
    )
    return {
        "course_id": course_id,
        "status": status,
        "completed_topics": completed_topics,
        "topic_count": len(topics),
        **stats,
        "next_topic_id": next_topic,
        "topics": [
            {
                "id": topic.id,
                "title": topic.title,
                **progress_by_topic[topic.id],
                **topic_quiz.get(
                    topic.id,
                    {
                        "topic_quiz_best_score": None,
                        "topic_quiz_latest_score": None,
                        "topic_quiz_count": 0,
                    },
                ),
            }
            for topic in topics
        ],
        "sessions": analytics["history"][:12],
    }


def course_summary(container: AppContainer, course_id: str) -> dict[str, Any]:
    """Dashboard summary with honest scope-aware learning stats.

    Derived from the same helpers as ``course_progress`` so list summaries
    never disagree with course detail while skipping per-session history.
    """
    topics, question_list, progress_by_topic, status, mastery = topic_status_data(
        container, course_id
    )
    topic_titles = {topic.id: topic.title for topic in topics}
    analytics = _session_analytics(
        container, course_id, question_list, topic_titles, include_history=False
    )
    stats = {**_learning_totals(question_list, mastery), **analytics["session_stats"]}
    # Deprecated compatibility alias; never crosses scopes.
    stats["best_score"] = stats["full_quiz_best_score"]
    return {
        "status": status,
        "topic_count": len(topics),
        "completed_topics": sum(
            1 for item in progress_by_topic.values() if item["status"] == "complete"
        ),
        **stats,
    }


def generation_info(
    container: AppContainer, course_id: str, topic_count: int, rows: list[Any]
) -> dict[str, Any]:
    """Build/generation freshness only shown in course Settings."""
    notes_by_topic = container.notes.list_for_course(course_id)
    notes_total = len(notes_by_topic)
    notes_current = sum(
        1 for note in notes_by_topic.values() if note.prompt_version == PROMPT_VERSION
    )
    q_list = container.questions.list_for_course(course_id)
    questions_total = len(q_list)
    questions_outdated = container.questions.outdated_count(course_id, PROMPT_VERSION)
    questions_current = questions_total - questions_outdated
    sources_total = len(rows)
    sources_processed = sum(
        1 for _source, job in rows if job is not None and job.state is JobState.TOPICS_DONE
    )
    sources_failed = sum(
        1 for _source, job in rows if job is not None and job.state is JobState.DEAD
    )
    stale_sources = len(
        container.sources.extracted_source_ids(course_id)
        - container.sources.extracted_source_ids(course_id, PROMPT_VERSION)
    )
    needs_rebuild = bool(
        stale_sources
        or notes_current < notes_total
        or notes_total < topic_count
        or questions_outdated > 0
        or (topic_count > 0 and questions_total == 0)
        or (sources_total > 0 and topic_count == 0)
    )
    return {
        "prompt_version": PROMPT_VERSION,
        "notes_total": notes_total,
        "notes_current": notes_current,
        "notes_outdated": notes_total - notes_current,
        "questions_total": questions_total,
        "questions_current": questions_current,
        "questions_outdated": questions_outdated,
        "sources_total": sources_total,
        "sources_processed": sources_processed,
        "sources_failed": sources_failed,
        "sources_outdated": stale_sources,
        "needs_rebuild": needs_rebuild,
    }
