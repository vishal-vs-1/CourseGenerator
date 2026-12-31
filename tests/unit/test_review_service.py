"""Tests for the AI content review, multi-target repair, and verification service."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import pytest
from pydantic import BaseModel

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.errors import ValidationError
from course_generator.domain.models import (
    CourseTopic,
    Note,
    NoteBlock,
    NoteSection,
    Question,
    Subtopic,
)
from course_generator.llm.prompts import REVIEW_PROMPT_VERSION
from course_generator.llm.schemas import (
    ContentReviewSchema,
    QuestionSchema,
    RepairPatchSchema,
    RepairVerificationSchema,
    ReviewIssueSchema,
)
from course_generator.ports.llm import Message
from course_generator.review.service import (
    MAX_REPAIR_ROUNDS,
    MAX_TOPIC_REPAIRS,
    MAX_TOTAL_TARGET_PATCHES,
    MAX_VERIFICATION_ROUNDS,
    TopicReviewOutcome,
    build_review_report,
    review_topic,
    serialize_lesson,
    serialize_quiz,
)

T = Any


class ScriptedLLM:
    """Fake LLMPort returning queued responses and recording every call."""

    def __init__(self, responses: Sequence[tuple[type[BaseModel], Any]]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []
        self.embed_calls: list[list[str]] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        self.calls.append(
            {
                "task": task,
                "prompt_version": prompt_version,
                "messages": list(messages),
                "schema": schema,
            }
        )
        if not self._responses:
            raise AssertionError(f"unexpected LLM call: task={task} schema={schema.__name__}")
        expected_schema, payload = self._responses.pop(0)
        assert schema is expected_schema, (
            f"expected {expected_schema.__name__}, got {schema.__name__}"
        )
        if isinstance(payload, BaseException):
            raise payload
        if isinstance(payload, schema):
            return payload
        return schema.model_validate(payload)

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        self.embed_calls.append(list(texts))
        return [[0.0] for _ in texts]


def _topic(topic_id: str = "t1", title: str = "Caching") -> CourseTopic:
    return CourseTopic(
        id=topic_id,
        course_id="c1",
        title=title,
        summary="Topic summary.",
        position=0,
        subtopics=(Subtopic(text="Cache basics", covered_by=("src_1",), refs=()),),
        learning_objectives=("Explain caching",),
        learning_objective_ids=("obj_1",),
    )


def _note() -> Note:
    section = NoteSection(
        heading="Cache basics",
        body="A cache stores copies of data.",
        subtopic="Cache basics",
        blocks=(
            NoteBlock(
                id="b1",
                type="paragraph",
                text="A cache stores copies of data. 2 + 2 = 5.",
            ),
            NoteBlock(
                id="b2",
                type="code",
                language="python",
                code="print(2 + 2)",
            ),
        ),
        id="sec_1",
    )
    return Note(
        topic_id="t1",
        summary="A cache stores copies of data for faster reads.",
        key_points=("Caching reduces latency.", "Caches must be invalidated."),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="2026-12-30.1",
        sections=(section,),
    )


def _url_note() -> Note:
    """Two sections carrying the 365 TB -> 36.5 TB storage error."""
    return Note(
        topic_id="t1",
        summary="A URL shortener maps short keys to long URLs and stores records.",
        key_points=(
            "The database needs 365 TB of storage.",
            "Short links reduce URL length.",
        ),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="2026-12-30.1",
        sections=(
            NoteSection(
                heading="Storage calculation",
                body="",
                subtopic="Storage calculation",
                blocks=(
                    NoteBlock(
                        id="b5",
                        type="paragraph",
                        text="365 billion records x 100 bytes = 365 TB.",
                    ),
                ),
                id="sec_1",
            ),
            NoteSection(
                heading="Storage explanation",
                body="",
                subtopic="Storage explanation",
                blocks=(
                    NoteBlock(
                        id="b9",
                        type="paragraph",
                        text="Therefore the system needs 365 TB of storage.",
                    ),
                ),
                id="sec_2",
            ),
        ),
    )


def _mcq_question(
    question_id: str = "q1",
    *,
    prompt: str = "What does a cache store?",
    options: tuple[str, ...] = ("Copies of data", "Original data", "Logs", "Keys"),
    answer: str = "Copies of data",
    explanation: str = "A cache stores copies of data for faster reads.",
    flagged: bool = False,
    edited_at: str | None = None,
) -> Question:
    return Question(
        id=question_id,
        course_id="c1",
        topic_id="t1",
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt=prompt,
        options=options,
        answer=answer,
        explanation=explanation,
        difficulty=2,
        source_ref=None,
        flagged=flagged,
        edited_at=edited_at,
        category="understanding",
        objective="Explain caching",
        section="Cache basics",
        option_feedback={option: f"Feedback for {option}." for option in options},
        section_id="sec_1",
        objective_id="obj_1",
    )


def _storage_question(
    answer: str = "36.5 TB",
    explanation: str = "365 billion records x 100 bytes = 36.5 TB.",
) -> Question:
    return _mcq_question(
        "q1",
        prompt="How much storage does the URL shortener need?",
        options=("365 TB", "36.5 TB", "3.65 TB", "3650 TB"),
        answer=answer,
        explanation=explanation,
    )


def _questions() -> tuple[Question, ...]:
    return (_mcq_question(), _mcq_question("q2", prompt="Why invalidate a cache?"))


def _target_block(block_id: str, section_id: str) -> dict[str, str]:
    return {"type": "block", "section_id": section_id, "id": block_id}


def _target_question(question_id: str) -> dict[str, str]:
    return {"type": "question", "section_id": "", "id": question_id}


def _target_summary() -> dict[str, str]:
    return {"type": "summary", "section_id": "", "id": "summary"}


def _target_key_point(index: int | str) -> dict[str, str]:
    return {"type": "key_point", "section_id": "", "id": str(index)}


def _issue(
    *,
    issue_id: str = "",
    targets: Sequence[dict[str, str]] | None = None,
    section_id: str = "",
    block_id: str = "",
    question_id: str = "",
    category: str = "factual_correctness",
    severity: str = "major",
    problem: str = "Wrong fact",
    observed: str = "old",
    expected: str = "new",
    confidence: str = "high",
    suggested_action: str = "",
) -> dict[str, Any]:
    issue: dict[str, Any] = {
        "category": category,
        "severity": severity,
        "problem": problem,
        "observed": observed,
        "expected": expected,
        "confidence": confidence,
        "suggested_action": suggested_action,
    }
    if issue_id:
        issue["issue_id"] = issue_id
    if targets is not None:
        issue["targets"] = list(targets)
    if section_id:
        issue["section_id"] = section_id
    if block_id:
        issue["block_id"] = block_id
    if question_id:
        issue["question_id"] = question_id
    return issue


def _block_patch_item(
    target_id: str,
    text: str,
    *,
    section_id: str = "",
    block_type: str = "paragraph",
) -> dict[str, Any]:
    return {
        "target_type": "block",
        "section_id": section_id,
        "target_id": target_id,
        "block": {"id": target_id, "type": block_type, "text": text},
    }


def _question_patch_item(
    target_id: str = "q1",
    *,
    prompt: str = "What does a cache store?",
    options: Sequence[str] = ("Copies of data", "Original data", "Logs", "Keys"),
    answer: str = "Copies of data",
    explanation: str = "A cache stores copies of data. 2 + 2 = 4.",
) -> dict[str, Any]:
    return {
        "target_type": "question",
        "target_id": target_id,
        "question": {
            "type": "mcq",
            "prompt": prompt,
            "options": [
                {"text": option, "feedback": f"Feedback for {option}."} for option in options
            ],
            "answer": answer,
            "explanation": explanation,
            "category": "understanding",
            "section": "Cache basics",
            "section_id": "sec_1",
            "objective": "Explain caching",
            "objective_id": "obj_1",
            "grading": "exact",
        },
    }


def _summary_patch_item(text: str) -> dict[str, Any]:
    return {"target_type": "summary", "target_id": "summary", "text": text}


def _key_point_patch_item(index: int | str, text: str) -> dict[str, Any]:
    return {"target_type": "key_point", "target_id": f"key_point:{index}", "text": text}


def _multi_patch(issue_id: str, patches: Sequence[dict[str, Any]]) -> dict[str, Any]:
    return {"issue_id": issue_id, "patches": list(patches)}


def _review(*issues: dict[str, Any], status: str = "needs_repair") -> dict[str, Any]:
    return {"status": status, "issues": list(issues)}


def _verdict(
    issue_id: str,
    status: str = "resolved",
    *,
    remaining_targets: Sequence[dict[str, str]] = (),
    reason: str = "",
) -> dict[str, Any]:
    return {
        "issue_id": issue_id,
        "status": status,
        "remaining_targets": list(remaining_targets),
        "reason": reason,
    }


def _verification(
    *results: dict[str, Any],
    new_issues: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    return {"results": list(results), "new_issues": list(new_issues)}


def test_standard_review_pass_makes_one_combined_prompt_call() -> None:
    llm = ScriptedLLM([(ContentReviewSchema, _review(status="passed"))])
    note = _note()
    questions = _questions()

    outcome = review_topic(
        _topic(),
        note,
        questions,
        llm,
        excerpts={"src_1": "PRIVATE SOURCE EVIDENCE"},
    )

    assert outcome.note is note
    assert outcome.questions == questions
    assert outcome.issues_found == 0
    assert outcome.issues_corrected == 0
    assert outcome.unresolved == ()
    assert outcome.blocked is False
    assert outcome.review_calls == 1
    assert outcome.repair_calls == 0
    assert outcome.verification_calls == 0
    assert outcome.skipped_manual is False
    assert len(llm.calls) == 1
    call = llm.calls[0]
    assert call["task"] == "review"
    assert call["prompt_version"] == REVIEW_PROMPT_VERSION
    assert call["schema"] is ContentReviewSchema
    user = call["messages"][1].content
    assert "TOPIC: Caching" in user
    assert "[section_id: sec_1]" in user
    assert "[block_id: b1]" in user
    assert "[question_id: q1]" in user
    assert "PRIVATE SOURCE EVIDENCE" in user
    assert "LESSON:" in user and "QUIZ:" in user


def test_url_shortener_multi_target_repair_and_verification() -> None:
    """One logical critical issue with b5, b9 and key_point:1 is repaired atomically."""
    note = _url_note()
    questions = (_storage_question(),)
    issue = _issue(
        issue_id="storage_calc",
        targets=[
            _target_block("b5", "sec_1"),
            _target_block("b9", "sec_2"),
            _target_key_point(1),
        ],
        category="factual_correctness",
        severity="critical",
        problem="Storage total is 365 TB instead of 36.5 TB",
        observed="365 TB",
        expected="36.5 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        ),
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        ),
                        _key_point_patch_item(1, "The database needs 36.5 TB of storage."),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("storage_calc", "resolved")),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, questions, llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.review_calls == 1
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1
    assert [call["task"] for call in llm.calls] == [
        "review",
        "review_repair",
        "review_verify",
    ]
    assert all(call["prompt_version"] == REVIEW_PROMPT_VERSION for call in llm.calls)
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert outcome.note.sections[1].blocks[0].text.endswith("36.5 TB of storage.")
    assert outcome.note.key_points[0] == "The database needs 36.5 TB of storage."
    assert outcome.note.key_points[1] == "Short links reduce URL length."
    # Unrelated quiz content is preserved untouched.
    assert outcome.questions == questions

    repair_prompt = llm.calls[1]["messages"][1].content
    assert "ISSUE ID: storage_calc" in repair_prompt
    assert "block:sec_1/b5" in repair_prompt
    assert "block:sec_2/b9" in repair_prompt
    assert "key_point:1" in repair_prompt
    assert "365 billion records x 100 bytes = 365 TB." in repair_prompt
    assert "Therefore the system needs 365 TB of storage." in repair_prompt
    assert '"text": "The database needs 365 TB of storage."' in repair_prompt
    verify_prompt = llm.calls[2]["messages"][1].content
    assert "VERIFICATION ROUND: 1" in verify_prompt
    assert "storage_calc" in verify_prompt
    assert "block:sec_1/b5" in verify_prompt
    assert "block:sec_2/b9" in verify_prompt
    assert "key_point:1" in verify_prompt
    # Complete current lesson and quiz after repair.
    assert "365 billion records x 100 bytes = 36.5 TB." in verify_prompt
    assert "Therefore the system needs 36.5 TB of storage." in verify_prompt
    assert "How much storage does the URL shortener need?" in verify_prompt


def test_identical_problem_remaining_target_triggers_b9_followup_keeping_b5() -> None:
    """A remaining b9 target never text-matches/reverts the corrected b5 target."""
    note = _url_note()
    problem = "Storage total is 365 TB instead of 36.5 TB"
    issue = _issue(
        issue_id="storage_calc",
        targets=[_target_block("b5", "sec_1")],
        severity="major",
        problem=problem,
        observed="365 TB",
        expected="36.5 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "storage_calc",
                        "partially_resolved",
                        remaining_targets=[_target_block("b9", "sec_2")],
                        reason="b9 still contains the old 365 TB figure.",
                    )
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("storage_calc", "resolved")),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert outcome.note.sections[1].blocks[0].text.endswith("36.5 TB of storage.")
    # Follow-up repair only targeted b9; b5 was already corrected.
    followup_prompt = llm.calls[3]["messages"][1].content
    assert "block:sec_2/b9" in followup_prompt
    assert "block:sec_1/b5" not in followup_prompt
    assert "b9 still contains the old 365 TB figure." in followup_prompt
    assert "VERIFICATION ROUND: 2" in llm.calls[4]["messages"][1].content


def test_partial_repair_followup_round_resolves_remaining_targets() -> None:
    note = _url_note()
    issue = _issue(
        issue_id="storage_calc",
        targets=[
            _target_block("b5", "sec_1"),
            _target_block("b9", "sec_2"),
            _target_key_point(1),
        ],
        severity="critical",
        problem="Storage total is 365 TB instead of 36.5 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        ),
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        ),
                        _key_point_patch_item(1, "The database needs 36.5 TB of storage."),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "storage_calc",
                        "partially_resolved",
                        remaining_targets=[
                            _target_block("b9", "sec_2"),
                            _target_key_point(1),
                        ],
                        reason="b9 and key point still show old value.",
                    )
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        ),
                        _key_point_patch_item(1, "The database needs 36.5 TB of storage."),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("storage_calc", "resolved")),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert outcome.note.sections[1].blocks[0].text.endswith("36.5 TB of storage.")
    assert outcome.note.key_points[0] == "The database needs 36.5 TB of storage."
    followup_prompt = llm.calls[3]["messages"][1].content
    assert "block:sec_2/b9" in followup_prompt
    assert "key_point:1" in followup_prompt
    assert "block:sec_1/b5" not in followup_prompt


def test_second_partial_verdict_keeps_corrected_targets_and_reverts_remaining() -> None:
    """After the bounded round 2, partial keeps verified targets and reverts remaining."""
    note = _url_note()
    issue = _issue(
        issue_id="storage_calc",
        targets=[
            _target_block("b5", "sec_1"),
            _target_block("b9", "sec_2"),
            _target_key_point(1),
        ],
        severity="critical",
        problem="Storage total is 365 TB instead of 36.5 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        ),
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        ),
                        _key_point_patch_item(1, "The database needs 36.5 TB of storage."),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "storage_calc",
                        "partially_resolved",
                        remaining_targets=[
                            _target_block("b9", "sec_2"),
                            _target_key_point(1),
                        ],
                    )
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b9",
                            "Still incorrect patch for b9.",
                            section_id="sec_2",
                        ),
                        _key_point_patch_item(1, "The database needs 36.5 TB of storage."),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "storage_calc",
                        "partially_resolved",
                        remaining_targets=[_target_block("b9", "sec_2")],
                        reason="b9 is still wrong.",
                    )
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, (), llm)

    # Critical issue unresolved blocks publication and returns original content.
    assert outcome.blocked is True
    assert outcome.note == note
    assert outcome.issues_corrected == 0
    assert outcome.issues_found == 1
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["verification_failed"] is True
    assert outcome.unresolved[0]["issue_id"] == "storage_calc"
    assert len(outcome.unresolved[0]["targets"]) == 3


def test_unchanged_patch_for_one_target_does_not_reject_whole_group() -> None:
    """A no-op patch for one target is kept and verification can request follow-up."""
    note = _url_note()
    issue = _issue(
        issue_id="storage_calc",
        targets=[
            _target_block("b5", "sec_1"),
            _target_block("b9", "sec_2"),
        ],
        severity="major",
        problem="Storage total is 365 TB instead of 36.5 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        ),
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 365 TB of storage.",
                            section_id="sec_2",
                        ),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "storage_calc",
                        "partially_resolved",
                        remaining_targets=[_target_block("b9", "sec_2")],
                    )
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_calc",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("storage_calc", "resolved")),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is False
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert outcome.note.sections[1].blocks[0].text.endswith("36.5 TB of storage.")
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2


def test_missing_verdict_never_succeeds_and_is_bounded() -> None:
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(_issue(targets=[_target_block("b1", "sec_1")]))),
            (
                RepairPatchSchema,
                _multi_patch(
                    "",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification()),
            (RepairVerificationSchema, _verification()),
        ]
    )
    note = _note()

    outcome = review_topic(_topic(), note, _questions(), llm)

    assert outcome.blocked is False
    assert outcome.note == note
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    issue = outcome.unresolved[0]
    assert issue["verification_failed"] is True
    assert "inconclusive" in issue["note"].lower()
    assert "original content restored" in issue["note"].lower()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 2
    assert [call["task"] for call in llm.calls] == [
        "review",
        "review_repair",
        "review_verify",
        "review_verify",
    ]
    assert "VERIFICATION ROUND: 2" in llm.calls[3]["messages"][1].content


def test_duplicate_and_unknown_verdicts_are_not_success() -> None:
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(_issue(targets=[_target_block("b5", "sec_1")]))),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    _verdict("issue_01", "resolved"),
                    _verdict("unknown_issue", "resolved"),
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("issue_01", "inconclusive", reason="not sure")),
            ),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.note == note
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["verification_failed"] is True
    assert "inconclusive" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 2


@pytest.mark.parametrize(
    ("patch_payload", "expected_note"),
    [
        (
            # Duplicate target patch.
            _multi_patch(
                "issue_01",
                [
                    _block_patch_item("b5", "Fixed one.", section_id="sec_1"),
                    _block_patch_item("b5", "Fixed two.", section_id="sec_1"),
                ],
            ),
            "duplicate",
        ),
        (
            # Missing affected target.
            _multi_patch(
                "issue_01",
                [_block_patch_item("b5", "Fixed b5.", section_id="sec_1")],
            ),
            "did not cover",
        ),
        (
            # Unknown extra target.
            _multi_patch(
                "issue_01",
                [
                    _block_patch_item("b5", "Fixed b5.", section_id="sec_1"),
                    _block_patch_item("b9", "Fixed b9.", section_id="sec_2"),
                    _block_patch_item("b99", "Unknown.", section_id="sec_1"),
                ],
            ),
            "did not match",
        ),
        (
            # Mismatched section id for a block target.
            _multi_patch(
                "issue_01",
                [
                    _block_patch_item("b5", "Fixed b5.", section_id="sec_2"),
                    _block_patch_item("b9", "Fixed b9.", section_id="sec_2"),
                ],
            ),
            "did not match",
        ),
        (
            # One invalid patch rejects the whole group atomically.
            _multi_patch(
                "issue_01",
                [
                    _block_patch_item("b5", "Fixed b5.", section_id="sec_1"),
                    {
                        "target_type": "block",
                        "section_id": "sec_2",
                        "target_id": "b9",
                        "block": {"id": "b9", "type": "paragraph", "text": ""},
                    },
                ],
            ),
            "invalid or incomplete",
        ),
        (
            # No patches at all.
            {"issue_id": "issue_01", "patches": []},
            "no target patches",
        ),
    ],
)
def test_conflicting_or_invalid_patch_groups_rejected_atomically(
    patch_payload: dict[str, Any], expected_note: str
) -> None:
    issue = _issue(
        issue_id="issue_01",
        targets=[
            _target_block("b5", "sec_1"),
            _target_block("b9", "sec_2"),
        ],
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (RepairPatchSchema, patch_payload),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.note == note
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    assert expected_note in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 0


def test_overlapping_selected_issues_reject_later_conflicting_group() -> None:
    first = _issue(
        issue_id="issue_a",
        targets=[_target_block("b5", "sec_1"), _target_block("b9", "sec_2")],
        problem="First defect",
    )
    second = _issue(
        issue_id="issue_b",
        targets=[_target_block("b9", "sec_2"), _target_key_point(1)],
        problem="Second defect",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(first, second)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_a",
                    [
                        _block_patch_item("b5", "Fixed b5.", section_id="sec_1"),
                        _block_patch_item("b9", "Fixed b9.", section_id="sec_2"),
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification(_verdict("issue_a", "resolved"))),
        ]
    )

    outcome = review_topic(_topic(), _url_note(), (), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 1
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_b"
    assert "conflicting patch target" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


@pytest.mark.parametrize(
    "bad_target",
    [
        _target_block("b999", "sec_1"),
        _target_block("b5", "sec_2"),
        _target_question("q_missing"),
        _target_key_point(99),
    ],
)
def test_invalid_target_references_mark_issue_unresolved_without_repair(
    bad_target: dict[str, str],
) -> None:
    # Prose mentions b5 but the service must never infer targets from prose.
    issue = _issue(
        issue_id="issue_bad",
        targets=[_target_block("b5", "sec_1"), bad_target],
        problem="The block b5 has the wrong storage number",
    )
    llm = ScriptedLLM([(ContentReviewSchema, _review(issue))])

    outcome = review_topic(_topic(), _url_note(), (_storage_question(),), llm)

    assert outcome.note == _url_note()
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_bad"
    assert "not found" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 0
    assert outcome.verification_calls == 0
    assert len(llm.calls) == 1


def test_regression_reverts_only_offending_group_and_keeps_unrelated_correction() -> None:
    issue_a = _issue(
        issue_id="issue_a",
        targets=[_target_block("b5", "sec_1")],
        problem="Defect A",
    )
    issue_b = _issue(
        issue_id="issue_b",
        targets=[_target_block("b9", "sec_2")],
        problem="Defect B",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue_a, issue_b)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_a",
                    [_block_patch_item("b5", "Bad regression text.", section_id="sec_1")],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_b",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict(
                        "issue_a",
                        "regression",
                        reason="Introduced a contradiction in b5.",
                    ),
                    _verdict("issue_b", "resolved"),
                ),
            ),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 1
    assert outcome.note.sections[0].blocks[0] == note.sections[0].blocks[0]
    assert outcome.note.sections[1].blocks[0].text.endswith("36.5 TB of storage.")
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_a"
    assert outcome.unresolved[0]["verification_failed"] is True
    assert "regression" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 1


def test_inconclusive_verdict_keeps_other_correction_and_reverts_only_affected_group() -> None:
    issue_a = _issue(
        issue_id="issue_a",
        targets=[_target_block("b5", "sec_1")],
        problem="Defect A",
    )
    issue_b = _issue(
        issue_id="issue_b",
        targets=[_target_block("b9", "sec_2")],
        problem="Defect B",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue_a, issue_b)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_a",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_b",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_a", "resolved"),
                    _verdict("issue_b", "inconclusive", reason="could not verify b9"),
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_b", "inconclusive", reason="still could not verify b9")
                ),
            ),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert outcome.note.sections[1].blocks[0] == note.sections[1].blocks[0]
    assert outcome.issues_corrected == 1
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_b"
    assert outcome.unresolved[0]["verification_failed"] is True
    assert "inconclusive" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2


def test_verification_validation_failure_is_never_success_and_reverts() -> None:
    issue = _issue(
        issue_id="issue_01",
        targets=[_target_block("b5", "sec_1")],
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (RepairVerificationSchema, ValidationError("bad verdict schema")),
            (RepairVerificationSchema, ValidationError("bad verdict schema again")),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is False
    assert outcome.note == note
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["verification_failed"] is True
    assert "validation" in outcome.unresolved[0]["note"].lower()
    assert outcome.verification_calls == 2
    assert outcome.repair_calls == 1


def test_dependent_block_and_quiz_correction_in_one_group() -> None:
    note = _url_note()
    original_question = _storage_question(
        answer="365 TB",
        explanation="365 billion records x 100 bytes = 365 TB.",
    )
    issue = _issue(
        issue_id="storage_issue",
        targets=[
            _target_block("b5", "sec_1"),
            _target_question("q1"),
        ],
        category="factual_correctness",
        severity="critical",
        problem="Storage total and dependent quiz answer use 365 TB",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "storage_issue",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        ),
                        _question_patch_item(
                            "q1",
                            prompt="How much storage does the URL shortener need?",
                            options=("365 TB", "36.5 TB", "3.65 TB", "3650 TB"),
                            answer="36.5 TB",
                            explanation="365 billion records x 100 bytes = 36.5 TB.",
                        ),
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("storage_issue", "resolved")),
            ),
        ]
    )

    outcome = review_topic(_topic(), note, (original_question,), llm)

    assert outcome.blocked is False
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    repaired_question = outcome.questions[0]
    assert repaired_question.id == original_question.id
    assert repaired_question.section_id == original_question.section_id
    assert repaired_question.objective_id == original_question.objective_id
    assert repaired_question.answer == "36.5 TB"
    assert "36.5 TB" in repaired_question.explanation
    assert "COMPLETE CURRENT QUIZ" in llm.calls[2]["messages"][1].content
    assert "36.5 TB" in llm.calls[2]["messages"][1].content


def test_always_unresolved_retries_once_then_reverts_and_stays_bounded() -> None:
    issue = _issue(issue_id="issue_01", targets=[_target_block("b1", "sec_1")])
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("issue_01", "unresolved", reason="still wrong")),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(_verdict("issue_01", "unresolved", reason="still wrong after retry")),
            ),
        ]
    )
    note = _note()

    outcome = review_topic(_topic(), note, _questions(), llm)

    assert outcome.blocked is False
    assert outcome.note == note
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert outcome.unresolved[0]["verification_failed"] is True
    assert "unresolved" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 2
    assert MAX_REPAIR_ROUNDS == 2 and MAX_VERIFICATION_ROUNDS == 2
    # Follow-up retry started from the original content with verdict feedback.
    retry_prompt = llm.calls[3]["messages"][1].content
    assert "2 + 2 = 5" in retry_prompt
    assert "still wrong" in retry_prompt


def test_repair_limit_of_logical_issues_and_target_patch_budget() -> None:
    blocks = tuple(
        NoteBlock(id=f"b{i}", type="paragraph", text=f"Paragraph {i}.")
        for i in range(1, MAX_TOPIC_REPAIRS + 2)
    )
    note = Note(
        topic_id="t1",
        summary="Summary text that is long enough.",
        key_points=("Point one.", "Point two."),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="2026-12-30.1",
        sections=(
            NoteSection(
                heading="Cache basics",
                body="",
                subtopic="Cache basics",
                blocks=blocks,
                id="sec_1",
            ),
        ),
    )
    issues = [
        _issue(
            targets=[_target_block(f"b{i}", "sec_1")],
            problem=f"Issue {i}",
            category="example_quality",
        )
        for i in range(1, MAX_TOPIC_REPAIRS + 2)
    ]
    responses: list[tuple[type[BaseModel], Any]] = [(ContentReviewSchema, _review(*issues))]
    for i in range(1, MAX_TOPIC_REPAIRS + 1):
        responses.append(
            (
                RepairPatchSchema,
                _multi_patch(
                    f"issue_{i:02d}",
                    [_block_patch_item(f"b{i}", f"Corrected paragraph {i}.", section_id="sec_1")],
                ),
            )
        )
    responses.append(
        (
            RepairVerificationSchema,
            _verification(*[_verdict(f"issue_{i:02d}", "resolved") for i in range(1, 5)]),
        )
    )
    llm = ScriptedLLM(responses)

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.issues_found == MAX_TOPIC_REPAIRS + 1
    assert outcome.issues_corrected == MAX_TOPIC_REPAIRS
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["block_id"] == f"b{MAX_TOPIC_REPAIRS + 1}"
    assert "Repair limit" in outcome.unresolved[0]["note"]
    assert outcome.repair_calls == MAX_TOPIC_REPAIRS
    assert outcome.verification_calls == 1


def test_total_target_patch_budget_limits_multi_target_groups() -> None:
    # Four logical issues x four targets = 16 patches; only 12 may be attempted.
    block_ids = [f"b{i}" for i in range(1, 17)]
    blocks = tuple(
        NoteBlock(id=block_id, type="paragraph", text=f"Paragraph {block_id}.")
        for block_id in block_ids
    )
    note = Note(
        topic_id="t1",
        summary="Summary text that is long enough.",
        key_points=("Point one.", "Point two."),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="2026-12-30.1",
        sections=(
            NoteSection(
                heading="Cache basics",
                body="",
                subtopic="Cache basics",
                blocks=blocks,
                id="sec_1",
            ),
        ),
    )
    issues = [
        _issue(
            issue_id=f"issue_{g}",
            targets=[_target_block(block_ids[g * 4 + j], "sec_1") for j in range(4)],
            problem=f"Group {g}",
        )
        for g in range(4)
    ]
    responses: list[tuple[type[BaseModel], Any]] = [(ContentReviewSchema, _review(*issues))]
    for g in range(3):
        responses.append(
            (
                RepairPatchSchema,
                _multi_patch(
                    f"issue_{g}",
                    [
                        _block_patch_item(
                            block_ids[g * 4 + j],
                            f"Fixed {block_ids[g * 4 + j]}.",
                            section_id="sec_1",
                        )
                        for j in range(4)
                    ],
                ),
            )
        )
    responses.append(
        (
            RepairVerificationSchema,
            _verification(
                _verdict("issue_0", "resolved"),
                _verdict("issue_1", "resolved"),
                _verdict("issue_2", "resolved"),
            ),
        )
    )
    llm = ScriptedLLM(responses)

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.issues_found == 4
    assert outcome.issues_corrected == 3
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_3"
    assert "Repair limit" in outcome.unresolved[0]["note"]
    assert "12 target patches" in outcome.unresolved[0]["note"]
    assert outcome.repair_calls == 3
    assert outcome.verification_calls == 1
    assert MAX_TOTAL_TARGET_PATCHES == 12


def test_manual_note_skipped_without_review_or_changes() -> None:
    llm = ScriptedLLM([])
    note = _note()
    questions = _questions()

    outcome = review_topic(
        _topic(),
        note,
        questions,
        llm,
        mode="thorough",
        manual_note=True,
    )

    assert outcome.skipped_manual is True
    assert outcome.note is note
    assert outcome.questions == questions
    assert outcome.issues_found == 0
    assert outcome.issues_corrected == 0
    assert outcome.unresolved == ()
    assert outcome.blocked is False
    assert outcome.review_calls == 0
    assert outcome.repair_calls == 0
    assert outcome.verification_calls == 0
    assert llm.calls == []


def test_protected_question_in_multi_target_issue_prevents_any_repair() -> None:
    issue = _issue(
        issue_id="issue_q",
        targets=[
            _target_block("b1", "sec_1"),
            _target_question("q1"),
        ],
        category="quiz_correctness",
        problem="Block and question disagree",
        suggested_action="Clarify the prompt.",
    )
    llm = ScriptedLLM([(ContentReviewSchema, _review(issue))])
    note = _note()
    questions = _questions()

    outcome = review_topic(
        _topic(),
        note,
        questions,
        llm,
        manual_question_ids=("q1",),
    )

    assert outcome.blocked is False
    assert outcome.note == note
    assert outcome.questions == questions
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    issue_payload = outcome.unresolved[0]
    assert issue_payload["block_id"] == "b1"
    assert {"type": "question", "section_id": "", "id": "q1"} in issue_payload["targets"]
    assert "manual edit preserved" in issue_payload["suggested_action"].lower()
    assert "Clarify the prompt." in issue_payload["suggested_action"]
    assert outcome.repair_calls == 0
    assert outcome.verification_calls == 0
    assert len(llm.calls) == 1


def test_flagged_or_edited_question_is_protected_defensively() -> None:
    edited = _mcq_question(edited_at="2026-12-30T10:00:00Z")
    flagged = _mcq_question("q2", flagged=True)
    llm = ScriptedLLM(
        [
            (
                ContentReviewSchema,
                _review(
                    _issue(
                        targets=[_target_question("q1")],
                        category="quiz_correctness",
                        problem="Edited question issue",
                    ),
                    _issue(
                        targets=[_target_question("q2")],
                        category="quiz_correctness",
                        problem="Flagged question issue",
                    ),
                ),
            )
        ]
    )

    outcome = review_topic(_topic(), _note(), (edited, flagged), llm)

    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 2
    assert outcome.repair_calls == 0
    assert outcome.questions == (edited, flagged)
    for issue in outcome.unresolved:
        assert "manual edit preserved" in issue["suggested_action"].lower()


def test_suggestions_are_ignored_automatically() -> None:
    llm = ScriptedLLM(
        [
            (
                ContentReviewSchema,
                _review(
                    _issue(
                        targets=[_target_block("b1", "sec_1")],
                        severity="suggestion",
                        problem="Could polish wording",
                    ),
                    status="needs_repair",
                ),
            )
        ]
    )
    note = _note()

    outcome = review_topic(_topic(), note, _questions(), llm)

    assert outcome.blocked is False
    assert outcome.note == note
    assert outcome.issues_found == 0
    assert outcome.issues_corrected == 0
    assert outcome.unresolved == ()
    assert outcome.repair_calls == 0
    assert len(llm.calls) == 1


def test_thorough_makes_separate_lesson_and_quiz_calls_and_repairs_minor() -> None:
    block_issue = _issue(
        issue_id="issue_b",
        targets=[_target_block("b1", "sec_1")],
        severity="minor",
        category="beginner_understanding",
        problem="Minor wording repetition in paragraph",
    )
    question_issue = _issue(
        issue_id="issue_q",
        targets=[_target_question("q1")],
        severity="major",
        category="quiz_correctness",
        problem="Question prompt is unclear",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(block_issue)),
            (ContentReviewSchema, _review(question_issue)),
            # Major question issue sorts before the minor block issue.
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_q",
                    [
                        _question_patch_item(
                            "q1",
                            prompt="Which data does a cache store?",
                            answer="Copies of data",
                            explanation="A cache stores copies of data.",
                        )
                    ],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_b",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_q", "resolved"),
                    _verdict("issue_b", "resolved"),
                ),
            ),
        ]
    )
    note = _note()
    questions = _questions()

    outcome = review_topic(_topic(), note, questions, llm, mode="thorough")

    assert outcome.blocked is False
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 2
    assert outcome.unresolved == ()
    assert outcome.review_calls == 2
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 1
    assert [call["task"] for call in llm.calls] == [
        "review",
        "review",
        "review_repair",
        "review_repair",
        "review_verify",
    ]
    lesson_prompt = llm.calls[0]["messages"][1].content
    quiz_prompt = llm.calls[1]["messages"][1].content
    assert "FOCUSED REVIEW: lesson only" in lesson_prompt
    assert "QUIZ:" not in lesson_prompt
    assert "FOCUSED REVIEW: quiz only" in quiz_prompt
    assert "QUIZ:" in quiz_prompt
    assert "LESSON (authoritative teaching material):" in quiz_prompt
    repaired_question = outcome.questions[0]
    assert repaired_question.id == "q1"
    assert repaired_question.prompt == "Which data does a cache store?"
    assert repaired_question.section_id == "sec_1"
    assert repaired_question.objective_id == "obj_1"
    assert outcome.note.sections[0].blocks[0].text.endswith("2 + 2 = 4.")
    verify_prompt = llm.calls[4]["messages"][1].content
    assert "block:sec_1/b1" in verify_prompt
    assert "question:q1" in verify_prompt


def test_duplicate_ai_issue_deduped_across_thorough_calls_merges_targets() -> None:
    lesson_issue = _issue(
        issue_id="wrong_sum",
        targets=[_target_block("b1", "sec_1")],
        problem="Wrong arithmetic in paragraph",
        category="factual_correctness",
    )
    quiz_issue = _issue(
        issue_id="wrong_sum",
        targets=[_target_block("b2", "sec_1")],
        problem="Wrong arithmetic in paragraph",
        category="factual_correctness",
        observed="2 + 2 = 5",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(lesson_issue)),
            (ContentReviewSchema, _review(quiz_issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "wrong_sum",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        ),
                        {
                            "target_type": "block",
                            "section_id": "sec_1",
                            "target_id": "b2",
                            "block": {
                                "id": "b2",
                                "type": "code",
                                "language": "python",
                                "code": "print(2 + 2)  # 4",
                            },
                        },
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification(_verdict("wrong_sum", "resolved"))),
        ]
    )

    outcome = review_topic(_topic(), _note(), _questions(), llm, mode="thorough")

    assert outcome.blocked is False
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1
    repair_prompt = llm.calls[2]["messages"][1].content
    assert "block:sec_1/b1" in repair_prompt
    assert "block:sec_1/b2" in repair_prompt


def test_distinct_issues_on_same_target_are_not_merged_as_duplicates() -> None:
    """Two different defects on one block must stay separate findings."""
    first = _issue(
        issue_id="issue_a",
        targets=[_target_block("b5", "sec_1")],
        problem="Storage total is off by ten times",
        observed="365 TB",
        expected="36.5 TB",
    )
    second = _issue(
        issue_id="issue_b",
        targets=[_target_block("b5", "sec_1")],
        problem="Paragraph also contradicts the SQL example",
        observed="SQL uses another table",
        expected="SQL matches the storage table",
    )
    note = Note(
        topic_id="t1",
        summary="A URL shortener maps short keys to long URLs and stores records.",
        key_points=("Short links reduce URL length.", "Storage is calculated carefully."),
        diagram=None,
        gaps={},
        timestamps=(),
        prompt_version="2026-12-30.1",
        sections=(
            NoteSection(
                heading="Storage",
                body="",
                subtopic="Storage",
                blocks=(
                    NoteBlock(
                        id="b5",
                        type="paragraph",
                        text="365 billion records x 100 bytes = 365 TB. See SQL table.",
                    ),
                ),
                id="sec_1",
            ),
        ),
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(first, second)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_a",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB. See SQL table.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification(_verdict("issue_a", "resolved"))),
        ]
    )

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 1
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_b"
    assert "conflicting patch target" in outcome.unresolved[0]["note"].lower()
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


def test_issue_ids_are_deterministic_when_omitted_or_duplicated() -> None:
    first = _issue(
        targets=[_target_block("b5", "sec_1")],
        problem="First defect",
    )
    second = _issue(
        issue_id="issue_01",
        targets=[_target_block("b9", "sec_2")],
        problem="Second defect",
    )
    third = _issue(
        issue_id="issue_01",
        targets=[_target_key_point(1)],
        problem="Third defect",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(first, second, third)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_02",
                    [
                        _block_patch_item(
                            "b9",
                            "Therefore the system needs 36.5 TB of storage.",
                            section_id="sec_2",
                        )
                    ],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_03",
                    [_key_point_patch_item(1, "The database needs 36.5 TB.")],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    _verdict("issue_02", "resolved"),
                    _verdict("issue_03", "resolved"),
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), _url_note(), (), llm)

    assert outcome.issues_found == 3
    assert outcome.issues_corrected == 3
    repair_prompts = [llm.calls[i]["messages"][1].content for i in (1, 2, 3)]
    assert "ISSUE ID: issue_01" in repair_prompts[0]
    assert "ISSUE ID: issue_02" in repair_prompts[1]
    assert "ISSUE ID: issue_03" in repair_prompts[2]


def test_legacy_single_target_issue_and_patch_are_still_supported() -> None:
    legacy_issue = {
        "block_id": "b1",
        "section_id": "sec_1",
        "category": "factual_correctness",
        "severity": "major",
        "problem": "2 + 2 is stated as 5",
        "observed": "2 + 2 = 5",
        "expected": "2 + 2 = 4",
    }
    legacy_patch = {
        "target_type": "block",
        "target_id": "b1",
        "block": {
            "id": "b1",
            "type": "paragraph",
            "text": "A cache stores copies of data. 2 + 2 = 4.",
        },
    }
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(legacy_issue)),
            (RepairPatchSchema, legacy_patch),
            (RepairVerificationSchema, _verification(_verdict("issue_01", "resolved"))),
        ]
    )
    note = _note()

    outcome = review_topic(_topic(), note, _questions(), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    assert outcome.note.sections[0].blocks[0].text == ("A cache stores copies of data. 2 + 2 = 4.")
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


def test_legacy_summary_and_key_point_single_targets_are_repaired() -> None:
    summary_issue = {
        "block_id": "summary",
        "category": "beginner_understanding",
        "severity": "major",
        "problem": "Summary is misleading",
    }
    key_point_issue = {
        "block_id": "key_point:2",
        "category": "factual_correctness",
        "severity": "major",
        "problem": "Key point is wrong",
    }
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(summary_issue, key_point_issue)),
            (
                RepairPatchSchema,
                {
                    "target_type": "summary",
                    "target_id": "summary",
                    "text": "A cache stores copies of data to speed up reads.",
                },
            ),
            (
                RepairPatchSchema,
                {
                    "target_type": "key_point",
                    "target_id": "key_point:2",
                    "text": "Caches must be invalidated when source data changes.",
                },
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    _verdict("issue_02", "resolved"),
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), _note(), _questions(), llm)

    assert outcome.issues_corrected == 2
    assert outcome.unresolved == ()
    assert outcome.note.summary == "A cache stores copies of data to speed up reads."
    assert outcome.note.key_points == (
        "Caching reduces latency.",
        "Caches must be invalidated when source data changes.",
    )
    assert outcome.repair_calls == 2
    assert outcome.verification_calls == 1


def test_patch_without_target_type_infers_summary_and_key_point_labels() -> None:
    summary_issue = _issue(
        issue_id="summary_issue",
        targets=[_target_summary()],
        problem="Summary is misleading",
    )
    key_point_issue = _issue(
        issue_id="kp_issue",
        targets=[_target_key_point(2)],
        problem="Key point is wrong",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(summary_issue, key_point_issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "summary_issue",
                    [{"target_id": "summary", "text": "Corrected summary."}],
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "kp_issue",
                    [{"target_id": "key_point:2", "text": "Corrected key point."}],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("summary_issue", "resolved"),
                    _verdict("kp_issue", "resolved"),
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), _note(), (), llm)

    assert outcome.issues_corrected == 2
    assert outcome.unresolved == ()
    assert outcome.note.summary == "Corrected summary."
    assert outcome.note.key_points[1] == "Corrected key point."


def test_source_error_category_preserved_and_ai_correction_not_rejected_by_source_text() -> None:
    issue = _issue(
        issue_id="source_bug",
        targets=[_target_block("b5", "sec_1")],
        category="source_error",
        severity="major",
        problem="The source itself gave the wrong storage total",
        observed="365 TB",
        expected="36.5 TB",
        suggested_action="Correct the calculation despite the source.",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "source_bug",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification(_verdict("source_bug", "resolved"))),
        ]
    )

    outcome = review_topic(
        _topic(),
        _url_note(),
        (),
        llm,
        excerpts={"src_1": "The source incorrectly says the storage total is 365 TB."},
    )

    assert outcome.blocked is False
    assert outcome.issues_corrected == 1
    assert outcome.unresolved == ()
    # Prompt carries the private evidence and source_error category; the
    # service does not deterministically reject a correction differing from it.
    repair_prompt = llm.calls[1]["messages"][1].content
    assert '"category": "source_error"' in repair_prompt
    assert "The source incorrectly says the storage total is 365 TB." in repair_prompt
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")


def test_source_error_category_preserved_in_unresolved_report() -> None:
    issue = _issue(
        issue_id="source_note",
        targets=[_target_block("b5", "sec_1")],
        category="source_error",
        severity="minor",
        problem="Source explanation is imprecise",
    )
    llm = ScriptedLLM([(ContentReviewSchema, _review(issue))])

    outcome = review_topic(_topic(), _url_note(), (), llm)

    assert outcome.issues_corrected == 0
    assert outcome.unresolved[0]["category"] == "source_error"
    report = build_review_report(
        mode="standard", reviewer_model="reviewer-x", outcomes=[(_topic(), outcome)]
    )
    assert report["by_category"] == {"source_error": 1}


def test_new_critical_issue_from_verification_blocks_without_reverting_verified() -> None:
    issue = _issue(
        issue_id="issue_01",
        targets=[_target_block("b5", "sec_1")],
        problem="Defect A",
    )
    new_critical = _issue(
        issue_id="issue_02",
        targets=[_target_block("b9", "sec_2")],
        category="factual_correctness",
        severity="critical",
        problem="Newly discovered critical contradiction",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    new_issues=[new_critical],
                ),
            ),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    # Critical new issue blocks publication and returns original content, while
    # the report counts both logical issues and annotates the verified one.
    assert outcome.blocked is True
    assert outcome.note == note
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 2
    assert {row["issue_id"] for row in outcome.unresolved} == {"issue_01", "issue_02"}
    corrected_row = next(row for row in outcome.unresolved if row["issue_id"] == "issue_01")
    assert "topic blocked" in corrected_row["note"].lower()
    new_row = next(row for row in outcome.unresolved if row["issue_id"] == "issue_02")
    assert new_row["severity"] == "critical"
    assert "new issue" in new_row["note"].lower()
    # No extra repair or verification calls for the new issue.
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


def test_verification_new_issue_on_corrected_target_reopens_and_blocks() -> None:
    """A new critical issue must not be swallowed by a corrected issue on the same target."""
    issue = _issue(
        issue_id="issue_01",
        targets=[_target_block("b5", "sec_1")],
        category="factual_correctness",
        severity="major",
        problem="Defect A",
    )
    repeated_critical = _issue(
        issue_id="issue_02",
        targets=[_target_block("b5", "sec_1")],
        category="factual_correctness",
        severity="critical",
        problem="Defect A",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    new_issues=[repeated_critical],
                ),
            ),
        ]
    )
    note = _url_note()

    outcome = review_topic(_topic(), note, (), llm)

    assert outcome.blocked is True
    assert outcome.note == note
    # The same problem text recurs on the same target, so it stays one logical
    # issue, but verification reopens it as unresolved instead of trusting the
    # earlier resolved verdict.
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    reopened = outcome.unresolved[0]
    assert reopened["issue_id"] == "issue_01"
    assert reopened["severity"] == "critical"
    assert reopened["verification_failed"] is True
    assert "reported this issue again" in reopened["note"].lower()


def test_noncritical_new_issue_is_reported_without_reverting_verified_correction() -> None:
    issue = _issue(
        issue_id="issue_01",
        targets=[_target_block("b5", "sec_1")],
        problem="Defect A",
    )
    new_major = _issue(
        issue_id="issue_02",
        targets=[_target_block("b9", "sec_2")],
        severity="major",
        problem="Unrelated newly noticed issue",
    )
    llm = ScriptedLLM(
        [
            (ContentReviewSchema, _review(issue)),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b5",
                            "365 billion records x 100 bytes = 36.5 TB.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (
                RepairVerificationSchema,
                _verification(
                    _verdict("issue_01", "resolved"),
                    new_issues=[new_major],
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), _url_note(), (), llm)

    assert outcome.blocked is False
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 1
    assert outcome.note.sections[0].blocks[0].text.endswith("36.5 TB.")
    assert len(outcome.unresolved) == 1
    assert outcome.unresolved[0]["issue_id"] == "issue_02"
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


def test_critical_unresolved_blocks_and_returns_original_content() -> None:
    llm = ScriptedLLM(
        [
            (
                ContentReviewSchema,
                _review(
                    _issue(
                        targets=[_target_block("b1", "sec_1")],
                        severity="major",
                        problem="Fixable major issue",
                    ),
                    _issue(
                        targets=[_target_block("does-not-exist", "sec_1")],
                        severity="critical",
                        problem="Broken critical issue with bad ref",
                    ),
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [
                        _block_patch_item(
                            "b1",
                            "A cache stores copies of data. 2 + 2 = 4.",
                            section_id="sec_1",
                        )
                    ],
                ),
            ),
            (RepairVerificationSchema, _verification(_verdict("issue_01", "resolved"))),
        ]
    )
    note = _note()
    questions = _questions()

    outcome = review_topic(_topic(), note, questions, llm)

    assert outcome.blocked is True
    assert outcome.note == note
    assert outcome.questions == questions
    assert outcome.issues_found == 2
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 2
    severities = {issue["severity"] for issue in outcome.unresolved}
    assert severities == {"critical", "major"}
    critical = next(issue for issue in outcome.unresolved if issue["severity"] == "critical")
    assert critical["problem"] == "Broken critical issue with bad ref"
    assert critical["targets"] == [_target_block("does-not-exist", "sec_1")]
    fixed = next(issue for issue in outcome.unresolved if issue["severity"] == "major")
    assert fixed["issue_id"] == "issue_01"
    assert "topic blocked" in fixed["note"].lower()
    # Repair/verify happened before the block decision; counts stay honest.
    assert outcome.review_calls == 1
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 1


def test_invalid_question_patch_is_rejected_and_original_kept() -> None:
    original = _mcq_question()
    llm = ScriptedLLM(
        [
            (
                ContentReviewSchema,
                _review(
                    _issue(
                        targets=[_target_question("q1")],
                        category="quiz_correctness",
                        problem="Wrong answer",
                    )
                ),
            ),
            (
                RepairPatchSchema,
                _multi_patch(
                    "issue_01",
                    [_question_patch_item("q1", answer="Not one of the options")],
                ),
            ),
        ]
    )

    outcome = review_topic(_topic(), _note(), (original,), llm)

    assert outcome.blocked is False
    assert outcome.questions == (original,)
    assert outcome.issues_found == 1
    assert outcome.issues_corrected == 0
    assert len(outcome.unresolved) == 1
    assert "failed validation" in outcome.unresolved[0]["note"]
    assert outcome.repair_calls == 1
    assert outcome.verification_calls == 0


def test_invalid_review_mode_falls_back_to_standard() -> None:
    llm = ScriptedLLM([(ContentReviewSchema, _review(status="passed"))])

    outcome = review_topic(_topic(), _note(), _questions(), llm, mode="bogus")

    assert outcome.review_calls == 1
    assert len(llm.calls) == 1
    assert "REVIEW MODE: standard" in llm.calls[0]["messages"][1].content


def test_serialize_lesson_and_quiz_include_stable_references() -> None:
    lesson = serialize_lesson(_note())
    assert "[block_id: summary]" in lesson
    assert "[section_id: sec_1]" in lesson
    assert "[block_id: b1]" in lesson
    assert "[block_id: b2]" in lesson
    assert "print(2 + 2)" in lesson
    assert "[block_id: key_point:1]" in lesson
    assert "[block_id: key_point:2]" in lesson
    assert "Caches must be invalidated." in lesson

    quiz = serialize_quiz(_questions())
    assert "[question_id: q1]" in quiz
    assert "[question_id: q2]" in quiz
    assert "What does a cache store?" in quiz
    assert "feedback: Feedback for Copies of data." in quiz
    assert "answer: Copies of data" in quiz
    assert "section_id=sec_1" in quiz
    assert "objective_id=obj_1" in quiz
    assert serialize_quiz(()) == "(no quiz questions)"


def test_build_review_report_aggregates_counts_refs_targets_and_blocked_topics() -> None:
    t1 = _topic("t1", "Caching")
    t2 = _topic("t2", "Sharding")
    t3 = _topic("t3", "Manual Topic")
    note = _note()
    q1_issue = {
        "issue_id": "issue_02",
        "targets": [
            {"type": "question", "section_id": "", "id": "q2"},
        ],
        "category": "quiz_correctness",
        "severity": "major",
        "problem": "Ambiguous question",
        "observed": "Two answers fit",
        "expected": "One unambiguous answer",
        "section_id": "sec_1",
        "block_id": "",
        "question_id": "q2",
        "confidence": "high",
        "suggested_action": "Clarify prompt.",
    }
    critical_issue = {
        "issue_id": "issue_01",
        "targets": [
            {"type": "block", "section_id": "sec_shard", "id": "b1"},
        ],
        "category": "factual_correctness",
        "severity": "critical",
        "problem": "Wrong formula",
        "observed": "a + b",
        "expected": "a * b",
        "section_id": "sec_shard",
        "block_id": "b1",
        "question_id": "",
        "confidence": "high",
        "suggested_action": "Fix formula.",
        "verification_failed": True,
        "note": "Repair failed verification.",
    }
    o1 = TopicReviewOutcome(
        note=note,
        questions=(),
        issues_found=2,
        issues_corrected=1,
        unresolved=(q1_issue,),
        review_calls=1,
        repair_calls=1,
        verification_calls=1,
    )
    o2 = TopicReviewOutcome(
        note=note,
        questions=(),
        issues_found=1,
        issues_corrected=0,
        unresolved=(critical_issue,),
        blocked=True,
        review_calls=1,
        repair_calls=1,
        verification_calls=0,
    )
    o3 = TopicReviewOutcome(
        note=note,
        questions=(),
        skipped_manual=True,
    )

    report = build_review_report(
        mode="standard",
        reviewer_model="reviewer-model-x",
        outcomes=[(t1, o1), (t2, o2), (t3, o3)],
    )

    assert report["mode"] == "standard"
    assert report["reviewer_model"] == "reviewer-model-x"
    assert report["reviewed_topics"] == 2
    assert report["skipped_manual_topics"] == 1
    assert report["issues_found"] == 3
    assert report["issues_corrected"] == 1
    assert report["unresolved_count"] == 2
    assert len(report["unresolved"]) == 2
    first = report["unresolved"][0]
    assert first["topic_id"] == "t1"
    assert first["topic_title"] == "Caching"
    assert first["category"] == "quiz_correctness"
    assert first["severity"] == "major"
    assert first["question_id"] == "q2"
    assert first["section_id"] == ""
    assert first["block_id"] == ""
    assert first["issue_id"] == "issue_02"
    assert first["targets"] == [{"type": "question", "section_id": "", "id": "q2"}]
    assert first["confidence"] == "high"
    assert first["suggested_action"] == "Clarify prompt."
    second = report["unresolved"][1]
    assert second["topic_id"] == "t2"
    assert second["topic_title"] == "Sharding"
    assert second["block_id"] == "b1"
    assert second["section_id"] == "sec_shard"
    assert second["issue_id"] == "issue_01"
    assert second["targets"] == [{"type": "block", "section_id": "sec_shard", "id": "b1"}]
    assert second["verification_failed"] is True
    assert second["note"] == "Repair failed verification."
    assert report["by_severity"] == {"critical": 1, "major": 1}
    assert report["by_category"] == {"factual_correctness": 1, "quiz_correctness": 1}
    assert report["review_calls"] == 2
    assert report["repair_calls"] == 2
    assert report["verification_calls"] == 1
    assert report["blocked_topics"] == ["t2"]


def test_build_review_report_handles_modes_and_empty_outcomes() -> None:
    assert (
        build_review_report(mode="thorough", reviewer_model="r", outcomes=[])["mode"] == "thorough"
    )
    assert build_review_report(mode="off", reviewer_model="r", outcomes=[])["mode"] == "off"
    assert (
        build_review_report(mode="unexpected", reviewer_model="r", outcomes=[])["mode"]
        == "standard"
    )
    empty = build_review_report(mode="standard", reviewer_model="r", outcomes=[])
    assert empty["reviewed_topics"] == 0
    assert empty["skipped_manual_topics"] == 0
    assert empty["unresolved"] == []
    assert empty["by_severity"] == {}
    assert empty["by_category"] == {}
    assert empty["blocked_topics"] == []


def test_review_issue_and_repair_schemas_accept_legacy_and_new_shapes() -> None:
    legacy_issue = ReviewIssueSchema(
        problem="p",
        category="quiz",
        severity="blocker",
        section_id="sec_1",
        question_id="q1",
    )
    assert legacy_issue.category == "quiz_correctness"
    assert legacy_issue.severity == "critical"
    assert [(t.type, t.id) for t in legacy_issue.targets] == [("question", "q1")]

    target_issue = ReviewIssueSchema(
        problem="p",
        issue_id="issue_01",
        targets=[
            {"type": "block", "section_id": "sec_1", "id": "b5"},
            {"type": "key_point", "id": "1"},
        ],
        severity="major",
        category="calculation_error",
    )
    assert target_issue.issue_id == "issue_01"
    assert target_issue.section_id == "sec_1"
    assert target_issue.block_id == "b5"
    assert [(t.type, t.section_id, t.id) for t in target_issue.targets] == [
        ("block", "sec_1", "b5"),
        ("key_point", "", "1"),
    ]
    question = QuestionSchema.model_validate(_question_patch_item()["question"])
    assert question.type == "mcq"
    assert len(question.options) == 4
