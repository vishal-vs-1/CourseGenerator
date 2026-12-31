"""Unit tests for the deterministic LLM test double."""

from course_generator.llm.prompts import merge_messages, notes_messages, quiz_messages
from course_generator.llm.schemas import NotesSchema, QuizSchema, TopicMergeSchema
from tests.support.stub_llm import StubLLM


def test_embeddings_are_normalized_and_stable() -> None:
    llm = StubLLM()

    first = llm.embed(["compression basics"])[0]
    second = llm.embed(["compression basics"])[0]

    assert first == second
    assert abs(sum(value * value for value in first) - 1.0) < 1e-9


def test_notes_are_built_from_evidence() -> None:
    llm = StubLLM()

    schema = llm.complete(
        task="notes",
        prompt_version="v",
        messages=notes_messages(
            "Ownership",
            "Owning values prevents leaks. Borrowing avoids copies. Lifetimes tie references.",
        ),
        schema=NotesSchema,
    )

    assert schema.topic == "Ownership"
    assert schema.summary
    assert schema.key_points
    assert schema.sections
    assert schema.sections[0].blocks
    assert schema.sections[0].blocks[0].type == "paragraph"


def test_quiz_questions_are_valid_mcqs_without_citations() -> None:
    llm = StubLLM()

    schema = llm.complete(
        task="quiz",
        prompt_version="v",
        messages=quiz_messages(
            "Ownership",
            "Ownership prevents data races in concurrent code."
            " Borrowing avoids unnecessary copies of values.",
            2,
        ),
        schema=QuizSchema,
    )

    assert schema.questions
    for question in schema.questions:
        option_texts = [option.text for option in question.options]
        assert len(option_texts) == 4
        assert question.answer in option_texts
        assert all(option.feedback for option in question.options)
        assert "source_ref" not in question.model_dump()


def test_merge_attributes_subtopics_to_their_source() -> None:
    llm = StubLLM()

    schema = llm.complete(
        task="merge",
        prompt_version="v",
        messages=merge_messages(
            "Ownership",
            [
                ("src_1", "Ownership moves values between scopes."),
                ("src_2", "Lifetimes describe how long references live."),
            ],
        ),
        schema=TopicMergeSchema,
    )

    assert {subtopic.covered_by[0] for subtopic in schema.subtopics} == {"src_1", "src_2"}
