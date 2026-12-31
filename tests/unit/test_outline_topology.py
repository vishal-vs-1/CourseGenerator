"""Unit tests for prerequisite-aware deterministic and LLM outline ordering."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from course_generator.courses.outline import (
    _llm_order,
    order_topics,
    prerequisite_order,
)
from course_generator.domain.models import CourseTopic
from course_generator.llm.schemas import OutlineSchema
from course_generator.storage.db import Database
from course_generator.storage.repositories import CourseRepository, TopicRepository
from tests.support.stub_llm import StubLLM


def _topic(
    topic_id: str,
    title: str,
    *,
    prerequisites: tuple[str, ...] = (),
    position: int = 0,
) -> CourseTopic:
    """Build one minimal course topic with optional prerequisite titles."""
    return CourseTopic(
        id=topic_id,
        course_id="course_1",
        title=title,
        summary=f"{title} summary.",
        position=position,
        subtopics=(),
        prerequisites=prerequisites,
    )


def test_chain_reorders_provenance_to_respect_prerequisites() -> None:
    """A -> B -> C chain overrides provenance order even when reversed."""
    topics = [
        _topic("c", "Gamma", prerequisites=("Beta",)),
        _topic("b", "Beta", prerequisites=("Alpha",)),
        _topic("a", "Alpha"),
    ]

    assert prerequisite_order(topics, ["c", "b", "a"]) == ["a", "b", "c"]


def test_diamond_orders_prerequisites_and_preserves_tie_break() -> None:
    """Diamond dependencies hold while independent ready nodes use base order."""
    topics = [
        _topic("d", "Delta", prerequisites=("Beta", "Gamma")),
        _topic("c", "Gamma", prerequisites=("Alpha",)),
        _topic("b", "Beta", prerequisites=("Alpha",)),
        _topic("a", "Alpha"),
    ]

    assert prerequisite_order(topics, ["d", "c", "b", "a"]) == ["a", "c", "b", "d"]


def test_unknown_and_self_prerequisites_are_ignored() -> None:
    """Prerequisites naming unknown topics or the topic itself create no edges."""
    topics = [
        _topic("b", "Beta", prerequisites=("Missing Topic", "Beta")),
        _topic("a", "Alpha", prerequisites=("Also Missing",)),
    ]

    assert prerequisite_order(topics, ["b", "a"]) == ["b", "a"]


def test_prerequisite_matching_ignores_case_whitespace_and_punctuation() -> None:
    """Prerequisite titles match case/whitespace/punctuation-insensitively."""
    topics = [
        _topic("b", "Modules and Services", prerequisites=("  java-modules   jpms! ",)),
        _topic("a", "Java Modules (JPMS)"),
    ]

    assert prerequisite_order(topics, ["b", "a"]) == ["a", "b"]


def test_prerequisite_matching_folds_removed_punctuation_and_whitespace() -> None:
    """Removed punctuation/whitespace still lets prerequisite titles match."""
    topics = [
        _topic("b", "Advanced Testing", prerequisites=("AB Testing",)),
        _topic("a", "A/B Testing"),
    ]

    assert prerequisite_order(topics, ["b", "a"]) == ["a", "b"]


def test_two_node_cycle_still_returns_deterministic_permutation(
    caplog: Any,
) -> None:
    """A 2-node cycle breaks at the smallest base rank and returns every id."""
    topics = [
        _topic("a", "Alpha", prerequisites=("Beta",)),
        _topic("b", "Beta", prerequisites=("Alpha",)),
    ]

    with caplog.at_level(logging.WARNING):
        order = prerequisite_order(topics, ["a", "b"])

    assert order == ["a", "b"]
    assert set(order) == {"a", "b"}
    assert "cycle" in caplog.text.lower()
    assert prerequisite_order(topics, ["b", "a"]) == ["b", "a"]


def test_three_node_cycle_still_returns_deterministic_permutation() -> None:
    """A 3-node cycle emits the lowest-rank remaining node and continues."""
    topics = [
        _topic("a", "Alpha", prerequisites=("Gamma",)),
        _topic("b", "Beta", prerequisites=("Alpha",)),
        _topic("c", "Gamma", prerequisites=("Beta",)),
    ]

    first = prerequisite_order(topics, ["c", "b", "a"])

    assert first == ["c", "a", "b"]
    assert first == prerequisite_order(topics, ["c", "b", "a"])
    assert sorted(first) == ["a", "b", "c"]


def test_no_prerequisite_topics_keep_base_provenance_order() -> None:
    """Without prereqs the topological sort preserves the provenance order."""
    topics = [
        _topic("a", "Alpha"),
        _topic("b", "Beta"),
        _topic("c", "Gamma"),
    ]

    assert prerequisite_order(topics, ["c", "a", "b"]) == ["c", "a", "b"]
    assert prerequisite_order(topics) == ["a", "b", "c"]


class _FixedOutlineLLM(StubLLM):
    """Returns a fixed outline proposal and records the outline prompt."""

    def __init__(self, topic_ids: list[str]) -> None:
        self.topic_ids = topic_ids
        self.outline_prompt = ""

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Any,
        schema: Any,
    ) -> Any:
        if schema is OutlineSchema:
            self.outline_prompt = "\n".join(message.content for message in messages)
            return OutlineSchema(topic_ids=self.topic_ids)
        return super().complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )


def test_llm_outline_violating_prerequisite_edge_is_rejected() -> None:
    """A permutation that places a prerequisite after its dependent is rejected."""
    topics = [
        _topic("a", "Alpha"),
        _topic("b", "Beta", prerequisites=("Alpha",)),
    ]
    llm = _FixedOutlineLLM(["b", "a"])

    assert _llm_order(llm, topics) is None
    assert "prerequisites:" in llm.outline_prompt
    assert "Alpha" in llm.outline_prompt
    assert _llm_order(_FixedOutlineLLM(["a", "b"]), topics) == ["a", "b"]


def test_order_topics_falls_back_when_llm_outline_violates_prerequisite(
    tmp_path: Path,
) -> None:
    """order_topics persists deterministic topological order on a bad proposal."""
    db = Database(tmp_path / "outline_topology.db")
    try:
        course = CourseRepository(db).create("Distributed Systems")
        repo = TopicRepository(db)
        alpha_id = repo.create_topic(course.id, "Alpha", "First topic.")
        beta_id = repo.create_topic(
            course.id,
            "Beta",
            "Second topic.",
            prerequisites=("Alpha",),
        )

        order_topics(repo, course.id, llm=_FixedOutlineLLM([beta_id, alpha_id]))

        assert [topic.id for topic in repo.course_topics(course.id)] == [
            alpha_id,
            beta_id,
        ]
    finally:
        db.close()
