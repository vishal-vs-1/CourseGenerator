"""Integration tests for stable lesson refs, quiz coverage retries, and backups."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import TypeVar, cast

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from course_generator.config import Settings
from course_generator.courses.build import CourseBuilder
from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)
from course_generator.domain.models import (
    CourseTopic,
    Locator,
    Note,
    NoteBlock,
    NoteSection,
    Question,
    Segment,
    Subtopic,
)
from course_generator.exporter import dump_course, import_course
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import QuestionSchema, QuizSchema
from course_generator.ports.llm import Message
from course_generator.storage.db import Database
from course_generator.storage.repos.curation import CurationRepository
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.app import create_app
from tests.support.stub_llm import StubLLM

T = TypeVar("T", bound=BaseModel)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    database = Database(tmp_path / "refs.db")
    yield database
    database.close()


@pytest.fixture()
def client(tmp_path: Path) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, db_path=tmp_path / "web.db", workers_enabled=False)
    with TestClient(create_app(settings, llm=StubLLM())) as test_client:
        yield test_client


def _seed_topic(db: Database) -> tuple[str, CourseTopic, Note]:
    course = CourseRepository(db).create("Rate Limiter")
    source = SourceRepository(db).add(course.id, SourceKind.TEXT_FILE, "Notes", "notes.txt")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_1",
                source_id=source.id,
                kind=SegmentKind.TEXT,
                text="Token bucket details.",
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    topics = TopicRepository(db)
    topic_id = topics.create_topic(
        course.id,
        "Rate Limiter",
        "Limit requests with tokens.",
        learning_objectives=["Objective A", "Objective B"],
    )
    topics.replace_subtopics(topic_id, [Subtopic("Alpha", (), ()), Subtopic("Beta", (), ())])
    note = Note(
        topic_id=topic_id,
        summary="Token buckets limit request rates.",
        key_points=("Tokens refill over time.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(
            NoteSection(
                heading="Alpha heading",
                body="Alpha body explains the first idea.",
                subtopic="Alpha",
                id="sec_a",
                blocks=(NoteBlock(type="paragraph", text="Alpha body explains the first idea."),),
            ),
            NoteSection(
                heading="Beta heading",
                body="Beta body explains the second idea.",
                subtopic="Beta",
                id="sec_b",
                blocks=(NoteBlock(type="paragraph", text="Beta body explains the second idea."),),
            ),
        ),
    )
    NotesRepository(db).upsert(note)
    topic = next(item for item in topics.course_topics(course.id) if item.id == topic_id)
    return course.id, topic, note


def _mcq(
    prompt: str,
    *,
    section_id: str = "",
    section: str = "",
    objective_id: str = "",
    objective: str = "",
) -> QuestionSchema:
    return QuestionSchema(
        type="mcq",
        prompt=prompt,
        options=[
            {"text": "a", "feedback": "a"},
            {"text": "b", "feedback": "b"},
            {"text": "c", "feedback": "c"},
            {"text": "d", "feedback": "d"},
        ],
        answer="a",
        explanation="Because a.",
        category="understanding",
        section=section,
        section_id=section_id,
        objective=objective,
        objective_id=objective_id,
        grading="exact",
    )


class _CoverageLLM(StubLLM):
    """Scripted quiz responses that record prompts and follow-up coverage calls."""

    def __init__(self, responses: Sequence[Sequence[QuestionSchema]]) -> None:
        self.responses = [list(batch) for batch in responses]
        self.quiz_prompts: list[str] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        if schema is not QuizSchema:
            return super().complete(
                task=task,
                prompt_version=prompt_version,
                messages=messages,
                schema=schema,
            )
        text = messages[-1].content if messages else ""
        self.quiz_prompts.append(text)
        index = min(len(self.quiz_prompts) - 1, len(self.responses) - 1)
        return cast(T, QuizSchema(questions=self.responses[index]))


def test_objective_ids_and_section_ids_preserve_across_updates_and_merge(db: Database) -> None:
    course_id, topic, _note = _seed_topic(db)
    topics = TopicRepository(db)
    assert len(topic.learning_objective_ids) == 2
    first_ids = topic.learning_objective_ids

    # Reordering objectives keeps their stable IDs; a new objective gets a new ID.
    topics.update_topic(
        topic.id,
        topic.title,
        topic.summary,
        learning_objectives=["Objective B", "Objective A", "Objective C"],
    )
    updated = next(item for item in topics.course_topics(course_id) if item.id == topic.id)
    assert updated.learning_objective_ids[:2] == (first_ids[1], first_ids[0])
    assert updated.learning_objective_ids[2] not in first_ids

    # Note section IDs survive a heading edit and reorder through manual curation.
    curation = CurationRepository(db)
    curation.update_note(
        course_id,
        topic.id,
        sections=[
            NoteSection(heading="Renamed Beta", body="Beta.", subtopic="Beta", id="sec_b"),
            NoteSection(heading="Renamed Alpha", body="Alpha.", subtopic="Alpha", id="sec_a"),
        ],
    )
    stored = NotesRepository(db).get(topic.id)
    assert stored is not None
    assert [section.id for section in stored.sections] == ["sec_b", "sec_a"]
    assert [section.heading for section in stored.sections] == ["Renamed Beta", "Renamed Alpha"]

    # A client omitting IDs keeps matching IDs by subtopic/heading and new ones get IDs.
    curation.update_note(
        course_id,
        topic.id,
        sections=[
            NoteSection(heading="Renamed Beta", body="Beta.", subtopic="Beta"),
            NoteSection(heading="Renamed Alpha", body="Alpha.", subtopic="Alpha"),
            NoteSection(heading="Brand New", body="New.", subtopic="Gamma"),
        ],
    )
    stored = NotesRepository(db).get(topic.id)
    assert stored is not None
    assert stored.sections[0].id == "sec_b"
    assert stored.sections[1].id == "sec_a"
    assert stored.sections[2].id.startswith("sec_")

    # Manual merge preserves section IDs from both topics without duplication.
    second_id = topics.create_topic(course_id, "Second", "Second summary.")
    NotesRepository(db).upsert(
        Note(
            topic_id=second_id,
            summary="Second.",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(NoteSection(heading="New from second", body="Body.", id="sec_c"),),
        )
    )
    curation.merge_topics(course_id, second_id, topic.id)
    merged = NotesRepository(db).get(topic.id)
    assert merged is not None
    assert [section.id for section in merged.sections][-1] == "sec_c"


def test_question_refs_and_structured_diagram_survive_backup_round_trip(db: Database) -> None:
    course_id, topic, note = _seed_topic(db)
    structure = {
        "version": 1,
        "kind": "flow",
        "nodes": [{"id": "a", "label": "Request"}, {"id": "b", "label": "Allow"}],
        "edges": [{"from": "a", "to": "b", "label": "Yes"}],
    }
    diagram_note = Note(
        topic_id=topic.id,
        summary=note.summary,
        key_points=note.key_points,
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=PROMPT_VERSION,
        sections=(
            NoteSection(
                heading="Alpha heading",
                body="",
                subtopic="Alpha",
                id="sec_a",
                blocks=(NoteBlock(type="visual", visual_caption="Flow", diagram=structure),),
            ),
        ),
    )
    NotesRepository(db).upsert(diagram_note)
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_ref",
                course_id=course_id,
                topic_id=topic.id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Which?",
                options=("a", "b", "c", "d"),
                answer="a",
                explanation="Because.",
                difficulty=2,
                source_ref=None,
                section="Alpha",
                section_id="sec_a",
                objective="Objective A",
                objective_id=topic.learning_objective_ids[0],
            )
        ],
        PROMPT_VERSION,
    )
    snapshot = dump_course(db, course_id)
    dumped_question = snapshot["topics"][0]["questions"][0]
    assert dumped_question["section_id"] == "sec_a"
    assert dumped_question["objective_id"] == topic.learning_objective_ids[0]
    assert snapshot["topics"][0]["learning_objective_ids"] == list(topic.learning_objective_ids)
    assert snapshot["topics"][0]["note"]["sections"][0]["id"] == "sec_a"

    imported_id = import_course(db, snapshot)
    imported_topics = TopicRepository(db).course_topics(imported_id)
    imported_topic = imported_topics[0]
    assert imported_topic.learning_objective_ids == topic.learning_objective_ids
    imported_note = NotesRepository(db).get(imported_topic.id)
    assert imported_note is not None
    assert imported_note.sections[0].id == "sec_a"
    block = imported_note.sections[0].blocks[0]
    assert block.diagram is not None and block.diagram["kind"] == "flow"
    imported_question = next(
        q
        for q in QuestionRepository(db).list_for_course(imported_id)
        if q.topic_id == imported_topic.id
    )
    assert imported_question.section_id == "sec_a"
    assert imported_question.objective_id == imported_topic.learning_objective_ids[0]

    # Older backups without the new keys still import and derive stable fallbacks.
    legacy = json.loads(json.dumps(snapshot))
    for topic_item in legacy["topics"]:
        topic_item.pop("learning_objective_ids", None)
        if topic_item["note"]:
            for section in topic_item["note"]["sections"]:
                section.pop("id", None)
        for question in topic_item["questions"]:
            question.pop("section_id", None)
            question.pop("objective_id", None)
    legacy_id = import_course(db, legacy)
    legacy_topic = TopicRepository(db).course_topics(legacy_id)[0]
    assert len(legacy_topic.learning_objective_ids) == len(legacy_topic.learning_objectives)
    assert (
        legacy_topic.learning_objective_ids != topic.learning_objective_ids
    )  # fresh/legacy derived
    assert all(
        oid.startswith(("obj_legacy_", "obj_")) for oid in legacy_topic.learning_objective_ids
    )


def test_coverage_retry_requests_only_missing_objectives_and_sections(db: Database) -> None:
    course_id, topic, _note = _seed_topic(db)
    oid_a, oid_b = topic.learning_objective_ids
    llm = _CoverageLLM(
        [
            [
                _mcq(
                    "Alpha question?",
                    section_id="sec_a",
                    section="Alpha",
                    objective_id=oid_a,
                    objective="Objective A",
                )
            ],
            [
                _mcq(
                    "Beta question?",
                    section_id="sec_b",
                    section="Beta",
                    objective_id=oid_b,
                    objective="Objective B",
                )
            ],
        ]
    )
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )

    def no_progress(_stage: str, _done: int, _total: int, _message: str) -> None:
        return None

    with builder._run_scope(no_progress, None):
        inserted = builder._generate_quiz(course_id, set())
        gaps = builder._coverage_gaps()

    assert inserted == 2
    assert gaps == ()
    assert len(llm.quiz_prompts) == 2
    retry_block = llm.quiz_prompts[1].split("COVERAGE RETRY:", 1)[1]
    target_block = retry_block.split("EXISTING QUESTIONS:", 1)[0]
    assert "Objective B" in target_block and oid_b in target_block
    assert "Beta" in target_block and "sec_b" in target_block
    # Covered targets are not re-requested (existing questions may still be
    # listed after the target block to avoid duplicates).
    assert "Objective A" not in target_block and oid_a not in target_block
    assert "Alpha" not in target_block and "sec_a" not in target_block
    assert "Alpha question?" in retry_block  # existing question listed for dedupe
    stored = QuestionRepository(db).list_for_course(course_id)
    assert {question.section_id for question in stored} == {"sec_a", "sec_b"}
    assert {question.objective_id for question in stored} == {oid_a, oid_b}


def test_coverage_retry_is_bounded_and_reports_unresolved_gaps(db: Database) -> None:
    course_id, topic, _note = _seed_topic(db)
    oid_a = topic.learning_objective_ids[0]
    llm = _CoverageLLM(
        [
            [
                _mcq(
                    "Only alpha one?",
                    section_id="sec_a",
                    section="Alpha",
                    objective_id=oid_a,
                    objective="Objective A",
                )
            ],
            [
                _mcq(
                    "Only alpha two?",
                    section_id="sec_a",
                    section="Alpha",
                    objective_id=oid_a,
                    objective="Objective A",
                )
            ],
        ]
    )
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )

    def no_progress(_stage: str, _done: int, _total: int, _message: str) -> None:
        return None

    with builder._run_scope(no_progress, None):
        builder._generate_quiz(course_id, set())
        gaps = builder._coverage_gaps()

    assert len(llm.quiz_prompts) == 2  # initial call plus exactly one bounded retry
    assert len(gaps) == 1
    assert "Rate Limiter" in gaps[0]
    assert "Beta" in gaps[0] and "Objective B" in gaps[0]


def test_coverage_counts_retained_valid_questions_after_dedupe(db: Database) -> None:
    course_id, topic, _note = _seed_topic(db)
    oid_a, oid_b = topic.learning_objective_ids
    # A flagged (retained) question covers Beta + Objective B and must count.
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_retained",
                course_id=course_id,
                topic_id=topic.id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Retained beta?",
                options=("a", "b", "c", "d"),
                answer="a",
                explanation="Because.",
                difficulty=2,
                source_ref=None,
                flagged=True,
                section="Beta",
                section_id="sec_b",
                objective="Objective B",
                objective_id=oid_b,
            )
        ],
        PROMPT_VERSION,
    )
    db.execute("UPDATE questions SET flagged = 1 WHERE id = 'q_retained'")
    llm = _CoverageLLM(
        [
            [
                _mcq(
                    "Alpha question?",
                    section_id="sec_a",
                    section="Alpha",
                    objective_id=oid_a,
                    objective="Objective A",
                )
            ],
        ]
    )
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )

    def no_progress(_stage: str, _done: int, _total: int, _message: str) -> None:
        return None

    with builder._run_scope(no_progress, None):
        builder._generate_quiz(course_id, set())
        gaps = builder._coverage_gaps()

    assert len(llm.quiz_prompts) == 1  # retained valid questions already close coverage
    assert gaps == ()
    stored = QuestionRepository(db).list_for_course(course_id)
    assert any(question.id == "q_retained" and question.flagged for question in stored)
    assert any(question.id != "q_retained" for question in stored)


def test_session_snapshot_preserves_section_links_after_note_edit(client: TestClient) -> None:
    course_id = client.post("/api/courses", json={"title": "Rate Limiter"}).json()["id"]
    db = client.app.state.db
    topic_id = TopicRepository(db).create_topic(
        course_id, "Rate Limiter", "Summary.", learning_objectives=["Objective A"]
    )
    topic = next(
        item for item in TopicRepository(db).course_topics(course_id) if item.id == topic_id
    )
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Summary.",
            key_points=("Key point one.",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
            sections=(
                NoteSection(
                    heading="Alpha",
                    body="Alpha body.",
                    subtopic="Alpha",
                    id="sec_stable",
                ),
            ),
        )
    )
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_hist",
                course_id=course_id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Which alpha?",
                options=("a", "b", "c", "d"),
                answer="a",
                explanation="Because.",
                difficulty=2,
                source_ref=None,
                section="Alpha",
                section_id="sec_stable",
                objective="Objective A",
                objective_id=topic.learning_objective_ids[0],
            )
        ],
        PROMPT_VERSION,
    )
    created = client.post(f"/api/courses/{course_id}/session", json={"question_ids": ["q_hist"]})
    assert created.status_code == 201
    session_id = created.json()["session_id"]
    snapshot_item = client.get(f"/api/sessions/{session_id}").json()["items"][0]["question"]
    assert snapshot_item["section_id"] == "sec_stable"
    assert snapshot_item["objective_id"] == topic.learning_objective_ids[0]

    submitted = client.post(
        f"/api/sessions/{session_id}/results", json={"answers": {"q_hist": "a"}}
    )
    assert submitted.status_code == 200
    before = client.get(f"/api/sessions/{session_id}/results").json()
    assert before["results"][0]["question"]["section_id"] == "sec_stable"

    # Edit and reorder the live note section heading; the historical attempt keeps its link.
    edited = client.put(
        f"/api/courses/{course_id}/topics/{topic_id}/note",
        json={
            "summary": "Edited summary.",
            "key_points": ["Edited point."],
            "sections": [
                {
                    "id": "sec_stable",
                    "heading": "Renamed Alpha heading",
                    "body": "Alpha body.",
                    "subtopic": "Alpha",
                }
            ],
        },
    )
    assert edited.status_code == 200, edited.text
    after = client.get(f"/api/sessions/{session_id}/results").json()
    assert after == before
    assert after["results"][0]["question"]["section_id"] == "sec_stable"
    assert after["results"][0]["question"]["section"] == "Alpha"
