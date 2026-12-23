"""Background worker: claim one job, run one stage, persist the outcome.

The worker is deliberately small and synchronous; concurrency comes from running
several workers (or pools) around it. It never contains stage logic.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Collection
from typing import Any, Protocol

from ..domain.enums import JobState
from ..domain.errors import CourseGeneratorError, PermanentError, TransientError
from ..domain.models import Job
from ..storage.repositories import JobRepository

logger = logging.getLogger(__name__)


class Processor(Protocol):
    """One stage handler: consumes the job's current state, returns the next."""

    def process(self, job: Job) -> JobState: ...


class Worker:
    """Claims and advances jobs until the queue is empty or the loop is stopped."""

    def __init__(
        self,
        jobs: JobRepository,
        processor: Processor,
        states: Collection[JobState] | None = None,
        label: str = "worker",
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self._jobs = jobs
        self._processor = processor
        self._states = frozenset(states) if states else None
        self._label = label
        self._on_event = on_event

    def _emit(self, job: Job, outcome: str, **extra: Any) -> None:
        """Notify an optional observer (SSE broker) without risking the job."""
        if self._on_event is None:
            return
        payload: dict[str, Any] = {
            "job_id": job.id,
            "source_id": job.source_id,
            "from_state": job.state.value,
            "worker": self._label,
            "outcome": outcome,
            **extra,
        }
        try:
            self._on_event(payload)
        except Exception:  # observer failures must never break processing
            logger.debug("worker event observer failed for job %s", job.id, exc_info=True)

    def run_once(self) -> bool:
        """Process at most one job. Returns False when nothing was claimable.

        The claim's ``claimed_at`` token fences every write back: if the lease
        expires mid-stage and another worker reclaims the job, this worker's
        transition/failure updates match no rows. A heartbeat thread renews
        the lease while a long stage (ASR, OCR) runs, so legitimate long jobs
        are not stolen.
        """
        job = self._jobs.claim_next(self._states)
        if job is None:
            return False
        logger.info(
            "[%s] job %s claimed: source=%s state=%s retry=%d",
            self._label,
            job.id,
            job.source_id,
            job.state.value,
            job.retry_count,
        )
        started = time.monotonic()
        # The heartbeat rotates the claim token on renewal; the holder is the
        # single source every later write must present.
        token_holder: list[str | None] = [job.claimed_at]
        stop_heartbeat = threading.Event()
        heartbeat = threading.Thread(
            target=self._heartbeat,
            args=(job.id, token_holder, stop_heartbeat),
            name=f"heartbeat-{job.id}",
            daemon=True,
        )
        heartbeat.start()
        next_state: JobState | None = None
        try:
            next_state = self._processor.process(job)
        except TransientError as exc:
            # Network/429/5xx: retry the same stage after a backoff.
            logger.warning(
                "job %s stage %s failed (transient, will retry): %s",
                job.id,
                job.state.value,
                exc,
            )
            self._jobs.record_failure(job.id, str(exc), claimed_at=token_holder[0])
            self._emit(job, "transient_error", error=str(exc))
        except PermanentError as exc:
            # Unavailable media/corrupt file: retrying cannot help.
            logger.warning(
                "job %s stage %s failed (permanent, parking dead): %s",
                job.id,
                job.state.value,
                exc,
            )
            self._jobs.kill(job.id, str(exc), claimed_at=token_holder[0])
            self._emit(job, "permanent_error", error=str(exc))
        except CourseGeneratorError as exc:
            # Validation/config errors are retryable with feedback in later stages.
            logger.warning(
                "job %s stage %s failed (domain error, will retry): %s",
                job.id,
                job.state.value,
                exc,
            )
            self._jobs.record_failure(job.id, str(exc), claimed_at=token_holder[0])
            self._emit(job, "domain_error", error=str(exc))
        except Exception as exc:  # last resort: never leave a job claimed forever
            logger.exception("unexpected processor failure for job %s", job.id)
            self._jobs.record_failure(
                job.id, f"unexpected error: {exc}", claimed_at=token_holder[0]
            )
            self._emit(job, "unexpected_error", error=str(exc))
        else:
            if not self._jobs.transition(job.id, job.state, next_state, claimed_at=token_holder[0]):
                # Another worker moved the job; drop this claim instead of looping.
                logger.warning("job %s changed state during processing", job.id)
                self._emit(job, "lost_claim")
            else:
                self._emit(
                    job,
                    "advanced",
                    next_state=next_state.value if next_state is not None else None,
                )
                logger.info(
                    "job %s advanced %s -> %s in %.1fs",
                    job.id,
                    job.state.value,
                    next_state.value,
                    time.monotonic() - started,
                )
        finally:
            stop_heartbeat.set()
            heartbeat.join(timeout=2)
        return True

    def _heartbeat(
        self, job_id: str, token_holder: list[str | None], stop: threading.Event
    ) -> None:
        """Renew the claim lease until told to stop (or the claim is lost)."""
        if token_holder[0] is None:
            return
        lease = getattr(self._jobs, "lease_seconds", 3600)
        interval = min(60.0, max(1.0, lease / 6))
        while not stop.wait(interval):
            try:
                new_token = self._jobs.renew_claim(job_id, token_holder[0] or "")
            except Exception:  # heartbeat must never kill the worker thread
                logger.exception("heartbeat renewal failed for job %s", job_id)
                return
            if new_token is None:
                logger.warning("job %s claim lost during processing", job_id)
                return
            token_holder[0] = new_token

    def run_forever(
        self,
        stop: threading.Event,
        poll_interval: float = 0.5,
        idle_exit_after: float | None = None,
    ) -> None:
        """Poll the queue until ``stop`` is set (or the queue stays drained).

        Unexpected exceptions are logged at this thread boundary and turned into
        a recorded failure so one bad job cannot kill the worker. With
        ``idle_exit_after``, an idle worker exits after that many seconds
        without work — the download-pool supervisor respawns threads on demand
        when new downloads queue up, so threads die off when drained.

        Args:
            stop: Set to request shutdown (checked between jobs).
            poll_interval: Idle sleep between empty-queue polls, in seconds.
            idle_exit_after: Seconds without claimable work before this
                thread exits; None means run until ``stop``.
        """
        idle_since: float | None = None
        while not stop.is_set():
            try:
                worked = self.run_once()
            except Exception:  # thread boundary: one bad job must not kill the worker
                logger.exception("worker iteration failed")
                worked = False
            if worked:
                idle_since = None
                continue
            if idle_exit_after is not None:
                now = time.monotonic()
                if idle_since is None:
                    idle_since = now
                elif now - idle_since >= idle_exit_after:
                    logger.info(
                        "[%s] worker drained (idle %.0fs); exiting for respawn on demand",
                        self._label,
                        now - idle_since,
                    )
                    return
            stop.wait(poll_interval)
