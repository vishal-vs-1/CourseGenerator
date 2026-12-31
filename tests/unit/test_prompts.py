"""Unit tests for prompt contracts: curriculum quality, blocks, and strategies."""

from course_generator.domain.teaching import detect_subject_strategy, strategy_guidance
from course_generator.llm.prompts import (
    PROMPT_VERSION,
    batch_content_topics_messages,
    content_topics_messages,
    merge_messages,
    notes_messages,
    outline_messages,
    quiz_messages,
)


def test_notes_prompt_demands_ordered_blocks_and_optional_visuals() -> None:
    """Notes teach through model-chosen ordered blocks, not a fixed template."""
    system = notes_messages("Ownership", "evidence", {})[0].content

    assert "sections" in system
    assert "blocks" in system
    assert "in your own words" in system
    assert "Do not include citations, timestamps, source ids" in system
    assert "timestamps:" not in system
    assert "key_points" in system
    assert "ORDERED array of content blocks" in system
    assert "OPTIONAL" in system
    assert "REQUIRED on every section" not in system
    assert "Never add a visual just to fill a slot" in system
    assert "TEACHING STRATEGY" in system
    assert "Do not use Mermaid or a legacy diagram field" in system
    assert "--diagram-surface" in system
    assert "--diagram-accent-ink" in system
    assert "--diagram-warning-surface" in system


def test_notes_prompt_requires_subtopic_sections_and_summary_last() -> None:
    """Per-subtopic coverage, ordered blocks, and summary-last stay required."""
    system = notes_messages("Ownership", "evidence")[0].content

    assert "Create exactly one section for EVERY item listed under MAJOR SUBTOPICS" in system
    assert "Do not omit, merge, or rename a subtopic" in system
    assert "copy the corresponding MAJOR SUBTOPICS text verbatim" in system
    assert 'type":"paragraph' in system
    assert 'type":"code' in system
    assert 'type":"visual' in system
    assert 'type":"self_check' in system
    assert "no JavaScript" in system
    assert "NO external resources or URLs" in system
    assert "summary: write this LAST" in system
    assert "not a diff or appended patch" in system
    assert system.index("- sections:") < system.index("- key_points:") < system.index("- summary:")
    from course_generator.llm.schemas import NotesSchema

    assert list(NotesSchema.model_fields)[-1] == "summary"
    section_fields = NotesSchema.model_fields["sections"].annotation.__args__[0].model_fields
    assert "blocks" in section_fields
    assert "visual_html" in section_fields


def test_notes_prompt_injects_subject_strategy_and_objectives() -> None:
    """Subject strategy guidance and topic objectives/prerequisites reach prompts."""
    strategy = detect_subject_strategy("System Design Interview By Alex Xu")
    assert strategy == "system_design"
    assert "requirements" in strategy_guidance(strategy).lower()
    messages = notes_messages("Rate Limiter", "evidence", strategy=strategy)
    user = messages[1].content
    assert "TEACHING STRATEGY: system design" in user
    assert strategy_guidance(strategy) in user
    assert "TOPIC: Rate Limiter\nEVIDENCE:\nevidence" in user


def test_batch_topic_prompt_requires_objectives_prereqs_and_canonical_topics() -> None:
    """Batch extraction requests objectives/prerequisites and major subtopics."""
    messages = batch_content_topics_messages(
        ["lesson one text", "lesson two text"],
        subject="Java",
        reference="Java is a programming language.",
    )
    system = messages[0].content
    user = messages[1].content

    assert "SUBJECT: Java" in user
    assert "REFERENCE" in user
    assert "Java is a programming language." in user
    assert "LESSONS:\n1. lesson one text\n\n2. lesson two text" in user
    assert "research_terms" in user
    assert "2-3 MAJOR subtopics" in system
    assert "learning_objectives" in system
    assert "prerequisites" in system
    assert "Never use sentence or question titles" in system
    assert "Group related material" in system
    assert "never one topic per lesson mechanically" in system


def test_single_lesson_prompt_includes_subject_and_objectives() -> None:
    """Single-lesson prompt carries subject context and research controls."""
    user = content_topics_messages(
        "class Cat { }",
        subject="Java",
        reference="Java is a programming language.",
        allow_research=False,
    )[1].content

    assert "SUBJECT: Java" in user
    assert "REFERENCE" in user
    assert "CONTENT:\nclass Cat { }" in user
    assert "research_terms must be an empty list" in user
    assert "learning_objectives" in user
    assert "prerequisites" in user


def test_merge_prompt_keeps_distinct_major_subtopics_and_metadata() -> None:
    """Merging dedupes overlaps but keeps subtopics, objectives, prerequisites."""
    system = merge_messages("Constructors", [("src_1", "summary")])[0].content

    assert "KEEP every distinct major subtopic" in system
    assert "do not cap the total at 2-3" in system
    assert "merged topic has six" in system
    assert "never emit one subtopic per claim" in system
    assert "canonical syllabus-style topic name" in system
    assert "learning objective" in system
    assert "prerequisite" in system


