"""Unit tests for deterministic flashcards and coverage matrix assembly."""

from __future__ import annotations

from course_generator.courses.coverage import build_coverage
from course_generator.domain.enums import (
    QuestionOrigin,
    QuestionType,
    SourceKind,
)
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteSection,
    Question,
    Source,
    SourceCitation,
    Subtopic,
)
from course_generator.quiz.flashcards import build_flashcards


def _source(sid: str, title: str) -> Source:
    return Source(
        id=sid,
        course_id="c1",
        kind=SourceKind.PDF,
        title=title,
        location=f"upload:{sid}",
        page_count=1,
    )


def test_flashcards_derive_from_notes_and_questions_without_duplicates() -> None:
    """Deck assembly uses key points, sections, and questions deterministically."""
    topic = CourseTopic(
        "t1",
        "c1",
        "Ownership",
        "Memory safety.",
        0,
        (Subtopic("Moves transfer ownership.", ("s1",), ()),),
    )
    note = Note(
        topic_id="t1",
        summary="Ownership prevents double frees.",
        key_points=("Moves transfer ownership.",),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v1",
        sections=(NoteSection("How it works", "One owner at a time."),),
    )
    question = Question(
        id="q1",
        course_id="c1",
        topic_id="t1",
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="Which type owns a value?",
        options=("String", "&str"),
        answer="String",
        explanation="String owns.",
        difficulty=1,
        source_ref=None,
    )

    cards = build_flashcards([topic], {"t1": note}, [question])
    assert [card.source for card in cards] == ["note", "note", "question"]
    assert cards[0].front == "Ownership — key point 1"
    assert cards[1].front == "Ownership: How it works"
    assert cards[2].back == "String\n\nString owns."
    assert len({card.id for card in cards}) == 3


def test_coverage_matrix_reports_single_source_and_gaps() -> None:
    """Coverage rows expose covered/missing sources and gaps per source."""
    sources = [_source("s1", "Book A"), _source("s2", "Book B")]
    topic = CourseTopic(
        "t1",
        "c1",
        "Ownership",
        "Memory safety.",
        0,
        (
            Subtopic(
                "Moves transfer ownership.",
                ("s1",),
                (SourceCitation("s1", SourceKind.PDF, page=1),),
            ),
            Subtopic("Borrowing checks references.", ("s1", "s2"), ()),
            Subtopic("Lifetimes tie references.", ("s2",), ()),
        ),
    )
    coverage = build_coverage([topic], sources)
    assert [column["title"] for column in coverage["sources"]] == ["Book A", "Book B"]
    subtopics = coverage["topics"][0]["subtopics"]
    assert subtopics[0]["covered_by"] == ["s1"]
    assert subtopics[0]["missing"] == ["s2"]
    assert coverage["gaps_by_source"] == {
        "s1": ["Lifetimes tie references."],
        "s2": ["Moves transfer ownership."],
    }
    assert [
        (item["subtopic"], item["source_id"]) for item in coverage["single_source_subtopics"]
    ] == [
        ("Moves transfer ownership.", "s1"),
        ("Lifetimes tie references.", "s2"),
    ]
