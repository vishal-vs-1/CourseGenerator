"""Integration test for course assembly: extract, merge, notes, and quiz."""

import json
import re
import threading
import time
from pathlib import Path

import pytest

from course_generator.courses.build import CourseBuilder
from course_generator.courses.extraction import LessonExtractor
from course_generator.courses.merger import (
    ExtractedSubtopic,
    ExtractedTopic,
    merge_extracted_topics,
)
from course_generator.domain.enums import QuestionOrigin, QuestionType, SegmentKind, SourceKind
from course_generator.domain.models import (
    Locator,
    Note,
    Question,
    Segment,
    SourceCitation,
    Subtopic,
)
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import (
    ContentSubtopicSchema,
    ContentTopicSchema,
    ContentTopicsSchema,
    SameTopicSchema,
    TopicMatchItemSchema,
    TopicMatchSchema,
)
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SessionRepository,
    SourceRepository,
    TopicRepository,
)
from tests.support.stub_llm import StubLLM

VIDEO_SUMMARY = (
    "Ownership moves values between scopes and prevents double frees."
    " Borrowing shares values without copying the underlying data."
)

BOOK_SUMMARY = (
    "Ownership prevents leaks by dropping values exactly once."
    " Borrowing avoids copies while the compiler tracks reference lifetimes."
)


def _video_claims() -> list[str]:
    """Deterministic video-lesson subtopics."""
    return [
        "Ownership moves values between scopes and prevents double frees.",
        "Borrowing shares values without copying the underlying data.",
    ]


def _book_claims() -> list[str]:
    """Deterministic book-lesson subtopics (different points, same subject)."""
    return [
        "Ownership prevents leaks by dropping values exactly once.",
        "Borrowing avoids copies while the compiler tracks lifetimes.",
    ]


class BuildLLM(StubLLM):
    """Deterministic heuristics; each lesson yields one whole-content topic.

    Subtopics differ per lesson (video vs book sentences) so the fused
    topic has real coverage gaps, like lessons emphasizing different points
    of the same subject. The batched prompt is answered per numbered
    lesson, echoing its number in ``source``.
    """

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            from tests.support.stub_llm import _section

            messages = kwargs.get("messages", [])
            text = "\n".join(message.content for message in messages if hasattr(message, "content"))
            lessons = _section(text, "LESSONS")
            if lessons:
                bodies = re.split(r"(?m)^(\d+)\.\s+", lessons)
                topics = []
                for index in range(1, len(bodies), 2):
                    body = bodies[index + 1] if index + 1 < len(bodies) else ""
                    claims = _book_claims() if "leaks" in body else _video_claims()
                    topics.append(
                        ContentTopicSchema(
                            title="Ownership and borrowing",
                            summary=VIDEO_SUMMARY,
                            subtopics=[ContentSubtopicSchema(text=claim) for claim in claims],
                            source=int(bodies[index]),
                        )
                    )
                return ContentTopicsSchema(topics=topics)
            claims = _book_claims() if "leaks" in text else _video_claims()
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Ownership and borrowing",
                        summary=VIDEO_SUMMARY,
                        subtopics=[ContentSubtopicSchema(text=claim) for claim in claims],
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


class BookLLM(BuildLLM):
    """Two deterministic whole-content topics (one per subject)."""

    def complete(self, **kwargs: object) -> object:
        schema = kwargs.get("schema")
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Ownership",
                        summary="Ownership across the opening pages.",
                        subtopics=[ContentSubtopicSchema(text="Ownership prevents leaks.")],
                    ),
                    ContentTopicSchema(
                        title="Borrowing",
                        summary="Borrowing rules in the later pages.",
                        subtopics=[ContentSubtopicSchema(text="Borrowing avoids copies.")],
                    ),
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def add_source(db: Database, course_id: str, kind: SourceKind, title: str) -> str:
    """Register a source with transcript/page segments; returns its id."""
    source = SourceRepository(db).add(course_id, kind, title, f"location:{title}")
    if kind is SourceKind.PDF:
        segments = [
            Segment(
                id=f"seg_{title}_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=BOOK_SUMMARY,
                locator=Locator(page_start=page, page_end=page),
            )
            for page in range(1, 5)
        ]
    else:
        segments = [
            Segment(
                id=f"seg_{title}_a",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text="Ownership moves values between scopes and prevents double frees.",
                locator=Locator(start_s=0.0, end_s=30.0),
            ),
            Segment(
                id=f"seg_{title}_b",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text="Borrowing shares values without copying the underlying data.",
                locator=Locator(start_s=30.0, end_s=60.0),
            ),
        ]
    SegmentRepository(db).add_many(source.id, segments)
    return source.id


def make_builder(db: Database, llm: StubLLM) -> CourseBuilder:
    """Builder wired with segments + sources (extraction marking)."""
    return CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
    )


def test_build_stores_each_source_topic_and_generates_notes_and_quiz(
    db: Database,
) -> None:
    course = CourseRepository(db).create("Rust")
    video_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    book_id = add_source(db, course.id, SourceKind.PDF, "Book")

    report = make_builder(db, BuildLLM()).build(course.id)

    # Both sources extracted the same topic title, so batch 1 merges them into
    # one topic with the video and book subtopics/coverage combined.
    assert report.topics == 1
    topics = TopicRepository(db).course_topics(course.id)
    assert len(topics) == 1
    assert topics[0].title == "Ownership and borrowing"
    covered = {sid for sub in topics[0].subtopics for sid in sub.covered_by}
    assert covered == {video_id, book_id}
    assert NotesRepository(db).list_for_course(course.id)
    assert QuestionRepository(db).list_for_course(course.id)


def test_pdf_topics_are_extracted_by_the_model(db: Database) -> None:
    """Books get page-range topics from numbered content, never TOC titles."""
    course = CourseRepository(db).create("Rust book")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=f"page {page} ownership and borrowing words",
                locator=Locator(page_start=page, page_end=page),
            )
            for page in range(1, 5)
        ],
    )
    builder = make_builder(db, BookLLM())

    report = builder.build(course.id)

    titles = {topic.title for topic in TopicRepository(db).course_topics(course.id)}
    assert titles == {"Ownership", "Borrowing"}
    assert report.topics >= 1
    assert NotesRepository(db).list_for_course(course.id)


