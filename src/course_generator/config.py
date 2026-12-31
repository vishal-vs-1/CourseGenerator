"""Application settings.

Settings are frozen dataclasses loaded once at startup and injected into the app
factory. Values come from environment variables (optionally seeded from a local
``.env`` file) with local-first defaults. Secrets are never stored in the
settings object: only the *name* of the environment variable that holds the key.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)

_TRUE_VALUES = {"1", "true", "yes", "on"}
_FALSE_VALUES = {"0", "false", "no", "off"}


def _load_dotenv(path: Path) -> None:
    """Seed missing environment variables from a ``KEY=VALUE`` file.

    Existing real environment variables always win, so launching with explicit
    shell variables still overrides the file. Malformed lines are ignored.
    """
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        name, _, value = stripped.partition("=")
        name = name.strip().removeprefix("export ").strip()
        value = value.strip().strip('"').strip("'")
        if name:
            os.environ.setdefault(name, value)


def _env_bool(name: str, default: bool) -> bool:
    """Parse a boolean environment variable, warning on unrecognised values."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if normalized in _TRUE_VALUES:
        return True
    if normalized in _FALSE_VALUES:
        return False
    # A typo like COURSE_VISUAL=enabled must not silently mean False.
    logger.warning(
        "environment variable %s=%r is not a recognised boolean; using %s",
        name,
        raw,
        default,
    )
    return default


def _env_float(name: str, default: float) -> float:
    """Parse a float environment variable, falling back with a warning."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return float(raw)
    except ValueError:
        logger.warning("environment variable %s=%r is not a number; using %s", name, raw, default)
        return default


def _env_int(name: str, default: int) -> int:
    """Parse an integer environment variable, falling back with a warning."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError:
        logger.warning("environment variable %s=%r is not an integer; using %s", name, raw, default)
        return default


def _env_choice(name: str, default: str, choices: tuple[str, ...]) -> str:
    """Parse a constrained string environment variable, falling back with a warning."""
    raw = os.environ.get(name)
    if raw is None:
        return default
    value = raw.strip().lower()
    if value in choices:
        return value
    logger.warning(
        "environment variable %s=%r is not one of %s; using %s",
        name,
        raw,
        list(choices),
        default,
    )
    return default


@dataclass(frozen=True)
class LLMSettings:
    """Gateway connection settings; the key itself stays in the environment."""

    base_url: str = "https://opencode.ai/inference/go"
    api_key_env: str = "OPENCODE_API_KEY"
    session_id: str = "ses_course_generator"
    # Long model answers can legitimately take minutes; keep a finite bound
    # (and real timeout diagnostics) instead of disabling timeouts altogether.
    timeout_s: float = 300.0
    max_retries: int = 3
    model: str = ""
    embed_model: str = "text-embedding-3-small"
    # Reasoning/thinking level sent to the gateway when the selected model
    # advertises efforts ("off" sends nothing unless the model offers an
    # explicit "none"). Mapping onto each model's own vocabulary happens
    # in the gateway (see pick_reasoning_effort).
    thinking_mode: str = "off"
    task_models: dict[str, str] = field(default_factory=dict)
    # Filled from the local settings file the web UI writes; takes precedence
    # over the environment so users can enter the key without touching Windows.
    api_key_override: str | None = None

    @property
    def api_key(self) -> str | None:
        """Read the key lazily so importing config never requires a secret.

        Precedence: UI-saved override, then the configured env var, then
        the ``OPENCODE_GO_API_KEY`` alias (the name other OpenCode Go
        tools use), then the legacy ``OC_API_KEY`` alias.
        """
        return (
            self.api_key_override
            or os.environ.get(self.api_key_env)
            or os.environ.get("OPENCODE_GO_API_KEY")
            or os.environ.get("OC_API_KEY")
        )


