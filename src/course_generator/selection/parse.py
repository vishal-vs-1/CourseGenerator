"""Parsing for compact playlist selection specs.

The web UI selects entries with checkboxes, but the CLI and scripts accept a
spec such as ``1,3,5-8``. Indices are 1-based in the spec and 0-based in the
result. ``all`` and ``none`` are explicit keywords; an empty spec means none.
Nothing is ever selected implicitly.
"""

from __future__ import annotations

from ..domain.errors import SelectionError


def parse_selection(spec: str, count: int) -> frozenset[int]:
    """Parse a selection spec into 0-based indices.

    Args:
        spec: Comma-separated indices and inclusive ranges, or ``all``/``none``.
        count: Number of available playlist entries.

    Returns:
        The selected 0-based indices.

    Raises:
        SelectionError: On an empty token, a malformed token, a reversed range,
            or an index outside ``1..count``.
    """
    if count < 0:
        raise SelectionError("count must be non-negative")
    text = spec.strip().lower()
    if not text or text == "none":
        return frozenset()
    if text == "all":
        return frozenset(range(count))

    selected: set[int] = set()
    for token in text.split(","):
        token = token.strip()
        if not token:
            raise SelectionError(f"empty token in selection: {spec!r}")
        try:
            if "-" in token:
                start_raw, end_raw = token.split("-", 1)
                start, end = int(start_raw), int(end_raw)
            else:
                start = end = int(token)
        except ValueError as exc:
            raise SelectionError(f"invalid selection token: {token!r}") from exc
        if start < 1 or end < 1 or start > count or end > count:
            raise SelectionError(f"selection out of range 1..{count}: {token!r}")
        if end < start:
            raise SelectionError(f"reversed range: {token!r}")
        selected.update(range(start - 1, end))
    return frozenset(selected)
