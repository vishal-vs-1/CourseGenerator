"""Shared storage primitives: timestamps, ids, and citation JSON helpers.

Focused repository modules import these helpers instead of depending on the
legacy ``storage.repositories`` facade. They contain no persistence rules and
depend only on the domain models plus the standard library.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from ...domain.enums import SourceKind
from ...domain.models import SourceCitation


def utcnow() -> str:
    """Timestamp in a sortable, timezone-explicit format used in every table."""
    return datetime.now(UTC).isoformat(timespec="microseconds")


def new_id(prefix: str) -> str:
    """Short unique id with a human-readable prefix."""
    return f"{prefix}_{uuid4().hex[:12]}"


def _citation_to_json(ref: SourceCitation) -> dict[str, Any]:
    """Serialize a citation for a JSON column."""
    return {
        "source_id": ref.source_id,
        "kind": ref.kind.value,
        "ts": ref.ts,
        "page": ref.page,
        "excerpt": ref.excerpt,
    }


def _citation_from_json(data: dict[str, Any]) -> SourceCitation:
    """Rebuild a citation from stored JSON."""
    return SourceCitation(
        source_id=str(data["source_id"]),
        kind=SourceKind(str(data["kind"])),
        ts=str(data["ts"]) if data.get("ts") is not None else None,
        page=int(data["page"]) if data.get("page") is not None else None,
        excerpt=str(data["excerpt"]) if data.get("excerpt") is not None else None,
    )
