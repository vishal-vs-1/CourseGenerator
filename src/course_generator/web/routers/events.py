"""Server-Sent Events route streaming build/job/playlist updates.

``GET /api/events`` holds one long-lived ``text/event-stream`` response per
connected tab, forwards broker events as SSE frames, and emits a comment
heartbeat every 15 seconds so proxies and browsers keep the connection alive.

Boundaries:
- Event fan-out and buffering live in ``web.events.EventBroker``.
- No pipeline or build logic; the route only reads from the broker.
"""

from __future__ import annotations

import asyncio
import queue
import time
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ..deps import AppContainer
from ..events import format_sse

_HEARTBEAT_SECONDS = 15.0
_POLL_SECONDS = 0.5


def build_events_router(container: AppContainer) -> APIRouter:
    """Create the SSE route group bound to the shared event broker.

    Args:
        container: App dependency container holding the broker.

    Returns:
        APIRouter exposing ``/api/events``.
    """
    router = APIRouter()

    @router.get("/api/events")
    async def api_events(request: Request, course_id: str | None = None) -> StreamingResponse:
        """Stream server events as SSE frames.

        Args:
            request: Incoming request used to detect client disconnects.
            course_id: Optional course filter; omitted receives all events.

        Returns:
            A streaming ``text/event-stream`` response starting with a
            ``connected`` event and continuing until the client disconnects.
        """

        async def _stream() -> AsyncIterator[str]:
            subscriber = container.events.subscribe(course_id)
            try:
                yield format_sse("connected", {"ok": True, "course_id": course_id})
                last_heartbeat = time.monotonic()
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        item: dict[str, Any] | None = await asyncio.to_thread(
                            _poll_queue, subscriber.queue
                        )
                    except Exception:  # pragma: no cover - defensive shutdown path
                        break
                    if item is not None:
                        yield format_sse(str(item["event"]), item["data"])
                        last_heartbeat = time.monotonic()
                        continue
                    if time.monotonic() - last_heartbeat >= _HEARTBEAT_SECONDS:
                        yield ": keep-alive\n\n"
                        last_heartbeat = time.monotonic()
            finally:
                container.events.unsubscribe(subscriber.id)

        return StreamingResponse(
            _stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    return router


def _poll_queue(target: queue.Queue[dict[str, Any]]) -> dict[str, Any] | None:
    """Wait briefly for one broker message; None on timeout.

    Args:
        target: Subscriber queue to poll.

    Returns:
        One event dict, or None when the poll window elapsed.
    """
    try:
        return target.get(timeout=_POLL_SECONDS)
    except queue.Empty:
        return None
