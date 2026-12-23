"""Unit tests for playlist selection strategies."""

import pytest

from course_generator.domain.errors import SelectionError
from course_generator.domain.models import PlaylistItem
from course_generator.selection.strategies import (
    AllSelector,
    ExplicitSelector,
    InteractiveSelector,
)


def items() -> list[PlaylistItem]:
    """Three playlist entries with stable ids."""
    return [
        PlaylistItem(index=0, video_id="a", title="A", duration_s=1.0),
        PlaylistItem(index=1, video_id="b", title="B", duration_s=2.0),
        PlaylistItem(index=2, video_id="c", title="C", duration_s=3.0),
    ]


def test_explicit_selector_maps_indices_to_ids() -> None:
    assert ExplicitSelector("1,3").select(items()) == frozenset({"a", "c"})


def test_explicit_selector_empty_selects_nothing() -> None:
    assert ExplicitSelector("").select(items()) == frozenset()


def test_all_selector_takes_everything() -> None:
    assert AllSelector().select(items()) == frozenset({"a", "b", "c"})


def test_interactive_selector_defaults_to_nothing() -> None:
    assert InteractiveSelector(prompt=lambda _: "").select(items()) == frozenset()


def test_interactive_selector_parses_input() -> None:
    assert InteractiveSelector(prompt=lambda _: "2").select(items()) == frozenset({"b"})


def test_interactive_selector_rejects_out_of_range() -> None:
    with pytest.raises(SelectionError):
        InteractiveSelector(prompt=lambda _: "9").select(items())
