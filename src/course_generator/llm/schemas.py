"""Structured output contracts for every model-backed stage.

These Pydantic models are the boundary between free-form model output and the
rest of the app: adapters must return one of these or fail validation.
"""

from __future__ import annotations

import re
from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

from ..notes.structured_diagram import StructuredDiagramSchema

# Canonical categories reported by the AI reviewer. Unknown model-supplied
# categories normalize to "other" so a stray label never fails a review.
REVIEW_CATEGORIES: tuple[str, ...] = (
    "factual_correctness",
    "beginner_understanding",
    "example_quality",
    "diagram_correctness",
    "educational_flow",
    "quiz_correctness",
    "source_consistency",
    "source_error",
    "other",
)

# Common model spellings for reviewer categories mapped onto canonical values.
_CATEGORY_ALIASES: dict[str, str] = {
    "factual": "factual_correctness",
    "fact": "factual_correctness",
    "facts": "factual_correctness",
    "factual_error": "factual_correctness",
    "factual_accuracy": "factual_correctness",
    "correctness": "factual_correctness",
    "accuracy": "factual_correctness",
    "math": "factual_correctness",
    "calculation": "factual_correctness",
    "calculation_error": "factual_correctness",
    "arithmetic_error": "factual_correctness",
    "formula_error": "factual_correctness",
    "unit_error": "factual_correctness",
    "state_transition_error": "factual_correctness",
    "beginner": "beginner_understanding",
    "understanding": "beginner_understanding",
    "clarity": "beginner_understanding",
    "pedagogy": "beginner_understanding",
    "explanation": "beginner_understanding",
    "accessibility": "beginner_understanding",
    "example": "example_quality",
    "examples": "example_quality",
    "worked_example": "example_quality",
    "diagram": "diagram_correctness",
    "diagrams": "diagram_correctness",
    "visual": "diagram_correctness",
    "visual_correctness": "diagram_correctness",
    "diagram_prose_mismatch": "diagram_correctness",
    "flow": "educational_flow",
    "structure": "educational_flow",
    "teaching_flow": "educational_flow",
    "sequence": "educational_flow",
    "ordering": "educational_flow",
    "quiz": "quiz_correctness",
    "question": "quiz_correctness",
    "questions": "quiz_correctness",
    "answer": "quiz_correctness",
    "mcq": "quiz_correctness",
    "assessment": "quiz_correctness",
    "mcq_integrity": "quiz_correctness",
    "mcq_length_bias": "quiz_correctness",
    "truefalse_balance": "quiz_correctness",
    "short_answer_suitability": "quiz_correctness",
    "quiz_answerability": "quiz_correctness",
    "quiz_distractor_quality": "quiz_correctness",
    "quiz_feedback_inconsistency": "quiz_correctness",
    "source": "source_consistency",
    "sources": "source_consistency",
    "evidence": "source_consistency",
    "grounding": "source_consistency",
    # The source material itself is wrong; keep distinct from fidelity to it.
    "source_error": "source_error",
    "source_material_error": "source_error",
    "erroneous_source": "source_error",
    "error_in_source": "source_error",
}

# Severity aliases used by model output.
_SEVERITY_ALIASES: dict[str, str] = {
    "critical": "critical",
    "crit": "critical",
    "blocker": "critical",
    "blocking": "critical",
    "severe": "critical",
    "fatal": "critical",
    "high": "major",
    "major": "major",
    "important": "major",
    "medium": "major",
    "moderate": "major",
    "low": "minor",
    "minor": "minor",
    "trivial": "minor",
    "info": "suggestion",
    "informational": "suggestion",
    "nit": "suggestion",
    "nitpick": "suggestion",
    "suggestion": "suggestion",
}

# Confidence aliases mapped onto low/medium/high.
_CONFIDENCE_ALIASES: dict[str, str] = {
    "high": "high",
    "certain": "high",
    "very_high": "high",
    "sure": "high",
    "confident": "high",
    "medium": "medium",
    "med": "medium",
    "moderate": "medium",
    "low": "low",
    "unsure": "low",
    "uncertain": "low",
    "speculative": "low",
}

# Review status aliases mapped onto passed/needs_repair.
_PASSED_ALIASES = frozenset(
    {"passed", "pass", "ok", "okay", "valid", "clean", "good", "approve", "approved", "no_issues"}
)
_NEEDS_REPAIR_ALIASES = frozenset(
    {
        "needs_repair",
        "needs_fix",
        "repair",
        "issue",
        "issues",
        "fail",
        "failed",
        "error",
        "invalid",
        "blocked",
        "block",
        "needs_work",
    }
)


def _normalize_token(value: object) -> str:
    """Normalize a free-form label to lowercase snake_case tokens."""
    if not isinstance(value, str):
        return ""
    key = re.sub(r"[^a-z0-9]+", "_", value.strip().casefold()).strip("_")
    return key


