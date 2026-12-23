"""Structured output contracts for every model-backed stage.

These Pydantic models are the boundary between free-form model output and the
rest of the app: adapters must return one of these or fail validation.
"""

from __future__ import annotations

from typing import Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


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


class NoteSectionSchema(BaseModel):
    """One in-depth explanation section of a note."""

    model_config = ConfigDict(populate_by_name=True)

    heading: str = Field(validation_alias=AliasChoices("heading", "title", "name"))
    body: str = Field(validation_alias=AliasChoices("body", "content", "text", "explanation"))


class NoteExampleSchema(BaseModel):
    """One concrete worked example (code snippet or scenario) in a note."""

    model_config = ConfigDict(populate_by_name=True)

    title: str = Field(default="", validation_alias=AliasChoices("title", "heading", "name"))
    body: str = Field(validation_alias=AliasChoices("body", "content", "text", "code", "example"))


class NotesSchema(BaseModel):
    """Output of the notes stage for one merged topic.

    ``sections`` and ``examples`` are required so the model cannot fall back to
    a thin list of transcript points: a note must explain the topic in depth
    and make it concrete. Bare strings from loose model output are coerced
    into the structured shape rather than failing the whole batch.
    """

    model_config = ConfigDict(populate_by_name=True)

    # Unused by persistence and omitted by batch responses that only echo
    # ``topic_id``; optional so a missing echo never fails schema validation.
    topic: str = ""
    summary: str
    sections: list[NoteSectionSchema] = Field(
        min_length=1,
        validation_alias=AliasChoices("sections", "deep_dive", "details"),
    )
    examples: list[NoteExampleSchema] = Field(
        min_length=1,
        validation_alias=AliasChoices("examples", "worked_examples", "code_examples", "example"),
    )
    key_points: list[str] = Field(default_factory=list)
    diagram: DiagramSchema | None = None
    gaps: dict[str, list[str]] = Field(default_factory=dict)
    timestamps: list[TimestampNoteSchema] = Field(default_factory=list)

    @field_validator("sections", mode="before")
    @classmethod
    def _coerce_sections(cls, value: object) -> object:
        """Accept a plain string section as an ``Overview`` section."""
        if isinstance(value, list):
            return [
                {"heading": "Overview", "body": item} if isinstance(item, str) else item
                for item in value
            ]
        return value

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
    options: list[str] = Field(default_factory=list)
    answer: str = Field(
        default="",
        validation_alias=AliasChoices("answer", "correct_answer", "correct", "answer_text"),
    )
    explanation: str = ""
    difficulty: int = 2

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
    are accepted as title aliases.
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


class BatchNoteItemSchema(NotesSchema):
    """One topic's notes inside a batched notes response."""

    model_config = ConfigDict(populate_by_name=True)

    topic_id: str = Field(validation_alias=AliasChoices("topic_id", "topic", "key", "id"))


class BatchNotesSchema(BaseModel):
    """Batch output of the notes stage (bounded chunk of topics per call)."""

    notes: list[BatchNoteItemSchema] = Field(
        validation_alias=AliasChoices("notes", "items", "topics")
    )


class BatchQuizItemSchema(BaseModel):
    """Questions for one topic inside a batched quiz response."""

    model_config = ConfigDict(populate_by_name=True)

    topic_id: str = Field(validation_alias=AliasChoices("topic_id", "topic", "key", "id"))
    questions: list[QuestionSchema] = Field(default_factory=list)


class BatchQuizSchema(BaseModel):
    """Batch output of the quiz stage (bounded chunk of topics per call)."""

    topics: list[BatchQuizItemSchema] = Field(
        validation_alias=AliasChoices("topics", "items", "results")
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
