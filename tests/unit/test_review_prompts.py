"""Tests for Phase 2 prompt upgrades and versioned reviewer prompts."""

from course_generator.domain.teaching import strategy_guidance
from course_generator.llm.prompts import (
    PROMPT_VERSION,
    REVIEW_PROMPT_VERSION,
    lesson_review_messages,
    notes_messages,
    quiz_messages,
    quiz_review_messages,
    repair_messages,
    review_messages,
    verify_repair_messages,
)
from course_generator.llm.schemas import (
    REVIEW_CATEGORIES,
    ContentReviewSchema,
    IssueVerdictSchema,
    NoteBlockSchema,
    RepairPatchSchema,
    RepairTargetPatchSchema,
    RepairVerificationSchema,
    ReviewIssueSchema,
    ReviewTargetSchema,
)


def test_review_prompt_version_bumped_and_prompt_version_unchanged() -> None:
    assert REVIEW_PROMPT_VERSION == "2026-12-30.2"
    assert PROMPT_VERSION == "2026-12-30.1"
    assert REVIEW_PROMPT_VERSION != PROMPT_VERSION


def test_notes_prompt_documents_four_structured_diagrams_sequence_and_tone() -> None:
    system = notes_messages("Caching", "evidence")[0].content

    assert "four tested kinds" in system
    for kind in ("flow", "sequence", "step_trace", "ring"):
        assert f'"kind":"{kind}"' in system
    # Exact sequence schema example from the contract.
    sequence_example = (
        '{"version":1,"kind":"sequence","participants":[{"id":"client","label":"Client"},'
        '{"id":"api","label":"API Server"}],"messages":[{"from":"client","to":"api",'
        '"label":"GET /user","kind":"request"},{"from":"api","to":"client",'
        '"label":"User data","kind":"response"}]}'
    )
    assert sequence_example in system
    assert "at most 12 participants and 40 messages" in system
    assert "request/response interactions" in system
    assert "authentication, caching, and database queries (DB queries)" in system
    assert "Best for architecture, components, and state branches" in system
    assert "preserve original node/participant/server/key labels" in system
    assert "no synthetic renaming" in system
    tone_line = "normal|active|success|failure|warning|alternative|inactive"
    assert tone_line in system
    assert "Flow nodes and sequence messages accept an optional semantic tone" in system
    assert "shapes outside these four kinds" in system
    assert "bit layouts, memory layout, or packet structure" in system
    # Bound guidance references the Phase 1 kinds; no substrings that collide
    # with the legacy JSON block type examples.
    assert 'type":"flow' not in system
    assert '"kind":"step_trace"' in system
    assert '"kind":"ring"' in system


def test_notes_prompt_removed_subject_examples_and_strategy_has_them() -> None:
    system = notes_messages("System Design", "evidence")[0].content
    guidance = strategy_guidance("system_design")

    # Universal prompt stays generic.
    for phrase in (
        "physical server identities alongside any numeric/modulo indexes",
        "four-token bucket",
        "15 seconds",
        "fifth request",
        "sixth request",
        "sixth passes",
        "loops and rings",
    ):
        assert phrase not in system
    # Detailed subject examples moved to the system_design strategy guidance.
    assert "physical server identities alongside numeric/modulo indexes" in guidance
    assert "fails or joins" in guidance
    assert "full four-token bucket refilling one token every 15 seconds" in guidance
    assert "requests at seconds 0-4" in guidance
    assert "sixth request at second 16" in guidance
    assert "fifth request fails and the sixth passes" in guidance
    assert "one consistent concrete trace" in guidance


def test_quiz_prompt_restores_objective_short_answer_guidance() -> None:
    system = quiz_messages("HTTP", "evidence", 5, lesson="LESSON")[0].content

    assert "objective short answers" in system
    assert "roughly 1 in 10 questions as short answers when suitable" in system
    assert "not a forced quota" in system
    for example in (
        "HTTP status codes",
        "calculated requests per second",
        "token counts",
        "storage or bit estimates",
        "base conversions",
        "replication factors",
        "exact terms",
    ):
        assert example in system
    assert "at most 8 words" in system
    assert "descriptive sentence" in system
    assert "accepted_answers alternatives" in system
    assert "never use short-answer string matching for descriptive" in system


