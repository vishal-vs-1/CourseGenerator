"""Build run history and token/cost telemetry persistence."""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime
from typing import Any

from ..db import Database
from ..repositories import new_id, utcnow


def _decode_json(raw: object, fallback: Any) -> Any:
    """Parse one JSON text column safely."""
    if not isinstance(raw, str) or not raw:
        return fallback
    try:
        return json.loads(raw)
    except ValueError:
        return fallback


class BuildRunRepository:
    """CRUD for persisted build runs and aggregate token usage."""

    def __init__(self, db: Database) -> None:
        self._db = db

    @staticmethod
    def _from_row(row: Any) -> dict[str, Any]:
        # Guard the nullable review column for rows read from legacy fixtures
        # that construct build_runs without running the latest migration.
        keys = row.keys() if hasattr(row, "keys") else ()
        review_raw = row["review_json"] if "review_json" in keys else None
        return {
            "id": str(row["id"]),
            "course_id": str(row["course_id"]),
            "mode": str(row["mode"]),
            "model": row["model"],
            "thinking_mode": row["thinking_mode"],
            "status": str(row["status"]),
            "message": row["message"],
            "error": row["error"],
            "steps": _decode_json(row["steps_json"], []),
            "usage": _decode_json(row["usage_json"], {}),
            "review": _decode_json(review_raw, None),
            "topics_count": row["topics_count"],
            "notes_count": row["notes_count"],
            "questions_count": row["questions_count"],
            "started_at": str(row["started_at"]),
            "finished_at": row["finished_at"],
        }

    def create(
        self,
        course_id: str,
        mode: str,
        *,
        model: str | None = None,
        thinking_mode: str | None = None,
        started_at: str | None = None,
    ) -> str:
        """Insert a running build run and return its id."""
        run_id = new_id("run")
        self._db.execute(
            "INSERT INTO build_runs"
            " (id, course_id, mode, model, thinking_mode, status, message, started_at)"
            " VALUES (?, ?, ?, ?, ?, 'running', ?, ?)",
            (
                run_id,
                course_id,
                mode,
                model,
                thinking_mode,
                "Starting build...",
                started_at or utcnow(),
            ),
        )
        return run_id

    def update_progress(
        self,
        run_id: str,
        *,
        steps: list[dict[str, Any]] | None = None,
        message: str | None = None,
    ) -> None:
        """Update persisted progress fields while a build is running."""
        current = self.get(run_id)
        next_steps = current["steps"] if steps is None else steps
        next_message = current["message"] if message is None else message
        self._db.execute(
            "UPDATE build_runs SET steps_json = ?, message = ? WHERE id = ?",
            (json.dumps(next_steps), next_message, run_id),
        )

    def finish(
        self,
        run_id: str,
        status: str,
        *,
        message: str | None = None,
        error: str | None = None,
        steps: list[dict[str, Any]] | None = None,
        usage: dict[str, Any] | None = None,
        review: dict[str, Any] | None = None,
        topics_count: int | None = None,
        notes_count: int | None = None,
        questions_count: int | None = None,
        finished_at: str | None = None,
    ) -> None:
        """Mark a run finished and persist counts, steps, usage, and review report."""
        current = self.get(run_id)
        next_steps = current["steps"] if steps is None else steps
        next_usage = current["usage"] if usage is None else usage
        next_review = current["review"] if review is None else review
        self._db.execute(
            "UPDATE build_runs SET status = ?, message = ?, error = ?, steps_json = ?,"
            " usage_json = ?, review_json = ?, topics_count = ?, notes_count = ?,"
            " questions_count = ?, finished_at = ? WHERE id = ?",
            (
                status,
                message,
                error,
                json.dumps(next_steps),
                json.dumps(next_usage),
                json.dumps(next_review) if next_review is not None else None,
                topics_count,
                notes_count,
                questions_count,
                finished_at or utcnow(),
                run_id,
            ),
        )

    def get(self, run_id: str) -> dict[str, Any]:
        """Fetch one persisted run or raise LookupError."""
        row = self._db.query_one("SELECT * FROM build_runs WHERE id = ?", (run_id,))
        if row is None:
            raise LookupError(f"build run not found: {run_id}")
        return self._from_row(row)

    def list_for_course(
        self, course_id: str, *, limit: int = 20, offset: int = 0
    ) -> dict[str, Any]:
        """Paginated build history for a course, newest first."""
        total_row = self._db.query_one(
            "SELECT COUNT(*) AS n FROM build_runs WHERE course_id = ?", (course_id,)
        )
        rows = self._db.query(
            "SELECT * FROM build_runs WHERE course_id = ?"
            " ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?",
            (course_id, max(1, min(100, limit)), max(0, offset)),
        )
        return {
            "runs": [self._from_row(row) for row in rows],
            "total": int(total_row["n"]) if total_row else 0,
        }

    def mark_stale_running_failed(self, message: str = "Server restarted during build.") -> int:
        """Mark runs left in ``running`` state by a crashed server as failed."""
        cursor = self._db.execute(
            "UPDATE build_runs SET status = 'failed', message = ?, error = ?,"
            " finished_at = ? WHERE status = 'running'",
            (message, message, utcnow()),
        )
        return int(cursor.rowcount)

    def usage_summary(self) -> dict[str, Any]:
        """Aggregate tokens by model/task and average completed build duration."""
        rows = self._db.query("SELECT * FROM build_runs")
        by_model: dict[str, dict[str, int]] = defaultdict(
            lambda: {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        )
        by_model_task: list[dict[str, Any]] = []
        task_totals: dict[tuple[str, str], dict[str, int]] = defaultdict(
            lambda: {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        )
        durations: list[float] = []
        for row in rows:
            model = str(row["model"] or "unknown")
            usage = _decode_json(row["usage_json"], {})
            if isinstance(usage, dict):
                for task, values in usage.items():
                    if not isinstance(values, dict):
                        continue
                    prompt = int(values.get("prompt_tokens", 0) or 0)
                    completion = int(values.get("completion_tokens", 0) or 0)
                    total = int(values.get("total_tokens", prompt + completion) or 0)
                    for bucket in (by_model[model], task_totals[(model, str(task))]):
                        bucket["prompt_tokens"] += prompt
                        bucket["completion_tokens"] += completion
                        bucket["total_tokens"] += total
            if row["status"] == "complete" and row["finished_at"]:
                try:
                    start = datetime.fromisoformat(str(row["started_at"]))
                    end = datetime.fromisoformat(str(row["finished_at"]))
                    durations.append(max(0.0, (end - start).total_seconds()))
                except ValueError:
                    pass
        for (model, task), values in sorted(task_totals.items()):
            by_model_task.append({"model": model, "task": task, **values})
        return {
            "by_model": [{"model": model, **values} for model, values in sorted(by_model.items())],
            "by_model_task": by_model_task,
            "avg_build_seconds": round(sum(durations) / len(durations), 2) if durations else None,
            "runs_counted": len(rows),
        }
