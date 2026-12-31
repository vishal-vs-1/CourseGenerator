"""Unit tests for build completion review/rollback message helpers."""

from __future__ import annotations

from course_generator.web.builds import _review_suffix, _saved_count_suffix


def test_saved_count_suffix_reports_actual_totals_only_when_blocked() -> None:
    review = {"mode": "thorough", "blocked_topics": ["t1", "t2"]}
    counts = {"notes_count": 14, "questions_count": 129}

    assert _saved_count_suffix(review, counts) == (
        " Saved after rollback: 14 notes, 129 questions (2 blocked topics)."
    )


def test_saved_count_suffix_handles_zero_rollback_counts() -> None:
    review = {"mode": "standard", "blocked_topics": ["t1"]}

    assert _saved_count_suffix(review, {"notes_count": 0, "questions_count": 0}) == (
        " Saved after rollback: 0 notes, 0 questions (1 blocked topics)."
    )


def test_saved_count_suffix_omits_for_clean_or_disabled_runs() -> None:
    counts = {"notes_count": 3, "questions_count": 4}

    assert _saved_count_suffix({"mode": "standard", "blocked_topics": []}, counts) == ""
    assert _saved_count_suffix({"mode": "off", "blocked_topics": ["t1"]}, counts) == ""
    assert _saved_count_suffix(None, counts) == ""
    assert _saved_count_suffix({"mode": "standard", "blocked_topics": ["t1"]}, None) == ""


def test_review_suffix_keeps_blocked_count_with_saved_totals() -> None:
    review = {
        "mode": "thorough",
        "reviewed_topics": 18,
        "issues_corrected": 91,
        "unresolved_count": 106,
        "blocked_topics": ["t1", "t2", "t3", "t4"],
    }
    counts = {"notes_count": 14, "questions_count": 129}

    message = _review_suffix(review) + _saved_count_suffix(review, counts)

    assert "Review: 18 topics reviewed, 91 issues corrected, 106 require attention." in message
    assert "Blocked topics: 4." in message
    assert "Saved after rollback: 14 notes, 129 questions (4 blocked topics)." in message