class PdfChunkCountingLLM(BookLLM):
    """Count extraction prompts and returned topics for long-PDF chunk tests."""

    def __init__(self) -> None:
        self.extraction_prompts: list[str] = []

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            messages = kwargs.get("messages", [])
            self.extraction_prompts.append(
                "\n".join(
                    str(getattr(message, "content", ""))
                    for message in messages  # type: ignore[union-attr]
                )
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_long_pdf_is_chunked_into_multiple_extraction_calls(db: Database) -> None:
    """A 60-page PDF becomes 50-page + 10-page chunks and multiple topic calls."""
    course = CourseRepository(db).create("Long book")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Long Book", "long.pdf")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_long_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=(
                    f"page {page} ownership borrowing lifetimes "
                    "algorithms data structures design patterns"
                ),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in range(1, 61)
        ],
    )
    llm = PdfChunkCountingLLM()
    report = make_builder(db, llm).build(course.id)

    assert len(llm.extraction_prompts) == 2
    assert all(len(prompt) < 20_000 for prompt in llm.extraction_prompts)
    first_chunk = next(prompt for prompt in llm.extraction_prompts if "page 1 " in prompt)
    second_chunk = next(prompt for prompt in llm.extraction_prompts if "page 51 " in prompt)
    assert "page 50 " in first_chunk and "page 51 " not in first_chunk
    assert "page 60 " in second_chunk and "page 1 " not in second_chunk
    # Both chunks return the same two titles; they fold into one topic per name.
    topics = TopicRepository(db).course_topics(course.id)
    assert report.topics == 2
    assert [topic.title for topic in topics] == ["Ownership", "Borrowing"]
    assert [sub.text for sub in topics[0].subtopics] == ["Ownership prevents leaks."]
    assert [sub.text for sub in topics[1].subtopics] == ["Borrowing avoids copies."]


def test_topic_excerpts_send_full_pdf_chunk_instead_of_6000_chars(db: Database) -> None:
    """Book notes/quizzes receive the full 50-page chunk, not a 6000-char slice."""
    course = CourseRepository(db).create("Long book")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Long Book", "long.pdf")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_full_{page}",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text=f"Page {page} " + ("ownership borrowing lifetimes patterns " * 20),
                locator=Locator(page_start=page, page_end=page),
            )
            for page in range(1, 61)
        ],
    )
    topics = TopicRepository(db)
    topic_id = topics.create_topic(course.id, "Ownership", "Memory rules.")
    topics.replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership rules",
                covered_by=(source.id,),
                refs=(
                    SourceCitation(
                        source_id=source.id, kind=SourceKind.PDF, page=25, excerpt="page 25"
                    ),
                ),
            )
        ],
    )
    topic = topics.course_topics(course.id)[0]

    text = make_builder(db, BookLLM())._topic_excerpts(topic)[source.id]

    assert len(text) > 20_000  # well over the old _EXCERPT_CHARS=6000 cap
    assert "Page 1 " in text and "Page 50 " in text
    assert "Page 51 " not in text  # only the referenced ~50-page chunk


def test_topic_excerpts_send_all_video_subtitles(db: Database) -> None:
    """Video notes/quizzes receive the complete transcript, not a time window."""
    course = CourseRepository(db).create("Video course")
    source = SourceRepository(db).add(course.id, SourceKind.YOUTUBE_VIDEO, "Lecture", "video")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id=f"seg_vid_{index}",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=f"subtitle marker{index} " + ("ownership borrowing " * 10),
                locator=Locator(start_s=float(index * 300), end_s=float(index * 300 + 30)),
            )
            for index in range(5)
        ],
    )
    topics = TopicRepository(db)
    topic_id = topics.create_topic(course.id, "Ownership", "Memory rules.")
    topics.replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership rules",
                covered_by=(source.id,),
                refs=(
                    SourceCitation(
                        source_id=source.id,
                        kind=SourceKind.YOUTUBE_VIDEO,
                        ts="0:00",
                        excerpt="start",
                    ),
                ),
            )
        ],
    )
    topic = topics.course_topics(course.id)[0]

    text = make_builder(db, BuildLLM())._topic_excerpts(topic)[source.id]

    assert "subtitle marker0" in text and "subtitle marker4" in text
    assert len(text) > 1000


def test_split_content_breaks_single_long_paragraph_and_long_media(db: Database) -> None:
    """Newline-free text and over-cap media are split under the character cap."""
    extractor = LessonExtractor(TopicRepository(db), StubLLM(), segments=SegmentRepository(db))
    words = ["ownership"] * 40
    blocks = extractor._split_content(" ".join(words), max_chars=50)
    assert len(blocks) > 1
    assert all(len(block) <= 50 for block in blocks)
    assert " ".join(blocks).split() == words

    course = CourseRepository(db).create("Long audio")
    source = SourceRepository(db).add(course.id, SourceKind.AUDIO, "Lecture", "lecture.mp3")
    SegmentRepository(db).add_many(
        source.id,
        [
            Segment(
                id="seg_long_audio",
                source_id=source.id,
                kind=SegmentKind.TRANSCRIPT,
                text=" ".join(["transcript"] * 30),
                locator=Locator(start_s=0.0, end_s=60.0),
            )
        ],
    )
    media_blocks, isolate = extractor._source_text_blocks(source.id, max_content_chars=80)
    assert isolate is True
    assert len(media_blocks) > 1
    assert all(len(block) <= 80 for block in media_blocks)


def test_build_is_idempotent_for_questions(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.PDF, "Book")
    builder = make_builder(db, BuildLLM())

    first = builder.build(course.id)
    second = builder.build(course.id)

    assert first.questions > 0
    assert second.questions == 0  # topics already have questions


