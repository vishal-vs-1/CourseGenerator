"""Practice session routes: fetch, drafts, idempotent grading, explanations.

Serves session questions with stored option shuffling, persists in-progress
drafts, grades submissions exactly once (resubmissions replay stored outcomes
without double-counting mastery stats), and returns cached-or-fresh styled
explanations for one answered question. Grading updates latest-attempt mastery
only; spaced-repetition scheduling happens solely through explicit review
rating calls, never automatically on quiz submission.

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
from ..serializers import _answers_match, _question_json


class _DraftSave(BaseModel):
    """POST /api/sessions/{id}/draft body: save in-progress answers."""

    answers: dict[str, str] = Field(default_factory=dict)


class _ResultsSubmit(BaseModel):
    """POST /api/sessions/{id}/results body: question id -> chosen answer text.

    Legacy clients may still send ``confidence``/``ratings`` fields; Pydantic's
    default extra-field ignoring keeps those requests accepted while mastery is
    driven solely by latest-attempt correctness.
    """

    answers: dict[str, str] = Field(default_factory=dict)


def _grade_stored_session(
    container: AppContainer, session_id: str
) -> tuple[Any, list[dict[str, Any]]]:
    """Re-grade stored submitted answers without mutating stats."""
    session = container.sessions.get(session_id)
    stored = container.sessions.get_answers(session_id)
    by_id = container.questions.get_many(session.question_ids)
    results: list[dict[str, Any]] = []
    for question_id in session.question_ids:
        question = by_id.get(question_id)
        if question is None:
            raise LookupError(f"question not found in session: {question_id}")
        chosen = stored.get(question_id, "")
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
) -> tuple[Any, list[dict[str, Any]]]:
    """Grade a session once; resubmissions return the stored grading.

    The first submit persists answers and records question stats only (latest
    mastery is the single source of truth). A later submit (double-click,
    retry, different body) is a no-op that returns the stored outcomes,
    preventing double-counted mastery stats.
    """
    if container.sessions.is_submitted(session_id):
        return _grade_stored_session(container, session_id)
    session = container.sessions.get(session_id)
    by_id = container.questions.get_many(session.question_ids)
    results: list[dict[str, Any]] = []
    for question_id in session.question_ids:
        question = by_id.get(question_id)
        if question is None:
            raise LookupError(f"question not found in session: {question_id}")
        chosen = answers.get(question_id, "")
        results.append(
            {
                "question": question,
                "chosen": chosen,
                "correct": _answers_match(question, chosen),
            }
        )
    container.sessions.save_answers(session_id, answers)
    for result in results:
        # Mastery only: no automatic SM-2 scheduling or streak activity here.
        container.questions.record_answer(result["question"].id, result["correct"])
    return session, results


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
        by_id = container.questions.get_many(session.question_ids)
        items = []
        for question_id in session.question_ids:
            question = by_id.get(question_id)
            if question is None:
                raise LookupError(f"question not found in session: {question_id}")
            order = session.option_orders.get(question_id, list(range(len(question.options))))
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
            "submitted": container.sessions.is_submitted(session.id),
        }

    @router.post("/api/sessions/{session_id}/draft")
    def api_save_draft(session_id: str, body: _DraftSave) -> dict[str, Any]:
        """Persist in-progress answers so a session can be resumed."""
        container.sessions.save_draft(session_id, body.answers)
        return {"ok": True}

    @router.post("/api/sessions/{session_id}/results")
    def api_submit_results(session_id: str, body: _ResultsSubmit) -> dict[str, Any]:
        """Grade submitted answers by question id; idempotent once submitted.

        The first submit persists answers and records stats; later submits
        return the stored grading unchanged (no double-counting).
        """
        _session, results = _grade_session(container, session_id, body.answers)
        return {
            "results": [
                {
                    "question": _question_json(result["question"]),
                    "chosen": result["chosen"],
                    "correct": result["correct"],
                }
                for result in results
            ]
        }

    @router.get("/api/sessions/{session_id}/results")
    def api_get_results(session_id: str) -> dict[str, Any]:
        """Re-grade the stored answers (empty when never submitted)."""
        if not container.sessions.is_submitted(session_id):
            return {"results": [], "submitted": False}
        _session, graded = _grade_stored_session(container, session_id)
        return {
            "results": [
                {
                    "question": _question_json(result["question"]),
                    "chosen": result["chosen"],
                    "correct": result["correct"],
                }
                for result in graded
            ],
            "submitted": True,
        }

    @router.get("/api/sessions/{session_id}/explain/{question_id}")
    def api_explain(
        session_id: str, question_id: str, style: str = "simple", answer: str = ""
    ) -> dict[str, Any]:
        """On-demand styled explanation (cached), as JSON."""
        _session, _question, text = _explain_text(container, session_id, question_id, style, answer)
        return {"text": text, "style": style}

    return router
