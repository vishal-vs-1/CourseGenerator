"""Task-routing LLM adapter for content review.

Responsibilities:
- Route review, targeted-repair, and verification completions to an optional
  reviewer adapter while sending every other task to the primary adapter.
- Delegate embeddings to the primary adapter and resolve models per task using
  the adapter that would actually serve it.
- Expose combined per-task token usage across both adapters without mutating
  either adapter's counters.

Boundaries:
- Implements the ``LLMPort`` protocol structurally; no provider SDK, network,
  persistence, or prompt construction lives here.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, TypeVar

from pydantic import BaseModel

from ..ports.llm import LLMPort, Message

# Logical LLM task names reserved for the content-review stage.
REVIEW_TASKS: frozenset[str] = frozenset({"review", "review_repair", "review_verify"})

T = TypeVar("T", bound=BaseModel)


class RoutedReviewLLM:
    """``LLMPort`` wrapper routing review tasks to a separate reviewer adapter.

    Args:
        primary: Adapter used for build tasks (notes, quiz, merge, ...) and for
            review tasks when no reviewer is configured.
        reviewer: Optional dedicated reviewer adapter. When provided, tasks in
            :data:`REVIEW_TASKS` are sent to it instead of ``primary``.
    """

    def __init__(self, primary: LLMPort, reviewer: LLMPort | None = None) -> None:
        self._primary = primary
        self._reviewer = reviewer

    def _adapter_for(self, task: str) -> LLMPort:
        """Return the adapter responsible for ``task``."""
        if self._reviewer is not None and task in REVIEW_TASKS:
            return self._reviewer
        return self._primary

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Delegate a structured completion to the adapter selected for ``task``.

        Args:
            task: Logical task name; review tasks route to the reviewer.
            prompt_version: Version of the prompt builders.
            messages: Conversation to send.
            schema: Pydantic model the response must validate as.

        Returns:
            A validated ``schema`` instance.
        """
        return self._adapter_for(task).complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Delegate embeddings to the primary adapter (reviewers never embed)."""
        return self._primary.embed(texts)

    def resolve_model(self, task: str) -> str:
        """Resolve the model id for ``task`` on the adapter that serves it.

        Args:
            task: Logical task name.

        Returns:
            Model id string, or ``"unknown"`` when the selected adapter does
            not expose ``resolve_model`` (for example a minimal test fake).
        """
        adapter = self._adapter_for(task)
        resolver = getattr(adapter, "resolve_model", None)
        if callable(resolver):
            return str(resolver(task))
        return "unknown"

    @property
    def thinking_mode(self) -> str:
        """Thinking level of the primary adapter, falling back to the reviewer."""
        for adapter in (self._primary, self._reviewer):
            if adapter is None:
                continue
            mode = getattr(adapter, "thinking_mode", None)
            if mode:
                return str(mode)
        return ""

    @property
    def usage_by_task(self) -> dict[str, dict[str, int]]:
        """Deep-copied, combined per-task token usage from both adapters.

        Adapters without a ``usage_by_task`` attribute (minimal test fakes)
        contribute nothing. Counters for the same task are summed; the result
        is a fresh nested mapping so callers cannot mutate adapter state.
        """
        merged = _copy_usage(getattr(self._primary, "usage_by_task", None))
        if self._reviewer is not None and self._reviewer is not self._primary:
            for task, metrics in _copy_usage(
                getattr(self._reviewer, "usage_by_task", None)
            ).items():
                bucket = merged.setdefault(task, {})
                for key, value in metrics.items():
                    bucket[key] = bucket.get(key, 0) + value
        return merged

    def __getattr__(self, name: str) -> Any:
        """Forward optional adapter attributes (catalog, embed_model_name) to primary."""
        if name.startswith("_"):
            raise AttributeError(name)
        primary = self.__dict__.get("_primary")
        if primary is None:
            raise AttributeError(name)
        return getattr(primary, name)


def _copy_usage(source: object) -> dict[str, dict[str, int]]:
    """Return a fresh integer-only copy of an adapter ``usage_by_task`` mapping.

    Args:
        source: Raw attribute value from an adapter (may be missing/None).

    Returns:
        Deep-copied ``{task: {metric: int}}`` mapping; non-mapping values are
        ignored gracefully so fakes without usage tracking yield ``{}``.
    """
    if not isinstance(source, Mapping):
        return {}
    copied: dict[str, dict[str, int]] = {}
    for task, metrics in source.items():
        if not isinstance(metrics, Mapping):
            continue
        bucket: dict[str, int] = {}
        for key, value in metrics.items():
            if isinstance(value, bool):
                continue
            if isinstance(value, int):
                bucket[str(key)] = value
            elif isinstance(value, float) and value.is_integer():
                bucket[str(key)] = int(value)
        copied[str(task)] = bucket
    return copied