def test_extension_and_gapfill_questions_are_tagged(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    video_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    book_id = add_source(db, course.id, SourceKind.PDF, "Book")
    # Seed a cross-source topic with per-source gaps; batch-1 direct storage
    # never fuses, so merged topics only exist after a later merge (or seed).
    repo = TopicRepository(db)
    topic_id = repo.create_topic(course.id, "Ownership and borrowing", VIDEO_SUMMARY)
    repo.replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership moves values between scopes.",
                covered_by=(video_id,),
                refs=(),
            ),
            Subtopic(
                text="Borrowing avoids copies while the compiler tracks lifetimes.",
                covered_by=(book_id,),
                refs=(),
            ),
        ],
    )
    SourceRepository(db).mark_topics_extracted(video_id, PROMPT_VERSION)
    SourceRepository(db).mark_topics_extracted(book_id, PROMPT_VERSION)
    builder = make_builder(db, BuildLLM())
    builder.build(course.id)

    extension = builder.extend(course.id, "lifetimes and borrowing rules in Rust ownership", 2)
    gapfill = builder.fill_gaps(course.id, 2)

    origins = {item.origin for item in QuestionRepository(db).list_for_course(course.id)}
    assert extension >= 1
    assert gapfill >= 1
    assert {QuestionOrigin.EXTENSION, QuestionOrigin.GAPFILL} <= origins


class VerdictLLM(StubLLM):
    """Forces the adjudication outcome and counts how often it was asked."""

    def __init__(self, same_topic: bool) -> None:
        self.same_topic = same_topic
        self.judgments = 0

    def complete(self, *, task, prompt_version, messages, schema):
        if schema.__name__ == "SameTopicSchema":
            self.judgments += 1
            return schema.model_validate({"same_topic": self.same_topic})
        return super().complete(
            task=task, prompt_version=prompt_version, messages=messages, schema=schema
        )


def _extracted(
    key: str, title: str, summary: str, source_id: str, excerpt: str = ""
) -> ExtractedTopic:
    """One ephemeral extracted topic for merger-level tests."""
    return ExtractedTopic(
        key=key,
        title=title,
        summary=summary,
        source_id=source_id,
        excerpt=excerpt,
    )


def test_borderline_pair_is_merged_when_the_llm_agrees(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    repo.create_topic(course.id, "Ownership and borrowing", VIDEO_SUMMARY)
    llm = VerdictLLM(same_topic=True)
    extracted = [_extracted("x1", "Ownership and borrowing", BOOK_SUMMARY, "src_book")]

    merge_extracted_topics(repo, llm, course.id, extracted)

    assert llm.judgments == 1
    assert len(repo.course_topics(course.id)) == 1


def test_borderline_pair_is_split_when_the_llm_disagrees(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    repo.create_topic(course.id, "Ownership and borrowing", VIDEO_SUMMARY)
    llm = VerdictLLM(same_topic=False)
    extracted = [_extracted("x1", "Ownership and borrowing", BOOK_SUMMARY, "src_book")]

    merge_extracted_topics(repo, llm, course.id, extracted)

    assert llm.judgments == 1
    assert len(repo.course_topics(course.id)) == 2


class CountingLLM(StubLLM):
    """Counts every model call so repeat-build cost can be asserted."""

    def __init__(self) -> None:
        self.embed_calls = 0
        self.complete_calls = 0

    def embed(self, texts):
        self.embed_calls += 1
        return super().embed(texts)

    def complete(self, *, task, prompt_version, messages, schema):
        self.complete_calls += 1
        if schema is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Ownership and borrowing",
                        summary=VIDEO_SUMMARY,
                        subtopics=[
                            ContentSubtopicSchema(text="Ownership moves values."),
                        ],
                    )
                ]
            )
        return super().complete(
            task=task, prompt_version=prompt_version, messages=messages, schema=schema
        )


def test_repeat_build_makes_no_model_calls(db: Database) -> None:
    """Perf regression guard: rebuilding an unchanged course must be free -
    no embeddings, no merge/notes/quiz completions."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    add_source(db, course.id, SourceKind.PDF, "Book")
    llm = CountingLLM()
    builder = make_builder(db, llm)
    builder.build(course.id)
    assert llm.embed_calls > 0 and llm.complete_calls > 0  # first build works

    llm.embed_calls = 0
    llm.complete_calls = 0
    report = builder.build(course.id)

    assert llm.embed_calls == 0
    assert llm.complete_calls == 0
    assert report.questions == 0


class ExplodingMergeLLM(StubLLM):
    """Fails the merge-regeneration call, after any judging would have happened."""

    def complete(self, *, task, prompt_version, messages, schema):  # type: ignore[override]
        if task == "merge":
            from course_generator.domain.errors import TransientError

            raise TransientError("gateway down")
        return super().complete(
            task=task, prompt_version=prompt_version, messages=messages, schema=schema
        )


def test_failed_merge_writes_no_topics(db: Database) -> None:
    """Plan-then-apply: a regeneration failure leaves prior topics untouched."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    seeded_id = repo.create_topic(course.id, "Ownership", VIDEO_SUMMARY)
    extracted = [
        _extracted("x1", "Ownership and borrowing", VIDEO_SUMMARY, "src_video"),
        _extracted("x2", "Ownership and borrowing", BOOK_SUMMARY, "src_book"),
    ]

    with pytest.raises(Exception, match="gateway down"):
        merge_extracted_topics(repo, ExplodingMergeLLM(), course.id, extracted)

    assert [topic.id for topic in repo.course_topics(course.id)] == [seeded_id]

    touched = merge_extracted_topics(repo, BuildLLM(), course.id, extracted)
    assert touched
    assert repo.course_topics(course.id)


