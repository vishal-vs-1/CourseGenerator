"""Unit tests for the keyless web reference adapter (offline mock transport)."""

import httpx

from course_generator.research.web import WebResearcher


def _researcher(handler: object) -> WebResearcher:
    client = httpx.Client(
        transport=httpx.MockTransport(handler),  # type: ignore[arg-type]
        base_url="https://web.test",
    )
    return WebResearcher(client=client)


def test_lookup_uses_duckduckgo_abstract_and_related_topics() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["host"] = request.url.host
        seen["q"] = request.url.params.get("q", "")
        return httpx.Response(
            200,
            json={
                "Heading": "Java (programming language)",
                "AbstractText": "Java is a high-level programming language.",
                "RelatedTopics": [
                    {"Text": "Java (programming language) Category"},
                    {"Text": "JVM programming languages"},
                ],
            },
        )

    note = _researcher(handler).lookup("java programming")

    assert seen == {"host": "api.duckduckgo.com", "q": "java programming"}
    assert "Java (programming language)" in note
    assert "Java is a high-level programming language." in note
    assert "Category" not in note
    assert "JVM programming languages" in note


def test_lookup_falls_back_to_stack_exchange_titles_and_tags() -> None:
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host or "")
        if request.url.host == "api.duckduckgo.com":
            return httpx.Response(200, json={"Heading": "", "AbstractText": ""})
        return httpx.Response(
            200,
            json={
                "items": [
                    {
                        "title": "Java ServiceLoader &amp; classloaders",
                        "tags": ["java", "serviceloader"],
                    }
                ]
            },
        )

    note = _researcher(handler).lookup("ServiceLoader")

    assert hosts == ["api.duckduckgo.com", "api.stackexchange.com"]
    assert "Java ServiceLoader & classloaders" in note
    assert "java, serviceloader" in note


def test_lookup_is_fail_open_on_http_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "down"})

    assert _researcher(handler).lookup("anything") == ""


def test_reference_disambiguates_technical_subject_with_context() -> None:
    queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        query = request.url.params.get("q", "")
        if request.url.host == "api.duckduckgo.com":
            queries.append(query)
            if "programming" in query:
                return httpx.Response(
                    200,
                    json={
                        "Heading": "Java (programming language)",
                        "AbstractText": "Java is a high-level programming language.",
                    },
                )
            return httpx.Response(200, json={})
        return httpx.Response(200, json={"items": []})

    reference = _researcher(handler).reference(
        "java",
        "Java classes, objects, methods, and constructors make up the programming model.",
    )

    assert "java programming" in queries
    assert "Java (programming language)" in reference
    assert "Java is a high-level programming language." in reference


def test_reference_empty_context_and_subject_makes_no_requests() -> None:
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        raise AssertionError("no request expected")

    assert _researcher(handler).reference("   ", "the and for of in on") == ""


def test_reference_without_subject_infers_query_from_context_terms() -> None:
    """Generic/empty course titles still get a reference from content terms."""
    queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        query = request.url.params.get("q", "")
        if request.url.host == "api.duckduckgo.com":
            queries.append(query)
            if "programming" in query:
                return httpx.Response(
                    200,
                    json={
                        "Heading": "Java (programming language)",
                        "AbstractText": "Java is a high-level programming language.",
                    },
                )
            return httpx.Response(200, json={})
        return httpx.Response(200, json={"items": []})

    reference = _researcher(handler).reference(
        "   ",
        "Java classes and objects with methods and constructors in a programming model.",
    )

    assert "Java programming" in queries
    assert "Java is a high-level programming language." in reference
