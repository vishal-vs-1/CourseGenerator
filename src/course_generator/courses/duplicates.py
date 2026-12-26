"""Duplicate-topic detection over normalized titles and lesson-content similarity.

Pure read model used by the on-demand duplicate-topics route so the UI can flag
groups of topics that likely describe the same subject and let the learner
inspect/merge them through the existing curation merge route (which preserves
references and study history). No writes, I/O, or LLM calls live here.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any

# Unicode-aware tokens keep programming-language symbols (c, c++, c# stay
# distinct) and non-Latin scripts. Case folding happens before matching.
_WORD_RE = re.compile(r"[\w+#]+", re.UNICODE)
# Content overlap is a useful signal even when titles differ, but only when the
# substantive lesson tokens (summary, subtopics, and stored note content) share
# enough vocabulary. The title guard separates "similar titles and content" from
# "similar content with different titles".
_CONTENT_TITLE_GUARD = 0.45
_MAX_DUPLICATE_GROUPS = 10
_STOP_WORDS = {
    "a",
    "an",
    "and",
    "for",
    "in",
    "of",
    "on",
    "the",
    "to",
    "with",
    "using",
    "introduction",
    "overview",
    "basics",
    "concepts",
}
_REASON_SAME_TITLE = "Same normalized title"
_REASON_VERY_SIMILAR_TITLE = "Very similar titles"
_REASON_TITLE_AND_CONTENT = "Similar titles and content"
_REASON_CONTENT_DIFFERENT_TITLES = "Similar content with different titles"
# Stronger evidence wins when a cluster contains edges with different reasons.
_REASON_PRIORITY = {
    _REASON_SAME_TITLE: 4,
    _REASON_VERY_SIMILAR_TITLE: 3,
    _REASON_TITLE_AND_CONTENT: 2,
    _REASON_CONTENT_DIFFERENT_TITLES: 1,
}


@dataclass(frozen=True)
class _PairMatch:
    """One duplicate-similarity edge between two topic indexes."""

    left: int
    right: int
    title_similarity: float
    content_similarity: float
    reason: str


def normalize_topic_title(title: str) -> str:
    """Case-folded Unicode tokens preserving ``+`` and ``#`` language symbols.

    Args:
        title: Raw topic title.

    Returns:
        Space-joined case-folded tokens. ``C`` -> ``c``, ``C++`` -> ``c++``,
        ``C#`` -> ``c#``, and non-Latin scripts remain tokenized.
    """
    return " ".join(_WORD_RE.findall(title.casefold()))


def _append_note_parts(parts: list[str], value: Any) -> None:
    """Append readable text fragments from a note-like value.

    Notes may be passed as plain strings, domain ``Note`` objects, or loosely
    shaped test doubles; only known prose fields are collected so ids and
    metadata never inflate similarity.
    """
    if value is None:
        return
    if isinstance(value, str):
        parts.append(value)
        return
    if isinstance(value, Mapping):
        for key in ("summary", "key_points", "sections", "examples", "text", "body"):
            if key in value:
                _append_note_parts(parts, value[key])
        return
    for attribute in ("summary",):
        text = getattr(value, attribute, None)
        if isinstance(text, str):
            parts.append(text)
    for attribute in ("key_points", "sections", "examples"):
        items = getattr(value, attribute, None)
        if not isinstance(items, (list, tuple)):
            continue
        for item in items:
            if isinstance(item, str):
                parts.append(item)
            else:
                for field in ("heading", "title", "body", "text"):
                    text = getattr(item, field, None)
                    if isinstance(text, str):
                        parts.append(text)


def _note_content_text(note: Any) -> str:
    """Flatten a stored note (or plain note text) into searchable content."""
    parts: list[str] = []
    _append_note_parts(parts, note)
    return " ".join(part for part in parts if part)


def _content_tokens(topic: Any, note: Any = None) -> set[str]:
    """Significant tokens from a topic's summary, subtopics, and note content."""
    parts = [str(getattr(topic, "summary", "") or "")]
    for subtopic in getattr(topic, "subtopics", ()) or ():
        parts.append(str(getattr(subtopic, "text", subtopic)))
    note_text = _note_content_text(note)
    if note_text:
        parts.append(note_text)
    tokens = {
        token
        for token in _WORD_RE.findall(" ".join(parts).casefold())
        if token not in _STOP_WORDS
        and (len(token) > 2 or not token.isascii() or "+" in token or "#" in token)
    }
    return tokens


def _jaccard(left: set[str], right: set[str]) -> float:
    """Symmetric token-set overlap, zero when either side is empty."""
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def _title_similarity(left: str, right: str) -> float:
    """Order-sensitive character similarity between normalized titles."""
    if not left or not right:
        return 0.0
    return SequenceMatcher(None, left, right).ratio()