def test_empty_course_creates_topics_without_regeneration_calls(db: Database) -> None:
    """Batch-1 fast path: topics stored directly, zero model calls of any kind."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    llm = CountingLLM()
    extracted = [
        ExtractedTopic(
            key="x1",
            title="Ownership",
            summary="Owning values moves them.",
            source_id="src_a",
            subtopics=(
                ExtractedSubtopic("Ownership moves values.", "src_a"),
                ExtractedSubtopic("Drop runs exactly once.", "src_a"),
            ),
            excerpt="owning values",
        ),
        ExtractedTopic(
            key="x2",
            title="Borrowing",
            summary="Borrowing shares values.",
            source_id="src_b",
            subtopics=(ExtractedSubtopic("Borrowing avoids copies.", "src_b"),),
            excerpt="borrowing values",
        ),
    ]

    touched = merge_extracted_topics(repo, llm, course.id, extracted)

    assert llm.complete_calls == 0 and llm.embed_calls == 0
    topics = repo.course_topics(course.id)
    assert touched == {topic.id for topic in topics}
    assert len(topics) == 2
    by_title = {topic.title: topic for topic in topics}
    assert [sub.text for sub in by_title["Ownership"].subtopics] == [
        "Ownership moves values.",
        "Drop runs exactly once.",
    ]
    assert all(sub.covered_by == ("src_a",) for sub in by_title["Ownership"].subtopics)


def test_empty_course_merges_same_title_topics_and_unions_subtopics(db: Database) -> None:
    """Batch 1 merges exact same-title extracted topics from old + new claims."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    llm = CountingLLM()
    extracted = [
        ExtractedTopic(
            key="x1",
            title="Ownership",
            summary=VIDEO_SUMMARY,
            source_id="src_video",
            subtopics=(ExtractedSubtopic("Ownership moves values.", "src_video"),),
            excerpt="ownership",
        ),
        ExtractedTopic(
            key="x2",
            title=" Ownership ",
            summary=BOOK_SUMMARY,
            source_id="src_book",
            subtopics=(
                ExtractedSubtopic("Drop runs exactly once.", "src_book"),
                ExtractedSubtopic("Ownership moves values.", "src_book"),
            ),
            excerpt="ownership",
        ),
    ]

    touched = merge_extracted_topics(repo, llm, course.id, extracted)

    assert llm.embed_calls == 0
    assert llm.complete_calls >= 1  # duplicate group regenerated through merge prompt
    topics = repo.course_topics(course.id)
    assert len(topics) == 1 and touched == {topics[0].id}
    topic = topics[0]
    assert [sub.text for sub in topic.subtopics] == [
        "Ownership moves values.",
        "Drop runs exactly once.",
    ]
    # Same subtopic name from old + new sources becomes one claim covering both.
    assert topic.subtopics[0].covered_by == ("src_video", "src_book")
    assert topic.subtopics[1].covered_by == ("src_book",)


def test_empty_course_failed_duplicate_merge_writes_nothing(db: Database) -> None:
    """A duplicate-merge model failure on batch 1 leaves the course empty."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    extracted = [
        _extracted("x1", "Ownership", VIDEO_SUMMARY, "src_video"),
        _extracted("x2", "Ownership", BOOK_SUMMARY, "src_book"),
    ]

    with pytest.raises(Exception, match="gateway down"):
        merge_extracted_topics(repo, ExplodingMergeLLM(), course.id, extracted)

    assert repo.course_topics(course.id) == []


def test_fast_path_grounds_claims_when_a_resolver_is_given(db: Database) -> None:
    """Extracted claims keep a real citation; the model is never asked."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    extracted = [
        ExtractedTopic(
            key="x1",
            title="Ownership",
            summary="Owning values moves them.",
            source_id="src_a",
            subtopics=(ExtractedSubtopic("Ownership moves values.", "src_a"),),
            excerpt="owning values",
        )
    ]

    def ground(source_id: str, claim: str) -> SourceCitation:
        return SourceCitation(
            source_id=source_id, kind=SourceKind.YOUTUBE_VIDEO, ts="1:00", excerpt=claim
        )

    touched = merge_extracted_topics(repo, StubLLM(), course.id, extracted, ground_refs=ground)

    (topic,) = repo.course_topics(course.id)
    assert touched == {topic.id}
    (subtopic,) = topic.subtopics
    assert subtopic.text == "Ownership moves values."
    assert subtopic.refs[0].ts == "1:00"