def test_quiz_prompt_reinforces_mcq_length_balance_and_true_false_balance() -> None:
    system = quiz_messages("HTTP", "evidence", 5, lesson="LESSON")[0].content

    assert "never make the correct option the uniquely longest" in system
    assert "only option carrying extra explanation" in system
    assert "absent from the distractors" in system
    assert "comparable length" in system
    assert "keep true and false statements balanced in length and plausibility" in system
    assert "balance true and false statements naturally" in system
    assert "without forcing a mechanical quota" in system


def test_review_system_prompt_covers_responsibilities_sources_and_multitarget() -> None:
    system = review_messages("HTTP", "LESSON", "QUIZ", "EVIDENCE")[0].content

    assert "independent educational content reviewer" in system
    for responsibility in (
        "factual_correctness",
        "beginner_understanding",
        "example_quality",
        "diagram_correctness",
        "educational_flow",
        "quiz_correctness",
        "source_consistency",
        "source_error",
    ):
        assert responsibility in system
        assert responsibility in REVIEW_CATEGORIES
    assert "other" in system
    assert "NEVER rewrite the whole lesson" in system
    # Source-material fidelity vs factual-correctness guidance.
    assert (
        "Source material may contain factual, mathematical, typographical, or conceptual errors"
        in system
    )
    assert "independently evaluate correctness" in system
    assert "source itself is demonstrably incorrect" in system
    assert "category source_error" in system
    assert "source fidelity" in system and "factual correctness" in system
    assert (
        "Verification must independently validate corrections and must not reject a correction "
        "solely because it differs from the source" in system
    )
    # Multi-target issue contract.
    assert "issue_01, issue_02, ..." in system
    assert "targets array" in system
    assert "targets array is authoritative" in system
    assert '"type":"block","section_id":"...","id":"b5"' in system
    assert '"type":"block","section_id":"...","id":"b9"' in system
    assert '"type":"key_point","id":"1"' in system
    assert '"type":"summary","id":"summary"' in system
    assert '"type":"question","id":"q_..."' in system
    assert "One logical defect is ONE issue" in system
    assert "never report duplicate issues for the same logical defect" in system
    assert "never mention additional affected locations only in problem prose" in system
    # Report fields.
    for field_name in (
        "issue_id",
        "category",
        "severity",
        "problem",
        "observed",
        "expected",
        "confidence",
        "suggested_action",
        "targets",
    ):
        assert field_name in system
    # Severity definitions.
    assert "critical = a wrong answer, wrong formula" in system
    assert "blocks publication" in system
    assert "major = a missing concept" in system
    assert "minor = wording" in system
    assert "suggestion = optional enhancement" in system
    assert "confidently incorrect" in system
    assert "needs manual verification" in system
    assert "Do not invent issues or report style nits" in system
    assert 'Set status to "passed" when there are no critical or major issues' in system


def test_review_combined_prompt_includes_lesson_quiz_evidence_and_targets() -> None:
    messages = review_messages("Caching", "LESSON TEXT", "QUIZ TEXT", "EVIDENCE TEXT")
    assert messages[0].role == "system"
    assert messages[1].role == "user"
    user = messages[1].content
    assert "TOPIC: Caching" in user
    assert "REVIEW MODE: standard" in user
    assert "LESSON:\nLESSON TEXT" in user
    assert "QUIZ:\nQUIZ TEXT" in user
    assert "EVIDENCE TEXT" in user
    assert '"status": "passed"|"needs_repair"' in user
    assert "issue_01, issue_02, ..." in user
    assert "targets array" in user
    assert "[section_id: ...]" in user and "[block_id: ...]" in user
    assert "[question_id: ...]" in user
    assert '"type":"block","section_id":"...","id":"..."' in user
    assert '"type":"question","id":"..."' in user

    thorough = review_messages("Caching", "LESSON", "QUIZ", "EVID", mode="thorough")
    assert "REVIEW MODE: thorough" in thorough[1].content


