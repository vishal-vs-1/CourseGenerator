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


def _failure_suffix(failures: tuple[str, ...]) -> str:
    """Build the visible summary of failed topics and their reasons."""
    if not failures:
        return ""
    shown = "; ".join(failures[:5])
    more = f" (+{len(failures) - 5} more)" if len(failures) > 5 else ""
    return f" Failed topics: {shown}{more}"


def _coverage_gap_suffix(gaps: tuple[str, ...]) -> str:
    """Build the explicit summary of unresolved quiz coverage gaps."""
    if not gaps:
        return ""
    shown = "; ".join(gaps[:5])
    more = f" (+{len(gaps) - 5} more)" if len(gaps) > 5 else ""
    return f" Unresolved quiz coverage: {shown}{more}"


def _review_suffix(review: dict[str, Any] | None) -> str:
    """Build the visible summary of a content-review report."""
    if not isinstance(review, dict) or str(review.get("mode") or "off") == "off":
        return ""
    summary = (
        f" Review: {int(review.get('reviewed_topics', 0) or 0)} topics reviewed, "
        f"{int(review.get('issues_corrected', 0) or 0)} issues corrected, "
        f"{int(review.get('unresolved_count', 0) or 0)} require attention."
    )
    blocked = review.get("blocked_topics") or []
    if isinstance(blocked, list) and blocked:
        summary += f" Blocked topics: {len(blocked)}."
    return summary


def _saved_count_suffix(review: dict[str, Any] | None, counts: dict[str, int | None] | None) -> str:
    """Clarify stored note/question totals after blocked-topic rollback.

    A review-blocked topic restores previous content (or removes first-build
    content), so the generated counts in the completion prefix can exceed what
    was actually persisted. This suffix reports the saved totals only when
    review blocked at least one topic.
    """
    if not isinstance(review, dict) or str(review.get("mode") or "off") == "off":
        return ""
    blocked = review.get("blocked_topics") or []
    if not isinstance(blocked, list) or not blocked:
        return ""
    payload = counts or {}
    notes = payload.get("notes_count")
    questions = payload.get("questions_count")
    parts: list[str] = []
    if notes is not None:
        parts.append(f"{int(notes)} notes")
    if questions is not None:
        parts.append(f"{int(questions)} questions")
    if not parts:
        return ""
    return f" Saved after rollback: {', '.join(parts)} ({len(blocked)} blocked topics)."


_BUILD_STAGE_ORDER: tuple[str, ...] = ("extract", "merge", "outline", "notes", "quiz")
_BUILD_REVIEW_STAGE_ORDER: tuple[str, ...] = (
    "extract",
    "merge",
    "outline",
    "notes",
    "quiz",
    "review",
    "repair",
)
_BUILD_STAGE_LABELS: dict[str, str] = {
    "extract": "Extracting topics",
    "merge": "Merging topics",
    "outline": "Ordering outline",
    "notes": "Writing notes",
    "quiz": "Writing quiz",
    "review": "Reviewing content",
    "repair": "Applying corrections",
}
_REGENERATE_STAGE_ORDER: tuple[str, ...] = ("notes", "quiz")
_REGENERATE_REVIEW_STAGE_ORDER: tuple[str, ...] = ("notes", "quiz", "review", "repair")
_REGENERATE_STAGE_LABELS: dict[str, str] = {
    "notes": "Rewriting notes",
    "quiz": "Rewriting quiz",
    "review": "Reviewing content",
    "repair": "Applying corrections",
}
_REVIEW_MODES = frozenset({"off", "standard", "thorough"})
_REVIEW_THINKING_LEVELS = frozenset({"off", "low", "medium", "high", "xhigh"})
_BUILD_RESULT_TTL_S = 25.0
_BUILD_KEEP_S = 600.0


