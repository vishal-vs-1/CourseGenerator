"""Keyless web reference lookups for unfamiliar terms and subject context.

DuckDuckGo's Instant Answer API provides an encyclopedia-style summary for
well-known subjects; Stack Exchange's public search adds related technical
question titles (with tags) for programming concepts the encyclopedia misses.
Both are optional, keyless, and best-effort: every transport or parse error
returns an empty string so a build never fails because the web was down.
"""

from __future__ import annotations

import html
import logging
import re
from collections import Counter

import httpx

logger = logging.getLogger(__name__)

_USER_AGENT = "course-generator/0.1 (personal study tool)"
_DDG_URL = "https://api.duckduckgo.com/"
_STACK_URL = "https://api.stackexchange.com/2.3/search/advanced"
_MAX_NOTE_CHARS = 700
_MAX_REFERENCE_CHARS = 1100
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9+#.-]{2,}")
_STOPWORDS = frozenset(
    """
    the and for with that this from have will your about into when what which their
    there they them then than some more most very just like also only over such each
    here where because while been being were was are you can not but all any how why
    who its our out one two let use using used make need want see get new example
    lesson lessons video welcome today going know okay right hello everyone thank
    thanks joining channel content juniors seniors enthusiasts stream dedicated
    understand zero hero start series live version comes look yeah actually basically
    remember little bit gonna really thing things part first next
    """.split()  # noqa: SIM905 - compact word list
)
_CODE_HINTS = frozenset(
    """
    class classes method methods function functions variable variables compiler
    programming code api framework library object objects type types syntax database
    server javascript python java rust sql spring react html css algorithm runtime
    software development developer application applications interface
    """.split()  # noqa: SIM905 - compact word list
)


def _truncate(text: str, limit: int) -> str:
    """Collapse whitespace and bound text to ``limit`` characters."""
    clean = " ".join(text.split())
    if len(clean) <= limit:
        return clean
    return clean[: limit - 1].rstrip() + "…"


def _context_terms(context: str, exclude: str, limit: int) -> list[str]:
    """Pick the most distinctive content words from a lesson sample.

    Capitalised/camel-case tokens get a small bonus because technical names
    (``ServiceLoader``, ``JdbcTemplate``) are usually written that way.
    """
    excluded = {word.casefold() for word in _TOKEN.findall(exclude)}
    counts: Counter[str] = Counter()
    display: dict[str, str] = {}
    for token in _TOKEN.findall(context):
        key = token.casefold()
        if key in _STOPWORDS or key in excluded or len(key) < 4:
            continue
        weight = 2 if token[:1].isupper() or any(ch.isupper() for ch in token[1:]) else 1
        counts[key] += weight
        display.setdefault(key, token)
    ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [display[key] for key, _score in ordered[:limit]]


def _looks_like_code(context: str) -> bool:
    """True when the lesson vocabulary suggests a programming/tech course."""
    lowered = context.lower()
    return any(re.search(rf"\b{re.escape(hint)}\b", lowered) for hint in _CODE_HINTS)


