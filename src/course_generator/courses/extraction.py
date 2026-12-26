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
from collections.abc import Callable, Sequence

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
)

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
# (only plausible for books) is split into sequential blocks, one call each.
_MAX_CONTENT_CHARS = 300_000
# Combined batch content cap for the one-batch-one-send extraction call;
# above it the batch falls back to per-lesson calls (recall-preserving).
_MAX_BATCH_CHARS = 600_000
# Model-requested web lookups resolved in one follow-up extraction call.
_MAX_RESEARCH_TERMS = 3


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
        # Web subject reference is cached per extractor/builder instance so
        # batches do not re-query the same subject.
        self._reference_cache: dict[str, str] = (
            reference_cache if reference_cache is not None else {}
        )
        # Sources extracted in memory whose topics are not merged yet.
        self._unsaved_source_ids: list[str] = []

    def mark_sources_saved(self) -> None:
        """Mark extracted sources as done; call only after the merge is stored.

        Marking earlier would make a crash between extraction and merge lose
        those topics for good, because later builds skip marked sources.
        """
        if self._sources is not None:
            for source_id in self._unsaved_source_ids:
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

    def _ground_ref(self, source_id: str, claim: str) -> SourceCitation | None:
        """Locate one subtopic claim in its lesson; return its citation.

        Scores each segment by word overlap with the claim and cites the
        best match (media: ``m:ss`` timestamp; books: page). Falls back to
        the first segment so a claim never loses provenance, and returns
        None only when the source has no segments at all.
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
        words = set(_WORD.findall(claim.lower()))
        best: Segment | None = None
        best_score = -1
        for segment in segments:
            seg_words = set(_WORD.findall(segment.text.lower()))
            score = len(words & seg_words)
            if score > best_score:
                best, best_score = segment, score
        if best is None:
            return None
        if kind is None:  # no source row (offline tests): infer from the segment
            kind = (
                SourceKind.PDF
                if best.kind in (SegmentKind.PDF_TEXT, SegmentKind.TEXT)
                else SourceKind.YOUTUBE_VIDEO
            )
        excerpt = " ".join(best.text.split())[:200]
        if kind is SourceKind.PDF or best.kind in (SegmentKind.PDF_TEXT, SegmentKind.TEXT):
            return SourceCitation(
                source_id=source_id,
                kind=kind,
                page=int(best.locator.page_start or 1),
                excerpt=excerpt,
            )
        return SourceCitation(
            source_id=source_id,
            kind=kind,
            ts=_mmss(best.locator.start_s or 0.0),
            excerpt=excerpt,
        )

    def _split_content(self, text: str, *, max_chars: int | None = None) -> list[str]:
        """Split an over-long lesson into sequential blocks under the cap.

        Only books realistically exceed the cap; each block gets its own
        extraction call and its topics merge downstream like separate
        lessons. Short content passes through as a single block.
        """
        cap = _MAX_CONTENT_CHARS if max_chars is None else max_chars
        if len(text) <= cap:
            return [text]
        blocks: list[str] = []
        current: list[str] = []
        size = 0
        for paragraph in text.split("\n"):
            if current and size + len(paragraph) > cap:
                blocks.append("\n".join(current))
                current, size = [], 0
            current.append(paragraph)
            size += len(paragraph)
        if current:
            blocks.append("\n".join(current))
        return blocks or [text]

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
        if cache_key in self._reference_cache:
            return self._reference_cache[cache_key]
        try:
            reference = self._researcher.reference(subject, context)
        except Exception:  # web lookup is optional, never fatal
            logger.warning(
                "web reference lookup failed for %r", subject or "(content)", exc_info=True
            )
            reference = ""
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
        lessons: Sequence[tuple[str, str]],
        *,
        default_source: int | None,
    ) -> list[ExtractedTopic]:
        """Map a model extraction response onto lessons and dedupe topics.

        Each topic's subtopics carry their own lesson number (falling back to
        the topic's ``source`` and then ``default_source`` for single-lesson
        calls). At most ``MAX_SUBTOPICS_PER_SOURCE`` major subtopics survive per
        lesson/source, but a topic spanning several lessons keeps the distinct
        subtopics from all of them (3 from lesson 1 + 3 from lesson 10 = 6).
        """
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
                if number is None or not 1 <= number <= len(lessons):
                    continue
                source_id = lessons[number - 1][0]
                marker = (" ".join(text.casefold().split()), source_id)
                if marker in seen_text:
                    continue
                if per_source.get(source_id, 0) >= MAX_SUBTOPICS_PER_SOURCE:
                    continue
                seen_text.add(marker)
                per_source[source_id] = per_source.get(source_id, 0) + 1
                subtopics.append(ExtractedSubtopic(text=text, source_id=source_id))
                if number not in used_numbers:
                    used_numbers.append(number)
            if not subtopics and (topic_number is None or not 1 <= topic_number <= len(lessons)):
                continue
            if not used_numbers and topic_number is not None:
                used_numbers = [topic_number]
            primary_number = used_numbers[0]
            primary_source = lessons[primary_number - 1][0]
            excerpt = " ".join(lessons[number - 1][1][:500] for number in used_numbers)[:800]
            parsed.append(
                ExtractedTopic(
                    key="",
                    title=title,
                    summary=summary,
                    source_id=primary_source,
                    subtopics=tuple(subtopics),
                    excerpt=excerpt or lessons[primary_number - 1][1][:800],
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
    ) -> list[ExtractedTopic]:
        """Extract topics from ONE lesson's whole content (fallback path).

        One call per content block; used when the combined batch call fails
        or the batch is too large to send together. Topics come back keyed
        by empty key; the caller re-keys.
        """
        extracted: list[ExtractedTopic] = []
        lessons = [(source_id, text)]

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
    ) -> list[ExtractedTopic]:
        """Extract topics for a whole batch in ONE combined call.

        Lessons go out numbered (``1. ...``, ``2. ...``; whole content, no
        timestamps or ids) and the model returns the batch's major canonical
        curriculum topics with at most three major subtopics each; each
        subtopic echoes its lesson number in ``source`` and the app maps
        numbers back to sources here. If the combined call fails validation,
        each lesson in the batch is retried with its own call. Extracted
        topics are ephemeral — returned to the merge step in memory, never
        persisted. Sources that were already extracted are skipped whatever
        prompt version wrote them. Optional cap overrides let the builder pass
        its module constants (keeping them patchable).
        """
        if self._segments is None:
            return []
        self._unsaved_source_ids = []
        self._check_cancelled()
        batch_cap = _MAX_BATCH_CHARS if max_batch_chars is None else max_batch_chars
        content_cap = _MAX_CONTENT_CHARS if max_content_chars is None else max_content_chars
        research_cap = _MAX_RESEARCH_TERMS if max_research_terms is None else max_research_terms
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
        lessons: list[tuple[str, str]] = []  # (source_id, whole content)
        for source_id in ordered:
            if source_id in extracted_source_ids:
                continue
            text, _is_book = self._full_content(source_id)
            if len(text) >= 40:
                lessons.append((source_id, text))
        if not lessons:
            self._emit("extract", 1, 1, "Sources already extracted")
            return []

        extracted: list[ExtractedTopic] = []
        # Lessons whose own call failed; decides at the end whether this run
        # produced anything at all (see the PermanentError below).
        failures: list[Exception] = []

        def extract_lesson(source_id: str, text: str) -> None:
            """Per-lesson fallback: extract one lesson or log and skip it."""
            try:
                extracted.extend(
                    self._extract_one_lesson(
                        source_id,
                        text,
                        subject=subject,
                        max_content_chars=content_cap,
                        max_research_terms=research_cap,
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
        chunks: list[list[tuple[str, str]]] = []
        pending: list[tuple[str, str]] = []
        pending_size = 0
        oversized: list[tuple[str, str]] = []
        for source_id, text in lessons:
            if len(text) > batch_cap:
                oversized.append((source_id, text))
                continue
            if pending and pending_size + len(text) > batch_cap:
                chunks.append(pending)
                pending, pending_size = [], 0
            pending.append((source_id, text))
            pending_size += len(text)
        if pending:
            chunks.append(pending)
        if len(chunks) > 1:
            logger.info(
                "batch split into %d combined extraction call(s) (%d chars total)",
                len(chunks),
                sum(len(text) for _sid, text in lessons),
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

        total_units = max(1, len(chunks) + len(oversized))
        unit_done = 0
        self._emit(
            "extract",
            0,
            total_units,
            f"Extracting topics from {len(lessons)} lesson(s)",
        )
        for chunk in chunks:
            self._check_cancelled()
            try:
                result = self._complete_extraction(
                    batch_builder([text for _sid, text in chunk]),
                    subject,
                    " ".join(text for _sid, text in chunk),
                    max_research_terms=research_cap,
                )
                batch_topics = self._parse_extracted(result, chunk, default_source=None)
            except (ConfigError, BuildCancelled):
                raise
            except Exception:  # this chunk falls back to per-lesson calls
                logger.warning("batched extraction failed; falling back per lesson", exc_info=True)
                batch_topics = []
            self._check_cancelled()
            if batch_topics:
                extracted.extend(batch_topics)
                self._unsaved_source_ids.extend(source_id for source_id, _text in chunk)
            else:
                for source_id, text in chunk:
                    extract_lesson(source_id, text)
            unit_done += 1
            self._emit(
                "extract",
                unit_done,
                total_units,
                f"Extracting topics ({unit_done}/{total_units})",
            )
        for source_id, text in oversized:
            self._check_cancelled()
            extract_lesson(source_id, text)
            unit_done += 1
            self._emit(
                "extract",
                unit_done,
                total_units,
                f"Extracting topics ({unit_done}/{total_units})",
            )
        if failures and not extracted:
            # Reporting "0 topics" as a finished build hides the real problem.
            raise PermanentError(
                f"no topics could be extracted from {len(lessons)} lesson(s): {failures[-1]}"
            ) from failures[-1]
        if extracted:
            logger.info("extracted %d topic(s) from %d lesson(s)", len(extracted), len(lessons))
        return [
            ExtractedTopic(
                key=f"x{index}",
                title=topic.title,
                summary=topic.summary,
                source_id=topic.source_id,
                subtopics=topic.subtopics,
                excerpt=topic.excerpt,
            )
            for index, topic in enumerate(extracted, start=1)
        ]
