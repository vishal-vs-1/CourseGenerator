"""Integration tests for audio, text/Markdown, and web-article processors."""

from __future__ import annotations

from pathlib import Path

import pytest

from course_generator.courses.build import CourseBuilder
from course_generator.domain.enums import JobState, SegmentKind, SourceKind
from course_generator.domain.errors import PermanentError
from course_generator.domain.models import Locator, Segment
from course_generator.pipeline.article_processing import ArticleProcessor
from course_generator.pipeline.audio_processing import AudioProcessor
from course_generator.pipeline.text_processing import TextProcessor, split_text_chunks
from course_generator.pipeline.worker import Worker
from course_generator.sources.web_article import WebArticle
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "sources.db")
    yield database
    database.close()


def _drain(worker: Worker) -> None:
    for _ in range(8):
        if not worker.run_once():
            return


def test_audio_upload_transcribes_into_transcript_segments(tmp_path: Path, db: Database) -> None:
    """Uploaded audio runs through the transcriber and stores transcript cues."""
    course = CourseRepository(db).create("Audio course")
    audio = tmp_path / "lecture.mp3"
    audio.write_bytes(b"fake audio")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.AUDIO, "Lecture", str(audio))
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    calls: list[Path] = []

    class FakeTranscriber:
        def transcribe(self, media_path: Path) -> list[tuple[float, float, str]]:
            calls.append(media_path)
            return [(0.0, 2.5, "Hello audio world."), (2.5, 5.0, "Second sentence.")]

    processor = AudioProcessor(sources, SegmentRepository(db), FakeTranscriber())
    _drain(Worker(jobs, processor))

    segments = SegmentRepository(db).list(source.id)
    assert calls == [audio]
    assert [segment.kind for segment in segments] == [
        SegmentKind.TRANSCRIPT,
        SegmentKind.TRANSCRIPT,
    ]
    assert segments[0].text == "Hello audio world."
    assert segments[0].locator.start_s == 0.0
    row = db.query_one("SELECT state FROM jobs WHERE source_id = ?", (source.id,))
    assert row["state"] == JobState.TOPICS_DONE.value


def test_audio_without_transcriber_fails_permanently(tmp_path: Path, db: Database) -> None:
    """Missing ASR configuration parks the audio job dead with a clear error."""
    course = CourseRepository(db).create("Audio course")
    audio = tmp_path / "lecture.mp3"
    audio.write_bytes(b"fake")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.AUDIO, "Lecture", str(audio))
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    _drain(Worker(jobs, AudioProcessor(sources, SegmentRepository(db))))
    row = db.query_one(
        "SELECT state, error FROM jobs WHERE source_id = ? ORDER BY rowid DESC LIMIT 1",
        (source.id,),
    )
    assert row["state"] == JobState.DEAD.value
    assert "transcriber" in row["error"]


def test_text_upload_splits_markdown_headings_and_paragraphs(tmp_path: Path, db: Database) -> None:
    """Markdown/text uploads become TEXT segments with section locators."""
    course = CourseRepository(db).create("Text course")
    notes = tmp_path / "notes.md"
    notes.write_text(
        "# Intro\n\nFirst paragraph.\n\n## Details\n\nSecond paragraph.\n\nThird paragraph.",
        encoding="utf-8",
    )
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.TEXT_FILE, "notes.md", str(notes))
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    _drain(Worker(jobs, TextProcessor(sources, SegmentRepository(db))))

    segments = SegmentRepository(db).list(source.id)
    assert len(segments) == 2
    assert all(segment.kind is SegmentKind.TEXT for segment in segments)
    assert segments[0].text.startswith("# Intro")
    assert "First paragraph." in segments[0].text
    assert segments[1].text.startswith("## Details")
    assert [segment.locator.page_start for segment in segments] == [1, 2]


def test_split_text_chunks_handles_long_blocks_and_empty_text() -> None:
    """Chunk splitting respects max_chars and drops empty input."""
    assert split_text_chunks("   ") == []
    chunks = split_text_chunks("a" * 25, max_chars=10)
    assert chunks == ["a" * 10, "a" * 10, "a" * 5]


