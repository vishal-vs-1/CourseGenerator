"""Dispatch a job to the processor registered for its source kind."""

from __future__ import annotations

from collections.abc import Mapping

from ..domain.enums import JobState, SourceKind
from ..domain.errors import PermanentError
from ..domain.models import Job
from ..storage.repositories import SourceRepository
from .worker import Processor


class SourceProcessor:
    """Routes one job to a stage processor by source kind.

    New source kinds are added by registering another processor, not by editing
    this class.
    """

    def __init__(
        self,
        sources: SourceRepository,
        processors: Mapping[SourceKind, Processor],
    ) -> None:
        self._sources = sources
        self._processors = processors

    def process(self, job: Job) -> JobState:
        """Run the next stage for this job's source."""
        source = self._sources.get(job.source_id)
        processor = self._processors.get(source.kind)
        if processor is None:
            raise PermanentError(f"no processor for source kind: {source.kind}")
        return processor.process(job)
