"""Learner progress, mastery, and generation-freshness calculations.

Derives per-topic reading/practice state, scope-aware course learning stats,
practice-session history, dashboard summaries, and prompt-version staleness from
repository rows. Pure read-side calculations used by course list/detail and
progress endpoints.

Four independent measurements are kept separate:
- Reading: topics manually marked read / total topics.
- Coverage: unique attempted questions / total questions.
- Accuracy: cumulative correct attempts / total submitted attempts.
- Mastery: currently mastered questions / total questions.

Boundaries:
- No writes, caching, or HTTP concerns.
- Consumes repositories through ``AppContainer``; serializers stay separate.
"""

from __future__ import annotations

import json
import math
import sqlite3
from collections.abc import Mapping, Sequence
from typing import Any

from ..domain.enums import JobState
from ..domain.note_blocks import section_plain_text
from ..llm.prompts import PROMPT_VERSION
from .deps import AppContainer
from .serializers import _answers_match

# CourseLearningStats payload keys shared by list, detail, and progress routes.
COURSE_LEARNING_STAT_FIELDS: tuple[str, ...] = (
    "question_count",
    "questions_mastered",
    "questions_seen",
    "questions_missed",
    "unassigned_questions",
    "mastery_pct",
    "read_topics",
    "mastered_topics",
    "reading_pct",
    "coverage_pct",
    "accuracy_pct",
    "weak_topic_count",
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
    "last_studied_topic_id",
    "last_studied_topic_title",
    "remaining_read_minutes",
    "best_score",
)

# Words per minute assumed when estimating remaining note reading time.
_WORDS_PER_READ_MINUTE = 200

# Submitted history shown on progress/detail payloads; unsubmitted drafts with
# progress are always kept so an active draft is never hidden behind the cap.
_SESSION_HISTORY_LIMIT = 12

# Scope kinds accepted from persisted session history.
_SCOPE_KINDS = {
    "full_course",
    "mixed_sample",
    "multi_topic",
    "single_topic",
    "missed",
    "unseen",
    "retry",
    "due",
}