def normalize_review_category(value: object) -> str:
    """Normalize a reviewer category to one of :data:`REVIEW_CATEGORIES`.

    Args:
        value: Raw category text from model output.

    Returns:
        Canonical category name; unknown values map to ``"other"``.
    """
    key = _normalize_token(value)
    if key in REVIEW_CATEGORIES:
        return key
    return _CATEGORY_ALIASES.get(key, "other")


def normalize_review_severity(value: object) -> str:
    """Normalize a reviewer severity to critical/major/minor/suggestion.

    Args:
        value: Raw severity text (for example ``"blocker"`` or ``"high"``).

    Returns:
        Canonical severity; unknown values default to ``"major"``.
    """
    return _SEVERITY_ALIASES.get(_normalize_token(value), "major")


def normalize_review_confidence(value: object) -> str:
    """Normalize reviewer confidence to low/medium/high.

    Args:
        value: Raw confidence text.

    Returns:
        Canonical confidence; unknown values default to ``"medium"``.
    """
    return _CONFIDENCE_ALIASES.get(_normalize_token(value), "medium")


# Target-kind spellings normalized onto the four structured target types.
_TARGET_TYPE_ALIASES: dict[str, str] = {
    "block": "block",
    "note_block": "block",
    "lesson_block": "block",
    "question": "question",
    "quiz_question": "question",
    "summary": "summary",
    "note_summary": "summary",
    "key_point": "key_point",
    "keypoint": "key_point",
    "key_points": "key_point",
    "key_point_ref": "key_point",
    "takeaway": "key_point",
}

# Key-point target ids such as "key_point:1" or "kp:1" normalize to their index.
_KEY_POINT_ID_RE = re.compile(r"^(?:key[\s_-]?points?|kp)\s*[:#]\s*(\d+)$", re.IGNORECASE)

# Explicit per-issue verification verdict spellings accepted from model output.
_VERDICT_STATUS_ALIASES: dict[str, str] = {
    "resolved": "resolved",
    "ok": "resolved",
    "fixed": "resolved",
    "pass": "resolved",
    "passed": "resolved",
    "partially_resolved": "partially_resolved",
    "partial": "partially_resolved",
    "partial_resolved": "partially_resolved",
    "unresolved": "unresolved",
    "unresolved_issue": "unresolved",
    "failed": "unresolved",
    "fail": "unresolved",
    "regression": "regression",
    "regressed": "regression",
    "introduced_error": "regression",
    "inconclusive": "inconclusive",
    "unknown": "inconclusive",
    "uncertain": "inconclusive",
    "needs_review": "inconclusive",
}


def _normalize_target_type(value: object) -> object:
    """Map common target-kind spellings onto the four canonical target types.

    Args:
        value: Raw target kind from model output.

    Returns:
        Canonical target type; unknown values are returned unchanged so the
        ``Literal`` field reports a validation error.
    """
    key = _normalize_token(value)
    return _TARGET_TYPE_ALIASES.get(key, value)


def _target_from_string(value: str) -> dict[str, str] | None:
    """Parse a concise verification target label into a target mapping.

    Accepts labels such as ``summary``, ``key_point:1``, ``kp:1``,
    ``question:q1``, ``q1`` (``q_`` prefix), ``block:sec/b5``, and plain block
    ids like ``b9``.

    Args:
        value: String target reference emitted by a verification model.

    Returns:
        Mapping accepted by :class:`ReviewTargetSchema`, or ``None`` for a
        blank string.
    """
    text = value.strip()
    if not text:
        return None
    lowered = text.casefold()
    if lowered == "summary":
        return {"type": "summary", "id": "summary"}
    key_point = _KEY_POINT_ID_RE.match(text)
    if key_point is not None:
        return {"type": "key_point", "id": key_point.group(1)}
    if lowered.startswith("question:"):
        ident = text.split(":", 1)[1].strip()
        if ident:
            return {"type": "question", "id": ident}
    if text.startswith("q_"):
        return {"type": "question", "id": text}
    if lowered.startswith("block:"):
        remainder = text.split(":", 1)[1].strip()
        if "/" in remainder:
            section_id, block_id = remainder.split("/", 1)
            return {
                "type": "block",
                "section_id": section_id.strip(),
                "id": block_id.strip(),
            }
        if remainder:
            return {"type": "block", "section_id": "", "id": remainder}
        return None
    # Unknown string labels are treated as block ids rather than dropped.
    return {"type": "block", "section_id": "", "id": text}


class SourceRefSchema(BaseModel):
    """Provenance attached to a generated question."""

    source_id: str
    kind: str
    ts: str | None = None
    page: int | None = None
    excerpt: str | None = None


class DiagramSchema(BaseModel):
    """A Mermaid diagram with a human caption."""

    kind: str = "flowchart"
    mermaid: str
    caption: str = ""


class TimestampNoteSchema(BaseModel):
    """A note tied to a timestamp or page reference."""

    ref: str
    note: str


