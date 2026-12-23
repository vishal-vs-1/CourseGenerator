"""Quiz assembly: seeded weighted sampling and option shuffling.

Pure functions so the invariants (no repeated question, answer survives
shuffling, weights prefer unseen/weak questions) can be tested without a
database or a web server.
"""

from __future__ import annotations

import random
from collections.abc import Collection, Mapping, Sequence

from ..domain.models import Question

# Per-question counters: (times_seen, correct, wrong).
Stats = tuple[int, int, int]


def sample_weight(times_seen: int, wrong: int) -> float:
    """Prefer unseen questions, then ones answered wrong, then the stalest.

    The base weight keeps every question reachable; the bonuses only bias the
    draw. Values are relative, not probabilities.

    Args:
        times_seen: How often the question has been served.
        wrong: How often it was answered incorrectly.

    Returns:
        Positive relative sampling weight.
    """
    return 1 + 3 * (times_seen == 0) + 2 * (wrong > 0) + 1 / (1 + times_seen)


def make_session(
    questions: Sequence[Question],
    count: int,
    seed: int,
    stats: Mapping[str, Stats] | None = None,
    recent_ids: Collection[str] | None = None,
) -> tuple[list[Question], dict[str, list[int]]]:
    """Pick ``count`` questions without replacement and shuffle each one's options.

    Sampling uses the Efraimidis-Spirakis trick: give every question the key
    ``u ** (1 / weight)`` and keep the largest keys. That is a weighted draw
    without replacement, deterministic for a given seed.

    ``recent_ids`` (questions used by recent sessions) are excluded from the
    pool when enough unseen questions remain, so sessions do not repeat
    themselves back-to-back; the exclusion never empties the session.

    Returns the selected questions and, per question id, the permutation to apply
    to its canonical options. The answer is stored as text, so any permutation is
    safe by construction.

    Args:
        questions: Candidate pool.
        count: How many questions to draw (at least 1).
        seed: RNG seed, persisted with the session for exact replay.
        stats: Per-question ``(times_seen, correct, wrong)`` counters.
        recent_ids: Question ids used by recent sessions to exclude.

    Returns:
        ``(picked_questions, option_orders_by_question_id)``.

    Raises:
        ValueError: ``count`` is less than 1.
    """
    if count < 1:
        raise ValueError("count must be at least 1")
    pool = list(questions)
    if recent_ids:
        fresh = [question for question in pool if question.id not in set(recent_ids)]
        if len(fresh) >= min(count, len(pool)):
            pool = fresh
    rng = random.Random(seed)
    scored: list[tuple[float, Question]] = []
    for question in pool:
        times_seen, _, wrong = (stats or {}).get(question.id, (0, 0, 0))
        weight = sample_weight(times_seen, wrong)
        scored.append((rng.random() ** (1.0 / weight), question))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    picked = [question for _, question in scored[:count]]
    orders = {
        question.id: rng.sample(range(len(question.options)), len(question.options))
        for question in picked
        if question.options
    }
    return picked, orders


def shuffled_options(question: Question, order: Sequence[int]) -> list[str]:
    """Apply a stored permutation to a question's canonical options.

    Args:
        question: Question whose options are permuted.
        order: Permutation of ``range(len(question.options))``.

    Returns:
        Options in display order; the answer text is always still present.
    """
    return [question.options[index] for index in order]
