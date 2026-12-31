"""FastAPI application factory for the local course web app.

The React SPA (``/app``, built from ``webui/`` into ``static/spa/``) is the
only frontend; it talks to the JSON API under ``/api/``. This module wires the
app container, lifespan/workers, middleware, exception handlers, and routers;
focused modules under ``web/`` own routes, serializers, progress, media
uploads, and background build state.

Boundaries:
- This module contains no business rules or route bodies.
- Tests call ``create_app`` with a temporary database, workers disabled, and a
  fake ``YouTubeSource``.
"""

from __future__ import annotations

import inspect
import itertools
import logging
import threading
import time
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import Scope

from ..config import LLMSettings, Settings
from ..domain.enums import JobState
from ..domain.errors import ConfigError, CourseGeneratorError, TransientError, ValidationError
from ..llm.gateway import GatewayLLM
from ..logging_setup import configure_logging
from ..pipeline.asr import download_asr_model
from ..pipeline.video_processing import Transcriber
from ..pipeline.visual import VisualAnalyzer
from ..pipeline.worker import Worker
from ..ports.llm import LLMPort
from ..ports.research import Researcher
from ..sources.ytdlp import YouTubeSource
from .deps import AppContainer, GatewayAdapter, build_container
from .media import chunk_finished, register_playlist_items
from .routers import annotations as annotations_routes
from .routers import bookmarks as bookmarks_routes
from .routers import builds as builds_routes
from .routers import courses as courses_routes
from .routers import coverage as coverage_routes
from .routers import curation as curation_routes
from .routers import events as events_routes
from .routers import flashcards as flashcards_routes
from .routers import playlists as playlists_routes
from .routers import quiz as quiz_routes
from .routers import reviews as reviews_routes
from .routers import search as search_routes
from .routers import sessions as sessions_routes
from .routers import settings as settings_routes
from .routers import sources as sources_routes
from .routers import spa as spa_routes
from .routers import storage as storage_routes
from .routers.spa import is_api_request, spa_index_response

logger = logging.getLogger(__name__)

_WEB_DIR = Path(__file__).parent