class NoteExampleSchema(BaseModel):
    """One concrete worked example (code snippet or scenario) in a note."""

    model_config = ConfigDict(populate_by_name=True)

    title: str = Field(default="", validation_alias=AliasChoices("title", "heading", "name"))
    body: str = Field(validation_alias=AliasChoices("body", "content", "text", "code", "example"))


class VisualSchema(BaseModel):
    """Focused repair output for one note visual HTML/CSS fragment."""

    visual_html: str
    visual_caption: str = ""


class NoteBlockSchema(BaseModel):
    """One ordered instructional block inside a note section.

    The block ``type`` selects the teaching role and only the fields relevant
    to that type are read by the generator; unknown types are normalized by the
    notes generator through ``domain.note_blocks.normalize_block_type``.
    """

    model_config = ConfigDict(populate_by_name=True)

    type: str = Field(
        default="paragraph",
        validation_alias=AliasChoices("type", "kind", "block_type"),
    )
    text: str = Field(
        default="",
        validation_alias=AliasChoices("text", "body", "content", "markdown", "explanation"),
    )
    title: str = ""
    variant: str = Field(
        default="",
        validation_alias=AliasChoices("variant", "callout_type", "example_kind"),
    )
    language: str = ""
    code: str = Field(
        default="",
        validation_alias=AliasChoices("code", "source", "snippet"),
    )
    headers: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("headers", "columns"),
    )
    rows: list[list[str]] = Field(default_factory=list)
    visual_html: str = Field(
        default="",
        validation_alias=AliasChoices("visual_html", "html", "visual"),
    )
    visual_caption: str = Field(
        default="",
        validation_alias=AliasChoices("visual_caption", "caption"),
    )
    diagram: StructuredDiagramSchema | None = None
    question: str = Field(
        default="",
        validation_alias=AliasChoices("question", "prompt", "check"),
    )
    answer: str = ""
    # Optional stable block id; preserved by targeted repair patches and
    # manual edits so review issues keep pointing at the same block.
    id: str = ""

    @field_validator("text", mode="before")
    @classmethod
    def _coerce_text(cls, value: object) -> object:
        """Accept list content as joined lines for simple paragraph blocks."""
        if isinstance(value, list):
            return "\n".join(str(item) for item in value)
        return value

    @field_validator("rows", mode="before")
    @classmethod
    def _coerce_rows(cls, value: object) -> object:
        """Accept keyed rows or scalar cells as string row lists."""
        if not isinstance(value, list):
            return []
        rows: list[list[str]] = []
        for row in value:
            if isinstance(row, dict):
                rows.append([str(cell) for cell in row.values()])
            elif isinstance(row, list):
                rows.append([str(cell) for cell in row])
            elif row is not None:
                rows.append([str(row)])
        return rows

    @field_validator("headers", mode="before")
    @classmethod
    def _coerce_headers(cls, value: object) -> object:
        """Accept scalars as a single header."""
        if isinstance(value, list):
            return [str(item) for item in value]
        if isinstance(value, str):
            return [value]
        return []


class NoteSectionSchema(BaseModel):
    """One in-depth explanation section of a note, mapped to a subtopic.

    ``subtopic`` echoes the exact ``MAJOR SUBTOPICS`` item covered by the
    section. New output uses ordered ``blocks``; legacy ``body``/``examples``/
    ``visual_html``/``diagram`` fields remain accepted for older fakes and
    prompts so the same schema can validate both formats.
    """

    model_config = ConfigDict(populate_by_name=True)

    subtopic: str = Field(
        default="",
        validation_alias=AliasChoices("subtopic", "subtopic_text", "major_subtopic"),
    )
    heading: str = Field(validation_alias=AliasChoices("heading", "title", "name"))
    body: str = Field(
        default="",
        validation_alias=AliasChoices("body", "content", "text", "explanation"),
    )
    blocks: list[NoteBlockSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("blocks", "content_blocks", "flow"),
    )
    visual_html: str = Field(
        default="",
        validation_alias=AliasChoices("visual_html", "visual_html_fragment", "html"),
    )
    visual_caption: str = Field(
        default="",
        validation_alias=AliasChoices("visual_caption", "visual_title", "caption"),
    )
    examples: list[NoteExampleSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("examples", "worked_examples", "code_examples", "example"),
    )
    diagram: DiagramSchema | None = None

    @field_validator("examples", mode="before")
    @classmethod
    def _coerce_examples(cls, value: object) -> object:
        """Accept a plain string example as an untitled example."""
        if isinstance(value, list):
            return [
                {"title": "Example", "body": item} if isinstance(item, str) else item
                for item in value
            ]
        return value

    @field_validator("blocks", mode="before")
    @classmethod
    def _coerce_blocks(cls, value: object) -> object:
        """Accept a single block object or a string paragraph as a list."""
        if isinstance(value, dict):
            return [value]
        if isinstance(value, str):
            return [{"type": "paragraph", "text": value}] if value.strip() else []
        return value


