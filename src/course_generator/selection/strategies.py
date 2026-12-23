"""Playlist selection strategies.

Each strategy implements the same port: given the playlist entries, return the
selected video ids. Interactive asks the user, explicit parses a compact spec,
and all is an explicit opt-in - never the default.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

from ..domain.models import PlaylistItem
from .parse import parse_selection


class ExplicitSelector:
    """Selects by a compact spec such as ``1,3,5-8`` (or ``all``/``none``)."""

    def __init__(self, spec: str) -> None:
        self._spec = spec

    def select(self, items: Sequence[PlaylistItem]) -> frozenset[str]:
        """Map the parsed 0-based indices back to video ids."""
        indices = parse_selection(self._spec, len(items))
        return frozenset(items[index].video_id for index in indices)


class AllSelector:
    """Selects every entry; only used when the caller explicitly asks for it."""

    def select(self, items: Sequence[PlaylistItem]) -> frozenset[str]:
        """Return all video ids."""
        return frozenset(item.video_id for item in items)


class InteractiveSelector:
    """Prompts on stdin; empty input selects nothing, never everything."""

    def __init__(self, prompt: Callable[[str], str] = input) -> None:
        self._prompt = prompt

    def select(self, items: Sequence[PlaylistItem]) -> frozenset[str]:
        """Show a numbered list and parse the answer with the same spec parser."""
        listing = "\n".join(f"{index + 1}. {item.title}" for index, item in enumerate(items))
        raw = self._prompt(f"{listing}\nSelect videos (1,3,5-8 / all / none) [none]: ")
        return ExplicitSelector(raw).select(items)
