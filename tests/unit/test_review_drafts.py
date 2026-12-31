"""Unit tests for the unpublished review-draft repository.

Covers complete Note/Question field round-trips (sections, blocks, diagrams,
feedback, provenance, manual markers), upsert timestamp semantics, per-course
listing, deletion, and foreign-key cascade when a topic disappears.
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SourceKind,
)
from course_generator.domain.models import (
    Note,
    NoteBlock,
    NoteExample,
    NoteSection,
    Question,
    SourceCitation,
)
from course_generator.storage.db import Database
from course_generator.storage.repos.courses import CourseRepository
from course_generator.storage.repos.review_drafts import (
    ReviewDraft,
    ReviewDraftRepository,
)
from course_generator.storage.repos.topics import TopicRepository


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway SQLite database with the review-drafts migration applied."""
    database = Database(tmp_path / "review_drafts.db")
    yield database
    database.close()


def _rich_note(topic_id: str) -> Note:
    """Note exercising every persisted section/block/diagram/example field."""
    blocks = (
        NoteBlock(
            id="b1",
            type="paragraph",
            text="Ownership moves values between scopes.",
        ),
        NoteBlock(
            id="b2",
            type="callout",
            title="Key idea",
            variant="definition",
            text="Each value has a single owner.",
        ),
        NoteBlock(
            id="b3",
            type="code",
            language="rust",
            code='let s = String::from("hi");',
        ),
        NoteBlock(
            id="b4",
            type="table",
            title="Sizes",
            headers=("Type", "Bytes"),
            rows=(("u32", "4"), ("u64", "8")),
        ),
        NoteBlock(
            id="b5",
            type="visual",
            visual_caption="Flow",
            visual_html="<div class='diagram'>flow</div>",
            diagram={"version": 1, "kind": "flow", "nodes": [{"id": "n1"}]},
        ),
        NoteBlock(
            id="b6",
            type="self_check",
            question="Who frees the value?",
            answer="The owner when it goes out of scope.",
        ),
    )
    return Note(
        topic_id=topic_id,
        summary="Ownership and borrowing keep Rust programs memory safe.",
        key_points=("Ownership prevents double frees.", "Borrowing shares access."),
        diagram={"mermaid": "graph TD; A-->B"},
        gaps={"src_a": ["Mention of NLL"], "src_b": []},
        timestamps=(
            {"source_id": "src_a", "ts": "0:15", "label": "Intro"},
            {"source_id": "src_b", "ts": "1:02:03", "label": "Borrowing"},
        ),
        prompt_version="2026-12-30.1",
        sections=(
            NoteSection(
                id="sec_01",
                heading="Ownership basics",
                body="Fallback legacy body.",
                subtopic="Ownership moves values between scopes.",
                examples=(NoteExample(title="Swap", body="std::mem::swap(&mut a, &mut b);"),),
                diagram={"mermaid": "sequenceDiagram\nA->>B: move"},
                visual_html="<svg></svg>",
                visual_caption="Ownership transfer",
                blocks=blocks,
            ),
        ),
        examples=(NoteExample(title="Scope", body="A block owns its locals."),),
        edited_at="2026-12-30T01:02:03.000004+00:00",
    )


def _rich_questions(course_id: str, topic_id: str) -> tuple[Question, ...]:
    """Questions exercising every persisted Question field."""
    mcq = Question(
        id="q_mcq",
        course_id=course_id,
        topic_id=topic_id,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Which value owns the heap buffer?",
        options=("The String binding", "Every copy", "The borrow", "The compiler"),
        answer="The String binding",
        explanation="A String binding owns its heap buffer.",
        difficulty=3,
        source_ref=SourceCitation(
            source_id="src_a",
            kind=SourceKind.PDF,
            page=12,
            excerpt="Ownership page excerpt",
        ),
        flagged=True,
        edited_at="2026-12-30T02:00:00.000000+00:00",
        category="understanding",
        objective="Explain ownership",
        section="Ownership basics",
        section_id="sec_01",
        objective_id="obj_01",
        option_feedback={
            "The String binding": "Correct: it owns the buffer.",
            "Every copy": "Copies do not own the original buffer.",
        },
    )
    short = Question(
        id="q_short",
        course_id=course_id,
        topic_id=topic_id,
        origin=QuestionOrigin.EXTENSION,
        type=QuestionType.SHORT,
        prompt="Define borrowing.",
        options=(),
        answer="Sharing access without transferring ownership.",
        explanation="Borrowing temporarily shares a value.",
        difficulty=2,
        source_ref=None,
        accepted_answers=("Sharing access", "Temporary shared reference"),
        grading="rubric",
        rubric=("Mentions shared access", "Mentions no ownership transfer"),
        category="recall",
        objective="Define borrowing",
        section="Borrowing",
        section_id="sec_02",
        objective_id="obj_02",
    )
    return (mcq, short)


