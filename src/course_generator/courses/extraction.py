"""Per-lesson topic extraction for course builds.

Owns the extraction stage of a build: loading whole lesson text, batching
lessons into combined calls, resolving optional web research lookups,
validating model output into ephemeral ``ExtractedTopic`` values, and grounding
subtopic claims back to source timestamps/pages. It reads sources/segments and
records extraction markers (including stale-course resets) but never merges
topics or writes notes/questions; that orchestration stays in
``courses.build``.
"""

from __future__ import annotations

import logging
import re
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from ..domain.enums import SegmentKind, SourceKind
from ..domain.errors import BuildCancelled, ConfigError, PermanentError
from ..domain.models import Segment, SourceCitation
from ..llm.prompts import (
    PROMPT_VERSION,
    batch_content_topics_messages,
    content_topics_messages,
)
from ..llm.schemas import ContentTopicsSchema
from ..ports.llm import LLMPort, Message
from ..ports.research import Researcher
from ..storage.repositories import (
    CourseRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from .merger import (
    MAX_SUBTOPICS_PER_SOURCE,
    ExtractedSubtopic,
    ExtractedTopic,
    _union_metadata,
)
from .parallel import MAX_PARALLEL_HTTP_CALLS, run_ordered_parallel

logger = logging.getLogger(__name__)
# Lesson calls that may fail in a row, with nothing extracted yet, before the
# build gives up instead of trying every remaining lesson.
_MAX_DEAD_CALLS = 2
_WORD = re.compile(r"[a-z0-9]+")
# Course titles made only of generic words/numbers ("Semester 3", "My Course")
# are not usable subject hints; omit SUBJECT and let content terms guide web
# reference lookup instead.
_GENERIC_SUBJECT_WORDS = frozenset(
    {
        "course",
        "courses",
        "class",
        "classes",
        "lesson",
        "lessons",
        "module",
        "modules",
        "part",
        "parts",
        "video",
        "videos",
        "series",
        "semester",
        "term",
        "year",
        "week",
        "notes",
        "note",
        "study",
        "studying",
        "tutorial",
        "tutorials",
        "guide",
        "training",
        "test",
        "exam",
        "my",
        "new",
        "the",
        "of",
        "for",
        "and",
        "to",
        "in",
        "on",
        "a",
        "an",
    }
)
# Whole lesson content per extraction call; a single lesson longer than this
# (only plausible for books or very long media) is split into sequential
# blocks, one call each.
_MAX_CONTENT_CHARS = 300_000
# Combined batch content cap for the one-batch-one-send extraction call;
# above it the batch falls back to per-lesson calls (recall-preserving).
_MAX_BATCH_CHARS = 600_000
# Books are chunked into ~50-page / ~20k-token blocks so a long PDF yields
# multiple extraction calls and many topics instead of one giant prompt.
_MAX_BOOK_PAGES_PER_CHUNK = 50
_MAX_BOOK_CHUNK_CHARS = 80_000
# Model-requested web lookups resolved in one follow-up extraction call.
_MAX_RESEARCH_TERMS = 3
# Isolated chunks/lessons whose extraction calls may run concurrently.
_PARALLEL_EXTRACT = MAX_PARALLEL_HTTP_CALLS


def _meaningful_subject(title: str) -> str:
    """Return the trimmed course title if it names a real subject, else ``""``.

    Generic school/course words and pure numbers carry no subject signal; the
    web reference lookup can still infer one from content terms when empty.
    """
    clean = " ".join(title.split())
    tokens = re.findall(r"[a-z0-9]+", clean.casefold())
    meaningful = [
        token
        for token in tokens
        if len(token) >= 2 and not token.isdigit() and token not in _GENERIC_SUBJECT_WORDS
    ]
    return clean if meaningful else ""


def _ts_seconds(ts: str) -> float | None:
    """Parse an ``mm:ss`` / ``h:mm:ss`` citation timestamp to seconds."""
    total = 0.0
    for part in ts.split(":"):
        try:
            total = total * 60 + float(part)
        except ValueError:
            return None
    return total


def _mmss(seconds: float) -> str:
    """Seconds since media start as ``m:ss`` (or ``h:mm:ss`` past the hour)."""
    total = max(0, int(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def _noop_check_cancelled() -> None:
    """Default cancellation checkpoint when extraction runs standalone."""
    return None


def _noop_emit(stage: str, completed: int, total: int, message: str) -> None:
    """Default progress sink when extraction runs without a builder."""
    return None


def _noop_report_failure(source_id: str) -> None:
    """Default failure hook when extraction runs without a builder."""
    return None


@dataclass(frozen=True)
class _ExtractionBlock:
    """One extraction text block with the page range it was cut from.

    Page bounds exist so claims extracted from a later chapter of a PDF/text
    document are grounded inside that chapter's pages instead of the whole
    source (which could otherwise cite page 1 or another chapter).
    """

    source_id: str
    text: str
    page_start: int | None = None
    page_end: int | None = None


class LessonExtractor:
    """Extract canonical curriculum topics from a source or a batch of lessons.

    One batch, one send: the batch's lessons go out together as numbered whole
    contents (``1. ...``, ``2. ...``); the model returns the batch's major
    canonical curriculum topics, each with at most three major subtopics that
    echo the lesson number they came from, and the app maps numbers back to
    sources. A failed batch call falls back to per-lesson calls. Optional
    keyless web reference lookups (subject context plus model-requested term
    lookups) help name unfamiliar concepts with standard terminology without
    ever adding material the lessons do not teach.

    The extractor owns no scheduling: progress and cancellation arrive as
    injected callbacks so the builder's thread-local run context and batch
    progress scaling stay in ``courses.build``.
    """

    def __init__(
        self,
        topics: TopicRepository,
        llm: LLMPort,
        *,
        segments: SegmentRepository | None = None,
        sources: SourceRepository | None = None,
        courses: CourseRepository | None = None,
        researcher: Researcher | None = None,
        check_cancelled: Callable[[], None] | None = None,
        emit: Callable[[str, int, int, str], None] | None = None,
        report_failure: Callable[[str], None] | None = None,
        reference_cache: dict[str, str] | None = None,
        wrap_task: Callable[[Callable[[], Any]], Callable[[], Any]] | None = None,
    ) -> None:
        """Bind extraction dependencies and progress/cancel hooks.

        Args:
            topics: Topic repository used to see whether the course has topics.
            llm: Gateway LLM port for extraction calls.
            segments: Segment repository providing lesson text.
            sources: Source repository tracking extraction markers.
            courses: Course repository supplying the subject hint.
            researcher: Optional web reference resolver.
            check_cancelled: Cancellation checkpoint callback.
            emit: Coarse progress callback.
            report_failure: Called with a source id when its lesson extraction
                fails and is skipped, so callers can report failed item counts.
            reference_cache: Shared cache of web subject references.
            wrap_task: Optional task wrapper used to propagate the caller's
                build context into extraction worker threads.
        """
        self._topics = topics
        self._llm = llm
        self._segments = segments
        self._sources = sources
        self._courses = courses
        self._researcher = researcher
        self._check_cancelled = check_cancelled or _noop_check_cancelled
        self._emit = emit or _noop_emit
        self._report_failure = report_failure or _noop_report_failure
        self._wrap_task = wrap_task or (lambda task: task)
        # Web subject reference is cached per extractor/builder instance so
        # batches do not re-query the same subject; extraction workers may
        # read/write it concurrently.
        self._reference_cache: dict[str, str] = (
            reference_cache if reference_cache is not None else {}
        )
        self._reference_lock = threading.Lock()
        # Sources extracted in memory whose topics are not merged yet.
        self._unsaved_source_ids: list[str] = []

    def mark_sources_saved(self) -> None:
        """Mark extracted sources as done; call only after the merge is stored.

        Marking earlier would make a crash between extraction and merge lose
        those topics for good, because later builds skip marked sources.
        """
        if self._sources is not None:
            for source_id in dict.fromkeys(self._unsaved_source_ids):
                self._sources.mark_topics_extracted(source_id, PROMPT_VERSION)
        self._unsaved_source_ids = []

    def _full_content(self, source_id: str) -> tuple[str, bool]:
        """One lesson's whole text for the extraction prompt.

        Media joins transcript + OCR segments in time order; books join page
        text in page order. Chapters, titles, and markers stay out — the
        model sees plain prose only. Returns ``(text, is_book)``; empty
        when the source has no usable text.
        """
        if self._segments is None:
            return "", False
        segments = self._segments.list(source_id)
        document_segments = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.PDF_TEXT, SegmentKind.TEXT)
        ]
        if document_segments:
            pages = sorted(
                document_segments,
                key=lambda segment: segment.locator.page_start or 0,
            )
            text = " ".join(" ".join(segment.text.split()) for segment in pages)
            return " ".join(text.split()), True
        picked = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.TRANSCRIPT, SegmentKind.OCR)
        ]
        picked.sort(key=lambda segment: segment.locator.start_s or 0.0)
        text = " ".join(" ".join(segment.text.split()) for segment in picked)
        return " ".join(text.split()), False

    def _ground_ref(
        self,
        source_id: str,
        claim: str,
        *,
        page_start: int | None = None,
        page_end: int | None = None,
    ) -> SourceCitation | None:
        """Locate one subtopic claim in its lesson; return its citation.

        Scores segments by word overlap with the claim and cites the best
        match (media: earliest ``m:ss`` timestamp; documents: page). When the
        claim came from a known document chunk (``page_start``..``page_end``),
        only segments inside that page range are considered so a later
        chapter's wording can never be cited to an earlier chapter that
        happens to repeat the same words. If nothing inside the chunk
        overlaps, the chunk's first page is cited instead of fabricating a
        citation to page 1; claims with no overlap and no page range return
        None rather than silently claiming the first segment.
        """
        if self._segments is None:
            return None
        segments = self._segments.list(source_id)
        if not segments:
            return None
        if self._sources is not None:
            try:
                kind = self._sources.get(source_id).kind
            except LookupError:
                kind = None
        else:
            kind = None
        page_segments = [
            segment
            for segment in segments
            if segment.locator.page_start is not None or segment.locator.page_end is not None
        ]
        is_document = bool(page_segments) or kind in (
            SourceKind.PDF,
            SourceKind.TEXT_FILE,
            SourceKind.WEB_ARTICLE,
        )
        if kind is None:  # no source row (offline tests): infer from segments
            kind = SourceKind.PDF if is_document else SourceKind.YOUTUBE_VIDEO

        if is_document:
            if page_segments:
                candidates = sorted(
                    page_segments,
                    key=lambda segment: segment.locator.page_start or segment.locator.page_end or 1,
                )
            else:
                candidates = segments
            scoped: list[Segment] | None = None
            if candidates and (page_start is not None or page_end is not None):
                lo = page_start if page_start is not None else int(page_end or 1)
                hi = page_end if page_end is not None else lo
                if hi < lo:
                    lo, hi = hi, lo
                in_range = [
                    segment
                    for segment in candidates
                    if lo <= (segment.locator.page_start or segment.locator.page_end or 1) <= hi
                ]
                if in_range:
                    candidates = in_range
                    scoped = in_range
            words = set(_WORD.findall(claim.lower()))
            best: Segment | None = None
            best_score = 0
            for segment in candidates:
                seg_words = set(_WORD.findall(segment.text.lower()))
                score = len(words & seg_words)
                if score > best_score:
                    best, best_score = segment, score
            if best is not None:
                return SourceCitation(
                    source_id=source_id,
                    kind=kind,
                    page=int(best.locator.page_start or best.locator.page_end or 1),
                    excerpt=" ".join(best.text.split())[:200],
                )
            if scoped:
                # Nothing matched textually inside the chunk, but the claim
                # provably came from this chunk: cite its first page, never
                # an arbitrary earlier page elsewhere in the document.
                first = scoped[0]
                return SourceCitation(
                    source_id=source_id,
                    kind=kind,
                    page=int(first.locator.page_start or first.locator.page_end or 1),
                    excerpt=" ".join(first.text.split())[:200],
                )
            return None

        media_segments = sorted(segments, key=lambda segment: segment.locator.start_s or 0.0)
        words = set(_WORD.findall(claim.lower()))
        best = None
        best_score = 0
        for segment in media_segments:
            seg_words = set(_WORD.findall(segment.text.lower()))
            score = len(words & seg_words)
            if score > best_score:
                best, best_score = segment, score
        if best is None:
            return None
        return SourceCitation(
            source_id=source_id,
            kind=kind,
            ts=_mmss(best.locator.start_s or 0.0),
            excerpt=" ".join(best.text.split())[:200],
        )

    def _split_content(self, text: str, *, max_chars: int | None = None) -> list[str]:
        """Split an over-long lesson into sequential blocks under the cap.

        Handles both paragraph-separated prose and single flattened blocks
        (books/transcripts may have no newlines), falling back to word and
        character slicing so no extraction call exceeds ``max_chars``.
        """
        cap = _MAX_CONTENT_CHARS if max_chars is None else max_chars
        if len(text) <= cap:
            return [text]
        blocks: list[str] = []
        current: list[str] = []
        size = 0

        def flush() -> None:
            nonlocal current, size
            if current:
                blocks.append("\n".join(current))
                current, size = [], 0

        for paragraph in text.split("\n"):
            if len(paragraph) > cap:
                flush()
                blocks.extend(self._split_long_paragraph(paragraph, cap))
                continue
            if current and size + len(paragraph) + 1 > cap:
                flush()
            current.append(paragraph)
            size += len(paragraph) + 1
        flush()
        return blocks or [text]

    @staticmethod
    def _split_long_paragraph(paragraph: str, cap: int) -> list[str]:
        """Split one newline-free paragraph on word boundaries under ``cap``."""
        blocks: list[str] = []
        current: list[str] = []
        size = 0
        for word in paragraph.split():
            # A single pathological token still has to respect the cap.
            while len(word) > cap:
                if current:
                    blocks.append(" ".join(current))
                    current, size = [], 0
                blocks.append(word[:cap])
                word = word[cap:]
            if not word:
                continue
            if current and size + len(word) + 1 > cap:
                blocks.append(" ".join(current))
                current, size = [], 0
            current.append(word)
            size += len(word) + (1 if len(current) > 1 else 0)
        if current:
            blocks.append(" ".join(current))
        return blocks

    def _chunk_document_entries(
        self, segments: Sequence[Segment], *, max_chars: int
    ) -> list[tuple[int | None, int | None, str]]:
        """Group sorted book/text segments into bounded page/char chunk entries.

        Returns ``(start_page, end_page, text)`` per chunk; page bounds let
        note/quiz generation recover the full chunk containing topic refs.
        """
        chunks: list[tuple[int | None, int | None, str]] = []
        current: list[str] = []
        current_chars = 0
        current_pages = 0
        chunk_start: int | None = None
        chunk_end: int | None = None

        def flush() -> None:
            nonlocal current, current_chars, current_pages, chunk_start, chunk_end
            if current:
                chunks.append((chunk_start, chunk_end, "\n\n".join(current)))
                current, current_chars, current_pages = [], 0, 0
                chunk_start, chunk_end = None, None

        for segment in segments:
            text = " ".join(segment.text.split())
            if not text:
                continue
            raw_start = segment.locator.page_start or segment.locator.page_end
            raw_end = segment.locator.page_end or raw_start
            start_page = raw_start or 1
            end_page = raw_end or start_page
            segment_pages = max(1, end_page - start_page + 1)
            pieces = (
                self._split_content(text, max_chars=max_chars) if len(text) > max_chars else [text]
            )
            for piece in pieces:
                if current and (
                    current_pages + segment_pages > _MAX_BOOK_PAGES_PER_CHUNK
                    or current_chars + len(piece) + 2 > max_chars
                ):
                    flush()
                if chunk_start is None and raw_start is not None:
                    chunk_start = raw_start
                if raw_end is not None:
                    chunk_end = raw_end
                current.append(piece)
                current_chars += len(piece) + 2
                current_pages += segment_pages
        flush()
        return chunks

    def _chunk_document_segments(self, segments: Sequence[Segment], *, max_chars: int) -> list[str]:
        """Return just the text portion of ``_chunk_document_entries``."""
        return [
            text
            for _start, _end, text in self._chunk_document_entries(segments, max_chars=max_chars)
        ]

    def source_context_text(self, source_id: str, *, pages: set[int] | None = None) -> str:
        """Return the full extraction-chunk text for a topic's source context.

        Books/text select the full ~50-page chunk(s) whose page range contains
        any of the topic's referenced pages (or all chunks when no pages are
        known), without the old 6000-character truncation. Media return the
        complete transcript/OCR text (all subtitles).
        """
        if self._segments is None:
            return ""
        segments = self._segments.list(source_id)
        document_segments = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.PDF_TEXT, SegmentKind.TEXT)
        ]
        if document_segments:
            pages_sorted = sorted(
                document_segments,
                key=lambda segment: segment.locator.page_start or 0,
            )
            entries = self._chunk_document_entries(pages_sorted, max_chars=_MAX_BOOK_CHUNK_CHARS)
            if pages:
                selected = [
                    text
                    for start, end, text in entries
                    if start is None or any(start <= page <= (end or start) for page in pages)
                ]
                if selected:
                    return "\n\n".join(selected)
            return "\n\n".join(text for _start, _end, text in entries)
        picked = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.TRANSCRIPT, SegmentKind.OCR)
        ]
        picked.sort(key=lambda segment: segment.locator.start_s or 0.0)
        text = " ".join(" ".join(segment.text.split()) for segment in picked)
        return " ".join(text.split())

    def _source_text_chunks(
        self, source_id: str, *, max_content_chars: int | None = None
    ) -> tuple[list[_ExtractionBlock], bool]:
        """Return extraction blocks with page bounds and whether to isolate them.

        Books/text are grouped into ~50-page/~80k-char chunks carrying their
        page range; multi-chunk books are isolated per chunk so the model can
        return 1-3 topics for each instead of collapsing the whole book in one
        batch answer. Media below the content cap stays one block and keeps
        the existing batching.
        """
        if self._segments is None:
            return [], False
        segments = self._segments.list(source_id)
        document_segments = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.PDF_TEXT, SegmentKind.TEXT)
        ]
        if document_segments:
            pages = sorted(
                document_segments,
                key=lambda segment: segment.locator.page_start or 0,
            )
            cap = _MAX_CONTENT_CHARS if max_content_chars is None else max_content_chars
            book_cap = min(_MAX_BOOK_CHUNK_CHARS, cap)
            entries = self._chunk_document_entries(pages, max_chars=book_cap)
            blocks = [
                _ExtractionBlock(source_id, text, start_page, end_page)
                for start_page, end_page, text in entries
            ]
            return blocks, len(blocks) > 1
        picked = [
            segment
            for segment in segments
            if segment.kind in (SegmentKind.TRANSCRIPT, SegmentKind.OCR)
        ]
        picked.sort(key=lambda segment: segment.locator.start_s or 0.0)
        text = " ".join(" ".join(segment.text.split()) for segment in picked)
        text = " ".join(text.split())
        if not text:
            return [], False
        cap = _MAX_CONTENT_CHARS if max_content_chars is None else max_content_chars
        parts = self._split_content(text, max_chars=cap) if len(text) > cap else [text]
        blocks = [_ExtractionBlock(source_id, part) for part in parts]
        return blocks, len(blocks) > 1

    def _source_text_blocks(
        self, source_id: str, *, max_content_chars: int | None = None
    ) -> tuple[list[str], bool]:
        """Return extraction text blocks for one source and whether to isolate them.

        Compatibility wrapper around :meth:`_source_text_chunks`; page bounds
        are kept internally on the blocks used by extraction.
        """
        blocks, isolate = self._source_text_chunks(source_id, max_content_chars=max_content_chars)
        return [block.text for block in blocks], isolate

    def _subject(self, course_id: str) -> str:
        """Meaningful course-title subject hint, or ``""`` for generic titles."""
        if self._courses is None:
            return ""
        try:
            return _meaningful_subject(self._courses.get(course_id).title)
        except LookupError:
            return ""

    def _research_reference(self, subject: str, context: str) -> str:
        """Cached web reference notes for the subject; fail-open to ``""``.

        Works even without a meaningful subject hint (generic course title):
        the researcher then derives terms from the lesson content itself.
        """
        if self._researcher is None:
            return ""
        cache_key = subject or "__content__"
        with self._reference_lock:
            if cache_key in self._reference_cache:
                return self._reference_cache[cache_key]
        try:
            reference = self._researcher.reference(subject, context)
        except Exception:  # web lookup is optional, never fatal
            logger.warning(
                "web reference lookup failed for %r", subject or "(content)", exc_info=True
            )
            reference = ""
        with self._reference_lock:
            self._reference_cache[cache_key] = reference
        return reference

    def _lookup_terms(self, terms: Sequence[str], *, max_terms: int | None = None) -> str:
        """Resolve model-requested research terms into reference lines."""
        if self._researcher is None:
            return ""
        cap = _MAX_RESEARCH_TERMS if max_terms is None else max_terms
        lines: list[str] = []
        for term in terms[:cap]:
            clean = " ".join(term.split())
            if not clean:
                continue
            try:
                note = self._researcher.lookup(clean)
            except Exception:  # optional, never fatal
                logger.warning("web lookup failed for %r", clean, exc_info=True)
                note = ""
            if note:
                lines.append(f"{clean}: {note}")
        return "\n".join(lines)

    def _complete_extraction(
        self,
        build_messages: Callable[[str, bool], list[Message]],
        subject: str,
        context_text: str,
        *,
        max_research_terms: int | None = None,
    ) -> ContentTopicsSchema:
        """Run one extraction call, resolving model-requested lookups once.

        When the model names unfamiliar terms in ``research_terms`` and the
        web lookup returns something useful, the content is sent once more
        with those reference notes attached so titles/subtopics use the
        established terminology instead of guesses.
        """
        research_cap = _MAX_RESEARCH_TERMS if max_research_terms is None else max_research_terms
        reference = self._research_reference(subject, context_text)
        allow_research = self._researcher is not None
        result = self._llm.complete(
            task="segmentation",
            prompt_version=PROMPT_VERSION,
            messages=build_messages(reference, allow_research),
            schema=ContentTopicsSchema,
        )
        if not allow_research or not result.research_terms:
            return result
        extra = self._lookup_terms(result.research_terms, max_terms=research_cap)
        if not extra:
            return result
        combined = "\n".join(part for part in (reference, extra) if part)
        logger.info(
            "resolved %d model-requested lookup(s) for topic extraction",
            min(len(result.research_terms), research_cap),
        )
        return self._llm.complete(
            task="segmentation",
            prompt_version=PROMPT_VERSION,
            messages=build_messages(combined, False),
            schema=ContentTopicsSchema,
        )

    def _parse_extracted(
        self,
        result: ContentTopicsSchema,
        lessons: Sequence[_ExtractionBlock | tuple[str, str]],
        *,
        default_source: int | None,
    ) -> list[ExtractedTopic]:
        """Map a model extraction response onto lessons and dedupe topics.

        Each topic's subtopics carry their own lesson number (falling back to
        the topic's ``source`` and then ``default_source`` for single-lesson
        calls). At most ``MAX_SUBTOPICS_PER_SOURCE`` major subtopics survive per
        lesson/source, but a topic spanning several lessons keeps the distinct
        subtopics from all of them (3 from lesson 1 + 3 from lesson 10 = 6).
        Plain ``(source_id, text)`` tuples are accepted as page-unbounded blocks
        for compatibility delegates/tests.
        """
        blocks = [
            lesson
            if isinstance(lesson, _ExtractionBlock)
            else _ExtractionBlock(lesson[0], lesson[1])
            for lesson in lessons
        ]
        parsed: list[ExtractedTopic] = []
        for topic in result.topics:
            title = topic.title.strip()
            summary = topic.summary.strip()
            if not title or not summary:
                continue
            topic_number = topic.source if topic.source is not None else default_source
            subtopics: list[ExtractedSubtopic] = []
            used_numbers: list[int] = []
            per_source: dict[str, int] = {}
            seen_text: set[tuple[str, str]] = set()
            for sub in topic.subtopics:
                text = sub.text.strip()
                if not text:
                    continue
                number = sub.source if sub.source is not None else topic_number
                if number is None or not 1 <= number <= len(blocks):
                    continue
                block = blocks[number - 1]
                source_id = block.source_id
                marker = (" ".join(text.casefold().split()), source_id)
                if marker in seen_text:
                    continue
                if per_source.get(source_id, 0) >= MAX_SUBTOPICS_PER_SOURCE:
                    continue
                seen_text.add(marker)
                per_source[source_id] = per_source.get(source_id, 0) + 1
                subtopics.append(
                    ExtractedSubtopic(
                        text=text,
                        source_id=source_id,
                        page_start=block.page_start,
                        page_end=block.page_end,
                    )
                )
                if number not in used_numbers:
                    used_numbers.append(number)
            if not subtopics and (topic_number is None or not 1 <= topic_number <= len(blocks)):
                continue
            if not used_numbers and topic_number is not None:
                used_numbers = [topic_number]
            primary_number = used_numbers[0]
            primary_source = blocks[primary_number - 1].source_id
            excerpt = " ".join(blocks[number - 1].text[:500] for number in used_numbers)[:800]
            parsed.append(
                ExtractedTopic(
                    key="",
                    title=title,
                    summary=summary,
                    source_id=primary_source,
                    subtopics=tuple(subtopics),
                    excerpt=excerpt or blocks[primary_number - 1].text[:800],
                    learning_objectives=_union_metadata(topic.learning_objectives),
                    prerequisites=_union_metadata(topic.prerequisites),
                )
            )
        return parsed

    def _extract_one_lesson(
        self,
        source_id: str,
        text: str,
        subject: str = "",
        *,
        max_content_chars: int | None = None,
        max_research_terms: int | None = None,
        page_start: int | None = None,
        page_end: int | None = None,
    ) -> list[ExtractedTopic]:
        """Extract topics from ONE lesson's whole content (fallback path).

        One call per content block; used when the combined batch call fails
        or the batch is too large to send together. Topics come back keyed
        by empty key; the caller re-keys. Document chunks pass their page
        bounds so grounded citations stay inside the chapter they came from.
        """
        extracted: list[ExtractedTopic] = []
        lessons = [_ExtractionBlock(source_id, text, page_start, page_end)]

        def build_single_messages(
            block: str,
        ) -> Callable[[str, bool], list[Message]]:
            """Prompt builder bound to one content block."""

            def build(reference: str, allow: bool) -> list[Message]:
                return content_topics_messages(
                    block,
                    subject=subject,
                    reference=reference,
                    allow_research=allow,
                )

            return build

        for block in self._split_content(text, max_chars=max_content_chars):
            self._check_cancelled()
            result = self._complete_extraction(
                build_single_messages(block),
                subject,
                block,
                max_research_terms=max_research_terms,
            )
            self._check_cancelled()
            extracted.extend(self._parse_extracted(result, lessons, default_source=1))
        return extracted

    def _extract_topics(
        self,
        course_id: str,
        only_source_ids: set[str] | None = None,
        *,
        max_batch_chars: int | None = None,
        max_content_chars: int | None = None,
        max_research_terms: int | None = None,
        max_parallel: int | None = None,
    ) -> list[ExtractedTopic]:
        """Extract topics from every chunk, committing in dispatch order.

        Lessons go out numbered (``1. ...``, ``2. ...``; whole content, no
        timestamps or ids) and the model returns the batch's major canonical
        curriculum topics with at most three major subtopics each; each
        subtopic echoes its lesson number in ``source`` and the app maps
        numbers back to sources here. Combined calls, oversized lessons, and
        isolated book/media chunks run concurrently; parsed topics, fallback
        decisions, source markers, and progress are applied strictly in the
        original chunk sequence so a fast later chunk waits for earlier ones.
        If a combined call fails validation, each lesson in that batch is
        retried with its own call. Extracted topics are ephemeral — returned
        to the merge step in memory, never persisted. Sources that were
        already extracted are skipped whatever prompt version wrote them.
        Optional cap overrides let the builder pass its module constants
        (keeping them patchable).
        """
        if self._segments is None:
            return []
        self._unsaved_source_ids = []
        self._check_cancelled()
        batch_cap = _MAX_BATCH_CHARS if max_batch_chars is None else max_batch_chars
        content_cap = _MAX_CONTENT_CHARS if max_content_chars is None else max_content_chars
        research_cap = _MAX_RESEARCH_TERMS if max_research_terms is None else max_research_terms
        parallel_cap = _PARALLEL_EXTRACT if max_parallel is None else max_parallel
        subject = self._subject(course_id)
        extracted_source_ids: set[str] = set()
        # A marker from any prompt version counts: re-extracting would replace
        # the topics that notes, highlights and progress are attached to.
        # A course without topics has nothing to protect, so it starts over.
        if self._sources is not None and self._topics.course_topics(course_id):
            extracted_source_ids = self._sources.extracted_source_ids(course_id)
        ordered = [sid for sid in self._segments.source_ids_with_text(course_id) if sid]
        if only_source_ids is not None:
            wanted = set(only_source_ids)
            ordered = [sid for sid in ordered if sid in wanted]
        lessons: list[_ExtractionBlock] = []  # batched lesson content
        separate: list[_ExtractionBlock] = []  # isolated book/media chunks
        for source_id in ordered:
            if source_id in extracted_source_ids:
                continue
            blocks, isolate = self._source_text_chunks(source_id, max_content_chars=content_cap)
            target = separate if isolate else lessons
            for block in blocks:
                if len(block.text) >= 40:
                    target.append(block)
        if not lessons and not separate:
            self._emit("extract", 1, 1, "Sources already extracted")
            return []
        lesson_count = len(lessons) + len(separate)

        extracted: list[ExtractedTopic] = []
        # Lessons whose own call failed; decides at the end whether this run
        # produced anything at all (see the PermanentError below).
        failures: list[Exception] = []

        def extract_lesson(block: _ExtractionBlock) -> None:
            """Per-lesson fallback: extract one lesson or log and skip it."""
            source_id = block.source_id
            try:
                extracted.extend(
                    self._extract_one_lesson(
                        source_id,
                        block.text,
                        subject=subject,
                        max_content_chars=content_cap,
                        max_research_terms=research_cap,
                        page_start=block.page_start,
                        page_end=block.page_end,
                    )
                )
            except (ConfigError, BuildCancelled):
                # A bad key/model or a cancel affects every lesson: stop now.
                raise
            except Exception as exc:  # no fallback: this lesson contributes no topics
                failures.append(exc)
                self._report_failure(source_id)
                if len(failures) >= _MAX_DEAD_CALLS and not extracted:
                    # Nothing has worked yet: assume an outage instead of
                    # waiting through a full timeout for every lesson.
                    raise PermanentError(f"topic extraction keeps failing: {exc}") from exc
                logger.error(
                    "topic extraction failed for %s; it contributes no topics",
                    source_id,
                    exc_info=True,
                )
                return
            self._unsaved_source_ids.append(source_id)

        # Group lessons into combined calls that fit the batch cap; an
        # oversized single lesson goes to the per-lesson path (which splits
        # it into sequential blocks). Previously anything over the cap fell
        # back to one call per lesson (80 calls for an 80-video course).
        chunks: list[list[_ExtractionBlock]] = []
        pending: list[_ExtractionBlock] = []
        pending_size = 0
        oversized: list[_ExtractionBlock] = []
        for block in lessons:
            if len(block.text) > batch_cap:
                oversized.append(block)
                continue
            if pending and pending_size + len(block.text) > batch_cap:
                chunks.append(pending)
                pending, pending_size = [], 0
            pending.append(block)
            pending_size += len(block.text)
        if pending:
            chunks.append(pending)
        if len(chunks) > 1:
            logger.info(
                "batch split into %d combined extraction call(s) (%d chars total)",
                len(chunks),
                sum(len(block.text) for block in lessons),
            )

        def batch_builder(
            numbered: Sequence[str],
        ) -> Callable[[str, bool], list[Message]]:
            """Prompt builder bound to one chunk's numbered lesson texts."""

            def build(reference: str, allow: bool) -> list[Message]:
                return batch_content_topics_messages(
                    numbered,
                    subject=subject,
                    reference=reference,
                    allow_research=allow,
                )

            return build

        def batch_task(chunk: list[_ExtractionBlock]) -> Callable[[], Any]:
            """Bind one combined extraction chunk to a worker-thread task."""

            def run() -> tuple[ContentTopicsSchema | None, Exception | None]:
                try:
                    return (
                        self._complete_extraction(
                            batch_builder([block.text for block in chunk]),
                            subject,
                            " ".join(block.text for block in chunk),
                            max_research_terms=research_cap,
                        ),
                        None,
                    )
                except (ConfigError, BuildCancelled):
                    raise
                except Exception as exc:  # caller falls back per lesson in order
                    return None, exc

            return self._wrap_task(run)

        def lesson_task(block: _ExtractionBlock) -> Callable[[], Any]:
            """Bind one per-lesson extraction call to a worker-thread task."""

            def run() -> tuple[list[ExtractedTopic] | None, Exception | None]:
                try:
                    return (
                        self._extract_one_lesson(
                            block.source_id,
                            block.text,
                            subject=subject,
                            max_content_chars=content_cap,
                            max_research_terms=research_cap,
                            page_start=block.page_start,
                            page_end=block.page_end,
                        ),
                        None,
                    )
                except (ConfigError, BuildCancelled):
                    raise
                except Exception as exc:
                    return None, exc

            return self._wrap_task(run)

        units: list[tuple[str, Any]] = []
        tasks: list[Callable[[], Any]] = []
        for chunk in chunks:
            units.append(("batch", chunk))
            tasks.append(batch_task(chunk))
        for block in (*oversized, *separate):
            units.append(("lesson", block))
            tasks.append(lesson_task(block))

        total_units = max(1, len(units))
        unit_done = 0
        self._emit(
            "extract",
            0,
            total_units,
            f"Extracting topics from {lesson_count} lesson(s)",
        )

        def commit_unit(index: int, outcome: Any) -> None:
            """Apply one completed unit in the original dispatch sequence."""
            nonlocal unit_done
            self._check_cancelled()
            kind, payload = units[index]
            if kind == "batch":
                chunk: list[_ExtractionBlock] = payload
                result, error = outcome
                batch_topics: list[ExtractedTopic] = []
                if error is not None:
                    logger.warning(
                        "batched extraction failed; falling back per lesson",
                        exc_info=(type(error), error, error.__traceback__),
                    )
                else:
                    try:
                        batch_topics = self._parse_extracted(result, chunk, default_source=None)
                    except Exception:  # parse failure also falls back per lesson
                        logger.warning(
                            "batched extraction failed; falling back per lesson",
                            exc_info=True,
                        )
                self._check_cancelled()
                if batch_topics:
                    extracted.extend(batch_topics)
                    self._unsaved_source_ids.extend(block.source_id for block in chunk)
                else:
                    for block in chunk:
                        self._check_cancelled()
                        extract_lesson(block)
            else:
                block = payload
                source_id = block.source_id
                _topics, error = outcome
                if error is not None:
                    failures.append(error)
                    self._report_failure(source_id)
                    if len(failures) >= _MAX_DEAD_CALLS and not extracted:
                        raise PermanentError(f"topic extraction keeps failing: {error}") from error
                    logger.error(
                        "topic extraction failed for %s; it contributes no topics",
                        source_id,
                        exc_info=(type(error), error, error.__traceback__),
                    )
                else:
                    extracted.extend(_topics or [])
                    self._unsaved_source_ids.append(source_id)
            unit_done += 1
            self._emit(
                "extract",
                unit_done,
                total_units,
                f"Extracting topics ({unit_done}/{total_units})",
            )

        run_ordered_parallel(tasks, max_workers=parallel_cap, on_result=commit_unit)
        if failures and not extracted:
            # Reporting "0 topics" as a finished build hides the real problem.
            raise PermanentError(
                f"no topics could be extracted from {lesson_count} lesson(s): {failures[-1]}"
            ) from failures[-1]
        if extracted:
            logger.info("extracted %d topic(s) from %d lesson(s)", len(extracted), lesson_count)
        return [
            ExtractedTopic(
                key=f"x{index}",
                title=topic.title,
                summary=topic.summary,
                source_id=topic.source_id,
                subtopics=topic.subtopics,
                excerpt=topic.excerpt,
                learning_objectives=topic.learning_objectives,
                prerequisites=topic.prerequisites,
            )
            for index, topic in enumerate(extracted, start=1)
        ]
