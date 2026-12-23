"""Web article ingestion processor: fetch readable text into TEXT segments."""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Protocol

from ..domain.enums import JobState, SegmentKind
from ..domain.errors import PermanentError
from ..domain.models import Job, Locator, Segment
from ..sources.web_article import WebArticle, fetch_web_article
from ..storage.repositories import SegmentRepository, SourceRepository, new_id
from .text_processing import split_text_chunks

logger = logging.getLogger(__name__)


class ArticleFetcher(Protocol):
    """Callable fetching a URL into a WebArticle (fake in tests)."""

    def __call__(self, url: str) -> WebArticle: ...


class ArticleProcessor:
    """Runs one web-article source job through ingest and extraction."""

    def __init__(
        self,
        sources: SourceRepository,
        segments: SegmentRepository,
        fetcher: Callable[[str], WebArticle] = fetch_web_article,
        *,
        max_chars: int = 4000,
    ) -> None:
        self._sources = sources
        self._segments = segments
        self._fetcher = fetcher
        self._max_chars = max_chars

    def process(self, job: Job) -> JobState:
        """Advance one web-article job by one stage and return the next state."""
        source = self._sources.get(job.source_id)
        if job.state is JobState.PENDING:
            return JobState.MEDIA_PENDING
        if job.state is JobState.MEDIA_PENDING:
            return JobState.INGESTED
        if job.state is JobState.INGESTED:
            if self._segments.count(source.id) > 0:
                return JobState.EXTRACTED
            try:
                article = self._fetcher(source.location)
            except PermanentError:
                raise
            chunks = split_text_chunks(article.text, max_chars=self._max_chars)
            if not chunks:
                raise PermanentError("article contained no readable text")
            self._segments.add_many(
                source.id,
                [
                    Segment(
                        id=new_id("seg"),
                        source_id=source.id,
                        kind=SegmentKind.TEXT,
                        text=chunk,
                        locator=Locator(page_start=index, page_end=index),
                    )
                    for index, chunk in enumerate(chunks, start=1)
                ],
            )
            logger.info(
                "source %s article segments stored: %d chunks ('%s')",
                source.id,
                len(chunks),
                article.title,
            )
            return JobState.EXTRACTED
        if job.state is JobState.EXTRACTED:
            return JobState.ENRICHED
        if job.state is JobState.ENRICHED:
            return JobState.TOPICS_DONE
        raise PermanentError(f"unexpected job state for web article: {job.state}")
