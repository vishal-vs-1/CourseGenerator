"""Bounded, order-preserving parallel execution for blocking build calls.

Topic extraction, notes, and quiz calls are synchronous HTTP requests through
``LLMPort``. Worker threads are sufficient because network waits release the
GIL; this module caps in-flight requests and delivers results in submission
order so database writes, progress updates, and fallback decisions stay
deterministic even when a later chunk finishes first.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor

# Cap for concurrent HTTP-bound build calls in one stage. Higher values mostly
# add provider rate-limit pressure rather than throughput.
MAX_PARALLEL_HTTP_CALLS = 50


def run_ordered_parallel[T](
    tasks: Sequence[Callable[[], T]],
    *,
    max_workers: int,
    on_result: Callable[[int, T], None],
) -> None:
    """Run blocking tasks concurrently and commit results in input order.

    Workers may finish out of order, but ``on_result`` receives each result
    only after every earlier task has been delivered. A result from a fast
    later chunk is buffered in its future until the earlier chunks are done.

    Args:
        tasks: Zero-argument callables executed by worker threads.
        max_workers: Maximum concurrent workers; clamped to the task count.
        on_result: Called on the caller's thread with ``(index, result)`` in
            ascending index order. Exceptions propagate and cancel pending
            tasks.

    Raises:
        Exception: Any exception raised by a task or by ``on_result``.
    """
    if not tasks:
        return
    workers = max(1, min(max_workers, len(tasks)))
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cg-build")
    futures: list[Future[T]] = []
    try:
        futures = [pool.submit(task) for task in tasks]
        for index, future in enumerate(futures):
            on_result(index, future.result())
    except BaseException:
        for future in futures:
            future.cancel()
        pool.shutdown(wait=False, cancel_futures=True)
        raise
    else:
        pool.shutdown(wait=True)