def test_focused_lesson_and_quiz_review_prompts_scope_each_call() -> None:
    lesson = lesson_review_messages("Caching", "LESSON BODY", "EVIDENCE")
    assert "FOCUSED REVIEW: lesson only" in lesson[1].content
    assert "QUIZ:" not in lesson[1].content
    assert "LESSON:\nLESSON BODY" in lesson[1].content
    assert "EVIDENCE" in lesson[1].content
    assert "issue_id" in lesson[1].content
    assert "targets array" in lesson[1].content

    quiz = quiz_review_messages("Caching", "QUIZ BODY", "EVIDENCE", lesson_text="LESSON BODY")
    assert "FOCUSED REVIEW: quiz only" in quiz[1].content
    assert "QUIZ:\nQUIZ BODY" in quiz[1].content
    assert "LESSON (authoritative teaching material):\nLESSON BODY" in quiz[1].content
    assert "EVIDENCE" in quiz[1].content
    assert "issue_id" in quiz[1].content
    assert "targets array" in quiz[1].content


def test_repair_prompt_covers_one_issue_all_targets_and_source_errors() -> None:
    messages = repair_messages(
        "Caching",
        "issue_01",
        '{"issue_id":"issue_01","problem":"wrong"}',
        '{"block:sec_1/b5":{"id":"b5"},"key_point:1":{"index":1,"text":"old"}}',
        "SOURCE EVIDENCE",
        context_text="SECTION CONTEXT",
    )
    system = messages[0].content
    user = messages[1].content
    assert "ONE logical defect" in system
    assert "ALL affected targets" in system
    assert "Return ONLY" in system
    assert "RepairPatchSchema" in system
    assert '"issue_id":"...", "patches":[' in system
    assert "exactly one patch for every requested target" in system
    assert "preserve each target's stable id and block type" in system
    assert "never rewrite unrelated content" in system
    assert "consistent across all locations" in system
    assert "Correct demonstrably wrong source math or facts" in system
    assert "rather than copying the source error" in system
    assert "QuestionSchema" in system
    assert "4-option MCQ with exactly four distinct options" in system

    assert "TOPIC: Caching" in user
    assert "ISSUE ID: issue_01" in user
    assert 'ISSUE JSON:\n{"issue_id":"issue_01","problem":"wrong"}' in user
    assert 'AFFECTED TARGETS JSON:\n{"block:sec_1/b5"' in user
    assert "CONTEXT:\nSECTION CONTEXT" in user
    assert "SOURCE EVIDENCE:\nSOURCE EVIDENCE" in user
    assert '"issue_id": "issue_01"' in user
    assert '"patches"' in user and '"target_type": "block"' in user
    assert "Include exactly one patch for every target key" in user

    no_context = repair_messages("Caching", "issue_01", "{}", "{}", "EV")
    assert "CONTEXT:" not in no_context[1].content
    assert "SOURCE EVIDENCE:\nEV" in no_context[1].content


