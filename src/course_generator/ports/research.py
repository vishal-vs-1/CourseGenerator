"""Port for optional web reference lookups.

Topic extraction uses it to check canonical terminology the model may not
know. Implementations must be fail-open and side-effect free: they return
short note text or an empty string, never raise into the build pipeline
(adapters log and swallow transport errors).
"""

from __future__ import annotations

from typing import Protocol


class Researcher(Protocol):
    """Looks up concise reference notes from the web."""

    def lookup(self, query: str) -> str:
        """Return a short reference note for one query, or ``""``.

        Args:
            query: Term or question to look up.

        Returns:
            Plain-text reference notes (bounded length), or ``""`` when
            nothing useful was found or the lookup failed.
        """
        ...

    def reference(self, subject: str, context: str = "") -> str:
        """Return reference notes about a course subject for canonical naming.

        Args:
            subject: Course title / subject name.
            context: Short sample of lesson content used to disambiguate the
                subject (for example "java" + class/method vocabulary).

        Returns:
            Plain-text reference notes (bounded length), or ``""``.
        """
        ...
