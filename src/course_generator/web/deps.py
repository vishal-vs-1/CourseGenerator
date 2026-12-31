"""Application dependency container and runtime wiring for the web app.

``build_container`` is the composition root: it constructs repositories,
source adapters, processors, worker pools, the runtime LLM wrapper, and the
``BuildManager`` once, and exposes them through an ``AppContainer`` shared by
the router factories, middleware, and lifespan. It also holds the LLM adapter
and model-catalog sync helpers.

Boundaries:
- No HTTP routes, middleware, or serializers live here.
- Concrete adapters are constructed here and injected into the rest of ``web``.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Protocol

from ..config import Settings
from ..courses.build import CourseBuilder
from ..domain.enums import JobState, SourceKind
from ..domain.errors import ConfigError
from ..llm.runtime import RuntimeLLM
from ..pipeline.article_processing import ArticleProcessor
from ..pipeline.asr import (
    SherpaParakeetTranscriber,
    default_model_dir,
)
from ..pipeline.audio_processing import AudioProcessor
from ..pipeline.pdf_processing import PdfProcessor, PyMuPdfReader
from ..pipeline.source_processor import SourceProcessor
from ..pipeline.text_processing import TextProcessor
from ..pipeline.video_processing import Transcriber, VideoProcessor
from ..pipeline.visual import FfmpegKeyframeExtractor, TesseractOcr, VisualAnalyzer
from ..pipeline.worker import Worker
from ..ports.llm import LLMPort
from ..ports.research import Researcher
from ..research.web import WebResearcher
from ..settings_store import load_stored_llm
from ..sources.local import LocalVideoSource
from ..sources.ytdlp import YouTubeSource
from ..storage.db import Database
from ..storage.playlist_batches import PlaylistBatchRepository
from ..storage.repos.build_runs import BuildRunRepository
from ..storage.repositories import (
    CourseRepository,
    ExplanationRepository,
    GatewayModelRepository,
    JobRepository,
    NotesRepository,
    QuestionRepository,
    ReviewDraftRepository,
    SegmentRepository,
    SessionRepository,
    SourceRepository,
    TopicRepository,
)
from .builds import BuildManager
from .events import EventBroker

logger = logging.getLogger(__name__)


class GatewayAdapter(LLMPort, Protocol):
    """LLM adapter that can also list the gateway model catalog."""

    def catalog(self, timeout_s: float | None = None) -> list[dict[str, Any]]:
        """Return raw gateway catalog entries (id, type, capabilities)."""


@dataclass
class AppContainer:
    """Wired runtime dependencies shared by routes, middleware, and lifespan.

    Attributes mirror the long-lived objects created once per ``create_app``
    call; tests keep reaching the same instances through ``app.state``.
    """

    settings: Settings
    db: Database
    courses: CourseRepository
    sources: SourceRepository
    jobs: JobRepository
    segments: SegmentRepository
    notes: NotesRepository
    questions: QuestionRepository
    course_topics: TopicRepository
    playlist_batches: PlaylistBatchRepository
    gateway_models: GatewayModelRepository
    sessions: SessionRepository
    explanations: ExplanationRepository
    youtube: YouTubeSource
    researcher: Researcher | None
    runtime_llm: RuntimeLLM
    active_llm: LLMPort
    builder: CourseBuilder
    builds: BuildManager
    events: EventBroker
    build_runs: BuildRunRepository
    review_drafts: ReviewDraftRepository
    worker: Worker
    subtitle_worker: Worker
    download_worker: Worker
    ml_worker: Worker
    asr_model_dir: Path
    asr_download_state: dict[str, Any]
    asr_download_lock: threading.Lock
    gateway_factory: Callable[..., GatewayAdapter]
    asr_downloader: Callable[..., Any]
    llm_override: LLMPort | None
    sync_gateway_models: Callable[[str | None], tuple[int, int] | None]


def create_run_llm(
    settings: Settings,
    gateway_models: GatewayModelRepository,
    gateway_factory: Callable[..., GatewayAdapter],
    model_override: str | None = None,
    thinking_override: str | None = None,
) -> LLMPort:
    """Resolve an adapter from stored/env settings plus optional run overrides.

    Live request handlers call this with no overrides; each background build
    gets its own adapter so per-build model/thinking overrides never leak
    into concurrent explanation requests or mutate shared runtime state.

    Args:
        settings: App settings supplying env key/model defaults and data dir.
        gateway_models: Persisted gateway catalog repository.
        gateway_factory: Callable constructing the concrete LLM adapter.
        model_override: Per-run model id; falls back to stored then env model.
        thinking_override: Per-run thinking level; falls back to stored/env.

    Returns:
        A configured ``LLMPort`` adapter.

    Raises:
        ConfigError: No gateway key/model is configured or the model is the
            legacy ``stub`` sentinel.
    """
    stored = load_stored_llm(settings.data_dir)
    llm_settings = replace(
        settings.llm,
        model=model_override or stored.model or settings.llm.model,
        thinking_mode=(thinking_override or stored.thinking or settings.llm.thinking_mode),
        api_key_override=stored.api_key or settings.llm.api_key,
    )
    if (
        not llm_settings.api_key
        or not llm_settings.model
        or llm_settings.model == "stub"  # legacy sentinel from old settings files
    ):
        # No demo fallback: every note and question must come from a model.
        raise ConfigError(
            "no gateway key/model configured; open Settings and set the "
            "OpenCode Go key and model before building"
        )
    # No response cache: every structured completion goes live to the
    # gateway, so what you see is always what the current model said.
    # Validation and capability lookups use the persisted catalog when a
    # sync has stored one; otherwise the adapter discovers lazily once.
    stored_catalog = gateway_models.catalog()
    return gateway_factory(llm_settings, known_catalog=stored_catalog if stored_catalog else None)


def sync_gateway_models(
    settings: Settings,
    gateway_models: GatewayModelRepository,
    gateway_factory: Callable[..., GatewayAdapter],
    api_key: str | None = None,
) -> tuple[int, int] | None:
    """Fetch the gateway catalog once and reconcile the stored truth.

    Returns ``(added, removed)`` — or None when no key is configured.
    Only a successful fetch touches the table: a failed fetch never
    wipes the stored list. Raises on fetch failure; callers log or
    convert it.

    Args:
        settings: App settings with stored LLM defaults and data dir.
        gateway_models: Persisted gateway catalog repository.
        gateway_factory: Callable constructing the concrete LLM adapter.
        api_key: Optional key override; None prefers stored then env key.

    Returns:
        ``(added, removed)`` counts, or None when no key is configured.

    Raises:
        Exception: Propagates adapter/catalog fetch failures unchanged.
    """
    if api_key is None:
        stored = load_stored_llm(settings.data_dir)
        api_key = stored.api_key or settings.llm.api_key
    if not api_key:
        return None
    llm_settings = replace(settings.llm, api_key_override=api_key)
    catalog = gateway_factory(llm_settings).catalog(timeout_s=10)
    added, removed = gateway_models.sync(catalog)
    logger.info(
        "gateway model catalog synced: +%d -%d (%d stored)",
        added,
        removed,
        len(gateway_models.model_ids()),
    )
    return added, removed


def build_container(
    settings: Settings,
    *,
    youtube: YouTubeSource | None,
    visual: VisualAnalyzer | None,
    transcriber: Transcriber | None,
    llm: LLMPort | None,
    researcher: Researcher | None,
    gateway_factory: Callable[..., GatewayAdapter],
    asr_downloader: Callable[..., Any],
) -> AppContainer:
    """Wire repositories, adapters, processors, workers, and build state.

    Args:
        settings: App settings for data paths, defaults, and concurrency.
        youtube: YouTube adapter override (tests inject a fake).
        visual: Visual analyzer override; None builds the ffmpeg/OCR analyzer.
        transcriber: ASR hook override; None builds the local Parakeet adapter.
        llm: LLM adapter override for tests; None uses the runtime wrapper.
        researcher: Web reference adapter override.
        gateway_factory: Callable constructing the concrete gateway adapter.
        asr_downloader: Callable performing the ASR model download.

    Returns:
        Fully wired ``AppContainer`` ready for router registration.
    """
    youtube_source = youtube or YouTubeSource(
        cookies_from_browser=settings.yt_dlp_cookies_from_browser,
        cookies_file=settings.yt_dlp_cookies_file,
        proxies=settings.yt_dlp_proxies,
        proxy_rotate_every=settings.yt_dlp_proxy_rotate_every,
        subtitle_reset_s=settings.subtitle_reset_seconds,
    )
    db = Database(settings.db_path)
    courses = CourseRepository(db)
    sources = SourceRepository(db)
    jobs = JobRepository(db)
    segments = SegmentRepository(db)
    notes = NotesRepository(db)
    questions = QuestionRepository(db)
    course_topics = TopicRepository(db)
    playlist_batches = PlaylistBatchRepository(db)
    gateway_models = GatewayModelRepository(db)
    build_runs = BuildRunRepository(db)
    review_drafts = ReviewDraftRepository(db)
    events = EventBroker()

    def resolve_llm(
        model_override: str | None = None,
        thinking_override: str | None = None,
    ) -> LLMPort:
        """Resolve an adapter from stored/env settings plus optional overrides."""
        return create_run_llm(
            settings,
            gateway_models,
            gateway_factory,
            model_override,
            thinking_override,
        )

    def build_llm() -> LLMPort:
        """Resolve the live request-handler adapter from saved/env settings."""
        return resolve_llm()

    runtime_llm = RuntimeLLM(build_llm)
    active_llm: LLMPort = llm or runtime_llm
    active_researcher: Researcher | None = (
        researcher
        if researcher is not None
        else (WebResearcher() if settings.web_research else None)
    )

    def new_builder(run_llm: LLMPort) -> CourseBuilder:
        """Create a builder bound to one LLM adapter (per-run for builds)."""
        return CourseBuilder(
            course_topics,
            notes,
            questions,
            run_llm,
            merge_auto_link=settings.merge_auto_link,
            merge_judge_link=settings.merge_judge_link,
            merge_max_links=settings.merge_max_links,
            outline_mode=settings.outline_mode,
            segments=segments,
            sources=sources,
            courses=courses,
            researcher=active_researcher,
            review_drafts=review_drafts,
        )

    builder = new_builder(active_llm)
    sessions = SessionRepository(db)
    explanations = ExplanationRepository(db)
    # Shared OCR engine for PDF scanned pages and video frame OCR; whether it
    # runs is a PER-COURSE switch (courses.visual_enabled), with
    # settings.visual_enabled only the default for newly created courses.
    ocr_engine = TesseractOcr()
    visual_analyzer = visual or VisualAnalyzer(FfmpegKeyframeExtractor(), ocr_engine)

    def _course_visual_enabled(course_id: str) -> bool:
        """Per-course visual switch lookup for the processors."""
        try:
            return courses.get(course_id).visual_enabled
        except LookupError:
            return False

    def _course_visual_timing(course_id: str) -> str:
        """Per-course OCR timing lookup ("during" inline / "after" deferred)."""
        try:
            return courses.get(course_id).visual_timing
        except LookupError:
            return "after"

    def _course_visual_height(course_id: str) -> int:
        """Per-course video height lookup for the visual pass downloads."""
        try:
            return courses.get(course_id).visual_height
        except LookupError:
            return settings.visual_max_height

    # ASR is local Parakeet via sherpa-onnx (no API quota). The single
    # supported model export is downloaded explicitly from the Settings page
    # (`download_asr_model`); transcription fails with instructions until it
    # is present. Tests may inject a transcriber.
    # The provider/model pair is configured together: CUDA uses the fp32
    # export, CPU accepts fp32 as well (see `_PROVIDER_SUFFIXES`).
    asr_model_dir = (
        Path(settings.asr_model_dir)
        if settings.asr_model_dir
        else default_model_dir(settings.data_dir)
    )
    asr = transcriber or SherpaParakeetTranscriber(
        asr_model_dir,
        provider=settings.asr_provider,
        chunk_seconds=settings.asr_chunk_seconds,
    )
    # Model download runs on a background thread (2.4 GB); status is polled
    # by the Settings page. One download at a time per app instance.
    asr_download_state: dict[str, Any] = {
        "running": False,
        "error": None,
        "bytes_downloaded": 0,
        "total_bytes": 0,
        "started_ts": None,
    }
    asr_download_lock = threading.Lock()

    # Downloads and caption fetches run on parallel worker threads, but the
    # ML-heavy stages (ASR model, OCR subprocesses) serialize behind one lock
    # shared by both processors, so CPU/RAM stay bounded.
    ml_lock = threading.Lock()
    pdf_processor = PdfProcessor(
        sources,
        segments,
        PyMuPdfReader(),
        settings.data_dir,
        ocr=ocr_engine,
        ocr_enabled=_course_visual_enabled,
        ml_lock=ml_lock,
    )
    video_processor = VideoProcessor(
        sources,
        segments,
        {SourceKind.YOUTUBE_VIDEO: youtube_source},
        settings.data_dir,
        visual=visual_analyzer,
        transcriber=asr,
        ml_lock=ml_lock,
        visual_max_height=settings.visual_max_height,
        visual_for_course=_course_visual_enabled,
        visual_timing_for_course=_course_visual_timing,
        visual_height_for_course=_course_visual_height,
    )
    local_video_processor = VideoProcessor(
        sources,
        segments,
        {SourceKind.LOCAL_VIDEO: LocalVideoSource()},
        settings.data_dir,
        visual=visual_analyzer,
        transcriber=asr,
        ml_lock=ml_lock,
        visual_max_height=settings.visual_max_height,
        visual_for_course=_course_visual_enabled,
        visual_timing_for_course=_course_visual_timing,
        visual_height_for_course=_course_visual_height,
    )
    audio_processor = AudioProcessor(sources, segments, asr, ml_lock=ml_lock)
    text_processor = TextProcessor(sources, segments)
    article_processor = ArticleProcessor(sources, segments)
    processor = SourceProcessor(
        sources,
        {
            SourceKind.PDF: pdf_processor,
            SourceKind.YOUTUBE_VIDEO: video_processor,
            SourceKind.LOCAL_VIDEO: local_video_processor,
            SourceKind.AUDIO: audio_processor,
            SourceKind.TEXT_FILE: text_processor,
            SourceKind.WEB_ARTICLE: article_processor,
        },
    )

    def _publish_worker_event(payload: dict[str, Any]) -> None:
        """Forward worker job transitions to SSE subscribers."""
        events.publish("job.updated", payload)

    # One processor, three pools: subtitle workers fetch metadata+captions
    # for every queued video first (pending), media workers front-load
    # audio/video (media_pending), ML workers run transcription/OCR/topics.
    # ``worker`` (all states) remains for tests/manual stage driving.
    worker = Worker(jobs, processor, on_event=_publish_worker_event)
    subtitle_worker = Worker(
        jobs,
        processor,
        states={JobState.PENDING},
        label="subtitles",
        on_event=_publish_worker_event,
    )
    download_worker = Worker(
        jobs,
        processor,
        states={JobState.MEDIA_PENDING},
        label="download",
        on_event=_publish_worker_event,
    )
    ml_worker = Worker(
        jobs,
        processor,
        states={
            JobState.INGESTED,
            JobState.EXTRACTED,
            JobState.ENRICHED,
            JobState.OCR_PENDING,
        },
        label="ml",
        on_event=_publish_worker_event,
    )

    def sync_models(api_key: str | None = None) -> tuple[int, int] | None:
        """Refresh the persisted gateway catalog through the injected adapter."""
        return sync_gateway_models(settings, gateway_models, gateway_factory, api_key=api_key)

    builds = BuildManager(
        settings=settings,
        courses=courses,
        sources=sources,
        gateway_models=gateway_models,
        llm=llm,
        new_llm=resolve_llm,
        new_builder=new_builder,
        sync_models=lambda: sync_models(),
        events=events,
        build_runs=build_runs,
        course_topics=course_topics,
        notes=notes,
        questions=questions,
    )
    return AppContainer(
        settings=settings,
        db=db,
        courses=courses,
        sources=sources,
        jobs=jobs,
        segments=segments,
        notes=notes,
        questions=questions,
        course_topics=course_topics,
        playlist_batches=playlist_batches,
        gateway_models=gateway_models,
        sessions=sessions,
        explanations=explanations,
        youtube=youtube_source,
        researcher=active_researcher,
        runtime_llm=runtime_llm,
        active_llm=active_llm,
        builder=builder,
        builds=builds,
        events=events,
        build_runs=build_runs,
        review_drafts=review_drafts,
        worker=worker,
        subtitle_worker=subtitle_worker,
        download_worker=download_worker,
        ml_worker=ml_worker,
        asr_model_dir=asr_model_dir,
        asr_download_state=asr_download_state,
        asr_download_lock=asr_download_lock,
        gateway_factory=gateway_factory,
        asr_downloader=asr_downloader,
        llm_override=llm,
        sync_gateway_models=sync_models,
    )