class _CachedStatic(StaticFiles):
    """Static files that let the browser keep content-hashed build output."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        """Serve one file; files under ``spa/assets`` never change once built."""
        response = await super().get_response(path, scope)
        # Vite puts a content hash in these names, so a new build has new URLs.
        if response.status_code == 200 and Path(path).parts[:2] == ("spa", "assets"):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def create_app(
    settings: Settings | None = None,
    youtube: YouTubeSource | None = None,
    visual: VisualAnalyzer | None = None,
    transcriber: Transcriber | None = None,
    llm: LLMPort | None = None,
    researcher: Researcher | None = None,
) -> FastAPI:
    """Build the web app with its storage, source adapters, and routes.

    Args:
        settings: App settings; None builds from the environment.
        youtube: YouTube adapter override (tests inject a fake).
        visual: Visual analyzer override; None uses settings to decide.
        transcriber: ASR hook override (tests inject a fake).
        llm: LLM adapter override (tests inject a non-stub fake; builds now
            refuse to run on the offline stub).
        researcher: Web reference adapter override; None uses
            ``WebResearcher`` when ``settings.web_research`` is enabled.

    Returns:
        Configured FastAPI application (routes close over the app container).
    """
    settings = settings or Settings.from_env()
    # One log file per session under data/logs/ (see logging_setup).
    configure_logging(settings.data_dir)

    # Resolve these through this module's globals so tests can monkeypatch
    # ``course_generator.web.app.GatewayLLM`` / ``download_asr_model``.
    def _gateway_factory(
        llm_settings: LLMSettings,
        known_catalog: Sequence[Mapping[str, Any]] | None = None,
    ) -> GatewayAdapter:
        """Construct the concrete gateway adapter from the current symbol."""
        return GatewayLLM(llm_settings, known_catalog=known_catalog)

    def _asr_downloader(
        model_dir: Path,
        progress_callback: Callable[[int, int], None] | None = None,
    ) -> Any:
        """Run the ASR model download via the current module symbol.

        Progress is forwarded whenever the resolved callable accepts it; some
        injected stand-ins only take the target directory.
        """
        params = inspect.signature(download_asr_model).parameters
        accepts_progress = "progress_callback" in params or any(
            param.kind is inspect.Parameter.VAR_KEYWORD for param in params.values()
        )
        if accepts_progress:
            return download_asr_model(model_dir, progress_callback=progress_callback)
        return download_asr_model(model_dir)

    container: AppContainer = build_container(
        settings,
        youtube=youtube,
        visual=visual,
        transcriber=transcriber,
        llm=llm,
        researcher=researcher,
        gateway_factory=_gateway_factory,
        asr_downloader=_asr_downloader,
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        """Start the background worker (unless disabled) and clean up on exit."""
        stale = container.build_runs.mark_stale_running_failed()
        if stale:
            logger.info("marked %d stale running build run(s) failed on boot", stale)
        stop = threading.Event()
        threads: list[threading.Thread] = []
        subtitle_threads_live: list[threading.Thread] = []
        download_threads_live: list[threading.Thread] = []
        subtitle_counter = itertools.count(1)
        download_counter = itertools.count(1)

        def _supervise_downloads() -> None:
            """Scale subtitle/media pools to their queues, up to their caps.

            Threads exit on their own after 10 idle seconds; this loop only
            spawns replacements while unclaimed work remains in each state,
            so an idle app carries no download threads at all.
            """

            def scale(
                pool_worker: Worker,
                state: JobState,
                cap: int,
                live: list[threading.Thread],
                counter: Any,
                prefix: str,
            ) -> None:
                live[:] = [thread for thread in live if thread.is_alive()]
                queued = container.jobs.count_by_state(state)
                target = min(max(1, cap), queued)
                while len(live) < target and not stop.is_set():
                    thread = threading.Thread(
                        target=pool_worker.run_forever,
                        args=(stop,),
                        kwargs={"idle_exit_after": 10.0},
                        name=f"{prefix}-worker-{next(counter)}",
                        daemon=True,
                    )
                    thread.start()
                    live.append(thread)
                    logger.info(
                        "%s pool scaled to %d thread(s) (queued=%d, cap=%d)",
                        prefix,
                        len(live),
                        queued,
                        cap,
                    )

            while not stop.is_set():
                scale(
                    container.subtitle_worker,
                    JobState.PENDING,
                    settings.subtitle_threads,
                    subtitle_threads_live,
                    subtitle_counter,
                    "subtitle",
                )
                scale(
                    container.download_worker,
                    JobState.MEDIA_PENDING,
                    settings.download_threads,
                    download_threads_live,
                    download_counter,
                    "download",
                )
                stop.wait(2)

        def _feed_playlist_batches() -> None:
            """Register the next playlist chunk once the current chunk drains.

            One chunk at a time keeps timedtext bursts spaced past its
            ~15-minute quota window (see storage/playlist_batches). When a
            chunk completes and auto-build is enabled, its topics/notes/
            quiz build starts immediately — on its own thread, while the
            next chunk ingests in parallel.
            """
            while not stop.is_set():
                try:
                    for batch in container.playlist_batches.list_incomplete():

                        def _register_chunk(chunk: Any, _cid: str = batch.course_id) -> list[str]:
                            return register_playlist_items(container, _cid, chunk)

                        advanced = container.playlist_batches.advance(
                            batch,
                            register_chunk=_register_chunk,
                            chunk_finished=lambda source_ids: chunk_finished(container, source_ids),
                        )
                        if advanced:
                            container.events.publish(
                                "playlist.batch",
                                {"course_id": batch.course_id, "batch_id": batch.id},
                                course_id=batch.course_id,
                            )
                            logger.info(
                                "playlist batch %s advanced (course %s, next_index=%d/%d)",
                                batch.id,
                                batch.course_id,
                                batch.next_index + batch.batch_size
                                if batch.next_index + batch.batch_size < batch.total
                                else batch.total,
                                batch.total,
                            )
                            # Ingestion only: builds require an explicit model
                            # choice from the learner, never a silent default.
                except Exception:  # keep feeding next tick; failures retry
                    logger.exception("playlist batch feeder tick failed")
                stop.wait(5)

        if settings.workers_enabled:
            # Claims from a previous process are orphaned: release them so
            # queued work resumes now instead of after the lease expires.
            released = container.jobs.release_all_claims()
            if released:
                logger.info("released %d orphaned job claim(s) from previous run", released)
            supervisor = threading.Thread(
                target=_supervise_downloads, name="download-supervisor", daemon=True
            )
            supervisor.start()
            threads.append(supervisor)
            feeder = threading.Thread(
                target=_feed_playlist_batches, name="playlist-feeder", daemon=True
            )
            feeder.start()
            threads.append(feeder)
            for index in range(max(1, settings.ml_threads)):
                thread = threading.Thread(
                    target=container.ml_worker.run_forever,
                    args=(stop,),
                    name=f"ml-worker-{index + 1}",
                    daemon=True,
                )
                thread.start()
                threads.append(thread)
            logger.info(
                "started pools: subtitles (max %d, auto-scaled) + media (max %d, "
                "auto-scaled) + %d ML worker(s) "
                "(visual default=%s, asr=parakeet-local, max_height=%d)",
                settings.subtitle_threads,
                settings.download_threads,
                settings.ml_threads,
                settings.visual_enabled,
                settings.visual_max_height,
            )
        # Reconcile the persisted model catalog once at startup (the Settings
        # dropdown and model validation read it; a failed fetch here keeps
        # the stored list instead of wiping it).
        try:
            container.sync_gateway_models(None)
        except Exception:
            logger.exception("gateway model sync failed at startup; using stored model list")
        yield
        stop.set()
        threads.extend(list(subtitle_threads_live))
        threads.extend(list(download_threads_live))
        if threads:
            # Give in-flight stages a shared grace period to finish and
            # release their claims. If a worker is still busy (long ASR), do
            # not yank the shared connection from under it — the process is
            # exiting anyway and the claim lease will expire for re-claim.
            deadline = time.monotonic() + 30
            for thread in threads:
                thread.join(timeout=max(0.0, deadline - time.monotonic()))
            if any(thread.is_alive() for thread in threads):
                logger.error(
                    "worker(s) still busy at shutdown; leaving claims to expire "
                    "instead of closing the database mid-stage"
                )
                return
        container.db.close()

    app = FastAPI(title="Course Generator", lifespan=lifespan)
    app.state.settings = container.settings
    app.state.db = container.db
    app.state.courses = container.courses
    app.state.sources = container.sources
    app.state.jobs = container.jobs
    app.state.youtube = container.youtube
    app.state.worker = container.worker
    app.state.subtitle_worker = container.subtitle_worker
    app.state.download_worker = container.download_worker
    app.state.ml_worker = container.ml_worker
    app.state.builder = container.builder
    app.state.course_topics = container.course_topics
    app.state.sessions = container.sessions
    app.state.explanations = container.explanations
    app.state.questions = container.questions
    app.state.events = container.events
    app.state.build_runs = container.build_runs
    app.state.review_drafts = container.review_drafts
    app.state.retry_review = container.builds.retry_review_topic
    app.state.start_build = container.builds.start_build
    app.state.is_building = container.builds.is_building
    app.state.wait_for_build = container.builds.wait_for_build
    app.mount("/static", _CachedStatic(directory=str(_WEB_DIR / "static")), name="static")

    def _forbidden() -> Response:
        """CSRF rejection without templates (SPA-only frontend)."""
        return JSONResponse({"detail": "Cross-site request rejected."}, status_code=403)

    @app.middleware("http")
    async def cross_site_guard(request: Request, call_next: Any) -> Response:
        """Reject cross-site state-changing requests (CSRF defence).

        The app has no auth to lean on and ``POST /settings`` overwrites the
        gateway key, so a cross-origin form POST from any visited website
        must not succeed. Modern browsers send ``Sec-Fetch-Site`` and
        ``Origin`` on such requests; same-origin form posts carry our own
        host, and non-browser clients (curl, tests) send neither.
        """
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if request.headers.get("sec-fetch-site") == "cross-site":
                return _forbidden()
            origin = request.headers.get("origin") or request.headers.get("referer")
            if origin:
                origin_host = urlparse(origin).netloc
                if origin_host and origin_host != request.headers.get("host"):
                    return _forbidden()
        response: Response = await call_next(request)
        return response

    @app.middleware("http")
    async def access_log(request: Request, call_next: Any) -> Response:
        """Log one line per request (method, path, status, duration).

        Paths only — never query strings or bodies, so answers and keys in
        form posts stay out of the log.
        """
        started = time.perf_counter()
        response: Response = await call_next(request)
        logger.info(
            "%s %s -> %s (%.0f ms)",
            request.method,
            request.url.path,
            response.status_code,
            (time.perf_counter() - started) * 1000,
        )
        return response

    @app.exception_handler(LookupError)
    async def not_found(request: Request, exc: LookupError) -> Response:
        """Map repository lookups to JSON (API) or the SPA (anything else)."""
        if is_api_request(request):
            return JSONResponse({"detail": str(exc)}, status_code=404)
        return RedirectResponse("/app", status_code=302)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> Response:
        """HTTP errors: preserve detail under /api/; 404 SPA shell otherwise."""
        detail = exc.detail
        if not detail:
            detail = "Not found." if exc.status_code == 404 else str(exc)
        if is_api_request(request):
            return JSONResponse({"detail": detail}, status_code=exc.status_code)
        if exc.status_code == 404:
            # Unknown page: render the SPA's NotFound route with a true 404.
            return spa_index_response(status_code=404)
        return JSONResponse({"detail": detail}, status_code=exc.status_code)

    @app.exception_handler(ValueError)
    async def bad_request(request: Request, exc: ValueError) -> Response:
        """Map domain validation errors (empty title, bad range) to a 400."""
        if is_api_request(request):
            return JSONResponse({"detail": str(exc)}, status_code=400)
        return RedirectResponse("/app", status_code=302)

    @app.exception_handler(ConfigError)
    async def config_error(request: Request, exc: ConfigError) -> Response:
        """Map a missing key/model to a 400 with a fix-it message."""
        if is_api_request(request):
            return JSONResponse({"detail": str(exc)}, status_code=400)
        return RedirectResponse("/app", status_code=302)

    @app.exception_handler(CourseGeneratorError)
    async def expected_error(request: Request, exc: CourseGeneratorError) -> Response:
        """Show expected failures with their real message instead of a bare 500.

        503 means "try again later", 502 means the model sent unusable output,
        and 400 covers problems the user has to fix first.
        """
        status = 400
        if isinstance(exc, TransientError):
            status = 503
        elif isinstance(exc, ValidationError):
            status = 502
        logger.warning("%s %s failed: %s", request.method, request.url.path, exc)
        if is_api_request(request):
            return JSONResponse({"detail": str(exc)}, status_code=status)
        return RedirectResponse("/app", status_code=302)

    app.include_router(spa_routes.build_spa_router())
    app.include_router(courses_routes.build_courses_router(container))
    app.include_router(sources_routes.build_sources_router(container))
    app.include_router(builds_routes.build_builds_router(container))
    app.include_router(quiz_routes.build_quiz_router(container))
    app.include_router(sessions_routes.build_sessions_router(container))
    app.include_router(settings_routes.build_settings_router(container))
    app.include_router(events_routes.build_events_router(container))
    app.include_router(reviews_routes.build_reviews_router(container))
    app.include_router(flashcards_routes.build_flashcards_router(container))
    app.include_router(annotations_routes.build_annotations_router(container))
    app.include_router(coverage_routes.build_coverage_router(container))
    app.include_router(playlists_routes.build_playlists_router(container))
    app.include_router(bookmarks_routes.build_bookmarks_router(container))
    app.include_router(search_routes.build_search_router(container))
    app.include_router(curation_routes.build_curation_router(container))
    app.include_router(storage_routes.build_storage_router(container))
    return app
