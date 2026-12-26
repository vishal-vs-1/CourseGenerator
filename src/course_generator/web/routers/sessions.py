"""Practice session routes: fetch, drafts, idempotent grading, explanations.

Serves session questions with stored option shuffling, persists in-progress
drafts and navigator state (current question index + flagged questions),
grades submissions exactly once from an immutable results snapshot
(resubmissions replay stored outcomes without double-counting mastery stats,
and later question edits/deletions never rewrite historical results), and
returns cached-or-fresh styled explanations for one answered question.
Grading updates latest-attempt mastery only; spaced-repetition scheduling
happens solely through explicit review rating calls, never automatically on
quiz submission.

Boundaries:
- Grading helpers read/write repositories only; HTTP models stay in this module.
"""

from __future__ import annotations

import hashlib
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...domain.enums import ExplanationStyle
from ...llm.prompts import PROMPT_VERSION, explain_messages
from ...llm.schemas import ExplanationSchema
from ...quiz.sampler import shuffled_options
from ..deps import AppContainer
from ..progress import fully_mastered_topic_ids
from ..serializers import _answers_match, _question_json


class _DraftSave(BaseModel):
    """POST /api/sessions/{id}/draft body: answers plus optional navigator state."""

    answers: dict[str, str] = Field(default_factory=dict)
    current_index: int | None = Field(default=None, ge=0)
    flags: list[str] | None = None


class _ResultsSubmit(BaseModel):
    """POST /api/sessions/{id}/results body: question id -> chosen answer text.

    Legacy clients may still send ``confidence``/``ratings`` fields; Pydantic's
    default extra-field ignoring keeps those requests accepted while mastery is
    driven solely by latest-attempt correctness.
    """

    answers: dict[str, str] = Field(default_factory=dict)


def _result_question_json(question: Any) -> dict[str, Any]:
    """Serialize a result's question whether it is a snapshot dict or model."""
    if isinstance(question, dict):
        return dict(question)
    return _question_json(question)


