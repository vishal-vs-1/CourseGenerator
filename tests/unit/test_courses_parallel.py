"""Unit tests for bounded ordered parallel execution of build calls."""

from __future__ import annotations

import threading

import pytest

from course_generator.courses.parallel import run_ordered_parallel


def test_ordered_parallel_runs_concurrently_and_delivers_in_input_order() -> None:
    """A fast third task is buffered until the first two are applied."""
    release = [threading.Event() for _ in range(3)]
    started = [threading.Event() for _ in range(3)]
    finished = [threading.Event() for _ in range(3)]
    finish_order: list[int] = []
    committed: list[tuple[int, str]] = []
    errors: list[BaseException] = []
    lock = threading.Lock()

    def make_task(index: int):
        def run() -> str:
            started[index].set()
            assert release[index].wait(timeout=5)
            with lock:
                finish_order.append(index)
            finished[index].set()
            return f"item-{index}"

        return run

    def controller() -> None:
        try:
            assert all(event.wait(timeout=5) for event in started)
            for index in (2, 1, 0):
                release[index].set()
                assert finished[index].wait(timeout=5)
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        run_ordered_parallel(
            [make_task(index) for index in range(3)],
            max_workers=3,
            on_result=lambda index, result: committed.append((index, result)),
        )
    finally:
        thread.join(timeout=5)

    assert not errors
    assert finish_order == [2, 1, 0]
    assert committed == [(0, "item-0"), (1, "item-1"), (2, "item-2")]


def test_ordered_parallel_propagates_task_errors() -> None:
    """A worker failure reaches the caller after earlier results are delivered."""

    def fail() -> str:
        raise RuntimeError("upstream failed")

    committed: list[str] = []
    with pytest.raises(RuntimeError, match="upstream failed"):
        run_ordered_parallel(
            [fail],
            max_workers=1,
            on_result=lambda _index, result: committed.append(result),
        )
    assert committed == []


def test_unordered_parallel_delivers_each_result_as_soon_as_it_finishes() -> None:
    """preserve_order=False commits fast later tasks without waiting for earlier ones."""
    release = [threading.Event() for _ in range(3)]
    arrived = [threading.Event() for _ in range(3)]
    committed: list[tuple[int, str]] = []

    def make_task(index: int):
        def run() -> str:
            assert release[index].wait(timeout=5)
            return f"item-{index}"

        return run

    errors: list[BaseException] = []

    def controller() -> None:
        try:
            for index in (2, 1, 0):
                release[index].set()
                assert arrived[index].wait(timeout=5)
        except BaseException as exc:  # pragma: no cover - surfaced by assertion
            errors.append(exc)

    def on_result(index: int, result: str) -> None:
        committed.append((index, result))
        arrived[index].set()

    thread = threading.Thread(target=controller)
    thread.start()
    try:
        run_ordered_parallel(
            [make_task(index) for index in range(3)],
            max_workers=3,
            on_result=on_result,
            preserve_order=False,
        )
    finally:
        thread.join(timeout=5)

    assert not errors
    assert committed == [(2, "item-2"), (1, "item-1"), (0, "item-0")]