def classify_session_scope(
    scope: Mapping[str, Any] | None,
    valid_question_ids: Sequence[str],
    question_count: int,
    topic_titles: Mapping[str, str],
    *,
    persisted_kind: str | None = None,
    persisted_label: str | None = None,
    persisted_bank_size: int | None = None,
) -> dict[str, Any]:
    """Classify a session's progress scope from parsed ``scope_json``.

    Explicit retry ids win, then pool modes (missed/unseen/legacy due), then
    topic scopes, and finally all-topic sessions split into full-course vs
    mixed-sample by whether the session covered the entire question bank.
    Sessions created after migration 026 carry persisted ``scope_kind`` /
    ``scope_label`` / ``question_bank_size`` so later bank additions cannot
    reclassify history.

    Args:
        scope: Parsed ``scope_json`` mapping (``None``/malformed treated as {}).
        valid_question_ids: Session question ids that still exist in the bank.
        question_count: Total number of questions in the course bank.
        topic_titles: Mapping of existing course topic id -> title.
        persisted_kind: Frozen scope kind recorded at creation, when present.
        persisted_label: Frozen scope label recorded at creation, when present.
        persisted_bank_size: Frozen question-bank size at creation, when present.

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
    visible_topics = [tid for tid in normalized_topics if tid in existing_ids]
    effective_topics = list(visible_topics)
    if existing_ids and set(effective_topics) == existing_ids:
        # Selecting every topic is equivalent to no topic filter.
        effective_topics = []
    raw_requested = data.get("question_ids")
    total = len(valid_question_ids)

    # Compute the live classification first as a fallback for legacy rows.
    if isinstance(raw_requested, (list, tuple)) and raw_requested:
        result = {
            "scope_kind": "retry",
            "scope_label": "Retry missed",
            "topic_ids": [],
            "mode": mode,
        }
    elif mode == "missed":
        result = {
            "scope_kind": "missed",
            "scope_label": "Missed practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    elif mode == "unseen":
        result = {
            "scope_kind": "unseen",
            "scope_label": "Unseen practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    elif mode == "due":
        result = {
            "scope_kind": "due",
            "scope_label": "Review practice",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    elif len(effective_topics) == 1:
        topic_id = effective_topics[0]
        result = {
            "scope_kind": "single_topic",
            "scope_label": f"Topic: {topic_titles[topic_id]}",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    elif len(effective_topics) > 1:
        result = {
            "scope_kind": "multi_topic",
            "scope_label": f"{len(effective_topics)} topics",
            "topic_ids": effective_topics,
            "mode": mode,
        }
    else:
        bank_size = (
            int(persisted_bank_size)
            if persisted_bank_size is not None and int(persisted_bank_size) > 0
            else question_count
        )
        if bank_size > 0 and total == bank_size:
            result = {
                "scope_kind": "full_course",
                "scope_label": "Full course",
                "topic_ids": [],
                "mode": mode,
            }
        else:
            result = {
                "scope_kind": "mixed_sample",
                "scope_label": f"{total}-question practice",
                "topic_ids": [],
                "mode": mode,
            }

    # Persisted classification wins over current bank/topic titles once present.
    if persisted_kind in _SCOPE_KINDS:
        result["scope_kind"] = persisted_kind
        if persisted_label:
            result["scope_label"] = persisted_label
        if persisted_kind in {"full_course", "mixed_sample", "retry"}:
            result["topic_ids"] = []
        elif persisted_kind in {"single_topic", "multi_topic"}:
            # Keep the historical topic scope when topics were deleted/merged;
            # a sole surviving topic must not collapse a persisted single-topic
            # session back into an empty topic list.
            preserved = visible_topics or normalized_topics
            if persisted_kind == "single_topic":
                preserved = preserved[:1]
            result["topic_ids"] = preserved
            if persisted_kind == "single_topic" and not persisted_label and preserved:
                title = topic_titles.get(preserved[0], "Deleted topic")
                result["scope_label"] = f"Topic: {title}"
    return result


def _accuracy_pct(correct: int, total: int) -> int | None:
    """Attempt-based accuracy percentage (None when there are no attempts)."""
    return round(100 * correct / total) if total else None


def _has_draft_activity(row: Mapping[str, Any]) -> bool:
    """True when an unsubmitted session has meaningful resumable activity.

    Answers, flagged questions, navigator movement, and a persisted timer all
    count so flag-only, navigation-only, and timed sessions stay resumable.
    """
    answers = row.get("draft_answers")
    if isinstance(answers, Mapping) and any(str(value or "").strip() for value in answers.values()):
        return True
    flags = row.get("flags")
    if isinstance(flags, (list, tuple, set)):
        if any(str(flag).strip() for flag in flags):
            return True
    elif flags:
        return True
    raw_flags = row.get("flags_json")
    if isinstance(raw_flags, str) and raw_flags.strip():
        try:
            parsed_flags = json.loads(raw_flags)
        except ValueError:
            parsed_flags = None
        if isinstance(parsed_flags, list) and any(str(flag).strip() for flag in parsed_flags):
            return True
    try:
        current_index = int(row.get("current_index") or 0)
    except (TypeError, ValueError):
        current_index = 0
    if current_index > 0:
        return True
    expires = row.get("timer_expires_at")
    return bool(str(expires).strip()) if expires is not None else False


def _last_interacted_at(container: AppContainer, row: Mapping[str, Any]) -> str | None:
    """Best-effort session ``last_interacted_at`` from enriched or raw rows."""
    if "last_interacted_at" in row:
        value = row.get("last_interacted_at")
        return str(value) if value else None
    try:
        stored = container.db.query_one(
            "SELECT last_interacted_at FROM quiz_sessions WHERE id = ?", (row["id"],)
        )
    except sqlite3.OperationalError:
        # Older databases without migration 028 simply have no interaction stamp.
        return None
    if stored is None:
        return None
    value = stored["last_interacted_at"]
    return str(value) if value else None


def _last_studied_topic(
    topics: Sequence[Any],
    progress_by_topic: Mapping[str, Mapping[str, Any]],
) -> tuple[str | None, str | None, str | None]:
    """Latest viewed/completed topic id, title, and timestamp (deterministic).

    Topics are scanned in outline order so equal timestamps resolve to the
    earliest topic position instead of depending on dict/query ordering.
    """
    best_id: str | None = None
    best_title: str | None = None
    best_stamp: str | None = None
    for topic in topics:
        item = progress_by_topic.get(topic.id, {})
        stamps = [
            str(stamp) for stamp in (item.get("last_viewed_at"), item.get("completed_at")) if stamp
        ]
        if not stamps:
            continue
        stamp = max(stamps)
        if best_stamp is None or stamp > best_stamp:
            best_stamp = stamp
            best_id = topic.id
            best_title = topic.title
    return best_id, best_title, best_stamp


def _course_metrics(
    progress_by_topic: Mapping[str, Mapping[str, Any]],
) -> dict[str, Any]:
    """Course-level reading and weak-topic metrics.

    Coverage/accuracy live in ``_learning_totals`` so unassigned questions on
    the bank are included consistently with questions_seen/mastered/count.
    """
    topic_count = len(progress_by_topic)
    read_topics = sum(1 for item in progress_by_topic.values() if item.get("read"))
    mastered_topics = sum(
        1
        for item in progress_by_topic.values()
        if int(item.get("total", 0)) > 0 and item.get("mastered") == item.get("total")
    )
    weak_topic_count = sum(1 for item in progress_by_topic.values() if item.get("weak"))
    return {
        "read_topics": read_topics,
        "mastered_topics": mastered_topics,
        "weak_topic_count": weak_topic_count,
        "reading_pct": round(100 * read_topics / topic_count) if topic_count else 0,
    }


def topic_status_data(
    container: AppContainer,
    course_id: str,
) -> tuple[
    list[Any],
    list[Any],
    dict[str, dict[str, Any]],
    str,
    dict[str, tuple[bool, int]],
]:
    """Topics, questions, per-topic progress, course status, and mastery map.

    Reading completion is manual (``topic_completions`` / Mark as read) and is
    independent from quiz mastery. Opening a topic records first/last-viewed
    timestamps and a "reading" state but does not make the course in-progress;
    only reading completion or answering questions does. Topic accuracy divides
    cumulative correct attempts by total submitted attempts, while coverage
    stays unique attempted questions / total questions. A topic is weak only
    with at least one currently missed question and attempt accuracy below the
    configured threshold.
    """
    topics = container.course_topics.course_topics(course_id)
    question_list = container.questions.list_for_course(course_id)
    detail_map = container.questions.mastery_details_for_course(course_id)
    mastery = {
        qid: (bool(item["last_correct"]), int(item["times_seen"]))
        for qid, item in detail_map.items()
    }
    view_stamps = container.course_topics.view_timestamps(course_id)
    completion_stamps = container.course_topics.completion_timestamps(course_id)
    threshold = float(getattr(container.settings, "weak_topic_accuracy_pct", 90.0))
    by_topic: dict[str | None, list[Any]] = {}
    for question in question_list:
        by_topic.setdefault(question.topic_id, []).append(question)
    progress_by_topic: dict[str, dict[str, Any]] = {}
    any_started = False
    all_read = bool(topics)
    for topic in topics:
        topic_questions = by_topic.get(topic.id, [])
        total = len(topic_questions)
        seen = 0
        mastered = 0
        correct_attempts = 0
        wrong_attempts = 0
        practiced_stamps: list[str] = []
        for question in topic_questions:
            details = detail_map.get(question.id)
            if details is None:
                continue
            times_seen = int(details["times_seen"])
            correct_attempts += int(details.get("correct", 0))
            wrong_attempts += int(details["wrong"])
            if times_seen > 0:
                seen += 1
                if bool(details["last_correct"]):
                    mastered += 1
                if details.get("last_seen_at"):
                    practiced_stamps.append(str(details["last_seen_at"]))
        first_viewed, last_viewed = view_stamps.get(topic.id, (None, None))
        viewed = first_viewed is not None
        read = topic.id in completion_stamps
        completed_at = completion_stamps.get(topic.id)
        last_practiced_at = max(practiced_stamps) if practiced_stamps else None
        missed = seen - mastered
        accuracy = _accuracy_pct(correct_attempts, correct_attempts + wrong_attempts)
        reading_status = "read" if read else ("reading" if viewed else "not_started")
        if read:
            status = "complete"
            any_started = True
        elif seen > 0:
            status = "started"
            any_started = True
        else:
            status = "not_started"
        if not read:
            all_read = False
        progress_by_topic[topic.id] = {
            "status": status,
            "reading_status": reading_status,
            "accuracy": accuracy,
            "coverage_pct": round(100 * seen / total) if total else None,
            "answered": seen,
            "total": total,
            "mastered": mastered,
            "missed": missed,
            "wrong_count": wrong_attempts,
            "manually_completed": read,
            "read": read,
            "completed_at": completed_at,
            "first_viewed_at": first_viewed,
            "last_viewed_at": last_viewed,
            "last_practiced_at": last_practiced_at,
            "weak": bool(seen > 0 and missed > 0 and accuracy is not None and accuracy < threshold),
        }
    if all_read:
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


def fully_mastered_topic_ids(container: AppContainer, course_id: str) -> set[str]:
    """Topic ids whose every question is correct on the latest attempt.

    Topics without questions are excluded, and manual reading completion never
    contributes.
    """
    topics = container.course_topics.course_topics(course_id)
    questions = container.questions.list_for_course(course_id)
    mastery = container.questions.mastery_for_course(course_id)
    by_topic: dict[str | None, list[Any]] = {}
    for question in questions:
        by_topic.setdefault(question.topic_id, []).append(question)
    result: set[str] = set()
    for topic in topics:
        items = by_topic.get(topic.id, [])
        if items and all(
            mastery.get(question.id, (False, 0))[1] > 0 and mastery.get(question.id, (False, 0))[0]
            for question in items
        ):
            result.add(topic.id)
    return result


def _learning_totals(
    question_list: Sequence[Any],
    mastery: Mapping[str, tuple[bool, int]],
    attempt_stats: Mapping[str, tuple[int, int, int]] | None = None,
) -> dict[str, Any]:
    """Course-wide latest-attempt mastery and attempt-based accuracy.

    Args:
        question_list: All existing questions in the course bank.
        mastery: Question id -> (last_ok, times_seen) from latest attempts.
        attempt_stats: Question id -> (times_seen, correct, wrong) cumulative
            attempt counters; omitted in legacy two-argument callers.

    Returns:
        Course learning fields: question_count, questions_mastered,
        questions_seen, questions_missed, unassigned_questions, mastery_pct,
        coverage_pct, accuracy_pct.
    """
    question_count = len(question_list)
    seen = 0
    mastered = 0
    correct_attempts = 0
    wrong_attempts = 0
    unassigned_total = 0
    unassigned_answered = 0
    unassigned_missed = 0
    stats = attempt_stats or {}
    for question in question_list:
        last_ok, times_seen = mastery.get(question.id, (False, 0))
        if times_seen > 0:
            seen += 1
            if last_ok:
                mastered += 1
        _seen, correct, wrong = stats.get(question.id, (0, 0, 0))
        correct_attempts += int(correct)
        wrong_attempts += int(wrong)
        if question.topic_id is None:
            unassigned_total += 1
            if times_seen > 0:
                unassigned_answered += 1
                if not last_ok:
                    unassigned_missed += 1
    return {
        "question_count": question_count,
        "questions_mastered": mastered,
        "questions_seen": seen,
        "questions_missed": seen - mastered,
        "unassigned_questions": {
            "total": unassigned_total,
            "answered": unassigned_answered,
            "missed": unassigned_missed,
        },
        "mastery_pct": round(100 * mastered / question_count) if question_count else None,
        "coverage_pct": round(100 * seen / question_count) if question_count else None,
        "accuracy_pct": _accuracy_pct(correct_attempts, correct_attempts + wrong_attempts),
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
    correct: int,
    total: int,
    full_scores: list[int],
    mixed_scores: list[int],
    topic_quiz: dict[str, dict[str, Any]],
) -> None:
    """Bucket one submitted score into its scope-aware aggregate.

    Rows arrive newest-submission-first, so the first single-topic score
    recorded for a topic is its latest score; ``best_*`` tracks the session
    with the highest score (latest wins ties) together with its raw counts.
    """
    kind = scope["scope_kind"]
    if kind == "full_course":
        full_scores.append(score)
    elif kind == "mixed_sample":
        mixed_scores.append(score)
    elif kind == "single_topic":
        topic_ids = scope.get("topic_ids") or []
        if not topic_ids:
            # Historical rows may carry a persisted single-topic kind without a
            # surviving topic id; keep the session counted but avoid crashing.
            return
        topic_id = topic_ids[0]
        bucket = topic_quiz.get(topic_id)
        if bucket is None:
            topic_quiz[topic_id] = {
                "topic_quiz_best_score": score,
                "topic_quiz_latest_score": score,
                "topic_quiz_count": 1,
                "topic_quiz_latest_correct": correct,
                "topic_quiz_latest_total": total,
                "topic_quiz_best_correct": correct,
                "topic_quiz_best_total": total,
            }
        else:
            bucket["topic_quiz_count"] = int(bucket["topic_quiz_count"]) + 1
            if score > int(bucket["topic_quiz_best_score"]):
                bucket["topic_quiz_best_score"] = score
                bucket["topic_quiz_best_correct"] = correct
                bucket["topic_quiz_best_total"] = total


def _session_analytics(
    container: AppContainer,
    course_id: str,
    question_list: Sequence[Any],
    topic_titles: Mapping[str, str],
    *,
    include_history: bool,
) -> dict[str, Any]:
    """Aggregate scope-aware quiz stats and optional session history.

    Submitted rows are ordered by submission timestamp (falling back to
    creation time) newest-first so "latest score" is truly the most recently
    submitted attempt even when an older draft is submitted after a newer quiz.
    Aggregates always cover every session, even when history is later sliced.
    Submitted sessions carrying a result snapshot are scored from that
    snapshot; legacy rows fall back to grading stored answers against current
    bank questions. Persisted scope classification is honored when present.
    Unsubmitted rows count as drafts when answers, flags, navigator index, or a
    timer are present; ``last_studied_at`` uses topic views/completions plus
    submitted/interaction stamps, never an abandoned session's creation alone.
    """
    question_by_id = {question.id: question for question in question_list}
    question_count = len(question_list)
    rows = container.sessions.list_for_course(course_id)
    rows.sort(
        key=lambda row: str(
            row["submitted_at"]
            if bool(row["submitted"]) and row.get("submitted_at")
            else (row.get("created_at") or "")
        ),
        reverse=True,
    )
    full_scores: list[int] = []
    mixed_scores: list[int] = []
    topic_quiz: dict[str, dict[str, Any]] = {}
    sessions_submitted = 0
    has_draft_session = False
    history: list[dict[str, Any]] = []
    studied_stamps: list[str] = []
    last_viewed = container.course_topics.last_viewed_at(course_id)
    if last_viewed:
        studied_stamps.append(str(last_viewed))
    for completed in container.course_topics.completion_timestamps(course_id).values():
        if completed:
            studied_stamps.append(str(completed))
    for row in rows:
        submitted = bool(row["submitted"])
        draft_activity = _has_draft_activity(row) if not submitted else False
        if draft_activity:
            has_draft_session = True
        last_interacted = _last_interacted_at(container, row)
        if submitted and row.get("submitted_at"):
            studied_stamps.append(str(row["submitted_at"]))
        if last_interacted:
            studied_stamps.append(last_interacted)
        if not include_history and not submitted:
            continue
        snapshot = _snapshot_results(container, row) if submitted else []
        persisted_bank = (
            int(row["question_bank_size"]) if row.get("question_bank_size") is not None else None
        )
        score: int | None = None
        answered = 0
        if submitted and snapshot:
            qids, correct, answered = _snapshot_metrics(
                snapshot, row["question_ids"], row["answers"]
            )
            scope = classify_session_scope(
                row["scope"],
                qids,
                max(question_count, len(qids)),
                topic_titles,
                persisted_kind=row.get("scope_kind"),
                persisted_label=row.get("scope_label"),
                persisted_bank_size=persisted_bank,
            )
            if qids:
                score = round(100 * correct / len(qids))
                sessions_submitted += 1
                _record_session_score(
                    scope, score, correct, len(qids), full_scores, mixed_scores, topic_quiz
                )
        else:
            qids = [qid for qid in row["question_ids"] if qid in question_by_id]
            scope = classify_session_scope(
                row["scope"],
                qids,
                question_count,
                topic_titles,
                persisted_kind=row.get("scope_kind"),
                persisted_label=row.get("scope_label"),
                persisted_bank_size=persisted_bank,
            )
            if submitted and qids:
                answers = row["answers"]
                correct = sum(
                    1 for qid in qids if _answers_match(question_by_id[qid], answers.get(qid, ""))
                )
                score = round(100 * correct / len(qids))
                sessions_submitted += 1
                _record_session_score(
                    scope, score, correct, len(qids), full_scores, mixed_scores, topic_quiz
                )
            elif not submitted:
                source_answers = row["draft_answers"]
                answered = sum(1 for qid in qids if str(source_answers.get(qid, "")).strip())
        if not include_history:
            continue
        if not submitted:
            if not draft_activity:
                continue
        elif not snapshot:
            source_answers = row["answers"]
            answered = sum(1 for qid in qids if str(source_answers.get(qid, "")).strip())
        history.append(
            {
                "id": row["id"],
                "created_at": row["created_at"],
                "started_at": row["created_at"],
                "last_interacted_at": last_interacted,
                "submitted_at": row["submitted_at"],
                "submitted": submitted,
                "answered": answered,
                "total": len(qids),
                "score": score,
                "has_draft": draft_activity if not submitted else bool(row["draft_answers"]),
                "scope_kind": scope["scope_kind"],
                "scope_label": scope["scope_label"],
                "topic_ids": list(scope["topic_ids"]),
                "mode": scope["mode"],
                "timer_expires_at": row.get("timer_expires_at"),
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
    """Count words across a note's summary, sections/blocks, examples, key points."""
    parts: list[str] = [str(note.summary)]
    for section in note.sections:
        if getattr(section, "blocks", ()):
            # Block text/captions only; raw visual HTML/CSS never counts.
            parts.append(section_plain_text(section))
            continue
        parts.append(str(section.heading))
        parts.append(str(getattr(section, "subtopic", "")))
        parts.append(str(section.body))
        for example in getattr(section, "examples", ()) or ():
            parts.append(str(example.title))
            parts.append(str(example.body))
        diagram = getattr(section, "diagram", None)
        if isinstance(diagram, dict):
            parts.append(str(diagram.get("caption", "")))
    for example in note.examples:
        parts.append(str(example.title))
        parts.append(str(example.body))
    parts.extend(str(point) for point in note.key_points)
    return sum(len(part.split()) for part in parts)


