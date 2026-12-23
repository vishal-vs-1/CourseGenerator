"""Unit tests for key resolution in settings."""

from pathlib import Path

import pytest

from course_generator.config import LLMSettings


def test_api_key_prefers_the_configured_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "primary")
    monkeypatch.setenv("OC_API_KEY", "alias")

    assert LLMSettings().api_key == "primary"


def test_api_key_falls_back_to_the_oc_alias(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENCODE_API_KEY", raising=False)
    monkeypatch.setenv("OC_API_KEY", "alias")

    assert LLMSettings().api_key == "alias"


def test_api_key_is_none_when_nothing_is_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENCODE_API_KEY", raising=False)
    monkeypatch.delenv("OPENCODE_GO_API_KEY", raising=False)
    monkeypatch.delenv("OC_API_KEY", raising=False)

    assert LLMSettings().api_key is None


def test_api_key_override_wins_over_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "env")

    assert LLMSettings(api_key_override="ui").api_key == "ui"


def test_from_env_reads_pool_and_merge_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from course_generator.config import Settings

    monkeypatch.setenv("COURSE_MERGE_AUTO_LINK", "0.9")
    monkeypatch.setenv("COURSE_MODEL_NOTES", "strong-model")
    monkeypatch.setenv("COURSE_MAX_UPLOAD_MB", "64")
    monkeypatch.setenv("COURSE_SUBTITLE_THREADS", "9")
    monkeypatch.setenv("COURSE_DOWNLOAD_THREADS", "5")
    monkeypatch.setenv("COURSE_ML_THREADS", "2")
    monkeypatch.setenv("COURSE_VISUAL_MAX_HEIGHT", "720")
    # Isolate from any developer .env in the working directory.
    settings = Settings.from_env(dotenv_path=tmp_path / "absent.env")

    assert settings.merge_auto_link == 0.9
    assert settings.llm.task_models["notes"] == "strong-model"
    assert settings.max_upload_bytes == 64 * 1024 * 1024
    assert settings.subtitle_threads == 9
    assert settings.download_threads == 5
    assert settings.ml_threads == 2
    assert settings.visual_max_height == 720


def test_from_env_loads_dotenv_without_overriding_real_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from course_generator.config import Settings

    dotenv = tmp_path / ".env"
    dotenv.write_text("COURSE_DOWNLOAD_THREADS=7\nCOURSE_VISUAL=1\n", encoding="utf-8")
    monkeypatch.delenv("COURSE_DOWNLOAD_THREADS", raising=False)
    monkeypatch.setenv("COURSE_VISUAL", "0")

    settings = Settings.from_env(dotenv_path=dotenv)

    assert settings.download_threads == 7
    assert settings.visual_enabled is False  # real env beats the file


def test_from_env_ignores_malformed_numbers(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from course_generator.config import Settings

    monkeypatch.setenv("COURSE_MERGE_MAX_LINKS", "many")

    settings = Settings.from_env(dotenv_path=tmp_path / "absent.env")

    assert settings.merge_max_links == 3


def test_api_key_go_alias(monkeypatch: pytest.MonkeyPatch) -> None:
    """OPENCODE_GO_API_KEY (the name other Go tools use) is honored."""
    monkeypatch.delenv("OPENCODE_API_KEY", raising=False)
    monkeypatch.delenv("OC_API_KEY", raising=False)
    monkeypatch.setenv("OPENCODE_GO_API_KEY", "go-key")

    assert LLMSettings().api_key == "go-key"


def test_from_env_reads_asr_settings(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from course_generator.config import Settings

    monkeypatch.setenv("COURSE_ASR_PROVIDER", "cuda")
    monkeypatch.setenv("COURSE_ASR_MODEL_DIR", "data/models/parakeet-tdt-0.6b-v2-fp32")
    monkeypatch.setenv("COURSE_ASR_CHUNK_SECONDS", "90")
    monkeypatch.setenv("COURSE_SUBTITLE_RESET_SECONDS", "60")
    monkeypatch.setenv("COURSE_PLAYLIST_BATCH_SIZE", "10")
    monkeypatch.setenv("COURSE_LLM_THINKING_MODE", "high")

    settings = Settings.from_env(dotenv_path=tmp_path / "absent.env")

    assert settings.asr_provider == "cuda"
    assert settings.asr_model_dir is not None
    assert settings.asr_model_dir.endswith("v2-fp32")
    assert settings.asr_chunk_seconds == 90.0
    assert settings.subtitle_reset_seconds == 60.0
    assert settings.playlist_batch_size == 10
    assert settings.llm.thinking_mode == "high"


def test_invalid_asr_provider_falls_back_to_cpu(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from course_generator.config import Settings

    monkeypatch.setenv("COURSE_ASR_PROVIDER", "gpu")
    monkeypatch.delenv("COURSE_ASR_CHUNK_SECONDS", raising=False)

    settings = Settings.from_env(dotenv_path=tmp_path / "absent.env")

    assert settings.asr_provider == "cpu"
    # 30 s is the fixed default chunk length for both CPU and GPU paths.
    assert settings.asr_chunk_seconds == 30.0


def test_web_research_setting_defaults_on_from_env_and_can_be_disabled(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from course_generator.config import Settings

    monkeypatch.delenv("COURSE_WEB_RESEARCH", raising=False)
    enabled = Settings.from_env(dotenv_path=tmp_path / "absent.env")
    assert enabled.web_research is True
    assert Settings().web_research is False  # direct construction stays offline

    monkeypatch.setenv("COURSE_WEB_RESEARCH", "0")
    disabled = Settings.from_env(dotenv_path=tmp_path / "absent.env")
    assert disabled.web_research is False


def test_stored_settings_round_trip(tmp_path: Path) -> None:
    from course_generator.settings_store import load_stored_llm, save_stored_llm

    save_stored_llm(tmp_path, "oc_sk_test", "free-model")

    stored = load_stored_llm(tmp_path)
    assert stored.api_key == "oc_sk_test"
    assert stored.model == "free-model"
