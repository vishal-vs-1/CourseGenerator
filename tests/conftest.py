"""Shared pytest configuration: isolate default tests from host env and network.

Autouse fixtures remove gateway credentials inherited from the developer shell so
app startup never contacts the real gateway, and block real outbound httpx
transports unless a test opts in with ``@pytest.mark.integration``. In-process
transports (Starlette ``TestClient`` and ``httpx.MockTransport``) are unaffected
because they do not use ``HTTPTransport``.
"""

from __future__ import annotations

import httpx
import pytest

# Environment variables read by LLMSettings; host values must never leak into tests.
_GATEWAY_ENV_VARS = (
    "OPENCODE_API_KEY",
    "OPENCODE_GO_API_KEY",
    "OC_API_KEY",
    "OPENCODE_BASE_URL",
)


def _blocked_message(request: httpx.Request) -> str:
    """Build the error message describing a blocked live network request.

    Args:
        request: The outbound request that reached a real transport.

    Returns:
        A message naming the HTTP method and leaked URL plus the opt-in path.
    """
    return (
        f"Live network request blocked in default test suite: {request.method} {request.url}. "
        "Use httpx.MockTransport/TestClient or mark the test with @pytest.mark.integration."
    )


@pytest.fixture(autouse=True)
def _isolate_gateway_environment(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Strip host gateway credentials and block live HTTP in default tests.

    Args:
        request: Current test request, used to detect the ``integration`` marker.
        monkeypatch: Fixture that restores environment and httpx methods afterwards.
    """
    # Clear inherited keys before any app fixture can start a gateway sync.
    for name in _GATEWAY_ENV_VARS:
        monkeypatch.delenv(name, raising=False)

    # Integration tests may intentionally reach live services; everything else must
    # stay offline. TestClient and MockTransport bypass HTTPTransport, so patching
    # the transport methods leaves them working while blocking real sockets.
    if request.node.get_closest_marker("integration") is not None:
        return

    def _blocked_sync_request(
        _transport: httpx.HTTPTransport, request: httpx.Request
    ) -> httpx.Response:
        raise RuntimeError(_blocked_message(request))

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", _blocked_sync_request)

    if hasattr(httpx.AsyncHTTPTransport, "handle_async_request"):

        async def _blocked_async_request(
            _transport: httpx.AsyncHTTPTransport, request: httpx.Request
        ) -> httpx.Response:
            raise RuntimeError(_blocked_message(request))

        monkeypatch.setattr(
            httpx.AsyncHTTPTransport, "handle_async_request", _blocked_async_request
        )
