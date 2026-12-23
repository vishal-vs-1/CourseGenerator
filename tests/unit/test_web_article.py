"""Unit tests for web article fetching, extraction, and SSRF guards."""

from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest

from course_generator.domain.errors import PermanentError, TransientError
from course_generator.sources.web_article import fetch_web_article, validate_public_url

PUBLIC_IP = "93.184.216.34"


def _public_resolver(host: str) -> list[str]:
    return [PUBLIC_IP]


def _client(handler: Callable[[httpx.Request], httpx.Response]) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False)


def test_fetch_extracts_title_and_readable_text_without_scripts() -> None:
    """HTML parsing keeps readable blocks and drops script/style content."""
    html = """<html><head><title>  Java &amp; Modules  </title>
    <style>.x{color:red}</style><script>alert('xss')</script></head>
    <body><nav>Menu</nav><h1>Modules</h1><p>First paragraph.</p>
    <script>bad()</script><p>Second <b>bold</b> paragraph.</p></body></html>"""

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://example.com/article"
        return httpx.Response(200, text=html, headers={"content-type": "text/html"})

    with _client(handler) as client:
        article = fetch_web_article(
            "https://example.com/article", client=client, resolver=_public_resolver
        )
    assert article.title == "Java & Modules"
    assert "First paragraph." in article.text
    assert "Second bold paragraph." in article.text
    assert "alert" not in article.text
    assert "color:red" not in article.text


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "ftp://example.com/a",
        "http://localhost/secret",
        "http://127.0.0.1/admin",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.5/internal",
        "http://[::1]/",
        "http://user:pass@example.com/",
    ],
)
def test_validate_public_url_rejects_unsafe_targets(url: str) -> None:
    """Non-http schemes and local/private addresses are rejected."""
    with pytest.raises(PermanentError):
        validate_public_url(url, resolver=_public_resolver)


def test_validate_public_url_rejects_hostname_resolving_to_private_ip() -> None:
    """DNS rebinding-style private resolutions are blocked."""
    with pytest.raises(PermanentError, match="private/local"):
        validate_public_url("https://evil.example/", resolver=lambda _host: ["192.168.1.9"])


def test_redirect_to_private_address_is_blocked_before_following() -> None:
    """A public URL redirecting to localhost is rejected without fetching it."""
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if str(request.url) == "https://example.com/start":
            return httpx.Response(302, headers={"location": "http://127.0.0.1/secret"})
        return httpx.Response(200, text="should not be fetched")

    with _client(handler) as client, pytest.raises(PermanentError):
        fetch_web_article("https://example.com/start", client=client, resolver=_public_resolver)
    assert seen == ["https://example.com/start"]


def test_fetch_errors_map_to_permanent_or_transient() -> None:
    """4xx/oversized/empty are permanent; 5xx is transient."""

    def status_handler(status: int) -> Callable[[httpx.Request], httpx.Response]:
        return lambda _request: httpx.Response(status, text="error")

    with _client(status_handler(404)) as client, pytest.raises(PermanentError):
        fetch_web_article("https://example.com/x", client=client, resolver=_public_resolver)
    with _client(status_handler(503)) as client, pytest.raises(TransientError):
        fetch_web_article("https://example.com/x", client=client, resolver=_public_resolver)
    with (
        _client(lambda _r: httpx.Response(200, text="x" * 100)) as client,
        pytest.raises(PermanentError, match="exceeds"),
    ):
        fetch_web_article(
            "https://example.com/x",
            client=client,
            resolver=_public_resolver,
            max_bytes=10,
        )
    with (
        _client(lambda _r: httpx.Response(200, text="<html><script>x</script></html>")) as client,
        pytest.raises(PermanentError, match="no readable text"),
    ):
        fetch_web_article("https://example.com/x", client=client, resolver=_public_resolver)