class NotesSchema(BaseModel):
    """Output of the notes stage for one merged topic.

    ``sections`` is required and carries one section per major subtopic with
    required ``visual_html``/``visual_caption``, inline examples, and legacy
    optional Mermaid diagram. ``summary`` is listed last so JSON generation
    produces it after the sections/examples/key points. Top-level
    ``examples``/``diagram`` remain accepted as legacy fallbacks from older
    prompts and fakes.
    """

    model_config = ConfigDict(populate_by_name=True)

    # Unused by persistence and omitted by batch responses that only echo
    # ``topic_id``; optional so a missing echo never fails schema validation.
    topic: str = ""
    sections: list[NoteSectionSchema] = Field(
        min_length=1,
        validation_alias=AliasChoices("sections", "deep_dive", "details"),
    )
    examples: list[NoteExampleSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("examples", "worked_examples", "code_examples", "example"),
    )
    key_points: list[str] = Field(default_factory=list)
    diagram: DiagramSchema | None = None
    gaps: dict[str, list[str]] = Field(default_factory=dict)
    timestamps: list[TimestampNoteSchema] = Field(default_factory=list)
    summary: str

    @field_validator("examples", mode="before")
    @classmethod
    def _coerce_examples(cls, value: object) -> object:
        """Accept a plain string example as an untitled example."""
        if isinstance(value, list):
            return [
                {"title": "Example", "body": item} if isinstance(item, str) else item
                for item in value
            ]
        return value


class QuestionOptionSchema(BaseModel):
    """One answer option with optional explanatory feedback.

    Accepts either a plain string or an object ``{text, feedback}`` so older
    prompts/fakes keep working while new output can explain every option.
    """

    model_config = ConfigDict(populate_by_name=True)

    text: str = Field(validation_alias=AliasChoices("text", "label", "option", "value"))
    feedback: str = ""


class QuestionSchema(BaseModel):
    """One generated question (quiz questions carry no source citations).

    ``answer`` tolerates absence (default ``""``) and common aliases: live
    batched responses routinely omit the field entirely, and one missing
    answer must drop only that question (``to_question``), never fail the
    whole batch at schema validation. ``type`` accepts common spellings
    (``true/false``, ``multiple-choice``, ``short_answer``).
    """

    model_config = ConfigDict(populate_by_name=True)

    type: Literal["mcq", "short", "truefalse"] = "mcq"
    prompt: str
    options: list[QuestionOptionSchema] = Field(default_factory=list)
    answer: str = Field(
        default="",
        validation_alias=AliasChoices("answer", "correct_answer", "correct", "answer_text"),
    )
    accepted_answers: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices(
            "accepted_answers", "accepted", "alternatives", "also_accept"
        ),
    )
    explanation: str = ""
    difficulty: int = 2
    category: str = Field(
        default="",
        validation_alias=AliasChoices("category", "cognitive_category", "skill"),
    )
    objective: str = Field(
        default="",
        validation_alias=AliasChoices("objective", "learning_objective"),
    )
    objective_id: str = Field(
        default="",
        validation_alias=AliasChoices("objective_id", "objectiveId"),
    )
    section: str = Field(
        default="",
        validation_alias=AliasChoices("section", "related_section", "section_heading", "subtopic"),
    )
    section_id: str = Field(
        default="",
        validation_alias=AliasChoices("section_id", "sectionId"),
    )
    grading: str = Field(
        default="exact",
        validation_alias=AliasChoices("grading", "answer_mode", "grading_mode"),
    )
    rubric: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("rubric", "rubric_points", "self_assessment"),
    )

    @field_validator("type", mode="before")
    @classmethod
    def _normalize_type(cls, value: object) -> object:
        """Map common model spellings onto the three canonical types."""
        if not isinstance(value, str):
            return value
        normalized = (
            value.strip()
            .lower()
            .replace("_", "")
            .replace("-", "")
            .replace("/", "")
            .replace(" ", "")
        )
        if normalized in {"truefalse", "tf", "boolean"}:
            return "truefalse"
        if normalized in {"short", "shortanswer", "text"}:
            return "short"
        if normalized in {"mcq", "multiplechoice", "multi", "choice"}:
            return "mcq"
        return value

    @field_validator("options", mode="before")
    @classmethod
    def _coerce_options(cls, value: object) -> object:
        """Accept plain-string options as option objects without feedback."""
        if isinstance(value, list):
            return [{"text": item} if isinstance(item, str) else item for item in value]
        return value

    @field_validator("grading", mode="before")
    @classmethod
    def _normalize_grading(cls, value: object) -> object:
        """Accept common grading spellings; default to exact matching."""
        if not isinstance(value, str):
            return "exact"
        normalized = value.strip().lower().replace("-", "_").replace(" ", "_")
        if normalized in {"rubric", "descriptive", "self_assess", "self_assessment"}:
            return "rubric"
        if normalized in {"exact", "objective", "auto", "accepted_answers"}:
            return "exact"
        return "exact"


