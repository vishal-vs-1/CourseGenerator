"""Pure domain models.

These dataclasses carry data between layers and enforce only invariants that must
hold everywhere (locator shape, citation provenance, MCQ answers). They must not
import I/O libraries, frameworks, or configuration.

Boundaries:
- No database, HTTP, filesystem, or LLM imports.
- Repositories and adapters map their own rows/responses to these types.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .enums import (
    JobState,
    QuestionOrigin,
    QuestionType,
    SegmentKind,
    SourceKind,
)


@dataclass(frozen=True)
class Course:
    """Top-level container; sources are added to it over time."""

    id: str
    title: str
    # Per-course visual (OCR) pass switch, chosen before content is added.
    visual_enabled: bool = False
    # "during": OCR inline in the pipeline. "after": defer OCR until the
    # user asks for pictures, so notes/quiz can build from transcripts first.
    visual_timing: str = "after"
    # Video download height cap for the visual pass (the file is fetched
    # up front when ASR needs it and reused by a later OCR pass).
    visual_height: int = 480
    # Library metadata (migration 023). Folder and cover color are optional
    # learner labels.
    favorite: bool = False
    pinned: bool = False
    folder: str | None = None
    cover_color: str | None = None


@dataclass(frozen=True)
class Source:
    """One input unit: a video or a PDF book."""

    id: str
    course_id: str
    kind: SourceKind
    title: str
    location: str
    duration_s: float | None = None
    page_count: int | None = None
    # Optional selected page window for PDF chapters/ranges (1-based, inclusive).
    page_start: int | None = None
    page_end: int | None = None


@dataclass(frozen=True)
class Locator:
    """Where evidence lives: a time range in media or a page range in a document.

    Exactly one range kind may be set. Page numbers are 1-based; timestamps are
    seconds from the start of the media.
    """

    start_s: float | None = None
    end_s: float | None = None
    page_start: int | None = None
    page_end: int | None = None

    def __post_init__(self) -> None:
        """Reject ambiguous or malformed ranges at construction time."""
        has_time = self.start_s is not None or self.end_s is not None
        has_page = self.page_start is not None or self.page_end is not None
        if has_time == has_page:
            raise ValueError("Locator must be exactly one of time-based or page-based")
        if has_time:
            if self.start_s is None or self.end_s is None:
                raise ValueError("time locator requires both start_s and end_s")
            if self.start_s < 0:
                raise ValueError("start_s must be non-negative")
            if self.end_s < self.start_s:
                raise ValueError("end_s must be >= start_s")
        if has_page:
            if self.page_start is None or self.page_end is None:
                raise ValueError("page locator requires both page_start and page_end")
            if self.page_start < 1:
                raise ValueError("page numbers are 1-based")
            if self.page_end < self.page_start:
                raise ValueError("page_end must be >= page_start")

    @property
    def is_time_based(self) -> bool:
        """True when this locator points into media."""
        return self.start_s is not None

    @property
    def is_page_based(self) -> bool:
        """True when this locator points into a document."""
        return self.page_start is not None


@dataclass(frozen=True)
class SourceCitation:
    """Provenance for a claim or a question.

    Media citations carry a timestamp; document citations carry a page. Mixed or
    missing locators are rejected so a citation is never ambiguous.
    """

    source_id: str
    kind: SourceKind
    ts: str | None = None
    page: int | None = None
    excerpt: str | None = None

    def __post_init__(self) -> None:
        """Require exactly the locator that matches the source kind."""
        document_kinds = {SourceKind.PDF, SourceKind.TEXT_FILE, SourceKind.WEB_ARTICLE}
        if self.kind in document_kinds:
            if self.page is None:
                if self.kind is SourceKind.PDF:
                    raise ValueError("PDF citation requires a page")
                raise ValueError(f"{self.kind.value} citation requires a page")
            if self.ts is not None:
                if self.kind is SourceKind.PDF:
                    raise ValueError("PDF citation cannot carry a timestamp")
                raise ValueError(f"{self.kind.value} citation cannot carry a timestamp")
        else:
            if self.ts is None:
                raise ValueError("media citation requires a timestamp")
            if self.page is not None:
                raise ValueError("media citation cannot carry a page")


@dataclass(frozen=True)
class Subtopic:
    """An atomic claim inside a merged topic, with coverage per source."""

    text: str
    covered_by: tuple[str, ...]  # source ids
    refs: tuple[SourceCitation, ...]


@dataclass(frozen=True)
class CourseTopic:
    """Merged topic across sources; the unit for notes and quiz."""

    id: str
    course_id: str
    title: str
    summary: str
    position: int
    subtopics: tuple[Subtopic, ...]
    # Structured curriculum metadata; defaults keep older rows/tests valid.
    learning_objectives: tuple[str, ...] = ()
    prerequisites: tuple[str, ...] = ()
    # Stable objective identifiers aligned with learning_objectives; legacy
    # rows derive deterministic fallbacks via domain.refs.
    learning_objective_ids: tuple[str, ...] = ()

    @property
    def source_ids(self) -> tuple[str, ...]:
        """Every source this topic draws on (coverage + refs), sorted."""
        return tuple(
            sorted(
                {
                    sid
                    for subtopic in self.subtopics
                    for sid in (
                        *subtopic.covered_by,
                        *(ref.source_id for ref in subtopic.refs),
                    )
                }
            )
        )


@dataclass(frozen=True)
class Segment:
    """One timestamped or page-ranged piece of evidence."""

    id: str
    source_id: str
    kind: SegmentKind
    text: str
    locator: Locator
    confidence: float = 1.0


@dataclass(frozen=True)
class Question:
    """A quiz item with provenance; the answer is stored as text, never an index.

    MCQ invariants are enforced here because option shuffling happens later: as
    long as ``answer`` is one of ``options``, a permutation can never break it.
    """

    id: str
    course_id: str
    topic_id: str | None
    origin: QuestionOrigin
    type: QuestionType
    prompt: str
    options: tuple[str, ...]
    answer: str
    explanation: str
    difficulty: int
    source_ref: SourceCitation | None
    # Manual-curation markers (defaults keep older constructors/tests valid).
    flagged: bool = False
    edited_at: str | None = None
    # Assessment metadata; all optional so legacy rows and callers stay valid.
    category: str = ""
    objective: str = ""
    section: str = ""
    accepted_answers: tuple[str, ...] = ()
    # Short-answer grading mode: "exact" (objective matcher) or "rubric"
    # (model answer + self-assessment rubric, never string-matched).
    grading: str = "exact"
    rubric: tuple[str, ...] = ()
    # Keyed by exact option text so shuffling keeps feedback attached.
    option_feedback: dict[str, str] = field(default_factory=dict)
    # Stable lesson references validated against the finished lesson; legacy
    # rows leave them empty and fall back to textual section/objective labels.
    section_id: str = ""
    objective_id: str = ""

    def __post_init__(self) -> None:
        """Reject MCQs whose answer cannot be found among their options."""
        if self.type is QuestionType.MCQ:
            if len(self.options) < 2:
                raise ValueError("MCQ questions need at least two options")
            if self.answer not in self.options:
                raise ValueError("MCQ answer must be one of the options")


@dataclass(frozen=True)
class Job:
    """A unit of pipeline work; state is the last completed stage.

    ``claimed_at`` doubles as the fencing token for the current claim: a
    worker whose lease expired and was reclaimed holds a stale value, and its
    later writes are rejected instead of clobbering the live claim.
    """

    id: str
    source_id: str
    state: JobState
    retry_count: int
    error: str | None = None
    claimed_at: str | None = None
    next_attempt_at: str | None = None


@dataclass(frozen=True)
class NoteBlock:
    """One ordered instructional block inside a note section.

    ``type`` selects how the block renders: ``paragraph``, ``code``,
    ``output``, ``callout``, ``table``, ``example``, ``visual``, or
    ``self_check``. Unused fields stay empty/default so a single frozen shape
    can cross persistence, API, export, and renderer boundaries without a
    tagged-union deserializer.

    ``id`` is a stable per-section block identifier (for example ``b1``,
    ``b2``) generated in block order and preserved across serialization,
    persistence, and manual edits so reviewers can target specific blocks.
    Legacy blocks constructed without an id leave it empty.
    """

    type: str
    text: str = ""
    title: str = ""
    variant: str = ""
    language: str = ""
    code: str = ""
    headers: tuple[str, ...] = ()
    rows: tuple[tuple[str, ...], ...] = ()
    visual_html: str = ""
    visual_caption: str = ""
    # Optional versioned structured diagram data (kind flow/sequence/
    # step_trace/ring); when present renderers show it instead of raw
    # visual_html.
    diagram: dict[str, object] | None = None
    question: str = ""
    answer: str = ""
    # Stable per-section block identifier (b1, b2, ...); empty on legacy rows.
    id: str = ""


@dataclass(frozen=True)
class NoteSection:
    """One in-depth explanation section of a generated note.

    New notes map one section to one ``subtopic`` and carry an ordered
    ``blocks`` list (paragraphs, code, callouts, examples, optional visual,
    self-checks) so the model controls the teaching sequence. Legacy fields
    (``body``/``examples``/``visual_html``/``diagram``) stay supported as a
    fallback for older rows, imports, and tests.
    """

    heading: str
    body: str
    subtopic: str = ""
    examples: tuple[NoteExample, ...] = ()
    diagram: dict[str, str] | None = None
    visual_html: str = ""
    visual_caption: str = ""
    blocks: tuple[NoteBlock, ...] = ()
    # Stable section identifier preserved across heading edits/reordering;
    # legacy rows may leave it empty and fall back to textual links.
    id: str = ""


@dataclass(frozen=True)
class NoteExample:
    """One concrete worked example (code snippet or scenario) in a note."""

    title: str
    body: str


@dataclass(frozen=True)
class Note:
    """Generated study notes for one merged topic."""

    topic_id: str
    summary: str
    key_points: tuple[str, ...]
    diagram: dict[str, str] | None
    gaps: dict[str, list[str]]
    timestamps: tuple[dict[str, str], ...]
    prompt_version: str
    # Deep-note content is appended with defaults so older rows and tests that
    # build a Note from summary/key_points alone stay valid.
    sections: tuple[NoteSection, ...] = ()
    examples: tuple[NoteExample, ...] = ()
    # Set when a learner manually edits the note; incremental rebuilds preserve it.
    edited_at: str | None = None


@dataclass(frozen=True)
class QuizSession:
    """A frozen, reproducible selection of questions with shuffled options."""

    id: str
    seed: int
    question_ids: tuple[str, ...]
    option_orders: dict[str, list[int]]


@dataclass(frozen=True)
class PlaylistItem:
    """One entry of a playlist, shown before the user selects what to ingest.

    ``thumbnail_url`` is optional so existing callers/fakes that omit preview
    images stay valid; adapters populate it when the source provides one.
    """

    index: int
    video_id: str
    title: str
    duration_s: float | None
    thumbnail_url: str | None = None


@dataclass(frozen=True)
class QuizScope:
    """Filter used when sampling questions out of the bank."""

    course_ids: frozenset[str] | None = None
    topic_ids: frozenset[str] | None = None
    difficulty: tuple[int, int] | None = None
    origins: frozenset[QuestionOrigin] | None = None
