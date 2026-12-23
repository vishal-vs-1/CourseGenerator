"""Course title formatting helpers."""

from __future__ import annotations

import re

# First character of the title or first non-space character after whitespace.
_WORD_START = re.compile(r"(^|\s)(\S)")


def capitalize_title(title: str) -> str:
    """Capitalize the first letter of a title and of every word after a space.

    Only the first character of each whitespace-delimited word is uppercased;
    existing capitals inside words are preserved (for example ``SQL`` stays
    ``SQL``). Leading/trailing whitespace is trimmed.

    Args:
        title: Raw course title.

    Returns:
        Title-cased string (empty when ``title`` is blank).
    """
    return _WORD_START.sub(
        lambda match: match.group(1) + match.group(2).upper(),
        title.strip(),
    )


# Make the helper importable as course_generator.domain.titles.capitalize_title.
__all__ = ["capitalize_title"]