def _stage_plan(entry: dict[str, Any]) -> tuple[tuple[str, ...], dict[str, str]]:
    """Return the ordered stage keys and labels for one progress entry.

    Review-enabled builds append review/repair stages; legacy entries without
    the flag keep the original stage lists so existing progress UIs/tests do
    not see phantom steps.
    """
    reviewing = str(entry.get("review_mode") or "off") != "off"
    if entry.get("mode") == "regenerate":
        order = _REGENERATE_REVIEW_STAGE_ORDER if reviewing else _REGENERATE_STAGE_ORDER
        return order, _REGENERATE_STAGE_LABELS
    order = _BUILD_REVIEW_STAGE_ORDER if reviewing else _BUILD_STAGE_ORDER
    return order, _BUILD_STAGE_LABELS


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
        review_mode: str = "off",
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
                "review_mode": review_mode,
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
            order, _labels = _stage_plan(entry)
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
        review: dict[str, Any] | None = None,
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
                    review=review,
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
            order, labels = _stage_plan(entry)
            current_stage = entry.get("current_stage")

            def _stage_incomplete(key: str) -> bool:
                """True for a started stage that still has work remaining."""
                candidate = stages.get(key)
                if candidate is None:
                    return False
                stage_total = int(candidate.get("total") or 0)
                return stage_total > 0 and int(candidate.get("done") or 0) < stage_total

            if status == "running" and (
                not current_stage or not _stage_incomplete(str(current_stage))
            ):
                # The last callback may have completed one parallel stage (for
                # example quiz) while its sibling is still writing notes.
                # Never report a finished stage as the one currently working on;
                # prefer the most recently updated incomplete stage.
                incomplete = [(key, stages[key]) for key in order if _stage_incomplete(key)]
                if incomplete:
                    current_stage, _ = max(
                        incomplete,
                        key=lambda pair: (
                            float(pair[1].get("updated_ts") or 0),
                            order.index(pair[0]),
                        ),
                    )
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
                elif done > 0 or current_stage == key or (status == "running" and total > 0):
                    # A started but not-yet-finished stage is running even
                    # before its first work unit commits (parallel notes/quiz).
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
            message = str(entry["message"])
            if (
                status == "running"
                and current_stage
                and str(current_stage) != str(entry.get("current_stage"))
                and current_item is not None
            ):
                # The displayed active stage switched to the still-running
                # sibling; use its latest message instead of the finished one.
                active_message = str(current_item.get("message") or "")
                if active_message:
                    message = active_message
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
                "message": message,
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

    def _require_reviewer_model(self, model: str) -> None:
        """Refuse an unavailable reviewer override model before starting a build."""
        explicit_model = model.strip()
        if not explicit_model or explicit_model == "stub":
            raise ConfigError(
                "select a valid reviewer model in Settings, or clear the override "
                "to reuse the build model"
            )
        if self._llm is not None:  # tests inject a deterministic adapter
            return
        catalog = self._gateway_models.model_ids()
        if catalog and explicit_model not in catalog:
            preview = ", ".join(catalog[:12])
            more = ", ..." if len(catalog) > 12 else ""
            raise ConfigError(
                f"reviewer model {explicit_model!r} is not available on the gateway; "
                f"choose a current model in Settings (available: {preview}{more})"
            )

    def _resolve_review_config(
        self,
        build_model: str,
        *,
        review_mode: str,
        reviewer_model: str,
        reviewer_thinking: str,
    ) -> tuple[str, str, str]:
        """Resolve effective review mode, reviewer model, and reviewer thinking.

        Request overrides win, then explicitly stored settings; when nothing is
        stored review stays disabled so existing callers are unaffected. An
        empty reviewer model reuses the build model, and an empty reviewer
        thinking reuses the build thinking level.
        """
        stored = load_stored_llm(self._settings.data_dir)
        requested_mode = (review_mode or "").strip().lower()
        if requested_mode:
            if requested_mode not in _REVIEW_MODES:
                raise ConfigError("review_mode must be one of: off, standard, thorough")
            effective_mode = requested_mode
        else:
            stored_mode = (stored.review_mode or "").strip().lower()
            effective_mode = stored_mode if stored_mode in _REVIEW_MODES else "off"
        if effective_mode == "off":
            return "off", build_model, ""
        requested_reviewer = (reviewer_model or "").strip()
        stored_reviewer = (stored.reviewer_model or "").strip()
        effective_reviewer = requested_reviewer or stored_reviewer or build_model
        if effective_reviewer != build_model:
            self._require_reviewer_model(effective_reviewer)
        requested_thinking = (reviewer_thinking or "").strip().lower()
        stored_thinking = (stored.reviewer_thinking or "").strip().lower()
        if requested_thinking:
            if requested_thinking not in _REVIEW_THINKING_LEVELS:
                raise ConfigError("reviewer_thinking must be one of: off, low, medium, high, xhigh")
            effective_thinking = requested_thinking
        elif stored_thinking in _REVIEW_THINKING_LEVELS:
            effective_thinking = stored_thinking
        else:
            effective_thinking = ""
        return effective_mode, effective_reviewer, effective_thinking

    def _run_build(
        self,
        course_id: str,
        model: str | None = None,
        thinking: str | None = None,
        batch_size: int | None = None,
        cancel_event: threading.Event | None = None,
        mode: str = "build",
        review_mode: str = "off",
        reviewer_model: str = "",
        reviewer_thinking: str = "",
    ) -> None:
        with self._execution_lock:
            run_llm: LLMPort | None = None
            try:
                # Dedicated adapter + builder per build: live request handlers
                # keep using runtime_llm/saved settings even while a build runs
                # with its own model/thinking override.
                primary_llm = self._llm if self._llm is not None else self._new_llm(model, thinking)
                run_llm = primary_llm
                effective_reviewer_model = reviewer_model or (model or "")
                effective_reviewer_thinking = reviewer_thinking or (thinking or "")
                if review_mode != "off" and self._llm is None:
                    same_as_primary = effective_reviewer_model == (
                        model or ""
                    ) and effective_reviewer_thinking == (thinking or "")
                    if not same_as_primary:
                        # Route review/repair/verify calls to a dedicated
                        # adapter so reviewer model/thinking stay independent.
                        from ..review.routing import RoutedReviewLLM

                        reviewer_llm = self._new_llm(
                            effective_reviewer_model or None,
                            effective_reviewer_thinking or None,
                        )
                        run_llm = RoutedReviewLLM(primary_llm, reviewer_llm)
                run_builder = self._new_builder(run_llm)
                if review_mode != "off":
                    configure = getattr(run_builder, "configure_review", None)
                    if callable(configure):
                        configure(review_mode, effective_reviewer_model)
                    else:
                        set_mode = getattr(run_builder, "set_review_mode", None)
                        if callable(set_mode):
                            set_mode(review_mode)
                progress = _BuildProgressReporter(self, course_id)
                logger.info(
                    "build %s (%s) with overrides model=%s thinking=%s review=%s",
                    course_id,
                    mode,
                    model or "(saved)",
                    thinking or "(saved)",
                    review_mode,
                )
                if mode == "regenerate":
                    logger.info("regenerate build %s started in background", course_id)
                    report = run_builder.regenerate(
                        course_id,
                        progress=progress,
                        cancelled=cancel_event.is_set if cancel_event is not None else None,
                    )
                    counts = self._course_counts(course_id)
                    self._finish_build(
                        course_id,
                        "complete",
                        f"Regenerate complete: {report.topics} topics kept, "
                        f"{report.notes} notes and {report.questions} questions rewritten."
                        + _failure_suffix(report.failures)
                        + _coverage_gap_suffix(report.coverage_gaps)
                        + _review_suffix(report.review)
                        + _saved_count_suffix(report.review, counts),
                        usage=self._usage_from_llm(run_llm),
                        counts=counts,
                        review=report.review,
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
                counts = self._course_counts(course_id)
                self._finish_build(
                    course_id,
                    "complete",
                    f"Build complete: {report.topics} topics, {report.notes} notes, "
                    f"{report.questions} questions."
                    + _failure_suffix(report.failures)
                    + _coverage_gap_suffix(report.coverage_gaps)
                    + _review_suffix(report.review)
                    + _saved_count_suffix(report.review, counts),
                    usage=self._usage_from_llm(run_llm),
                    counts=counts,
                    review=report.review,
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
        review_mode: str = "",
        reviewer_model: str = "",
        reviewer_thinking: str = "",
    ) -> bool:
        """Start a build thread with an explicit model unless one is running.

        The model is mandatory: automated callers and the HTTP route must
        choose a live model explicitly instead of silently inheriting the
        saved global default. Review overrides apply to this run only; empty
        values fall back to explicitly stored review settings, and builds with
        no stored or requested review mode stay disabled.
        """
        explicit_model = model.strip()
        self._require_gateway_model(explicit_model)
        effective_review_mode, effective_reviewer_model, effective_reviewer_thinking = (
            self._resolve_review_config(
                explicit_model,
                review_mode=review_mode,
                reviewer_model=reviewer_model,
                reviewer_thinking=reviewer_thinking,
            )
        )
        with self._lock:
            existing = self._threads.get(course_id)
            if existing is not None and existing.is_alive():
                return False
            course_title = course_id
            with suppress(LookupError):
                course_title = self._courses.get(course_id).title
            self._begin_build(
                course_id,
                course_title,
                explicit_model,
                mode,
                thinking,
                review_mode=effective_review_mode,
            )
            cancel_event = threading.Event()
            self._cancel_events[course_id] = cancel_event
            thread = threading.Thread(
                target=self._run_build,
                args=(
                    course_id,
                    explicit_model,
                    thinking,
                    batch_size,
                    cancel_event,
                    mode,
                    effective_review_mode,
                    effective_reviewer_model,
                    effective_reviewer_thinking,
                ),
                name=f"build-{course_id}",
                daemon=True,
            )
            self._threads[course_id] = thread
            snapshot = self.snapshot(course_id)
            if self._events is not None and snapshot is not None:
                self._events.publish("build.started", snapshot, course_id=course_id)
            thread.start()
        return True

    def retry_review_topic(
        self,
        course_id: str,
        topic_id: str,
        *,
        model: str = "",
        review_mode: str = "",
        reviewer_model: str = "",
        reviewer_thinking: str = "",
    ) -> dict[str, Any]:
        """Re-review one saved topic draft synchronously and promote it on pass.

        Args:
            course_id: Course owning the topic and draft.
            topic_id: Topic whose saved draft should be re-reviewed.
            model: Optional primary model override; falls back to the stored
                model then the configured settings model.
            review_mode: Optional review mode override; falls back to stored
                settings and must not resolve to ``off``.
            reviewer_model: Optional reviewer model override.
            reviewer_thinking: Optional reviewer thinking override.

        Returns:
            The builder's retry result dict (note/questions are domain objects
            when promotion succeeds; the HTTP layer serializes them).

        Raises:
            LookupError: Unknown course/topic or missing review draft.
            ConfigError: No usable model/key or content review is disabled.
        """
        self._courses.get(course_id)
        stored = load_stored_llm(self._settings.data_dir)
        build_model = (
            (model or "").strip()
            or (stored.model or "").strip()
            or (self._settings.llm.model or "").strip()
        )
        effective_mode, effective_reviewer_model, effective_reviewer_thinking = (
            self._resolve_review_config(
                build_model,
                review_mode=review_mode,
                reviewer_model=reviewer_model,
                reviewer_thinking=reviewer_thinking,
            )
        )
        if effective_mode == "off":
            raise ConfigError("content review is disabled")
        with self._execution_lock:
            primary_llm = (
                self._llm if self._llm is not None else self._new_llm(build_model or None, None)
            )
            run_llm = primary_llm
            if self._llm is None and (
                effective_reviewer_model != build_model or bool(effective_reviewer_thinking)
            ):
                # Route review/repair/verify calls to a dedicated adapter so the
                # reviewer model/thinking override stays independent.
                from ..review.routing import RoutedReviewLLM

                reviewer_llm = self._new_llm(
                    effective_reviewer_model or None,
                    effective_reviewer_thinking or None,
                )
                run_llm = RoutedReviewLLM(primary_llm, reviewer_llm)
            run_builder = self._new_builder(run_llm)
            configure = getattr(run_builder, "configure_review", None)
            if callable(configure):
                configure(effective_mode, effective_reviewer_model)
            else:
                set_mode = getattr(run_builder, "set_review_mode", None)
                if callable(set_mode):
                    set_mode(effective_mode)
            return run_builder.retry_review_topic(course_id, topic_id)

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
