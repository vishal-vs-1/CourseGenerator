"""SQLite connection and migration runner.

One connection per process is enough for a local single-user app. A re-entrant
lock serializes access because the web server and the background worker share
the connection on different threads.
"""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

_MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def _split_statements(sql: str) -> list[str]:
    """Split a migration script into complete statements (comment-safe)."""
    statements: list[str] = []
    buffer = ""
    for line in sql.splitlines(keepends=True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            if buffer.strip():
                statements.append(buffer.strip())
            buffer = ""
    if buffer.strip():
        statements.append(buffer.strip())
    return statements


class Database:
    """Owns the SQLite connection and applies numbered SQL migrations once."""

    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode = WAL")
            self._conn.execute("PRAGMA foreign_keys = ON")
            # Cross-process writers wait briefly for the lock instead of
            # failing instantly with "database is locked"; the web/worker
            # threads share this connection, a second process may not.
            self._conn.execute("PRAGMA busy_timeout = 5000")
        self.migrate()

    def close(self) -> None:
        """Close the connection; safe to call once at shutdown."""
        with self._lock:
            self._conn.close()

    def execute(self, sql: str, params: Sequence[Any] = ()) -> sqlite3.Cursor:
        """Run one statement and commit immediately.

        Args:
            sql: SQL statement with ``?`` placeholders.
            params: Bound parameters.

        Returns:
            The executed cursor (rowcount reflects rows changed).
        """
        with self._lock:
            cursor = self._conn.execute(sql, params)
            self._conn.commit()
            return cursor

    def executemany(self, sql: str, rows: Sequence[Sequence[Any]]) -> None:
        """Run a statement for every row and commit once, atomically.

        On failure the partial batch is rolled back; without this the torn
        inserts would linger in the open transaction and be committed by the
        next unrelated statement.
        """
        with self._lock:
            try:
                self._conn.executemany(sql, rows)
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def query(self, sql: str, params: Sequence[Any] = ()) -> list[sqlite3.Row]:
        """Fetch all rows for a read-only statement.

        Args:
            sql: SQL statement with ``?`` placeholders.
            params: Bound parameters.

        Returns:
            All result rows.
        """
        with self._lock:
            return list(self._conn.execute(sql, params))

    def query_one(self, sql: str, params: Sequence[Any] = ()) -> sqlite3.Row | None:
        """Fetch the first row, or None.

        Args:
            sql: SQL statement with ``?`` placeholders.
            params: Bound parameters.

        Returns:
            First row, or None when the result is empty.
        """
        with self._lock:
            # fetchone() is typed Any in typeshed even with a Row factory.
            return cast(sqlite3.Row | None, self._conn.execute(sql, params).fetchone())

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Group statements atomically; rolls back on any exception."""
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def migrate(self) -> None:
        """Apply migration files that have not been recorded yet, in name order.

        Each migration runs inside ``BEGIN IMMEDIATE`` so two processes opening
        the same fresh database cannot both apply it, and a failure mid-script
        rolls the whole migration back (instead of leaving half-applied DDL
        that a retry would choke on). ``executescript`` cannot be used here:
        it implicitly commits any open transaction first.
        """
        with self._lock:
            self._conn.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations ("
                " version TEXT PRIMARY KEY,"
                " applied_at TEXT NOT NULL)"
            )
            self._conn.commit()
            applied = {
                row["version"]
                for row in self._conn.execute("SELECT version FROM schema_migrations")
            }
            for path in sorted(_MIGRATIONS_DIR.glob("*.sql")):
                if path.name in applied:
                    continue
                statements = _split_statements(path.read_text(encoding="utf-8"))
                self._conn.execute("BEGIN IMMEDIATE")
                try:
                    for statement in statements:
                        self._conn.execute(statement)
                    self._conn.execute(
                        "INSERT INTO schema_migrations (version, applied_at)"
                        " VALUES (?, datetime('now'))",
                        (path.name,),
                    )
                    self._conn.commit()
                except Exception:
                    self._conn.rollback()
                    raise
