"""Stable lesson references for sections, objectives, and quiz links.

Responsibilities:
- Derive deterministic fallback IDs for legacy note sections and learning
  objectives that predate persisted identifiers.
- Resolve question section/objective references against the completed lesson
  (accepting stable IDs first and old textual labels as a fallback).
- Provide coverage matching helpers shared by quiz generation and build
  orchestration.

Boundaries:
- Pure domain helpers only: no database, HTTP, LLM, or configuration access.
- Persistence and random new-ID assignment live in repositories.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from uuid import uuid4

from .models import CourseTopic, Note, NoteSection, Question


def normalize_label(value: object) -> str:
    """Normalize a section/objective label for case-insensitive matching.

    Args:
        value: Raw label text.

    Returns:
        Collapsed whitespace, lowercase, without trailing punctuation.
    """
    return " ".join(str(value or "").split()).casefold().rstrip(" .:;!?")


def _digest(text: str) -> str:
    """Return a short deterministic hash for legacy reference IDs."""
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:10]


def legacy_section_id(section: NoteSection, index: int = 0) -> str:
    """Return a deterministic fallback ID for a legacy section without one.

    Args:
        section: Note section that predates persisted IDs.
        index: Zero-based section position, used only when labels are empty.

    Returns:
        ``sec_legacy_<hash>`` stable across reordering/heading edits of the
        same labeled section.
    """
    raw = (
        normalize_label(section.subtopic) or normalize_label(section.heading) or f"section-{index}"
    )
    return f"sec_legacy_{_digest(raw)}"


def resolved_section_id(section: NoteSection, index: int = 0) -> str:
    """Return the persisted section ID when present, else its legacy fallback.

    Args:
        section: Note section.
        index: Zero-based position for the fallback.

    Returns:
        Non-empty stable section ID.
    """
    explicit = str(getattr(section, "id", "") or "").strip()
    return explicit or legacy_section_id(section, index)


def legacy_objective_id(text: str) -> str:
    """Return a deterministic fallback ID for an objective stored without one."""
    return f"obj_legacy_{_digest(normalize_label(text))}"


def resolved_objective_ids(
    objectives: Sequence[str], stored_ids: Sequence[str] = ()
) -> tuple[str, ...]:
    """Align objective texts with stable IDs, deriving legacy fallbacks.

    Args:
        objectives: Learning objective texts in topic order.
        stored_ids: Persisted IDs aligned by index (may be empty/short).

    Returns:
        Tuple of unique non-empty IDs of the same length as ``objectives``.
    """
    ids: list[str] = []
    used: set[str] = set()
    for index, raw in enumerate(objectives):
        text = str(raw).strip()
        candidate = (
            str(stored_ids[index]).strip()
            if index < len(stored_ids) and str(stored_ids[index]).strip()
            else ""
        )
        if not candidate or candidate in used:
            candidate = legacy_objective_id(text)
        base = candidate
        suffix = 2
        while candidate in used:
            candidate = f"{base}_{suffix}"
            suffix += 1
        used.add(candidate)
        ids.append(candidate)
    return tuple(ids)


def objective_id_map(
    objectives: Sequence[str],
    stored_ids: Sequence[str] = (),
) -> dict[str, str]:
    """Map normalized objective texts to their stable IDs.

    Args:
        objectives: Objective texts.
        stored_ids: Persisted IDs aligned by index.

    Returns:
        Mapping from normalized objective text to ID.
    """
    ids = resolved_objective_ids(objectives, stored_ids)
    return {
        normalize_label(text): oid
        for text, oid in zip(objectives, ids, strict=True)
        if normalize_label(text)
    }


def dedupe_objective_texts(objectives: Sequence[str]) -> list[str]:
    """Trim and dedupe objective texts case/whitespace-insensitively.

    Args:
        objectives: Raw objective texts in intended order.

    Returns:
        First-seen spelling of each non-empty objective.
    """
    deduped: list[str] = []
    seen_texts: set[str] = set()
    for raw in objectives:
        text = str(raw).strip()
        if not text:
            continue
        key = normalize_label(text)
        if key in seen_texts:
            continue
        seen_texts.add(key)
        deduped.append(text)
    return deduped


def assign_objective_ids(
    objectives: Sequence[str],
    previous_objectives: Sequence[str] = (),
    previous_ids: Sequence[str] = (),
) -> tuple[str, ...]:
    """Assign stable IDs to a topic's objectives, preserving existing ones.

    Duplicate objective texts are removed via ``dedupe_objective_texts``.
    Existing objectives keep their previous ID (or deterministic legacy ID
    for old rows); newly introduced objectives get a fresh random ID.

    Args:
        objectives: New objective texts.
        previous_objectives: Previously stored objective texts.
        previous_ids: Previously stored IDs aligned with ``previous_objectives``.

    Returns:
        IDs aligned with ``dedupe_objective_texts(objectives)``.
    """
    deduped = dedupe_objective_texts(objectives)
    previous_map = objective_id_map(previous_objectives, previous_ids)
    used: set[str] = set()
    result: list[str] = []
    for text in deduped:
        key = normalize_label(text)
        candidate = previous_map.get(key, "")
        if not candidate or candidate in used:
            candidate = f"obj_{uuid4().hex[:12]}"
        while candidate in used:
            candidate = f"obj_{uuid4().hex[:12]}"
        used.add(candidate)
        result.append(candidate)
    return tuple(result)


def objective_pairs(topic: CourseTopic) -> tuple[tuple[str, str], ...]:
    """Return ``(objective_id, objective_text)`` pairs for a topic."""
    ids = resolved_objective_ids(
        topic.learning_objectives, getattr(topic, "learning_objective_ids", ())
    )
    return tuple(
        (oid, str(text).strip())
        for oid, text in zip(ids, topic.learning_objectives, strict=True)
        if str(text).strip()
    )


@dataclass(frozen=True)
class SectionRef:
    """One valid lesson section reference used for quiz validation/coverage."""

    id: str
    label: str
    labels: frozenset[str]


@dataclass(frozen=True)
class ObjectiveRef:
    """One learning objective reference used for quiz validation/coverage."""

    id: str
    text: str
    normalized: str


@dataclass(frozen=True)
class LessonRefs:
    """Valid section/objective references for one finished lesson."""

    sections: tuple[SectionRef, ...] = ()
    objectives: tuple[ObjectiveRef, ...] = ()

    @classmethod
    def from_lesson(cls, topic: CourseTopic, note: Note | None = None) -> LessonRefs:
        """Build reference sets from a topic and its finished note.

        Sections with no usable heading or subtopic label are skipped so a
        malformed legacy section is never requested as extra quiz coverage.

        Args:
            topic: Merged topic carrying learning objectives.
            note: Finished stored lesson, when available.

        Returns:
            Validated lesson reference sets.
        """
        section_refs: list[SectionRef] = []
        used: set[str] = set()
        if note is not None:
            for index, section in enumerate(note.sections):
                labels = {
                    normalize_label(section.subtopic),
                    normalize_label(section.heading),
                }
                labels.discard("")
                if not labels:
                    continue
                sid = resolved_section_id(section, index)
                base = sid
                suffix = 2
                while sid in used:
                    sid = f"{base}_{suffix}"
                    suffix += 1
                used.add(sid)
                label = section.subtopic.strip() or section.heading.strip()
                section_refs.append(SectionRef(id=sid, label=label, labels=frozenset(labels)))
        objective_refs = [
            ObjectiveRef(id=oid, text=text, normalized=normalize_label(text))
            for oid, text in objective_pairs(topic)
            if normalize_label(text)
        ]
        return cls(sections=tuple(section_refs), objectives=tuple(objective_refs))

    def section_by_id(self, section_id: str) -> SectionRef | None:
        """Return the section matching a stable ID, or None."""
        for ref in self.sections:
            if ref.id == section_id:
                return ref
        return None

    def section_by_label(self, label: str) -> SectionRef | None:
        """Return the section matching a normalized textual label, or None."""
        key = normalize_label(label)
        if not key:
            return None
        for ref in self.sections:
            if key in ref.labels:
                return ref
        return None

    def objective_by_id(self, objective_id: str) -> ObjectiveRef | None:
        """Return the objective matching a stable ID, or None."""
        for ref in self.objectives:
            if ref.id == objective_id:
                return ref
        return None

    def objective_by_text(self, text: str) -> ObjectiveRef | None:
        """Return the objective matching normalized text, or None."""
        key = normalize_label(text)
        if not key:
            return None
        for ref in self.objectives:
            if ref.normalized == key:
                return ref
        return None

    def resolve_section(self, section_id: str, section_text: str) -> tuple[str, str] | None:
        """Resolve raw question section refs against the lesson.

        Stable ID matches win; old textual labels remain a fallback. Unknown
        references return None instead of fabricating a link.
        """
        explicit = str(section_id or "").strip()
        text = str(section_text or "").strip()
        ref = self.section_by_id(explicit) if explicit else None
        if ref is None:
            ref = self.section_by_label(text)
        if ref is None:
            return None
        normalized_text = normalize_label(text)
        return ref.id, text if normalized_text in ref.labels else ref.label

    def resolve_objective(self, objective_id: str, objective_text: str) -> tuple[str, str] | None:
        """Resolve raw question objective refs against the lesson."""
        explicit = str(objective_id or "").strip()
        text = str(objective_text or "").strip()
        ref = self.objective_by_id(explicit) if explicit else None
        if ref is None:
            ref = self.objective_by_text(text)
        if ref is None:
            return None
        return ref.id, text if normalize_label(text) == ref.normalized else ref.text

    def covers_section(self, question: Question, ref: SectionRef) -> bool:
        """True when a question (including legacy rows) covers ``ref``."""
        explicit = str(getattr(question, "section_id", "") or "").strip()
        if explicit and explicit == ref.id:
            return True
        return normalize_label(getattr(question, "section", "")) in ref.labels

    def covers_objective(self, question: Question, ref: ObjectiveRef) -> bool:
        """True when a question (including legacy rows) covers ``ref``."""
        explicit = str(getattr(question, "objective_id", "") or "").strip()
        if explicit and explicit == ref.id:
            return True
        return normalize_label(getattr(question, "objective", "")) == ref.normalized
