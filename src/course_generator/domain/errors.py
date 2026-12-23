"""Domain error taxonomy.

Stages catch these explicitly instead of a blanket ``Exception``:

- ``TransientError``: retry the same stage later (network, 429, 5xx, timeout).
- ``PermanentError``: park the job (unavailable video, corrupt file).
- ``ValidationError``: the LLM produced unusable output; retry with feedback.
- ``SelectionError``: the user's playlist selection is invalid.
- ``ConfigError``: fail fast at startup (missing key, unknown model).
"""

from __future__ import annotations


class CourseGeneratorError(Exception):
    """Base class for every expected failure in the app."""


class TransientError(CourseGeneratorError):
    """A temporary failure; the same stage can be retried later."""


class PermanentError(CourseGeneratorError):
    """A failure that retrying cannot fix; the job is parked as dead."""


class ValidationError(CourseGeneratorError):
    """Structured output or a generated artifact failed validation."""


class SelectionError(CourseGeneratorError, ValueError):
    """Invalid playlist selection; also a ValueError for the web 400 handler."""


class ConfigError(CourseGeneratorError):
    """Misconfiguration detected at startup."""


class BuildCancelled(CourseGeneratorError):
    """A user-requested background course build was cancelled."""
