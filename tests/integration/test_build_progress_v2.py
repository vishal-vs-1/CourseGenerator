"""Integration tests for build progress percentages, ETA, cancel, and counts.

Covers work-unit based percentages, monotonicity and the 99% running cap,
honest indeterminate snapshots while totals are unknown, ETA reset/suppression
across stage switches, cancellation SSE broadcast, terminal stage states, and
failed/skipped item counts wired from the real builder.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from course_generator.config import Settings
from course_generator.courses.build import BuildReport, CourseBuilder
from course_generator.domain.enums import SegmentKind, SourceKind
from course_generator.domain.errors import BuildCancelled
from course_generator.domain.models import Locator, Note, Segment, Subtopic
from course_generator.llm.prompts import PROMPT_VERSION
from course_generator.llm.schemas import ContentTopicsSchema
from course_generator.storage.db import Database
from course_generator.storage.repos.build_runs import BuildRunRepository
from course_generator.storage.repos.gateway_models import GatewayModelRepository
from course_generator.storage.repositories import (
    CourseRepository,
    NotesRepository,
    QuestionRepository,
    SegmentRepository,
    SourceRepository,
    TopicRepository,
)
from course_generator.web.builds import BuildManager
from course_generator.web.events import EventBroker
from tests.integration.test_build import BuildLLM
from tests.support.stub_llm import StubLLM


class _BlockingBuilder:
    """Builder that holds the build open until the test releases it."""

    def __init__(
        self,
        *,
        error: BaseException | None = None,
        honor_cancel: bool = False,
    ) -> None:
        self.error = error
        self.honor_cancel = honor_cancel
        self.started = threading.Event()
        self.release = threading.Event()

    def _finish(self, cancelled: Any) -> BuildReport:
        self.started.set()
        assert self.release.wait(timeout=5)
        if self.honor_cancel and cancelled is not None and cancelled():
            raise BuildCancelled("build cancelled by user")
        if self.error is not None:
            raise self.error
        return BuildReport(topics=1, notes=1, questions=1)

    def build(self, course_id: str, progress: Any = None, cancelled: Any = None) -> BuildReport:
        return self._finish(cancelled)

    def regenerate(
        self, course_id: str, progress: Any = None, cancelled: Any = None
    ) -> BuildReport:
        return self._finish(cancelled)

    def build_in_batches(
        self,
        course_id: str,
        batch_size: int,
        progress: Any = None,
        cancelled: Any = None,
    ) -> BuildReport:
        return self._finish(cancelled)


@pytest.fixture()
def db(tmp_path: Path) -> Iterator[Database]:
    """Throwaway database."""
    database = Database(tmp_path / "build_progress.db")
    yield database
    database.close()


def _make_manager(
    tmp_path: Path,
    db: Database,
    builder: Any,
    *,
    llm: StubLLM | None = None,
    events: EventBroker | None = None,
) -> BuildManager:
    """BuildManager wired to a fake/real builder and isolated SQLite DB."""
    adapter = llm or StubLLM()
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "build_progress.db",
        workers_enabled=False,
    )
    return BuildManager(
        settings=settings,
        courses=CourseRepository(db),
        sources=SourceRepository(db),
        gateway_models=GatewayModelRepository(db),
        llm=adapter,
        new_llm=lambda model, thinking: adapter,
        new_builder=lambda run_llm: builder,
        sync_models=lambda: None,
        events=events,
        build_runs=BuildRunRepository(db),
    )


def _start_blocking(manager: BuildManager, builder: _BlockingBuilder, course_id: str) -> None:
    """Start a blocking build and wait until the worker is alive."""
    assert manager.start_build(course_id, model="test-model") is True
    assert builder.started.wait(timeout=3)


def test_percent_uses_work_units_monotonic_and_caps_at_99_until_complete(
    tmp_path: Path, db: Database
) -> None:
    """Percent is completed/total work units, monotonic, <=99 running, 100 complete."""
    builder = _BlockingBuilder()
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Work units")
    _start_blocking(manager, builder, course.id)
    try:
        for stage, total in (
            ("extract", 4),
            ("merge", 1),
            ("outline", 1),
            ("notes", 5),
            ("quiz", 5),
        ):
            manager._record_build_progress(course.id, stage, 0, total, stage)

        snapshots = [manager.snapshot(course.id)]
        sequence = [
            ("extract", 1, 4),
            ("extract", 2, 4),
            ("extract", 4, 4),
            ("merge", 0, 1),
            ("merge", 1, 1),
            ("outline", 0, 1),
            ("outline", 1, 1),
            ("notes", 1, 5),
            ("notes", 5, 5),
            ("quiz", 2, 5),
            ("quiz", 5, 5),
        ]
        for stage, done, total in sequence:
            manager._record_build_progress(course.id, stage, done, total, "working")
            snapshots.append(manager.snapshot(course.id))

        previous = -1
        for snapshot in snapshots:
            assert snapshot is not None
            assert snapshot["status"] == "running"
            assert snapshot["indeterminate"] is False
            assert 0 <= snapshot["work_done"] <= snapshot["work_total"]
            expected = min(99, round(100 * snapshot["work_done"] / snapshot["work_total"]))
            assert snapshot["percent"] == expected
            assert snapshot["percent"] >= previous
            assert snapshot["percent"] <= 99
            previous = snapshot["percent"]

        capped = manager.snapshot(course.id)
        assert capped is not None
        assert capped["work_done"] == capped["work_total"] == 16
        assert capped["percent"] == 99
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    done = manager.snapshot(course.id)
    assert done is not None
    assert done["status"] == "complete"
    assert done["percent"] == 100
    assert done["indeterminate"] is False
    assert done["eta_seconds"] is None


def test_production_callbacks_no_99_jump_after_extraction_and_real_percent_after_totals(
    tmp_path: Path, db: Database
) -> None:
    """Partial stage totals stay indeterminate and never jump to 99% after extract."""
    builder = _BlockingBuilder()
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Production callbacks")
    _start_blocking(manager, builder, course.id)
    try:
        manager._record_build_progress(course.id, "extract", 0, 2, "Preparing")
        manager._record_build_progress(course.id, "extract", 1, 2, "Extracting")
        manager._record_build_progress(course.id, "extract", 2, 2, "Extracting")
        # CourseBuilder emits its outer completion marker after extraction.
        manager._record_build_progress(course.id, "extract", 1, 1, "Topic extraction complete")
        after_extract = manager.snapshot(course.id)
        assert after_extract is not None
        assert after_extract["status"] == "running"
        assert after_extract["indeterminate"] is True
        assert after_extract["percent"] < 99
        assert after_extract["percent"] == 0
        assert after_extract["work_done"] == after_extract["work_total"] == 2

        manager._record_build_progress(course.id, "merge", 0, 1, "Merging")
        manager._record_build_progress(course.id, "merge", 1, 1, "Merged")
        manager._record_build_progress(course.id, "outline", 0, 1, "Ordering")
        manager._record_build_progress(course.id, "outline", 1, 1, "Ordered")
        before_generation = manager.snapshot(course.id)
        assert before_generation is not None
        assert before_generation["indeterminate"] is True
        assert before_generation["percent"] < 99

        manager._record_build_progress(course.id, "notes", 0, 3, "Writing notes (0/3)")
        still_unknown = manager.snapshot(course.id)
        assert still_unknown is not None
        assert still_unknown["indeterminate"] is True
        assert still_unknown["percent"] < 99

        manager._record_build_progress(course.id, "quiz", 0, 2, "Writing quiz (0/2)")
        ready = manager.snapshot(course.id)
        assert ready is not None
        assert ready["indeterminate"] is False
        assert ready["work_done"] == 4
        assert ready["work_total"] == 9
        assert ready["percent"] == round(100 * 4 / 9)
        assert ready["percent"] < 99

        manager._record_build_progress(course.id, "notes", 1, 3, "Writing notes (1/3)")
        advanced_notes = manager.snapshot(course.id)
        assert advanced_notes is not None
        assert advanced_notes["work_done"] == 5
        assert advanced_notes["percent"] >= ready["percent"]
        manager._record_build_progress(course.id, "quiz", 2, 2, "Writing quiz (2/2)")
        advanced_quiz = manager.snapshot(course.id)
        assert advanced_quiz is not None
        assert advanced_quiz["work_done"] == 7
        assert advanced_quiz["percent"] >= advanced_notes["percent"]
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    done = manager.snapshot(course.id)
    assert done is not None
    assert done["status"] == "complete"
    assert done["percent"] == 100


def test_unknown_or_zero_totals_report_indeterminate(tmp_path: Path, db: Database) -> None:
    """Missing or zero stage totals mean unknown total work, not a fake percent."""
    builder = _BlockingBuilder()
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Unknown totals")
    _start_blocking(manager, builder, course.id)
    try:
        initial = manager.snapshot(course.id)
        assert initial is not None
        assert initial["status"] == "running"
        assert initial["indeterminate"] is True
        assert initial["percent"] == 0
        assert initial["work_done"] == 0
        assert initial["work_total"] == 0

        manager._record_build_progress(course.id, "extract", 1, 0, "Unknown total")
        zero_total = manager.snapshot(course.id)
        assert zero_total is not None
        assert zero_total["indeterminate"] is True
        assert zero_total["percent"] == 0
        assert zero_total["work_total"] == 0

        manager._record_build_progress(course.id, "extract", 0, 2, "Extracting")
        manager._record_build_progress(course.id, "extract", 1, 2, "Extracting")
        partial = manager.snapshot(course.id)
        assert partial is not None
        assert partial["indeterminate"] is True
        assert partial["percent"] < 99
        assert partial["work_done"] == 1
        assert partial["work_total"] == 2
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    done = manager.snapshot(course.id)
    assert done is not None
    assert done["indeterminate"] is False
    assert done["percent"] == 100


def test_eta_hidden_with_fewer_than_two_samples_and_reset_after_stage_switch(
    tmp_path: Path, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ETA waits for two positive samples and ignores time spent in other stages."""
    clock = [100.0]
    monkeypatch.setattr("course_generator.web.builds.time.monotonic", lambda: clock[0])
    builder = _BlockingBuilder()
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Eta reset")
    _start_blocking(manager, builder, course.id)
    try:
        for offset, (stage, total) in enumerate(
            (("extract", 1), ("merge", 1), ("outline", 1), ("notes", 4))
        ):
            clock[0] = 100.0 + offset
            manager._record_build_progress(course.id, stage, 0, total, stage)
        clock[0] = 104.0
        manager._record_build_progress(course.id, "quiz", 0, 1, "Quiz")
        only_one = manager.snapshot(course.id)
        assert only_one is not None
        assert only_one["current_stage"] == "quiz"
        assert only_one["eta_seconds"] is None

        # Resume notes after a long gap (as between batches): old sample would
        # dilute throughput; the first resumed sample must stay ETA-less.
        clock[0] = 200.0
        manager._record_build_progress(course.id, "notes", 1, 4, "Writing notes (1/4)")
        resumed = manager.snapshot(course.id)
        assert resumed is not None
        assert resumed["current_stage"] == "notes"
        assert resumed["eta_seconds"] is None

        clock[0] = 201.0
        manager._record_build_progress(course.id, "notes", 2, 4, "Writing notes (2/4)")
        measured = manager.snapshot(course.id)
        assert measured is not None
        # One unit in one second with two remaining => 2 seconds (not ~98).
        assert measured["eta_seconds"] == 2
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    done = manager.snapshot(course.id)
    assert done is not None
    assert done["eta_seconds"] is None


