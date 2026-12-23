"""Regression tests for hardening fixes: question shapes, diagrams, sampler, properties."""

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.llm.schemas import QuestionSchema
from course_generator.notes.diagrams import validate_mermaid
from course_generator.quiz.generator import to_question
from course_generator.quiz.sampler import make_session, shuffled_options
from course_generator.selection.parse import parse_selection
from course_generator.storage.db import Database


def _schema(**overrides: object) -> QuestionSchema:
    """A minimally valid MCQ schema, overridable per test."""
    data: dict[str, object] = {
        "type": "mcq",
        "prompt": "Why?",
        "options": ["a", "b"],
        "answer": "a",
        "explanation": "because",
        "difficulty": 2,
    }
    data.update(overrides)
    return QuestionSchema(**data)  # type: ignore[arg-type]


def test_quiz_questions_never_keep_citations() -> None:
    """Questions are citation-free even if a model volunteers a source_ref."""
    item = QuestionSchema.model_validate(
        {
            "type": "mcq",
            "prompt": "Why?",
            "options": ["a", "b"],
            "answer": "a",
            "explanation": "because",
            "source_ref": {"source_id": "src_1", "kind": "youtube_video", "ts": "01:00"},
        }
    )
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.source_ref is None


def test_truefalse_is_normalized_to_canonical_options() -> None:
    item = _schema(type="true/false", options=[], answer="false")
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.type is QuestionType.TRUE_FALSE
    assert question.options == ("True", "False")
    assert question.answer == "False"


def test_short_answer_drops_options_and_requires_an_answer() -> None:
    item = _schema(type="short_answer", options=["unused"], answer="gzip", explanation="fast")
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.type is QuestionType.SHORT
    assert question.options == ()
    assert question.answer == "gzip"
    assert to_question("c1", "t1", _schema(type="short", options=[], answer="")) is None


def test_mcq_with_answer_not_in_options_is_dropped() -> None:
    assert to_question("c1", "t1", _schema(answer="z")) is None


def test_mermaid_validation_rejects_fence_breakout_and_garbage() -> None:
    assert validate_mermaid("flowchart LR\n  A[a] --> B[b]") is None
    assert validate_mermaid("flowchart LR\n  A[a]\n```\nrm -rf /") is not None
    assert validate_mermaid("not a diagram at all") is not None
    assert validate_mermaid("flowchart LR\n  A[a --> B") is not None
    many_nodes = "flowchart LR\n" + "\n".join(f"  N{i}[node {i}]" for i in range(20))
    assert validate_mermaid(many_nodes) is not None


def _question(index: int) -> Question:
    return Question(
        id=f"q{index}",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt=f"Question {index}?",
        options=("a", "b"),
        answer="a",
        explanation="because",
        difficulty=2,
        source_ref=None,
    )


def test_sampler_excludes_recently_used_questions() -> None:
    questions = [_question(index) for index in range(6)]

    picked, _ = make_session(questions, 2, seed=3, recent_ids={"q0", "q1", "q2", "q3"})

    assert {item.id for item in picked} <= {"q4", "q5"}


def test_sampler_recent_exclusion_never_empties_the_session() -> None:
    questions = [_question(index) for index in range(3)]

    picked, _ = make_session(questions, 3, seed=3, recent_ids={"q0", "q1", "q2"})

    assert len(picked) == 3


try:
    from hypothesis import given
    from hypothesis import strategies as st

    _HAS_HYPOTHESIS = True
except ImportError:  # dev extra not installed: property tests are skipped, not failed
    _HAS_HYPOTHESIS = False


if _HAS_HYPOTHESIS:

    @given(st.lists(st.integers(min_value=1, max_value=25), min_size=1, max_size=8, unique=True))
    def test_property_selection_range_round_trip(indices: list[int]) -> None:
        spec = ",".join(str(index) for index in sorted(indices))
        assert parse_selection(spec, 25) == frozenset(i - 1 for i in indices)

    @given(
        st.lists(
            st.text(min_size=1, max_size=8).filter(lambda s: s.strip() == s and "|" not in s),
            min_size=2,
            max_size=6,
            unique=True,
        ),
        st.integers(min_value=0, max_value=100),
    )
    def test_property_shuffle_preserves_answer(options: list[str], seed: int) -> None:
        question = Question(
            id="q",
            course_id="c1",
            topic_id=None,
            origin=QuestionOrigin.VIDEO,
            type=QuestionType.MCQ,
            prompt="?",
            options=tuple(options),
            answer=options[0],
            explanation="e",
            difficulty=1,
            source_ref=None,
        )
        picked, orders = make_session([question], 1, seed=seed)
        assert picked[0].answer in shuffled_options(question, orders[question.id])


def test_selection_parser_round_trips_ranges() -> None:
    # Deterministic stand-in for the property test below (runs everywhere):
    # a generated range spec parses back to exactly that range.
    for start in range(1, 10):
        for length in range(1, 6):
            end = start + length - 1
            assert parse_selection(f"{start}-{end}", 20) == frozenset(range(start - 1, end))


def test_shuffled_options_preserve_the_answer() -> None:
    # Deterministic stand-in for the hypothesis property: every permutation of
    # a 4-option question keeps the answer reachable and the set intact.
    import itertools

    question = Question(
        id="q",
        course_id="c1",
        topic_id=None,
        origin=QuestionOrigin.VIDEO,
        type=QuestionType.MCQ,
        prompt="?",
        options=("a", "b", "c", "d"),
        answer="c",
        explanation="e",
        difficulty=1,
        source_ref=None,
    )
    for order in itertools.permutations(range(4)):
        shuffled = shuffled_options(question, list(order))
        assert set(shuffled) == set(question.options)
        assert question.answer in shuffled


def test_llm_cache_table_is_gone(tmp_path) -> None:
    """No stale prompt-hash answers can resurface: migration 009 drops the table."""
    db = Database(tmp_path / "cache.db")
    try:
        names = {
            row["name"] for row in db.query("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
        assert "llm_cache" not in names
    finally:
        db.close()
