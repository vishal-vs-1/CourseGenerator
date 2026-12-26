"""Background course-build manager (threads, cancellation, progress snapshots).

Owns the web-facing lifecycle of course builds: one running build per course,
a global execution lock so per-run model/thinking overrides never bleed into
another build, cooperative cancel events, and the in-memory progress snapshots
served to the course page and global build dock.

Boundaries:
- Delegates extraction/merge/notes/quiz work to ``CourseBuilder``.
- Persists nothing; progress snapshots are ephemeral and pruned after
  ``_BUILD_KEEP_S`` seconds unless running.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from typing import Any

from ..config import Settings
from ..courses.build import CourseBuilder
from ..domain.errors import BuildCancelled, ConfigError
from ..ports.llm import LLMPort
from ..settings_store import load_stored_llm
from ..storage.repos.build_runs import BuildRunRepository
from ..storage.repositories import (
    CourseRepository,
    GatewayModelRepository,
    NotesRepository,
    QuestionRepository,
    SourceRepository,
    TopicRepository,
    utcnow,
)
from .events import EventBroker

logger = logging.getLogger(__name__)

_BUILD_STAGE_ORDER: tuple[str, ...] = ("extract", "merge", "outline", "notes", "quiz")
_BUILD_STAGE_LABELS: dict[str, str] = {
    "extract": "Extracting topics",
    "merge": "Merging topics",
    "outline": "Ordering outline",
    "notes": "Writing notes",
    "quiz": "Writing quiz",
}
_REGENERATE_STAGE_ORDER: tuple[str, ...] = ("notes", "quiz")
_REGENERATE_STAGE_LABELS: dict[str, str] = {
    "notes": "Rewriting notes",
    "quiz": "Rewriting quiz",
}
_BUILD_RESULT_TTL_S = 25.0
_BUILD_KEEP_S = 600.0


class BuildManager:
    """Run background course builds and track their ephemeral progress.

    Args:
        settings: App settings (data dir, default LLM config).
        courses: Course repository for title lookups.
        sources: Source repository; a failed build never clears its markers.
        gateway_models: Persisted gateway catalog for model validation.
        llm: Explicit LLM override injected by tests; None resolves via
            ``new_llm``.
        new_llm: Factory ``(model_override, thinking_override) -> LLMPort`` for
            a dedicated per-build adapter.
        new_builder: Factory ``LLMPort -> CourseBuilder`` for a per-run builder.
        sync_models: Zero-arg catalog refresh callback used after mid-build
            configuration errors.
    """

    def __init__(
        self,
        *,
        settings: Settings,
        courses: CourseRepository,
        sources: SourceRepository,
        gateway_models: GatewayModelRepository,
        llm: LLMPort | None,
        new_llm: Callable[[str | None, str | None], LLMPort],
        new_builder: Callable[[LLMPort], CourseBuilder],
        sync_models: Callable[[], tuple[int, int] | None],
        events: EventBroker | None = None,
        build_runs: BuildRunRepository | None = None,
        course_topics: TopicRepository | None = None,
        notes: NotesRepository | None = None,
        questions: QuestionRepository | None = None,
    ) -> None:
        self._settings = settings
        self._courses = courses
        self._sources = sources
        self._gateway_models = gateway_models
        self._llm = llm
        self._new_llm = new_llm
        self._new_builder = new_builder
        self._sync_models = sync_models
        self._events = events
        self._build_runs = build_runs
        self._course_topics = course_topics
        self._notes = notes
        self._questions = questions
        self._run_ids: dict[str, str] = {}
        self._threads: dict[str, threading.Thread] = {}
        self._lock = threading.Lock()
        # Serializes whole builds so per-build model/thinking overrides can never
        # bleed into a concurrent build for another course.
        self._execution_lock = threading.Lock()
        # In-memory progress for running/recently-finished builds (keyed by course).
        self._progress: dict[str, dict[str, Any]] = {}
        self._progress_lock = threading.Lock()
        self._cancel_events: dict[str, threading.Event] = {}

    def _begin_build(
        self,
        course_id: str,
        course_title: str,
        model: str | None = None,
        mode: str = "build",
        thinking: str | None = None,
    ) -> None:
        """Reset live progress for a newly started build and persist a run row."""
        now = utcnow()
        run_id: str | None = None
        if self._build_runs is not None:
            try:
                run_id = self._build_runs.create(
                    course_id,
                    mode,
                    model=model or None,
                    thinking_mode=thinking,
                    started_at=now,
                )
            except Exception:  # history persistence must never block a build
                logger.exception("could not persist build run start for course %s", course_id)
        if run_id is not None:
            self._run_ids[course_id] = run_id
        with self._progress_lock:
            self._progress[course_id] = {
                "course_id": course_id,
                "course_title": course_title,
                "model": model or None,
                "mode": mode,
                "status": "running",
                "message": "Starting build...",
                "stages": {},
                "current_stage": None,
                "progress_floor": 0,
                "started_at": now,
                "started_ts": time.time(),
                "updated_at": now,
                "finished_at": None,
                "finished_ts": None,
                "error": None,
                "cancel_requested": False,
                "failed_items": 0,
                "skipped_items": 0,
            }

    @staticmethod
    def _usage_from_llm(llm: LLMPort | None) -> dict[str, Any]:
        """Copy per-task token usage from an adapter when it exposes it."""
        raw = getattr(llm, "usage_by_task", None)
        if not isinstance(raw, dict):
            return {}
        usage: dict[str, Any] = {}
        for task, values in raw.items():
            if not isinstance(values, dict):
                continue
            usage[str(task)] = {
                "prompt_tokens": int(values.get("prompt_tokens", 0) or 0),
                "completion_tokens": int(values.get("completion_tokens", 0) or 0),
                "total_tokens": int(values.get("total_tokens", 0) or 0),
            }
        return usage

    def _course_counts(self, course_id: str) -> dict[str, int | None]:
        """Stored topic/note/question counts for a finished build run."""
        counts: dict[str, int | None] = {
            "topics_count": None,
            "notes_count": None,
            "questions_count": None,
        }
        if self._course_topics is not None:
            with suppress(Exception):
                counts["topics_count"] = len(self._course_topics.course_topics(course_id))
        if self._notes is not None:
            with suppress(Exception):
                counts["notes_count"] = len(self._notes.list_for_course(course_id))
        if self._questions is not None:
            with suppress(Exception):
                counts["questions_count"] = len(self._questions.list_for_course(course_id))
        return counts

    def _record_build_progress(
        self, course_id: str, stage: str, completed: int, total: int, message: str
    ) -> None:
        """Update one stage of the active build; called from worker threads.

        Stores a short sample history per stage so the snapshot can measure
        throughput within the current stage and hide ETA until enough
        observations exist. Progress is based on completed work units per stage
        rather than fixed stage weights.
        """
        with self._progress_lock:
            entry = self._progress.get(course_id)
            if entry is None or entry["status"] != "running":
                return
            order = (
                _REGENERATE_STAGE_ORDER if entry.get("mode") == "regenerate" else _BUILD_STAGE_ORDER
            )
            if stage in order:
                now_ts = time.monotonic()
                done = max(0, int(completed))
                total_units = max(0, int(total))
                previous = entry["stages"].get(stage)
                if previous is not None:
                    # Never let a noisy callback move a stage backwards.
                    done = max(done, int(previous["done"]))
                    if int(previous["total"]) > 0:
                        total_units = max(total_units, int(previous["total"]))
                    if entry.get("current_stage") not in (None, stage):
                        # The stage resumed after another stage ran (for example
                        # the next batch); old timing samples would include the
                        # off-stage gap and dilute its throughput.
                        samples = []
                    else:
                        samples = list(previous.get("samples") or [])
                else:
                    samples = []
                samples.append((now_ts, done))
                entry["stages"][stage] = {
                    "done": done,
                    "total": total_units,
                    "message": message,
                    "samples": samples[-40:],
                    "updated_ts": now_ts,
                }
            entry["current_stage"] = stage
            if not entry.get("cancel_requested"):
                entry["message"] = message
            entry["updated_at"] = utcnow()
        snapshot = self.snapshot(course_id)
        if snapshot is not None:
            self._publish_progress(course_id, snapshot)

    def _publish_progress(self, course_id: str, snapshot: dict[str, Any]) -> None:
        """Persist live steps/message for the run and broadcast a progress frame."""
        run_id = self._run_ids.get(course_id)
        if run_id is not None and self._build_runs is not None:
            with suppress(Exception):
                self._build_runs.update_progress(
                    run_id, steps=snapshot["steps"], message=snapshot["message"]
                )
        if self._events is not None:
            self._events.publish("build.progress", snapshot, course_id=course_id)

    def _record_build_counts(self, course_id: str, failed: int, skipped: int) -> None:
        """Update cumulative failed/skipped item counts and publish a snapshot."""
        changed = False
        with self._progress_lock:
            entry = self._progress.get(course_id)
            if entry is None or entry["status"] != "running":
                return
            failed_count = max(0, int(failed))
            skipped_count = max(0, int(skipped))
            if (
                int(entry.get("failed_items", 0)) != failed_count
                or int(entry.get("skipped_items", 0)) != skipped_count
            ):
                entry["failed_items"] = failed_count
                entry["skipped_items"] = skipped_count
                entry["updated_at"] = utcnow()
                changed = True
        if not changed:
            return
        snapshot = self.snapshot(course_id)
        if snapshot is not None:
            self._publish_progress(course_id, snapshot)

    def _finish_build(
        self,
        course_id: str,
        status: str,
        message: str,
        *,
        error: str | None = None,
        usage: dict[str, Any] | None = None,
        counts: dict[str, int | None] | None = None,
    ) -> None:
        """Mark a build terminal, persist its run history, and publish an event."""
        now = utcnow()
        with self._progress_lock:
            entry = self._progress.get(course_id)
            if entry is None:
                return
            entry["status"] = status
            entry["message"] = message
            entry["error"] = error
            entry["finished_at"] = now
            entry["finished_ts"] = time.time()
            entry["updated_at"] = now
        snapshot = self.snapshot(course_id)
        run_id = self._run_ids.pop(course_id, None)
        if run_id is not None and self._build_runs is not None:
            with suppress(Exception):
                self._build_runs.finish(
                    run_id,
                    status,
                    message=message,
                    error=error,
                    steps=snapshot["steps"] if snapshot else None,
                    usage=usage or {},
                    topics_count=(counts or {}).get("topics_count"),
                    notes_count=(counts or {}).get("notes_count"),
                    questions_count=(counts or {}).get("questions_count"),
                    finished_at=now,
                )
        if self._events is not None and snapshot is not None:
            event_name = {
                "complete": "build.finished",
                "failed": "build.failed",
                "cancelled": "build.cancelled",
            }.get(status, "build.finished")
            self._events.publish(event_name, snapshot, course_id=course_id)

    def snapshot(self, course_id: str) -> dict[str, Any] | None:
        """Public progress payload for course detail / build status / dock."""
        with self._progress_lock:
            entry = self._progress.get(course_id)
            if entry is None:
                return None
            stages = dict(entry["stages"])
            status = str(entry["status"])
            mode = str(entry.get("mode") or "build")
            order = _REGENERATE_STAGE_ORDER if mode == "regenerate" else _BUILD_STAGE_ORDER
            labels = _REGENERATE_STAGE_LABELS if mode == "regenerate" else _BUILD_STAGE_LABELS
            current_stage = entry.get("current_stage")
            work_done = 0
            work_total = 0
            all_totals_known = bool(order)
            steps: list[dict[str, Any]] = []
            for key in order:
                item = stages.get(key)
                if item is None:
                    all_totals_known = False
                    steps.append(
                        {
                            "key": key,
                            "label": labels[key],
                            "done": 0,
                            "total": 0,
                            "percent": 0,
                            "state": "pending",
                            "message": "",
                        }
                    )
                    continue
                done = int(item["done"])
                total = int(item["total"])
                if total > 0:
                    fraction = min(1.0, max(0.0, done / total))
                    work_done += min(max(0, done), total)
                    work_total += total
                    step_percent = round(100 * fraction)
                else:
                    # Unknown total: never fabricate work units for this stage.
                    all_totals_known = False
                    step_percent = 0
                if status == "complete":
                    # A confirmed complete run cannot leave a recorded stage
                    # spinning because of a noisy/truncated final counter.
                    state = "complete"
                elif total > 0 and done >= total:
                    state = "complete"
                elif status == "failed":
                    state = "failed" if current_stage == key or done > 0 else "pending"
                elif status == "cancelled":
                    state = "cancelled" if current_stage == key or done > 0 else "pending"
                elif done > 0 or current_stage == key:
                    state = "running"
                else:
                    state = "pending"
                steps.append(
                    {
                        "key": key,
                        "label": labels[key],
                        "done": done,
                        "total": total,
                        "percent": step_percent,
                        "state": state,
                        "message": str(item.get("message") or ""),
                    }
                )
            total_work_known = all_totals_known and work_total > 0
            # Keep progress monotonic within a run and reserve 100% for a
            # confirmed complete status; cancelled/failed keep their last value.
            floor = int(entry.get("progress_floor", 0))
            if status == "complete":
                computed = 100
            elif total_work_known:
                # Overall percent is completed work units / total work units;
                # a running build is capped at 99 until completion is confirmed.
                raw_percent = round(100 * work_done / work_total)
                computed = min(99, max(floor, raw_percent))
            else:
                # Total work is unknown: do not derive a misleading ratio from
                # the partial stages seen so far (that produced a 99% jump
                # right after extraction finished and before other totals).
                computed = min(99, max(0, floor))
            if status == "running":
                entry["progress_floor"] = computed
            started_ts = float(entry.get("started_ts") or time.time())
            finished_ts = entry.get("finished_ts")
            now_ts = float(finished_ts) if finished_ts is not None else time.time()
            elapsed_seconds = max(0, round(now_ts - started_ts))
            current_item = stages.get(str(current_stage)) if current_stage else None
            current_total = int(current_item["total"]) if current_item else 0
            current_done = int(current_item["done"]) if current_item else 0
            indeterminate = bool(status == "running" and not total_work_known)
            eta_seconds: int | None = None
            if status == "running" and current_item is not None and current_total > current_done:
                samples = list(current_item.get("samples") or [])
                # Need at least two observations with positive elapsed progress
                # before estimating throughput/ETA.
                if len(samples) >= 2:
                    first_ts, first_done = samples[0]
                    last_ts, last_done = samples[-1]
                    elapsed_obs = float(last_ts) - float(first_ts)
                    delta_done = int(last_done) - int(first_done)
                    if elapsed_obs > 0 and delta_done > 0:
                        rate = delta_done / elapsed_obs
                        remaining = current_total - current_done
                        if rate > 0 and remaining > 0:
                            eta_seconds = max(1, round(remaining / rate))
            return {
                "course_id": entry["course_id"],
                "course_title": entry["course_title"],
                "model": entry.get("model"),
                "mode": mode,
                "status": status,
                "percent": computed,
                "indeterminate": indeterminate,
                "work_done": work_done,
                "work_total": work_total,
                "message": entry["message"],
                "error": entry["error"],
                "steps": steps,
                "current_stage": current_stage,
                "failed_items": int(entry.get("failed_items", 0)),
                "skipped_items": int(entry.get("skipped_items", 0)),
                "started_at": entry["started_at"],
                "updated_at": entry["updated_at"],
                "finished_at": entry["finished_at"],
                "elapsed_seconds": elapsed_seconds,
                "eta_seconds": eta_seconds,
                "cancel_requested": bool(entry.get("cancel_requested", False)),
            }

    def _require_gateway_model(self, model: str) -> None:
        """Refuse a build without an explicit usable model (no silent default)."""
        explicit_model = model.strip()
        if not explicit_model or explicit_model == "stub":
            raise ConfigError(
                "select a model to build with; builds must send an explicit model "
                "(they never fall back to the saved default automatically)"
            )
        if self._llm is not None:  # tests inject a deterministic adapter
            return
        stored = load_stored_llm(self._settings.data_dir)
        if not (stored.api_key or self._settings.llm.api_key):
            raise ConfigError(
                "no gateway key configured; open Settings and set the "
                "OpenCode Zen key and model before building"
            )
        catalog = self._gateway_models.model_ids()
        if catalog and explicit_model not in catalog:
            preview = ", ".join(catalog[:12])
            more = ", ..." if len(catalog) > 12 else ""
            raise ConfigError(
                f"model {explicit_model!r} is not available on the gateway; choose a "
                f"current model in Settings (available: {preview}{more})"
            )

    def _run_build(
        self,
        course_id: str,
        model: str | None = None,
        thinking: str | None = None,
        batch_size: int | None = None,
        cancel_event: threading.Event | None = None,
        mode: str = "build",
    ) -> None:
        with self._execution_lock:
            run_llm: LLMPort | None = None
            try:
                # Dedicated adapter + builder per build: live request handlers
                # keep using runtime_llm/saved settings even while a build runs
                # with its own model/thinking override.
                run_llm = self._llm if self._llm is not None else self._new_llm(model, thinking)
                run_builder = self._new_builder(run_llm)
                progress = _BuildProgressReporter(self, course_id)
                logger.info(
                    "build %s (%s) with overrides model=%s thinking=%s",
                    course_id,
                    mode,
                    model or "(saved)",
                    thinking or "(saved)",
                )
                if mode == "regenerate":
                    logger.info("regenerate build %s started in background", course_id)
                    report = run_builder.regenerate(
                        course_id,
                        progress=progress,
                        cancelled=cancel_event.is_set if cancel_event is not None else None,
                    )
                    self._finish_build(
                        course_id,
                        "complete",
                        f"Regenerate complete: {report.topics} topics kept, "
                        f"{report.notes} notes and {report.questions} questions rewritten.",
                        usage=self._usage_from_llm(run_llm),
                        counts=self._course_counts(course_id),
                    )
                    return
                if batch_size and batch_size > 0:
                    logger.info("build %s in batches of %d source(s)", course_id, batch_size)
                    report = run_builder.build_in_batches(
                        course_id,
                        batch_size,
                        cancelled=(cancel_event.is_set if cancel_event is not None else None),
                        progress=progress,
                    )
                else:
                    logger.info("build %s started in background", course_id)
                    report = run_builder.build(
                        course_id,
                        progress=progress,
                        cancelled=cancel_event.is_set if cancel_event is not None else None,
                    )
                self._finish_build(
                    course_id,
                    "complete",
                    f"Build complete: {report.topics} topics, {report.notes} notes, "
                    f"{report.questions} questions.",
                    usage=self._usage_from_llm(run_llm),
                    counts=self._course_counts(course_id),
                )
            except BuildCancelled:
                logger.info("background %s cancelled for course %s", mode, course_id)
                self._finish_build(
                    course_id,
                    "cancelled",
                    (
                        "Regenerate cancelled. Existing course content was kept."
                        if mode == "regenerate"
                        else "Build cancelled. Existing course content was kept."
                    ),
                    usage=self._usage_from_llm(run_llm),
                )
            except Exception as exc:  # logged with context; surfaced in the UI dock
                logger.exception("background build failed for course %s", course_id)
                failure_prefix = "Regenerate failed" if mode == "regenerate" else "Build failed"
                message = f"{failure_prefix}: {exc}"
                if isinstance(exc, ConfigError):
                    # Model/key configuration errors need a fresh catalog so
                    # the UI can drop a model that expired mid-build.
                    message += " Pick a current model in Course Settings and rebuild."
                    if self._llm is None:
                        with suppress(Exception):
                            self._sync_models()
                self._finish_build(
                    course_id,
                    "failed",
                    message,
                    error=str(exc),
                    usage=self._usage_from_llm(run_llm),
                )
            finally:
                with self._lock:
                    self._cancel_events.pop(course_id, None)

    def start_build(
        self,
        course_id: str,
        model: str,
        thinking: str | None = None,
        batch_size: int | None = None,
        mode: str = "build",
    ) -> bool:
        """Start a build thread with an explicit model unless one is running.

        The model is mandatory: automated callers and the HTTP route must
        choose a live model explicitly instead of silently inheriting the
        saved global default.
        """
        explicit_model = model.strip()
        self._require_gateway_model(explicit_model)
        with self._lock:
            existing = self._threads.get(course_id)
            if existing is not None and existing.is_alive():
                return False
            course_title = course_id
            with suppress(LookupError):
                course_title = self._courses.get(course_id).title
            self._begin_build(course_id, course_title, explicit_model, mode, thinking)
            cancel_event = threading.Event()
            self._cancel_events[course_id] = cancel_event
            thread = threading.Thread(
                target=self._run_build,
                args=(course_id, explicit_model, thinking, batch_size, cancel_event, mode),
                name=f"build-{course_id}",
                daemon=True,
            )
            self._threads[course_id] = thread
            snapshot = self.snapshot(course_id)
            if self._events is not None and snapshot is not None:
                self._events.publish("build.started", snapshot, course_id=course_id)
            thread.start()
        return True

    def is_building(self, course_id: str) -> bool:
        """True while the course's build thread is alive."""
        with self._lock:
            thread = self._threads.get(course_id)
            return thread is not None and thread.is_alive()

    def wait_for_build(self, course_id: str, timeout: float = 30.0) -> None:
        """Join the course's build thread (used by tests)."""
        with self._lock:
            thread = self._threads.get(course_id)
        if thread is not None:
            thread.join(timeout=timeout)

    def request_cancel(self, course_id: str) -> bool:
        """Request cooperative cancellation of a running course build.

        Returns:
            True when a live build thread received the cancel signal.
        """
        running = False
        with self._lock:
            thread = self._threads.get(course_id)
            event = self._cancel_events.get(course_id)
            if thread is not None and thread.is_alive() and event is not None:
                event.set()
                running = True
        if not running:
            return False
        with self._progress_lock:
            entry = self._progress.get(course_id)
            if entry is not None and entry["status"] == "running":
                entry["cancel_requested"] = True
                entry["message"] = "Cancelling build..."
                entry["updated_at"] = utcnow()
        snapshot = self.snapshot(course_id)
        if snapshot is not None:
            # All connected tabs must see cancelling promptly without waiting
            # for the worker's next progress callback or checkpoint.
            self._publish_progress(course_id, snapshot)
        return True

    def active_builds(self) -> list[dict[str, Any]]:
        """Running builds plus recently completed/failed ones for the global dock."""
        now = time.time()
        selected: list[str] = []
        with self._progress_lock:
            for cid, entry in list(self._progress.items()):
                finished_ts = entry.get("finished_ts")
                if (
                    entry["status"] != "running"
                    and finished_ts is not None
                    and now - float(finished_ts) > _BUILD_KEEP_S
                ):
                    self._progress.pop(cid, None)
                    continue
                if entry["status"] == "running" or (
                    finished_ts is not None and now - float(finished_ts) <= _BUILD_RESULT_TTL_S
                ):
                    selected.append(cid)
        return [snap for cid in selected if (snap := self.snapshot(cid)) is not None]


class _BuildProgressReporter:
    """Callable progress sink that also forwards failed/skipped item counts.

    ``CourseBuilder`` only needs the four-argument callable contract, but checks
    for a ``report_counts`` attribute so this manager can receive cumulative
    unique failed/skipped counts without changing the public callback signature.
    """

    def __init__(self, manager: BuildManager, course_id: str) -> None:
        """Bind a reporter to one course's active build."""
        self._manager = manager
        self._course_id = course_id

    def __call__(self, stage: str, completed: int, total: int, message: str) -> None:
        """Forward one stage progress observation to the manager."""
        self._manager._record_build_progress(self._course_id, stage, completed, total, message)

    def report_counts(self, failed: int, skipped: int) -> None:
        """Forward cumulative failed/skipped item counts to the manager."""
        self._manager._record_build_counts(self._course_id, failed, skipped)
