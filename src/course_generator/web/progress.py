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

import json
import math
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
    "last_studied_at",
    "remaining_read_minutes",
    "best_score",
)

# Words per minute assumed when estimating remaining note reading time.
_WORDS_PER_READ_MINUTE = 200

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
    Started. A topic is Complete once every question in it was answered
    correctly on the latest attempt (100%) or the learner manually marks it
    complete; the course is complete when every topic is complete. Manual
    completion never changes accuracy or mastery counts.
    """
    topics = container.course_topics.course_topics(course_id)
    question_list = container.questions.list_for_course(course_id)
    mastery = container.questions.mastery_for_course(course_id)
    viewed_topic_ids = container.course_topics.viewed_topic_ids(course_id)
    completed_topic_ids = container.course_topics.completed_topic_ids(course_id)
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
        manually_completed = topic.id in completed_topic_ids
        if viewed or seen > 0 or manually_completed:
            any_started = True
        accuracy = round(100 * mastered / total) if total and seen > 0 else None
        quiz_complete = total > 0 and mastered == total
        if quiz_complete or manually_completed:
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
            "manually_completed": manually_completed,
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


def _snapshot_results(container: AppContainer, row: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Return a submitted session's immutable result snapshot items.

    ``SessionRepository.list_for_course`` normally enriches rows with a
    ``results`` list. When an older row shape omits that key, read the raw
    ``results_json`` column directly so snapshot grading still applies.
    """
    raw: Any
    if "results" in row:
        raw = row.get("results")
    else:
        stored = container.db.query_one(
            "SELECT results_json FROM quiz_sessions WHERE id = ?", (row["id"],)
        )
        raw = None
        if stored is not None and stored["results_json"]:
            try:
                raw = json.loads(stored["results_json"])
            except ValueError:
                raw = None
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict)]


def _snapshot_metrics(
    snapshot: Sequence[Mapping[str, Any]],
    fallback_qids: Sequence[str],
    answers: Mapping[str, Any],
) -> tuple[list[str], int, int]:
    """Derive ``(question_ids, correct, answered)`` from a result snapshot.

    Snapshot question ids stay authoritative even after the bank changes, so a
    deleted question still counts in the old session's total. Answered counts
    accept either stored answers or the chosen text captured in the snapshot.
    """
    qids: list[str] = []
    correct = 0
    answered = 0
    for index, item in enumerate(snapshot):
        qid: str | None = None
        question = item.get("question")
        if isinstance(question, Mapping):
            raw_id = question.get("id")
            if raw_id is not None:
                qid = str(raw_id)
        if qid is None and index < len(fallback_qids):
            qid = str(fallback_qids[index])
        if qid is None:
            qid = f"__snapshot_{index}"
        qids.append(qid)
        if bool(item.get("correct")):
            correct += 1
        stored = str(answers.get(qid, "") or "").strip()
        chosen_raw = item.get("chosen")
        chosen = "" if chosen_raw is None else str(chosen_raw).strip()
        if stored or chosen:
            answered += 1
    return qids, correct, answered


