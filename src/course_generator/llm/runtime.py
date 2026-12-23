"""Runtime-switchable LLM adapter.

The web UI can change the key or model without restarting the server. This
proxy resolves the active adapter lazily and rebuilds it after ``invalidate``.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Sequence
from typing import TypeVar

from pydantic import BaseModel

from ..ports.llm import LLMPort, Message

T = TypeVar("T", bound=BaseModel)


class RuntimeLLM:
    """Delegates to the current adapter selected by a factory."""

    def __init__(self, factory: Callable[[], LLMPort]) -> None:
        self._factory = factory
        self._lock = threading.Lock()
        self._llm: LLMPort | None = None

    def invalidate(self) -> None:
        """Drop the current adapter so the next call rebuilds it."""
        with self._lock:
            self._llm = None

    def resolve_model(self, task: str) -> str:
        """Delegate per-task model resolution to the active adapter."""
        resolver = getattr(self._current(), "resolve_model", None)
        return str(resolver(task)) if callable(resolver) else "unknown"

    @property
    def thinking_mode(self) -> str:
        """Thinking level of the active adapter ("" when it has none)."""
        return str(getattr(self._current(), "thinking_mode", "") or "")

    def _current(self) -> LLMPort:
        """Return the cached adapter, building it on first use after a reset."""
        with self._lock:
            if self._llm is None:
                self._llm = self._factory()
            return self._llm

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Delegate a structured completion."""
        return self._current().complete(
            task=task,
            prompt_version=prompt_version,
            messages=messages,
            schema=schema,
        )

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Delegate an embedding call."""
        return self._current().embed(texts)
