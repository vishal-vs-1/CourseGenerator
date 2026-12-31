"""Unit tests for the real gateway adapter using a mocked HTTP transport."""

import json
import logging

import httpx
import pytest

from course_generator.config import LLMSettings
from course_generator.domain.errors import ConfigError, TransientError
from course_generator.llm.gateway import GatewayLLM, pick_reasoning_effort
from course_generator.llm.prompts import explain_messages
from course_generator.llm.schemas import ExplanationSchema


def make_llm(handler: object, *, discover: bool = True) -> GatewayLLM:
    """Gateway client wired to a mock transport instead of the network.

    Model discovery (``GET /v1/models``) is answered by the wrapper so chat and
    embedding tests only script the endpoints they care about; sleeps are
    stubbed out so retry tests never actually wait.
    """

    def routing(request: httpx.Request) -> httpx.Response:
        if discover and request.url.path.endswith("/v1/models"):
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "test-model"},
                        {"id": "text-embedding-3-small"},
                        {"id": "strong-model"},
                    ]
                },
            )
        return handler(request)  # type: ignore[operator]

    client = httpx.Client(
        transport=httpx.MockTransport(routing),
        base_url="https://gateway.test",
    )
    return GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="test-model"),
        client=client,
        sleep=lambda _seconds: None,
    )


def test_complete_posts_openai_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers["authorization"]
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps({"text": "because"})}}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
            },
        )

    llm = make_llm(handler)
    result = llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "excerpt"),
        schema=ExplanationSchema,
    )

    assert result.text == "because"
    assert str(captured["url"]).endswith("/openai/v1/chat/completions")
    assert captured["auth"] == "Bearer test-key"
    # A non-OpenCode endpoint must never receive our session id.
    assert "x-opencode-session" not in captured["headers"]
    assert captured["body"]["model"] == "test-model"
    assert llm.usage_by_task["explain"]["total_tokens"] == 5


def test_default_llm_timeout_is_five_minutes() -> None:
    """Long model answers get a five-minute client bound, never an infinite wait."""
    assert LLMSettings().timeout_s == 300.0


def test_transport_timeout_reports_client_cause(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A timeout must surface the httpx class, request path, and attempt in logs."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        raise httpx.ReadTimeout("timed out waiting for response", request=request)

    llm = make_llm(handler)
    with caplog.at_level(logging.WARNING), pytest.raises(TransientError) as info:
        llm.complete(
            task="explain",
            prompt_version="v",
            messages=explain_messages("Q?", "A", None, "simple", "x"),
            schema=ExplanationSchema,
        )

    message = str(info.value)
    assert attempts == 3
    assert "ReadTimeout" in message
    assert "POST /openai/v1/chat/completions" in message
    assert "attempt 3/3" in message
    assert "ReadTimeout" in caplog.text
    assert "retrying in" in caplog.text


def test_complete_uses_client_timeout_and_explicit_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Omitted timeout must use the client's configured timeout, not disable it."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    seen: dict[str, dict[str, float | None]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        timeout = request.extensions.get("timeout", {})
        if request.url.path.endswith("/v1/models"):
            seen["models"] = dict(timeout)
            return httpx.Response(200, json={"data": [{"id": "test-model"}]})
        seen["chat"] = dict(timeout)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"text": "ok"})}}]},
        )

    client = httpx.Client(
        transport=httpx.MockTransport(handler),
        base_url="https://gateway.test",
        timeout=httpx.Timeout(7.0),
    )
    llm = GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="test-model"),
        client=client,
        sleep=lambda _seconds: None,
    )

    # Explicit per-request timeout is used for discovery.
    assert llm.models(timeout_s=3.0) == ["test-model"]
    # Completion passes no per-request timeout, so the 7 s client timeout applies.
    result = llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    assert result.text == "ok"
    assert seen["models"] == {"connect": 3.0, "read": 3.0, "write": 3.0, "pool": 3.0}
    assert seen["chat"] == {"connect": 7.0, "read": 7.0, "write": 7.0, "pool": 7.0}


def test_opencode_host_sends_session_header(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["session"] = request.headers.get("x-opencode-session")
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"text": "ok"})}}]},
        )

    client = httpx.Client(transport=httpx.MockTransport(handler), base_url="https://gateway.test")
    llm = GatewayLLM(
        LLMSettings(base_url="https://opencode.ai/inference/go", model="test-model"),
        client=client,
        sleep=lambda _seconds: None,
    )

    llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    assert captured["session"] == "ses_course_generator"


