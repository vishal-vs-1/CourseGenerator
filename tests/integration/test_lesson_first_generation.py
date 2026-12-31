"""Integration tests for lesson-first quiz generation, blocks, and strategies."""

from __future__ import annotations

from pathlib import Path

from course_generator.courses.build import CourseBuilder
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.models import Locator, Segment
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
)
from course_generator.quiz.generator import note_to_lesson_text
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM

TRANSCRIPT = (
    "Classes group related fields and methods into a single blueprint for objects. "
    "Creating an object allocates separate state for each instance in memory. "
    "Methods operate on the object's own fields and never share state across instances."
)


class RecordingLectureLLM(StubLLM):
    """Stub that records prompts and emits one Java topic with objectives."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str]] = []

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        messages = kwargs.get("messages", [])
        task = str(kwargs.get("task", ""))
        user = ""
        if isinstance(messages, list) and messages:
            user = str(getattr(messages[-1], "content", ""))
        self.calls.append((task, str(getattr(schema, "__name__", "")), user))
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Classes and Objects",
                        summary="Blueprints and instances in Java.",
                        subtopics=[
                            ContentSubtopicSchema(text="Defining classes"),
                            ContentSubtopicSchema(text="Creating objects"),
                        ],
                        learning_objectives=["Create objects from a class."],
                        prerequisites=["Variables and Types"],
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def _seed_video(db: Database) -> tuple[str, str]:
    """Create a Java course with one source and transcript segments."""
    course = CourseRepository(db).create("Java Programming")
    source = SourceRepository(db).add(
        course.id,
        SourceKind.YOUTUBE_VIDEO,
        "Classes",
        "https://www.youtube.com/watch?v=classes01",
    )
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_classes",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=TRANSCRIPT,
                locator=Locator(start_s=0.0, end_s=90.0),
            )
        ],
    )
    return course.id, source.id


def test_notes_are_written_before_quiz_and_quiz_sees_finished_lesson(tmp_path: Path) -> None:
    db = Database(tmp_path / "lesson_first.db")
    try:
        course_id, _source_id = _seed_video(db)
        llm = RecordingLectureLLM()
        topics = TopicRepository(db)
        notes = NotesRepository(db)
        questions = QuestionRepository(db)
        builder = CourseBuilder(
            topics,
            notes,
            questions,
            llm,
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
            courses=CourseRepository(db),
        )

        report = builder.build(course_id)

        assert report.topics == 1
        assert report.notes == 1
        assert report.questions >= 1
        # Extraction -> notes -> quiz order; every quiz prompt includes the note.
        names = [name for _task, name, _user in llm.calls]
        note_index = names.index("NotesSchema")
        quiz_index = names.index("QuizSchema")
        assert note_index < quiz_index
        quiz_prompts = [user for _task, name, user in llm.calls if name == "QuizSchema"]
        assert quiz_prompts
        stored_note = notes.get(topics.course_topics(course_id)[0].id)
        assert stored_note is not None
        assert stored_note.sections[0].blocks
        assert "LESSON:" in quiz_prompts[0]
        assert note_to_lesson_text(stored_note) in quiz_prompts[0]
        # The course subject selects an advisory strategy in the notes prompt.
        notes_prompts = [user for _task, name, user in llm.calls if name == "NotesSchema"]
        assert any("TEACHING STRATEGY: programming" in user for user in notes_prompts)
        # Extraction objectives/prerequisites persist on the merged topic.
        topic = topics.course_topics(course_id)[0]
        assert topic.learning_objectives == ("Create objects from a class.",)
        assert topic.prerequisites == ("Variables and Types",)
        # Adaptive target for a two-section lesson is 6 (3 per concept), not 3;
        # inspect the prompt because the deterministic stub may emit fewer.
        assert "COUNT: 6" in quiz_prompts[0]
    finally:
        db.close()


def test_build_refreshes_quiz_when_lesson_changes(tmp_path: Path) -> None:
    db = Database(tmp_path / "lesson_hash.db")
    try:
        course_id, _source_id = _seed_video(db)
        llm = RecordingLectureLLM()
        topics = TopicRepository(db)
        notes = NotesRepository(db)
        questions = QuestionRepository(db)
        builder = CourseBuilder(
            topics,
            notes,
            questions,
            llm,
            segments=SegmentRepository(db),
            sources=SourceRepository(db),
            courses=CourseRepository(db),
        )
        builder.build(course_id)
        topic = topics.course_topics(course_id)[0]
        note = notes.get(topic.id)
        assert note is not None
        # Simulate a manual lesson edit (new hash) without touching topics.
        edited_sections = tuple(
            section.__class__(
                heading=section.heading,
                body="Edited lesson text about objects.",
                subtopic=section.subtopic,
                examples=section.examples,
                diagram=section.diagram,
                visual_html=section.visual_html,
                visual_caption=section.visual_caption,
                blocks=(),
            )
            for section in note.sections
        )
        notes.save_manual(
            note.__class__(
                topic_id=note.topic_id,
                summary="Edited summary.",
                key_points=note.key_points,
                diagram=note.diagram,
                gaps=note.gaps,
                timestamps=note.timestamps,
                prompt_version=note.prompt_version,
                sections=edited_sections,
                examples=note.examples,
                edited_at=note.edited_at,
            )
        )
        before = [q.prompt for q in questions.list_for_course(course_id)]
        calls_before = len(llm.calls)
        builder.build(course_id)
        # Notes are manual (skipped) but stale quiz is regenerated from the note.
        quiz_calls = [
            user for _task, name, user in llm.calls[calls_before:] if name == "QuizSchema"
        ]
        assert quiz_calls
        assert "Edited lesson text about objects." in quiz_calls[0]
        assert before  # old questions existed and were refreshed from the edited note
    finally:
        db.close()