def _serialize_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Serialize graded result entries for API responses."""
    return [
        {
            "question": _result_question_json(result["question"]),
            "chosen": str(result["chosen"]),
            "correct": bool(result["correct"]),
        }
        for result in results
    ]


def _live_questions(container: AppContainer, session: Any) -> list[Any]:
    """Questions of a session that still exist, in their frozen order.

    A rebuild may replace unanswered questions while a quiz is open. Those are
    skipped so the rest of the quiz stays usable.

    Args:
        container: App dependency container.
        session: Stored practice session.

    Returns:
        The remaining questions, never empty.

    Raises:
        LookupError: Every question of the session was removed.
    """
    by_id = container.questions.get_many(session.question_ids)
    found = [by_id[qid] for qid in session.question_ids if qid in by_id]
    if not found:
        raise LookupError("the questions of this quiz were removed; please start a new quiz")
    return found


def _grade_stored_session(
    container: AppContainer, session_id: str
) -> tuple[Any, list[dict[str, Any]]]:
    """Return stored grading without mutating stats.

    Snapshot rows (all modern submissions) return their frozen results so
    edits or deletions of source questions never change history. Legacy rows
    without a snapshot fall back to re-grading stored answers against the
    current bank.
    """
    session = container.sessions.get(session_id)
    snapshot = container.sessions.get_results_snapshot(session_id)
    if snapshot is not None:
        return session, snapshot
    stored = container.sessions.get_answers(session_id)
    results: list[dict[str, Any]] = []
    for question in _live_questions(container, session):
        chosen = stored.get(question.id, "")
        results.append(
            {
                "question": question,
                "chosen": chosen,
                "correct": _answers_match(question, chosen),
            }
        )
    return session, results


def _grade_session(
    container: AppContainer,
    session_id: str,
    answers: dict[str, str],
) -> tuple[Any, list[dict[str, Any]], list[str]]:
    """Grade a session once; resubmissions return the stored grading.

    The first submit persists answers plus an immutable snapshot of the graded
    questions/chosen/correct entries and records question stats only (latest
    mastery is the single source of truth). ``newly_mastered_topic_ids`` is
    computed from the actual before/after full-question-mastery transition so
    manual reading completion or previously mastered topics never re-trigger a
    celebration, and persisted with the submission so GET results can replay
    it without client sessionStorage. A later submit is a no-op returning
    empty newly-mastered ids, preventing double-counted mastery stats.
    """
    if container.sessions.is_submitted(session_id):
        stored_session, stored_results = _grade_stored_session(container, session_id)
        return stored_session, stored_results, []
    session = container.sessions.get(session_id)
    course_id = container.sessions.get_course_id(session_id)
    mastered_before = fully_mastered_topic_ids(container, course_id)
    results: list[dict[str, Any]] = []
    for question in _live_questions(container, session):
        chosen = answers.get(question.id, "")
        results.append(
            {
                "question": question,
                "chosen": chosen,
                "correct": _answers_match(question, chosen),
            }
        )
    # Freeze the serialized question text with the grade before persisting so
    # editing/deleting the live question later cannot alter this history.
    snapshot = [
        {
            "question": _question_json(result["question"]),
            "chosen": result["chosen"],
            "correct": result["correct"],
        }
        for result in results
    ]
    for result in results:
        if not str(result["chosen"]).strip():
            # Skipped is not wrong: the question stays "unseen" for practice.
            continue
        # Mastery only: no automatic SM-2 scheduling or streak activity here.
        container.questions.record_answer(result["question"].id, result["correct"])
    mastered_after = fully_mastered_topic_ids(container, course_id)
    newly_mastered = sorted(mastered_after - mastered_before)
    container.sessions.save_answers(
        session_id,
        answers,
        snapshot,
        newly_mastered_topic_ids=newly_mastered,
    )
    return session, results, newly_mastered


def _explain_text(
    container: AppContainer, session_id: str, question_id: str, style: str, answer: str
) -> tuple[Any, Any, str]:
    """Cached-or-fresh styled explanation for one answered question."""
    try:
        ExplanationStyle(style)
    except ValueError:
        valid = ", ".join(s.value for s in ExplanationStyle)
        raise ValueError(f"unknown explanation style '{style}'; use one of: {valid}") from None
    session = container.sessions.get(session_id)
    question = container.questions.get(question_id)
    answer = answer[:2000]
    answer_hash = hashlib.sha256(answer.encode("utf-8")).hexdigest()[:16]
    cached = container.explanations.get(question_id, style, answer_hash, PROMPT_VERSION)
    if cached is None:
        excerpt = (
            question.source_ref.excerpt
            if question.source_ref and question.source_ref.excerpt
            else question.explanation
        )
        schema = container.active_llm.complete(
            task="explain",
            prompt_version=PROMPT_VERSION,
            messages=explain_messages(
                question.prompt,
                question.answer,
                answer or None,
                style,
                excerpt,
                options=question.options,
                explanation=question.explanation,
            ),
            schema=ExplanationSchema,
        )
        cached = schema.text
        container.explanations.put(question_id, style, answer_hash, PROMPT_VERSION, cached)
    return session, question, cached


def build_sessions_router(container: AppContainer) -> APIRouter:
    """Create the practice-session route group.

    Args:
        container: App dependency container.

    Returns:
        APIRouter with session fetch/draft/results/explain routes registered.
    """
    router = APIRouter()

    @router.get("/api/sessions/{session_id}")
    def api_get_session(session_id: str) -> dict[str, Any]:
        """Session questions with options in their stored shuffled order."""
        session = container.sessions.get(session_id)
        items = []
        for question in _live_questions(container, session):
            order = session.option_orders.get(question.id, list(range(len(question.options))))
            items.append(
                {
                    "question": _question_json(question),
                    "options": shuffled_options(question, order),
                }
            )
        return {
            "session_id": session.id,
            "seed": session.seed,
            "items": items,
            "draft_answers": container.sessions.get_draft(session.id),
            "current_index": container.sessions.get_current_index(session.id),
            "flags": container.sessions.get_flags(session.id),
            "submitted": container.sessions.is_submitted(session.id),
            "timer_expires_at": container.sessions.get_timer_expires_at(session.id),
        }

    @router.post("/api/sessions/{session_id}/draft")
    def api_save_draft(session_id: str, body: _DraftSave) -> dict[str, Any]:
        """Persist in-progress answers and optional navigator state."""
        container.sessions.save_draft(
            session_id,
            body.answers,
            current_index=body.current_index,
            flags=body.flags,
        )
        return {"ok": True}

    @router.post("/api/sessions/{session_id}/results")
    def api_submit_results(session_id: str, body: _ResultsSubmit) -> dict[str, Any]:
        """Grade submitted answers by question id; idempotent once submitted.

        The first submit persists answers, a frozen results snapshot, and
        records stats; later submits return the stored grading unchanged (no
        double-counting).
        """
        _session, results, newly_mastered = _grade_session(container, session_id, body.answers)
        return {
            "results": _serialize_results(results),
            "newly_mastered_topic_ids": newly_mastered,
        }

    @router.get("/api/sessions/{session_id}/results")
    def api_get_results(session_id: str) -> dict[str, Any]:
        """Stored frozen results and persisted mastery notice (empty until submitted)."""
        if not container.sessions.is_submitted(session_id):
            return {"results": [], "submitted": False}
        _session, graded = _grade_stored_session(container, session_id)
        return {
            "results": _serialize_results(graded),
            "submitted": True,
            "newly_mastered_topic_ids": (
                container.sessions.get_newly_mastered_topic_ids(session_id)
            ),
        }

    @router.get("/api/sessions/{session_id}/explain/{question_id}")
    def api_explain(
        session_id: str, question_id: str, style: str = "simple", answer: str = ""
    ) -> dict[str, Any]:
        """On-demand styled explanation (cached), as JSON."""
        _session, _question, text = _explain_text(container, session_id, question_id, style, answer)
        return {"text": text, "style": style}

    return router
