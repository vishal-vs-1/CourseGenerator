"""Unit tests for Anki, printable HTML, Word, and Obsidian export renderers."""

from __future__ import annotations

import csv
import io
import zipfile

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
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
    assert "@media (prefers-color-scheme: dark)" in html
    assert "color-scheme: light;" in html
    assert "--diagram-surface:" in html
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


def test_export_renderers_include_per_section_subtopic_examples_and_diagram() -> None:
    """Markdown/HTML/DOCX/Obsidian exports keep inline sections for new notes."""
    topic = CourseTopic("t1", "c1", "Closures", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Closures retain bindings.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v2",
        sections=(
            NoteSection(
                heading="Captured bindings",
                body="A closure keeps the binding alive.",
                subtopic="Lexical Scope and Free Variables",
                examples=(NoteExample("Counter", "const next = makeCounter();"),),
                visual_html='<div class="flow">Scope to Closure</div>',
                visual_caption="Closure capture visual",
                diagram={
                    "kind": "flowchart",
                    "mermaid": "flowchart LR\n  A[Scope] --> B[Closure]",
                    "caption": "Closure capture",
                },
            ),
            NoteSection(
                heading="Per-iteration bindings",
                body="let creates a fresh binding each iteration.",
                subtopic="Closures in Loops and Memory Retention",
            ),
        ),
    )
    topics = [topic]
    notes = {"t1": note}
    from course_generator.render.markdown import render_notes

    markdown = render_notes("JavaScript", topics, notes)
    assert "**Subtopic:** Closures in Loops and Memory Retention" in markdown
    assert "#### Example: Counter" in markdown
    assert '<div class="flow">Scope to Closure</div>' in markdown
    assert "_Closure capture visual_" in markdown

    html = render_html("JavaScript", topics, notes)
    assert '<p class="subtopic"><em>Lexical Scope and Free Variables</em></p>' in html
    assert "Closure capture" in html
    assert (
        '<div class="note-visual" id="note-visual-1">'
        '<div class="flow">Scope to Closure</div></div>' in html
    )
    assert "Closure capture visual" in html
    assert "const next = makeCounter();" in html

    docx_data = render_docx("JavaScript", topics, notes)
    with zipfile.ZipFile(io.BytesIO(docx_data)) as archive:
        document = archive.read("word/document.xml").decode("utf-8")
    assert "Subtopic: Lexical Scope and Free Variables" in document
    assert "Example: Counter" in document
    assert "flowchart LR" in document
    assert "Visual: Closure capture visual" in document
    assert "Scope to Closure" in document

    obsidian_data = render_obsidian_zip("JavaScript", topics, notes)
    with zipfile.ZipFile(io.BytesIO(obsidian_data)) as archive:
        page = archive.read("Closures.md").decode("utf-8")
    assert "**Subtopic:** Lexical Scope and Free Variables" in page
    assert "### Example: Counter" in page
    assert "```mermaid" in page
    assert '<div class="flow">Scope to Closure</div>' in page
    assert "_Closure capture visual_" in page


def _block_note() -> tuple[list[CourseTopic], dict[str, Note]]:
    """Fixture with every ordered block type plus a visual-only section."""
    topic = CourseTopic("t1", "c1", "Classes", "Objects.", 0, ())
    note = Note(
        topic_id="t1",
        summary="Classes describe objects.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v3",
        sections=(
            NoteSection(
                heading="Ordered blocks",
                body="Derived legacy body should not duplicate.",
                blocks=(
                    NoteBlock(type="paragraph", text="Use <T> & arrive safely."),
                    NoteBlock(type="code", language="java", code="if (a < b) { run(); }"),
                    NoteBlock(type="output", text="a < b == true"),
                    NoteBlock(
                        type="callout",
                        variant="tip",
                        title="Watch <out>",
                        text="Keep & check <values>.",
                    ),
                    NoteBlock(
                        type="example",
                        title="Pet <shop>",
                        text="Milo & Luna.",
                    ),
                    NoteBlock(
                        type="table",
                        headers=("Name", "Age"),
                        rows=(("Milo", "3"), ("Luna", "2")),
                    ),
                    NoteBlock(
                        type="visual",
                        visual_html=(
                            '<div class="viz">Visual only text</div><style>.viz{color:red}</style>'
                        ),
                        visual_caption="Visual <caption>",
                    ),
                    NoteBlock(
                        type="self_check",
                        question="Why <check>?",
                        answer="Because & so.",
                    ),
                ),
                diagram={
                    "kind": "flowchart",
                    "mermaid": "flowchart LR\n  A --> B",
                    "caption": "Fallback diagram",
                },
            ),
            NoteSection(
                heading="Visual only section",
                body="",
                blocks=(
                    NoteBlock(
                        type="visual",
                        visual_html='<div class="only">Only visual</div>',
                    ),
                ),
            ),
        ),
    )
    return [topic], {"t1": note}