class QuizSchema(BaseModel):
    """Batch output of the quiz stage."""

    questions: list[QuestionSchema] = Field(default_factory=list)


class SubtopicSchema(BaseModel):
    """An atomic claim and which sources cover it.

    Aliases accept the shapes live models actually emit in batched merges
    (``name``/``title`` for the text, ``src``/``sources`` for provenance).
    """

    model_config = ConfigDict(populate_by_name=True)

    text: str = Field(
        validation_alias=AliasChoices("text", "name", "title", "point", "claim", "subtopic")
    )
    covered_by: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("covered_by", "src", "sources", "source_ids", "covered"),
    )
    refs: list[SourceRefSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("refs", "references", "citations"),
    )

    @field_validator("covered_by", mode="before")
    @classmethod
    def _coerce_covered_by(cls, value: object) -> object:
        """Accept a single source id string as a one-element list."""
        return [value] if isinstance(value, str) else value


class OutlineSchema(BaseModel):
    """Ordered topic ids proposed by the LLM outline stage."""

    topic_ids: list[str] = Field(default_factory=list)


class TopicMergeSchema(BaseModel):
    """Merged view of one course topic across its linked sources.

    ``summary`` defaults to empty when a batched live response omits it; the
    caller preserves the existing summary in that case, and ``label``/``name``
    are accepted as title aliases. ``learning_objectives`` and
    ``prerequisites`` are optional curriculum metadata unioned with existing
    values by the merger.
    """

    model_config = ConfigDict(populate_by_name=True)

    title: str = Field(validation_alias=AliasChoices("title", "label", "name", "topic"))
    summary: str = Field(
        default="",
        validation_alias=AliasChoices("summary", "description", "overview"),
    )
    subtopics: list[SubtopicSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("subtopics", "points", "claims", "sub_topics"),
    )
    learning_objectives: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("learning_objectives", "objectives", "goals"),
    )
    prerequisites: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("prerequisites", "prereqs", "requires"),
    )


class MergedTopicItemSchema(TopicMergeSchema):
    """One merged topic inside a batched merge response."""

    model_config = ConfigDict(populate_by_name=True)

    key: str = Field(validation_alias=AliasChoices("key", "topic_id", "topic", "id"))


class MergeBatchSchema(BaseModel):
    """Batch output of the merge stage (one chunk of topics per call)."""

    topics: list[MergedTopicItemSchema] = Field(
        validation_alias=AliasChoices("topics", "items", "results")
    )


class ExplanationSchema(BaseModel):
    """A short, style-specific explanation of one answer."""

    text: str


class SameTopicSchema(BaseModel):
    """Verdict for a borderline topic pair."""

    same_topic: bool


class ContentSubtopicSchema(BaseModel):
    """One major subtopic of a topic, with the lesson it came from.

    Deliberately locator-free: the prompt carries whole content with no
    timestamps or source ids, and the app grounds each subtopic back to a
    source timestamp/page by locating its wording in the transcript or page
    text. ``source`` echoes the 1-based lesson number inside a batch so a
    curriculum topic can span lessons while every subtopic still maps back to
    the lesson that taught it.
    """

    model_config = ConfigDict(populate_by_name=True)

    text: str = Field(validation_alias=AliasChoices("text", "point", "claim", "title"))
    source: int | None = Field(
        default=None,
        validation_alias=AliasChoices("source", "lesson", "source_index", "lesson_index"),
    )


class ContentTopicSchema(BaseModel):
    """One subject taught in the content, with its key subtopics.

    In batch extraction the topic also echoes its lesson number (``source``:
    1-based position of the lesson in the batch prompt) so the app maps
    topics back to sources. Single-lesson extraction leaves it unset.
    """

    model_config = ConfigDict(populate_by_name=True)

    title: str
    summary: str
    subtopics: list[ContentSubtopicSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("subtopics", "points", "claims", "key_points"),
    )
    learning_objectives: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("learning_objectives", "objectives", "goals"),
    )
    prerequisites: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices("prerequisites", "prereqs", "requires"),
    )
    source: int | None = Field(
        default=None,
        validation_alias=AliasChoices("source", "lesson", "source_index", "lesson_index"),
    )


class ContentTopicsSchema(BaseModel):
    """Extraction output: the major topics of the content, with subtopics.

    ``research_terms`` lets the model ask for a web lookup of terms it cannot
    confidently name; the app resolves them and asks again with the reference
    notes attached.
    """

    topics: list[ContentTopicSchema] = Field(
        validation_alias=AliasChoices("topics", "items", "results")
    )
    research_terms: list[str] = Field(
        default_factory=list,
        validation_alias=AliasChoices(
            "research_terms", "lookup_terms", "unknown_terms", "unclear_terms"
        ),
    )


class TopicMatchItemSchema(BaseModel):
    """One proposed same-subject pairing between new and existing topics."""

    source_topic_id: str
    course_topic_id: str