def test_review_draft_round_trips_full_note_and_questions(db: Database) -> None:
    """Every Note/Question/section/block/review field survives save/get."""
    course = CourseRepository(db).create("Ownership")
    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "Summary.")
    repo = ReviewDraftRepository(db)
    note = _rich_note(topic_id)
    questions = _rich_questions(course.id, topic_id)
    review = {
        "mode": "standard",
        "status": "blocked",
        "issues": [
            {
                "issue_id": "issue_01",
                "category": "calculation_error",
                "severity": "critical",
                "targets": [{"type": "block", "section_id": "sec_01", "id": "b1"}],
                "problem": "Wrong number.",
            }
        ],
    }

    repo.save(topic_id, course.id, note, questions, review)
    draft = repo.get(topic_id)

    assert draft is not None
    assert isinstance(draft, ReviewDraft)
    assert draft.topic_id == topic_id
    assert draft.course_id == course.id
    assert draft.note == note
    assert draft.questions == questions
    assert draft.review == review
    assert draft.created_at == draft.updated_at
    # Spot-check nested structures that a lossy codec would drop.
    assert draft.note.sections[0].blocks[4].diagram == note.sections[0].blocks[4].diagram
    assert draft.note.sections[0].blocks[3].rows == (("u32", "4"), ("u64", "8"))
    assert draft.note.sections[0].examples == note.sections[0].examples
    assert draft.note.timestamps == note.timestamps
    assert draft.note.edited_at == note.edited_at
    assert draft.questions[0].option_feedback == questions[0].option_feedback
    assert draft.questions[0].source_ref == questions[0].source_ref
    assert draft.questions[0].flagged is True
    assert draft.questions[0].edited_at == questions[0].edited_at
    assert draft.questions[1].accepted_answers == questions[1].accepted_answers
    assert draft.questions[1].grading == "rubric"
    assert draft.questions[1].rubric == questions[1].rubric


def test_review_draft_upsert_preserves_created_at_and_replaces_content(db: Database) -> None:
    """Saving the same topic twice updates fields but keeps created_at."""
    course = CourseRepository(db).create("Ownership")
    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "Summary.")
    repo = ReviewDraftRepository(db)
    note = _rich_note(topic_id)
    questions = _rich_questions(course.id, topic_id)

    repo.save(topic_id, course.id, note, questions, {"status": "blocked"})
    first = repo.get(topic_id)
    assert first is not None
    time.sleep(0.01)
    updated_note = Note(
        topic_id=note.topic_id,
        summary="Updated summary for the unpublished draft.",
        key_points=note.key_points,
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version=note.prompt_version,
        sections=note.sections,
        examples=(),
        edited_at=None,
    )
    repo.save(topic_id, course.id, updated_note, (), {"status": "error", "error": "boom"})
    second = repo.get(topic_id)

    assert second is not None
    assert second.created_at == first.created_at
    assert second.updated_at > first.updated_at
    assert second.note == updated_note
    assert second.questions == ()
    assert second.review == {"status": "error", "error": "boom"}


def test_review_draft_list_for_course_and_delete(db: Database) -> None:
    """Listing is scoped to one course; delete reports whether a row existed."""
    courses = CourseRepository(db)
    topics = TopicRepository(db)
    repo = ReviewDraftRepository(db)
    course = courses.create("Course A")
    other = courses.create("Course B")
    topic_a = topics.create_topic(course.id, "A", "Summary.")
    topic_a2 = topics.create_topic(course.id, "A2", "Summary.")
    topic_b = topics.create_topic(other.id, "B", "Summary.")
    note_a = _rich_note(topic_a)
    note_a2 = _rich_note(topic_a2)
    note_b = _rich_note(topic_b)

    repo.save(topic_a, course.id, note_a, (), None)
    time.sleep(0.01)
    repo.save(topic_a2, course.id, note_a2, (), {"status": "blocked"})
    repo.save(topic_b, other.id, note_b, (), None)

    listed = repo.list_for_course(course.id)
    assert [draft.topic_id for draft in listed] == [topic_a2, topic_a]
    assert listed[1].review is None

    assert repo.delete(topic_a) is True
    assert repo.delete(topic_a) is False
    assert repo.get(topic_a) is None
    assert [draft.topic_id for draft in repo.list_for_course(course.id)] == [topic_a2]


def test_review_draft_cascades_when_topic_is_deleted(db: Database) -> None:
    """Deleting a topic removes its draft through the foreign-key cascade."""
    course = CourseRepository(db).create("Course A")
    topic_id = TopicRepository(db).create_topic(course.id, "Topic", "Summary.")
    repo = ReviewDraftRepository(db)
    repo.save(topic_id, course.id, _rich_note(topic_id), (), {"status": "blocked"})
    assert repo.get(topic_id) is not None

    db.execute("DELETE FROM topics WHERE id = ?", (topic_id,))

    assert repo.get(topic_id) is None
