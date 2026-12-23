"""Unit tests for the SSE event broker and frame formatter."""

from __future__ import annotations

import queue

from course_generator.web.events import EventBroker, format_sse


def test_broker_filters_by_course_and_unsubscribes_cleanly() -> None:
    """Course-scoped subscribers only receive their course plus global events."""
    broker = EventBroker()
    all_sub = broker.subscribe()
    course_a = broker.subscribe("c_a")
    course_b = broker.subscribe("c_b")
    assert broker.subscriber_count() == 3

    delivered = broker.publish("build.started", {"course_id": "c_a"}, course_id="c_a")
    assert delivered == 2
    assert all_sub.queue.get_nowait()["event"] == "build.started"
    assert course_a.queue.get_nowait()["data"] == {"course_id": "c_a"}
    assert course_b.queue.empty()

    broker.publish("job.updated", {"job_id": "j1"})
    assert all_sub.queue.get_nowait()["event"] == "job.updated"
    assert course_a.queue.get_nowait()["event"] == "job.updated"
    assert course_b.queue.get_nowait()["event"] == "job.updated"

    broker.unsubscribe(course_a.id)
    assert broker.subscriber_count() == 2
    broker.publish("build.finished", {"ok": True}, course_id="c_a")
    assert course_a.queue.empty()
    assert all_sub.queue.get_nowait()["event"] == "build.finished"
    assert course_b.queue.empty()


def test_broker_drops_oldest_event_when_subscriber_is_slow() -> None:
    """A full subscriber queue drops its oldest frame instead of blocking publishers."""
    broker = EventBroker(queue_size=2)
    sub = broker.subscribe()
    for index in range(3):
        broker.publish("build.progress", {"n": index})
    first = sub.queue.get_nowait()
    second = sub.queue.get_nowait()
    assert [first["data"]["n"], second["data"]["n"]] == [1, 2]
    assert broker.dropped_frames == 1
    assert isinstance(sub.queue, queue.Queue)


def test_format_sse_renders_single_frame() -> None:
    """Frames use event/data lines with compact JSON and a blank terminator."""
    frame = format_sse("build.progress", {"message": "Batch 1/2: notes", "percent": 42})
    assert frame == (
        'event: build.progress\ndata: {"message": "Batch 1/2: notes", "percent": 42}\n\n'
    )