class TopicMatchSchema(BaseModel):
    """Batch verdict: which new source topics belong to existing course topics."""

    matches: list[TopicMatchItemSchema] = Field(default_factory=list)


class AskCitationSchema(BaseModel):
    """One source citation asserted by the grounded course-answer model."""

    model_config = ConfigDict(populate_by_name=True)

    source_id: str = ""
    segment_id: str | None = None
    ts: str | None = None
    page: int | None = None
    quote: str | None = Field(
        default=None, validation_alias=AliasChoices("quote", "excerpt", "text")
    )


class AskCourseSchema(BaseModel):
    """Grounded "Ask this course" answer plus citations to supplied segments."""

    model_config = ConfigDict(populate_by_name=True)

    answer: str
    citations: list[AskCitationSchema] = Field(default_factory=list)


class ReviewTargetSchema(BaseModel):
    """One structured lesson location referenced by a review issue or verdict.

    ``type`` selects the target kind; ``section_id`` qualifies note blocks and
    ``id`` is the stable lesson reference supplied in review material (block
    id, question id, key-point index, or ``"summary"``). Common type and id
    spellings emitted by models are normalized so multi-target issues,
    repair patches, and verification verdicts share one reference shape.
    """

    model_config = ConfigDict(populate_by_name=True)

    type: Literal["block", "question", "summary", "key_point"] = Field(
        default="block",
        validation_alias=AliasChoices("type", "kind", "target_type"),
    )
    section_id: str = Field(default="", validation_alias=AliasChoices("section_id", "sectionId"))
    id: str = Field(
        default="",
        validation_alias=AliasChoices("id", "target_id", "block_id", "question_id"),
    )

    @field_validator("type", mode="before")
    @classmethod
    def _normalize_type(cls, value: object) -> object:
        """Map common target-kind spellings onto the four canonical types."""
        return _normalize_target_type(value)

    @field_validator("section_id", "id", mode="before")
    @classmethod
    def _trim_text(cls, value: object) -> str:
        """Trim reference strings and treat missing values as empty."""
        if value is None:
            return ""
        return value.strip() if isinstance(value, str) else str(value).strip()

    @model_validator(mode="after")
    def _normalize_reference(self) -> ReviewTargetSchema:
        """Normalize type-dependent reference ids (key-point index, summary id)."""
        if self.type == "key_point":
            match = _KEY_POINT_ID_RE.match(self.id)
            if match is not None:
                self.id = match.group(1)
        elif self.type == "summary" and not self.id:
            self.id = "summary"
        return self