def test_quiz_prompt_grounds_in_lesson_and_requires_quality_controls() -> None:
    """Quiz prompt wears lesson grounding, MCQ balance, feedback, metadata."""
    system = quiz_messages("Ownership", "evidence", 3, lesson="LESSON BODY")[0].content
    user = quiz_messages("Ownership", "evidence", 3, lesson="LESSON BODY")[1].content

    assert "LESSON" in user and "LESSON BODY" in user
    assert "Pure recall" not in system
    assert "mostly" not in system.lower() or "Mostly" in system
    assert "exactly 4" in system
    assert "feedback" in system
    assert "accepted_answers" in system
    assert "category" in system
    assert "section" in system
    assert "objective" in system
    assert "true/false sparingly" in system
    assert "Do not include citations" in system
    assert "source_ref" not in system
    assert "difficulty" not in system.lower()
    assert "Do not include extra scoring metadata" in system
    assert "comparable length" in system
    assert "Reduce answer cues" in system
    assert "section_id" in system and "objective_id" in system
    assert "exactly the final result" not in system
    assert "ask for the final result" in system
    assert "balance true and false" in system.lower()


def test_notes_prompt_does_not_request_timestamps_or_gaps() -> None:
    user = notes_messages("Ownership", "evidence")[1].content

    assert "GAPS:" not in user
    assert "TIMESTAMP" not in user.upper()
    assert "TOPIC: Ownership\nEVIDENCE:\nevidence" in user


def test_notes_prompt_includes_optional_rewrite_instruction() -> None:
    """A regeneration instruction is sent to the model and overrides extend wording."""
    user = notes_messages(
        "Ownership",
        "evidence",
        existing_note="Old note",
        instruction="Explain it more simply with two examples.",
    )[1].content
    assert "REWRITE INSTRUCTION:" in user
    assert "Explain it more simply with two examples." in user
    assert "Use the existing note only as context" in user
    assert "Update and extend the existing note" not in user

    default_user = notes_messages("Ownership", "evidence", existing_note="Old note")[1].content
    assert "REWRITE INSTRUCTION:" not in default_user
    assert "Update and extend the existing note" in default_user


def test_outline_prompt_includes_prerequisite_labels() -> None:
    user = outline_messages([("t1", "Variables", []), ("t2", "Closures", ["Variables"])])[1].content
    assert "prerequisites: Variables" in user


def test_prompt_version_bumped_for_blocks_and_assessment() -> None:
    assert PROMPT_VERSION == "2026-12-30.1"


def test_notes_prompt_teaches_one_idea_at_a_time_and_consistent_examples() -> None:
    """Universal notes guidance stays generic; subject examples live in strategy."""
    system = notes_messages("System Design", "evidence")[0].content

    assert "teach one unfamiliar idea at a time" in system
    assert "follow it through each change" in system
    assert "no rigid block quota" in system
    assert "concrete example, trace, or table early" in system
    assert "consistent everywhere" in system
    assert "concrete initial state and sequence" in system
    # Subject-specific examples were moved out of the universal prompt.
    assert "physical server identities" not in system
    assert "numeric/modulo indexes" not in system
    assert "full four-token bucket refilling one token every 15 seconds" not in system
    assert "fifth request fails and the sixth passes" not in system
    assert "token bucket" not in system.lower()
    assert "hash ring" not in system.lower()
    assert "structured diagram" in system
    assert 'type":"flow' not in system  # JSON shape stays in the kind descriptions
    assert '"kind":"flow"' in system and '"kind":"step_trace"' in system
    assert '"kind":"ring"' in system
    assert '"kind":"sequence"' in system


def test_system_design_strategy_guidance_has_concrete_sequence() -> None:
    guidance = strategy_guidance("system_design")
    assert "single concrete request" in guidance
    assert "physical server identities" in guidance
    assert "numeric/modulo indexes" in guidance
    assert "fails or joins" in guidance
    assert "full four-token bucket refilling one token every 15 seconds" in guidance
    assert "requests at seconds 0-4" in guidance
    assert "sixth request at second 16" in guidance
    assert "fifth request fails and the sixth passes" in guidance


def test_notes_prompt_feeds_back_validation_errors_on_retry() -> None:
    """Specific semantic validation errors are sent back to the model."""
    user = notes_messages(
        "Rate Limiter",
        "evidence",
        validation_errors=[
            "summary contains a known placeholder artifact",
            "missing section for subtopic 'Token bucket'",
        ],
    )[1].content
    assert "PREVIOUS ATTEMPT REJECTED VALIDATION:" in user
    assert "summary contains a known placeholder artifact" in user
    assert "missing section for subtopic 'Token bucket'" in user
