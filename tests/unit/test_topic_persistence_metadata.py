"""Persistence tests for topic objectives/prerequisites and question metadata."""

from __future__ import annotations

from pathlib import Path

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    QuestionRepository,
    TopicRepository,
)


def test_topic_objectives_and_prerequisites_round_trip(tmp_path: Path) -> None:
    db = Database(tmp_path / "meta.db")
    try:
        course = CourseRepository(db).create("Java")
        topics = TopicRepository(db)
        topic_id = topics.create_topic(
            course.id,
            "Closures",
            "Summary.",
            learning_objectives=("Explain captured variables.", "Trace loop closures."),
            prerequisites=("Functions", "Scope"),
        )
        topics.update_topic(
            topic_id,
            "Closures",
            "Updated.",
            learning_objectives=("Explain captured variables.",),
            prerequisites=("Functions",),
        )
        loaded = topics.course_topics(course.id)
        assert len(loaded) == 1
        assert loaded[0].learning_objectives == ("Explain captured variables.",)
        assert loaded[0].prerequisites == ("Functions",)
    finally:
        db.close()


def test_question_assessment_fields_survive_add_and_read(tmp_path: Path) -> None:
    db = Database(tmp_path / "qmeta.db")
    try:
        course = CourseRepository(db).create("Java")
        topic_id = TopicRepository(db).create_topic(course.id, "Collections", "Summary.")
        questions = QuestionRepository(db)
        question = Question(
            id="q_meta",
            course_id=course.id,
            topic_id=topic_id,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Which collection preserves insertion order?",
            options=("ArrayList", "HashSet", "HashMap", "TreeSet"),
            answer="ArrayList",
            explanation="ArrayList is an indexed list; the others are sets/maps.",
            difficulty=2,
            source_ref=None,
            category="understanding",
            objective="Choose collections by ordering.",
            section="Lists",
            option_feedback={
                "ArrayList": "Correct: lists keep insertion order.",
                "HashSet": "HashSet does not preserve order.",
                "HashMap": "HashMap is a key-value map, not a collection of elements.",
                "TreeSet": "TreeSet sorts elements.",
            },
        )
        assert questions.add_many([question], "v1", lesson_hashes={topic_id: "abc"}) == 1
        loaded = questions.list_for_course(course.id)[0]
        assert loaded.category == "understanding"
        assert loaded.objective == "Choose collections by ordering."
        assert loaded.section == "Lists"
        assert loaded.option_feedback["ArrayList"].startswith("Correct")
        assert questions.stale_topic_ids(course.id, "v1", {topic_id: "abc"}) == set()
        assert questions.stale_topic_ids(course.id, "v1", {topic_id: "changed"}) == {topic_id}
        assert questions.stale_topic_ids(course.id, "v2", {topic_id: "abc"}) == {topic_id}
    finally:
        db.close()
