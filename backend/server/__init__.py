"""FastAPI REST, MJPEG streaming, and WebSocket telemetry server package."""

from backend.server.app import app, create_app

__all__ = ["app", "create_app"]
