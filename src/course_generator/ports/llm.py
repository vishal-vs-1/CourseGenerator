"""LLM port: the only way the core talks to a model.

Adapters implement this for the OpenCode gateway or any other provider; tests
supply deterministic doubles. The core never imports a provider SDK.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol, TypeVar

from pydantic import BaseModel


@dataclass(frozen=True)
class Message:
    """One chat message in a prompt."""

    role: Literal["system", "user", "assistant"]
    content: str


T = TypeVar("T", bound=BaseModel)


class LLMPort(Protocol):
    """Structured completion plus embeddings, shared by every model-backed stage."""

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Return a validated instance of ``schema``."""

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Return one vector per input text, in order."""
