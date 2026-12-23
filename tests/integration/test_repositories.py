"""Integration tests for SQLite repositories against a real temporary database."""

from pathlib import Path

import pytest

from course_generator.domain.enums import JobState, SourceKind
from course_generator.storage.db import Database
from course_generator.storage.repositories import (
    CourseRepository,
    JobRepository,
    SourceRepository,
)


@pytest.fixture()
def db(tmp_path: Path) -> Database:
    """A migrated database in a temp directory, closed after each test."""
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


def test_course_create_get_and_list(db: Database) -> None:
    courses = CourseRepository(db)

    first = courses.create("  Rust  ")
    second = courses.create("Compression")

    assert first.title == "Rust"  # trimmed
    assert courses.get(first.id) == first
    assert courses.list() == [second, first]  # newest first


def test_course_title_is_required(db: Database) -> None:
    courses = CourseRepository(db)

    with pytest.raises(ValueError, match="must not be empty"):
        courses.create("   ")


def test_get_missing_course_raises_lookup_error(db: Database) -> None:
    with pytest.raises(LookupError):
        CourseRepository(db).get("c_missing")


def test_course_visual_flag_round_trips(db: Database) -> None:
    courses = CourseRepository(db)
    course = courses.create("Rust", visual_enabled=True)

    assert courses.get(course.id).visual_enabled is True
    assert courses.set_visual_enabled(course.id, False).visual_enabled is False
    assert courses.get(course.id).visual_enabled is False
    assert courses.list()[0].visual_enabled is False


def test_source_add_is_idempotent_per_course(db: Database) -> None:
    courses = CourseRepository(db)
    sources = SourceRepository(db)
    course = courses.create("Rust")

    first = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Ownership", "https://youtu.be/abc")
    again = sources.add(
        course.id, SourceKind.YOUTUBE_VIDEO, "Ownership (retitled)", "https://youtu.be/abc"
    )

    assert again.id == first.id  # UNIQUE (course_id, kind, location)
    assert sources.list(course.id) == [first]


