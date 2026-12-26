"""Duplicate-topic detection over normalized titles and content similarity.

Pure read model used by the course detail payload so the UI can flag groups of
topics that likely describe the same subject and let the learner inspect/merge
them through the existing curation merge route (which preserves references and
study history). No writes, I/O, or LLM calls live here.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from difflib import SequenceMatcher
from typing import Any

_WORD_RE = re.compile(r"[a-z0-9]+")
# Content overlap only flags candidates when titles are at least moderately
# similar too, preventing unrelated topics with generic shared vocabulary.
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


def normalize_topic_title(title: str) -> str:
    """Lowercase alphanumeric tokens without punctuation/whitespace noise."""
    return " ".join(_WORD_RE.findall(title.lower()))


def _content_tokens(topic: Any) -> set[str]:
    """Significant tokens from a topic's summary and subtopic texts."""
    parts = [str(getattr(topic, "summary", "") or "")]
    for subtopic in getattr(topic, "subtopics", ()) or ():
        parts.append(str(getattr(subtopic, "text", subtopic)))
    tokens = {
        token
        for token in _WORD_RE.findall(" ".join(parts).lower())
        if len(token) > 2 and token not in _STOP_WORDS
    }
    return tokens


def _jaccard(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def _title_similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    return SequenceMatcher(None, left, right).ratio()


def find_duplicate_topics(
    topics: Sequence[Any],
    *,
    title_threshold: float = 0.84,
    content_threshold: float = 0.45,
) -> list[dict[str, Any]]:
    """Find likely duplicate topic pairs/clusters.

    Flags pairs when normalized titles match, title similarity crosses
    ``title_threshold``, or moderately similar titles share substantial
    content overlap (token Jaccard >= ``content_threshold``). Three or more
    mutually duplicate topics collapse into one cluster. Results are ordered
    by strongest similarity first and capped to avoid UI noise.

    Args:
        topics: CourseTopic-like objects with id/title/summary/subtopics.
        title_threshold: Minimum normalized title similarity to flag.
        content_threshold: Minimum subtopic/summary token overlap to flag.

    Returns:
        List of ``{topic_ids, titles, similarity, content_similarity, reason}``
        entries; each topic appears at most once (strongest cluster kept).
    """
    items = list(topics)
    candidates: list[tuple[float, int, int, str, float]] = []
    normalized = [normalize_topic_title(str(topic.title)) for topic in items]
    tokens = [_content_tokens(topic) for topic in items]
    for left in range(len(items)):
        for right in range(left + 1, len(items)):
            title_sim = _title_similarity(normalized[left], normalized[right])
            content_sim = _jaccard(tokens[left], tokens[right])
            reason = ""
            if normalized[left] == normalized[right] and normalized[left]:
                reason = "Same normalized title"
            elif title_sim >= title_threshold:
                reason = "Very similar titles"
            elif content_sim >= content_threshold and title_sim >= _CONTENT_TITLE_GUARD:
                reason = "Similar titles and content"
            if not reason:
                continue
            score = max(title_sim, content_sim)
            candidates.append((score, left, right, reason, content_sim))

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

    for _score, left, right, _reason, _content_sim in candidates:
        union(left, right)

    members_by_root: dict[int, list[int]] = {}
    for index in range(len(items)):
        members_by_root.setdefault(find(index), []).append(index)
    edges_by_root: dict[int, list[tuple[float, int, int, str, float]]] = {}
    for edge in candidates:
        edges_by_root.setdefault(find(edge[1]), []).append(edge)

    clusters: list[tuple[float, list[int], tuple[float, int, int, str, float]]] = []
    for root, edges in edges_by_root.items():
        members = sorted(members_by_root.get(root, []))
        if len(members) < 2:
            continue
        # Strongest edge supplies headline similarity/reason; max content
        # overlap summarizes the cluster's content similarity.
        best = min(edges, key=lambda item: (-item[0], item[1], item[2]))
        content_similarity = max(edge[4] for edge in edges)
        clusters.append(
            (best[0], members, (best[0], best[1], best[2], best[3], content_similarity))
        )

    clusters.sort(key=lambda item: (-item[0], item[1][0]))
    groups: list[dict[str, Any]] = []
    for score, members, edge in clusters:
        groups.append(
            {
                "topic_ids": [items[index].id for index in members],
                "titles": [items[index].title for index in members],
                "similarity": round(score, 3),
                "content_similarity": round(edge[4], 3),
                "reason": edge[3],
            }
        )
        if len(groups) >= _MAX_DUPLICATE_GROUPS:
            break
    return groups
