"""Cross-source topic merging.

Fits freshly extracted topics into existing course topics by embedding
similarity, asks the LLM for borderline pairs, and regenerates each MATCHED
course topic from its existing subtopics plus the new extracted subtopics.
Unmatched extracted topics are stored directly, verbatim — extraction already
returned their title, summary, and subtopics, so regenerating them can only
lose claims.

Extraction returns canonical curriculum topics with at most three major
subtopics each; each subtopic remembers the lesson it came from (no
timestamps in the prompt), and the app grounds it back to a source
timestamp/page via text search, so provenance never depends on
model-invented locators. Topic matching is many-to-many over the five
nearest course topics (up to ``MAX_LINKS`` links per extracted topic).
Merging is plan-then-apply: every embedding, judge, and regeneration call
happens before any row is written, so a model failure mid-merge leaves the
previous course topics untouched — the next build simply retries.

Extracted topics are ephemeral (one build's worth, never persisted).
Notes/quiz combine previous output with new evidence: touched topics hand
their existing notes/questions to the model to revise and extend.

Performance notes: embeddings are batched into at most two calls, and only
topics touched by this merge are regenerated, so a no-op rebuild is free.
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from itertools import batched

from ..domain.enums import SourceKind
from ..domain.models import CourseTopic, SourceCitation, Subtopic
from ..llm.prompts import (
    PROMPT_VERSION,
    merge_batch_messages,
    merge_messages,
    same_topic_messages,
    topic_match_messages,
)
from ..llm.schemas import (
    MergeBatchSchema,
    SameTopicSchema,
    SourceRefSchema,
    TopicMatchSchema,
    TopicMergeSchema,
)
from ..ports.llm import LLMPort
from ..storage.repositories import TopicRepository

logger = logging.getLogger(__name__)

# Default thresholds are tuned for the hashed bag-of-words embeddings of the
# offline stub (cosines run low). Production wiring passes the semantic
# thresholds from Settings (auto 0.88 / judge 0.75) instead.
AUTO_LINK = 0.65
JUDGE_LINK = 0.35
MAX_LINKS = 3
CANDIDATES = 5
# Extraction caps major subtopics per lesson/source (2-3 per lesson); a topic
# spanning several lessons keeps every distinct major subtopic (e.g. 3 + 3 = 6
# non-overlapping subtopics). Merging dedupes overlaps but has no global cap.
MAX_SUBTOPICS_PER_SOURCE = 3


@dataclass(frozen=True)
class ExtractedSubtopic:
    """One major subtopic of an extracted topic and the lesson that taught it.

    Document chunks carry the page range they were extracted from so grounding
    stays inside that chapter. ``page_start``/``page_end`` stay None for media
    and for callers that build extracted claims without chunk context.
    """

    text: str
    source_id: str
    page_start: int | None = None
    page_end: int | None = None


# Optional chunk-aware resolver: callers may accept ``page_start``/``page_end``
# keywords; two-argument resolvers keep working for claims without bounds.
GroundResolver = Callable[..., SourceCitation | None]
# (source_id, claim text, page_start, page_end) used to look up the chunk page
# range of a model-rewritten subtopic during merge regeneration.
_ClaimHint = tuple[str, str, int | None, int | None]


@dataclass(frozen=True)
class ExtractedTopic:
    """One curriculum topic extracted from a lesson or a whole batch.

    ``key`` is a short ephemeral alias (``x1``, ``x2``...) valid only within
    this merge. ``subtopics`` are major subtopic phrases with the lesson
    they came from — no locators; the app grounds each one back to a source
    timestamp/page. ``excerpt`` is a short slice of the lesson content for
    substance-based matching.
    """

    key: str
    title: str
    summary: str
    source_id: str
    subtopics: tuple[ExtractedSubtopic, ...] = ()
    excerpt: str = ""
    learning_objectives: tuple[str, ...] = ()
    prerequisites: tuple[str, ...] = ()


def _union_metadata(*groups: Sequence[str]) -> tuple[str, ...]:
    """Union curriculum metadata groups preserving first-seen order.

    Values are trimmed and empty entries dropped; duplicates are matched
    case/whitespace-insensitively so model reformulations never repeat, while
    the first spelling is kept.

    Args:
        *groups: Objective or prerequisite string sequences, highest priority
            first.

    Returns:
        Deduplicated non-empty strings in first-seen order.
    """
    unioned: list[str] = []
    seen: set[str] = set()
    for group in groups:
        for value in group:
            text = str(value).strip()
            if not text:
                continue
            marker = " ".join(text.casefold().split())
            if marker in seen:
                continue
            seen.add(marker)
            unioned.append(text)
    return tuple(unioned)


_TITLE_WORD = re.compile(r"[a-z0-9]+")
_TITLE_STOPWORDS = frozenset({"a", "an", "and", "the", "of", "in", "for", "to", "with", "on", "or"})


def _title_tokens(title: str) -> frozenset[str]:
    """Significant lowercase words in a topic title (stopwords dropped)."""
    return frozenset(
        word for word in _TITLE_WORD.findall(title.casefold()) if word not in _TITLE_STOPWORDS
    )


def titles_look_same(left: str, right: str) -> bool:
    """True for identical or near-identical topic titles.

    Exact normalized titles always match. Near matches need at least two
    shared significant words and at least 2/3 containment (e.g. "NIO Path
    Operations" vs "NIO Path and Files", or "Java Modules (JPMS)" vs "Java
    Modules"), so generic one-word overlaps never merge unrelated subjects.
    """
    a, b = _title_tokens(left), _title_tokens(right)
    if not a or not b:
        return False
    if a == b:
        return True
    shared = len(a & b)
    return shared >= 2 and shared / min(len(a), len(b)) >= 2 / 3


def cosine(left: Sequence[float], right: Sequence[float]) -> float:
    """Cosine similarity of two equal-length vectors (0.0 for zero vectors).

    Args:
        left: First vector.
        right: Second vector, same length as ``left``.

    Returns:
        Cosine similarity in [-1, 1]; 0.0 when either vector is zero.
    """
    dot = sum(a * b for a, b in zip(left, right, strict=True))
    left_norm = math.sqrt(sum(a * a for a in left))
    right_norm = math.sqrt(sum(b * b for b in right))
    if left_norm == 0 or right_norm == 0:
        return 0.0
    return dot / (left_norm * right_norm)


def _validated_subtopics(merged: TopicMergeSchema, allowed_ids: set[str]) -> list[Subtopic]:
    """Keep only provenance that refers to this topic's actually-used sources.

    ``covered_by`` entries naming unused sources are dropped (falling back to
    every allowed source when nothing valid remains, since the claim still
    came from the merged evidence), and refs are rebuilt through the domain
    ``SourceCitation`` invariants — invalid refs are dropped, never persisted.
    """
    by_marker: dict[str, Subtopic] = {}
    order: list[str] = []
    for item in merged.subtopics:
        text = item.text.strip()
        if not text:
            continue
        marker = " ".join(text.casefold().split())
        covered = tuple(
            dict.fromkeys(sid for sid in item.covered_by if sid in allowed_ids)
        ) or tuple(sorted(allowed_ids))
        refs: list[SourceCitation] = []
        for ref in item.refs:
            citation = _to_citation(ref, allowed_ids)
            if citation is not None:
                refs.append(citation)
        existing = by_marker.get(marker)
        if existing is not None:
            # Model returned the same merged subtopic twice (possibly with
            # different coverage): union coverage/refs instead of duplicating.
            by_marker[marker] = Subtopic(
                text=existing.text,
                covered_by=tuple(dict.fromkeys((*existing.covered_by, *covered))),
                refs=tuple(dict.fromkeys((*existing.refs, *refs))),
            )
            continue
        by_marker[marker] = Subtopic(text=text, covered_by=covered, refs=tuple(refs))
        order.append(marker)
    return [by_marker[marker] for marker in order]


def _to_citation(ref: SourceRefSchema, allowed_ids: set[str]) -> SourceCitation | None:
    """Convert one model ref, rejecting unused sources and malformed locators."""
    if ref.source_id not in allowed_ids:
        return None
    try:
        return SourceCitation(
            source_id=ref.source_id,
            kind=SourceKind(ref.kind),
            ts=ref.ts,
            page=ref.page,
            excerpt=ref.excerpt,
        )
    except ValueError:
        # Unknown kind or a locator that does not match it (missing ts/page,
        # or both): the ref is unusable, the subtopic itself still stands.
        logger.debug("dropping invalid merged subtopic ref: %r", ref)
        return None


def _invoke_ground(
    ground_refs: GroundResolver,
    source_id: str,
    claim: str,
    page_start: int | None = None,
    page_end: int | None = None,
) -> SourceCitation | None:
    """Call a resolver with optional chunk page bounds when they are known.

    Two-argument resolvers (tests and simple stubs) are called unchanged when
    the claim has no page bounds; bounds are only forwarded when a document
    chunk provided them.
    """
    if page_start is None and page_end is None:
        return ground_refs(source_id, claim)
    return ground_refs(
        source_id,
        claim,
        page_start=page_start,
        page_end=page_end if page_end is not None else page_start,
    )


def _claim_words(text: str) -> set[str]:
    """Lowercase alphanumeric words used for claim-to-hint overlap."""
    return set(_TITLE_WORD.findall(text.casefold()))


def _extracted_claim_hints(extracted: Sequence[ExtractedTopic]) -> list[_ClaimHint]:
    """Chunk page bounds of every claim in extracted topics."""
    hints: list[_ClaimHint] = []
    for topic in extracted:
        if topic.subtopics:
            for claim in topic.subtopics:
                hints.append((claim.source_id, claim.text, claim.page_start, claim.page_end))
        elif topic.summary.strip():
            hints.append((topic.source_id, topic.summary, None, None))
    return hints


def _existing_claim_hints(existing: CourseTopic | None) -> list[_ClaimHint]:
    """Page bounds implied by an existing topic's already-grounded refs."""
    if existing is None:
        return []
    hints: list[_ClaimHint] = []
    for subtopic in existing.subtopics:
        pages = [ref.page for ref in subtopic.refs if ref.page is not None]
        lo = min(pages) if pages else None
        hi = max(pages) if pages else None
        if subtopic.covered_by:
            for source_id in subtopic.covered_by:
                hints.append((source_id, subtopic.text, lo, hi))
        else:
            for ref in subtopic.refs:
                hints.append((ref.source_id, subtopic.text, ref.page, ref.page))
    return hints


def _page_bounds_for_claim(
    claim: str, source_id: str, hints: Sequence[_ClaimHint]
) -> tuple[int | None, int | None]:
    """Chunk page range for a rewritten claim, matched by word overlap.

    When no hint shares a word with the rewritten text (a complete paraphrase),
    the widest range covered by that source's hints is used instead of leaving
    the claim unbounded across the whole document.
    """
    if not hints:
        return None, None
    words = _claim_words(claim)
    best_overlap = 0
    best_bounds: tuple[int | None, int | None] = (None, None)
    source_bounds: list[tuple[int, int]] = []
    for hint_source, hint_text, page_start, page_end in hints:
        if hint_source != source_id:
            continue
        if page_start is None and page_end is None:
            continue
        lo = page_start if page_start is not None else int(page_end or 1)
        hi = page_end if page_end is not None else int(page_start or 1)
        source_bounds.append((min(lo, hi), max(lo, hi)))
        if not words:
            continue
        overlap = len(words & _claim_words(hint_text))
        if overlap > best_overlap:
            best_overlap = overlap
            best_bounds = (lo, hi)
    if best_overlap > 0:
        return best_bounds
    if source_bounds:
        return (
            min(lo for lo, _hi in source_bounds),
            max(hi for _lo, hi in source_bounds),
        )
    return None, None


def _direct_subtopics(
    extracted: ExtractedTopic,
    ground_refs: GroundResolver | None,
) -> list[Subtopic]:
    """Subtopics for a directly stored topic: the extracted claims, verbatim.

    Each claim keeps its lesson as coverage and is grounded to a real
    timestamp/page when a resolver is given. When extraction produced no
    subtopics, the summary becomes one claim — a topic must always carry
    evidence for notes/quiz, never come out hollow.
    """
    claims: list[ExtractedSubtopic] = [
        subtopic for subtopic in extracted.subtopics if subtopic.text.strip()
    ]
    if not claims and extracted.summary.strip():
        claims = [ExtractedSubtopic(text=extracted.summary.strip(), source_id=extracted.source_id)]
    subtopics: list[Subtopic] = []
    seen: set[tuple[str, str]] = set()
    for claim in claims:
        marker = (" ".join(claim.text.casefold().split()), claim.source_id)
        if marker in seen:
            continue
        seen.add(marker)
        ref: SourceCitation | None = None
        if ground_refs is not None:
            try:
                ref = _invoke_ground(
                    ground_refs,
                    claim.source_id,
                    claim.text,
                    claim.page_start,
                    claim.page_end,
                )
            except Exception:  # grounding is best-effort, never fatal
                logger.debug("grounding failed for %s; keeping claim", claim.source_id)
        subtopics.append(
            Subtopic(
                text=claim.text,
                covered_by=(claim.source_id,),
                refs=(ref,) if ref is not None else (),
            )
        )
    return subtopics


def _normalized_title(title: str) -> str:
    """Case/whitespace-folded title key for exact duplicate grouping."""
    return " ".join(title.casefold().split())


def _group_extracted_by_title(
    extracted: Sequence[ExtractedTopic],
) -> list[list[ExtractedTopic]]:
    """Group extracted topics by exact normalized title preserving first order.

    Args:
        extracted: Ephemeral topics from extraction.

    Returns:
        Groups of topics sharing the same normalized title; singleton groups
        keep original order, duplicate members keep extraction order.
    """
    groups: dict[str, list[ExtractedTopic]] = {}
    for topic in extracted:
        groups.setdefault(_normalized_title(topic.title), []).append(topic)
    return list(groups.values())


def _duplicate_group_lines(group: Sequence[ExtractedTopic]) -> list[tuple[str, str]]:
    """Evidence lines for regenerating one same-title extracted topic group.

    Args:
        group: Extracted topics sharing one normalized title.

    Returns:
        ``(source_id, text)`` pairs for every subtopic claim (or summary claim
        when extraction returned no subtopics), in group order.
    """
    lines: list[tuple[str, str]] = []
    for topic in group:
        if topic.subtopics:
            for claim in topic.subtopics:
                lines.append((claim.source_id, claim.text))
        elif topic.summary.strip():
            lines.append((topic.source_id, topic.summary))
    return lines


def _merge_duplicate_extracted_groups(
    llm: LLMPort,
    duplicate_groups: dict[int, list[ExtractedTopic]],
    ground_refs: GroundResolver | None,
) -> dict[int, tuple[str, str, tuple[str, ...], tuple[str, ...], list[Subtopic]]]:
    """Regenerate same-title extracted topics together from old + new claims.

    Args:
        llm: Structured LLM adapter used for the merge prompt.
        duplicate_groups: Mapping group index -> extracted topics sharing a title.
        ground_refs: Optional resolver re-grounding merged subtopics.

    Returns:
        Mapping group index -> ``(title, summary, learning_objectives,
        prerequisites, grounded_subtopics)`` with extracted and model
        curriculum metadata unioned.
    """
    results: dict[int, tuple[str, str, tuple[str, ...], tuple[str, ...], list[Subtopic]]] = {}
    items = list(duplicate_groups.items())
    for chunk in batched(items, 10):
        prepared: list[tuple[str, int, str, list[tuple[str, str]], list[ExtractedTopic]]] = []
        for offset, (group_index, group) in enumerate(chunk, start=1):
            title = group[0].title
            lines = _duplicate_group_lines(group)
            if not lines:
                continue
            prepared.append((f"T{offset}", group_index, title, lines, list(group)))
        if not prepared:
            continue
        try:
            batch = llm.complete(
                task="merge",
                prompt_version=PROMPT_VERSION,
                messages=merge_batch_messages(
                    [(alias, title, lines) for alias, _index, title, lines, _group in prepared]
                ),
                schema=MergeBatchSchema,
            )
            by_alias = {item.key: item for item in batch.topics}
        except Exception:  # whole chunk falls back per duplicate group
            logger.warning(
                "batched duplicate-topic merge failed; falling back per topic",
                exc_info=True,
            )
            by_alias = {}
        for alias, group_index, title, lines, group in prepared:
            item = by_alias.get(alias)
            if item is not None:
                merged = TopicMergeSchema(
                    title=item.title,
                    summary=item.summary,
                    subtopics=item.subtopics,
                    learning_objectives=item.learning_objectives,
                    prerequisites=item.prerequisites,
                )
            else:
                merged = llm.complete(
                    task="merge",
                    prompt_version=PROMPT_VERSION,
                    messages=merge_messages(title, lines),
                    schema=TopicMergeSchema,
                )
            merged_summary = merged.summary.strip() or group[0].summary
            learning_objectives = _union_metadata(
                *(topic.learning_objectives for topic in group),
                merged.learning_objectives,
            )
            prerequisites = _union_metadata(
                *(topic.prerequisites for topic in group),
                merged.prerequisites,
            )
            results[group_index] = (
                merged.title.strip() or title,
                merged_summary,
                learning_objectives,
                prerequisites,
                _grounded_subtopics(
                    _validated_subtopics(merged, _allowed_source_ids(None, group)),
                    ground_refs,
                    hints=_extracted_claim_hints(group),
                ),
            )
    return results


def _direct_group_subtopics(
    group: Sequence[ExtractedTopic],
    ground_refs: GroundResolver | None,
) -> list[Subtopic]:
    """Deterministic fallback: union subtopic claims across a duplicate group.

    Used when the merge model returns no usable subtopics so a merged topic is
    never hollow; exact normalized subtopic names merge coverage/refs.
    """
    unioned: list[Subtopic] = []
    by_marker: dict[str, int] = {}
    for member in group:
        for subtopic in _direct_subtopics(member, ground_refs):
            marker = " ".join(subtopic.text.casefold().split())
            index = by_marker.get(marker)
            if index is None:
                by_marker[marker] = len(unioned)
                unioned.append(subtopic)
            else:
                existing = unioned[index]
                unioned[index] = Subtopic(
                    text=existing.text,
                    covered_by=tuple(dict.fromkeys((*existing.covered_by, *subtopic.covered_by))),
                    refs=tuple(dict.fromkeys((*existing.refs, *subtopic.refs))),
                )
    return unioned


def _create_direct(
    topics: TopicRepository,
    llm: LLMPort,
    course_id: str,
    extracted: Sequence[ExtractedTopic],
    ground_refs: GroundResolver | None,
) -> set[str]:
    """Persist extracted topics, merging duplicates that share a title.

    Used only when the course has no topics yet. Exact normalized-title
    duplicates are grouped and regenerated together through the merge prompt
    from all their subtopics (old + new), so the first PDF/book build keeps one
    topic per name with every distinct subtopic and merged coverage. Unique
    topics still store verbatim without extra model calls. All planning happens
    before one atomic transaction persists the topics.
    """
    groups = _group_extracted_by_title(extracted)
    duplicate_groups = {index: group for index, group in enumerate(groups) if len(group) > 1}
    merged_groups = (
        _merge_duplicate_extracted_groups(llm, duplicate_groups, ground_refs)
        if duplicate_groups
        else {}
    )
    real_ids: set[str] = set()
    with topics._db.transaction():  # create + subtopics land atomically
        for index, group in enumerate(groups):
            if index in merged_groups:
                title, summary, learning_objectives, prerequisites, subtopics = merged_groups[index]
                if not subtopics:
                    subtopics = _direct_group_subtopics(group, ground_refs)
            else:
                topic = group[0]
                title, summary = topic.title, topic.summary
                learning_objectives = _union_metadata(topic.learning_objectives)
                prerequisites = _union_metadata(topic.prerequisites)
                subtopics = _direct_subtopics(topic, ground_refs)
            topic_id = topics.create_topic(
                course_id,
                title,
                summary,
                learning_objectives=learning_objectives,
                prerequisites=prerequisites,
            )
            topics.replace_subtopics(topic_id, subtopics)
            real_ids.add(topic_id)
    return real_ids


def _grounded_subtopics(
    subtopics: Sequence[Subtopic],
    ground_refs: GroundResolver | None,
    *,
    hints: Sequence[_ClaimHint] = (),
) -> list[Subtopic]:
    """Re-ground merged subtopics through text search when a resolver exists.

    The model returns plain-text claims (it never sees timestamps), so its
    refs are at best plausible guesses. The resolver locates each claim's
    wording in the source transcript/page text and returns the real
    timestamp/page; grounded refs replace model refs wherever grounding
    succeeds, and model refs are kept only where it finds nothing (offline
    tests pass ``None`` and keep prior behavior byte-for-byte). ``hints``
    carry the page bounds of the extracted claims the merge was built from so
    a rewritten subtopic stays grounded in its own chapter.
    """
    if ground_refs is None:
        return list(subtopics)
    grounded: list[Subtopic] = []
    for subtopic in subtopics:
        refs: list[SourceCitation] = []
        for source_id in subtopic.covered_by:
            try:
                page_start, page_end = _page_bounds_for_claim(subtopic.text, source_id, hints)
                citation = _invoke_ground(
                    ground_refs, source_id, subtopic.text, page_start, page_end
                )
                if citation is None and (page_start is not None or page_end is not None):
                    citation = _invoke_ground(ground_refs, source_id, subtopic.text)
            except Exception:  # grounding is best-effort, never fatal
                logger.debug("grounding failed for %s; keeping model ref", source_id)
                citation = None
            if citation is not None:
                refs.append(citation)
        if not refs:  # nothing located: keep whatever the model gave
            refs.extend(subtopic.refs)
        grounded.append(
            Subtopic(text=subtopic.text, covered_by=subtopic.covered_by, refs=tuple(refs))
        )
    return grounded


def _evidence_lines(
    existing: CourseTopic | None, extracted: Sequence[ExtractedTopic]
) -> list[tuple[str, str]]:
    """Merge-call evidence: existing subtopic claims + new extracted subtopics.

    Lines keep the ``(source_id, text)`` shape the merge prompts render as
    ``[source_id] text``; the stub merge parser and subtopic validation both
    key off the source id, so existing claims ride on their first covering
    source (coverage is revalidated against every source used here). Each
    new subtopic rides on its own lesson's source id — one line per claim,
    so the model merges at subtopic level instead of re-deriving spans.
    """
    lines: list[tuple[str, str]] = []
    if existing is not None:
        for subtopic in existing.subtopics:
            owner = (
                subtopic.covered_by[0]
                if subtopic.covered_by
                else (subtopic.refs[0].source_id if subtopic.refs else "existing")
            )
            lines.append((owner, f"{existing.title}: {subtopic.text}"))
    for topic in extracted:
        if topic.subtopics:
            for claim in topic.subtopics:
                lines.append((claim.source_id, f"{topic.title}: {claim.text}"))
        else:  # no subtopics extracted: fall back to the topic summary line
            lines.append((topic.source_id, f"{topic.title}: {topic.summary}"))
    return lines


def _allowed_source_ids(
    existing: CourseTopic | None, extracted: Sequence[ExtractedTopic]
) -> set[str]:
    """Sources whose provenance a regenerated subtopic may name."""
    allowed = {topic.source_id for topic in extracted}
    for topic in extracted:
        allowed.update(subtopic.source_id for subtopic in topic.subtopics)
    if existing is not None:
        allowed.update(existing.source_ids)
    return allowed


def _llm_match_proposals(
    llm: LLMPort,
    existing: Sequence[CourseTopic],
    extracted: Sequence[ExtractedTopic],
    excerpts: dict[str, str] | None = None,
) -> dict[str, set[str]]:
    """Ask the model which existing course topics each new topic belongs to.

    One batch call: existing titles/summaries (plus content excerpts when
    supplied) vs the new batch's. The model decides by substance — title
    similarity alone ("Java Part 1" vs "Java Part 2") never links anything
    without matching content. Returns ``{extracted_key:
    {course_topic_id, ...}}`` with ids validated against both lists. Any
    failure yields no proposals and the caller falls back to embedding
    similarity + per-pair judging alone.
    """
    if not existing or not extracted:
        return {}
    try:
        result = llm.complete(
            task="merge",
            prompt_version=PROMPT_VERSION,
            messages=topic_match_messages(
                [(topic.id, topic.title, topic.summary) for topic in existing],
                [(topic.key, topic.title, topic.summary) for topic in extracted],
                excerpts=excerpts,
            ),
            schema=TopicMatchSchema,
        )
    except Exception:  # proposals are an enhancement, never a requirement
        logger.warning("llm topic-match proposal failed; using similarity only", exc_info=True)
        return {}
    valid_existing = {topic.id for topic in existing}
    valid_new = {topic.key for topic in extracted}
    proposals: dict[str, set[str]] = {}
    for match in result.matches:
        if match.source_topic_id in valid_new and match.course_topic_id in valid_existing:
            proposals.setdefault(match.source_topic_id, set()).add(match.course_topic_id)
    if proposals:
        logger.info(
            "llm proposed %d topic match(es) for this merge", sum(map(len, proposals.values()))
        )
    return proposals


def merge_extracted_topics(
    topics: TopicRepository,
    llm: LLMPort,
    course_id: str,
    extracted: Sequence[ExtractedTopic],
    *,
    auto_link: float = AUTO_LINK,
    judge_link: float = JUDGE_LINK,
    max_links: int = MAX_LINKS,
    topic_excerpts: dict[str, str] | None = None,
    ground_refs: GroundResolver | None = None,
) -> set[str]:
    """Fit this build's extracted topics into the course; return touched ids.

    Embedding is batched: one call for existing topics, one for extracted
    topics. When nothing was extracted we return immediately without any
    model calls, which makes repeated builds cheap. All model calls happen
    in the planning phase; writes are applied afterwards in one transaction.

    Args:
        topics: Topic repository (merged topics and subtopics).
        llm: Structured-completion + embedding adapter.
        course_id: Course being assembled.
        extracted: Topics extracted from one lesson's whole content each
            (ephemeral, with plain-text subtopics and no locators).
        auto_link: Similarity at/above which topics link without adjudication.
        judge_link: Lower bound of the band adjudicated by the LLM judge.
        max_links: Maximum course topics one extracted topic may link to.
        topic_excerpts: Content excerpts keyed by existing topic id and
            extracted-topic key, for substance-based matching.
        ground_refs: Optional ``(source_id, subtopic_text) -> citation``
            resolver. When given, merged subtopics are re-grounded through
            it so provenance comes from text search, never from
            model-invented timestamps; model refs are kept only where
            grounding finds nothing (e.g. offline tests pass None).

    Returns:
        Ids of course topics created or regenerated by this merge.
    """
    if not extracted:
        return set()

    existing = topics.course_topics(course_id)
    if not existing:
        # Batch 1 has nothing existing to match, but same-title topics inside
        # this extracted batch (e.g. from PDF chunks) are still merged together
        # and regenerated from old + new subtopics before direct storage.
        return _create_direct(topics, llm, course_id, extracted, ground_refs)

    existing_by_id = {topic.id: topic for topic in existing}
    vectors: dict[str, list[float]] = {}
    if existing:
        texts = [f"{topic.title}\n{topic.summary}" for topic in existing]
        vectors = dict(zip((topic.id for topic in existing), llm.embed(texts), strict=True))
    topic_text: dict[str, tuple[str, str]] = {
        topic.id: (topic.title, topic.summary) for topic in existing
    }

    new_vectors = llm.embed([f"{topic.title}\n{topic.summary}" for topic in extracted])

    # --- Planning phase: decide links without writing anything. -------------
    # Keys are real topic ids, or "new:<key>" placeholders for topics this
    # merge will create (later extracted topics may match them). The model
    # first proposes batch-level matches; embedding similarity and the judge
    # band decide the rest, so a proposal can link topics whose wording
    # alone scores low.
    proposals = _llm_match_proposals(llm, existing, extracted, excerpts=topic_excerpts)
    additions: dict[str, list[tuple[ExtractedTopic, float]]] = {}
    touched_keys: set[str] = set()
    for extracted_topic, vector in zip(extracted, new_vectors, strict=True):
        ranked_all = sorted(
            (
                (cosine(vector, topic_vector), topic_id)
                for topic_id, topic_vector in vectors.items()
            ),
            reverse=True,
        )
        score_by_id = {topic_id: score for score, topic_id in ranked_all}
        ranked = ranked_all[:CANDIDATES]
        linked_ids: set[str] = set()
        # Same/near-same title candidates are always adjudicated by the LLM
        # judge (even when embedding similarity is low), so "NIO Path
        # Operations" vs "NIO Path and Files" gets a chance to merge while
        # identical titles with conflicting content (series parts, reused
        # names) can still stay separate.
        title_decided: set[str] = set()
        for candidate in existing:
            if len(linked_ids) >= max_links:
                break
            if not titles_look_same(extracted_topic.title, candidate.title):
                continue
            title_decided.add(candidate.id)
            title, summary = topic_text[candidate.id]
            verdict = llm.complete(
                task="merge_judge",
                prompt_version=PROMPT_VERSION,
                messages=same_topic_messages(
                    extracted_topic.title, extracted_topic.summary, title, summary
                ),
                schema=SameTopicSchema,
            )
            if verdict.same_topic:
                logger.debug(
                    "merge: extracted topic %s (%r) title-judge linked to %s (%r)",
                    extracted_topic.key,
                    extracted_topic.title,
                    candidate.id,
                    candidate.title,
                )
                additions.setdefault(candidate.id, []).append((extracted_topic, 1.0))
                touched_keys.add(candidate.id)
                linked_ids.add(candidate.id)
        for score, topic_id in ranked:
            if len(linked_ids) >= max_links:
                break
            if topic_id in linked_ids or topic_id in title_decided:
                continue
            if score >= auto_link:
                should_link = True
            elif score >= judge_link:
                title, summary = topic_text[topic_id]
                verdict = llm.complete(
                    task="merge_judge",
                    prompt_version=PROMPT_VERSION,
                    messages=same_topic_messages(
                        extracted_topic.title, extracted_topic.summary, title, summary
                    ),
                    schema=SameTopicSchema,
                )
                should_link = verdict.same_topic
            else:
                # Remaining candidates are weaker still; none can qualify.
                break
            if should_link:
                logger.debug(
                    "merge: extracted topic %s (%r) linked to %s (score %.2f)",
                    extracted_topic.key,
                    extracted_topic.title,
                    topic_id,
                    score,
                )
                additions.setdefault(topic_id, []).append((extracted_topic, score))
                touched_keys.add(topic_id)
                linked_ids.add(topic_id)
        for topic_id in sorted(proposals.get(extracted_topic.key, ())):
            if len(linked_ids) >= max_links:
                break
            if topic_id in linked_ids:
                continue
            logger.debug(
                "merge: extracted topic %s (%r) linked to %s (llm proposal)",
                extracted_topic.key,
                extracted_topic.title,
                topic_id,
            )
            additions.setdefault(topic_id, []).append(
                (extracted_topic, score_by_id.get(topic_id, judge_link))
            )
            touched_keys.add(topic_id)
            linked_ids.add(topic_id)
        if not linked_ids:
            key = f"new:{extracted_topic.key}"
            additions.setdefault(key, []).append((extracted_topic, 1.0))
            touched_keys.add(key)
            vectors[key] = vector
            topic_text[key] = (extracted_topic.title, extracted_topic.summary)

    # --- Regeneration phase: still no writes, so failures leave no trace. ---
    # Only topics that matched an EXISTING course topic regenerate: the model
    # receives that topic's existing subtopics plus the new claims and merges
    # similar ones, appending the rest. Brand-new topics (``new:`` keys)
    # store directly below — extraction already returned title, summary, and
    # subtopics, so asking again can only drop claims.
    # Batched: one call per chunk of matched topics (short aliases echoed by
    # the model); any missing key falls back to its own call.
    regenerated: dict[str, tuple[str, str, tuple[str, ...], tuple[str, ...], list[Subtopic]]] = {}
    existing_keys = [key for key in touched_keys if not key.startswith("new:")]
    for chunk in batched(existing_keys, 10):
        prepared = []
        aliases: dict[str, str] = {}
        for index, key in enumerate(chunk, start=1):
            new_topics = [topic for topic, _score in additions.get(key, [])]
            existing_topic = existing_by_id.get(key)
            lines = _evidence_lines(existing_topic, new_topics)
            if not lines:
                continue
            alias = f"T{index}"
            aliases[alias] = key
            title = topic_text[key][0]
            prepared.append((alias, key, title, lines, new_topics, existing_topic))
        if not prepared:
            continue
        try:
            batch = llm.complete(
                task="merge",
                prompt_version=PROMPT_VERSION,
                messages=merge_batch_messages(
                    [
                        (alias, title, lines)
                        for alias, _key, title, lines, _new, _existing in prepared
                    ]
                ),
                schema=MergeBatchSchema,
            )
            by_alias = {item.key: item for item in batch.topics}
        except Exception:  # whole chunk falls back per topic
            logger.warning("batched merge failed; falling back per topic", exc_info=True)
            by_alias = {}
        for alias, key, title, lines, new_topics, existing_topic in prepared:
            item = by_alias.get(alias)
            if item is not None:
                merged = TopicMergeSchema(
                    title=item.title,
                    summary=item.summary,
                    subtopics=item.subtopics,
                    learning_objectives=item.learning_objectives,
                    prerequisites=item.prerequisites,
                )
            else:
                merged = llm.complete(
                    task="merge",
                    prompt_version=PROMPT_VERSION,
                    messages=merge_messages(title, lines),
                    schema=TopicMergeSchema,
                )
            merged_summary = merged.summary.strip()
            if not merged_summary and existing_topic is not None:
                merged_summary = existing_topic.summary
            existing_objectives = (
                existing_topic.learning_objectives if existing_topic is not None else ()
            )
            existing_prerequisites = (
                existing_topic.prerequisites if existing_topic is not None else ()
            )
            learning_objectives = _union_metadata(
                existing_objectives,
                *(topic.learning_objectives for topic in new_topics),
                merged.learning_objectives,
            )
            prerequisites = _union_metadata(
                existing_prerequisites,
                *(topic.prerequisites for topic in new_topics),
                merged.prerequisites,
            )
            regenerated[key] = (
                merged.title or title,
                merged_summary,
                learning_objectives,
                prerequisites,
                _grounded_subtopics(
                    _validated_subtopics(merged, _allowed_source_ids(existing_topic, new_topics)),
                    ground_refs,
                    hints=(
                        *_extracted_claim_hints(new_topics),
                        *_existing_claim_hints(existing_topic),
                    ),
                ),
            )

    # Direct store for brand-new topics: union the member topics' claims
    # verbatim (exact-text dedup), grounded per claim. Zero model calls.
    direct: dict[str, list[Subtopic]] = {}
    for key in touched_keys:
        if not key.startswith("new:"):
            continue
        members = [topic for topic, _score in additions.get(key, [])]
        seen: set[str] = set()
        unioned: list[Subtopic] = []
        for member in members:
            for subtopic in _direct_subtopics(member, ground_refs):
                marker = subtopic.text.strip().casefold()
                if marker not in seen:
                    seen.add(marker)
                    unioned.append(subtopic)
        direct[key] = unioned

    # --- Apply phase: create/update topics and subtopics atomically. -------
    real_ids: dict[str, str] = {}
    with topics._db.transaction():  # plan/apply must land in one transaction
        for key in touched_keys:
            if key.startswith("new:"):
                members = [topic for topic, _score in additions[key]]
                first = members[0]
                learning_objectives = _union_metadata(
                    *(topic.learning_objectives for topic in members)
                )
                prerequisites = _union_metadata(*(topic.prerequisites for topic in members))
                real_ids[key] = topics.create_topic(
                    course_id,
                    first.title,
                    first.summary,
                    learning_objectives=learning_objectives,
                    prerequisites=prerequisites,
                )
            else:
                real_ids[key] = key
        for key, (
            title,
            summary,
            learning_objectives,
            prerequisites,
            subtopics,
        ) in regenerated.items():
            topic_id = real_ids[key]
            topics.update_topic(
                topic_id,
                title,
                summary,
                learning_objectives=learning_objectives,
                prerequisites=prerequisites,
            )
            topics.replace_subtopics(topic_id, subtopics)
        for key, subtopics in direct.items():
            topics.replace_subtopics(real_ids[key], subtopics)
    return set(real_ids.values())
