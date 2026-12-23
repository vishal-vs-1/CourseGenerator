"""Persistence for the gateway model catalog used by model pickers."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from ..db import Database
from .common import utcnow


class GatewayModelRepository:
    """Persisted gateway model catalog: the dropdown truth, not a TTL cache.

    The app reconciles this table against ``GET /v1/models`` at startup and
    on demand (insert new ids, delete removed ones); every view and every
    model validation reads it from SQLite instead of hitting the network.
    Full catalog items (with capabilities) are stored so reasoning-effort
    mapping needs no fetch either.
    """

    def __init__(self, db: Database) -> None:
        self._db = db

    def model_ids(self) -> list[str]:
        """Stored chat-model ids, in gateway order (insertion order)."""
        return [str(item["id"]) for item in self.catalog() if _is_chat_model(item)]

    def catalog(self) -> list[dict[str, Any]]:
        """Stored catalog items (id, type, capabilities), in gateway order."""
        return [
            json.loads(str(row["item_json"]))
            for row in self._db.query("SELECT item_json FROM gateway_models ORDER BY rowid")
        ]

    def sync(self, items: Sequence[dict[str, Any]]) -> tuple[int, int]:
        """Reconcile stored items with a fresh catalog.

        Inserts new ids and deletes ones the gateway no longer lists; the
        table is only touched when the caller actually holds a fresh catalog,
        so a failed fetch can never wipe the stored truth.

        Args:
            items: Fresh catalog items (must carry ``id``).

        Returns:
            ``(added, removed)`` counts.
        """
        fresh = [item for item in items if isinstance(item, dict) and item.get("id")]
        with self._db.transaction() as conn:
            stored = {str(row["id"]) for row in conn.execute("SELECT id FROM gateway_models")}
            now = utcnow()
            added = 0
            for item in fresh:
                model_id = str(item["id"])
                if model_id not in stored:
                    conn.execute(
                        "INSERT INTO gateway_models (id, item_json, fetched_at) VALUES (?, ?, ?)",
                        (model_id, json.dumps(item), now),
                    )
                    added += 1
            fresh_ids = {str(item["id"]) for item in fresh}
            removed = 0
            for model_id in stored:
                if model_id not in fresh_ids:
                    conn.execute("DELETE FROM gateway_models WHERE id = ?", (model_id,))
                    removed += 1
        return added, removed


def _is_chat_model(item: dict[str, Any]) -> bool:
    """Chat-completable entries only; embeddings/decisions/images are filtered."""
    return str(item.get("type") or "chat").lower() == "chat"