def test_verify_prompt_requests_explicit_verdicts_full_content_and_source_rules() -> None:
    messages = verify_repair_messages(
        "Caching",
        '[{"issue_id":"issue_01","problem":"wrong"}]',
        '{"block:sec_1/b5":{"id":"b5"}}',
        '[{"issue_id":"issue_01","patches":[]}]',
        "FULL LESSON",
        "FULL QUIZ",
        "EVIDENCE",
        verification_round=2,
    )
    system = messages[0].content
    user = messages[1].content
    assert "ORIGINAL FINDINGS only" in system
    assert "Do NOT perform a fresh general review" in system
    assert "explicit verdict for EVERY submitted issue_id" in system
    assert "missing verdict is a verification failure, never success" in system
    for status in (
        "resolved",
        "partially_resolved",
        "unresolved",
        "regression",
        "inconclusive",
    ):
        assert status in system
    assert "remaining_targets" in system
    assert "new_issues" in system
    assert "never use unrelated new issues to fail an unrelated successful repair" in system
    assert "newly discovered critical issues still prevent publication" in system
    assert (
        "Source material may contain factual, mathematical, typographical, or conceptual errors"
        in system
    )
    assert (
        "Verification must independently validate corrections and must not reject a correction "
        "solely because it differs from the source" in system
    )
    assert "verified to true" not in system

    assert "TOPIC: Caching" in user
    assert "VERIFICATION ROUND: 2" in user
    assert 'ORIGINAL FINDINGS JSON:\n[{"issue_id":"issue_01","problem":"wrong"}]' in user
    assert 'ORIGINAL AFFECTED CONTENT JSON:\n{"block:sec_1/b5"' in user
    assert 'PROPOSED CORRECTIONS JSON:\n[{"issue_id":"issue_01","patches":[]}]' in user
    assert "COMPLETE CURRENT LESSON:\nFULL LESSON" in user
    assert "COMPLETE CURRENT QUIZ:\nFULL QUIZ" in user
    assert "SOURCE EVIDENCE:\nEVIDENCE" in user
    assert '{"results": [' in user and '"new_issues"' in user
    assert "Include exactly one result for EVERY submitted issue_id" in user

    default_round = verify_repair_messages("Caching", "[]", "{}", "[]", "L", "Q", "E")
    assert "VERIFICATION ROUND: 1" in default_round[1].content


def test_review_schemas_normalize_aliases_and_preserve_block_ids() -> None:
    issue = ReviewIssueSchema.model_validate(
        {
            "issue_id": " issue_01 ",
            "section_id": " sec_1 ",
            "block_id": " b2 ",
            "category": "Factual Error",
            "severity": "blocker",
            "problem": "  Wrong result  ",
            "observed": " says 5 ",
            "expected": " says 6 ",
            "confidence": "certain",
            "suggestion": "Fix the total",
        }
    )
    assert issue.issue_id == "issue_01"
    assert issue.section_id == "sec_1"
    assert issue.block_id == "b2"
    assert issue.category == "factual_correctness"
    assert issue.severity == "critical"
    assert issue.problem == "Wrong result"
    assert issue.observed == "says 5"
    assert issue.expected == "says 6"
    assert issue.confidence == "high"
    assert issue.suggested_action == "Fix the total"

    aliases = {
        "quiz": "quiz_correctness",
        "diagram": "diagram_correctness",
        "worked example": "example_quality",
        "clarity": "beginner_understanding",
        "source": "source_consistency",
        "source error": "source_error",
        "source_error": "source_error",
        "source_material_error": "source_error",
        "Erroneous Source": "source_error",
        "error_in_source": "source_error",
        "weird-category": "other",
    }
    for raw, expected in aliases.items():
        assert ReviewIssueSchema(problem="p", category=raw).category == expected
    assert "source_error" in REVIEW_CATEGORIES
    assert ReviewIssueSchema(problem="p", severity="high").severity == "major"
    assert ReviewIssueSchema(problem="p", severity="low").severity == "minor"
    assert ReviewIssueSchema(problem="p", severity="info").severity == "suggestion"
    assert ReviewIssueSchema(problem="p", severity="unknown").severity == "major"
    assert ReviewIssueSchema(problem="").problem == "Unspecified issue"

    for raw in ("ok", "pass", "valid", "clean", "PASSED"):
        assert ContentReviewSchema(status=raw).status == "passed"
    for raw in ("issues", "fail", "needs_repair", "error"):
        assert ContentReviewSchema(status=raw).status == "needs_repair"


