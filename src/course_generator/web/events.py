"""Thread-safe in-process pub/sub broker backing Server-Sent Events (SSE).

Background build threads, worker pools, and the playlist feeder publish
lightweight JSON events here; ``GET /api/events`` streams them to connected
SPA tabs. Each subscriber owns a bounded drop-oldest queue so a stalled browser
can never grow memory or block a build thread.

Boundaries:
- In-memory only: no persistence or cross-process fan-out.
- HTTP framing lives in ``routers/events.py`` via :func:`format_sse`.
"""

from __future__ import annotations

import contextlib
import json
import queue
import threading
from dataclasses import dataclass, field
from typing import Any

# Bounded per-subscriber buffer: slow tabs drop the oldest event rather than
# blocking publisher threads or growing memory without limit.
_DEFAULT_QUEUE_SIZE = 100


@dataclass
class Subscriber:
    """One active SSE listener with an optional course filter."""

    id: int
    course_id: str | None
    queue: queue.Queue[dict[str, Any]] = field(
        default_factory=lambda: queue.Queue(maxsize=_DEFAULT_QUEUE_SIZE)
    )


class EventBroker:
    """Fan-out broker delivering events to matching SSE subscribers.

    Args:
        queue_size: Maximum buffered events per subscriber (drop-oldest).
    """

    def __init__(self, *, queue_size: int = _DEFAULT_QUEUE_SIZE) -> None:
        self._queue_size = max(1, int(queue_size))
        self._lock = threading.Lock()
        self._next_id = 1
        self._subscribers: dict[int, Subscriber] = {}
        # Count dropped frames for diagnostics; not exposed on the wire.
        self.dropped_frames = 0

    def subscribe(self, course_id: str | None = None) -> Subscriber:
        """Register a subscriber (optionally filtered to one course).

        Args:
            course_id: Only receive events for this course (None receives all).

        Returns:
            The newly registered :class:`Subscriber` handle.
        """
        with self._lock:
            subscriber_id = self._next_id
            self._next_id += 1
            subscriber = Subscriber(
                id=subscriber_id,
                course_id=course_id,
                queue=queue.Queue(maxsize=self._queue_size),
            )
            self._subscribers[subscriber_id] = subscriber
            return subscriber

    def unsubscribe(self, subscriber_id: int) -> None:
        """Remove a subscriber; called from the SSE generator's finally block."""
        with self._lock:
            self._subscribers.pop(subscriber_id, None)

    def subscriber_count(self) -> int:
        """Current number of active subscribers (used by tests/diagnostics)."""
        with self._lock:
            return len(self._subscribers)

    def publish(
        self,
        event: str,
        data: dict[str, Any],
        *,
        course_id: str | None = None,
    ) -> int:
        """Publish one event to matching subscribers without blocking.

        Args:
            event: SSE event name (for example ``build.progress``).
            data: JSON-serializable payload.
            course_id: Owning course when the event is course-scoped; events
                without a course id are delivered to every subscriber.

        Returns:
            Number of subscribers that received the event.
        """
        message = {"event": event, "data": dict(data)}
        delivered = 0
        with self._lock:
            targets = list(self._subscribers.values())
        for subscriber in targets:
            if (
                course_id is not None
                and subscriber.course_id is not None
                and subscriber.course_id != course_id
            ):
                continue
            self._offer(subscriber.queue, message)
            delivered += 1
        return delivered

    def _offer(self, target: queue.Queue[dict[str, Any]], message: dict[str, Any]) -> None:
        """Enqueue with drop-oldest overflow so publishers never block."""
        try:
            target.put_nowait(message)
            return
        except queue.Full:
            self.dropped_frames += 1
        # Drop the oldest item once and retry; if another consumer drained it
        # concurrently the retry succeeds, otherwise drop again at worst.
        with contextlib.suppress(queue.Empty):
            target.get_nowait()
        with contextlib.suppress(queue.Full):
            target.put_nowait(message)


def format_sse(event: str, data: dict[str, Any]) -> str:
    """Render one SSE frame with single-line JSON data.

    Args:
        event: Event name.
        data: JSON-serializable payload.

    Returns:
        A complete ``event:``/``data:`` frame terminated by a blank line.
    """
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"event: {event}\ndata: {payload}\n\n"
