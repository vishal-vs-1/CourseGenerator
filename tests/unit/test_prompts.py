"""Unit tests for prompt contracts: curriculum topic quality and deep notes."""

from course_generator.llm.prompts import (
    batch_content_topics_messages,
    content_topics_messages,
    merge_messages,
    notes_messages,
    quiz_messages,
)


def test_notes_prompt_demands_deep_sections_and_examples() -> None:
    """Notes must explain in depth with examples, not echo transcript lines."""
    system = notes_messages("Ownership", "evidence", {})[0].content

    assert "sections" in system
    assert "examples" in system
    assert "in your own words" in system
    assert "Do not include citations, timestamps, source ids" in system
    assert "timestamps:" not in system
    assert "key_points" in system


def test_batch_topic_prompt_requires_canonical_topics_and_major_subtopics() -> None:
    """Batch extraction groups lessons into curriculum topics, max 3 subtopics."""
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
    assert "Never use sentence or question titles" in system
    assert "Group related material" in system
    assert "never one topic per lesson mechanically" in system


def test_single_lesson_prompt_includes_subject_and_followup_instruction() -> None:
    """Single-lesson prompt carries subject context and can forbid more lookups."""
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


def test_merge_prompt_keeps_distinct_major_subtopics_without_global_cap() -> None:
    """Merging dedupes overlaps but keeps 3 + 3 non-clashing subtopics as 6."""
    system = merge_messages("Constructors", [("src_1", "summary")])[0].content

    assert "KEEP every distinct major subtopic" in system
    assert "do not cap the total at 2-3" in system
    assert "merged topic has six" in system
    assert "never emit one subtopic per claim" in system
    assert "canonical syllabus-style topic name" in system


def test_quiz_prompt_asks_for_diverse_types_and_difficulty_without_refs() -> None:
    system = quiz_messages("Ownership", "evidence", 3)[0].content

    assert "mostly multiple-choice" in system
    assert "true/false" in system
    assert "short-answer" in system
    assert "difficulty 1-3" in system
    assert "Do not include citations" in system
    assert "source_ref" not in system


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
