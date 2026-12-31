"""Compatibility facade for the SQLite repositories.

The repositories historically all lived in this module. They are now split
into focused modules under ``storage.repos``; this module re-exports every
previously available name so existing imports and tests keep working.
"""

from __future__ import annotations

from .db import Database as Database
from .repos.common import _citation_from_json as _citation_from_json
from .repos.common import _citation_to_json as _citation_to_json
from .repos.common import new_id as new_id
from .repos.common import utcnow as utcnow
from .repos.courses import VISUAL_HEIGHTS as VISUAL_HEIGHTS
from .repos.courses import CourseRepository as CourseRepository
from .repos.explanations import ExplanationRepository as ExplanationRepository
from .repos.gateway_models import GatewayModelRepository as GatewayModelRepository
from .repos.gateway_models import _is_chat_model as _is_chat_model
from .repos.jobs import MAX_RATE_LIMIT_RETRIES as MAX_RATE_LIMIT_RETRIES
from .repos.jobs import MAX_RETRIES as MAX_RETRIES
from .repos.jobs import JobRepository as JobRepository
from .repos.notes import NotesRepository as NotesRepository
from .repos.questions import QuestionRepository as QuestionRepository
from .repos.questions import _content_hash as _content_hash
from .repos.review_drafts import ReviewDraft as ReviewDraft
from .repos.review_drafts import ReviewDraftRepository as ReviewDraftRepository
from .repos.segments import SegmentRepository as SegmentRepository
from .repos.sessions import SessionRepository as SessionRepository
from .repos.sources import SourceRepository as SourceRepository
from .repos.topics import TopicRepository as TopicRepository