def test_source_artifacts_round_trip(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    source = sources.add(course.id, SourceKind.PDF, "Book", "C:/books/rust.pdf")

    assert sources.artifact(source.id, "pdf") is None

    sources.add_artifact(source.id, "pdf", "data/src_1/book.pdf", "abc123")

    assert sources.artifact(source.id, "pdf") == "data/src_1/book.pdf"


def test_job_claim_and_transition(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    job = jobs.claim_next()

    assert job is not None
    assert job.state is JobState.PENDING
    # A freshly claimed job is leased and cannot be claimed twice.
    assert jobs.claim_next() is None
    assert jobs.transition(job.id, JobState.PENDING, JobState.INGESTED)
    # The expected-state guard prevents double transitions.
    assert not jobs.transition(job.id, JobState.PENDING, JobState.EXTRACTED)
    # The worker loop claims the same job again to run its next stage.
    next_job = jobs.claim_next()
    assert next_job is not None
    assert next_job.state is JobState.INGESTED


def test_job_failure_backs_off_then_dies(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    jobs.record_failure(job_id, "boom")
    row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    assert row["retry_count"] == 1
    assert row["state"] == JobState.PENDING.value
    assert row["next_attempt_at"] is not None

    jobs.record_failure(job_id, "boom again")
    jobs.record_failure(job_id, "boom forever")
    row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    assert row["retry_count"] == 3
    assert row["state"] == JobState.DEAD.value


def test_enqueue_is_idempotent_for_active_jobs(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)

    first = jobs.enqueue(source.id)
    assert jobs.enqueue(source.id) == first
    assert db.query_one("SELECT COUNT(*) AS n FROM jobs")["n"] == 1


def test_stale_claim_token_cannot_transition_or_fail(db: Database) -> None:
    """Fencing: after a lease takeover, the stale worker's writes are no-ops."""
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db, lease_seconds=60)
    jobs.enqueue(source.id)

    stale = jobs.claim_next()
    assert stale is not None and stale.claimed_at is not None
    # Expire the lease by backdating, then reclaim with a second worker.
    db.execute("UPDATE jobs SET claimed_at = '2000-01-01T00:00:00+00:00' WHERE id = ?", (stale.id,))
    live = jobs.claim_next()
    assert live is not None and live.id == stale.id and live.claimed_at != stale.claimed_at

    assert not jobs.transition(
        stale.id, JobState.PENDING, JobState.INGESTED, claimed_at=stale.claimed_at
    )
    jobs.record_failure(stale.id, "late failure", claimed_at=stale.claimed_at)
    row = db.query_one("SELECT state, retry_count FROM jobs WHERE id = ?", (stale.id,))
    assert row["state"] == JobState.PENDING.value
    assert row["retry_count"] == 0  # the live claim was not clobbered

    assert jobs.transition(live.id, JobState.PENDING, JobState.INGESTED, claimed_at=live.claimed_at)


def test_claim_next_filters_by_states(db: Database) -> None:
    """Pool separation: download workers claim pending only, ML workers the rest."""
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)

    assert jobs.count_by_state(JobState.PENDING) == 1
    assert jobs.claim_next({JobState.INGESTED}) is None  # nothing in that state yet
    claimed = jobs.claim_next({JobState.PENDING})
    assert claimed is not None and claimed.state is JobState.PENDING
    assert jobs.count_by_state(JobState.TOPICS_DONE) == 0


def test_release_all_claims_on_startup(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    jobs.enqueue(source.id)
    claimed = jobs.claim_next()
    assert claimed is not None and claimed.claimed_at is not None

    assert jobs.release_all_claims() == 1
    reclaimed = jobs.claim_next()
    assert reclaimed is not None and reclaimed.id == claimed.id


def test_transition_resets_retry_budget(db: Database) -> None:
    """Progress resets retries: failures are per-stage, not cumulative."""
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    jobs.record_failure(job_id, "boom")
    jobs.record_failure(job_id, "boom again")
    db.execute("UPDATE jobs SET next_attempt_at = NULL WHERE id = ?", (job_id,))
    job = jobs.claim_next()
    assert job is not None

    assert jobs.transition(job.id, job.state, JobState.INGESTED, claimed_at=job.claimed_at)
    row = db.query_one("SELECT retry_count, next_attempt_at FROM jobs WHERE id = ?", (job_id,))
    assert row["retry_count"] == 0
    assert row["next_attempt_at"] is None


def test_rate_limit_failure_backs_off_far_longer(db: Database) -> None:
    """429s need minutes of cooldown; 5s retries just exhaust the budget."""
    from datetime import UTC, datetime

    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    jobs.record_failure(job_id, "ERROR: [youtube] x: Sign in to confirm you're not a bot")

    row = db.query_one("SELECT next_attempt_at FROM jobs WHERE id = ?", (job_id,))
    wait_s = (datetime.fromisoformat(row["next_attempt_at"]) - datetime.now(UTC)).total_seconds()
    assert wait_s >= 40  # 60s base x jitter(0.8) = 48s minimum


def test_rate_limit_failures_outlive_normal_retry_budget(db: Database) -> None:
    """429s park only after 12 tries, not at the normal budget of 3.

    Regression: during the 80-video rerun, subtitle 429s exhausted 3 retries
    (~7 min of backoff) while YouTube was still throttling, parking healthy
    jobs as dead.
    """
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    for _ in range(3):
        jobs.record_failure(job_id, "HTTP Error 429: Too Many Requests")
    row = db.query_one("SELECT state FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.PENDING.value  # normal budget spent, still alive

    for _ in range(9):
        jobs.record_failure(job_id, "HTTP Error 429: Too Many Requests")
    row = db.query_one("SELECT state, retry_count FROM jobs WHERE id = ?", (job_id,))
    assert row["retry_count"] == 12
    assert row["state"] == JobState.DEAD.value


def test_transition_clears_stale_error(db: Database) -> None:
    """A job that eventually succeeds must not keep showing its old failure."""
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    jobs.record_failure(job_id, "HTTP Error 429: Too Many Requests")
    db.execute("UPDATE jobs SET next_attempt_at = NULL WHERE id = ?", (job_id,))
    job = jobs.claim_next()
    assert job is not None
    assert jobs.transition(job.id, job.state, JobState.INGESTED, claimed_at=job.claimed_at)

    row = db.query_one("SELECT error FROM jobs WHERE id = ?", (job_id,))
    assert row["error"] is None


def test_kill_parks_job_as_dead(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    jobs = JobRepository(db)
    job_id = jobs.enqueue(source.id)

    jobs.kill(job_id, "corrupt file")

    row = db.query_one("SELECT state, error FROM jobs WHERE id = ?", (job_id,))
    assert row["state"] == JobState.DEAD.value
    assert row["error"] == "corrupt file"


def test_list_for_course_pairs_sources_with_latest_job(db: Database) -> None:
    course = CourseRepository(db).create("Rust")
    sources = SourceRepository(db)
    jobs = JobRepository(db)
    first = sources.add(course.id, SourceKind.PDF, "Book", "book.pdf")
    second = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Talk", "https://youtu.be/x")
    jobs.enqueue(first.id)

    rows = jobs.list_for_course(course.id)

    assert [source.id for source, _ in rows] == [first.id, second.id]
    assert rows[0][1] is not None
    assert rows[0][1].state is JobState.PENDING
    assert rows[1][1] is None


def test_segment_has_kind_and_question_bulk_reads(db: Database) -> None:
    from course_generator.domain.enums import QuestionOrigin, QuestionType, SegmentKind
    from course_generator.domain.models import Locator, Question, Segment
    from course_generator.storage.repositories import (
        QuestionRepository,
        SegmentRepository,
    )

    course = CourseRepository(db).create("Rust")
    source = SourceRepository(db).add(course.id, SourceKind.PDF, "Book", "book.pdf")
    segments = SegmentRepository(db)
    segments.add_many(
        source.id,
        [
            Segment(
                id="seg1",
                source_id=source.id,
                kind=SegmentKind.PDF_TEXT,
                text="hello",
                locator=Locator(page_start=1, page_end=1),
            )
        ],
    )
    assert segments.has_kind(source.id, SegmentKind.PDF_TEXT)
    assert not segments.has_kind(source.id, SegmentKind.TRANSCRIPT)

    questions = QuestionRepository(db)
    from course_generator.storage.repositories import TopicRepository

    topic_id = TopicRepository(db).create_topic(course.id, "Ownership", "")
    questions.add_many(
        [
            Question(
                id=f"q{i}",
                course_id=course.id,
                topic_id=topic_id,
                origin=QuestionOrigin.VIDEO,
                type=QuestionType.MCQ,
                prompt=f"Q{i}?",
                options=("a", "b"),
                answer="a",
                explanation="because",
                difficulty=1,
                source_ref=None,
            )
            for i in range(3)
        ],
        "v1",
    )
    assert questions.counts_for_course(course.id) == {topic_id: 3}
    assert set(questions.get_many(["q0", "q2"])) == {"q0", "q2"}
    assert questions.get_many([]) == {}
