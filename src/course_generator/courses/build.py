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

import hashlib
import logging
import threading
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from itertools import batched
from typing import TYPE_CHECKING, Any, TypeVar, cast

from ..domain.enums import QuestionOrigin
from ..domain.errors import BuildCancelled, ConfigError, CourseGeneratorError
from ..domain.models import CourseTopic, Note, Question, SourceCitation
from ..domain.teaching import detect_subject_strategy
from ..llm.prompts import PROMPT_VERSION
from ..llm.schemas import ContentTopicsSchema
from ..notes.generator import generate_note
from ..notes.validation import validate_generated_note
from ..ports.llm import LLMPort, Message
from ..ports.research import Researcher
from ..quiz.generator import (
    MAX_COVERAGE_RETRIES,
    CoverageReport,
    coverage_report,
    dedupe_against_bank,
    generate_coverage_questions,
    generate_extension_questions,
    generate_gap_questions,
    generate_questions,
    note_to_lesson_text,
    question_target,
)
from ..storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    ReviewDraftRepository,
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

if TYPE_CHECKING:
    from ..review.service import TopicReviewOutcome

logger = logging.getLogger(__name__)
T = TypeVar("T")
R = TypeVar("R")
BuildProgressCallback = Callable[[str, int, int, str], None]
# Optional hook on a progress callable: cumulative unique failed/skipped items.
CountsCallback = Callable[[int, int], None]
# Concurrent build HTTP calls per stage. LLM calls are blocking network I/O
# (threads release the GIL), so a shared cap of 50 overlaps long PDF chunk
# calls and per-topic notes/quiz calls while keeping connection/thread use
# bounded. Each note and quiz request covers exactly one topic; no topic
# batching is used for generation.
_PARALLEL_CALLS = MAX_PARALLEL_HTTP_CALLS
_PARALLEL_NOTES = MAX_PARALLEL_HTTP_CALLS
_PARALLEL_EXTRACT = MAX_PARALLEL_HTTP_CALLS


@dataclass(frozen=True)
class BuildReport:
    """What one build produced, shown in the UI and asserted in tests.

    ``failures`` lists per-topic generation failures as human-readable
    ``stage "topic": reason`` strings so callers can surface which topic failed
    and why while valid sibling topics still complete. ``coverage_gaps`` lists
    unresolved quiz coverage after the bounded retry as ``"topic": ...``
    strings. ``review`` carries the content-review report when review ran, and
    is None when review is disabled.
    """

    topics: int
    notes: int
    questions: int
    failures: tuple[str, ...] = ()
    coverage_gaps: tuple[str, ...] = ()
    review: dict[str, Any] | None = None


@dataclass(frozen=True)
class _NoteOutcome:
    """Result of one per-topic notes worker: a note or a failure reason."""

    note: Note | None = None
    error: str | None = None


@dataclass(frozen=True)
class _QuizOutcome:
    """Result of one per-topic quiz worker: questions or a failure reason."""

    questions: list[Question] | None = None
    error: str | None = None


@dataclass(frozen=True)
class _ReviewOutcome:
    """Result of one per-topic review worker: an outcome or a failure reason."""

    outcome: TopicReviewOutcome | None = None
    error: str | None = None


@dataclass(frozen=True)
class _ReviewItem:
    """Prepared per-topic review input (database reads stay on the main thread)."""

    topic: CourseTopic
    note: Note
    questions: tuple[Question, ...]
    excerpts: dict[str, str]
    manual_note: bool
    manual_question_ids: tuple[str, ...]


@dataclass
class _BuildContext:
    """Per-call progress/cancel callbacks isolated from concurrent runs.

    Worker threads spawned for notes/quiz receive the same context instance so
    per-topic failures are collected with their reasons while valid siblings
    continue. Unique item keys keep retries from double-counting failed/skipped
    work in the optional counts callback. Review state (pre-generation snapshots
    for blocker rollback and aggregated outcomes for the report) lives here so
    batch builds can aggregate across batches.
    """

    progress: BuildProgressCallback | None = None
    cancelled: Callable[[], bool] | None = None
    local_cancel: threading.Event = field(default_factory=threading.Event)
    report_counts: CountsCallback | None = None
    failed_items: set[str] = field(default_factory=set)
    skipped_items: set[str] = field(default_factory=set)
    failures: list[str] = field(default_factory=list)
    coverage_gap_items: set[str] = field(default_factory=set)
    coverage_gaps: list[str] = field(default_factory=list)
    counts_lock: threading.Lock = field(default_factory=threading.Lock)
    review_outcomes: list[tuple[CourseTopic, TopicReviewOutcome]] = field(default_factory=list)
    previous_notes: dict[str, Note] = field(default_factory=dict)
    previous_questions: list[Question] = field(default_factory=list)


