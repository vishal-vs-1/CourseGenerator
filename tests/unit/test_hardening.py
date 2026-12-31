"""Regression tests for hardening fixes: question shapes, diagrams, sampler, properties."""

from course_generator.domain.enums import QuestionOrigin, QuestionType
from course_generator.domain.models import Question
from course_generator.llm.schemas import QuestionSchema
from course_generator.notes.diagrams import validate_mermaid
from course_generator.quiz.generator import balanced_option_order, to_question
from course_generator.quiz.sampler import make_session, shuffled_options
from course_generator.selection.parse import parse_selection
from course_generator.storage.db import Database


def _schema(**overrides: object) -> QuestionSchema:
    """A minimally valid four-option MCQ schema, overridable per test."""
    data: dict[str, object] = {
        "type": "mcq",
        "prompt": "Why?",
        "options": ["a", "b", "c", "d"],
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
            "options": ["a", "b", "c", "d"],
            "answer": "a",
            "explanation": "because",
            "source_ref": {"source_id": "src_1", "kind": "youtube_video", "ts": "01:00"},
        }
    )
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.source_ref is None


def test_truefalse_is_normalized_to_canonical_options() -> None:
    item = _schema(
        type="true/false",
        options=[],
        answer="false",
        accepted_answers=["False", "No"],
        rubric=["ignored"],
    )
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.type is QuestionType.TRUE_FALSE
    assert question.options == ("True", "False")
    assert question.answer == "False"
    assert question.accepted_answers == ()
    assert question.rubric == ()
    assert question.grading == "exact"


def test_short_answer_drops_options_and_requires_an_answer() -> None:
    item = _schema(type="short_answer", options=["unused"], answer="gzip", explanation="fast")
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.type is QuestionType.SHORT
    assert question.options == ()
    assert question.answer == "gzip"
    assert question.accepted_answers == ("gzip",)
    assert to_question("c1", "t1", _schema(type="short", options=[], answer="")) is None


def test_mcq_with_answer_not_in_options_is_dropped() -> None:
    assert to_question("c1", "t1", _schema(answer="z")) is None


def test_mcq_requires_exactly_four_distinct_nonempty_options() -> None:
    """New deterministic validation rejects 2-3 option, duplicate, or blank MCQs."""
    assert to_question("c1", "t1", _schema(options=["a", "b"], answer="a")) is None
    assert to_question("c1", "t1", _schema(options=["a", "b", "c"], answer="a")) is None
    assert to_question("c1", "t1", _schema(options=["a", "b", "c", "d", "e"], answer="a")) is None
    assert to_question("c1", "t1", _schema(options=["a", "b", "c", " "], answer="a")) is None
    assert to_question("c1", "t1", _schema(options=["a", "a", "c", "d"], answer="a")) is None
    assert to_question("c1", "t1", _schema(options=["a", "A", "c", "d"], answer="a")) is None


def test_mcq_option_feedback_and_rotation_keep_answer_attached() -> None:
    """Option feedback is keyed by option text and survives deterministic rotation."""
    item = _schema(
        prompt="Which codec is fastest for tiny payloads?",
        options=[
            {"text": "gzip", "feedback": "Correct: low CPU overhead."},
            {"text": "brotli", "feedback": "Better for large documents."},
            {"text": "zstd", "feedback": "Good general compromise."},
            {"text": "bzip2", "feedback": "High compression, slow."},
        ],
        answer="gzip",
        category=" Application ",
        objective=" Choose the fastest codec. ",
        section=" Compression tradeoffs ",
        difficulty=9,
        accepted_answers=["ignored"],
        grading="rubric",
        rubric=["ignored"],
    )
    question = to_question("c1", "t1", item)

    assert question is not None
    assert question.answer == "gzip"
    assert question.answer in question.options
    assert set(question.options) == {"gzip", "brotli", "zstd", "bzip2"}
    assert list(question.options) == balanced_option_order(
        ["gzip", "brotli", "zstd", "bzip2"], "Which codec is fastest for tiny payloads?"
    )
    assert question.option_feedback == {
        "gzip": "Correct: low CPU overhead.",
        "brotli": "Better for large documents.",
        "zstd": "Good general compromise.",
        "bzip2": "High compression, slow.",
    }
    assert question.category == "application"
    assert question.objective == "Choose the fastest codec."
    assert question.section == "Compression tradeoffs"
    assert question.difficulty == 3
    assert question.accepted_answers == ()
    assert question.rubric == ()
    assert question.grading == "exact"


def test_mcq_option_rotation_is_deterministic_and_balanced() -> None:
    """The same prompt rotates identically; different prompts spread the answer."""
    options = ("alpha", "beta", "gamma", "delta")
    first = balanced_option_order(options, "Prompt one")
    again = balanced_option_order(options, "Prompt one")
    assert first == again
    assert sorted(first) == sorted(options)
    positions = set()
    for index in range(20):
        rotated = balanced_option_order(options, f"Question {index}?")
        positions.add(rotated.index("alpha"))
    assert positions == {0, 1, 2, 3}
    assert balanced_option_order(("only",), "anything") == ["only"]


def test_short_accepted_answers_are_cleaned_deduped_and_fallback_to_answer() -> None:
    """Short answers keep cleaned alternatives; no alternatives defaults to answer."""
    item = _schema(
        type="short",
        options=[],
        answer="gzip",
        accepted_answers=[" GNU zip ", "GNU zip", "gz", ""],
    )
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.accepted_answers == ("GNU zip", "gz")
    assert question.grading == "exact"

    fallback = to_question(
        "c1", "t1", _schema(type="short", options=[], answer="gzip", accepted_answers=[])
    )
    assert fallback is not None
    assert fallback.accepted_answers == ("gzip",)


def test_long_descriptive_short_answer_is_dropped_in_exact_mode() -> None:
    """Exact short answers must stay objective and concise."""
    long_answer = "Ownership moves the value and invalidates the original binding every time"
    assert len(long_answer.split()) > 8
    item = _schema(type="short", options=[], answer=long_answer)
    assert to_question("c1", "t1", item) is None

    boundary = "one two three four five six seven eight"
    item = _schema(type="short", options=[], answer=boundary)
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.answer == boundary


def test_rubric_short_answer_keeps_rubric_and_never_uses_accepted_answers() -> None:
    """Rubric short answers require criteria and ignore string-match alternatives."""
    item = _schema(
        type="short",
        options=[],
        answer="A move transfers ownership and makes the old binding unusable.",
        grading="rubric",
        rubric=[" Mentions transfer ", "mentions transfer", "Mentions invalidation", ""],
        accepted_answers=["ignored"],
    )
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.grading == "rubric"
    assert question.rubric == ("Mentions transfer", "Mentions invalidation")
    assert question.accepted_answers == ()
    assert question.options == ()

    no_rubric = _schema(
        type="short", options=[], answer="Model answer", grading="rubric", rubric=[]
    )
    assert to_question("c1", "t1", no_rubric) is None


def test_category_falls_back_to_understanding_and_metadata_is_trimmed() -> None:
    """Unknown categories normalize safely; explanation is required."""
    item = _schema(category="made-up", objective="  obj  ", section="  sec  ")
    question = to_question("c1", "t1", item)
    assert question is not None
    assert question.category == "understanding"
    assert question.objective == "obj"
    assert question.section == "sec"
    assert to_question("c1", "t1", _schema(explanation="   ")) is None
    assert to_question("c1", "t1", _schema(difficulty=-5)).difficulty == 1  # type: ignore[union-attr]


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