class ReviewIssueSchema(BaseModel):
    """One concrete logical defect reported by the AI reviewer.

    ``issue_id`` is a unique stable id per finding. ``targets`` lists every
    affected structured location (note block, key point, summary, or quiz
    question) so one logical defect is repaired and verified across all its
    occurrences together. Legacy singular reference fields
    (``section_id``/``block_id``/``question_id``) remain synchronized for
    backward-compatible reports and callers: issues with only legacy refs
    derive ``targets``, and issues with only ``targets`` populate the first
    legacy ref. Categories (including ``source_error``), severities, and
    confidence accept common model spellings and normalize onto canonical
    values.
    """

    model_config = ConfigDict(populate_by_name=True)

    issue_id: str = Field(default="", validation_alias=AliasChoices("issue_id", "issueId"))
    section_id: str = ""
    block_id: str = ""
    question_id: str = ""
    targets: list[ReviewTargetSchema] = Field(default_factory=list)
    category: str = "other"
    severity: Literal["critical", "major", "minor", "suggestion"] = "major"
    problem: str = Field(
        validation_alias=AliasChoices("problem", "description", "issue", "message")
    )
    observed: str = Field(default="", validation_alias=AliasChoices("observed", "actual", "found"))
    expected: str = Field(
        default="", validation_alias=AliasChoices("expected", "correct", "should_be")
    )
    confidence: Literal["low", "medium", "high"] = "medium"
    suggested_action: str = Field(
        default="",
        validation_alias=AliasChoices(
            "suggested_action", "suggestion", "action", "fix", "recommendation"
        ),
    )

    @field_validator("category", mode="before")
    @classmethod
    def _normalize_category(cls, value: object) -> str:
        """Map category aliases onto the canonical reviewer categories."""
        return normalize_review_category(value)

    @field_validator("severity", mode="before")
    @classmethod
    def _normalize_severity(cls, value: object) -> str:
        """Map severity aliases (blocker/high/low/info) to canonical values."""
        return normalize_review_severity(value)

    @field_validator("confidence", mode="before")
    @classmethod
    def _normalize_confidence(cls, value: object) -> str:
        """Map confidence aliases onto low/medium/high."""
        return normalize_review_confidence(value)

    @field_validator("issue_id", "section_id", "block_id", "question_id", "observed", "expected")
    @classmethod
    def _trim_text(cls, value: object) -> object:
        """Trim whitespace from issue id, reference, and evidence fields."""
        return value.strip() if isinstance(value, str) else value

    @field_validator("suggested_action", mode="before")
    @classmethod
    def _trim_action(cls, value: object) -> object:
        """Trim a suggested action, treating missing values as empty."""
        if value is None:
            return ""
        return value.strip() if isinstance(value, str) else str(value).strip()

    @field_validator("targets", mode="before")
    @classmethod
    def _coerce_targets(cls, value: object) -> object:
        """Accept structured targets or concise labels such as ``b5``/``key_point:1``."""
        if value is None:
            return []
        if isinstance(value, (str, dict)):
            items: list[object] = [value]
        elif isinstance(value, list):
            items = list(value)
        else:
            return value
        normalized: list[object] = []
        for item in items:
            if isinstance(item, str):
                target = _target_from_string(item)
                if target is not None:
                    normalized.append(target)
            elif item is not None:
                normalized.append(item)
        return normalized

    @field_validator("problem", mode="before")
    @classmethod
    def _normalize_problem(cls, value: object) -> str:
        """Trim the problem text and keep a safe non-empty placeholder."""
        cleaned = " ".join(str(value or "").split())
        return cleaned or "Unspecified issue"

    @model_validator(mode="after")
    def _sync_targets_and_legacy_refs(self) -> ReviewIssueSchema:
        """Derive structured targets or legacy singular refs for compatibility."""
        has_legacy_refs = bool(self.section_id or self.block_id or self.question_id)
        if not self.targets:
            derived: list[ReviewTargetSchema] = []
            if self.question_id:
                derived.append(ReviewTargetSchema(type="question", id=self.question_id))
            elif self.block_id.casefold() == "summary" or self.section_id.casefold() == "summary":
                derived.append(ReviewTargetSchema(type="summary", id="summary"))
            elif self.block_id and _KEY_POINT_ID_RE.match(self.block_id):
                derived.append(ReviewTargetSchema(type="key_point", id=self.block_id))
            elif self.block_id:
                derived.append(
                    ReviewTargetSchema(type="block", section_id=self.section_id, id=self.block_id)
                )
            self.targets = derived
        elif not has_legacy_refs:
            first = self.targets[0]
            if first.type == "block":
                self.section_id = first.section_id
                self.block_id = first.id
            elif first.type == "question":
                self.question_id = first.id
            elif first.type == "summary":
                self.block_id = "summary"
            else:  # key_point
                self.block_id = f"key_point:{first.id}"
        return self


class ContentReviewSchema(BaseModel):
    """Structured review verdict for one combined or focused review call."""

    model_config = ConfigDict(populate_by_name=True)

    status: Literal["passed", "needs_repair"] = "passed"
    issues: list[ReviewIssueSchema] = Field(default_factory=list)

    @field_validator("status", mode="before")
    @classmethod
    def _normalize_status(cls, value: object) -> str:
        """Map common status spellings onto passed/needs_repair."""
        key = _normalize_token(value)
        if key in _PASSED_ALIASES:
            return "passed"
        if key in _NEEDS_REPAIR_ALIASES:
            return "needs_repair"
        # Be conservative: an unrecognized verdict is treated as needing repair.
        return "needs_repair"


class RepairTargetPatchSchema(BaseModel):
    """One corrected target inside a multi-target repair response.

    ``target_type`` selects which payload field carries the corrected content:
    ``block`` for a note block, ``question`` for a quiz question, or ``text``
    for the topic summary or a key point. ``target_id`` echoes the exact id
    requested by the repair prompt so the service can reject mis-targeted or
    missing patches. Legacy full-key ids (such as ``key_point:1`` or
    ``block:sec/b5``) are preserved for the service to normalize.
    """

    model_config = ConfigDict(populate_by_name=True)

    target_type: Literal["block", "question", "summary", "key_point"] = Field(
        default="block",
        validation_alias=AliasChoices("target_type", "target_kind", "type", "kind"),
    )
    section_id: str = Field(default="", validation_alias=AliasChoices("section_id", "sectionId"))
    target_id: str = Field(
        default="",
        validation_alias=AliasChoices("target_id", "id", "block_id", "question_id"),
    )
    block: NoteBlockSchema | None = None
    question: QuestionSchema | None = None
    text: str = Field(
        default="",
        validation_alias=AliasChoices("text", "content", "corrected_text", "value"),
    )

    @field_validator("target_type", mode="before")
    @classmethod
    def _normalize_target_type(cls, value: object) -> object:
        """Accept common target-kind spellings; unknown kinds stay invalid."""
        return _normalize_target_type(value)

    @field_validator("section_id", "target_id", mode="before")
    @classmethod
    def _trim_ref(cls, value: object) -> str:
        """Trim echoed target references and treat missing ids as empty."""
        if value is None:
            return ""
        return str(value).strip()

    @field_validator("text", mode="before")
    @classmethod
    def _coerce_text(cls, value: object) -> object:
        """Treat a missing text payload as an empty string."""
        return "" if value is None else value


