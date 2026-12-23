"""Unit tests for isolated CourseBuilder run contexts and sibling cancellation."""

from __future__ import annotations

import threading
import time
import types
from typing import Any

import pytest

from course_generator.courses.build import CourseBuilder
from course_generator.domain.errors import BuildCancelled


class _FakeTopics:
    """Minimal topic repository stub for regenerate/context tests."""

    def course_topics(self, course_id: str) -> list[Any]:
        return []


def test_parallel_notes_quiz_cancels_sibling_on_first_failure() -> None:
    """When notes fail, quiz stops at its next checkpoint instead of all chunks."""
    builder = CourseBuilder(
        _FakeTopics(),  # type: ignore[arg-type]
        object(),  # type: ignore[arg-type]
        object(),  # type: ignore[arg-type]
        llm=object(),  # type: ignore[arg-type]
    )
    ticks: list[int] = []
    sibling_cancelled = threading.Event()
    quiz_started = threading.Event()

    def failing_notes(self: CourseBuilder, course_id: str, touched: set[str]) -> int:
        # Let the sibling actually start so cancellation is exercised mid-loop.
        quiz_started.wait(timeout=3)
        raise RuntimeError("notes exploded")

    def slow_quiz(self: CourseBuilder, course_id: str, touched: set[str]) -> int:
        quiz_started.set()
        for tick in range(40):
            time.sleep(0.01)
            try:
                self._check_cancelled()
            except BuildCancelled:
                sibling_cancelled.set()
                raise
            ticks.append(tick)
        return 0

    builder._generate_notes = types.MethodType(failing_notes, builder)  # type: ignore[method-assign]
    builder._generate_quiz = types.MethodType(slow_quiz, builder)  # type: ignore[method-assign]

    with pytest.raises(RuntimeError, match="notes exploded"):
        builder.regenerate("c_test")

    assert sibling_cancelled.is_set()
    assert len(ticks) < 40


def test_concurrent_run_scopes_keep_progress_callbacks_isolated() -> None:
    """Two concurrent runs on one builder never clobber each other's progress."""
    builder = CourseBuilder(
        _FakeTopics(),  # type: ignore[arg-type]
        object(),  # type: ignore[arg-type]
        object(),  # type: ignore[arg-type]
        llm=object(),  # type: ignore[arg-type]
    )
    events_a: list[str] = []
    events_b: list[str] = []
    barrier = threading.Barrier(2)

    def run(progress: Any, label: str) -> None:
        with builder._run_scope(progress, None):
            barrier.wait(timeout=2)
            builder._emit("notes", 1, 1, label)

    thread_a = threading.Thread(target=run, args=(lambda *args: events_a.append(args[3]), "a"))
    thread_b = threading.Thread(target=run, args=(lambda *args: events_b.append(args[3]), "b"))
    thread_a.start()
    thread_b.start()
    thread_a.join(timeout=3)
    thread_b.join(timeout=3)

    assert events_a == ["a"]
    assert events_b == ["b"]
