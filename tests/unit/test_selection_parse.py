"""Unit tests for playlist selection parsing."""

import pytest

from course_generator.domain.errors import SelectionError
from course_generator.selection.parse import parse_selection


def test_empty_and_none_select_nothing() -> None:
    assert parse_selection("", 5) == frozenset()
    assert parse_selection("  none ", 5) == frozenset()


def test_all_selects_every_entry() -> None:
    assert parse_selection("all", 3) == frozenset({0, 1, 2})


def test_ranges_are_inclusive_and_duplicates_collapse() -> None:
    assert parse_selection("1,3,5-8", 10) == frozenset({0, 2, 4, 5, 6, 7})
    assert parse_selection("2,2,1-2", 3) == frozenset({0, 1})


def test_whitespace_is_tolerated() -> None:
    assert parse_selection(" 1 , 3 ", 3) == frozenset({0, 2})


@pytest.mark.parametrize("spec", ["0", "6", "1-6", "9-10"])
def test_out_of_range_is_rejected(spec: str) -> None:
    with pytest.raises(SelectionError, match="out of range"):
        parse_selection(spec, 5)


def test_reversed_range_is_rejected() -> None:
    with pytest.raises(SelectionError, match="reversed"):
        parse_selection("4-2", 5)


@pytest.mark.parametrize("spec", ["1,,2", "x", "1-x"])
def test_malformed_specs_are_rejected(spec: str) -> None:
    with pytest.raises(SelectionError):
        parse_selection(spec, 5)


def test_negative_count_is_rejected() -> None:
    with pytest.raises(SelectionError):
        parse_selection("1", -1)