def _remaining_read_minutes(
    container: AppContainer,
    course_id: str,
    progress_by_topic: Mapping[str, Mapping[str, Any]],
    notes_by_topic: Mapping[str, Any] | None = None,
) -> int:
    """Estimated reading minutes left in notes of unread topics.

    Each existing note rounds words / 200 up with a 1-minute minimum; read
    topics and topics without notes contribute zero. Callers that already
    loaded course notes may pass ``notes_by_topic`` to avoid another query.
    """
    if notes_by_topic is None:
        notes_by_topic = container.notes.list_for_course(course_id)
    minutes = 0
    for topic_id, note in notes_by_topic.items():
        progress_item = progress_by_topic.get(topic_id)
        if progress_item is None or progress_item.get("read"):
            continue
        words = _note_word_count(note)
        minutes += max(1, math.ceil(words / _WORDS_PER_READ_MINUTE))
    return minutes


def course_progress(
    container: AppContainer,
    course_id: str,
    precomputed: tuple[Any, ...] | None = None,
    *,
    notes_by_topic: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Learner progress, scope-aware quiz stats, and session history.

    Returned sessions preserve newest-first ordering; submitted history is
    capped at 12 entries while meaningful unsubmitted drafts (answers, flags,
    navigation, or timers) stay included so an existing draft is always
    resumable above new practice setup.
    ``precomputed`` accepts an already-computed ``topic_status_data`` tuple
    so callers such as course detail avoid deriving topic statuses twice;
    ``notes_by_topic`` likewise reuses notes already loaded for that payload.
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
    attempt_stats = container.questions.stats_for_course(course_id)
    stats = {
        **_learning_totals(question_list, mastery, attempt_stats),
        **_course_metrics(progress_by_topic),
        **analytics["session_stats"],
    }
    stats["last_studied_at"] = analytics["last_studied_at"]
    last_topic_id, last_topic_title, _last_topic_stamp = _last_studied_topic(
        topics, progress_by_topic
    )
    stats["last_studied_topic_id"] = last_topic_id
    stats["last_studied_topic_title"] = last_topic_title
    stats["remaining_read_minutes"] = _remaining_read_minutes(
        container, course_id, progress_by_topic, notes_by_topic
    )
    # Deprecated compatibility alias; never crosses scopes.
    stats["best_score"] = stats["full_quiz_best_score"]
    read_topics = sum(1 for item in progress_by_topic.values() if item.get("read"))
    next_topic = next(
        (t.id for t in topics if not progress_by_topic[t.id].get("read")),
        topics[0].id if topics else None,
    )
    visible_sessions: list[dict[str, Any]] = []
    submitted_shown = 0
    for entry in analytics["history"]:
        if entry["submitted"]:
            if submitted_shown >= _SESSION_HISTORY_LIMIT:
                continue
            submitted_shown += 1
        visible_sessions.append(entry)
    return {
        "course_id": course_id,
        "status": status,
        "completed_topics": read_topics,
        "read_topics": read_topics,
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
                        "topic_quiz_latest_correct": None,
                        "topic_quiz_latest_total": None,
                        "topic_quiz_best_correct": None,
                        "topic_quiz_best_total": None,
                    },
                ),
            }
            for topic in topics
        ],
        "sessions": visible_sessions,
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
    attempt_stats = container.questions.stats_for_course(course_id)
    stats = {
        **_learning_totals(question_list, mastery, attempt_stats),
        **_course_metrics(progress_by_topic),
        **analytics["session_stats"],
    }
    stats["last_studied_at"] = analytics["last_studied_at"]
    last_topic_id, last_topic_title, _last_topic_stamp = _last_studied_topic(
        topics, progress_by_topic
    )
    stats["last_studied_topic_id"] = last_topic_id
    stats["last_studied_topic_title"] = last_topic_title
    stats["remaining_read_minutes"] = _remaining_read_minutes(
        container, course_id, progress_by_topic
    )
    # Deprecated compatibility alias; never crosses scopes.
    stats["best_score"] = stats["full_quiz_best_score"]
    read_topics = sum(1 for item in progress_by_topic.values() if item.get("read"))
    return {
        "status": status,
        "topic_count": len(topics),
        "completed_topics": read_topics,
        "read_topics": read_topics,
        **stats,
    }


def generation_info(
    container: AppContainer,
    course_id: str,
    topic_count: int,
    rows: list[Any],
    notes_by_topic: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build/generation freshness only shown in course Settings.

    ``notes_by_topic`` reuses notes already loaded by a caller such as course
    detail; when omitted the notes are loaded here.
    """
    if notes_by_topic is None:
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
