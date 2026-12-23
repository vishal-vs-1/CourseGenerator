"""Unit tests for Anki, printable HTML, Word, and Obsidian export renderers."""

from __future__ import annotations

import csv
import io
import zipfile

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteExample,
    NoteSection,
    Question,
)
from course_generator.render.anki import render_anki, render_anki_tsv
from course_generator.render.docx import render_docx
from course_generator.render.html import render_html
from course_generator.render.obsidian import render_obsidian_zip


def _fixtures() -> tuple[list[CourseTopic], dict[str, Note], list[Question]]:
    topics = [
        CourseTopic("t1", "c1", "Ownership & Moves", "Memory safety.", 0, ()),
        CourseTopic("t2", "c1", "Borrowing/Checks?", "References.", 1, ()),
    ]
    notes = {
        "t1": Note(
            topic_id="t1",
            summary="Ownership prevents double frees.",
            key_points=("Moves transfer ownership.", "Drop frees once."),
            diagram={
                "kind": "flowchart",
                "mermaid": "flowchart LR\n  A --> B",
                "caption": "Move",
            },
            gaps={},
            timestamps=(),
            prompt_version="v1",
            sections=(NoteSection("How it works", "One owner at a time."),),
            examples=(NoteExample("Move", "let b = a;"),),
        ),
        "t2": Note(
            topic_id="t2",
            summary="Borrowing avoids copies.",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="v1",
        ),
    }
    questions = [
        Question(
            id="q1",
            course_id="c1",
            topic_id="t1",
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="Which type owns a value? <String>",
            options=("String", "&str"),
            answer="String",
            explanation="String owns; &str borrows.",
            difficulty=1,
            source_ref=None,
        )
    ]
    return topics, notes, questions


def test_anki_export_includes_questions_and_flashcards_with_tags() -> None:
    """Anki export writes front/back/tags rows in CSV and TSV forms."""
    topics, notes, questions = _fixtures()
    csv_text = render_anki("Rust <Basics>", topics, notes, questions)
    rows = list(csv.reader(io.StringIO(csv_text)))
    assert rows[0][0] == "Which type owns a value? &lt;String&gt;"
    assert "String owns; &amp;str borrows." in rows[0][1]
    assert rows[0][2] == "rust_basics ownership_moves video"
    assert rows[1][0] == "Ownership & Moves — key point 1"
    assert "flashcard" in rows[1][2]
    assert all("Borrowing" not in row[0] or "key point" not in row[0] for row in rows)
    tsv_text = render_anki_tsv("Rust", topics, notes, questions)
    tsv_rows = list(csv.reader(io.StringIO(tsv_text), delimiter="\t"))
    assert tsv_rows[0][0].startswith("Which type owns")


def test_printable_html_is_escaped_self_contained_and_print_styled() -> None:
    """HTML export escapes content, includes print CSS, and renders notes."""
    topics, notes, questions = _fixtures()
    html = render_html("Rust <Guide>", topics, notes, questions)
    assert html.startswith("<!doctype html>")
    assert "@media print" in html
    assert "Rust &lt;Guide&gt;" in html
    assert "Ownership &amp; Moves" in html
    assert "flowchart LR" in html
    assert "Which type owns a value? &lt;String&gt;" in html
    assert "<script" not in html


def test_docx_export_is_valid_ooxml_zip_with_escaped_text() -> None:
    """Word export produces a readable OOXML package."""
    topics, notes, _questions = _fixtures()
    data = render_docx("Rust & <Safety>", topics, notes)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = set(archive.namelist())
        assert {
            "[Content_Types].xml",
            "_rels/.rels",
            "word/document.xml",
            "word/styles.xml",
        } <= names
        document = archive.read("word/document.xml").decode("utf-8")
        assert "Rust &amp; &lt;Safety&gt;" in document
        assert "Ownership &amp; Moves" in document
        assert "Moves transfer ownership." in document
        assert "<w:tbl" not in document


def test_obsidian_zip_contains_frontmatter_wikilinks_and_sanitized_names() -> None:
    """Obsidian export writes one safe Markdown file per topic + index."""
    topics, notes, _questions = _fixtures()
    data = render_obsidian_zip("Rust", topics, notes)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = set(archive.namelist())
        assert "Index.md" in names
        assert "Ownership & Moves.md" in names
        assert "Borrowing Checks.md" in names  # invalid filename chars replaced
        index = archive.read("Index.md").decode("utf-8")
        assert "[[Ownership & Moves]]" in index
        first = archive.read("Ownership & Moves.md").decode("utf-8")
        assert first.startswith("---\n")
        assert 'title: "Ownership & Moves"' in first
        assert "```mermaid" in first
        assert "[[Borrowing Checks]]" in first
        assert "## Related topics" in first
