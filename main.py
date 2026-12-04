"""Entry point for running the Chitai server."""

import logging

import uvicorn

from chitai.settings import settings


class _SkipHealthCheck(logging.Filter):
    """Drop uvicorn access lines for the Docker healthcheck's /health requests."""

    def filter(self, record: logging.LogRecord) -> bool:
        # uvicorn.access args: (client_addr, method, path, http_version, status_code)
        return not (isinstance(record.args, tuple) and record.args[2] == "/health")


class _BelowWarning(logging.Filter):
    """Pass only records below WARNING, which go to stdout."""

    def filter(self, record: logging.LogRecord) -> bool:
        return record.levelno < logging.WARNING


LOG_CONFIG = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {
        "skip_health": {"()": _SkipHealthCheck},
        "below_warning": {"()": _BelowWarning},
    },
    "formatters": {
        "default": {
            "format": "%(asctime)s - %(levelname)s - %(message)s",
            "datefmt": "%Y-%m-%d %H:%M:%S",
        },
    },
    # Docker's journald log driver records stdout at info priority and stderr at
    # error priority.
    "handlers": {
        "stdout": {
            "formatter": "default",
            "class": "logging.StreamHandler",
            "stream": "ext://sys.stdout",
            "filters": ["below_warning"],
        },
        "stderr": {
            "formatter": "default",
            "class": "logging.StreamHandler",
            "stream": "ext://sys.stderr",
            "level": "WARNING",
        },
    },
    "loggers": {
        "uvicorn": {"handlers": ["stdout", "stderr"], "level": "INFO"},
        "uvicorn.error": {"level": "INFO"},
        "uvicorn.access": {
            "handlers": ["stdout", "stderr"],
            "level": "INFO",
            "propagate": False,
            "filters": ["skip_health"],
        },
        "chitai": {"handlers": ["stdout", "stderr"], "level": "INFO"},
    },
}


def main() -> None:
    """Run the FastAPI server with uvicorn."""
    uvicorn.run(
        "chitai.server.app:app",
        host="0.0.0.0",  # noqa: S104
        port=8000,
        reload=settings.reload,
        ssl_certfile=settings.ssl_certfile,
        ssl_keyfile=settings.ssl_keyfile,
        ws_ping_timeout=settings.ws_ping_timeout_seconds,
        log_config=LOG_CONFIG,
    )


if __name__ == "__main__":
    main()
