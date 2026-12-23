"""Integration tests for the worker and the PDF processor with a fake reader."""

from pathlib import Path

import pytest

from course_generator.domain.enums import JobState, SourceKind
from course_generator.domain.errors import PermanentError, TransientError
from course_generator.domain.models import Job
from course_generator.pipeline.pdf_processing import PdfProcessor
from course_generator.pipeline.worker import Worker
from course_generator.sources.pdf import PdfPage
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    SegmentRepository,
    SourceRepository,
)


class FakeReader:
    """Stands in for PyMuPDF so the default suite never touches a real PDF."""

    def __init__(self, pages: list[PdfPage]) -> None:
        self._pages = pages

    def read_pages(self, path: Path) -> list[PdfPage]:
        return self._pages


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def make_source(db: Database) -> tuple[SourceRepository, str]:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.PDF, "Book", "book.pdf")
    return sources, source.id


def test_pdf_processor_walks_all_stages(tmp_path: Path, db: Database) -> None:
    sources, source_id = make_source(db)
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source_id)
    (tmp_path / source_id).mkdir()
    (tmp_path / source_id / "book.pdf").write_bytes(b"%PDF-1.4 fake")
    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=FakeReader(pages=[PdfPage(1, "hello page one"), PdfPage(2, "page two")]),
        data_dir=tmp_path,
    )
    worker = Worker(jobs, processor)

    for _ in range(5):
        assert worker.run_once()
    assert not worker.run_once()  # queue is drained

    row = db.query_one("SELECT state FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.TOPICS_DONE.value
    assert SegmentRepository(db).count(source_id) == 2
    # Topics are model-decided at build time; ingestion never invents them.
    assert db.query_one("SELECT COUNT(*) AS n FROM topics")["n"] == 0


def test_missing_pdf_file_is_permanent(tmp_path: Path, db: Database) -> None:
    sources, source_id = make_source(db)
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source_id)
    processor = PdfProcessor(
        sources=sources,
        segments=SegmentRepository(db),
        reader=FakeReader([]),
        data_dir=tmp_path,
    )

    assert Worker(jobs, processor).run_once()

    row = db.query_one("SELECT state, error FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.DEAD.value
    assert "missing" in row["error"]


class FailingProcessor:
    """Raises a configured error so the worker's retry/kill paths are testable."""

    def __init__(self, error: Exception) -> None:
        self._error = error

    def process(self, job: Job) -> JobState:
        raise self._error


def test_worker_exits_when_idle_drained(db: Database) -> None:
    """Download-pool threads die off once the queue is drained."""
    import threading
    import time

    jobs = JobRepository(db)  # nothing enqueued: queue already drained
    worker = Worker(jobs, FailingProcessor(TransientError("unused")))

    started = time.monotonic()
    worker.run_forever(threading.Event(), poll_interval=0.05, idle_exit_after=0.3)

    assert time.monotonic() - started < 5


def test_transient_failure_is_retried(db: Database) -> None:
    _, source_id = make_source(db)
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source_id)

    assert Worker(jobs, FailingProcessor(TransientError("network"))).run_once()

    row = db.query_one(
        "SELECT state, retry_count, next_attempt_at FROM jobs WHERE id = ?", (job_id,)
    )
    assert row["state"] == JobState.PENDING.value
    assert row["retry_count"] == 1
    assert row["next_attempt_at"] is not None


def test_permanent_failure_kills_job(db: Database) -> None:
    _, source_id = make_source(db)
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source_id)

    assert Worker(jobs, FailingProcessor(PermanentError("corrupt"))).run_once()

    row = db.query_one("SELECT state, error FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.DEAD.value
    assert row["error"] == "corrupt"


def test_unexpected_failure_is_recorded_not_stuck_claimed(db: Database) -> None:
    """A non-domain exception (e.g. a Whisper native error) must still
    release the claim via a recorded failure instead of hanging for an hour."""
    _, source_id = make_source(db)
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source_id)

    assert Worker(jobs, FailingProcessor(RuntimeError("cublas missing"))).run_once()

    row = db.query_one(
        "SELECT state, retry_count, next_attempt_at FROM jobs WHERE id = ?", (job_id,)
    )
    assert row["state"] == JobState.PENDING.value
    assert row["retry_count"] == 1
    assert row["next_attempt_at"] is not None  # backoff scheduled, claim released


def test_worker_publishes_state_events_to_observer(db: Database) -> None:
    """The optional on_event callback observes both advanced and failed stages."""
    _, source_id = make_source(db)
    jobs = JobRepository(db)
    jobs.enqueue(source_id)
    events: list[dict[str, object]] = []
    worker = Worker(
        jobs,
        FailingProcessor(PermanentError("corrupt")),
        on_event=lambda payload: events.append(dict(payload)),
    )
    assert worker.run_once()
    assert events and events[0]["outcome"] == "permanent_error"
    assert events[0]["source_id"] == source_id
    assert events[0]["error"] == "corrupt"