def test_request_cancel_publishes_progress_snapshot_over_events(
    tmp_path: Path, db: Database
) -> None:
    """Cancellation immediately broadcasts a cancelling build.progress snapshot."""
    builder = _BlockingBuilder(honor_cancel=True)
    broker = EventBroker()
    manager = _make_manager(tmp_path, db, builder, events=broker)
    course = CourseRepository(db).create("Cancel event")
    assert manager.start_build(course.id, model="test-model") is True
    try:
        assert builder.started.wait(timeout=3)
        subscriber = broker.subscribe(course.id)
        assert manager.request_cancel(course.id) is True
        event = subscriber.queue.get(timeout=2)
        assert event["event"] == "build.progress"
        payload = event["data"]
        assert payload["status"] == "running"
        assert payload["cancel_requested"] is True
        assert "Cancelling" in payload["message"]
        snapshot = manager.snapshot(course.id)
        assert snapshot is not None
        assert snapshot["cancel_requested"] is True
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    done = manager.snapshot(course.id)
    assert done is not None
    assert done["status"] == "cancelled"
    assert all(step["state"] != "running" for step in done["steps"])


def test_failed_build_marks_active_sibling_stages_failed_not_running(
    tmp_path: Path, db: Database
) -> None:
    """A failed parallel notes/quiz build leaves no stage spinning as running."""
    builder = _BlockingBuilder(error=RuntimeError("gateway exploded"))
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Failed states")
    _start_blocking(manager, builder, course.id)
    try:
        manager._record_build_progress(course.id, "extract", 1, 1, "Extracted")
        manager._record_build_progress(course.id, "merge", 1, 1, "Merged")
        manager._record_build_progress(course.id, "outline", 1, 1, "Ordered")
        manager._record_build_progress(course.id, "notes", 1, 4, "Notes 1/4")
        manager._record_build_progress(course.id, "quiz", 0, 2, "Quiz 0/2")
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    failed = manager.snapshot(course.id)
    assert failed is not None
    assert failed["status"] == "failed"
    states = {step["key"]: step["state"] for step in failed["steps"]}
    assert "running" not in states.values()
    assert states["extract"] == states["merge"] == states["outline"] == "complete"
    assert states["notes"] == "failed"
    assert states["quiz"] == "failed"