def test_fast_path_keeps_summary_as_claim_without_subtopics(db: Database) -> None:
    """A claim-less extraction still carries evidence; never a hollow topic."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    extracted = [_extracted("x1", "Ownership", "Owning values moves them.", "src_a")]

    merge_extracted_topics(repo, StubLLM(), course.id, extracted)

    (topic,) = repo.course_topics(course.id)
    assert [sub.text for sub in topic.subtopics] == ["Owning values moves them."]


def test_unmatched_topic_stores_directly_without_regeneration(db: Database) -> None:
    """Batch 2+: an unmatched extracted topic is saved verbatim, no merge call.

    Regenerating a brand-new topic can only lose claims (measured live: 5 of
    19 returned empty subtopics), so unmatched topics skip regeneration
    entirely — zero completions, subtopics intact.
    """

    class RecordingLLM(StubLLM):
        """Records every requested schema (proposal attempts included)."""

        def __init__(self) -> None:
            self.schemas: list[str] = []

        def complete(self, **kwargs: object) -> object:
            self.schemas.append(kwargs.get("schema").__name__)  # type: ignore[union-attr]
            return super().complete(**kwargs)  # type: ignore[arg-type]

    course = CourseRepository(db).create("Mixed")
    repo = TopicRepository(db)
    repo.create_topic(course.id, "Cooking pasta", "Boiling salted water for pasta dishes.")
    llm = RecordingLLM()
    extracted = [
        ExtractedTopic(
            key="x1",
            title="Quantum entanglement basics",
            summary="Qubits share correlations beyond classical limits.",
            source_id="src_q",
            subtopics=(
                ExtractedSubtopic("Entangled qubits share one state.", "src_q"),
                ExtractedSubtopic("Measurement collapses both.", "src_q"),
            ),
            excerpt="quantum entanglement qubits",
        )
    ]

    touched = merge_extracted_topics(repo, llm, course.id, extracted)

    # No regeneration schemas were ever requested for the new topic.
    assert "TopicMergeSchema" not in llm.schemas
    assert "MergeBatchSchema" not in llm.schemas
    topics = repo.course_topics(course.id)
    assert len(topics) == 2 and len(touched) == 1
    new_topic = next(topic for topic in topics if topic.title.startswith("Quantum"))
    assert [sub.text for sub in new_topic.subtopics] == [
        "Entangled qubits share one state.",
        "Measurement collapses both.",
    ]
    assert all(sub.covered_by == ("src_q",) for sub in new_topic.subtopics)


class MarkerEmbedLLM(StubLLM):
    """Embeddings from summary markers: alpha/beta are orthogonal, gamma is between."""

    def embed(self, texts):  # type: ignore[override]
        vectors = []
        for text in texts:
            lowered = text.lower()
            if "gamma" in lowered:
                vectors.append([0.72, 0.72])
            elif "beta" in lowered:
                vectors.append([0.0, 1.0])
            elif "alpha" in lowered:
                vectors.append([1.0, 0.0])
            else:  # pragma: no cover - existing-topic texts in this test carry markers
                vectors.append([0.0, 0.0])
        return vectors


def test_extracted_topic_links_to_multiple_course_topics(db: Database) -> None:
    """Many-to-many: a topic similar to two course topics links to both."""
    course = CourseRepository(db).create("Markers")
    repo = TopicRepository(db)
    repo.create_topic(course.id, "Alpha", "Alpha content with enough words to summarise here.")
    repo.create_topic(course.id, "Beta", "Beta content with enough words to summarise here.")
    gamma = _extracted(
        "x1",
        "Gamma",
        "Gamma content with enough words to summarise here.",
        "src_gamma",
    )

    merge_extracted_topics(repo, MarkerEmbedLLM(), course.id, [gamma])

    topics = repo.course_topics(course.id)
    assert len(topics) == 2
    for topic in topics:
        covered = {sid for sub in topic.subtopics for sid in sub.covered_by}
        assert "src_gamma" in covered


class ExtractingLLM(StubLLM):
    """Stub that answers whole-content extraction with 1-2 topics."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Extracted Title",
                        summary="Extracted summary from the transcript.",
                        subtopics=[ContentSubtopicSchema(text="First key claim here.")],
                    ),
                    ContentTopicSchema(
                        title="Second Topic",
                        summary="Second summary from the transcript.",
                        subtopics=[ContentSubtopicSchema(text="Second key claim here.")],
                    ),
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_build_extracts_topic_titles_from_transcript(db: Database) -> None:
    """Model-chosen titles come from content, whatever the segment text was."""
    course = CourseRepository(db).create("Rust")
    source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")

    make_builder(db, ExtractingLLM()).build(course.id)

    titles = {topic.title for topic in TopicRepository(db).course_topics(course.id)}
    assert titles == {"Extracted Title", "Second Topic"}
    assert source_id


