"""Unit tests for seeded quiz sampling and option shuffling."""

import pytest

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.quiz.sampler import make_session, sample_weight, shuffled_options


def question(index: int, options: tuple[str, ...]) -> Question:
    """A valid MCQ used as sampling input."""
    return Question(
        id=f"q{index}",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt=f"Question {index}?",
        options=options,
        answer=options[0],
        explanation="because",
        difficulty=2,
        source_ref=None,
    )


def test_session_has_no_repeated_questions() -> None:
    questions = [question(index, ("a", "b", "c")) for index in range(10)]

    picked, _ = make_session(questions, 5, seed=1)

    assert len({item.id for item in picked}) == 5


def test_session_is_deterministic_for_a_seed() -> None:
    questions = [question(index, ("a", "b", "c")) for index in range(10)]

    assert make_session(questions, 5, seed=7)[0] == make_session(questions, 5, seed=7)[0]


def test_count_is_capped_by_the_bank() -> None:
    picked, _ = make_session([question(1, ("a", "b"))], 5, seed=1)

    assert len(picked) == 1


def test_option_shuffle_preserves_the_answer() -> None:
    item = question(1, ("gzip", "brotli", "zstd"))

    _, orders = make_session([item], 1, seed=3)
    options = shuffled_options(item, orders[item.id])

    assert set(options) == set(item.options)
    assert item.answer in options


def test_count_must_be_positive() -> None:
    with pytest.raises(ValueError):
        make_session([], 0, seed=1)


def test_weights_prefer_unseen_then_wrong_then_seen() -> None:
    unseen = sample_weight(0, 0)
    seen_wrong = sample_weight(5, 2)
    seen_correct = sample_weight(5, 0)

    assert unseen > seen_wrong > seen_correct


def test_stats_influence_selection_across_seeds() -> None:
    questions = [question(index, ("a", "b")) for index in range(6)]
    stats = {item.id: (5, 0, 3) for item in questions[:5]}  # five weak, one fresh

    def fresh_picks(stats_arg: dict[str, tuple[int, int, int]] | None) -> int:
        return sum(
            make_session(questions, 1, seed=seed, stats=stats_arg)[0][0].id == "q5"
            for seed in range(100)
        )

    # The unseen weight (5) beats each weak one (~3.17): ~24% vs ~17% uniform.
    assert fresh_picks(stats) > fresh_picks(None)


def test_stats_must_not_break_the_session() -> None:
    picked, orders = make_session(
        [question(1, ("gzip", "brotli"))], 1, seed=2, stats={"q1": (3, 1, 2)}
    )

    assert len(picked) == 1
    assert len(orders["q1"]) == 2