def test_embed_posts_openai_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200, json={"data": [{"embedding": [0.1, 0.2]}, {"embedding": [0.3, 0.4]}]}
        )

    llm = make_llm(handler)

    assert llm.embed(["hello", "world"]) == [[0.1, 0.2], [0.3, 0.4]]
    assert str(captured["url"]).endswith("/openai/v1/embeddings")
    assert captured["body"]["input"] == ["hello", "world"]


def test_rate_limit_is_transient(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": "slow down"})

    llm = make_llm(handler)

    with pytest.raises(TransientError):
        llm.complete(
            task="explain",
            prompt_version="v",
            messages=explain_messages("Q?", "A", None, "simple", "x"),
            schema=ExplanationSchema,
        )


def test_rate_limit_retries_then_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    """429s are retried with the server-provided Retry-After delay."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    attempts = {"n": 0}
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] < 3:
            return httpx.Response(429, headers={"retry-after": "7"}, json={"error": "slow"})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"text": "finally"})}}]},
        )

    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda request: (
                httpx.Response(200, json={"data": [{"id": "test-model"}]})
                if request.url.path.endswith("/v1/models")
                else handler(request)
            )
        ),
        base_url="https://gateway.test",
    )
    llm = GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="test-model"),
        client=client,
        sleep=sleeps.append,
    )

    result = llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    assert result.text == "finally"
    assert attempts["n"] == 3
    assert sleeps == [7.0, 7.0]


def test_unknown_model_fails_fast_with_available_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        raise AssertionError("chat must not be called for an unknown model")

    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda request: (
                httpx.Response(200, json={"data": [{"id": "real-model"}]})
                if request.url.path.endswith("/v1/models")
                else handler(request)
            )
        ),
        base_url="https://gateway.test",
    )
    llm = GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="typo-model"),
        client=client,
        sleep=lambda _seconds: None,
    )

    with pytest.raises(ConfigError, match="unknown model 'typo-model'"):
        llm.complete(
            task="explain",
            prompt_version="v",
            messages=explain_messages("Q?", "A", None, "simple", "x"),
            schema=ExplanationSchema,
        )


def test_models_lists_gateway_ids(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        return httpx.Response(200, json={"data": [{"id": "model-a"}, {"id": "model-b"}]})

    llm = make_llm(handler, discover=False)

    assert llm.models() == ["model-a", "model-b"]
    assert seen["url"].endswith("/v1/models")


def test_resolve_model_prefers_the_task_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    client = httpx.Client(
        transport=httpx.MockTransport(lambda request: httpx.Response(200)),
        base_url="https://gateway.test",
    )
    llm = GatewayLLM(
        LLMSettings(
            base_url="https://gateway.test",
            model="default-model",
            task_models={"notes": "strong-model"},
        ),
        client=client,
    )

    assert llm.resolve_model("notes") == "strong-model"
    assert llm.resolve_model("validation") == "default-model"


def test_prose_is_retried_with_feedback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        if len(calls) == 1:
            # First attempt: the model answers in prose instead of JSON.
            return httpx.Response(
                200, json={"choices": [{"message": {"content": "The answer is 42."}}]}
            )
        return httpx.Response(
            200, json={"choices": [{"message": {"content": json.dumps({"text": "42"})}}]}
        )

    llm = make_llm(handler)
    result = llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    assert result.text == "42"
    assert len(calls) == 2
    # The repair turn contains the validation error and the strict JSON demand.
    assert "ONLY valid JSON" in calls[1]["messages"][-1]["content"]


def test_pick_reasoning_effort_mapping() -> None:
    """Thinking modes map onto each model's advertised effort vocabulary."""
    assert pick_reasoning_effort("off", ["low", "high"]) is None
    assert pick_reasoning_effort("off", ["none", "low"]) == "none"
    assert pick_reasoning_effort("low", []) is None
    assert pick_reasoning_effort("medium", ["low", "high"]) == "high"
    assert pick_reasoning_effort("high", ["xhigh", "max"]) == "xhigh"
    assert pick_reasoning_effort("low", ["minimal"]) == "minimal"


def _go_llm(handler: object, thinking: str) -> GatewayLLM:
    """Gateway on an opencode.ai host with a capability-rich mock catalog."""

    def routing(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/v1/models"):
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "test-model",
                            "type": "chat",
                            "capabilities": {
                                "reasoning": {"supported": True, "effort": ["low", "high"]},
                                "temperature": {"supported": True},
                            },
                        },
                        {"id": "text-embedding-3-small", "type": "embedding"},
                    ]
                },
            )
        return handler(request)  # type: ignore[operator]

    client = httpx.Client(
        transport=httpx.MockTransport(routing),
        base_url="https://opencode.ai",
    )
    return GatewayLLM(
        LLMSettings(base_url="https://opencode.ai", model="test-model", thinking_mode=thinking),
        client=client,
        sleep=lambda _seconds: None,
    )