def test_cancelled_build_marks_active_sibling_stages_cancelled_not_running(
    tmp_path: Path, db: Database
) -> None:
    """A cancelled parallel build marks interrupted stages cancelled, not running."""
    builder = _BlockingBuilder(honor_cancel=True)
    manager = _make_manager(tmp_path, db, builder)
    course = CourseRepository(db).create("Cancelled states")
    _start_blocking(manager, builder, course.id)
    try:
        manager._record_build_progress(course.id, "extract", 1, 1, "Extracted")
        manager._record_build_progress(course.id, "merge", 1, 1, "Merged")
        manager._record_build_progress(course.id, "outline", 1, 1, "Ordered")
        manager._record_build_progress(course.id, "notes", 1, 4, "Notes 1/4")
        manager._record_build_progress(course.id, "quiz", 0, 2, "Quiz 0/2")
        assert manager.request_cancel(course.id) is True
    finally:
        builder.release.set()
        manager.wait_for_build(course.id, timeout=5)

    cancelled = manager.snapshot(course.id)
    assert cancelled is not None
    assert cancelled["status"] == "cancelled"
    states = {step["key"]: step["state"] for step in cancelled["steps"]}
    assert "running" not in states.values()
    assert states["extract"] == states["merge"] == states["outline"] == "complete"
    assert states["notes"] == "cancelled"
    assert states["quiz"] == "cancelled"