def test_review_issue_schema_parses_multi_targets_and_legacy_refs() -> None:
    issue = ReviewIssueSchema.model_validate(
        {
            "issueId": " issue_01 ",
            "category": "source_material_error",
            "severity": "critical",
            "problem": "Storage estimate is wrong",
            "observed": "365 TB",
            "expected": "36.5 TB",
            "confidence": "high",
            "targets": [
                {"type": "note_block", "section_id": " sec_b07 ", "id": " b5 "},
                {"kind": "lesson_block", "block_id": " b9 "},
                {"target_type": "key_point_ref", "id": "key_point:1"},
                {"type": "note_summary"},
                {"type": "quiz_question", "question_id": "q_1"},
            ],
        }
    )
    assert issue.issue_id == "issue_01"
    assert issue.category == "source_error"
    assert [target.type for target in issue.targets] == [
        "block",
        "block",
        "key_point",
        "summary",
        "question",
    ]
    assert issue.targets[0].section_id == "sec_b07"
    assert issue.targets[0].id == "b5"
    assert issue.targets[1].section_id == "" and issue.targets[1].id == "b9"
    assert issue.targets[2].id == "1"
    assert issue.targets[3].id == "summary"
    assert issue.targets[4].id == "q_1"
    # Legacy singular fields are populated from the first structured target.
    assert issue.section_id == "sec_b07"
    assert issue.block_id == "b5"
    assert issue.question_id == ""

    summary_issue = ReviewIssueSchema(problem="p", targets=[{"type": "summary", "id": ""}])
    assert summary_issue.block_id == "summary"
    assert summary_issue.section_id == ""

    key_point_issue = ReviewIssueSchema(problem="p", targets=[{"type": "key_point", "id": "2"}])
    assert key_point_issue.block_id == "key_point:2"

    question_issue = ReviewIssueSchema(problem="p", targets=[{"type": "question", "id": "q_9"}])
    assert question_issue.question_id == "q_9"

    target = ReviewTargetSchema.model_validate({"kind": "keypoint", "target_id": "key_point:7"})
    assert target.type == "key_point" and target.id == "7"


def test_review_issue_schema_coerces_string_target_labels() -> None:
    issue = ReviewIssueSchema.model_validate(
        {
            "issue_id": "issue_01",
            "problem": "Repeated storage error",
            "targets": ["b5", "b9", "key_point:1", "summary", "q_1"],
        }
    )
    assert [(t.type, t.section_id, t.id) for t in issue.targets] == [
        ("block", "", "b5"),
        ("block", "", "b9"),
        ("key_point", "", "1"),
        ("summary", "", "summary"),
        ("question", "", "q_1"),
    ]
    # Legacy refs come from the first coerced target.
    assert issue.block_id == "b5"

    single = ReviewIssueSchema(problem="p", targets="key_point:2")
    assert [(t.type, t.id) for t in single.targets] == [("key_point", "2")]

    empty = ReviewIssueSchema(problem="p", targets=None)
    assert empty.targets == []


def test_review_issue_legacy_singular_fields_derive_targets() -> None:
    block = ReviewIssueSchema(section_id="sec_1", block_id="b2", problem="p")
    assert [(t.type, t.section_id, t.id) for t in block.targets] == [("block", "sec_1", "b2")]

    summary = ReviewIssueSchema(block_id=" summary ", problem="p")
    assert [(t.type, t.id) for t in summary.targets] == [("summary", "summary")]

    summary_section = ReviewIssueSchema(section_id="Summary", problem="p")
    assert [(t.type, t.id) for t in summary_section.targets] == [("summary", "summary")]

    key_point = ReviewIssueSchema(block_id="key_point:2", problem="p")
    assert [(t.type, t.id) for t in key_point.targets] == [("key_point", "2")]

    question = ReviewIssueSchema(question_id="q_1", problem="p")
    assert [(t.type, t.id) for t in question.targets] == [("question", "q_1")]

    no_refs = ReviewIssueSchema(problem="p")
    assert no_refs.targets == []