def _classify_pair(
    normalized_left: str,
    normalized_right: str,
    title_similarity: float,
    content_similarity: float,
    *,
    title_threshold: float,
    content_threshold: float,
) -> str:
    """Return the human-readable duplicate reason for one topic pair."""
    if normalized_left and normalized_left == normalized_right:
        return _REASON_SAME_TITLE
    if title_similarity >= title_threshold:
        return _REASON_VERY_SIMILAR_TITLE
    if content_similarity >= content_threshold:
        if title_similarity >= _CONTENT_TITLE_GUARD:
            return _REASON_TITLE_AND_CONTENT
        return _REASON_CONTENT_DIFFERENT_TITLES
    return ""


def find_duplicate_topics(
    topics: Sequence[Any],
    *,
    notes: Mapping[str, Any] | None = None,
    title_threshold: float = 0.84,
    content_threshold: float = 0.45,
) -> list[dict[str, Any]]:
    """Find likely duplicate topic pairs/clusters.

    Flags pairs when normalized titles match, title similarity crosses
    ``title_threshold``, or substantive content overlap crosses
    ``content_threshold`` (distinguishing title-assisted from content-only
    matches). Content comes from topic summaries/subtopics plus optional stored
    note content keyed by topic id. Three or more mutually duplicate topics
    collapse into one cluster. Group scores are conservative minimums across
    cluster edges instead of the single strongest pair's confidence.

    Args:
        topics: CourseTopic-like objects with id/title/summary/subtopics.
        notes: Optional mapping of topic id to a stored Note, note-like object,
            or plain note text used to compare actual lesson content.
        title_threshold: Minimum normalized title similarity to flag.
        content_threshold: Minimum content token overlap to flag.

    Returns:
        List of ``{topic_ids, titles, title_similarity, content_similarity,
        reason}`` entries; each topic appears at most once (strongest cluster
        kept) and results are capped at 10 groups.
    """
    items = list(topics)
    note_map: Mapping[str, Any] = notes or {}
    normalized = [normalize_topic_title(str(topic.title)) for topic in items]
    tokens = [_content_tokens(topic, note_map.get(getattr(topic, "id", ""))) for topic in items]
    matches: list[_PairMatch] = []
    for left in range(len(items)):
        for right in range(left + 1, len(items)):
            title_sim = _title_similarity(normalized[left], normalized[right])
            content_sim = _jaccard(tokens[left], tokens[right])
            reason = _classify_pair(
                normalized[left],
                normalized[right],
                title_sim,
                content_sim,
                title_threshold=title_threshold,
                content_threshold=content_threshold,
            )
            if not reason:
                continue
            matches.append(
                _PairMatch(
                    left=left,
                    right=right,
                    title_similarity=title_sim,
                    content_similarity=content_sim,
                    reason=reason,
                )
            )

    # Union duplicate edges into connected components so 3+ duplicates form a
    # single cluster instead of silently dropping topics beyond the first pair.
    parent = list(range(len(items)))

    def find(index: int) -> int:
        """Return representative with path compression."""
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left_index: int, right_index: int) -> None:
        """Join two topic indices into one duplicate component."""
        left_root = find(left_index)
        right_root = find(right_index)
        if left_root != right_root:
            parent[right_root] = left_root

    for match in matches:
        union(match.left, match.right)

    members_by_root: dict[int, list[int]] = {}
    for index in range(len(items)):
        members_by_root.setdefault(find(index), []).append(index)
    edges_by_root: dict[int, list[_PairMatch]] = {}
    for match in matches:
        edges_by_root.setdefault(find(match.left), []).append(match)

    clusters: list[tuple[float, list[int], dict[str, Any]]] = []
    for root, edges in edges_by_root.items():
        members = sorted(members_by_root.get(root, []))
        if len(members) < 2:
            continue
        representative = max(
            edges,
            key=lambda edge: (
                _REASON_PRIORITY[edge.reason],
                edge.title_similarity,
                edge.content_similarity,
                -edge.left,
                -edge.right,
            ),
        )
        # Group confidence uses the weakest edge in the cluster so one strong
        # pair is never presented as if the whole group had that similarity.
        title_similarity = min(edge.title_similarity for edge in edges)
        content_similarity = min(edge.content_similarity for edge in edges)
        strength = max(max(edge.title_similarity, edge.content_similarity) for edge in edges)
        group = {
            "topic_ids": [items[index].id for index in members],
            "titles": [items[index].title for index in members],
            "title_similarity": round(title_similarity, 3),
            "content_similarity": round(content_similarity, 3),
            "reason": representative.reason,
        }
        clusters.append((strength, members, group))

    clusters.sort(key=lambda item: (-item[0], item[1][0]))
    return [group for _strength, _members, group in clusters[:_MAX_DUPLICATE_GROUPS]]