@dataclass(frozen=True)
class Settings:
    """Everything the app needs to locate its data and talk to the gateway."""

    data_dir: Path = Path("data")
    db_path: Path = Path("data/course.db")
    llm: LLMSettings = field(default_factory=LLMSettings)
    workers_enabled: bool = True
    # Stage pools: subtitle workers fetch metadata+captions for every queued
    # video first; media workers front-load audio/video; ML workers run
    # ASR/OCR/topic stages (serialized behind a lock in the web wiring).
    subtitle_threads: int = 3
    download_threads: int = 2
    ml_threads: int = 2
    visual_enabled: bool = False
    # Server-level default for new courses' OCR timing (see Course).
    visual_timing: str = "after"
    # Seconds subtitle attempts stay latched off after a timedtext 429
    # (measured quota window ~15 min); attempts then resume automatically.
    subtitle_reset_seconds: float = 900.0
    # Playlist registration chunk size; 0 registers the whole selection at
    # once. With batches, the next chunk registers only when the current
    # chunk's jobs finish — spacing timedtext bursts past its ~15-min quota
    # window so every batch can secure captions (see playlist_batches).
    playlist_batch_size: int = 0
    # ASR execution: "cpu" runs the int8 export (default), "cuda" runs the
    # fp32 export on the GPU. The fp16 export is unusable (sherpa's
    # transducer decoder expects fp32) and dynamic-int8 ops are not
    # CUDA-accelerated, so only these two combinations are supported.
    asr_provider: str = "cpu"
    # Explicit model directory; None means data/models/<default v3 int8>.
    asr_model_dir: str | None = None
    # Chunk length. 30 s measured fast on CPU and GPU (GPU ~0.3 s/chunk with
    # stable VRAM on a 4 GB card); at 120 s repeat GPU decodes degrade ~8x
    # under VRAM pressure.
    asr_chunk_seconds: float = 30.0
    # Cap for the low-res visual-pass download (480p keeps OCR cheap).
    visual_max_height: int = 480
    # Optional yt-dlp browser cookies (e.g. "chrome") to pass YouTube's
    # bot-check under parallel load; None disables (default).
    yt_dlp_cookies_from_browser: str | None = None
    # Optional cookies.txt (Netscape format) exported from the browser.
    yt_dlp_cookies_file: str | None = None
    # Optional yt-dlp proxy pool (comma-separated URLs), rotated every
    # yt_dlp_proxy_rotate_every invocations; empty = direct connection.
    yt_dlp_proxies: tuple[str, ...] = ()
    yt_dlp_proxy_rotate_every: int = 4
    # Merge thresholds (LLD §7.7): above auto-link, similars link without the
    # LLM judge; the band between judge and auto is adjudicated by the model.
    merge_auto_link: float = 0.88
    merge_judge_link: float = 0.75
    merge_max_links: int = 3
    # Outline ordering: "deterministic" (default, safe) or "llm" (validated
    # permutation proposal with deterministic fallback).
    outline_mode: str = "deterministic"
    # Questions seen within this many recent sessions are excluded from new ones.
    no_repeat_sessions: int = 3
    # A topic is weak only when it has at least one currently missed question
    # and attempted-question accuracy below this percentage (configurable).
    weak_topic_accuracy_pct: float = 90.0
    # Optional keyless web reference lookups during topic extraction. Disabled
    # on direct Settings construction (offline tests); env-loaded settings
    # enable it by default (COURSE_WEB_RESEARCH=0 turns it off).
    web_research: bool = False
    # Hard cap for uploaded PDFs/videos, streamed to disk in the web layer.
    max_upload_bytes: int = 512 * 1024 * 1024

    @classmethod
    def from_env(cls, dotenv_path: Path | None = None) -> Settings:
        """Build settings from environment variables with local defaults.

        A ``.env`` file in the working directory seeds variables that are not
        already set; pass ``dotenv_path`` to load a specific file instead.

        Args:
            dotenv_path: Explicit ``.env`` file to load; None means ``./.env``.

        Returns:
            Fully resolved settings, including the ASR model, merge
            thresholds, outline mode, and upload cap from their env vars.
        """
        _load_dotenv(dotenv_path if dotenv_path is not None else Path.cwd() / ".env")
        data_dir = Path(os.environ.get("COURSE_DATA_DIR", "data"))
        task_models: dict[str, str] = {}
        for task in ("segmentation", "merge", "notes", "quiz", "validation", "explain", "embed"):
            value = os.environ.get(f"COURSE_MODEL_{task.upper()}")
            if value:
                task_models[task] = value
        return cls(
            data_dir=data_dir,
            db_path=Path(os.environ.get("COURSE_DB_PATH", data_dir / "course.db")),
            llm=LLMSettings(
                base_url=os.environ.get("OPENCODE_BASE_URL", LLMSettings.base_url),
                timeout_s=_env_float("COURSE_LLM_TIMEOUT_S", LLMSettings.timeout_s),
                max_retries=_env_int("COURSE_LLM_MAX_RETRIES", LLMSettings.max_retries),
                model=os.environ.get("COURSE_LLM_MODEL", ""),
                embed_model=os.environ.get("COURSE_EMBED_MODEL", "text-embedding-3-small"),
                thinking_mode=_env_choice(
                    "COURSE_LLM_THINKING_MODE", "off", ("off", "low", "medium", "high", "xhigh")
                ),
                task_models=task_models,
            ),
            workers_enabled=_env_bool("COURSE_WORKERS", True),
            subtitle_threads=max(
                1, _env_int("COURSE_SUBTITLE_THREADS", _env_int("COURSE_WORKER_THREADS", 3))
            ),
            download_threads=max(1, _env_int("COURSE_DOWNLOAD_THREADS", 2)),
            ml_threads=max(1, _env_int("COURSE_ML_THREADS", 2)),
            visual_enabled=_env_bool("COURSE_VISUAL", False),
            visual_timing=_env_choice("COURSE_VISUAL_TIMING", "after", ("during", "after")),
            subtitle_reset_seconds=max(0.0, _env_float("COURSE_SUBTITLE_RESET_SECONDS", 900.0)),
            playlist_batch_size=max(0, _env_int("COURSE_PLAYLIST_BATCH_SIZE", 0)),
            asr_provider=_env_choice("COURSE_ASR_PROVIDER", "cpu", ("cpu", "cuda")),
            asr_model_dir=os.environ.get("COURSE_ASR_MODEL_DIR") or None,
            asr_chunk_seconds=max(10.0, _env_float("COURSE_ASR_CHUNK_SECONDS", 30.0)),
            visual_max_height=_env_int("COURSE_VISUAL_MAX_HEIGHT", 480),
            yt_dlp_cookies_from_browser=(
                os.environ.get("COURSE_YTDLP_COOKIES_FROM_BROWSER") or None
            ),
            yt_dlp_cookies_file=(os.environ.get("COURSE_YTDLP_COOKIES_FILE") or None),
            yt_dlp_proxies=tuple(
                p.strip()
                for p in os.environ.get("COURSE_YTDLP_PROXIES", "").split(",")
                if p.strip()
            ),
            yt_dlp_proxy_rotate_every=max(1, _env_int("COURSE_YTDLP_PROXY_ROTATE_EVERY", 4)),
            merge_auto_link=_env_float("COURSE_MERGE_AUTO_LINK", 0.88),
            merge_judge_link=_env_float("COURSE_MERGE_JUDGE_LINK", 0.75),
            merge_max_links=_env_int("COURSE_MERGE_MAX_LINKS", 3),
            outline_mode=(os.environ.get("COURSE_OUTLINE_MODE") or "deterministic").lower(),
            no_repeat_sessions=_env_int("COURSE_NO_REPEAT_SESSIONS", 3),
            weak_topic_accuracy_pct=max(
                0.0, min(100.0, _env_float("COURSE_WEAK_TOPIC_THRESHOLD", 90.0))
            ),
            web_research=_env_bool("COURSE_WEB_RESEARCH", True),
            max_upload_bytes=_env_int("COURSE_MAX_UPLOAD_MB", 512) * 1024 * 1024,
        )