class _FailingLessonLLM(BuildLLM):
    """Fails extraction only for lesson content containing a poison marker."""

    def complete(self, **kwargs: object) -> object:
        if kwargs.get("schema") is ContentTopicsSchema:
            messages = kwargs.get("messages", [])
            parts: list[str] = []
            for message in messages:  # type: ignore[union-attr]
                content = getattr(message, "content", "")
                if isinstance(content, str):
                    parts.append(content)
            if "POISON" in "\n".join(parts):
                raise RuntimeError("lesson extraction exploded")
        return super().complete(**kwargs)  # type: ignore[arg-type]


def test_snapshot_reports_real_failed_and_skipped_item_counts(tmp_path: Path, db: Database) -> None:
    """Failed lesson extraction and skipped manual notes reach snapshot counters."""
    course = CourseRepository(db).create("Counts")
    sources = SourceRepository(db)
    segments = SegmentRepository(db)
    topics = TopicRepository(db)
    notes = NotesRepository(db)

    good = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Good", "loc:good")
    segments.add_many(
        good.id,
        [
            Segment(
                id="seg_good",
                source_id=good.id,
                kind=SegmentKind.TRANSCRIPT,
                text=(
                    "Ownership moves values between scopes and prevents double frees. "
                    "Borrowing shares values without copying the underlying data."
                ),
                locator=Locator(start_s=0.0, end_s=60.0),
            )
        ],
    )
    bad = sources.add(course.id, SourceKind.YOUTUBE_VIDEO, "Bad", "loc:bad")
    segments.add_many(
        bad.id,
        [
            Segment(
                id="seg_bad",
                source_id=bad.id,
                kind=SegmentKind.TRANSCRIPT,
                text=(
                    "POISON lesson content that always fails extraction with a boom "
                    "error during the model call."
                ),
                locator=Locator(start_s=0.0, end_s=60.0),
            )
        ],
    )

    manual_topic_id = topics.create_topic(course.id, "Manual topic", "Manual summary.")
    topics.replace_subtopics(
        manual_topic_id,
        [Subtopic(text="Manual claim.", covered_by=(good.id,), refs=())],
    )
    notes.save_manual(
        Note(
            topic_id=manual_topic_id,
            summary="Edited summary.",
            key_points=("Edited point",),
            diagram=None,
            gaps={},
            timestamps=(),
            prompt_version=PROMPT_VERSION,
        )
    )

    llm = _FailingLessonLLM()
    builder = CourseBuilder(
        TopicRepository(db),
        NotesRepository(db),
        QuestionRepository(db),
        llm,
        segments=SegmentRepository(db),
        sources=SourceRepository(db),
        courses=CourseRepository(db),
    )
    manager = _make_manager(tmp_path, db, builder, llm=llm)
    assert manager.start_build(course.id, model="test-model") is True
    manager.wait_for_build(course.id, timeout=10)

    snapshot = manager.snapshot(course.id)
    assert snapshot is not None
    assert snapshot["status"] == "complete"
    assert snapshot["failed_items"] == 1
    assert snapshot["skipped_items"] == 1
