"""Unit tests for the Locator value object."""

import pytest

from course_generator.domain.models import Locator


def test_time_locator_exposes_time_range() -> None:
    locator = Locator(start_s=1.5, end_s=10.0)

    assert locator.is_time_based
    assert not locator.is_page_based


def test_page_locator_exposes_page_range() -> None:
    locator = Locator(page_start=3, page_end=5)

    assert locator.is_page_based
    assert not locator.is_time_based


def test_locator_rejects_empty_range() -> None:
    with pytest.raises(ValueError, match="exactly one"):
        Locator()


def test_locator_rejects_mixed_ranges() -> None:
    with pytest.raises(ValueError, match="exactly one"):
        Locator(start_s=0, end_s=1, page_start=1, page_end=2)


def test_locator_rejects_partial_time_range() -> None:
    with pytest.raises(ValueError, match="requires both"):
        Locator(start_s=0)


def test_locator_rejects_negative_start() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        Locator(start_s=-1, end_s=2)


def test_locator_rejects_reversed_time_range() -> None:
    with pytest.raises(ValueError, match="end_s must be"):
        Locator(start_s=5, end_s=1)


def test_locator_rejects_zero_page() -> None:
    with pytest.raises(ValueError, match="1-based"):
        Locator(page_start=0, page_end=2)


def test_locator_rejects_reversed_page_range() -> None:
    with pytest.raises(ValueError, match="page_end must be"):
        Locator(page_start=5, page_end=2)