class ProposingLLM(StubLLM):
    """Stub that proposes a match the embedding similarity would miss."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is TopicMatchSchema:
            return TopicMatchSchema(
                matches=[
                    TopicMatchItemSchema(
                        source_topic_id="x1",
                        course_topic_id=self.existing_topic_id,
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]

    existing_topic_id: str = ""


def test_llm_proposal_links_dissimilar_topics(db: Database) -> None:
    """A model-proposed match links even when embedding similarity is low."""
    course = CourseRepository(db).create("Rust")
    existing_id = TopicRepository(db).create_topic(
        course.id, "Ownership and borrowing", "Ownership moves values between scopes."
    )
    llm = ProposingLLM()
    llm.existing_topic_id = existing_id
    extracted = [
        _extracted(
            "x1",
            "Lifetime rules in Rust",
            "Lifetimes and borrowing rules explained in depth here.",
            "src_video",
        )
    ]

    merge_extracted_topics(TopicRepository(db), llm, course.id, extracted)

    topics = TopicRepository(db).course_topics(course.id)
    assert [topic.id for topic in topics] == [existing_id]
    covered = {sid for sub in topics[0].subtopics for sid in sub.covered_by}
    assert "src_video" in covered


class RecordingMatchLLM(StubLLM):
    """Stub that records the match-proposal prompt and proposes nothing."""

    def __init__(self) -> None:
        self.match_messages: list = []

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is TopicMatchSchema:
            self.match_messages = list(kwargs["messages"])  # type: ignore[arg-type]
            return TopicMatchSchema(matches=[])
        if kwargs.get("schema") is SameTopicSchema:
            return SameTopicSchema(same_topic=False)
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_part_two_stays_separate_when_content_differs(db: Database) -> None:
    """Series parts are matched by content, not by their near-identical titles.

    The proposal call receives the new topic's content excerpt; with no
    proposal and a rejecting judge, 'Java Part 2' stays its own course topic
    instead of merging into 'Java Part 1' on title similarity.
    """
    course = CourseRepository(db).create("Java")
    existing_id = TopicRepository(db).create_topic(
        course.id,
        "Java Part 1",
        "java basics variables types loops methods programs syntax fundamentals",
    )
    part_two = _extracted(
        "x1",
        "Java Part 2",
        "java advanced generics streams concurrency virtual threads records patterns",
        "src_video",
        excerpt="phantom generics compiletime safety erasure reification deep dive",
    )

    llm = RecordingMatchLLM()
    merge_extracted_topics(
        TopicRepository(db),
        llm,
        course.id,
        [part_two],
        auto_link=0.99,  # keep auto-link out; proposal + judge decide
        topic_excerpts={
            "x1": part_two.excerpt,
            existing_id: "java basics variables types loops methods programs syntax fundamentals",
        },
    )

    topics = TopicRepository(db).course_topics(course.id)
    assert len(topics) == 2
    with_video = [
        topic.id
        for topic in topics
        if "src_video" in {sid for sub in topic.subtopics for sid in sub.covered_by}
    ]
    # Linked only to its own new topic — never merged into "Java Part 1".
    assert with_video and existing_id not in with_video
    # The matching call carried the new topic's actual content, not just titles.
    proposal_text = "\n".join(message.content for message in llm.match_messages)
    assert "phantom generics" in proposal_text


def test_marked_sources_are_never_reextracted(db: Database) -> None:
    """A source extracted once keeps its course topics untouched across builds.

    The marked source contributes nothing new on rebuild, and a pre-existing
    course topic keeps its id/title/subtopics byte-for-byte.
    """
    course = CourseRepository(db).create("Java")
    source_id = add_source(db, course.id, SourceKind.PDF, "Book")
    SourceRepository(db).mark_topics_extracted(source_id, PROMPT_VERSION)
    repo = TopicRepository(db)
    existing_id = repo.create_topic(
        course.id, "String handling", "String immutability and compact strings."
    )
    repo.replace_subtopics(
        existing_id,
        [
            Subtopic(
                text="Strings are immutable and pooled in Java.",
                covered_by=(source_id,),
                refs=(SourceCitation(source_id=source_id, kind=SourceKind.PDF, page=1),),
            )
        ],
    )
    builder = make_builder(db, BookLLM())

    builder.build(course.id)
    builder.build(course.id)

    topics = repo.course_topics(course.id)
    assert [topic.id for topic in topics] == [existing_id]
    assert topics[0].title == "String handling"
    assert [sub.text for sub in topics[0].subtopics] == [
        "Strings are immutable and pooled in Java."
    ]


def test_build_in_batches_merges_each_chunk_and_preserves_topics(db: Database) -> None:
    """10-at-a-time flow: each chunk merges into prior topics and generates
    notes/quiz; a rerun leaves extracted topics and merged topics untouched."""
    course = CourseRepository(db).create("Java")
    for index in range(3):
        add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, f"Video{index}")
    builder = make_builder(db, BuildLLM())

    report = builder.build_in_batches(course.id, batch_size=2)

    assert report.topics >= 1
    assert NotesRepository(db).list_for_course(course.id)
    assert QuestionRepository(db).list_for_course(course.id)
    merged_before = {t.id for t in TopicRepository(db).course_topics(course.id)}

    second = builder.build_in_batches(course.id, batch_size=2)

    assert {t.id for t in TopicRepository(db).course_topics(course.id)} == merged_before
    assert second.questions == 0


class BatchCountingLLM(BuildLLM):
    """Counts batched vs per-lesson extraction calls."""

    def __init__(self) -> None:
        self.batched_calls = 0
        self.single_calls = 0

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            text = " ".join(
                message.content
                for message in kwargs.get("messages", [])
                if hasattr(message, "content")
            )
            if "LESSONS:" in text:
                self.batched_calls += 1
            else:
                self.single_calls += 1
        return super().complete(**kwargs)


def test_batch_extraction_sends_one_combined_call(db: Database) -> None:
    """One batch = one send: numbered lessons, topics mapped back by number."""
    course = CourseRepository(db).create("Rust")
    video_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    book_id = add_source(db, course.id, SourceKind.PDF, "Book")
    llm = BatchCountingLLM()

    make_builder(db, llm).build(course.id)

    assert llm.batched_calls == 1 and llm.single_calls == 0
    topics = TopicRepository(db).course_topics(course.id)
    assert len(topics) == 1  # same-title video + book lessons merge in batch 1
    assert topics[0].title == "Ownership and borrowing"
    covered = {sid for topic in topics for sub in topic.subtopics for sid in sub.covered_by}
    assert covered == {video_id, book_id}


class FlakyBatchLLM(BatchCountingLLM):
    """Fails every combined batch call; per-lesson calls still work."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            text = " ".join(
                message.content
                for message in kwargs.get("messages", [])
                if hasattr(message, "content")
            )
            if "LESSONS:" in text:
                self.batched_calls += 1
                from course_generator.domain.errors import TransientError

                raise TransientError("batch too big")
        return super().complete(**kwargs)


def test_oversized_batch_splits_into_combined_calls_not_per_lesson(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Too many chars for one call become several combined calls, not 1-per-lesson."""
    import course_generator.courses.build as build_module

    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "VideoA")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "VideoB")
    llm = BatchCountingLLM()
    monkeypatch.setattr(build_module, "_MAX_BATCH_CHARS", 160)

    make_builder(db, llm).build(course.id)

    assert llm.batched_calls == 2
    assert llm.single_calls == 0
    assert TopicRepository(db).course_topics(course.id)


def test_failed_batch_extraction_falls_back_per_lesson(db: Database) -> None:
    """A failed combined call retries lesson by lesson instead of losing the batch."""
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    add_source(db, course.id, SourceKind.PDF, "Book")
    llm = FlakyBatchLLM()

    make_builder(db, llm).build(course.id)

    assert llm.batched_calls == 1 and llm.single_calls == 2
    assert TopicRepository(db).course_topics(course.id)


class SlowQuizLLM(StubLLM):
    """Quiz calls sleep briefly and record peak concurrency (fallback proof)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.active = 0
        self.max_active = 0

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema").__name__ == "QuizSchema":
            with self._lock:
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            try:
                time.sleep(0.15)
                return super().complete(**kwargs)  # type: ignore[arg-type]
            finally:
                with self._lock:
                    self.active -= 1
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_quiz_fallback_generates_topics_in_parallel(db: Database) -> None:
    """Failed batched quiz falls back concurrently, not one topic at a time.

    The stub cannot produce BatchQuizSchema, so every chunk falls back;
    peak concurrent QuizSchema calls must exceed 1 while every topic still
    ends up with questions.
    """
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    for index in range(6):
        source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, f"Video{index}")
        topic_id = repo.create_topic(course.id, f"Topic {index}", "Summary text here.")
        repo.replace_subtopics(
            topic_id,
            [
                Subtopic(
                    text="Ownership moves values between scopes and prevents double frees.",
                    covered_by=(source_id,),
                    refs=(
                        SourceCitation(
                            source_id=source_id, kind=SourceKind.YOUTUBE_VIDEO, ts="0:00"
                        ),
                    ),
                )
            ],
        )
    llm = SlowQuizLLM()

    report = make_builder(db, llm).build(course.id)

    assert llm.max_active > 1
    assert report.questions > 0
    assert QuestionRepository(db).list_for_course(course.id)


