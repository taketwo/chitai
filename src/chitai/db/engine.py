"""Database engine and session management."""

import sqlite3
from collections.abc import Generator  # noqa: TC003
from contextlib import contextmanager

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from chitai.settings import settings


@event.listens_for(Engine, "connect")
def _register_casefold(dbapi_connection: object, _connection_record: object) -> None:
    """Register a Unicode-aware ``casefold`` SQL function on SQLite connections.

    SQLite's built-in ``lower()`` and ``NOCASE`` collation only fold ASCII, so
    case-insensitive matching on Cyrillic (the primary content language) needs a
    Python-side helper. ``str.casefold`` is more aggressive than ``lower`` and is the
    correct operation for case-insensitive comparison. Used by the item search queries.
    """
    if isinstance(dbapi_connection, sqlite3.Connection):
        dbapi_connection.create_function(
            "casefold",
            1,
            lambda s: s.casefold() if s is not None else None,
            deterministic=True,
        )


# Create engine
engine = create_engine(
    settings.database_url,
    connect_args={"check_same_thread": False},  # Needed for SQLite
    echo=False,
)

# Create default session factory instance
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
# Injectable global session factory
_session_factory: sessionmaker[Session] = SessionLocal


def configure_session_factory(factory: sessionmaker[Session] | None) -> None:
    """Configure the session factory used by get_session().

    This allows tests to inject a test database session factory without patching.

    Parameters
    ----------
    factory : sessionmaker[Session] | None
        Session factory to use. Pass None to reset to default (SessionLocal).

    """
    global _session_factory  # noqa: PLW0603
    _session_factory = factory if factory is not None else SessionLocal


def get_session() -> Generator[Session]:
    """Database session generator for FastAPI Depends().

    Yields
    ------
    Session
        SQLAlchemy database session

    """
    session = _session_factory()
    try:
        yield session
    finally:
        session.close()


# Context manager wrapper for WebSocket handlers
get_session_ctx = contextmanager(get_session)
