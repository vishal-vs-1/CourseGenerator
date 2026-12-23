"""Grounded "Ask this course" service: retrieve segments, ask the model, verify citations."""

from __future__ import annotations

from typing import Any

from ..domain.errors import ConfigError
from ..llm.prompts import PROMPT_VERSION, ask_course_messages
from ..llm.schemas import AskCourseSchema
from ..ports.llm import LLMPort
from ..storage.db import Database
from .retrieval import retrieve_course_segments

_NO_GROUNDING_ANSWER = (
    "I couldn't find relevant material in this course's sources to answer that question."
)


def answer_course_question(
    db: Database,
    llm: LLMPort,
    course_id: str,
    question: str,
    *,
    topic_id: str | None = None,
    limit: int = 6,
) -> dict[str, Any]:
    """Answer a course question grounded only in retrieved real segments.

    Args:
        db: Open database.
        llm: Structured LLM adapter.
        course_id: Course scope.
        question: Learner question.
        topic_id: Optional topic scope.
        limit: Maximum context segments supplied to the model.

    Returns:
        ``{"answer", "citations", "grounded", "segments"}`` where citations are
        verified against the exact segments supplied to the model.

    Raises:
        ValueError: Empty question.
        ConfigError: Propagated model/key misconfiguration from the LLM adapter.
    """
    clean_question = question.strip()
    if not clean_question:
        raise ValueError("question must not be empty")
    chunks = retrieve_course_segments(db, course_id, clean_question, topic_id=topic_id, limit=limit)
    if not chunks:
        return {
            "answer": _NO_GROUNDING_ANSWER,
            "citations": [],
            "grounded": False,
            "segments": [],
        }
    prompt_chunks = [
        {
            "segment_id": chunk["segment_id"],
            "source_id": chunk["source_id"],
            "title": chunk["title"],
            "locator": chunk["locator"],
            "text": chunk["text"],
        }
        for chunk in chunks
    ]
    try:
        result = llm.complete(
            task="ask",
            prompt_version=PROMPT_VERSION,
            messages=ask_course_messages(clean_question, prompt_chunks),
            schema=AskCourseSchema,
        )
    except ConfigError:
        raise
    by_segment = {chunk["segment_id"]: chunk for chunk in chunks}
    by_source: dict[str, list[dict[str, Any]]] = {}
    for chunk in chunks:
        by_source.setdefault(chunk["source_id"], []).append(chunk)

    citations: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for claimed in result.citations:
        source_id = (claimed.source_id or "").strip()
        segment_id = (claimed.segment_id or "").strip()
        matched: dict[str, Any] | None = None
        if segment_id and segment_id in by_segment:
            candidate = by_segment[segment_id]
            if not source_id or candidate["source_id"] == source_id:
                matched = candidate
        elif source_id in by_source:
            candidates = by_source[source_id]
            # Prefer a chunk matching a claimed timestamp/page, else the first.
            matched = next(
                (
                    chunk
                    for chunk in candidates
                    if (claimed.ts and chunk.get("ts") == claimed.ts)
                    or (claimed.page is not None and chunk.get("page") == claimed.page)
                ),
                candidates[0],
            )
        if matched is None:
            continue  # hallucinated/unsupplied citation: drop it
        key = (matched["segment_id"], source_id or matched["source_id"])
        if key in seen:
            continue
        seen.add(key)
        citations.append(
            {
                "source_id": matched["source_id"],
                "segment_id": matched["segment_id"],
                "title": matched["title"],
                "ts": matched["ts"],
                "page": matched["page"],
                "excerpt": (claimed.quote or matched["text"])[:400],
            }
        )
    return {
        "answer": result.answer.strip() or _NO_GROUNDING_ANSWER,
        "citations": citations,
        "grounded": True,
        "segments": [
            {
                "segment_id": chunk["segment_id"],
                "source_id": chunk["source_id"],
                "title": chunk["title"],
                "ts": chunk["ts"],
                "page": chunk["page"],
            }
            for chunk in chunks
        ],
    }