class CourseBuilder:
    """Turns per-source topics into merged topics, notes, and quiz questions."""

    def __init__(
        self,
        topics: TopicRepository,
        notes: NotesRepository,
        questions: QuestionRepository,
        llm: LLMPort,
        questions_per_topic: int | None = None,
        *,
        merge_auto_link: float = AUTO_LINK,
        merge_judge_link: float = JUDGE_LINK,
        merge_max_links: int = MAX_LINKS,
        outline_mode: str = "deterministic",
        segments: SegmentRepository | None = None,
        sources: SourceRepository | None = None,
        courses: CourseRepository | None = None,
        researcher: Researcher | None = None,
        review_mode: str = "off",
        review_drafts: ReviewDraftRepository | None = None,
    ) -> None:
        self._topics = topics
        self._notes = notes
        self._questions = questions
        self._llm = llm
        self._review_mode = self._normalize_review_mode(review_mode)
        self._reviewer_model = ""
        # Optional repository for unpublished review drafts; None preserves
        # existing builder construction in tests that do not exercise drafts.
        self._review_drafts = review_drafts
        # None selects adaptive per-topic targets from lesson concepts; an
        # explicit integer keeps a fixed count for callers/tests that need it.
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

    @staticmethod
    def _normalize_review_mode(mode: str | None) -> str:
        """Normalize a review mode to off/standard/thorough; unknown means off."""
        clean = (mode or "").strip().lower()
        return clean if clean in {"off", "standard", "thorough"} else "off"

    def configure_review(self, mode: str = "off", reviewer_model: str = "") -> None:
        """Configure content-review mode and reviewer label for subsequent builds.

        Args:
            mode: ``off``, ``standard``, or ``thorough`` (unknown disables review).
            reviewer_model: Reviewer model id recorded in the review report.
        """
        self._review_mode = self._normalize_review_mode(mode)
        self._reviewer_model = reviewer_model.strip()

    def set_review_mode(self, mode: str) -> None:
        """Set content-review mode while keeping the configured reviewer label."""
        self._review_mode = self._normalize_review_mode(mode)

    def _review_report(self) -> dict[str, Any] | None:
        """Build the review report for this run, or None when review is off."""
        if self._review_mode == "off":
            return None
        context = self._run_context()
        outcomes = list(context.review_outcomes) if context is not None else []
        from ..review.service import build_review_report

        return build_review_report(
            mode=self._review_mode,
            reviewer_model=self._reviewer_model,
            outcomes=outcomes,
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

    def _bind_call(self, fn: Callable[[T], R], arg: T) -> Callable[[], R]:
        """Bind one argument into a context-aware zero-argument worker task."""

        def runner() -> R:
            return fn(arg)

        return self._bind_context(runner)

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

    def _record_failure(self, key: str, reason: str) -> None:
        """Record one failed topic with its reason and forward item counts.

        Args:
            key: Unique stage-prefixed item key such as ``notes:<topic_id>``.
            reason: Human-readable description including topic title and cause.
        """
        context = self._run_context()
        if context is None:
            return
        with context.counts_lock:
            if key in context.failed_items:
                return
            context.failed_items.add(key)
            context.failures.append(reason)
            totals = (len(context.failed_items), len(context.skipped_items))
        if context.report_counts is not None:
            try:
                context.report_counts(*totals)
            except Exception:  # progress is best-effort observability
                logger.debug("build counts callback failed", exc_info=True)

    def _failures(self) -> tuple[str, ...]:
        """Snapshot failure descriptions recorded in the active run context."""
        context = self._run_context()
        if context is None:
            return ()
        with context.counts_lock:
            return tuple(context.failures)

    def _record_coverage_gap(self, key: str, reason: str) -> None:
        """Record one unresolved quiz coverage gap for explicit reporting."""
        context = self._run_context()
        if context is None:
            return
        with context.counts_lock:
            if key in context.coverage_gap_items:
                return
            context.coverage_gap_items.add(key)
            context.coverage_gaps.append(reason)

    def _coverage_gaps(self) -> tuple[str, ...]:
        """Snapshot unresolved coverage reports from the active run context."""
        context = self._run_context()
        if context is None:
            return ()
        with context.counts_lock:
            return tuple(context.coverage_gaps)

    def _failed_topic_ids(self, stage: str) -> set[str]:
        """Topic ids that failed one stage in the active run context."""
        context = self._run_context()
        if context is None:
            return set()
        prefix = f"{stage}:"
        with context.counts_lock:
            return {key[len(prefix) :] for key in context.failed_items if key.startswith(prefix)}

    def _check_cancelled(self) -> None:
        """Raise ``BuildCancelled`` when the owner or a sibling stage cancelled."""
        context = self._run_context()
        if context is None:
            return
        if context.local_cancel.is_set() or (context.cancelled is not None and context.cancelled()):
            raise BuildCancelled("build cancelled by user")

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
                failures=self._failures(),
                coverage_gaps=self._coverage_gaps(),
                review=self._review_report(),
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
                failures=self._failures(),
                coverage_gaps=self._coverage_gaps(),
                review=self._review_report(),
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
            self._snapshot_for_review(course_id)
            # Notes finish (and are validated) before quiz generation reads
            # them as the authoritative lesson.
            note_count = self._generate_notes(course_id, touched)
            self._check_cancelled()
            question_count = self._generate_quiz(course_id, touched)
            if self._review_mode != "off":
                self._check_cancelled()
                self._review_content(course_id, touched)
            logger.info(
                "regenerate build done for course %s: notes=%d questions=%d",
                course_id,
                note_count,
                question_count,
            )
            return BuildReport(
                topics=len(topics),
                notes=note_count,
                questions=question_count,
                failures=self._failures(),
                coverage_gaps=self._coverage_gaps(),
                review=self._review_report(),
            )

    def _merge_order_generate(
        self, course_id: str, extracted: Sequence[ExtractedTopic]
    ) -> tuple[set[str], int, int]:
        """Merge extracted topics, order the outline, then write notes and quiz.

        Only topics touched by this merge (plus outdated notes/questions)
        regenerate, and those calls receive existing notes/questions so new
        evidence is merged rather than replaced blind. Notes run first so quiz
        questions are generated from the finished lesson rather than raw
        source evidence; topics still run in parallel within each stage.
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
        self._snapshot_for_review(course_id)
        note_count = self._generate_notes(course_id, touched)
        self._check_cancelled()
        question_count = self._generate_quiz(course_id, touched)
        if self._review_mode != "off":
            self._check_cancelled()
            self._review_content(course_id, touched)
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

    def _ground_ref(
        self,
        source_id: str,
        claim: str,
        *,
        page_start: int | None = None,
        page_end: int | None = None,
    ) -> SourceCitation | None:
        """Compatibility delegate grounding one subtopic claim in its source."""
        return self._extractor._ground_ref(
            source_id, claim, page_start=page_start, page_end=page_end
        )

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

    def _course_title(self, course_id: str) -> str:
        """Course title used for subject-aware teaching strategy selection."""
        if self._courses is not None:
            try:
                return self._courses.get(course_id).title
            except LookupError:
                return ""
        return ""

    def _strategy_for(self, course_title: str, topic: CourseTopic) -> str:
        """Best-effort teaching strategy for one topic in its course."""
        return detect_subject_strategy(course_title, topic.title)

    @staticmethod
    def _lesson_hash(note: Note) -> str:
        """Stable hash of the finished lesson text used to refresh quiz banks."""
        text = note_to_lesson_text(note)
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    def _generate_notes(self, course_id: str, touched: set[str]) -> int:
        """Notes for touched topics (and any topic missing/outdated notes).

        Every topic gets its own validated LLM call, up to ``_PARALLEL_NOTES``
        calls in flight. Each finished topic is committed immediately on the
        stage thread. A per-topic generation failure records the topic title
        and reason, keeps any previous note/quiz, leaves pending work for a
        later retry, and never discards valid sibling topics. Manually edited
        notes (``edited_at``) are skipped before any model call so the build
        spends no tokens on output that ``NotesRepository.upsert`` would discard
        anyway.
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

        course_title = self._course_title(course_id)
        strategies = {
            topic.id: self._strategy_for(course_title, topic)
            for topic in self._topics.course_topics(course_id)
        }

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
        # Every topic gets its own LLM call; topics run in parallel up to the
        # bounded worker cap, so one stalled request affects one topic only.
        prepared_notes = [
            (
                topic,
                self._topic_excerpts(topic),
                existing_notes.get(topic.id),
                strategies.get(topic.id, "general"),
            )
            for topic in todo
        ]

        def _note_task(
            item: tuple[CourseTopic, dict[str, str], Note | None, str],
        ) -> _NoteOutcome:
            """Generate notes for one topic (worker-thread safe: LLM only)."""
            topic, excerpts, existing, strategy = item
            self._check_cancelled()
            try:
                note = generate_note(
                    topic,
                    self._llm,
                    excerpts=excerpts,
                    existing_note=existing,
                    strategy=strategy,
                )
                return _NoteOutcome(note=note)
            except (ConfigError, BuildCancelled):
                raise
            except CourseGeneratorError as exc:
                # Validation/transient exhaustion is local to this topic; keep
                # valid siblings running and let the commit record the reason.
                return _NoteOutcome(error=str(exc) or type(exc).__name__)

        def _commit_note(index: int, outcome: _NoteOutcome) -> None:
            """Persist one generated note, or record one topic's failure."""
            nonlocal count, done
            self._check_cancelled()
            topic = prepared_notes[index][0]
            self._check_cancelled()
            if outcome.note is None:
                reason = outcome.error or "note generation failed"
                self._record_failure(f"notes:{topic.id}", f'notes "{topic.title}": {reason}')
                # Keep the last good note and any existing quiz; leave the
                # topic eligible for retry on a later build.
                self._topics.add_pending_work([topic.id])
                logger.warning(
                    "course %s topic %s notes failed validation/generation: %s",
                    course_id,
                    topic.id,
                    reason,
                )
            else:
                self._notes.upsert(outcome.note)
                self._topics.clear_pending_work(topic.id, "notes")
                count += 1
            done += 1
            self._emit("notes", done, todo_count, f"Writing notes ({done}/{todo_count})")

        run_ordered_parallel(
            [self._bind_call(_note_task, item) for item in prepared_notes],
            max_workers=_PARALLEL_NOTES,
            on_result=_commit_note,
            preserve_order=False,
        )
        return count

    def _generate_quiz(self, course_id: str, touched: set[str]) -> int:
        """Questions grounded in each topic's finished lesson.

        Notes run before this stage, so every question set is generated from
        the stored lesson plus source evidence. A topic regenerates when it was
        touched by a merge, has pending work, has no questions, or its stored
        questions were generated under an older prompt or a different lesson
        hash (including manual note edits). Replaceable old questions are
        replaced only after the new set validates; edited, flagged, or answered
        ones stay. Adaptive targets come from lesson concepts unless an explicit
        ``questions_per_topic`` was configured.
        """
        # Include topics an interrupted earlier build left unfinished.
        touched = touched | self._topics.pending_topic_ids(course_id, "quiz")
        notes_by_topic = self._notes.list_for_course(course_id)
        topics = [topic for topic in self._topics.course_topics(course_id) if topic.subtopics]
        lesson_hashes = {
            topic.id: self._lesson_hash(notes_by_topic[topic.id])
            for topic in topics
            if topic.id in notes_by_topic
        }
        stale = self._questions.stale_topic_ids(course_id, PROMPT_VERSION, lesson_hashes)
        origin = QuestionOrigin.VIDEO
        # A topic whose notes failed this run must not get a fresh quiz against
        # an old/malformed lesson; leave it pending until a valid note is saved.
        failed_notes = self._failed_topic_ids("notes")
        # No finished lesson means no quiz yet; never assess untaught material.
        todo = [
            topic
            for topic in topics
            if topic.id in lesson_hashes
            and topic.id not in failed_notes
            and (topic.id in touched or topic.id in stale)
        ]
        counts_by_topic = {
            topic.id: (
                self._questions_per_topic
                if self._questions_per_topic is not None
                else question_target(topic, notes_by_topic.get(topic.id))
            )
            for topic in todo
        }
        lessons_by_topic = {
            topic.id: note_to_lesson_text(notes_by_topic[topic.id])
            for topic in todo
            if topic.id in notes_by_topic
        }
        excerpts_by_topic = {topic.id: self._topic_excerpts(topic) for topic in todo}
        existing_by_topic: dict[str, list[Question]] = {}
        for question in self._questions.list_for_course(course_id):
            if question.topic_id:
                existing_by_topic.setdefault(question.topic_id, []).append(question)
        # Questions preserved across rebuilds (edited/flagged/answered) stay
        # in the bank and count toward coverage after deduplication.
        retained_by_topic: dict[str, list[Question]] = {}
        for topic in todo:
            replaced = self._questions.replaceable_ids(topic.id)
            retained_by_topic[topic.id] = [
                question
                for question in existing_by_topic.get(topic.id, [])
                if question.id not in replaced
            ]

        def _existing_for(topic: CourseTopic) -> list[Question]:
            return existing_by_topic.get(topic.id, [])

        # Question embeddings of this run; only the stage thread touches them.
        vectors: dict[str, Sequence[float]] = {}

        def _finish(topic: CourseTopic, questions: list[Question]) -> int:
            # Near-duplicate (reworded) questions survive the exact content
            # hash; embedding dedupe against the current bank catches them.
            # Rows about to be replaced are left out of the comparison, or the
            # new set would be dropped as a copy of the old one.
            bank = self._questions.list_for_course(course_id)
            replaced = self._questions.replaceable_ids(topic.id)
            bank = [question for question in bank if question.id not in replaced]
            questions = dedupe_against_bank(questions, bank, self._llm, vectors=vectors)
            if not questions:
                # Nothing usable was generated: an old quiz beats no quiz.
                return 0
            note = notes_by_topic.get(topic.id)
            retained = retained_by_topic.get(topic.id, [])
            if note is not None:
                coverage: CoverageReport = coverage_report(topic, note, [*questions, *retained])
                retries = 0
                while not coverage.is_clear and retries < MAX_COVERAGE_RETRIES:
                    retries += 1
                    missing_count = max(
                        1,
                        min(
                            8,
                            len(coverage.missing_sections) + len(coverage.missing_objectives),
                        ),
                    )
                    try:
                        extra = generate_coverage_questions(
                            course_id,
                            topic,
                            self._llm,
                            missing_count,
                            missing_sections=coverage.missing_sections,
                            missing_objectives=coverage.missing_objectives,
                            origin=origin,
                            excerpts=excerpts_by_topic.get(topic.id),
                            existing_questions=[*questions, *retained],
                            lesson=lessons_by_topic.get(topic.id, ""),
                            note=note,
                        )
                    except (ConfigError, BuildCancelled):
                        raise
                    except CourseGeneratorError as exc:
                        logger.warning(
                            "topic %s coverage retry failed; keeping generated quiz: %s",
                            topic.id,
                            exc,
                        )
                        break
                    if not extra:
                        break
                    extra = dedupe_against_bank(
                        extra,
                        [*bank, *questions, *retained],
                        self._llm,
                        vectors=vectors,
                    )
                    if not extra:
                        break
                    questions.extend(extra)
                    coverage = coverage_report(topic, note, [*questions, *retained])
                if not coverage.is_clear:
                    labels = coverage.labels()
                    logger.warning(
                        "topic %s quiz still has no question explicitly covering: %s",
                        topic.id,
                        ", ".join(labels[:6]),
                    )
                    self._record_coverage_gap(
                        f"coverage:{topic.id}",
                        f'quiz "{topic.title}": unresolved coverage for ' + ", ".join(labels[:6]),
                    )
            self._questions.delete_for_topic(topic.id, preserve_manual=True)
            return self._questions.add_many(
                questions,
                PROMPT_VERSION,
                lesson_hashes={topic.id: lesson_hashes.get(topic.id, "")},
            )

        def _quiz_task(
            item: tuple[CourseTopic, dict[str, str], Sequence[Question] | None],
        ) -> _QuizOutcome:
            """Questions for one prepared topic (worker-thread safe: LLM only).

            Inputs are precomputed on the main thread (excerpts, existing
            questions), so workers never touch the database; all writes
            stay in ``_commit_quiz`` on the main thread.
            """
            topic, excerpts, existing = item
            self._check_cancelled()
            try:
                note = notes_by_topic.get(topic.id)
                questions = generate_questions(
                    course_id,
                    topic,
                    self._llm,
                    counts_by_topic.get(topic.id, 3),
                    origin=origin,
                    excerpts=excerpts,
                    existing_questions=existing,
                    lesson=lessons_by_topic.get(topic.id, ""),
                    note=note,
                )
                return _QuizOutcome(questions=questions)
            except (ConfigError, BuildCancelled):
                raise
            except CourseGeneratorError as exc:
                # Keep sibling topics committed; surface this topic's failure.
                return _QuizOutcome(error=str(exc) or type(exc).__name__)

        todo_count = len(todo)
        if todo_count == 0:
            self._emit("quiz", 1, 1, "Quiz bank already up to date")
            return 0
        self._emit("quiz", 0, todo_count, f"Writing quiz questions (0/{todo_count})")
        total = 0
        done = 0
        prepared_quiz = [
            (topic, excerpts_by_topic[topic.id], _existing_for(topic) or None) for topic in todo
        ]

        def _commit_quiz(index: int, outcome: _QuizOutcome) -> None:
            """Persist one topic's generated questions, or record its failure."""
            nonlocal total, done
            self._check_cancelled()
            topic = prepared_quiz[index][0]
            self._check_cancelled()
            if outcome.questions is None:
                reason = outcome.error or "question generation failed"
                self._record_failure(f"quiz:{topic.id}", f'quiz "{topic.title}": {reason}')
                # Preserve the prior quiz (if any) and retry this stage later.
                self._topics.mark_pending_stage(topic.id, "quiz")
                logger.warning(
                    "course %s topic %s quiz failed validation/generation: %s",
                    course_id,
                    topic.id,
                    reason,
                )
            else:
                total += _finish(topic, outcome.questions)
                self._topics.clear_pending_work(topic.id, "quiz")
            done += 1
            self._emit("quiz", done, todo_count, f"Writing quiz questions ({done}/{todo_count})")

        run_ordered_parallel(
            [self._bind_call(_quiz_task, item) for item in prepared_quiz],
            max_workers=_PARALLEL_CALLS,
            on_result=_commit_quiz,
            preserve_order=False,
        )
        return total

    def _snapshot_for_review(self, course_id: str) -> None:
        """Capture pre-generation notes/questions for blocked-topic rollback."""
        if self._review_mode == "off":
            return
        context = self._run_context()
        if context is None:
            return
        context.previous_notes = self._notes.list_for_course(course_id)
        context.previous_questions = self._questions.list_for_course(course_id)

    @staticmethod
    def _questions_differ(current: Sequence[Question], updated: Sequence[Question]) -> bool:
        """True when two question collections differ by id or any field."""
        if len(current) != len(updated):
            return True
        current_by_id = {question.id: question for question in current}
        updated_by_id = {question.id: question for question in updated}
        if current_by_id.keys() != updated_by_id.keys():
            return True
        return any(current_by_id[qid] != updated_by_id[qid] for qid in current_by_id)

    def _review_output_changed(
        self, note: Note, questions: Sequence[Question], outcome: TopicReviewOutcome
    ) -> bool:
        """True when a review outcome changes the stored note or question bank."""
        return outcome.note != note or self._questions_differ(questions, outcome.questions)

    def _apply_review_outcome(self, item: _ReviewItem, outcome: TopicReviewOutcome) -> str | None:
        """Persist one reviewed note/question set; returns an error if invalid."""
        note_changed = outcome.note != item.note
        questions_changed = self._questions_differ(item.questions, outcome.questions)
        if not note_changed and not questions_changed:
            return None
        if note_changed:
            problems = validate_generated_note(item.topic, outcome.note)
            if problems:
                return "; ".join(problems[:3]) or "reviewed note failed validation"
            self._notes.upsert(outcome.note)
        if note_changed or questions_changed:
            new_hash = self._lesson_hash(outcome.note)
            self._questions.delete_for_topic(item.topic.id, preserve_manual=True)
            self._questions.add_many(
                list(outcome.questions),
                PROMPT_VERSION,
                lesson_hashes={item.topic.id: new_hash},
            )
        return None

    def _rollback_topic(self, topic: CourseTopic, context: _BuildContext) -> None:
        """Restore one topic's pre-generation note/questions after a blocker."""
        previous_note = context.previous_notes.get(topic.id)
        if previous_note is not None:
            self._notes.upsert(previous_note, overwrite_manual=True)
        else:
            self._notes.delete(topic.id)
        previous_questions = [
            question for question in context.previous_questions if question.topic_id == topic.id
        ]
        self._questions.delete_for_topic(topic.id, preserve_manual=True)
        if previous_questions:
            old_hash = self._lesson_hash(previous_note) if previous_note is not None else ""
            self._questions.add_many(
                previous_questions,
                PROMPT_VERSION,
                lesson_hashes={topic.id: old_hash},
            )

    def _save_review_draft(
        self,
        course_id: str,
        topic_id: str,
        note: Note,
        questions: Sequence[Question],
        *,
        status: str,
        issues: Sequence[dict[str, Any]] = (),
        error: str = "",
    ) -> None:
        """Persist unpublished attempted content so review can be retried later.

        Draft persistence is best-effort: a storage failure logs the problem
        and never prevents the rollback/record-failure path that protects the
        published course.
        """
        if self._review_drafts is None:
            return
        review: dict[str, Any] = {"mode": self._review_mode, "status": status}
        if status == "blocked":
            review["issues"] = [dict(issue) for issue in issues]
        else:
            review["error"] = error
            review["issues"] = []
        try:
            self._review_drafts.save(topic_id, course_id, note, list(questions), review)
        except Exception:
            logger.exception("course %s topic %s: could not save review draft", course_id, topic_id)

    def _delete_review_draft(self, topic_id: str) -> None:
        """Remove any stale unpublished draft once a topic's review succeeds."""
        if self._review_drafts is None:
            return
        try:
            self._review_drafts.delete(topic_id)
        except Exception:
            logger.exception("topic %s: could not delete review draft", topic_id)

    def _review_content(self, course_id: str, touched: set[str]) -> None:
        """Review touched topics' notes/quiz, apply repairs, roll back blockers.

        Args:
            course_id: Course being built/regenerated.
            touched: Topic ids whose notes/quiz generation ran in this pass.
        """
        if self._review_mode == "off":
            return
        context = self._run_context()
        if context is None:
            return
        from ..review.service import review_topic

        notes = self._notes.list_for_course(course_id)
        questions_by_topic: dict[str, list[Question]] = {}
        for question in self._questions.list_for_course(course_id):
            if question.topic_id:
                questions_by_topic.setdefault(question.topic_id, []).append(question)
        topics = [
            topic
            for topic in self._topics.course_topics(course_id)
            if topic.id in touched and topic.subtopics and topic.id in notes
        ]
        total = len(topics)
        if total == 0:
            self._emit("review", 1, 1, "No content to review")
            self._emit("repair", 1, 1, "No corrections needed")
            return
        prepared: list[_ReviewItem] = []
        for topic in topics:
            note = notes[topic.id]
            questions = tuple(questions_by_topic.get(topic.id, []))
            replaceable = self._questions.replaceable_ids(topic.id)
            manual_question_ids = tuple(
                sorted(question.id for question in questions if question.id not in replaceable)
            )
            prepared.append(
                _ReviewItem(
                    topic=topic,
                    note=note,
                    questions=questions,
                    excerpts=self._topic_excerpts(topic),
                    manual_note=note.edited_at is not None,
                    manual_question_ids=manual_question_ids,
                )
            )

        def _review_task(item: _ReviewItem) -> _ReviewOutcome:
            """Review one topic (worker-thread safe: LLM only)."""
            self._check_cancelled()
            try:
                outcome = review_topic(
                    item.topic,
                    item.note,
                    list(item.questions),
                    self._llm,
                    excerpts=item.excerpts,
                    mode=self._review_mode,
                    manual_note=item.manual_note,
                    manual_question_ids=item.manual_question_ids,
                )
                return _ReviewOutcome(outcome=outcome)
            except (ConfigError, BuildCancelled):
                raise
            except CourseGeneratorError as exc:
                # A failed review must not publish unverified content; the
                # topic's failure is surfaced while siblings still complete.
                return _ReviewOutcome(error=str(exc) or type(exc).__name__)

        results: list[_ReviewOutcome | None] = [None] * total
        self._emit("review", 0, total, f"Reviewing content (0/{total})")
        review_done = 0

        def _collect_review(index: int, result: _ReviewOutcome) -> None:
            nonlocal review_done
            self._check_cancelled()
            results[index] = result
            review_done += 1
            self._emit("review", review_done, total, f"Reviewing content ({review_done}/{total})")

        run_ordered_parallel(
            [self._bind_call(_review_task, item) for item in prepared],
            max_workers=_PARALLEL_CALLS,
            on_result=_collect_review,
            preserve_order=False,
        )
        self._check_cancelled()

        def _repair_needed(item: _ReviewItem, result: _ReviewOutcome | None) -> bool:
            outcome = result.outcome if result is not None else None
            if outcome is None or outcome.skipped_manual:
                return False
            if outcome.blocked or outcome.issues_corrected > 0:
                return True
            return self._review_output_changed(item.note, item.questions, outcome)

        repair_flags = [_repair_needed(prepared[i], results[i]) for i in range(total)]
        repair_total = sum(1 for flag in repair_flags if flag)
        if repair_total == 0:
            self._emit("repair", 1, 1, "No corrections needed")
        else:
            self._emit("repair", 0, repair_total, f"Applying corrections (0/{repair_total})")
        repair_done = 0
        reviewed_outcomes: list[tuple[CourseTopic, TopicReviewOutcome]] = []
        for index, item in enumerate(prepared):
            self._check_cancelled()
            topic = item.topic
            result = results[index]
            if result is None or result.outcome is None:
                reason = (
                    result.error if result is not None and result.error else "content review failed"
                )
                # Never leave unverified generated content published: keep it
                # as an unpublished draft and restore the previous snapshot.
                self._save_review_draft(
                    course_id,
                    topic.id,
                    item.note,
                    item.questions,
                    status="error",
                    error=reason,
                )
                self._rollback_topic(topic, context)
                self._record_failure(f"review:{topic.id}", f'review "{topic.title}": {reason}')
                self._topics.add_pending_work([topic.id])
                logger.warning(
                    "course %s topic %s review failed; saved draft and restored previous "
                    "content: %s",
                    course_id,
                    topic.id,
                    reason,
                )
                continue
            outcome = result.outcome
            reviewed_outcomes.append((topic, outcome))
            if outcome.skipped_manual:
                # A stale draft from an earlier blocked attempt is obsolete once
                # the learner has manually edited the topic note.
                self._delete_review_draft(topic.id)
            elif outcome.blocked:
                self._save_review_draft(
                    course_id,
                    topic.id,
                    item.note,
                    item.questions,
                    status="blocked",
                    issues=outcome.unresolved,
                )
                self._rollback_topic(topic, context)
                self._record_failure(
                    f"review:{topic.id}",
                    f'review "{topic.title}": unresolved critical issue(s)',
                )
                self._topics.add_pending_work([topic.id])
                logger.warning(
                    "course %s topic %s review blocked on unresolved critical issue(s); "
                    "saved draft and restored previous content",
                    course_id,
                    topic.id,
                )
            else:
                changed = outcome.issues_corrected > 0 or self._review_output_changed(
                    item.note, item.questions, outcome
                )
                if changed:
                    problem = self._apply_review_outcome(item, outcome)
                    if problem is not None:
                        self._save_review_draft(
                            course_id,
                            topic.id,
                            outcome.note,
                            outcome.questions,
                            status="error",
                            error=problem,
                        )
                        self._rollback_topic(topic, context)
                        self._record_failure(
                            f"review:{topic.id}", f'review "{topic.title}": {problem}'
                        )
                        self._topics.add_pending_work([topic.id])
                        logger.warning(
                            "course %s topic %s reviewed output rejected; saved draft and "
                            "restored previous content: %s",
                            course_id,
                            topic.id,
                            problem,
                        )
                    else:
                        self._delete_review_draft(topic.id)
                else:
                    self._delete_review_draft(topic.id)
            if repair_flags[index]:
                repair_done += 1
                self._emit(
                    "repair",
                    repair_done,
                    repair_total,
                    f"Applying corrections ({repair_done}/{repair_total})",
                )
        reviewed_ids = {topic.id for topic, _outcome in reviewed_outcomes}
        context.review_outcomes[:] = [
            pair for pair in context.review_outcomes if pair[0].id not in reviewed_ids
        ]
        context.review_outcomes.extend(reviewed_outcomes)

    def retry_review_topic(self, course_id: str, topic_id: str) -> dict[str, Any]:
        """Re-run content review on a saved unpublished draft and promote on pass.

        The draft is re-reviewed with the builder's configured review mode.
        Blocked or failed retries keep the draft (updating its review metadata)
        and never touch published notes/questions; a passing retry promotes the
        reviewed note/questions, preserves protected manual/answered questions,
        clears the draft, and clears the topic's pending notes/quiz work.

        Args:
            course_id: Course owning the topic and draft.
            topic_id: Topic whose review draft should be retried.

        Returns:
            JSON-friendly result dict:
            - ``{"ok": True, "blocked": False, "topic_id", "note", "questions",
              "issues_found", "issues_corrected", "unresolved"}`` on promotion.
            - ``{"ok": False, "blocked": True, "topic_id", "unresolved", ...}``
              when critical issues still block publication.
            - ``{"ok": False, "blocked": False, "topic_id", "error"}`` when
              the review call or reviewed note validation fails.

        Raises:
            ConfigError: Content review is disabled on this builder.
            LookupError: No draft exists for the topic/course or the topic does
                not belong to the course.
        """
        if self._review_mode == "off":
            raise ConfigError("content review is disabled")
        if self._review_drafts is None:
            raise LookupError(f"review draft not found for topic: {topic_id}")
        draft = self._review_drafts.get(topic_id)
        if draft is None or draft.course_id != course_id:
            raise LookupError(f"review draft not found for topic: {topic_id}")
        topic = next(
            (item for item in self._topics.course_topics(course_id) if item.id == topic_id),
            None,
        )
        if topic is None:
            raise LookupError(f"topic not found in course: {topic_id}")
        if topic_id in self._notes.manual_topic_ids(course_id):
            # Never overwrite learner-authored notes; keep the draft and let
            # the caller resolve the manual edit before retrying review.
            reason = "topic note was manually edited; review retry was not applied"
            return {"ok": False, "blocked": False, "error": reason, "topic_id": topic_id}
        from ..review.service import review_topic

        excerpts = self._topic_excerpts(topic)
        replaceable = self._questions.replaceable_ids(topic_id)
        manual_question_ids = tuple(
            sorted(question.id for question in draft.questions if question.id not in replaceable)
        )
        try:
            outcome = review_topic(
                topic,
                draft.note,
                list(draft.questions),
                self._llm,
                excerpts=excerpts,
                mode=self._review_mode or "standard",
                manual_note=False,
                manual_question_ids=manual_question_ids,
            )
        except (ConfigError, BuildCancelled):
            raise
        except CourseGeneratorError as exc:
            # Keep the draft so the user can retry after a transient/API reply
            # failure; only its review metadata changes.
            reason = str(exc) or type(exc).__name__
            self._review_drafts.save(
                topic_id,
                course_id,
                draft.note,
                list(draft.questions),
                {"mode": self._review_mode, "status": "error", "error": reason, "issues": []},
            )
            return {"ok": False, "blocked": False, "error": reason, "topic_id": topic_id}
        unresolved = [dict(issue) for issue in outcome.unresolved]
        if outcome.blocked:
            # Store the returned original content and keep published tables
            # untouched (previous content remains live).
            self._review_drafts.save(
                topic_id,
                course_id,
                outcome.note,
                list(outcome.questions),
                {"mode": self._review_mode, "status": "blocked", "issues": unresolved},
            )
            return {
                "ok": False,
                "blocked": True,
                "topic_id": topic_id,
                "unresolved": unresolved,
            }
        problems = validate_generated_note(topic, outcome.note)
        if problems:
            reason = "; ".join(problems[:3]) or "reviewed note failed validation"
            self._review_drafts.save(
                topic_id,
                course_id,
                outcome.note,
                list(outcome.questions),
                {"mode": self._review_mode, "status": "error", "error": reason, "issues": []},
            )
            return {"ok": False, "blocked": False, "error": reason, "topic_id": topic_id}
        self._notes.upsert(outcome.note)
        self._questions.delete_for_topic(topic_id, preserve_manual=True)
        self._questions.add_many(
            list(outcome.questions),
            PROMPT_VERSION,
            lesson_hashes={topic_id: self._lesson_hash(outcome.note)},
        )
        self._review_drafts.delete(topic_id)
        self._topics.clear_pending_work(topic_id, "notes")
        self._topics.clear_pending_work(topic_id, "quiz")
        logger.info(
            "course %s topic %s: review draft promoted (%d issue(s) corrected, %d unresolved)",
            course_id,
            topic_id,
            outcome.issues_corrected,
            len(unresolved),
        )
        return {
            "ok": True,
            "blocked": False,
            "topic_id": topic_id,
            "note": outcome.note,
            "questions": list(outcome.questions),
            "issues_found": outcome.issues_found,
            "issues_corrected": outcome.issues_corrected,
            "unresolved": unresolved,
        }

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
        strategy = self._strategy_for(self._course_title(course_id), topic)
        proposed_note = generate_note(
            topic,
            self._llm,
            excerpts=excerpts,
            existing_note=existing_note,
            instruction=clean_instruction[:2000],
            strategy=strategy,
        )
        target = (
            self._questions_per_topic
            if self._questions_per_topic is not None
            else question_target(topic, proposed_note)
        )
        proposed_questions = generate_questions(
            course_id,
            topic,
            self._llm,
            target,
            origin=QuestionOrigin.VIDEO,
            excerpts=excerpts,
            existing_questions=existing_questions or None,
            lesson=note_to_lesson_text(proposed_note),
            note=proposed_note,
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
