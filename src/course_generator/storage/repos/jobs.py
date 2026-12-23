"""Source job queue, leasing, retry scheduling, and status counts."""

from __future__ import annotations

import random
import sqlite3
from collections.abc import Collection
from datetime import UTC, datetime, timedelta
from typing import Any

from ...domain.enums import JobState
from ...domain.models import Job, Source
from ..db import Database
from .common import new_id, utcnow
from .sources import SourceRepository

# After this many failures a job is parked as dead instead of retried forever.
MAX_RETRIES = 3
# Rate-limit failures (429 / bot-check) get a far larger budget: YouTube
# throttling can last tens of minutes, and dying at retry 3 (~7 min of
# backoff) parked healthy jobs mid-cooldown during the 80-video rerun.
MAX_RATE_LIMIT_RETRIES = 12


class JobRepository:
    """Queue, claim, advance, retry, and inspect source jobs.

    Claims are fenced by the ``claimed_at`` value written at claim time: a
    worker whose lease expired (and whose job was reclaimed) holds a stale
    token, and its transition/failure writes match no rows instead of
    clobbering the live claim's scheduling.
    """

    def __init__(self, db: Database, lease_seconds: int = 3600) -> None:
        self._db = db
        self.lease_seconds = lease_seconds

    def enqueue(self, source_id: str) -> str:
        """Create a pending job for a source, or return the active job's id.

        The check and insert run in one transaction, so concurrent submissions
        cannot create duplicate jobs for one source.

        Args:
            source_id: Source to queue.

        Returns:
            The new (or already-active) job id.
        """
        now = utcnow()
        with self._db.transaction() as conn:
            existing = conn.execute(
                "SELECT id FROM jobs WHERE source_id = ? AND state NOT IN (?, ?)"
                " ORDER BY created_at DESC LIMIT 1",
                (source_id, JobState.TOPICS_DONE.value, JobState.DEAD.value),
            ).fetchone()
            if existing is not None:
                return str(existing["id"])
            job_id = new_id("job")
            conn.execute(
                "INSERT INTO jobs (id, source_id, state, retry_count, updated_at, created_at)"
                " VALUES (?, ?, ?, 0, ?, ?)",
                (job_id, source_id, JobState.PENDING.value, now, now),
            )
            return job_id

    def enqueue_ocr(self, source_id: str) -> str:
        """Queue a deferred visual (OCR) pass for a completed source.

        Like :meth:`enqueue`, but the new job starts at ``ocr_pending`` so
        only the visual stage runs. Returns the active job's id when a
        non-terminal job already exists (no duplicate passes).
        """
        now = utcnow()
        with self._db.transaction() as conn:
            existing = conn.execute(
                "SELECT id FROM jobs WHERE source_id = ? AND state NOT IN (?, ?)"
                " ORDER BY created_at DESC LIMIT 1",
                (source_id, JobState.TOPICS_DONE.value, JobState.DEAD.value),
            ).fetchone()
            if existing is not None:
                return str(existing["id"])
            job_id = new_id("job")
            conn.execute(
                "INSERT INTO jobs (id, source_id, state, retry_count, updated_at, created_at)"
                " VALUES (?, ?, ?, 0, ?, ?)",
                (job_id, source_id, JobState.OCR_PENDING.value, now, now),
            )
            return job_id

    def claim_next(self, states: Collection[JobState] | None = None) -> Job | None:
        """Atomically claim the oldest runnable job, or return None.

        A job is runnable when it is unfinished, its backoff has elapsed, and
        it is not currently leased by another worker. The lease lets a crashed
        worker's job be recovered on a later pass; live workers renew it via
        :meth:`renew_claim` while a long stage runs.

        Args:
            states: Restrict claiming to these states (pool separation:
                download workers claim ``pending``, ML workers claim the
                rest). None means any unfinished state.

        Returns:
            The claimed job (its ``claimed_at`` is the fencing token), or
            None when nothing is runnable.
        """
        if states is not None and not states:
            return None
        now = utcnow()
        lease_cutoff = (datetime.now(UTC) - timedelta(seconds=self.lease_seconds)).isoformat(
            timespec="microseconds"
        )
        if states is None:
            state_filter = "state NOT IN (?, ?)"
            state_params: tuple[str, ...] = (JobState.TOPICS_DONE.value, JobState.DEAD.value)
        else:
            values = sorted(state.value for state in states)
            state_filter = f"state IN ({','.join('?' for _ in values)})"
            state_params = tuple(values)
        with self._db.transaction() as conn:
            row = conn.execute(
                "UPDATE jobs SET claimed_at = ?, updated_at = ?"
                " WHERE id = ("
                "  SELECT id FROM jobs"
                f"  WHERE {state_filter}"
                "    AND (next_attempt_at IS NULL OR next_attempt_at <= ?)"
                "    AND (claimed_at IS NULL OR claimed_at <= ?)"
                "  ORDER BY created_at, id LIMIT 1)"
                " RETURNING *",
                (now, now, *state_params, now, lease_cutoff),
            ).fetchone()
        return self._job_from_row(row) if row else None

    def release_all_claims(self) -> int:
        """Clear every outstanding claim; returns how many were released.

        Called once at process startup: any claims present then belong to a
        previous (now dead) process — this app runs as a single instance —
        so releasing them lets the new workers resume immediately instead of
        waiting out the lease.
        """
        cursor = self._db.execute(
            "UPDATE jobs SET claimed_at = NULL, updated_at = ?"
            " WHERE state NOT IN (?, ?) AND claimed_at IS NOT NULL",
            (utcnow(), JobState.TOPICS_DONE.value, JobState.DEAD.value),
        )
        return cursor.rowcount if cursor.rowcount and cursor.rowcount > 0 else 0

    def renew_claim(self, job_id: str, claimed_at: str) -> str | None:
        """Extend the lease; returns the new claim token, or None if lost.

        The token rotates on every renewal (``claimed_at`` is the timestamp),
        so callers must always present the most recently returned value.

        Args:
            job_id: Job whose claim is being renewed.
            claimed_at: Current fencing token.

        Returns:
            The new token, or None when the claim was lost/reclaimed.
        """
        new_token = utcnow()
        cursor = self._db.execute(
            "UPDATE jobs SET claimed_at = ?, updated_at = ? WHERE id = ? AND claimed_at = ?",
            (new_token, new_token, job_id, claimed_at),
        )
        return new_token if cursor.rowcount == 1 else None

    def transition(
        self,
        job_id: str,
        expected: JobState,
        next_state: JobState,
        claimed_at: str | None = None,
    ) -> bool:
        """Move a job forward only if it is still in the expected state.

        Progress resets the retry budget and backoff: failures are per-stage,
        so three transient failures in three different stages must not park a
        job that kept making progress. When ``claimed_at`` is given (the
        worker always passes it), the claim token must also still match.

        Args:
            job_id: Job to advance.
            expected: State the job must still be in.
            next_state: State to move to.
            claimed_at: Fencing token from the claim, when known.

        Returns:
            True when exactly one row was updated.
        """
        now = utcnow()
        if claimed_at is None:
            cursor = self._db.execute(
                "UPDATE jobs SET state = ?, claimed_at = NULL, retry_count = 0,"
                " next_attempt_at = NULL, error = NULL, updated_at = ?"
                " WHERE id = ? AND state = ?",
                (next_state.value, now, job_id, expected.value),
            )
        else:
            cursor = self._db.execute(
                "UPDATE jobs SET state = ?, claimed_at = NULL, retry_count = 0,"
                " next_attempt_at = NULL, error = NULL, updated_at = ?"
                " WHERE id = ? AND state = ? AND claimed_at = ?",
                (next_state.value, now, job_id, expected.value, claimed_at),
            )
        return cursor.rowcount == 1

    def record_failure(self, job_id: str, error: str, claimed_at: str | None = None) -> None:
        """Increment retries and schedule a backoff, or park the job as dead.

        The read-modify-write runs in one transaction (concurrent failures
        cannot lose increments), and the first failure waits ~5 s: the delay
        exponent uses the count *before* this failure. Rate-limit failures
        (429) back off far longer (60 s base, capped at 10 min): retrying a
        throttled yt-dlp call after 5-20 s just burns the budget while the
        cooldown is still running.

        Args:
            job_id: Job that failed.
            error: Human-readable failure description to record.
            claimed_at: Fencing token; a stale token silently no-ops.

        Raises:
            LookupError: No such job.
        """
        now = utcnow()
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT retry_count, claimed_at FROM jobs WHERE id = ?", (job_id,)
            ).fetchone()
            if row is None:
                raise LookupError(f"job not found: {job_id}")
            if claimed_at is not None and row["claimed_at"] != claimed_at:
                return  # stale claim: a live worker owns this job now
            retry_count = int(row["retry_count"]) + 1
            guard = " AND claimed_at = ?" if claimed_at is not None else ""
            params: tuple[Any, ...] = (job_id, claimed_at) if claimed_at is not None else (job_id,)
            lowered_error = error.lower()
            rate_limited = (
                "429" in error
                or "too many requests" in lowered_error
                or "sign in to confirm" in lowered_error
                or "not a bot" in lowered_error
            )
            # Rate-limit failures must not die on the normal 3-retry budget:
            # their long backoff means retry 3 can still be inside YouTube's
            # cooldown window.
            effective_max = MAX_RATE_LIMIT_RETRIES if rate_limited else MAX_RETRIES
            if retry_count >= effective_max:
                conn.execute(
                    "UPDATE jobs SET state = ?, retry_count = ?, error = ?,"
                    f" claimed_at = NULL, updated_at = ? WHERE id = ?{guard}",
                    (JobState.DEAD.value, retry_count, error, now, *params),
                )
                return
            base_s, cap_s = (60.0, 600.0) if rate_limited else (5.0, 300.0)
            delay = min(cap_s, base_s * 2 ** (retry_count - 1)) * random.uniform(0.8, 1.2)
            next_attempt = (datetime.now(UTC) + timedelta(seconds=delay)).isoformat(
                timespec="microseconds"
            )
            conn.execute(
                "UPDATE jobs SET retry_count = ?, error = ?, next_attempt_at = ?,"
                f" claimed_at = NULL, updated_at = ? WHERE id = ?{guard}",
                (retry_count, error, next_attempt, now, *params),
            )

    def kill(self, job_id: str, error: str, claimed_at: str | None = None) -> None:
        """Park a job permanently (unavailable video, corrupt file)."""
        now = utcnow()
        if claimed_at is None:
            self._db.execute(
                "UPDATE jobs SET state = ?, error = ?, claimed_at = NULL, updated_at = ?"
                " WHERE id = ?",
                (JobState.DEAD.value, error, now, job_id),
            )
        else:
            self._db.execute(
                "UPDATE jobs SET state = ?, error = ?, claimed_at = NULL, updated_at = ?"
                " WHERE id = ? AND claimed_at = ?",
                (JobState.DEAD.value, error, now, job_id, claimed_at),
            )

    def list_for_course(self, course_id: str) -> list[tuple[Source, Job | None]]:
        """Every source of a course paired with its most recent job."""
        rows = self._db.query(
            "SELECT s.*,"
            "  j.id AS job_id, j.state AS job_state,"
            "  j.retry_count AS job_retry, j.error AS job_error,"
            "  j.claimed_at AS job_claimed_at, j.next_attempt_at AS job_next_attempt"
            " FROM sources s"
            " LEFT JOIN jobs j ON j.source_id = s.id AND j.id = ("
            "   SELECT id FROM jobs WHERE source_id = s.id ORDER BY created_at DESC LIMIT 1)"
            " WHERE s.course_id = ?"
            " ORDER BY s.created_at",
            (course_id,),
        )
        result: list[tuple[Source, Job | None]] = []
        for row in rows:
            source = SourceRepository._source_from_row(row)
            job = None
            if row["job_id"] is not None:
                job = Job(
                    id=row["job_id"],
                    source_id=source.id,
                    state=JobState(row["job_state"]),
                    retry_count=int(row["job_retry"]),
                    error=row["job_error"],
                    claimed_at=row["job_claimed_at"],
                    next_attempt_at=row["job_next_attempt"],
                )
            result.append((source, job))
        return result

    def latest_for_source(self, source_id: str) -> Job | None:
        """Most recent job for a source, used to avoid duplicate enqueues."""
        row = self._db.query_one(
            "SELECT * FROM jobs WHERE source_id = ? ORDER BY created_at DESC LIMIT 1",
            (source_id,),
        )
        return self._job_from_row(row) if row else None

    def count_by_state(self, state: JobState) -> int:
        """How many jobs sit in one state (pool supervisor sizing)."""
        row = self._db.query_one("SELECT COUNT(*) AS n FROM jobs WHERE state = ?", (state.value,))
        return int(row["n"]) if row else 0

    def counts(self) -> dict[str, int]:
        """Number of jobs per state, for the status dashboard."""
        rows = self._db.query("SELECT state, COUNT(*) AS n FROM jobs GROUP BY state")
        return {row["state"]: int(row["n"]) for row in rows}

    @staticmethod
    def _job_from_row(row: sqlite3.Row) -> Job:
        return Job(
            id=row["id"],
            source_id=row["source_id"],
            state=JobState(row["state"]),
            retry_count=int(row["retry_count"]),
            error=row["error"],
            claimed_at=row["claimed_at"],
            next_attempt_at=row["next_attempt_at"],
        )
