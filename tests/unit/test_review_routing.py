"""Tests for the review task routing LLM adapter."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import pytest
from pydantic import BaseModel

from course_generator.ports.llm import Message
from course_generator.review.routing import REVIEW_TASKS, RoutedReviewLLM


class DummySchema(BaseModel):
    value: str = ""


class FullFakeLLM:
    """Fake adapter with resolve_model, thinking_mode, usage, and embed."""

    def __init__(
        self,
        name: str,
        *,
        thinking_mode: str = "",
        usage: dict[str, dict[str, int]] | None = None,
    ) -> None:
        self.name = name
        self.calls: list[dict[str, Any]] = []
        self.embed_calls: list[list[str]] = []
        self.resolve_model_calls: list[str] = []
        self.thinking_mode = thinking_mode
        if usage is not None:
            self.usage_by_task = usage
        self.embed_model_name = f"{name}-embed-model"

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[DummySchema],
    ) -> DummySchema:
        self.calls.append(
            {
                "task": task,
                "prompt_version": prompt_version,
                "messages": list(messages),
                "schema": schema,
            }
        )
        return schema(value=f"{self.name}:{task}")

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        self.embed_calls.append(list(texts))
        return [[float(len(self.name))] for _ in texts]

    def resolve_model(self, task: str) -> str:
        self.resolve_model_calls.append(task)
        return f"{self.name}-model:{task}"


class MinimalFakeLLM:
    """Fake adapter exposing only the LLMPort methods."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.calls: list[str] = []

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[DummySchema],
    ) -> DummySchema:
        del prompt_version, messages
        self.calls.append(task)
        return schema(value=f"{self.name}:{task}")

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        del texts
        return []


def test_review_tasks_constant_matches_contract() -> None:
    assert frozenset({"review", "review_repair", "review_verify"}) == REVIEW_TASKS


def test_review_tasks_route_to_reviewer_and_other_tasks_to_primary() -> None:
    primary = FullFakeLLM("primary")
    reviewer = FullFakeLLM("reviewer")
    routed = RoutedReviewLLM(primary, reviewer)
    messages = [Message("user", "hello")]

    for task in ("notes", "quiz", "merge", "review", "review_repair", "review_verify"):
        result = routed.complete(
            task=task,
            prompt_version="v1",
            messages=messages,
            schema=DummySchema,
        )
        expected_name = "reviewer" if task in REVIEW_TASKS else "primary"
        assert result.value == f"{expected_name}:{task}"

    assert [call["task"] for call in primary.calls] == ["notes", "quiz", "merge"]
    assert [call["task"] for call in reviewer.calls] == [
        "review",
        "review_repair",
        "review_verify",
    ]
    # Arguments are forwarded unchanged.
    forwarded = reviewer.calls[0]
    assert forwarded["prompt_version"] == "v1"
    assert forwarded["messages"] == messages
    assert forwarded["schema"] is DummySchema


def test_reviewer_none_routes_all_tasks_to_primary() -> None:
    primary = FullFakeLLM("primary")
    routed = RoutedReviewLLM(primary)

    assert (
        routed.complete(
            task="review",
            prompt_version="v1",
            messages=[],
            schema=DummySchema,
        ).value
        == "primary:review"
    )
    assert (
        routed.complete(
            task="review_repair",
            prompt_version="v1",
            messages=[],
            schema=DummySchema,
        ).value
        == "primary:review_repair"
    )
    assert [call["task"] for call in primary.calls] == ["review", "review_repair"]


def test_embed_always_delegates_to_primary() -> None:
    primary = FullFakeLLM("primary")
    reviewer = FullFakeLLM("reviewer")
    routed = RoutedReviewLLM(primary, reviewer)

    vectors = routed.embed(["a", "b"])

    assert vectors == [[7.0], [7.0]]
    assert primary.embed_calls == [["a", "b"]]
    assert reviewer.embed_calls == []


