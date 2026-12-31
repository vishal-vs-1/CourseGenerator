"""Bounded, order-preserving parallel execution for blocking build calls.

Topic extraction, notes, and quiz calls are synchronous HTTP requests through
``LLMPort``. Worker threads are sufficient because network waits release the
GIL; this module caps in-flight requests and delivers results in submission
order so database writes, progress updates, and fallback decisions stay
deterministic even when a later chunk finishes first.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait

# Cap for concurrent HTTP-bound build calls in one stage. Higher values mostly
# add provider rate-limit pressure rather than throughput.
MAX_PARALLEL_HTTP_CALLS = 50


def run_ordered_parallel[T](
    tasks: Sequence[Callable[[], T]],
    *,
    max_workers: int,
    on_result: Callable[[int, T], None],
    preserve_order: bool = True,
) -> None:
    """Run blocking tasks concurrently and deliver results on the caller's thread.

    Workers may finish out of order. With ``preserve_order=True`` (default)
    ``on_result`` receives each result only after every earlier task has been
    delivered, so a fast later chunk is buffered until earlier chunks are done.
    With ``preserve_order=False`` each result is delivered as soon as it
    finishes (still on the caller's thread, so persistence stays single-
    threaded) ? used for independent per-topic writes where waiting behind a
    slow earlier topic would stall progress and writes.

    Args:
        tasks: Zero-argument callables executed by worker threads.
        max_workers: Maximum concurrent workers; clamped to the task count.
        on_result: Called on the caller's thread with ``(index, result)``.
            Exceptions propagate and cancel pending tasks.
        preserve_order: True delivers results in ascending task index order;
            False delivers each result as its task completes.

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
        if preserve_order:
            for index, future in enumerate(futures):
                on_result(index, future.result())
        else:
            index_of = {future: index for index, future in enumerate(futures)}
            pending: set[Future[T]] = set(futures)
            while pending:
                done, pending = wait(pending, return_when=FIRST_COMPLETED)
                # If several finish together, deliver in task order for stability.
                for future in sorted(done, key=lambda item: index_of[item]):
                    on_result(index_of[future], future.result())
    except BaseException:
        for future in futures:
            future.cancel()
        pool.shutdown(wait=False, cancel_futures=True)
        raise
    else:
        pool.shutdown(wait=True)