def test_web_article_processor_fetches_and_stores_text_segments(db: Database) -> None:
    """Article fetcher output becomes TEXT segments and is idempotent on retry."""
    course = CourseRepository(db).create("Article course")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.WEB_ARTICLE, "Example", "https://example.com/post")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    fetched: list[str] = []

    def fake_fetcher(url: str) -> WebArticle:
        fetched.append(url)
        return WebArticle(
            url=url,
            title="Example Post",
            text="Paragraph one.\n\nParagraph two.\n\nParagraph three.",
        )

    processor = ArticleProcessor(sources, SegmentRepository(db), fake_fetcher, max_chars=40)
    _drain(Worker(jobs, processor))

    segments = SegmentRepository(db).list(source.id)
    assert fetched == ["https://example.com/post"]
    assert segments
    assert all(segment.kind is SegmentKind.TEXT for segment in segments)
    assert "Paragraph one." in segments[0].text
    row = db.query_one("SELECT state FROM jobs WHERE source_id = ?", (source.id,))
    assert row["state"] == JobState.TOPICS_DONE.value


def test_web_article_processor_propagates_fetch_errors(db: Database) -> None:
    """Permanent fetch failures park the article job dead."""
    course = CourseRepository(db).create("Article course")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.WEB_ARTICLE, "Blocked", "http://127.0.0.1/x")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    def failing_fetcher(url: str) -> WebArticle:
        raise PermanentError("refusing to fetch private/local address")

    _drain(Worker(jobs, ArticleProcessor(sources, SegmentRepository(db), failing_fetcher)))
    row = db.query_one(
        "SELECT state, error FROM jobs WHERE source_id = ? ORDER BY rowid DESC LIMIT 1",
        (source.id,),
    )
    assert row["state"] == JobState.DEAD.value
    assert "private/local" in row["error"]


def test_text_and_web_article_segments_build_course_content(db: Database) -> None:
    """TEXT segments from uploaded text/web articles feed extraction, notes, and quiz."""
    course = CourseRepository(db).create("Text course")
    sources = SourceRepository(db)
    segments = SegmentRepository(db)
    samples = [
        (
            SourceKind.TEXT_FILE,
            "Markdown notes",
            "Ownership gives every value exactly one responsible binding at a time. "
            "Borrowing allows many shared references or one mutable reference safely. "
            "Lifetimes guarantee references never outlive the values they point to.",
        ),
        (
            SourceKind.WEB_ARTICLE,
            "Web article",
            "Hash maps store key value pairs and provide average constant time lookup. "
            "Open addressing resolves collisions by probing alternative slots in the table. "
            "Load factor thresholds trigger resizing to keep probe chains short.",
        ),
    ]
    for index, (kind, title, text) in enumerate(samples, start=1):
        source = sources.add(course.id, kind, title, f"location:{index}")
        segments.add_many(
            source.id,
            [
                Segment(
                    id=f"seg_text_{index}",
                    source_id=source.id,
                    kind=SegmentKind.TEXT,
                    text=text,
                    locator=Locator(page_start=1, page_end=1),
                )
            ],
        )

    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        StubLLM(),
        segments=segments,
        sources=sources,
        courses=CourseRepository(db),
    )
    report = builder.build(course.id)
    assert report.topics >= 2
    topics = TopicRepository(db).course_topics(course.id)
    covered = {sid for topic in topics for sid in topic.source_ids}
    assert {source.id for source in sources.list(course.id)} <= covered
    notes = NotesRepository(db).list_for_course(course.id)
    assert notes and all(note.summary for note in notes.values())
    assert QuestionRepository(db).list_for_course(course.id)
    # Source citations for TEXT segments use the section/page locator, not 0:00.
    refs = [ref for topic in topics for sub in topic.subtopics for ref in sub.refs]
    assert refs and all(ref.page is not None for ref in refs if ref.source_id in covered)
