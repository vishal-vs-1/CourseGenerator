"""OpenCode gateway adapter: OpenAI-compatible HTTP client.

The gateway is just an HTTP API; no OpenCode process runs here. Auth comes from
the user's environment key, and Go plan requests carry a stable session header
(opencode.ai hosts only; arbitrary compatible endpoints never see it).

Transport failures are retried here with exponential backoff honouring
``Retry-After`` (429/5xx/timeouts/network), so callers only ever see domain
errors: ``TransientError`` when retries are exhausted, ``ConfigError`` for
client errors such as an unknown model, and ``ValidationError`` when the model
output never validates.
"""

from __future__ import annotations

import logging
import random
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel
from pydantic import ValidationError as PydanticValidationError

from ..config import LLMSettings
from ..domain.errors import ConfigError, TransientError, ValidationError
from ..ports.llm import Message

logger = logging.getLogger(__name__)

_USER_AGENT = "course-generator/0.1"
_MAX_RETRY_DELAY_S = 300.0
T = TypeVar("T", bound=BaseModel)


def _parse_retry_after(value: str | None) -> float | None:
    """Seconds to wait from a ``Retry-After`` header (delta-seconds or HTTP date)."""
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        when = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return max(0.0, (when - datetime.now(UTC)).total_seconds())


# Thinking-mode -> reasoning-effort preference order for gateways (OpenCode
# Go) whose models each advertise their own effort vocabulary in the live
# catalog. Mirrors the Shorts Generator integration this adapter follows.
_EFFORT_PREFERENCE: dict[str, list[str]] = {
    "low": ["low", "medium", "high", "xhigh", "max"],
    "medium": ["medium", "high", "xhigh", "max", "low"],
    "high": ["high", "xhigh", "max", "medium", "low"],
    "xhigh": ["xhigh", "high", "max", "medium", "low"],
    "max": ["max", "xhigh", "high", "medium", "low"],
}


def pick_reasoning_effort(thinking_mode: str, available: list[str]) -> str | None:
    """Pick the closest supported reasoning effort for a thinking mode.

    Returns None when the model advertises no efforts (nothing is sent) or
    when thinking is off and the model has no explicit "none" effort.
    """
    if not available:
        return None
    mode = (thinking_mode or "off").lower()
    if mode == "off":
        return "none" if "none" in available else None
    if mode in available:
        return mode
    for candidate in _EFFORT_PREFERENCE.get(mode, []):
        if candidate in available:
            return candidate
    return available[0]


