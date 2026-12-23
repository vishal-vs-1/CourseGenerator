"""Integration tests for persisted build history and usage telemetry."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from course_generator.storage.db import Database
from course_generator.storage.repos.build_runs import BuildRunRepository
from course_generator.storage.repositories import CourseRepository


def test_build_run_persists_across_restart_and_aggregates_usage(tmp_path: Path) -> None:
    """Finished run rows, steps, usage, and counts survive reopening the DB."""
    db_path = tmp_path / "runs.db"
    db = Database(db_path)
    course = CourseRepository(db).create("Telemetry")
    repo = BuildRunRepository(db)
    started = datetime(2026, 12, 23, 10, 0, tzinfo=UTC)
    run_id = repo.create(
        course.id,
        "build",
        model="model-a",
        thinking_mode="medium",
        started_at=started.isoformat(),
    )
    repo.update_progress(run_id, steps=[{"key": "extract", "state": "running"}], message="Working")
    repo.finish(
        run_id,
        "complete",
        message="Build complete",
        steps=[{"key": "extract", "state": "complete"}, {"key": "quiz", "state": "complete"}],
        usage={
            "notes": {"prompt_tokens": 100, "completion_tokens": 50, "total_tokens": 150},
            "quiz": {"prompt_tokens": 200, "completion_tokens": 100, "total_tokens": 300},
        },
        topics_count=2,
        notes_count=2,
        questions_count=6,
        finished_at=(started + timedelta(seconds=90)).isoformat(),
    )
    db.close()

    reopened = Database(db_path)
    try:
        runs = BuildRunRepository(reopened)
        stored = runs.get(run_id)
        assert stored["status"] == "complete"
        assert stored["topics_count"] == 2
        assert stored["usage"]["notes"]["total_tokens"] == 150
        history = runs.list_for_course(course.id)
        assert history["total"] == 1
        assert history["runs"][0]["id"] == run_id
        summary = runs.usage_summary()
        assert summary["by_model"] == [
            {
                "model": "model-a",
                "prompt_tokens": 300,
                "completion_tokens": 150,
                "total_tokens": 450,
            }
        ]
        assert summary["avg_build_seconds"] == 90.0
        assert {item["task"] for item in summary["by_model_task"]} == {"notes", "quiz"}
        assert summary["runs_counted"] == 1
    finally:
        reopened.close()


def test_stale_running_runs_are_marked_failed_on_boot(tmp_path: Path) -> None:
    """A run left in running state by a crashed server is failed on cleanup."""
    db = Database(tmp_path / "stale.db")
    try:
        course = CourseRepository(db).create("Stale")
        repo = BuildRunRepository(db)
        run_id = repo.create(course.id, "build", model="m")
        assert repo.mark_stale_running_failed() == 1
        row = repo.get(run_id)
        assert row["status"] == "failed"
        assert row["error"] == "Server restarted during build."
        assert row["finished_at"] is not None
        assert repo.mark_stale_running_failed() == 0
    finally:
        db.close()