def test_repair_schemas_validate_multi_patch_and_legacy_single_target() -> None:
    patch = RepairPatchSchema.model_validate(
        {
            "issue_id": " issue_01 ",
            "patches": [
                {
                    "target_type": "block",
                    "section_id": " sec_1 ",
                    "target_id": " b5 ",
                    "block": {"id": "b5", "type": "paragraph", "text": "fixed"},
                },
                {"type": "keypoint", "id": "1", "content": "corrected point"},
                {"target_kind": "note_summary", "target_id": "summary", "text": "new summary"},
                {
                    "target_type": "quiz_question",
                    "question_id": "q1",
                    "question": {
                        "type": "truefalse",
                        "prompt": "P",
                        "options": ["True", "False"],
                        "answer": "False",
                        "explanation": "E",
                    },
                },
            ],
        }
    )
    assert patch.issue_id == "issue_01"
    assert len(patch.patches) == 4
    assert patch.patches[0].target_type == "block"
    assert patch.patches[0].section_id == "sec_1"
    assert patch.patches[0].target_id == "b5"
    assert patch.patches[0].block is not None and patch.patches[0].block.id == "b5"
    assert patch.patches[1].target_type == "key_point"
    assert patch.patches[1].target_id == "1"
    assert patch.patches[1].text == "corrected point"
    assert patch.patches[2].target_type == "summary"
    assert patch.patches[2].text == "new summary"
    assert patch.patches[3].target_type == "question"
    assert patch.patches[3].question is not None
    assert patch.patches[3].question.answer == "False"
    # Multi-patch responses do not populate legacy single-target fields.
    assert patch.target_id == "" and patch.block is None

    legacy = RepairPatchSchema.model_validate(
        {
            "target_kind": "note_block",
            "target_id": " b1 ",
            "block": {"id": "b1", "type": "paragraph", "text": "fixed"},
        }
    )
    assert legacy.target_type == "block"
    assert legacy.target_id == "b1"
    assert legacy.block is not None and legacy.block.id == "b1"
    # The schema does not auto-populate patches from legacy single-target fields.
    assert legacy.patches == []

    summary = RepairPatchSchema.model_validate({"target_type": "summary", "text": "new"})
    assert summary.target_type == "summary" and summary.text == "new"

    key_point = RepairPatchSchema.model_validate(
        {"target_type": "keypoint", "target_id": "key_point:2", "text": "fixed point"}
    )
    assert key_point.target_type == "key_point"
    assert key_point.target_id == "key_point:2"

    question = RepairPatchSchema.model_validate(
        {
            "target_type": "question",
            "target_id": "q1",
            "question": {
                "type": "truefalse",
                "prompt": "P",
                "options": ["True", "False"],
                "answer": "False",
                "explanation": "E",
            },
        }
    )
    assert question.question is not None and question.question.answer == "False"

    full_key = RepairTargetPatchSchema.model_validate(
        {"target_type": "key_point", "target_id": " key_point:2 "}
    )
    assert full_key.target_id == "key_point:2"
    full_block = RepairTargetPatchSchema.model_validate(
        {"target_type": "block", "target_id": " block:sec/b5 ", "section_id": " sec "}
    )
    assert full_block.target_id == "block:sec/b5"
    assert full_block.section_id == "sec"

    block = NoteBlockSchema.model_validate(
        {"id": "manual-b9", "type": "paragraph", "text": "kept id"}
    )
    assert block.id == "manual-b9"