class NoAnswerBatchLLM(StubLLM):
    """Batched quiz answers omit `answer` (the live failure shape)."""

    def __init__(self) -> None:
        self.batched_calls = 0

    def complete(self, **kwargs: object) -> object:
        from course_generator.llm.schemas import BatchQuizSchema

        if kwargs.get("schema") is BatchQuizSchema:
            self.batched_calls += 1
            return BatchQuizSchema.model_validate(
                {
                    "topics": [
                        {
                            "topic_id": "T1",
                            "questions": [
                                {
                                    "type": "mcq",
                                    "prompt": "Why does ownership matter here?",
                                    "options": ["Prevents leaks", "Speeds code"],
                                    "explanation": "Ownership prevents double frees.",
                                }
                            ],
                        }
                    ]
                }
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_answerless_batched_quiz_falls_back_and_still_fills(db: Database) -> None:
    """Batched questions without answers drop individually; topics refill.

    Regression (live): two batched chunks failed validation wholesale
    because every question lacked `answer`. Now the chunk parses, the
    answer-less questions drop, and empty topics fall back per-topic.
    """
    course = CourseRepository(db).create("Rust")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    llm = NoAnswerBatchLLM()

    report = make_builder(db, llm).build(course.id)

    assert llm.batched_calls >= 1
    assert report.questions > 0
    assert QuestionRepository(db).list_for_course(course.id)


class OverlappingStagesLLM(StubLLM):
    """Notes/quiz calls sleep and record intervals (stage-overlap proof)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.intervals: list[tuple[str, float, float]] = []

    def complete(self, **kwargs: object) -> object:
        schema_name = kwargs.get("schema").__name__  # type: ignore[union-attr]
        if schema_name in ("NotesSchema", "QuizSchema"):
            start = time.monotonic()
            time.sleep(0.15)
            result = super().complete(**kwargs)  # type: ignore[arg-type]
            with self._lock:
                self.intervals.append((schema_name, start, time.monotonic()))
            return result
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_notes_and_quiz_stages_run_concurrently(db: Database) -> None:
    """Notes and quiz overlap in time instead of running back to back."""
    course = CourseRepository(db).create("Rust")
    repo = TopicRepository(db)
    for index in range(4):
        source_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, f"Video{index}")
        topic_id = repo.create_topic(course.id, f"Topic {index}", "Summary text here.")
        repo.replace_subtopics(
            topic_id,
            [
                Subtopic(
                    text="Ownership moves values between scopes and prevents double frees.",
                    covered_by=(source_id,),
                    refs=(
                        SourceCitation(
                            source_id=source_id, kind=SourceKind.YOUTUBE_VIDEO, ts="0:00"
                        ),
                    ),
                )
            ],
        )
    llm = OverlappingStagesLLM()

    report = make_builder(db, llm).build(course.id)

    assert report.notes >= 4 and report.questions > 0
    notes = [(s, e) for name, s, e in llm.intervals if name == "NotesSchema"]
    quiz = [(s, e) for name, s, e in llm.intervals if name == "QuizSchema"]
    assert notes and quiz
    # Stage overlap: some quiz call starts before some notes call ends.
    assert min(s for s, _e in quiz) < max(e for _s, e in notes)


class FusedTopicsLLM(StubLLM):
    """One canonical topic spanning two lessons, with too many subtopics."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Java Modules",
                        summary="How the module system isolates and exposes packages.",
                        subtopics=[
                            ContentSubtopicSchema(text="Exports and requires", source=1),
                            ContentSubtopicSchema(text="ServiceLoader services", source=2),
                            ContentSubtopicSchema(text="Reflective openness", source=2),
                            ContentSubtopicSchema(text="Extra major point", source=1),
                            ContentSubtopicSchema(text="Another major point", source=1),
                            ContentSubtopicSchema(text="Provides and uses", source=2),
                        ],
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_batch_extraction_fuses_lessons_and_maps_subtopics_to_sources(db: Database) -> None:
    """One curriculum topic can span lessons; each major subtopic keeps its source."""
    course = CourseRepository(db).create("Java")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    add_source(db, course.id, SourceKind.PDF, "Book")
    # Lessons are numbered in the repository's text-source order.
    first_source, second_source = list(SegmentRepository(db).source_ids_with_text(course.id))

    make_builder(db, FusedTopicsLLM()).build(course.id)

    topics = TopicRepository(db).course_topics(course.id)
    assert len(topics) == 1
    (topic,) = topics
    assert topic.title == "Java Modules"
    assert [sub.text for sub in topic.subtopics] == [
        "Exports and requires",
        "ServiceLoader services",
        "Reflective openness",
        "Extra major point",
        "Another major point",
        "Provides and uses",
    ]
    assert [sub.covered_by for sub in topic.subtopics] == [
        (first_source,),
        (second_source,),
        (second_source,),
        (first_source,),
        (first_source,),
        (second_source,),
    ]


class TooManySubtopicsLLM(StubLLM):
    """Returns five subtopics from the same lesson; only three should survive."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Java Basics",
                        summary="Core Java basics.",
                        subtopics=[
                            ContentSubtopicSchema(text=f"Major theme {index}", source=1)
                            for index in range(5)
                        ],
                    )
                ]
            )
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_extraction_caps_major_subtopics_per_lesson(db: Database) -> None:
    """One lesson contributes at most three major subtopics to a topic."""
    course = CourseRepository(db).create("Java")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")

    make_builder(db, TooManySubtopicsLLM()).build(course.id)

    (topic,) = TopicRepository(db).course_topics(course.id)
    assert [sub.text for sub in topic.subtopics] == [
        "Major theme 0",
        "Major theme 1",
        "Major theme 2",
    ]


def test_near_duplicate_title_forces_judge_and_merges_when_agreed(db: Database) -> None:
    """Low embedding similarity still sends same-ish titles to the LLM judge."""
    course = CourseRepository(db).create("Java")
    repo = TopicRepository(db)
    repo.create_topic(
        course.id,
        "NIO Path Operations",
        "Files, directories, and byte channels in Java NIO.",
    )
    extracted = [
        _extracted(
            "x1",
            "NIO Path and Files",
            "Path resolution, file attributes, and directory traversal in Java NIO.",
            "src_nio",
        )
    ]
    llm = VerdictLLM(same_topic=True)

    merge_extracted_topics(repo, llm, course.id, extracted)

    assert llm.judgments == 1
    assert len(repo.course_topics(course.id)) == 1


class ResearchRecordingLLM(StubLLM):
    """Asks for one web lookup, then returns the finalized curriculum topic."""

    def __init__(self) -> None:
        self.prompts: list[str] = []

    def complete(self, *, task, prompt_version, messages, schema):  # type: ignore[no-untyped-def]
        if schema is ContentTopicsSchema:
            self.prompts.append("\n".join(message.content for message in messages))
            if len(self.prompts) == 1:
                return ContentTopicsSchema(topics=[], research_terms=["ServiceLoader"])
            return ContentTopicsSchema(
                topics=[
                    ContentTopicSchema(
                        title="Java Modules",
                        summary="Modules and services.",
                        subtopics=[ContentSubtopicSchema(text="ServiceLoader services", source=1)],
                    )
                ]
            )
        return super().complete(
            task=task, prompt_version=prompt_version, messages=messages, schema=schema
        )


class FakeResearcher:
    """Deterministic researcher recording reference and term lookups."""

    def __init__(self) -> None:
        self.references: list[str] = []
        self.lookups: list[str] = []

    def reference(self, subject: str, context: str = "") -> str:
        self.references.append(subject)
        return "Java is a high-level programming language."

    def lookup(self, query: str) -> str:
        self.lookups.append(query)
        return "ServiceLoader discovers service providers."


def test_extraction_uses_web_reference_and_model_requested_lookups(db: Database) -> None:
    """Subject reference + model-requested lookups feed the finalized extraction."""
    course = CourseRepository(db).create("Java")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    llm = ResearchRecordingLLM()
    researcher = FakeResearcher()
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
        researcher=researcher,
    )

    builder.build(course.id)

    assert researcher.references == ["Java"]
    assert researcher.lookups == ["ServiceLoader"]
    assert len(llm.prompts) == 2
    assert "SUBJECT: Java" in llm.prompts[0]
    assert "Java is a high-level programming language." in llm.prompts[0]
    assert "ServiceLoader discovers service providers." in llm.prompts[1]
    assert "research_terms must be an empty list" in llm.prompts[1]
    assert {topic.title for topic in TopicRepository(db).course_topics(course.id)} == {
        "Java Modules"
    }


def test_generic_course_title_is_omitted_from_subject_hint(db: Database) -> None:
    """A generic course title ("Semester 3") is not passed as SUBJECT context."""
    course = CourseRepository(db).create("Semester 3")
    add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    llm = ResearchRecordingLLM()
    researcher = FakeResearcher()
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
        researcher=researcher,
    )

    builder.build(course.id)

    assert researcher.references == [""]
    assert "SUBJECT:" not in llm.prompts[0]
    assert "Java is a high-level programming language." in llm.prompts[0]


def test_older_prompt_version_keeps_topics_and_learner_data(db: Database) -> None:
    """An app update rewrites old notes but never deletes topics or their data."""
    course = CourseRepository(db).create("Java")
    video_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    repo = TopicRepository(db)
    old_id = repo.create_topic(course.id, "Absurd old topic", "Old summary")
    repo.replace_subtopics(old_id, [Subtopic(text="Old claim", covered_by=(video_id,), refs=())])
    NotesRepository(db).upsert(
        Note(
            topic_id=old_id,
            summary="Old note",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="old",
        )
    )
    QuestionRepository(db).add_many(
        [
            Question(
                id="q_old",
                course_id=course.id,
                topic_id=old_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt="Old?",
                options=("a", "b"),
                answer="a",
                explanation="Old.",
                difficulty=2,
                source_ref=None,
            )
        ],
        "old",
    )
    SourceRepository(db).mark_topics_extracted(video_id)  # legacy: no prompt version
    SessionRepository(db).create(
        json.dumps({"course_id": course.id}), 7, ["q_old"], {"q_old": [0, 1]}
    )
    repo.save_personal_note(course.id, old_id, "my own words")
    repo.set_completed(course.id, old_id, True)

    make_builder(db, BuildLLM()).build_in_batches(course.id, batch_size=1)
    make_builder(db, BuildLLM()).build(course.id)

    assert [topic.id for topic in repo.course_topics(course.id)] == [old_id]
    assert repo.get_personal_note(course.id, old_id)[0] == "my own words"
    assert repo.completed_topic_ids(course.id) == {old_id}
    note = NotesRepository(db).get(old_id)
    assert note is not None and note.prompt_version == PROMPT_VERSION
    assert "q_old" in {q.id for q in QuestionRepository(db).list_for_course(course.id)}
    assert db.query_one("SELECT COUNT(*) AS n FROM quiz_sessions")["n"] == 1


def test_notes_from_an_older_prompt_version_regenerate(db: Database) -> None:
    """A notes prompt upgrade refreshes existing notes even without new sources."""
    course = CourseRepository(db).create("Rust")
    video_id = add_source(db, course.id, SourceKind.YOUTUBE_VIDEO, "Video")
    SourceRepository(db).mark_topics_extracted(video_id, PROMPT_VERSION)
    repo = TopicRepository(db)
    topic_id = repo.create_topic(course.id, "Ownership and borrowing", VIDEO_SUMMARY)
    repo.replace_subtopics(
        topic_id,
        [
            Subtopic(
                text="Ownership moves values between scopes and prevents double frees.",
                covered_by=(video_id,),
                refs=(),
            )
        ],
    )
    NotesRepository(db).upsert(
        Note(
            topic_id=topic_id,
            summary="Thin old note",
            key_points=(),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version="2026-12-17",
        )
    )

    make_builder(db, BuildLLM()).build(course.id)

    note = NotesRepository(db).get(topic_id)
    assert note is not None
    assert note.prompt_version == PROMPT_VERSION
    assert note.summary != "Thin old note"
    assert note.sections and note.examples
