"""Web article adapter with SSRF guards and readable-text extraction.

Fetches public http/https pages only: URLs resolving to loopback, private,
link-local, multicast, reserved, or unspecified addresses are rejected before
any request (including redirect targets). Parsing is dependency-free using the
standard library HTML parser and caps response size.
"""

from __future__ import annotations

import ipaddress
import socket
from collections.abc import Callable
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpx

from ..domain.errors import PermanentError, TransientError

_MAX_REDIRECTS = 3
_MAX_CHARS = 200_000
_BLOCK_TAGS = {
    "address",
    "article",
    "aside",
    "blockquote",
    "br",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "td",
    "th",
    "tr",
    "ul",
}
_SKIP_TAGS = {"script", "style", "noscript", "svg", "template"}


@dataclass(frozen=True)
class WebArticle:
    """Extracted readable article content."""

    url: str
    title: str
    text: str


class _ArticleParser(HTMLParser):
    """Extract title and block-separated readable text from HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self._title_parts: list[str] = []
        self._blocks: list[str] = []
        self._current: list[str] = []

    def _flush(self) -> None:
        text = " ".join("".join(self._current).split())
        if text:
            self._blocks.append(text)
        self._current = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lowered = tag.lower()
        if lowered in _SKIP_TAGS:
            self._skip_depth += 1
            return
        if lowered == "title":
            self._in_title = True
            return
        if lowered in _BLOCK_TAGS:
            self._flush()

    def handle_endtag(self, tag: str) -> None:
        lowered = tag.lower()
        if lowered in _SKIP_TAGS and self._skip_depth:
            self._skip_depth -= 1
            return
        if lowered == "title":
            self._in_title = False
            return
        if lowered in _BLOCK_TAGS:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self._title_parts.append(data)
            return
        self._current.append(data)

    def result(self) -> tuple[str, str]:
        self._flush()
        title = " ".join("".join(self._title_parts).split())
        text = "\n\n".join(self._blocks)
        if len(text) > _MAX_CHARS:
            text = text[:_MAX_CHARS].rstrip()
        return title, text


def _default_resolver(host: str) -> list[str]:
    """Resolve a hostname to IP strings via the system resolver."""
    infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    return [str(info[4][0]) for info in infos]


def _is_blocked_ip(raw_ip: str) -> bool:
    """True for private/loopback/link-local/reserved/multicast/unspecified IPs."""
    try:
        address = ipaddress.ip_address(raw_ip)
    except ValueError:
        return True
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


def validate_public_url_static(url: str) -> str:
    """Validate URL scheme/credentials/host without performing DNS resolution.

    Used by API ingestion to reject obviously unsafe URLs synchronously; the
    full resolver-backed guard runs again in :func:`fetch_web_article` right
    before every HTTP request and redirect hop.

    Args:
        url: Candidate URL.

    Returns:
        The stripped URL when statically safe.

    Raises:
        PermanentError: Unsupported scheme, credentials, missing host, or
            literal local/private/multicast address.
    """
    clean = url.strip()
    parsed = urlparse(clean)
    if parsed.scheme.lower() not in {"http", "https"}:
        raise PermanentError("web article URL must use http or https")
    if parsed.username or parsed.password:
        raise PermanentError("web article URL must not include credentials")
    host = (parsed.hostname or "").strip()
    if not host:
        raise PermanentError("web article URL is missing a host")
    lowered = host.lower()
    if lowered in {"localhost", "localhost.localdomain"} or lowered.endswith(".local"):
        raise PermanentError(f"refusing to fetch local/private host: {host}")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None and _is_blocked_ip(str(literal)):
        raise PermanentError(f"refusing to fetch private/local address: {host}")
    return clean


def validate_public_url(url: str, resolver: Callable[[str], list[str]] | None = None) -> str:
    """Validate an http(s) URL whose host resolves only to public IPs.

    Args:
        url: Candidate URL.
        resolver: Optional hostname -> IP list resolver (tests inject a fake).

    Returns:
        The stripped URL when safe.

    Raises:
        PermanentError: Unsupported scheme, missing host, or blocked address.
        TransientError: DNS resolution failed.
    """
    clean = validate_public_url_static(url)
    host = (urlparse(clean).hostname or "").strip()
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        return clean
    resolve = resolver or _default_resolver
    try:
        addresses = resolve(host)
    except OSError as exc:
        raise TransientError(f"could not resolve article host {host}: {exc}") from exc
    if not addresses:
        raise TransientError(f"could not resolve article host {host}")
    if any(_is_blocked_ip(ip) for ip in addresses):
        raise PermanentError(f"refusing to fetch private/local address for host: {host}")
    return clean


def fetch_web_article(
    url: str,
    *,
    client: httpx.Client | None = None,
    max_bytes: int = 2_000_000,
    timeout_s: float = 20.0,
    resolver: Callable[[str], list[str]] | None = None,
) -> WebArticle:
    """Fetch and extract readable text from a public web article.

    Args:
        url: Public http/https article URL.
        client: Optional injected httpx client (tests use MockTransport).
        max_bytes: Maximum response body size in bytes.
        timeout_s: Request timeout in seconds.
        resolver: Optional DNS resolver override for SSRF validation.

    Returns:
        ``WebArticle`` with title and readable block text.

    Raises:
        PermanentError: Blocked/invalid URL, redirect abuse, 4xx, oversized or
            empty article.
        TransientError: Network/timeout/5xx failures.
    """
    owns_client = client is None
    active = client or httpx.Client(timeout=timeout_s, follow_redirects=False)
    try:
        current = validate_public_url(url, resolver)
        response: httpx.Response | None = None
        for _ in range(_MAX_REDIRECTS + 1):
            try:
                response = active.get(
                    current,
                    headers={"User-Agent": "course-generator/0.1"},
                    follow_redirects=False,
                )
            except httpx.HTTPError as exc:
                raise TransientError(f"article fetch failed for {current}: {exc}") from exc
            if response.status_code in {301, 302, 303, 307, 308}:
                location = response.headers.get("location")
                if not location:
                    raise PermanentError(f"article redirect missing location: {current}")
                current = validate_public_url(urljoin(current, location), resolver)
                continue
            if response.status_code >= 500:
                raise TransientError(f"article fetch returned {response.status_code}")
            if response.status_code >= 400:
                raise PermanentError(f"article fetch returned {response.status_code}")
            break
        else:
            raise PermanentError("article redirected too many times")
        assert response is not None
        raw = response.content
        if len(raw) > max_bytes:
            raise PermanentError(f"article exceeds {max_bytes} bytes")
        content_type = response.headers.get("content-type", "")
        charset = response.encoding or "utf-8"
        try:
            body = raw.decode(charset, errors="replace")
        except LookupError:
            body = raw.decode("utf-8", errors="replace")
        if "html" in content_type.lower() or "<html" in body[:500].lower():
            parser = _ArticleParser()
            try:
                parser.feed(body)
                parser.close()
            except Exception as exc:  # malformed HTML parsers can raise
                raise PermanentError(f"could not parse article HTML: {exc}") from exc
            title, text = parser.result()
        else:
            title = ""
            text = "\n\n".join(block.strip() for block in body.split("\n\n") if block.strip())
        if not text.strip():
            raise PermanentError("article contained no readable text")
        if not title:
            title = urlparse(current).netloc or "Web article"
        return WebArticle(url=current, title=title, text=text)
    finally:
        if owns_client:
            active.close()