def test_block_renderers_cover_html_docx_obsidian_and_escape_text() -> None:
    """HTML/DOCX/Obsidian render ordered blocks, escape text, and keep visuals."""
    topics, notes = _block_note()

    from course_generator.render.markdown import render_notes

    markdown = render_notes("Java", topics, notes)
    assert "> **Tip: Watch <out>**" in markdown
    assert "**Output:**" in markdown
    assert "Derived legacy body" not in markdown

    html = render_html("Java", topics, notes)
    assert "Use &lt;T&gt; &amp; arrive safely." in html
    assert '<pre><code class="language-java">if (a &lt; b) { run(); }</code></pre>' in html
    assert '<p class="output-label"><strong>Output:</strong></p>' in html
    assert "a &lt; b == true" in html
    assert 'class="callout callout-tip"' in html
    assert "Tip: Watch &lt;out&gt;" in html
    assert "Keep &amp; check &lt;values&gt;." in html
    assert "Pet &lt;shop&gt;" in html
    assert "<table>" in html and "<th>Name</th>" in html and "<td>Milo</td>" in html
    assert (
        '<div class="note-visual" id="note-visual-1">'
        '<div class="viz">Visual only text</div>' in html
    )
    assert "#note-visual-1 .viz" in html
    assert "Visual &lt;caption&gt;" in html
    assert "<details" in html
    assert "Why &lt;check&gt;?" in html
    assert "Because &amp; so." in html
    assert "flowchart LR" in html
    assert "Derived legacy body" not in html

    docx_data = render_docx("Java", topics, notes)
    with zipfile.ZipFile(io.BytesIO(docx_data)) as archive:
        document = archive.read("word/document.xml").decode("utf-8")
    assert "Use &lt;T&gt; &amp; arrive safely." in document
    assert "if (a &lt; b) { run(); }" in document
    assert "Output" in document
    assert "a &lt; b == true" in document
    assert "Tip: Watch &lt;out&gt;" in document
    assert "Pet &lt;shop&gt;" in document
    assert "Name | Age" in document
    assert "Milo | 3" in document
    assert "Visual only text" in document
    assert "Visual: Visual &lt;caption&gt;" in document
    assert "Why &lt;check&gt;?" in document
    assert "Answer: Because &amp; so." in document
    assert "flowchart LR" in document
    assert "<w:tbl" not in document
    assert "&lt;div class=" not in document

    obsidian_data = render_obsidian_zip("Java", topics, notes)
    with zipfile.ZipFile(io.BytesIO(obsidian_data)) as archive:
        page = archive.read("Classes.md").decode("utf-8")
    assert "> **Tip: Watch <out>**" in page
    assert "| Name | Age |" in page
    assert "| --- | --- |" in page
    assert "| Milo | 3 |" in page
    assert "### Example: Pet <shop>" in page
    assert '<div class="viz">Visual only text</div>' in page
    assert "_Visual <caption>_" in page
    assert "<details>" in page
    assert "flowchart LR" in page
    assert "Derived legacy body" not in page


def test_html_export_themes_scopes_and_normalizes_stored_visuals() -> None:
    """Stored visuals get dark/print themes, scoped selectors, and safe fixes."""
    topic = CourseTopic("t1", "c1", "Diagrams", "", 0, ())
    note = Note(
        topic_id="t1",
        summary="Visuals stay readable in every mode.",
        key_points=(),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="v3",
        sections=(
            NoteSection(
                heading="Diagrams",
                body="",
                blocks=(
                    NoteBlock(
                        type="visual",
                        visual_html=(
                            "<style>.box{background:#fee2e2}"
                            ".shared{background:var(--accent,#2563eb);"
                            "color:var(--accent-ink,#fff)}</style>"
                            "<div class='box'><span class='shared'>K0 \\u2192 S1</span></div>"
                        ),
                        visual_caption="K0 \\u2192 S1 and K1 \\u2192 S2",
                    ),
                    NoteBlock(
                        type="visual",
                        visual_html=(
                            "<style>.box{background:#dbeafe}</style>"
                            "<div class='box'>Second box</div>"
                        ),
                        visual_caption="Second box",
                    ),
                    NoteBlock(
                        type="visual",
                        visual_html="<script>alert(1)</script>",
                        visual_caption="Unsafe visual caption",
                    ),
                    NoteBlock(type="code", language="python", code="arrow = '\\u2192'"),
                ),
            ),
        ),
    )
    html = render_html("Themes", [topic], {"t1": note})

    assert "@media (prefers-color-scheme: dark)" in html
    assert "--diagram-warning-surface:" in html
    assert "#note-visual-1 .box" in html
    assert "#note-visual-2 .box" in html
    assert "var(--diagram-failure-surface)" in html
    assert "var(--diagram-emphasis-surface)" in html
    assert "var(--diagram-accent-ink)" in html
    assert "K0 → S1 and K1 → S2" in html
    assert "K0 \\u2192 S1" not in html.split("<code", 1)[0]
    assert "arrow = &#x27;\\u2192&#x27;" in html
    assert "<script" not in html
    assert "Visual unavailable." in html
    assert "Unsafe visual caption" in html


def test_anki_block_cards_use_plain_block_text_and_skip_visual_only_cards() -> None:
    """Anki note cards include readable block text, not HTML or empty backs."""
    topics, notes = _block_note()
    questions: list[Question] = []

    rendered = render_anki("Java", topics, notes, questions)
    rows = list(csv.reader(io.StringIO(rendered)))

    cards = {row[0]: row[1] for row in rows}
    assert "Classes: Ordered blocks" in cards
    back = cards["Classes: Ordered blocks"]
    assert "Use &lt;T&gt; &amp; arrive safely." in back
    assert "Keep &amp; check &lt;values&gt;." in back
    assert "Milo" in back and "Luna" in back
    assert "Why &lt;check&gt;?" in back and "Because &amp; so." in back
    assert "Visual &lt;caption&gt;" in back
    assert "&lt;div" not in back and "<div" not in back
    assert "Classes: Visual only section" not in cards
