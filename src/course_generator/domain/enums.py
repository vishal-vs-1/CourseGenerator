"""Enumerations shared by the domain, the database, and the renderers.

Values are part of the persisted contract: they are stored in SQLite. Never
rename or reuse a value without a migration.
"""

from enum import StrEnum


class SourceKind(StrEnum):
    """What a source is; drives which adapter and stages handle it."""

    YOUTUBE_VIDEO = "youtube_video"
    LOCAL_VIDEO = "local_video"
    PDF = "pdf"
    AUDIO = "audio"
    WEB_ARTICLE = "web_article"
    TEXT_FILE = "text_file"


class JobState(StrEnum):
    """Completed progress for a source job; failure is metadata, not a state."""

    PENDING = "pending"
    MEDIA_PENDING = "media_pending"  # subtitles/metadata fetched; media downloads next
    INGESTED = "ingested"  # media downloaded / PDF registered
    EXTRACTED = "extracted"  # transcript or PDF page text
    ENRICHED = "enriched"  # visual analysis; no-op for PDF
    OCR_PENDING = "ocr_pending"  # deferred visual pass requested after topics
    TOPICS_DONE = "topics_done"  # source topics segmented
    DEAD = "dead"


class SegmentKind(StrEnum):
    """Origin of a timeline segment."""

    TRANSCRIPT = "transcript"
    OCR = "ocr"
    VISION = "vision"
    CHAPTER = "chapter"
    PDF_TEXT = "pdf_text"
    TEXT = "text"


class QuestionOrigin(StrEnum):
    """Where a question came from; drives trust labeling in the UI."""

    VIDEO = "video"
    EXTENSION = "extension"
    GAPFILL = "gapfill"


class QuestionType(StrEnum):
    """Supported question shapes."""

    MCQ = "mcq"
    SHORT = "short"
    TRUE_FALSE = "truefalse"


class ExplanationStyle(StrEnum):
    """On-demand explanation variants."""

    SIMPLE = "simple"
    EXAMPLE = "example"
    WHY_WRONG = "why_wrong"
    STEP_BY_STEP = "step_by_step"