class RepairPatchSchema(BaseModel):
    """Targeted repair output: corrected content for one or more targets.

    New responses return ``issue_id`` plus a ``patches`` list with one
    :class:`RepairTargetPatchSchema` per requested target. The legacy
    single-target fields (``target_type``/``section_id``/``target_id`` and the
    matching ``block``/``question``/``text`` payload) remain accepted so older
    single-target responses still validate; the schema does not auto-populate
    ``patches`` from them, leaving legacy fallback to the service.
    """

    model_config = ConfigDict(populate_by_name=True)

    issue_id: str = Field(default="", validation_alias=AliasChoices("issue_id", "issueId"))
    patches: list[RepairTargetPatchSchema] = Field(default_factory=list)
    # Legacy single-target fields kept for backward-compatible responses.
    target_type: Literal["block", "question", "summary", "key_point"] = Field(
        default="block",
        validation_alias=AliasChoices("target_type", "target_kind"),
    )
    section_id: str = Field(default="", validation_alias=AliasChoices("section_id", "sectionId"))
    target_id: str = Field(
        default="",
        validation_alias=AliasChoices("target_id", "id", "block_id", "question_id"),
    )
    block: NoteBlockSchema | None = None
    question: QuestionSchema | None = None
    text: str = Field(
        default="",
        validation_alias=AliasChoices("text", "content", "corrected_text", "value"),
    )

    @field_validator("issue_id", "section_id", "target_id", mode="before")
    @classmethod
    def _trim_ref(cls, value: object) -> str:
        """Trim echoed identifiers and treat missing values as empty."""
        if value is None:
            return ""
        return str(value).strip()

    @field_validator("target_type", mode="before")
    @classmethod
    def _normalize_target_type(cls, value: object) -> object:
        """Accept common target-kind spellings; unknown kinds stay invalid."""
        return _normalize_target_type(value)

    @field_validator("text", mode="before")
    @classmethod
    def _coerce_text(cls, value: object) -> object:
        """Treat a missing text payload as an empty string."""
        return "" if value is None else value


class IssueVerdictSchema(BaseModel):
    """Explicit verification verdict for one original review issue.

    ``issue_id`` must match a submitted finding. ``status`` uses the canonical
    verdicts; ``remaining_targets`` accepts structured refs or concise string
    labels and normalizes them to :class:`ReviewTargetSchema`. Verification
    must receive a verdict for every submitted issue: a missing verdict is a
    failure, never success.
    """

    model_config = ConfigDict(populate_by_name=True)

    issue_id: str = Field(validation_alias=AliasChoices("issue_id", "id"))
    status: Literal[
        "resolved", "partially_resolved", "unresolved", "regression", "inconclusive"
    ] = "inconclusive"
    remaining_targets: list[ReviewTargetSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("remaining_targets", "remaining", "unresolved_targets"),
    )
    reason: str = Field(
        default="",
        validation_alias=AliasChoices("reason", "detail", "details", "problem", "message"),
    )

    @field_validator("issue_id", "reason", mode="before")
    @classmethod
    def _trim_text(cls, value: object) -> str:
        """Trim identifiers and reasoning, treating missing values as empty."""
        if value is None:
            return ""
        return str(value).strip()

    @field_validator("status", mode="before")
    @classmethod
    def _normalize_status(cls, value: object) -> str:
        """Map common verdict spellings onto the canonical statuses."""
        return _VERDICT_STATUS_ALIASES.get(_normalize_token(value), "inconclusive")

    @field_validator("remaining_targets", mode="before")
    @classmethod
    def _coerce_remaining_targets(cls, value: object) -> object:
        """Accept structured target dicts and concise string target labels."""
        if value is None:
            return []
        if isinstance(value, (str, dict)):
            items: list[object] = [value]
        elif isinstance(value, list):
            items = list(value)
        else:
            return value
        normalized: list[object] = []
        for item in items:
            if isinstance(item, str):
                target = _target_from_string(item)
                if target is not None:
                    normalized.append(target)
            elif item is not None:
                normalized.append(item)
        return normalized


class RepairVerificationSchema(BaseModel):
    """Explicit per-issue verification output for one batch of repairs.

    Verification returns one :class:`IssueVerdictSchema` for every submitted
    original issue (no omissions) plus optional unrelated ``new_issues``. The
    former boolean ``verified`` shortcut is intentionally absent: a missing
    verdict must never be interpreted as successful verification.
    """

    model_config = ConfigDict(populate_by_name=True)

    results: list[IssueVerdictSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices("results", "verdicts", "issue_results"),
    )
    new_issues: list[ReviewIssueSchema] = Field(
        default_factory=list,
        validation_alias=AliasChoices(
            "new_issues",
            "newly_found_issues",
            "observations",
            "additional_issues",
        ),
    )