def test_verification_schema_uses_explicit_verdicts_and_status_aliases() -> None:
    assert "verified" not in RepairVerificationSchema.model_fields
    assert "remaining_issues" not in RepairVerificationSchema.model_fields

    legacy = RepairVerificationSchema.model_validate(
        {"verified": True, "remaining_issues": [{"problem": "old", "severity": "major"}]}
    )
    assert legacy.results == [] and legacy.new_issues == []
    assert not hasattr(legacy, "verified")

    status_cases = {
        "ok": "resolved",
        "fixed": "resolved",
        "resolved": "resolved",
        "pass": "resolved",
        "passed": "resolved",
        "partial": "partially_resolved",
        "partially_resolved": "partially_resolved",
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
        "something_else": "inconclusive",
    }
    for raw, expected in status_cases.items():
        assert IssueVerdictSchema(issue_id="issue_01", status=raw).status == expected
    assert IssueVerdictSchema(issue_id="issue_01").status == "inconclusive"

    verification = RepairVerificationSchema.model_validate(
        {
            "results": [
                {"id": "issue_01", "status": "ok", "reason": " fixed "},
                {
                    "issue_id": "issue_02",
                    "status": "partial",
                    "remaining": ["b9", "key_point:1"],
                    "reason": "still wrong",
                },
                {
                    "issue_id": "issue_03",
                    "status": "failed",
                    "unresolved_targets": [{"type": "block", "section_id": "sec_1", "id": "b5"}],
                },
                {
                    "issue_id": "issue_04",
                    "status": "introduced_error",
                    "remaining_targets": "summary",
                },
                {"issue_id": "issue_05", "status": "needs_review"},
            ],
            "new_issues": [
                {
                    "issue_id": "issue_06",
                    "category": "source_error",
                    "severity": "critical",
                    "problem": "new critical finding",
                    "targets": [{"type": "block", "section_id": "sec_1", "id": "b1"}],
                }
            ],
        }
    )
    assert [result.status for result in verification.results] == [
        "resolved",
        "partially_resolved",
        "unresolved",
        "regression",
        "inconclusive",
    ]
    assert verification.results[0].issue_id == "issue_01"
    assert verification.results[0].reason == "fixed"
    assert [(t.type, t.section_id, t.id) for t in verification.results[1].remaining_targets] == [
        ("block", "", "b9"),
        ("key_point", "", "1"),
    ]
    assert verification.results[2].remaining_targets == [
        ReviewTargetSchema(type="block", section_id="sec_1", id="b5")
    ]
    assert verification.results[3].remaining_targets == [
        ReviewTargetSchema(type="summary", id="summary")
    ]
    assert len(verification.new_issues) == 1
    assert verification.new_issues[0].category == "source_error"
    assert verification.new_issues[0].targets[0].id == "b1"

    aliased = RepairVerificationSchema.model_validate(
        {
            "verdicts": [{"issue_id": "i1", "status": "pass"}],
            "observations": [{"problem": "unrelated", "targets": [{"type": "block", "id": "b1"}]}],
        }
    )
    assert aliased.results[0].status == "resolved"
    assert len(aliased.new_issues) == 1


def test_issue_verdict_remaining_targets_normalizes_string_labels() -> None:
    verdict = IssueVerdictSchema.model_validate(
        {
            "issue_id": " issue_01 ",
            "status": "partially_resolved",
            "remaining_targets": [
                "summary",
                "key_point:2",
                "kp:3",
                "question:q_7",
                "q_8",
                "block:sec_1/b5",
                "b9",
                "   ",
                {"type": "block", "section_id": "sec_2", "id": "b4"},
            ],
            "detail": " still wrong ",
        }
    )
    assert verdict.issue_id == "issue_01"
    assert verdict.reason == "still wrong"
    assert [(t.type, t.section_id, t.id) for t in verdict.remaining_targets] == [
        ("summary", "", "summary"),
        ("key_point", "", "2"),
        ("key_point", "", "3"),
        ("question", "", "q_7"),
        ("question", "", "q_8"),
        ("block", "sec_1", "b5"),
        ("block", "", "b9"),
        ("block", "sec_2", "b4"),
    ]

    single = IssueVerdictSchema.model_validate(
        {"id": "issue_02", "status": "unresolved", "remaining": "block:sec_1/b5"}
    )
    assert single.issue_id == "issue_02"
    assert single.remaining_targets == [
        ReviewTargetSchema(type="block", section_id="sec_1", id="b5")
    ]