class WebResearcher:
    """Keyless researcher backed by DuckDuckGo Instant Answer + Stack Exchange."""

    def __init__(self, client: httpx.Client | None = None, timeout_s: float = 6.0) -> None:
        """Create the adapter.

        Args:
            client: Optional injected HTTP client (tests use a mock transport).
            timeout_s: Per-request timeout for the default client.
        """
        self._client = client or httpx.Client(
            timeout=timeout_s,
            headers={"User-Agent": _USER_AGENT},
        )

    def lookup(self, query: str) -> str:
        """Look up one term; try the encyclopedia summary, then technical Q&A.

        Args:
            query: Term or question to look up.

        Returns:
            Bounded reference text, or ``""`` when nothing was found.
        """
        clean = " ".join(query.split())
        if not clean:
            return ""
        note = self._duckduckgo(clean)
        if not note:
            note = self._stack_exchange(clean)
        return _truncate(note, _MAX_NOTE_CHARS)

    def reference(self, subject: str, context: str = "") -> str:
        """Reference notes about a course subject for canonical topic naming.

        Builds one context-aware query plus (for technical content) a
        ``<subject> programming`` encyclopedia query so an ambiguous one-word
        title like "java" resolves to the right field instead of the island.

        Args:
            subject: Course title / subject name.
            context: Short sample of lesson content for disambiguation.

        Returns:
            Bounded reference text, or ``""`` when lookups found nothing.
        """
        clean_subject = " ".join(subject.split())
        code_like = _looks_like_code(context)
        if clean_subject:
            terms = _context_terms(context, clean_subject, limit=3)
            queries: list[str] = []
            # For technical material the "<subject> programming" query resolves
            # ambiguous single-word titles (java -> Java programming language)
            # before the noisier content-term query runs.
            if code_like:
                queries.append(f"{clean_subject} programming")
            if terms:
                queries.append(f"{clean_subject} {' '.join(terms)}")
            if not queries:
                queries.append(clean_subject)
        else:
            # Generic/empty course title: infer candidate terms from the
            # lesson content itself (e.g. Java/Python/Spring names).
            terms = _context_terms(context, "", limit=4)
            if not terms:
                return ""
            queries = []
            if code_like:
                queries.append(f"{terms[0]} programming")
                queries.append(" ".join(terms[:4]))
            else:
                queries.append(terms[0])
                if len(terms) > 1:
                    queries.append(" ".join(terms[:4]))
        chunks: list[str] = []
        for query in queries[:2]:
            note = self.lookup(query)
            if note and note not in chunks:
                chunks.append(note)
            if len(" ".join(chunks)) >= 220:
                break
        return _truncate(" ".join(chunks), _MAX_REFERENCE_CHARS)

    def _duckduckgo(self, query: str) -> str:
        """Encyclopedia-style instant answer summary, or ``""``."""
        try:
            response = self._client.get(
                _DDG_URL,
                params={
                    "q": query,
                    "format": "json",
                    "no_html": 1,
                    "skip_disambig": 1,
                },
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.debug("duckduckgo lookup failed for %r: %s", query, exc)
            return ""
        if not isinstance(payload, dict):
            return ""
        heading = str(payload.get("Heading") or "").strip()
        abstract = str(payload.get("AbstractText") or payload.get("Definition") or "").strip()
        items: list[str] = []
        if abstract:
            items.append(f"{heading}: {abstract}" if heading else abstract)
        related = payload.get("RelatedTopics")
        if isinstance(related, list):
            for item in related:
                if not isinstance(item, dict):
                    continue
                text = str(item.get("Text") or "").strip()
                if text and not text.endswith(" Category"):
                    items.append(text)
                if len(items) >= 4:
                    break
        return " ".join(items)

    def _stack_exchange(self, query: str) -> str:
        """Related technical Q&A titles + tags, or ``""``."""
        try:
            response = self._client.get(
                _STACK_URL,
                params={
                    "order": "desc",
                    "sort": "relevance",
                    "q": query,
                    "site": "stackoverflow",
                    "pagesize": 3,
                    "filter": "default",
                },
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            logger.debug("stack exchange lookup failed for %r: %s", query, exc)
            return ""
        if not isinstance(payload, dict):
            return ""
        raw_items = payload.get("items")
        if not isinstance(raw_items, list):
            return ""
        titles: list[str] = []
        for item in raw_items[:3]:
            if not isinstance(item, dict):
                continue
            title = html.unescape(str(item.get("title") or "").strip())
            if not title:
                continue
            raw_tags = item.get("tags")
            tags = [str(tag) for tag in raw_tags[:4]] if isinstance(raw_tags, list) else []
            suffix = f" ({', '.join(tags)})" if tags else ""
            titles.append(f"{title}{suffix}")
        if not titles:
            return ""
        return "Related technical discussions: " + "; ".join(titles)