def _record_session_score(
    scope: Mapping[str, Any],
    score: int,
    full_scores: list[int],
    mixed_scores: list[int],
    topic_quiz: dict[str, dict[str, Any]],
) -> None:
    """Bucket one submitted score into its scope-aware aggregate.

    Rows arrive newest-first, so the first single-topic score recorded for a
    topic is its latest score.
    """
    kind = scope["scope_kind"]
    if kind == "full_course":
        full_scores.append(score)
    elif kind == "mixed_sample":
        mixed_scores.append(score)
    elif kind == "single_topic":
        topic_id = scope["topic_ids"][0]
        bucket = topic_quiz.get(topic_id)
        if bucket is None:
            topic_quiz[topic_id] = {
                "topic_quiz_best_score": score,
                "topic_quiz_latest_score": score,
                "topic_quiz_count": 1,
            }
        else:
            bucket["topic_quiz_best_score"] = max(int(bucket["topic_quiz_best_score"]), score)
            bucket["topic_quiz_count"] = int(bucket["topic_quiz_count"]) + 1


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
    Submitted sessions carrying a result snapshot are scored from that
    snapshot; legacy rows fall back to grading stored answers against current
    bank questions.

    Args:
        container: App dependency container.
        course_id: Course whose sessions are aggregated.
        question_list: Existing bank questions used for validity and grading.
        topic_titles: Existing course topic id -> title mapping.
        include_history: Whether to build the per-session history entries.

    Returns:
        Dict with ``session_stats``, ``topic_quiz`` mapping, ``history``, and
        ``last_studied_at``.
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
    studied_stamps: list[str] = []
    last_viewed = container.course_topics.last_viewed_at(course_id)
    if last_viewed:
        studied_stamps.append(last_viewed)
    for row in rows:
        submitted = bool(row["submitted"])
        if not submitted and bool(row["draft_answers"]):
            has_draft_session = True
        stamp = (
            row["submitted_at"] if submitted and row.get("submitted_at") else row.get("created_at")
        )
        if stamp:
            studied_stamps.append(str(stamp))
        if not include_history and not submitted:
            continue
        snapshot = _snapshot_results(container, row) if submitted else []
        score: int | None = None
        answered = 0
        if submitted and snapshot:
            qids, correct, answered = _snapshot_metrics(
                snapshot, row["question_ids"], row["answers"]
            )
            # The snapshot's question count preserves the session's original
            # denominator/scope when bank questions are later deleted.
            scope = classify_session_scope(
                row["scope"], qids, max(question_count, len(qids)), topic_titles
            )
            if qids:
                score = round(100 * correct / len(qids))
                sessions_submitted += 1
                _record_session_score(scope, score, full_scores, mixed_scores, topic_quiz)
        else:
            qids = [qid for qid in row["question_ids"] if qid in question_by_id]
            scope = classify_session_scope(row["scope"], qids, question_count, topic_titles)
            if submitted and qids:
                answers = row["answers"]
                correct = sum(
                    1 for qid in qids if _answers_match(question_by_id[qid], answers.get(qid, ""))
                )
                score = round(100 * correct / len(qids))
                sessions_submitted += 1
                _record_session_score(scope, score, full_scores, mixed_scores, topic_quiz)
            elif not submitted:
                source_answers = row["draft_answers"]
                answered = sum(1 for qid in qids if str(source_answers.get(qid, "")).strip())
        if not include_history:
            continue
        if not submitted:
            if answered == 0:
                continue
        elif not snapshot:
            source_answers = row["answers"]
            answered = sum(1 for qid in qids if str(source_answers.get(qid, "")).strip())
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
        "last_studied_at": max(studied_stamps) if studied_stamps else None,
    }


def _note_word_count(note: Any) -> int:
    """Count words across a note's summary, sections, examples, and key points."""
    parts: list[str] = [str(note.summary)]
    for section in note.sections:
        parts.append(str(section.heading))
        parts.append(str(section.body))
    for example in note.examples:
        parts.append(str(example.title))
        parts.append(str(example.body))
    parts.extend(str(point) for point in note.key_points)
    return sum(len(part.split()) for part in parts)


def _remaining_read_minutes(
    container: AppContainer,
    course_id: str,
    progress_by_topic: Mapping[str, Mapping[str, Any]],
) -> int:
    """Estimated reading minutes left in notes of incomplete topics.

    Each existing note rounds words / 200 up with a 1-minute minimum; complete
    topics and topics without notes contribute zero.
    """
    notes_by_topic = container.notes.list_for_course(course_id)
    minutes = 0
    for topic_id, note in notes_by_topic.items():
        progress_item = progress_by_topic.get(topic_id)
        if progress_item is None or progress_item.get("status") == "complete":
            continue
        words = _note_word_count(note)
        minutes += max(1, math.ceil(words / _WORDS_PER_READ_MINUTE))
    return minutes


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
    stats["last_studied_at"] = analytics["last_studied_at"]
    stats["remaining_read_minutes"] = _remaining_read_minutes(
        container, course_id, progress_by_topic
    )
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
    stats["last_studied_at"] = analytics["last_studied_at"]
    stats["remaining_read_minutes"] = _remaining_read_minutes(
        container, course_id, progress_by_topic
    )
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
    manual_notes = sum(1 for note in notes_by_topic.values() if note.edited_at is not None)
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
    # Sources and questions from an older prompt do not count: a build keeps
    # them, so asking for a rebuild because of them would never go away.
    needs_rebuild = bool(
        notes_current < notes_total
        or notes_total < topic_count
        or (topic_count > 0 and questions_total == 0)
        or (sources_total > 0 and topic_count == 0)
    )
    return {
        "prompt_version": PROMPT_VERSION,
        "notes_total": notes_total,
        "manual_notes": manual_notes,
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
