"""Course assembly: merge source topics, order the outline, and run services.

One batch, one send: the batch's lessons go out together as numbered whole
contents (``1. ...``, ``2. ...``); the model returns the batch's major
canonical curriculum topics (grouping related lessons, never one topic per
lesson mechanically), each with at most three major subtopics that echo the
lesson number they came from, and the app maps numbers back to sources. A
failed batch call falls back to per-lesson calls. Optional keyless web
reference lookups (subject context plus model-requested term lookups) help
name unfamiliar concepts with standard terminology without ever adding
material the lessons do not teach. Batch 1 creates the course topics; later
batches merge new subtopics into them (topic match, then subtopic union).
Only touched topics regenerate notes/quiz, with the previous notes/questions
handed to the model to revise and extend.

Prompt-version migrations: extraction markers carry the prompt version; a
course whose sources were extracted with an older prompt is rebuilt from
scratch (old topics, notes, and questions cleared, all sources re-extracted)
so stale slipshod topics never linger. Notes generated with an older prompt
version also regenerate on the next build.

The build is idempotent: merging only processes unextracted sources, notes
are upserted per topic, and quiz generation regenerates questions for topics
touched by this merge (deleting the now-stale ones first) while leaving
untouched topics' questions alone. Extraction lives in ``courses.extraction``;
merging and ordering live in ``courses.merger`` and ``courses.outline``;
notes and quiz details live in ``notes.generator`` and ``quiz.generator``.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Iterable, Iterator, Sequence
from concurrent.futures import FIRST_EXCEPTION, Future, ThreadPoolExecutor, wait
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from itertools import batched
from typing import Any, TypeVar, cast

from ..domain.enums import QuestionOrigin
from ..domain.errors import BuildCancelled, ConfigError
from ..domain.models import CourseTopic, Note, Question, SourceCitation
from ..llm.prompts import PROMPT_VERSION
from ..llm.schemas import ContentTopicsSchema
from ..notes.generator import generate_note, generate_notes_batch
from ..ports.llm import LLMPort, Message
from ..ports.research import Researcher
from ..quiz.generator import (
    dedupe_against_bank,
    generate_extension_questions,
    generate_gap_questions,
    generate_questions,
    generate_questions_batch,
)
from ..storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from .extraction import (
    _GENERIC_SUBJECT_WORDS as _GENERIC_SUBJECT_WORDS,
)
from .extraction import (
    _MAX_BATCH_CHARS,
    _MAX_CONTENT_CHARS,
    _MAX_RESEARCH_TERMS,
    _WORD,
    LessonExtractor,
)
from .extraction import (
    _meaningful_subject as _meaningful_subject,
)
from .extraction import (
    _mmss as _mmss,
)
from .merger import (
    AUTO_LINK,
    JUDGE_LINK,
    MAX_LINKS,
    ExtractedTopic,
    merge_extracted_topics,
)
from .outline import order_topics
from .parallel import MAX_PARALLEL_HTTP_CALLS, run_ordered_parallel

logger = logging.getLogger(__name__)
T = TypeVar("T")
BuildProgressCallback = Callable[[str, int, int, str], None]
# Optional hook on a progress callable: cumulative unique failed/skipped items.
CountsCallback = Callable[[int, int], None]
# Topics per batched quiz call: big enough to amortize calls, bounded so one
# truncated response can never lose a whole batch of output.
_BATCH_TOPICS = 10
# Deep notes (sections + worked examples) are output-heavy, so their chunks
# are smaller to stay inside request timeouts and avoid truncated JSON.
_NOTES_BATCH_TOPICS = 4
# Keep full-text note/quiz batches within a safe combined context budget.
_MAX_BATCH_EXCERPT_CHARS = 240_000
# Concurrent build HTTP calls per stage. LLM calls are blocking network I/O
# (threads release the GIL), so a shared cap of 50 overlaps long PDF chunk and
# topic batches while keeping connection/thread use bounded. Writes, progress,
# and fallbacks still commit strictly in original sequence on the stage thread.
_PARALLEL_CALLS = MAX_PARALLEL_HTTP_CALLS
_PARALLEL_NOTES = MAX_PARALLEL_HTTP_CALLS
_PARALLEL_EXTRACT = MAX_PARALLEL_HTTP_CALLS


def _batch_prepared(
    items: Sequence[tuple[CourseTopic, dict[str, str], Any]],
    max_topics: int,
    max_chars: int,
) -> list[list[tuple[CourseTopic, dict[str, str], Any]]]:
    """Split prepared (topic, excerpts, existing) items by count and context size."""
    batches: list[list[tuple[CourseTopic, dict[str, str], Any]]] = []
    current: list[tuple[CourseTopic, dict[str, str], Any]] = []
    chars = 0
    for item in items:
        item_chars = sum(len(value) for value in item[1].values())
        if current and (len(current) >= max_topics or chars + item_chars > max_chars):
            batches.append(current)
            current = []
            chars = 0
        current.append(item)
        chars += item_chars
    if current:
        batches.append(current)
    return batches


@dataclass(frozen=True)
class BuildReport:
    """What one build produced, shown in the UI and asserted in tests."""

    topics: int
    notes: int
    questions: int


@dataclass
class _BuildContext:
    """Per-call progress/cancel callbacks isolated from concurrent runs.

    Worker threads spawned for notes/quiz receive the same context instance so
    one failed stage can set ``local_cancel`` and stop its sibling promptly.
    Unique item keys keep batched retries from double-counting failed/skipped
    work in the optional counts callback.
    """

    progress: BuildProgressCallback | None = None
    cancelled: Callable[[], bool] | None = None
    local_cancel: threading.Event = field(default_factory=threading.Event)
    report_counts: CountsCallback | None = None
    failed_items: set[str] = field(default_factory=set)
    skipped_items: set[str] = field(default_factory=set)
    counts_lock: threading.Lock = field(default_factory=threading.Lock)


class CourseBuilder:
    """Turns per-source topics into merged topics, notes, and quiz questions."""

    def __init__(
        self,
        topics: TopicRepository,
        notes: NotesRepository,
        questions: QuestionRepository,
        llm: LLMPort,
        questions_per_topic: int = 3,
        *,
        merge_auto_link: float = AUTO_LINK,
        merge_judge_link: float = JUDGE_LINK,
        merge_max_links: int = MAX_LINKS,
        outline_mode: str = "deterministic",
        segments: SegmentRepository | None = None,
        sources: SourceRepository | None = None,
        courses: CourseRepository | None = None,
        researcher: Researcher | None = None,
    ) -> None:
        self._topics = topics
        self._notes = notes
        self._questions = questions
        self._llm = llm
        self._questions_per_topic = questions_per_topic
        self._merge_auto_link = merge_auto_link
        self._merge_judge_link = merge_judge_link
        self._merge_max_links = merge_max_links
        self._outline_mode = outline_mode
        self._segments = segments
        self._sources = sources
        self._courses = courses
        self._researcher = researcher
        # Web subject reference is cached per builder instance so batches do
        # not re-query the same subject.
        self._reference_cache: dict[str, str] = {}
        # Thread-local context keeps progress/cancel callbacks per call instead
        # of mutating shared builder state across concurrent invocations.
        self._run_state = threading.local()
        # Extraction logic is composed so this class only orchestrates stages;
        # bound callbacks keep thread-local progress/cancel behavior intact.
        self._extractor = LessonExtractor(
            topics,
            llm,
            segments=segments,
            sources=sources,
            courses=courses,
            researcher=researcher,
            # Look callbacks up through the builder each time so patching a
            # builder hook stays effective after construction.
            check_cancelled=lambda: self._check_cancelled(),
            emit=lambda stage, completed, total, message: self._emit(
                stage, completed, total, message
            ),
            report_failure=lambda source_id: self._record_items(failed=(f"extract:{source_id}",)),
            reference_cache=self._reference_cache,
            wrap_task=lambda task: self._bind_context(task),
        )

    def _run_context(self) -> _BuildContext | None:
        """Return the current thread's active build context, if any."""
        return getattr(self._run_state, "context", None)

    @contextmanager
    def _run_scope(
        self,
        progress: BuildProgressCallback | None,
        cancelled: Callable[[], bool] | None,
    ) -> Iterator[_BuildContext]:
        """Install isolated progress/cancel callbacks for one builder call."""
        counts_sink = getattr(progress, "report_counts", None)
        context = _BuildContext(
            progress=progress,
            cancelled=cancelled,
            report_counts=cast(CountsCallback, counts_sink) if callable(counts_sink) else None,
        )
        previous = self._run_context()
        self._run_state.context = context
        try:
            yield context
        finally:
            self._run_state.context = previous

    def _bind_context(self, fn: Callable[[], T]) -> Callable[[], T]:
        """Wrap a zero-argument task so it runs with this thread's build context."""
        context = self._run_context()
        if context is None:
            return fn

        def runner() -> T:
            previous = self._run_context()
            self._run_state.context = context
            try:
                return fn()
            finally:
                self._run_state.context = previous

        return runner

    def _submit_with_context(
        self,
        pool: ThreadPoolExecutor,
        context: _BuildContext,
        fn: Callable[..., T],
        *args: Any,
    ) -> Future[T]:
        """Submit a worker that inherits this run's progress/cancel context."""
        return pool.submit(self._bind_context(lambda: fn(*args)))

    def _emit(self, stage: str, completed: int, total: int, message: str) -> None:
        """Report coarse build progress; reporting failures never break a build."""
        context = self._run_context()
        callback = context.progress if context is not None else None
        if callback is None:
            return
        try:
            callback(stage, completed, total, message)
        except Exception:  # progress is best-effort observability
            logger.debug("build progress callback failed", exc_info=True)

    def _record_items(
        self,
        *,
        failed: Iterable[str] = (),
        skipped: Iterable[str] = (),
    ) -> None:
        """Record unique failed/skipped item keys and forward cumulative totals.

        Progress callbacks keep their four-argument contract; a callback may
        additionally expose ``report_counts(failed, skipped)`` to receive the
        running cumulative counts (``BuildManager`` does).
        """
        context = self._run_context()
        if context is None:
            return
        failed_keys = tuple(failed)
        skipped_keys = tuple(skipped)
        if not failed_keys and not skipped_keys:
            return
        with context.counts_lock:
            before = (len(context.failed_items), len(context.skipped_items))
            context.failed_items.update(failed_keys)
            context.skipped_items.update(skipped_keys)
            totals = (len(context.failed_items), len(context.skipped_items))
        if totals == before or context.report_counts is None:
            return
        try:
            context.report_counts(*totals)
        except Exception:  # progress is best-effort observability
            logger.debug("build counts callback failed", exc_info=True)

    def _check_cancelled(self) -> None:
        """Raise ``BuildCancelled`` when the owner or a sibling stage cancelled."""
        context = self._run_context()
        if context is None:
            return
        if context.local_cancel.is_set() or (context.cancelled is not None and context.cancelled()):
            raise BuildCancelled("build cancelled by user")

    def _parallel_notes_quiz(self, course_id: str, touched: set[str]) -> tuple[int, int]:
        """Run notes and quiz in parallel; cancel the sibling on first failure.

        Notes and quiz write different tables, so they can overlap. If either
        future raises, the shared context's ``local_cancel`` event is set before
        waiting so the sibling stops at its next checkpoint instead of running
        every remaining LLM call.
        """
        context = self._run_context() or _BuildContext()
        with ThreadPoolExecutor(max_workers=2) as pool:
            notes_future = self._submit_with_context(
                pool, context, self._generate_notes, course_id, touched
            )
            quiz_future = self._submit_with_context(
                pool, context, self._generate_quiz, course_id, touched
            )
            done, pending = wait([notes_future, quiz_future], return_when=FIRST_EXCEPTION)
            error: BaseException | None = None
            for future in done:
                exc = future.exception()
                if exc is not None:
                    error = exc
                    break
            if error is not None:
                context.local_cancel.set()
                for future in pending:
                    future.cancel()
                with suppress(BaseException):
                    for future in pending:
                        future.result()
                raise error
            return notes_future.result(), quiz_future.result()

    @staticmethod
    def _batch_progress_callback(
        progress: BuildProgressCallback | None,
        batch_index: int,
        total_batches: int,
    ) -> BuildProgressCallback | None:
        """Scale one batch's local progress into overall batch progress."""
        if progress is None:
            return None

        def report(stage: str, completed: int, total: int, message: str) -> None:
            fraction = (
                min(1.0, max(0.0, completed / total)) if total > 0 else (1.0 if completed else 0.0)
            )
            # 100 sub-units per batch keep fractional progress visible while
            # the message carries the human batch and local counters.
            scaled_done = round(((batch_index - 1) + fraction) * 100)
            progress(
                stage,
                scaled_done,
                total_batches * 100,
                f"Batch {batch_index}/{total_batches}: {message}",
            )

        return report

    def build(
        self,
        course_id: str,
        progress: BuildProgressCallback | None = None,
        cancelled: Callable[[], bool] | None = None,
    ) -> BuildReport:
        """Extract topics with the model, merge them, then write notes/quiz.

        There is no mechanical fallback: a source whose extraction fails
        contributes no topics rather than placeholder titles. The web layer
        refuses to start a build without a configured gateway model.

        Args:
            course_id: Course to assemble.
            progress: Optional ``(stage, completed, total, message)`` callback
                for coarse progress reporting (web build dock/progress bar).
            cancelled: Optional predicate returning True when the build should stop.

        Returns:
            Counts of merged topics and of notes/questions produced this run
            (questions actually inserted, after dedupe).
        """
        logger.info("build started for course %s", course_id)
        with self._run_scope(progress, cancelled):
            self._check_cancelled()
            self._emit("extract", 0, 1, "Preparing sources for extraction")
            extracted = self._extract_topics(course_id)
            self._emit("extract", 1, 1, "Topic extraction complete")
            self._check_cancelled()
            touched, note_count, question_count = self._merge_order_generate(course_id, extracted)
            logger.info(
                "build done for course %s: touched=%d notes=%d questions=%d",
                course_id,
                len(touched),
                note_count,
                question_count,
            )
            return BuildReport(
                topics=len(self._topics.course_topics(course_id)),
                notes=note_count,
                questions=question_count,
            )

    def build_in_batches(
        self,
        course_id: str,
        batch_size: int = 10,
        cancelled: Callable[[], bool] | None = None,
        progress: BuildProgressCallback | None = None,
    ) -> BuildReport:
        """Assemble the course batch by batch (e.g. 10 lessons at a time).

        Batch 1 creates the course topics (each lesson yields 1-2 topics
        with subtopics); every later batch extracts its lessons' topics and
        merges them into what exists — matching topics absorb the new
        subtopics, new subjects become new topics. Only touched topics
        regenerate notes/quiz, and those calls receive the existing
        notes/questions so new content merges into them instead of
        starting over. Course topics become visible after every batch.

        Args:
            course_id: Course to assemble.
            batch_size: Sources per batch; must be >= 1.
            cancelled: Optional predicate returning True when the build should stop.
            progress: Optional ``(stage, completed, total, message)`` callback;
                values are scaled across all batches and messages are prefixed
                with ``Batch i/N:``.

        Returns:
            The same BuildReport as :meth:`build`, after the last batch.

        Raises:
            ValueError: ``batch_size`` is not positive.
        """
        if batch_size < 1:
            raise ValueError("batch_size must be >= 1")
        with self._run_scope(None, cancelled) as context:
            self._check_cancelled()
            if self._sources is not None:
                ordered = [source.id for source in self._sources.list(course_id)]
            elif self._segments is not None:
                ordered = list(self._segments.source_ids_with_text(course_id))
            else:
                ordered = []
            total_batches = max(1, -(-len(ordered) // batch_size))
            notes_total = 0
            questions_total = 0
            for index, chunk in enumerate(batched(ordered, batch_size), start=1):
                self._check_cancelled()
                context.progress = self._batch_progress_callback(progress, index, total_batches)
                try:
                    extracted = self._extract_topics(course_id, only_source_ids=set(chunk))
                    self._check_cancelled()
                    touched, notes, questions = self._merge_order_generate(course_id, extracted)
                finally:
                    context.progress = None
                notes_total += notes
                questions_total += questions
                logger.info(
                    "batch %d/%d done for course %s: %d source(s), touched=%d, topics=%d",
                    index,
                    total_batches,
                    course_id,
                    len(chunk),
                    len(touched),
                    len(self._topics.course_topics(course_id)),
                )
            return BuildReport(
                topics=len(self._topics.course_topics(course_id)),
                notes=notes_total,
                questions=questions_total,
            )

    def regenerate(
        self,
        course_id: str,
        progress: BuildProgressCallback | None = None,
        cancelled: Callable[[], bool] | None = None,
    ) -> BuildReport:
        """Regenerate notes and quiz for existing topics without re-extracting.

        Keeps sources, topics, and outline untouched: no extraction, merge, or
        outline calls run, and no from-scratch reset happens. Every existing
        topic with subtopics gets its notes and quiz questions rewritten by
        the current model, with prior notes/questions passed as revision
        context. Used by the UI "Regenerate" action to move a built course to
        another model.

        Args:
            course_id: Course whose generated notes and quiz should be regenerated.
            progress: Optional ``(stage, completed, total, message)`` callback.
            cancelled: Optional predicate returning True to stop at checkpoints.

        Returns:
            Counts of retained topics and regenerated notes/questions.

        Raises:
            BuildCancelled: The cancel predicate fired at a checkpoint.
        """
        logger.info("regenerate build started for course %s", course_id)
        with self._run_scope(progress, cancelled):
            self._check_cancelled()
            topics = self._topics.course_topics(course_id)
            touched = {topic.id for topic in topics}
            note_count, question_count = self._parallel_notes_quiz(course_id, touched)
            logger.info(
                "regenerate build done for course %s: notes=%d questions=%d",
                course_id,
                note_count,
                question_count,
            )
            return BuildReport(topics=len(topics), notes=note_count, questions=question_count)

    def _merge_order_generate(
        self, course_id: str, extracted: Sequence[ExtractedTopic]
    ) -> tuple[set[str], int, int]:
        """Merge extracted topics, order the outline, regenerate touched work.

        Only topics touched by this merge regenerate notes/questions, and
        those calls receive the existing notes/questions so new evidence is
        merged into them rather than replacing them blind. Notes and quiz
        run concurrently: both read the merged topics but write different
        tables (notes vs questions), so neither waits on the other — wall
        time is the slower stage, not the sum.
        """
        self._check_cancelled()
        self._emit("merge", 0, 1, "Merging topics across sources")
        touched = merge_extracted_topics(
            self._topics,
            self._llm,
            course_id,
            extracted,
            auto_link=self._merge_auto_link,
            judge_link=self._merge_judge_link,
            max_links=self._merge_max_links,
            topic_excerpts=self._match_excerpts(course_id, extracted),
            ground_refs=self._ground_ref if self._segments is not None else None,
        )
        # Pending work first, then the source markers: an interruption between
        # the two repeats an extraction, it never skips unfinished topics.
        self._topics.add_pending_work(touched)
        self._extractor.mark_sources_saved()
        self._emit("merge", 1, 1, "Topics merged")
        self._check_cancelled()
        self._emit("outline", 0, 1, "Ordering the course outline")
        order_topics(
            self._topics,
            course_id,
            llm=self._llm if self._outline_mode == "llm" else None,
        )
        self._emit("outline", 1, 1, "Outline ready")
        self._check_cancelled()
        note_count, question_count = self._parallel_notes_quiz(course_id, touched)
        return (touched, note_count, question_count)

    def _topic_excerpts(self, topic: CourseTopic) -> dict[str, str]:
        """Full source context per source the topic draws on for notes/quizzes.

        Media send the complete transcript/OCR text (all subtitles). Books/text
        send the full ~50-page/~80k-character extraction chunk(s) containing
        the topic's referenced pages, with no 6000-character truncation.
        Empty when no segment repository is wired.
        """
        if self._segments is None:
            return {}
        excerpts: dict[str, str] = {}
        for source_id in topic.source_ids:
            pages = {
                ref.page
                for subtopic in topic.subtopics
                for ref in subtopic.refs
                if ref.source_id == source_id and ref.page is not None
            }
            text = self._extractor.source_context_text(source_id, pages=pages or None)
            if text:
                excerpts[source_id] = text
        return excerpts

    def _match_excerpts(
        self, course_id: str, extracted: Sequence[ExtractedTopic]
    ) -> dict[str, str]:
        """Content excerpts for the match proposal call, keyed by topic id.

        Extracted topics key by their ephemeral key (a slice of their own
        lesson's content); existing course topics key by real id (joined
        per-source excerpts) — so the model matches on substance, not on
        series-style titles.
        """
        excerpts: dict[str, str] = {
            topic.key: topic.excerpt[:800] for topic in extracted if topic.excerpt
        }
        for topic in self._topics.course_topics(course_id):
            joined = " ".join(self._topic_excerpts(topic).values())
            joined = " ".join(joined.split())[:800]
            if joined:
                excerpts[topic.id] = joined
        return excerpts

    def _full_content(self, source_id: str) -> tuple[str, bool]:
        """Compatibility delegate for loading one lesson's whole text."""
        return self._extractor._full_content(source_id)

    def _ground_ref(self, source_id: str, claim: str) -> SourceCitation | None:
        """Compatibility delegate grounding one subtopic claim in its source."""
        return self._extractor._ground_ref(source_id, claim)

    def _split_content(self, text: str) -> list[str]:
        """Compatibility delegate splitting long lesson text into blocks."""
        return self._extractor._split_content(text, max_chars=_MAX_CONTENT_CHARS)

    def _subject(self, course_id: str) -> str:
        """Compatibility delegate returning the meaningful course subject hint."""
        return self._extractor._subject(course_id)

    def _research_reference(self, subject: str, context: str) -> str:
        """Compatibility delegate resolving cached web reference notes."""
        return self._extractor._research_reference(subject, context)

    def _lookup_terms(self, terms: Sequence[str]) -> str:
        """Compatibility delegate resolving model-requested research terms."""
        return self._extractor._lookup_terms(terms, max_terms=_MAX_RESEARCH_TERMS)

    def _complete_extraction(
        self,
        build_messages: Callable[[str, bool], list[Message]],
        subject: str,
        context_text: str,
    ) -> ContentTopicsSchema:
        """Compatibility delegate running one combined extraction call."""
        return self._extractor._complete_extraction(
            build_messages,
            subject,
            context_text,
            max_research_terms=_MAX_RESEARCH_TERMS,
        )

    def _parse_extracted(
        self,
        result: ContentTopicsSchema,
        lessons: Sequence[tuple[str, str]],
        *,
        default_source: int | None,
    ) -> list[ExtractedTopic]:
        """Compatibility delegate mapping an extraction response onto lessons."""
        return self._extractor._parse_extracted(result, lessons, default_source=default_source)

    def _extract_one_lesson(
        self, source_id: str, text: str, subject: str = ""
    ) -> list[ExtractedTopic]:
        """Compatibility delegate for the single-lesson extraction path."""
        return self._extractor._extract_one_lesson(
            source_id,
            text,
            subject,
            max_content_chars=_MAX_CONTENT_CHARS,
            max_research_terms=_MAX_RESEARCH_TERMS,
        )

    def _extract_topics(
        self, course_id: str, only_source_ids: set[str] | None = None
    ) -> list[ExtractedTopic]:
        """Compatibility delegate extracting topics for a lesson batch.

        Passes this module's caps so monkeypatching the constants on
        ``courses.build`` keeps affecting extraction exactly as before the
        extraction logic moved.
        """
        return self._extractor._extract_topics(
            course_id,
            only_source_ids,
            max_batch_chars=_MAX_BATCH_CHARS,
            max_content_chars=_MAX_CONTENT_CHARS,
            max_research_terms=_MAX_RESEARCH_TERMS,
            max_parallel=_PARALLEL_EXTRACT,
        )

    def _generate_notes(self, course_id: str, touched: set[str]) -> int:
        """Notes for touched topics (and any topic missing/outdated notes).

        Notes run in bounded batches (four topics per call because deep notes
        are output-heavy), up to ``_PARALLEL_NOTES`` calls in flight. Batches
        may finish out of order, but their notes/progress are committed in
        original topic-batch sequence on the stage thread. One truncated
        response only costs its chunk, which falls back to per-topic calls.
        Manually edited notes (``edited_at``) are skipped before any model call
        so the build spends no tokens on output that ``NotesRepository.upsert``
        would discard anyway.
        """
        # Include topics an interrupted earlier build left unfinished.
        touched = touched | self._topics.pending_topic_ids(course_id, "notes")
        existing_notes = self._notes.list_for_course(course_id)
        manual_ids = self._notes.manual_topic_ids(course_id)
        skipped_manual = 0
        todo: list[CourseTopic] = []
        for topic in self._topics.course_topics(course_id):
            # Topics without subtopics carry no evidence to write from.
            if not topic.subtopics:
                continue
            existing = existing_notes.get(topic.id)
            # Learner edits are preserved across rebuilds; never send them to
            # the model only to have the manual-edit guard throw the result away.
            if topic.id in manual_ids or (existing is not None and existing.edited_at is not None):
                skipped_manual += 1
                self._record_items(skipped=(f"notes:{topic.id}",))
                self._topics.clear_pending_work(topic.id, "notes")
                continue
            # Untouched topics with current notes need no model call; notes
            # from an older prompt version regenerate so prompt improvements
            # reach existing courses on the next build.
            if topic.id in touched or existing is None or existing.prompt_version != PROMPT_VERSION:
                todo.append(topic)

        def _one(topic: CourseTopic) -> int:
            self._notes.upsert(
                generate_note(
                    topic,
                    self._llm,
                    excerpts=self._topic_excerpts(topic),
                    existing_note=existing_notes.get(topic.id),
                )
            )
            return 1

        if skipped_manual:
            logger.info(
                "course %s: skipped %d manually edited note(s) during note generation",
                course_id,
                skipped_manual,
            )
        todo_count = len(todo)
        if todo_count == 0:
            self._emit("notes", 1, 1, "Notes already up to date")
            return 0
        self._emit("notes", 0, todo_count, f"Writing notes (0/{todo_count})")
        count = 0
        done = 0
        # Database reads happen here so worker threads only talk to the model.
        prepared_notes = [
            (topic, self._topic_excerpts(topic), existing_notes.get(topic.id)) for topic in todo
        ]
        batches = _batch_prepared(prepared_notes, _NOTES_BATCH_TOPICS, _MAX_BATCH_EXCERPT_CHARS)

        def _write_batch(
            items: list[tuple[CourseTopic, dict[str, str], Note | None]],
        ) -> dict[str, Note]:
            """Notes for one batch; an unusable answer falls back per topic."""
            try:
                return generate_notes_batch(items, self._llm)
            except ConfigError:
                raise
            except Exception:  # whole chunk falls back to per-topic calls
                logger.warning("batched notes failed; falling back per topic", exc_info=True)
                return {}

        def _batch_task(
            items: list[tuple[CourseTopic, dict[str, str], Note | None]],
        ) -> Callable[[], dict[str, Note]]:
            """Bind one note batch to a context-aware worker task."""
            return self._bind_context(lambda: _write_batch(items))

        def _commit_batch(index: int, built: dict[str, Note]) -> None:
            """Write one batch in sequence after every earlier batch is done."""
            nonlocal count, done
            self._check_cancelled()
            for topic, _excerpts, _existing in batches[index]:
                self._check_cancelled()
                note = built.get(topic.id)
                if note is None:
                    try:
                        count += _one(topic)
                    except (ConfigError, BuildCancelled):
                        raise
                    except Exception:
                        self._record_items(failed=(f"notes:{topic.id}",))
                        raise
                else:
                    self._notes.upsert(note)
                    count += 1
                self._topics.clear_pending_work(topic.id, "notes")
                done += 1
            self._emit("notes", done, todo_count, f"Writing notes ({done}/{todo_count})")

        run_ordered_parallel(
            [_batch_task(items) for items in batches],
            max_workers=_PARALLEL_NOTES,
            on_result=_commit_batch,
        )
        return count

    def _generate_quiz(self, course_id: str, touched: set[str]) -> int:
        """Fresh questions for touched topics; first questions for new topics.

        touched topics have their untouched previous questions replaced after
        the new set validates, because they were generated against the pre-merge
        subtopics; edited, flagged, or answered ones stay. Existing questions
        are handed to the model to revise. Batched calls and per-topic fallback
        calls overlap up to ``_PARALLEL_CALLS`` workers, while finishing
        (dedupe/delete/insert/progress) commits strictly in batch and topic
        sequence on the stage thread.
        Untouched topics that already have questions are left alone
        (idempotent rebuilds).
        """
        # Include topics an interrupted earlier build left unfinished.
        touched = touched | self._topics.pending_topic_ids(course_id, "quiz")
        counts = self._questions.counts_for_course(course_id)
        origin = QuestionOrigin.VIDEO
        todo = [
            topic
            for topic in self._topics.course_topics(course_id)
            if not (topic.id not in touched and counts.get(topic.id, 0) > 0) and topic.subtopics
        ]

        def _existing_for(topic: CourseTopic) -> list[Question]:
            if topic.id not in touched:
                return []
            return [
                question
                for question in self._questions.list_for_course(course_id)
                if question.topic_id == topic.id
            ]

        # Question embeddings of this run; only the stage thread touches them.
        vectors: dict[str, Sequence[float]] = {}

        def _finish(topic: CourseTopic, questions: list[Question]) -> int:
            # Near-duplicate (reworded) questions survive the exact content
            # hash; embedding dedupe against the current bank catches them.
            # Rows about to be replaced are left out of the comparison, or the
            # new set would be dropped as a copy of the old one.
            bank = self._questions.list_for_course(course_id)
            if topic.id in touched:
                replaced = self._questions.replaceable_ids(topic.id)
                bank = [question for question in bank if question.id not in replaced]
            questions = dedupe_against_bank(questions, bank, self._llm, vectors=vectors)
            if not questions:
                # Nothing usable was generated: an old quiz beats no quiz.
                return 0
            if topic.id in touched:
                self._questions.delete_for_topic(topic.id, preserve_manual=True)
            return self._questions.add_many(questions, PROMPT_VERSION)

        def _generate_one(
            item: tuple[CourseTopic, dict[str, str], Sequence[Question] | None],
        ) -> list[Question]:
            """Questions for one prepared topic (worker-thread safe: LLM only).

            Inputs are precomputed on the main thread (excerpts, existing
            questions), so workers never touch the database; all writes
            stay in ``_finish`` on the main thread.
            """
            topic, excerpts, existing = item
            return generate_questions(
                course_id,
                topic,
                self._llm,
                self._questions_per_topic,
                origin=origin,
                excerpts=excerpts,
                existing_questions=existing,
            )

        todo_count = len(todo)
        if todo_count == 0:
            self._emit("quiz", 1, 1, "Quiz bank already up to date")
            return 0
        self._emit("quiz", 0, todo_count, f"Writing quiz questions (0/{todo_count})")
        total = 0
        done = 0
        prepared_quiz = [
            (topic, self._topic_excerpts(topic), _existing_for(topic) or None) for topic in todo
        ]
        batches = _batch_prepared(prepared_quiz, _BATCH_TOPICS, _MAX_BATCH_EXCERPT_CHARS)

        def _batch_task(
            items: list[tuple[CourseTopic, dict[str, str], Sequence[Question] | None]],
        ) -> Callable[[], dict[str, list[Question]]]:
            """Bind one quiz batch to a worker task; failures return empty."""

            def run() -> dict[str, list[Question]]:
                try:
                    return generate_questions_batch(
                        course_id, items, self._llm, self._questions_per_topic, origin=origin
                    )
                except Exception:  # whole chunk falls back per-topic calls
                    logger.warning("batched quiz failed; falling back per topic", exc_info=True)
                    return {}

            return self._bind_context(run)

        def _fallback_task(
            item: tuple[CourseTopic, dict[str, str], Sequence[Question] | None],
        ) -> Callable[[], list[Question]]:
            """Bind one per-topic quiz fallback to a worker task."""
            return self._bind_context(lambda: _generate_one(item))

        def _commit_batch(index: int, built: dict[str, list[Question]]) -> None:
            """Finish one quiz batch in sequence after every earlier batch."""
            nonlocal total, done
            self._check_cancelled()
            items = batches[index]
            chunk = [item[0] for item in items]
            missing = [item for item in items if not built.get(item[0].id)]
            if missing:
                generated: list[list[Question]] = []

                def _collect(_index: int, questions: list[Question]) -> None:
                    generated.append(questions)

                # Parallel fallback: generation overlaps across workers; finish
                # (delete/dedupe/insert) stays sequential below in chunk order.
                run_ordered_parallel(
                    [_fallback_task(item) for item in missing],
                    max_workers=_PARALLEL_CALLS,
                    on_result=_collect,
                )
                for (topic, _excerpts, _existing), questions in zip(
                    missing, generated, strict=True
                ):
                    built[topic.id] = questions
            self._check_cancelled()
            for topic in chunk:
                self._check_cancelled()
                total += _finish(topic, built[topic.id])
                self._topics.clear_pending_work(topic.id, "quiz")
                done += 1
            self._emit("quiz", done, todo_count, f"Writing quiz questions ({done}/{todo_count})")

        run_ordered_parallel(
            [_batch_task(items) for items in batches],
            max_workers=_PARALLEL_CALLS,
            on_result=_commit_batch,
        )
        return total

    def preview_topic_regenerate(
        self, course_id: str, topic_id: str, instruction: str
    ) -> dict[str, Any]:
        """Generate proposed note/questions for one topic without writing anything.

        Args:
            course_id: Owning course.
            topic_id: Topic to regenerate.
            instruction: Required learner rewrite request describing how the
                regenerated note should read; blank is rejected.

        Returns:
            Dict with ``topic``, ``current_note``, ``current_questions``,
            ``proposed_note``, and ``proposed_questions``.

        Raises:
            LookupError: Topic does not belong to the course.
            ValueError: Topic has no subtopics/evidence to regenerate from or
                the rewrite instruction is blank.
        """
        topic = next(
            (item for item in self._topics.course_topics(course_id) if item.id == topic_id),
            None,
        )
        if topic is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        if not topic.subtopics:
            raise ValueError("topic has no source subtopics to regenerate from")
        clean_instruction = instruction.strip()
        if not clean_instruction:
            raise ValueError("describe how you want this topic rewritten before regenerating")
        existing_note = self._notes.get(topic_id)
        existing_questions = [
            question
            for question in self._questions.list_for_course(course_id)
            if question.topic_id == topic_id
        ]
        excerpts = self._topic_excerpts(topic)
        proposed_note = generate_note(
            topic,
            self._llm,
            excerpts=excerpts,
            existing_note=existing_note,
            instruction=clean_instruction[:2000],
        )
        proposed_questions = generate_questions(
            course_id,
            topic,
            self._llm,
            self._questions_per_topic,
            origin=QuestionOrigin.VIDEO,
            excerpts=excerpts,
            existing_questions=existing_questions or None,
        )
        return {
            "topic": topic,
            "current_note": existing_note,
            "current_questions": existing_questions,
            "proposed_note": proposed_note,
            "proposed_questions": proposed_questions,
        }

    def extend(self, course_id: str, focus: str, count: int = 3) -> int:
        """Generate extra questions about a focus area, beyond the sources.

        Questions are tagged ``origin=extension`` and carry no citation because
        they are not grounded in a specific source location. When a segment
        repository is available, evidence is retrieved from real timeline
        segments matching the focus; the citation is still withheld.

        Args:
            course_id: Course to extend.
            focus: Free-text topic to generate questions about.
            count: Number of questions requested.

        Returns:
            Number of questions actually inserted.

        Raises:
            ValueError: The course has no built topics yet.
        """
        topics = self._topics.course_topics(course_id)
        if not topics:
            raise ValueError("no topics yet; build the course first")
        topic = self._best_topic(topics, focus)
        source_ids = sorted({sid for sub in topic.subtopics for sid in sub.covered_by})
        evidence = self._retrieve_evidence(source_ids, focus)
        questions = generate_extension_questions(
            course_id, topic, source_ids, focus, count, self._llm, evidence=evidence
        )
        return self._questions.add_many(questions, PROMPT_VERSION)

    def fill_gaps(self, course_id: str, count: int = 2) -> int:
        """Generate questions for ideas that some sources do not cover.

        Args:
            course_id: Course whose per-source note gaps should be filled.
            count: Questions requested per topic with gaps.

        Returns:
            Number of questions actually inserted.
        """
        total = 0
        notes = self._notes.list_for_course(course_id)
        for topic in self._topics.course_topics(course_id):
            note = notes.get(topic.id)
            if note is None:
                continue
            missing = [item for items in note.gaps.values() for item in items]
            if not missing:
                continue
            questions = generate_gap_questions(course_id, topic, missing, count, self._llm)
            total += self._questions.add_many(questions, PROMPT_VERSION)
        return total

    @staticmethod
    def _best_topic(topics: Sequence[CourseTopic], focus: str) -> CourseTopic:
        """The merged topic whose title/summary best matches the focus text."""
        focus_words = set(_WORD.findall(focus.lower()))
        best = topics[0]
        best_score = -1
        for topic in topics:
            words = set(_WORD.findall(f"{topic.title} {topic.summary}".lower()))
            score = len(focus_words & words)
            if score > best_score:
                best, best_score = topic, score
        return best

    def _retrieve_evidence(self, source_ids: list[str], focus: str) -> str | None:
        """Top timeline segments matching ``focus`` by keyword overlap, if any."""
        if self._segments is None:
            return None
        focus_words = set(_WORD.findall(focus.lower()))
        if not focus_words:
            return None
        scored: list[tuple[int, str, str]] = []
        for source_id in source_ids:
            for segment in self._segments.list(source_id):
                overlap = len(focus_words & set(_WORD.findall(segment.text.lower())))
                if overlap:
                    scored.append((overlap, source_id, " ".join(segment.text.split())[:300]))
        scored.sort(key=lambda item: item[0], reverse=True)
        if not scored:
            return None
        return "\n".join(f"[{source_id}] {text}" for _, source_id, text in scored[:20])