def test_resolve_model_routes_review_tasks_and_handles_missing_methods() -> None:
    primary = FullFakeLLM("primary")
    reviewer = FullFakeLLM("reviewer")
    routed = RoutedReviewLLM(primary, reviewer)

    assert routed.resolve_model("notes") == "primary-model:notes"
    assert routed.resolve_model("review") == "reviewer-model:review"
    assert routed.resolve_model("review_repair") == "reviewer-model:review_repair"
    assert routed.resolve_model("review_verify") == "reviewer-model:review_verify"

    no_resolver_primary = MinimalFakeLLM("minimal")
    minimal_routed = RoutedReviewLLM(no_resolver_primary, reviewer)
    assert minimal_routed.resolve_model("notes") == "unknown"
    assert minimal_routed.resolve_model("review") == "reviewer-model:review"

    without_reviewer = RoutedReviewLLM(primary, None)
    assert without_reviewer.resolve_model("review") == "primary-model:review"

    minimal_reviewer = MinimalFakeLLM("minimal-reviewer")
    routed_minimal_reviewer = RoutedReviewLLM(primary, minimal_reviewer)
    assert routed_minimal_reviewer.resolve_model("review") == "unknown"
    assert routed_minimal_reviewer.resolve_model("notes") == "primary-model:notes"


def test_thinking_mode_prefers_primary_with_reviewer_fallback() -> None:
    primary = FullFakeLLM("primary", thinking_mode="high")
    reviewer = FullFakeLLM("reviewer", thinking_mode="low")
    assert RoutedReviewLLM(primary, reviewer).thinking_mode == "high"

    primary_blank = FullFakeLLM("primary", thinking_mode="")
    assert RoutedReviewLLM(primary_blank, reviewer).thinking_mode == "low"

    reviewer_blank = FullFakeLLM("reviewer", thinking_mode="")
    assert RoutedReviewLLM(primary, reviewer_blank).thinking_mode == "high"

    minimal = MinimalFakeLLM("minimal")
    assert RoutedReviewLLM(minimal, minimal).thinking_mode == ""


def test_usage_by_task_combines_and_sums_deep_copies() -> None:
    primary_usage = {
        "notes": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
        "quiz": {"prompt_tokens": 4, "completion_tokens": 1, "total_tokens": 5},
    }
    reviewer_usage = {
        "review": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
        "notes": {"prompt_tokens": 2, "completion_tokens": 3, "total_tokens": 5},
    }
    primary = FullFakeLLM("primary", usage=primary_usage)
    reviewer = FullFakeLLM("reviewer", usage=reviewer_usage)
    routed = RoutedReviewLLM(primary, reviewer)

    combined = routed.usage_by_task

    assert combined == {
        "notes": {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20},
        "quiz": {"prompt_tokens": 4, "completion_tokens": 1, "total_tokens": 5},
        "review": {"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
    }
    # Deep copy: mutating the snapshot never touches adapter state.
    combined["notes"]["total_tokens"] = 999
    combined["review"]["prompt_tokens"] = 999
    combined["new_task"] = {"total_tokens": 1}
    assert primary.usage_by_task["notes"]["total_tokens"] == 15
    assert reviewer.usage_by_task["review"]["prompt_tokens"] == 20
    assert "new_task" not in routed.usage_by_task
    assert routed.usage_by_task["notes"]["total_tokens"] == 20


def test_usage_by_task_handles_missing_attributes_and_same_adapter() -> None:
    minimal = MinimalFakeLLM("minimal")
    assert RoutedReviewLLM(minimal).usage_by_task == {}
    assert RoutedReviewLLM(minimal, minimal).usage_by_task == {}

    usage = {"review": {"total_tokens": 7}}
    reviewer = FullFakeLLM("reviewer", usage=usage)
    routed = RoutedReviewLLM(minimal, reviewer)
    assert routed.usage_by_task == {"review": {"total_tokens": 7}}

    primary = FullFakeLLM("primary", usage={"notes": {"total_tokens": 3}})
    same = RoutedReviewLLM(primary, primary)
    assert same.usage_by_task == {"notes": {"total_tokens": 3}}


def test_forwards_optional_attributes_to_primary_gracefully() -> None:
    primary = FullFakeLLM("primary")
    reviewer = FullFakeLLM("reviewer")
    routed = RoutedReviewLLM(primary, reviewer)

    assert routed.embed_model_name == "primary-embed-model"
    with pytest.raises(AttributeError):
        _ = routed.does_not_exist