class GatewayLLM:
    """``LLMPort`` backed by the OpenCode gateway (or any compatible base URL)."""

    def __init__(
        self,
        settings: LLMSettings,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] | None = None,
        known_catalog: Sequence[Mapping[str, Any]] | None = None,
    ) -> None:
        if settings.api_key is None:
            raise ConfigError(f"missing API key: set {settings.api_key_env} in the environment")
        self._settings = settings
        self._sleep = sleep or time.sleep
        # Completions run concurrently (parallel notes/quiz stages); guard
        # the usage counters so parallel increments never lose counts.
        self._usage_lock = threading.Lock()
        self._client = client or httpx.Client(
            base_url=settings.base_url.rstrip("/"),
            timeout=settings.timeout_s,
        )
        # The session header is an OpenCode-Go requirement; sending a stable
        # session id to arbitrary compatible endpoints would leak it pointlessly.
        headers = {
            "Authorization": f"Bearer {settings.api_key}",
            "User-Agent": _USER_AGENT,
        }
        if self._is_opencode_host:
            headers["x-opencode-session"] = settings.session_id
        # Apply auth headers even to an injected client (tests, custom transport).
        self._client.headers.update(headers)
        # Caller-supplied truth (the persisted gateway catalog): validation
        # and capability lookups use it without any network fetch. None means
        # lazy per-instance discovery on first validated call instead (one
        # fetch at most, so a gateway that cannot list models never slows
        # every completion down).
        if known_catalog is not None:
            self._catalog: list[dict[str, Any]] | None = [dict(item) for item in known_catalog]
            self._known_models: list[str] | None = [
                str(item["id"]) for item in self._catalog if "id" in item
            ]
            self._discovery_done = True
        else:
            self._catalog = None
            self._known_models = None
            self._discovery_done = False
        # Configured thinking level; mapped onto each model's advertised
        # efforts at request time (see pick_reasoning_effort).
        self.thinking_mode = settings.thinking_mode
        # Per-task token usage observed in responses (cost needs pricing data
        # the gateway does not provide here, so tokens are the tracked unit).
        self.usage_by_task: dict[str, dict[str, int]] = {}

    @property
    def _is_opencode_host(self) -> bool:
        """True when the base URL points at an opencode.ai host."""
        host = httpx.URL(self._settings.base_url).host or ""
        return host == "opencode.ai" or host.endswith(".opencode.ai")

    def complete(
        self,
        *,
        task: str,
        prompt_version: str,
        messages: Sequence[Message],
        schema: type[T],
    ) -> T:
        """Request JSON output, retrying with feedback when the model returns prose.

        Args:
            task: Logical task name used for per-task model resolution.
            prompt_version: Version of the prompt builders that produced the
                messages (sent for tracing; every call goes live, nothing
                is cached).
            messages: Conversation to send.
            schema: Pydantic model the response must validate as.

        Returns:
            A validated ``schema`` instance.

        Raises:
            TransientError: Retries exhausted on 429/5xx/timeouts/network, or
                the gateway returned a malformed/empty envelope.
            ConfigError: Unknown model, or the gateway rejected the request.
            ValidationError: Output still invalid after repair attempts.
        """
        model = self.resolve_model(task)
        self._ensure_known_model(model)
        started = time.monotonic()
        logger.debug("llm task=%s model=%s schema=%s", task, model, schema.__name__)
        conversation = [{"role": message.role, "content": message.content} for message in messages]
        payload: dict[str, Any] = {"model": model, "messages": conversation}
        if self._is_opencode_host:
            # JSON mode only: the gateway accepts json_schema but does not
            # enforce property names (observed: "segments5067"), and big
            # schema-constrained prompts hung for minutes. Pydantic validation
            # plus the repair loop remains the enforcement layer.
            payload["response_format"] = {"type": "json_object"}
        # Reasoning effort is capability-gated (mirrors the Shorts Generator
        # OpenCode Go integration): sent only when the live catalog advertises
        # efforts for this model, mapped from the configured thinking level.
        # No max_tokens is ever sent — Go models stop naturally under their
        # large catalog caps, bounded by the request timeout.
        effort = pick_reasoning_effort(
            self.thinking_mode, self.model_capabilities(model).get("reasoning_efforts", [])
        )
        if effort:
            payload["reasoning_effort"] = effort
        last_error = ""
        # Two repair attempts: models often return prose or malformed JSON once.
        for _ in range(3):
            try:
                response = self._request("POST", "/openai/v1/chat/completions", json=payload)
            except ConfigError:
                # A strict gateway may reject optional payload fields. Strip one
                # at a time (reasoning_effort, then json_schema -> json_object)
                # and retry once; a genuine error still propagates.
                if "reasoning_effort" in payload:
                    logger.warning(
                        "gateway rejected reasoning_effort for %s; retrying without it", model
                    )
                    payload.pop("reasoning_effort")
                elif payload.get("response_format", {}).get("type") == "json_schema":
                    logger.warning(
                        "gateway rejected json_schema for %s; falling back to json_object", model
                    )
                    payload["response_format"] = {"type": "json_object"}
                else:
                    raise
                response = self._request("POST", "/openai/v1/chat/completions", json=payload)
            self._record_usage(task, response)
            content = self._chat_content(response)
            try:
                result = schema.model_validate_json(content)
                logger.info(
                    "llm task=%s model=%s schema=%s ok in %.1fs (tokens so far: %d)",
                    task,
                    model,
                    schema.__name__,
                    time.monotonic() - started,
                    self.usage_by_task.get(task, {}).get("total_tokens", 0),
                )
                return result
            except PydanticValidationError as exc:
                last_error = str(exc)
                # Feed the failure back so the model can repair its own output.
                conversation = [
                    *conversation,
                    {"role": "assistant", "content": content},
                    {
                        "role": "user",
                        "content": (
                            f"That response was invalid: {last_error}. "
                            f"Reply again with ONLY valid JSON for {schema.__name__}."
                        ),
                    },
                ]
                payload["messages"] = conversation
        raise ValidationError(f"invalid {schema.__name__} after retries: {last_error}")

    def _fetch_catalog(self, timeout_s: float | None = None) -> list[dict[str, Any]]:
        """Raw gateway model entries (cached after the first successful fetch).

        Raises:
            TransientError: Retries exhausted, or a malformed model list.
        """
        if self._catalog is not None:
            return self._catalog
        response = self._request("GET", "/v1/models", timeout=timeout_s)
        payload = response.json()
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, list):
            raise TransientError("gateway model list response was malformed")
        self._catalog = [item for item in data if isinstance(item, dict)]
        return self._catalog

    def catalog(self, timeout_s: float | None = None) -> list[dict[str, Any]]:
        """Full raw catalog entries (id, type, capabilities) for persistence.

        Used by the startup/refresh sync to store the gateway truth in the
        database; validation and capability lookups then run offline.

        Args:
            timeout_s: Per-request timeout override; None uses the configured
                client timeout.

        Returns:
            Raw entries, in gateway order.

        Raises:
            TransientError: Retries exhausted, or a malformed model list.
        """
        return self._fetch_catalog(timeout_s)

    def models(self, timeout_s: float | None = None) -> list[str]:
        """Chat model ids available on the gateway (GET /v1/models).

        Non-chat entries (embeddings, decisions, images) are dropped so UI
        dropdowns only offer completable models; validation of arbitrary ids
        still uses the full catalog (see ``_ensure_known_model``).

        Args:
            timeout_s: Per-request timeout override; None uses the configured
                client timeout.

        Returns:
            Available chat model ids, in gateway order.

        Raises:
            TransientError: Retries exhausted, or a malformed model list.
        """
        return [
            str(item["id"])
            for item in self._fetch_catalog(timeout_s)
            if "id" in item and str(item.get("type") or "chat").lower() == "chat"
        ]

    def model_capabilities(self, model: str) -> dict[str, Any]:
        """Catalog capabilities for one model; ``{}`` when discovery failed.

        Parses the OpenCode Go shape defensively: ``capabilities.reasoning``
        may be a dict (``supported`` + ``effort`` list) or a bare bool, and
        ``capabilities.temperature`` likewise. Discovery runs at most once
        per adapter instance, so a down models endpoint cannot slow every
        completion down.
        """
        if self._catalog is None and self._discovery_done:
            return {}
        try:
            catalog = self._fetch_catalog()
        except Exception:  # capability lookup is optional, never fatal
            logger.warning("model catalog unavailable; skipping capability gating")
            return {}
        for item in catalog:
            if str(item.get("id")) != model:
                continue
            raw_caps = item.get("capabilities")
            caps: dict[str, Any] = raw_caps if isinstance(raw_caps, dict) else {}
            reasoning = caps.get("reasoning")
            if isinstance(reasoning, dict):
                raw_efforts = reasoning.get("effort")
                efforts = (
                    [str(e).strip().lower() for e in raw_efforts if str(e).strip()]
                    if isinstance(raw_efforts, list)
                    else []
                )
                supported = bool(reasoning.get("supported"))
            elif isinstance(reasoning, bool):
                supported, efforts = reasoning, []
            else:
                supported, efforts = False, []
            temp_cap = caps.get("temperature")
            if isinstance(temp_cap, dict):
                temp_supported = bool(temp_cap.get("supported", True))
            else:
                temp_supported = temp_cap is not False
            return {
                "supports_reasoning": supported,
                "reasoning_efforts": efforts,
                "temperature_supported": temp_supported,
            }
        return {}

    def resolve_model(self, task: str) -> str:
        """Task-specific model id, falling back to the default model.

        Args:
            task: Logical task name (``notes``, ``quiz``, ...).

        Returns:
            The configured model id for the task, or the default model.
        """
        return self._settings.task_models.get(task, self._settings.model)

    def embed_model_name(self) -> str:
        """Configured embedding model (per-task override, then the embed setting).

        Returns:
            The embedding model id to request.
        """
        return self._settings.task_models.get("embed", self._settings.embed_model)

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Embed texts through the same gateway key.

        Args:
            texts: Input strings, one vector per string.

        Returns:
            One embedding vector per input, in order.

        Raises:
            TransientError: Retries exhausted or malformed embeddings payload.
            ConfigError: The embedding model id is unknown to the gateway.
        """
        model = self.embed_model_name()
        self._ensure_known_model(model)
        response = self._request(
            "POST",
            "/openai/v1/embeddings",
            json={"model": model, "input": list(texts)},
        )
        self._record_usage("embed", response)
        payload = response.json()
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, list) or len(data) != len(texts):
            raise TransientError("gateway embeddings response was malformed")
        try:
            return [[float(value) for value in item["embedding"]] for item in data]
        except (KeyError, TypeError, ValueError) as exc:
            raise TransientError("gateway embeddings response was malformed") from exc

    def _ensure_known_model(self, model: str) -> None:
        """Fail fast with the available list when ``model`` does not exist.

        Discovery is best-effort: if the model list cannot be fetched we log
        and proceed (a later request-level error will surface any real typo),
        rather than breaking every call because an auxiliary endpoint is down.
        """
        if self._known_models is not None or self._discovery_done:
            if self._known_models is not None and model not in self._known_models:
                raise ConfigError(
                    f"unknown model {model!r}; available models: "
                    f"{', '.join(self._known_models[:20])}"
                )
            return
        self._discovery_done = True
        try:
            self._known_models = [str(item["id"]) for item in self._fetch_catalog() if "id" in item]
        except Exception as exc:  # discovery is optional, never fatal
            logger.warning("model discovery failed (%s); skipping model validation", exc)
            return
        if model not in self._known_models:
            available = ", ".join(self._known_models[:20]) or "(none)"
            raise ConfigError(f"unknown model {model!r}; available models: {available}")

    def _request(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        timeout: float | None = None,
    ) -> httpx.Response:
        """Send one request, retrying transient transport failures with backoff.

        Args:
            method: HTTP method.
            path: Endpoint path relative to the configured base URL.
            json: JSON body for POSTs, or None.
            timeout: Per-request timeout override in seconds.

        Returns:
            The successful response.

        Raises:
            TransientError: Retries exhausted on 429/5xx/timeouts/network.
            ConfigError: The gateway rejected the request (other 4xx).
        """
        attempts = max(1, self._settings.max_retries)
        last_error = "gateway request failed"
        for attempt in range(attempts):
            request_started = time.monotonic()
            try:
                # Passing timeout=None explicitly to httpx disables the
                # client-level timeout; only override when a caller supplied a
                # per-request timeout (e.g. catalog discovery).
                if timeout is None:
                    if method == "GET":
                        response = self._client.get(path)
                    else:
                        response = self._client.post(path, json=json)
                elif method == "GET":
                    response = self._client.get(path, timeout=timeout)
                else:
                    response = self._client.post(path, json=json, timeout=timeout)
            except (httpx.TimeoutException, httpx.NetworkError, httpx.HTTPError) as exc:
                # Include the exception class so logs distinguish the exact
                # client failure phase (ReadTimeout/ConnectTimeout/PoolTimeout
                # vs protocol/network errors) and the request it happened on.
                last_error = (
                    f"gateway transport error on {method} {path} "
                    f"({type(exc).__name__}: {exc}; attempt {attempt + 1}/{attempts}, "
                    f"{time.monotonic() - request_started:.1f}s elapsed)"
                )
                if attempt + 1 < attempts:
                    self._sleep_before_retry(attempt, None, last_error)
                    continue
                raise TransientError(last_error) from exc
            if response.status_code == 429 or response.status_code >= 500:
                last_error = f"gateway returned {response.status_code} for {method} {path}"
                if attempt + 1 < attempts:
                    self._sleep_before_retry(
                        attempt,
                        _parse_retry_after(response.headers.get("retry-after")),
                        last_error,
                    )
                    continue
                raise TransientError(last_error)
            if response.status_code >= 400:
                # e.g. 404 unknown model: retrying cannot fix configuration.
                raise ConfigError(
                    f"gateway returned {response.status_code} for {method} {path}: "
                    f"{response.text[:200]}"
                )
            return response
        raise TransientError(last_error)  # pragma: no cover - loop always raises or returns

    def _sleep_before_retry(
        self,
        attempt: int,
        retry_after_s: float | None,
        reason: str = "gateway request failed",
    ) -> None:
        """Sleep with exponential backoff + jitter, honouring Retry-After."""
        if retry_after_s is not None:
            delay = min(retry_after_s, _MAX_RETRY_DELAY_S)
        else:
            delay = min(60.0, float(2**attempt)) * random.uniform(0.8, 1.2)
        logger.warning("%s; retrying in %.1fs", reason, delay)
        self._sleep(delay)

    @staticmethod
    def _chat_content(response: httpx.Response) -> str:
        """Extract message content, rejecting malformed/empty envelopes cleanly."""
        payload = response.json()
        choices = payload.get("choices") if isinstance(payload, dict) else None
        if not isinstance(choices, list) or not choices:
            raise TransientError("gateway chat response had no choices")
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise TransientError("gateway chat response had empty content")
        return content

    def _record_usage(self, task: str, response: httpx.Response) -> None:
        """Accumulate token usage reported by the gateway, when present."""
        try:
            usage = response.json().get("usage")
        except ValueError:
            return
        if not isinstance(usage, dict):
            return
        with self._usage_lock:
            totals = self.usage_by_task.setdefault(
                task, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
            )
            for key in totals:
                value = usage.get(key)
                if isinstance(value, int):
                    totals[key] += value
