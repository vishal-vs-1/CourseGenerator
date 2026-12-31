"""Unit tests for stable lesson references and coverage validation."""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import TypeVar, cast

from pydantic import BaseModel

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteSection,
    Question,
    Subtopic,
)
from course_generator.domain.refs import (
    LessonRefs,
    assign_objective_ids,
    legacy_objective_id,
    legacy_section_id,
    resolved_objective_ids,
    resolved_section_id,
)
from course_generator.llm.schemas import QuestionSchema, QuizSchema
from course_generator.ports.llm import Message
from course_generator.quiz.generator import (
    coverage_report,
    generate_coverage_questions,
    note_to_lesson_text,
    to_question,
)

T = TypeVar("T", bound=BaseModel)


def _topic(objectives: tuple[str, ...] = ("Objective A", "Objective B")) -> CourseTopic:
    return CourseTopic(
        id="t1",
        course_id="c1",
        title="Rate Limiter",
        summary="Limit requests.",
        position=0,
        subtopics=(Subtopic("Alpha", ("s1",), ()),),
        learning_objectives=objectives,
        learning_objective_ids=assign_objective_ids(objectives),
    )


def _note(section_ids: tuple[str, str] = ("sec_a", "sec_b")) -> Note:
    return Note(
        topic_id="t1",
        summary="Summary.",
        key_points=("Key point one.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v1",
        sections=(
            NoteSection(
                heading="Alpha heading",
                body="Alpha body.",
                subtopic="Alpha",
                id=section_ids[0],
            ),
            NoteSection(
                heading="Beta heading",
                body="Beta body.",
                subtopic="Beta",
                id=section_ids[1],
            ),
        ),
    )


def test_legacy_ids_are_deterministic_and_ignore_position() -> None:
    section = NoteSection(heading="Alpha heading", body="", subtopic="Alpha")
    assert resolved_section_id(section, 0) == resolved_section_id(section, 9)
    assert resolved_section_id(section).startswith("sec_legacy_")
    assert legacy_section_id(section) == resolved_section_id(section)
    assert legacy_objective_id(" Objective  A ") == legacy_objective_id("objective a")
    assert resolved_objective_ids(["A", "B"], [])[0].startswith("obj_legacy_")


def test_objective_ids_preserve_existing_and_reorder() -> None:
    first = assign_objective_ids(["A", "B"])
    assert len(first) == 2 and len(set(first)) == 2
    reordered = assign_objective_ids(["B", "A", "C"], ["A", "B"], first)
    assert reordered[0] == first[1]
    assert reordered[1] == first[0]
    assert reordered[2] not in first
    deduped = assign_objective_ids(["A", "a", "A"])
    assert len(deduped) == 1 and deduped[0].startswith("obj_")


def test_lesson_refs_resolve_ids_and_textual_fallback() -> None:
    topic = _topic()
    note = _note()
    refs = LessonRefs.from_lesson(topic, note)
    assert [ref.id for ref in refs.sections] == ["sec_a", "sec_b"]

    assert refs.resolve_section("sec_b", "Beta heading") == ("sec_b", "Beta heading")
    assert refs.resolve_section("", " beta heading ") == ("sec_b", "beta heading")
    assert refs.resolve_section("unknown", "Alpha") == ("sec_a", "Alpha")
    assert refs.resolve_section("unknown", "Nonexistent") is None

    oid = topic.learning_objective_ids[0]
    assert refs.resolve_objective(oid, "") == (oid, "Objective A")
    assert refs.resolve_objective("", "objective b") == (
        topic.learning_objective_ids[1],
        "objective b",
    )
    assert refs.resolve_objective("bogus", "Objective A") == (oid, "Objective A")
    assert refs.resolve_objective("bogus", "Missing") is None


def test_malformed_blank_sections_are_skipped_from_lesson_refs() -> None:
    topic = _topic(objectives=())
    note = Note(
        topic_id="t1",
        summary="S.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v1",
        sections=(
            NoteSection(heading="", body="", subtopic="", id="sec_blank"),
            NoteSection(heading="Real", body="Teaching text.", subtopic="Real idea"),
        ),
    )
    refs = LessonRefs.from_lesson(topic, note)
    assert [ref.id for ref in refs.sections] != ["sec_blank"]
    assert len(refs.sections) == 1
    assert refs.sections[0].label == "Real idea"


def _question_schema(**overrides: object) -> QuestionSchema:
    defaults: dict[str, object] = {
        "type": "mcq",
        "prompt": "Which one?",
        "options": [
            {"text": "a", "feedback": "a"},
            {"text": "b", "feedback": "b"},
            {"text": "c", "feedback": "c"},
            {"text": "d", "feedback": "d"},
        ],
        "answer": "a",
        "explanation": "Because a.",
        "category": "understanding",
        "grading": "exact",
    }
    defaults.update(overrides)
    return QuestionSchema.model_validate(defaults)


def test_to_question_validates_and_normalizes_refs_against_lesson() -> None:
    topic = _topic()
    refs = LessonRefs.from_lesson(topic, _note())
    oid_a, oid_b = topic.learning_objective_ids

    # Unknown section_id falls back to a valid textual label; objective resolves by id.
    question = to_question(
        "c1",
        "t1",
        _question_schema(
            section_id="bogus",
            section="Alpha",
            objective_id=oid_a,
            objective="whatever",
        ),
        lesson_refs=refs,
    )
    assert question is not None
    assert question.section_id == "sec_a"
    assert question.section == "Alpha"
    assert question.objective_id == oid_a
    assert question.objective == "Objective A"

    # Text-only legacy form resolves to stable IDs.
    legacy = to_question(
        "c1",
        "t1",
        _question_schema(section="beta heading", objective="Objective B"),
        lesson_refs=refs,
    )
    assert legacy is not None
    assert (legacy.section_id, legacy.section) == ("sec_b", "beta heading")
    assert (legacy.objective_id, legacy.objective) == (oid_b, "Objective B")

    # Invalid references are cleared instead of fabricated.
    invalid = to_question(
        "c1",
        "t1",
        _question_schema(
            section_id="missing",
            section="No such section",
            objective_id="missing",
            objective="No such objective",
        ),
        lesson_refs=refs,
    )
    assert invalid is not None
    assert invalid.section_id == "" and invalid.section == ""
    assert invalid.objective_id == "" and invalid.objective == ""

    # Without lesson refs (unit/extension contexts) raw values remain accepted.
    raw = to_question(
        "c1",
        "t1",
        _question_schema(section_id="raw-id", section="Raw", objective="Raw objective"),
    )
    assert raw is not None and raw.section_id == "raw-id"
    assert raw.objective == "Raw objective"


def _question(
    section_id: str = "",
    section: str = "",
    objective_id: str = "",
    objective: str = "",
) -> Question:
    return Question(
        id="q1",
        course_id="c1",
        topic_id="t1",
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Q?",
        options=("a", "b"),
        answer="a",
        explanation="Because.",
        difficulty=2,
        source_ref=None,
        section=section,
        section_id=section_id,
        objective=objective,
        objective_id=objective_id,
    )


def test_coverage_report_tracks_sections_and_objectives_and_ignores_invalid_refs() -> None:
    topic = _topic()
    note = _note()
    oid_a, oid_b = topic.learning_objective_ids

    partial = coverage_report(topic, note, [_question(section_id="sec_a", objective_id=oid_a)])
    assert [sid for sid, _ in partial.missing_sections] == ["sec_b"]
    assert [oid for oid, _ in partial.missing_objectives] == [oid_b]
    assert "Beta" in partial.labels() and "Objective B" in partial.labels()

    # Invalid IDs do not satisfy coverage, but valid textual fallback can.
    bogus = coverage_report(
        topic,
        note,
        [
            _question(
                section_id="bogus",
                section="Not a section",
                objective_id="bogus",
                objective="Not objective",
            ),
            _question(section_id="sec_b", section="", objective_id=oid_b, objective=""),
        ],
    )
    assert [sid for sid, _ in bogus.missing_sections] == ["sec_a"]
    assert [oid for oid, _ in bogus.missing_objectives] == [oid_a]

    fallback = coverage_report(
        topic,
        note,
        [
            _question(
                section_id="bogus", section="Alpha", objective_id="bogus", objective="Objective A"
            ),
            _question(section_id="sec_b", section="", objective_id=oid_b, objective=""),
        ],
    )
    assert fallback.is_clear

    # Legacy textual refs still count through normalized fallback.
    legacy = coverage_report(
        topic,
        note,
        [
            _question(section=" alpha ", objective=" objective a "),
            _question(section="Beta heading", objective="Objective B"),
        ],
    )
    assert legacy.is_clear

    # A question objective matching a legacy section heading still covers that section.
    compat_topic = _topic(objectives=())
    compat = coverage_report(
        compat_topic,
        note,
        [
            _question(section="Alpha heading"),
            _question(section="", objective="Beta heading"),
        ],
    )
    assert compat.missing_sections == ()


def test_lesson_text_includes_stable_section_and_objective_markers() -> None:
    topic = _topic()
    note = _note()
    text = note_to_lesson_text(note, topic=topic)
    assert "## Alpha heading (subtopic: Alpha)\n[section_id: sec_a]" in text
    assert "## Beta heading (subtopic: Beta)\n[section_id: sec_b]" in text
    assert f"Objective A [objective_id: {topic.learning_objective_ids[0]}]" in text


class _CaptureLLM:
    """Fake LLM that records one quiz prompt and returns a question targeting it."""

    def __init__(self) -> None:
        self.messages: list[list[Message]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Capture the prompt and return one question using the first target IDs."""
        del task, prompt_version
        self.messages.append(list(messages))
        if schema is not QuizSchema:
            raise AssertionError(f"unexpected schema {schema.__name__}")
        user = messages[-1].content
        retry = user.split("COVERAGE RETRY:", 1)[-1]
        section_matches = re.findall(r"\[section_id: ([^\]]+)\]", retry)
        objective_matches = re.findall(r"\[objective_id: ([^\]]+)\]", retry)
        question = _question_schema(
            section_id=section_matches[-1] if section_matches else "",
            section="Beta",
            objective_id=objective_matches[-1] if objective_matches else "",
            objective="Objective B",
        )
        return cast(T, QuizSchema(questions=[question]))


def test_generate_coverage_questions_targets_only_missing_items() -> None:
    topic = _topic()
    note = _note()
    oid_b = topic.learning_objective_ids[1]
    llm = _CaptureLLM()
    questions = generate_coverage_questions(
        "c1",
        topic,
        llm,
        2,
        missing_sections=(("sec_b", "Beta"),),
        missing_objectives=((oid_b, "Objective B"),),
        lesson=note_to_lesson_text(note),
        note=note,
    )
    assert len(questions) == 1
    assert questions[0].section_id == "sec_b"
    assert questions[0].objective_id == oid_b

    user = llm.messages[0][-1].content
    assert "COVERAGE RETRY:" in user
    assert "UNCOVERED OBJECTIVES" in user and "Objective B" in user
    assert "UNCOVERED SECTIONS" in user and "[section_id: sec_b]" in user
    assert "Objective A" not in user.split("COVERAGE RETRY:", 1)[1]
    assert "Alpha" not in user.split("COVERAGE RETRY:", 1)[1]
