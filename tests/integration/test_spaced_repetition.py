"""Integration tests for spaced-repetition persistence and due queries."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.quiz.scheduler import ReviewRating
from course_generator.storage.db import Database
from course_generator.storage.repos.spaced_repetition import ReviewRepository
from course_generator.storage.repositories import (
    CourseRepository,
    QuestionRepository,
    TopicRepository,
)

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=UTC)


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "reviews.db")
    yield database
    database.close()


def _seed(db: Database) -> tuple[str, str, str]:
    course = CourseRepository(db).create("Review course")
    topic_id = TopicRepository(db).create_topic(course.id, "Topic", "Summary")
    question = Question(
        id="q_review",
        course_id=course.id,
        topic_id=topic_id,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Q?",
        options=("a", "b"),
        answer="a",
        explanation="Because a.",
        difficulty=1,
        source_ref=None,
    )
    QuestionRepository(db).add_many([question], PROMPT_VERSION)
    return course.id, topic_id, question.id


def test_apply_review_schedules_and_survives_counts(db: Database) -> None:
    """Scheduling updates question_stats without clobbering answer counters."""
    _course_id, _topic_id, qid = _seed(db)
    stats = QuestionRepository(db)
    stats.record_answer(qid, True)
    repo = ReviewRepository(db)
    assert repo.get_state(qid).repetitions == 0

    first = repo.apply_review(qid, ReviewRating.GOOD, now=NOW)
    assert first.repetitions == 1
    assert first.next_review_at == (NOW + timedelta(days=1)).isoformat(timespec="seconds")
    assert repo.get_state(qid) == first
    row = db.query_one(
        "SELECT times_seen, correct FROM question_stats WHERE question_id = ?", (qid,)
    )
    assert (row["times_seen"], row["correct"]) == (1, 1)


def test_unseen_questions_are_not_due_until_explicitly_scheduled(db: Database) -> None:
    """Unseen questions never report due; scheduled reviews appear once elapsed."""
    course_id, _topic_id, qid = _seed(db)
    repo = ReviewRepository(db)
    assert repo.due_questions(course_id, now=NOW) == []
    assert repo.due_counts_by_course(now=NOW) == {}

    repo.apply_review(qid, ReviewRating.GOOD, now=NOW)
    # Good schedules the next review a day ahead, so it is still not due now.
    assert repo.due_questions(course_id, now=NOW) == []
    assert repo.due_counts_by_course(now=NOW) == {}

    later = NOW + timedelta(days=1)
    due = repo.due_questions(course_id, now=later)
    assert [item["id"] for item in due] == [qid]
    assert repo.due_counts_by_course(now=later) == {course_id: 1}


def test_streak_counts_consecutive_active_days(db: Database) -> None:
    """Streak counts today/yesterday backwards across consecutive activity days."""
    repo = ReviewRepository(db)
    repo.record_activity(correct=True, now=NOW - timedelta(days=2))
    repo.record_activity(correct=True, now=NOW - timedelta(days=1))
    repo.record_activity(correct=False, now=NOW)
    assert repo.streak_days(now=NOW) == 3
    assert repo.streak_days(now=NOW + timedelta(days=2)) == 0