def test_reasoning_effort_sent_from_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    """Configured thinking maps to the model's closest advertised effort."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200, json={"choices": [{"message": {"content": json.dumps({"text": "ok"})}}]}
        )

    llm = _go_llm(handler, thinking="medium")
    llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    # medium is not advertised; the closest supported level is high.
    assert captured["body"]["reasoning_effort"] == "high"
    # Chat-only model listing for UI dropdowns (embedding entry dropped).
    assert llm.models() == ["test-model"]


def test_reasoning_effort_stripped_and_retried_on_400(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A strict model rejecting reasoning_effort must not hard-fail the call."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        if len(bodies) == 1:
            return httpx.Response(400, json={"error": "unknown field reasoning_effort"})
        return httpx.Response(
            200, json={"choices": [{"message": {"content": json.dumps({"text": "ok"})}}]}
        )

    llm = _go_llm(handler, thinking="high")
    result = llm.complete(
        task="explain",
        prompt_version="v",
        messages=explain_messages("Q?", "A", None, "simple", "x"),
        schema=ExplanationSchema,
    )

    assert result.text == "ok"
    assert bodies[0]["reasoning_effort"] == "high"
    assert "reasoning_effort" not in bodies[1]


def test_question_schema_tolerates_missing_answer() -> None:
    """Live quiz responses may omit `answer`; schema must not fail the response.

    Missing now defaults to "" and the question is dropped individually
    downstream instead of killing the whole topic's quiz set.
    """
    from course_generator.llm.schemas import QuizSchema

    parsed = QuizSchema.model_validate(
        {
            "questions": [
                {
                    "type": "mcq",
                    "prompt": "Why?",
                    "options": ["A", "B"],
                    "explanation": "Because.",
                },
                {
                    "type": "mcq",
                    "prompt": "What?",
                    "options": ["X", "Y"],
                    "correct_answer": "X",
                    "explanation": "Because X.",
                },
            ]
        }
    )

    first, second = parsed.questions
    assert first.answer == ""
    assert second.answer == "X"


def test_content_topics_accept_key_variants() -> None:
    """Models label subtopic lists/claims loosely; we must accept them."""
    from course_generator.llm.schemas import ContentTopicsSchema

    raw = (
        '{"items": [{"title": "Java packages", "summary": "Explains packages.",'
        ' "points": [{"point": "Packages group classes."},'
        ' {"claim": "Imports name them."}]}]}'
    )
    parsed = ContentTopicsSchema.model_validate_json(raw)

    assert len(parsed.topics) == 1
    topic = parsed.topics[0]
    assert topic.title == "Java packages"
    assert [sub.text for sub in topic.subtopics] == [
        "Packages group classes.",
        "Imports name them.",
    ]


def test_content_topics_default_to_no_subtopics() -> None:
    """A topic without subtopics is valid; it still merges via its summary."""
    from course_generator.llm.schemas import ContentTopicsSchema

    parsed = ContentTopicsSchema.model_validate(
        {"topics": [{"title": "Intro", "summary": "Opening material."}]}
    )

    assert parsed.topics[0].subtopics == []


def test_content_subtopic_accepts_lesson_number_and_research_terms() -> None:
    """Fused batch topics echo per-subtopic lesson numbers and lookup requests."""
    from course_generator.llm.schemas import ContentTopicsSchema

    raw = json.dumps(
        {
            "research_terms": ["ServiceLoader"],
            "topics": [
                {
                    "title": "Java Modules",
                    "summary": "Modules and services.",
                    "subtopics": [{"point": "Exports and requires", "lesson": 2}],
                }
            ],
        }
    )
    parsed = ContentTopicsSchema.model_validate_json(raw)

    assert parsed.research_terms == ["ServiceLoader"]
    assert parsed.topics[0].subtopics[0].text == "Exports and requires"
    assert parsed.topics[0].subtopics[0].source == 2


def test_notes_schema_requires_sections_and_rejects_string_sections() -> None:
    """Thin notes and bare string sections are invalid; only examples coerce."""
    from pydantic import ValidationError as PydanticValidationError

    from course_generator.llm.schemas import NotesSchema

    with pytest.raises(PydanticValidationError):
        NotesSchema.model_validate({"topic": "T", "summary": "S"})

    with pytest.raises(PydanticValidationError):
        NotesSchema.model_validate(
            {"topic": "T", "summary": "S", "sections": ["Plain string section"]}
        )

    parsed = NotesSchema.model_validate(
        {
            "topic": "T",
            "summary": "S",
            "sections": [{"heading": "Heading", "body": "Body"}],
            "examples": ["Plain string example"],
        }
    )
    assert parsed.sections[0].heading == "Heading"
    assert parsed.sections[0].body == "Body"
    assert parsed.examples[0].title == "Example"
    assert parsed.examples[0].body == "Plain string example"


def test_merge_batch_schema_accepts_live_model_aliases() -> None:
    """Live batch merges use label/name/src and omit summary; normalize them."""
    from course_generator.llm.schemas import MergeBatchSchema

    raw = (
        '{"topics": [{"key": "T1", "label": "Java Modules",'
        ' "subtopics": [{"name": "Exports and requires", "src": ["src_1"]},'
        ' {"title": "ServiceLoader", "src": "src_2"}]}]}'
    )
    parsed = MergeBatchSchema.model_validate_json(raw)

    item = parsed.topics[0]
    assert item.key == "T1"
    assert item.title == "Java Modules"
    assert item.summary == ""
    assert [sub.text for sub in item.subtopics] == ["Exports and requires", "ServiceLoader"]
    assert item.subtopics[0].covered_by == ["src_1"]
    assert item.subtopics[1].covered_by == ["src_2"]


def test_question_schema_normalizes_type_aliases_and_ignores_refs() -> None:
    """Question types accept common spellings; stray source_ref fields are ignored."""
    from course_generator.llm.schemas import QuestionSchema

    tf = QuestionSchema.model_validate(
        {"type": "true/false", "prompt": "P", "options": [], "answer": "True", "explanation": "E"}
    )
    short = QuestionSchema.model_validate(
        {"type": "short_answer", "prompt": "P", "answer": "x", "explanation": "E"}
    )
    ref_ignored = QuestionSchema.model_validate(
        {
            "type": "multiple-choice",
            "prompt": "P",
            "options": ["a", "b"],
            "answer": "a",
            "explanation": "E",
            "source_ref": {"source_id": "src_1", "kind": "youtube_video", "ts": "1:00"},
        }
    )
    assert tf.type == "truefalse"
    assert short.type == "short"
    assert ref_ignored.type == "mcq"
    assert "source_ref" not in ref_ignored.model_dump()


def test_known_models_validate_without_any_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    """A persisted catalog validates with zero HTTP: unknown rejected outright."""
    monkeypatch.setenv("OPENCODE_API_KEY", "test-key")
    calls: list[str] = []

    def routing(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"text": "ok"})}}]},
        )

    client = httpx.Client(transport=httpx.MockTransport(routing), base_url="https://gateway.test")

    stranger = GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="nope"),
        client=client,
        sleep=lambda _seconds: None,
        known_catalog=[{"id": "test-model"}],
    )
    with pytest.raises(ConfigError, match="unknown model"):
        stranger.complete(
            task="explain",
            prompt_version="v",
            messages=explain_messages("Q?", "A", None, "simple", "x"),
            schema=ExplanationSchema,
        )
    assert calls == []

    known = GatewayLLM(
        LLMSettings(base_url="https://gateway.test", model="test-model"),
        client=client,
        sleep=lambda _seconds: None,
        known_catalog=[{"id": "test-model"}],
    )
    assert (
        known.complete(
            task="explain",
            prompt_version="v",
            messages=explain_messages("Q?", "A", None, "simple", "x"),
            schema=ExplanationSchema,
        ).text
        == "ok"
    )
    assert calls and all("v1/models" not in url for url in calls)
