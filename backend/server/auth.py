"""Admin login for control endpoints (single ``admin`` account, password hash on disk).

- Password is stored as PBKDF2-HMAC-SHA256 (salt + 240k iterations) in
  ``data/auth.json``; the plain password is never written anywhere.
- Successful login returns an HttpOnly, SameSite=Strict session cookie kept in an
  in-memory session table (restart = everyone logs in again).
- Repeated failures from one client IP are rate limited.
Read-only endpoints (status, video, telemetry) stay public so the demo can be
watched from any device; every state-changing ``/api/*`` request needs a session.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any

ADMIN_USERNAME = "admin"
SESSION_COOKIE = "sentinel_session"
# 7 days: the console runs on a LAN demo device and re-typing the password after
# every refresh / restart was the main complaint. Logout or a password change ends it.
SESSION_TTL_SEC = 7 * 24 * 3600
PBKDF2_ITERATIONS = 240_000
MIN_PASSWORD_LEN = 6

# Rate limit: at most MAX_FAILURES failed logins per FAILURE_WINDOW_SEC per client,
# then that client is locked out for LOCKOUT_SEC.
MAX_FAILURES = 5
FAILURE_WINDOW_SEC = 300.0
LOCKOUT_SEC = 60.0


def _hash_password(password: str, salt: bytes, iterations: int = PBKDF2_ITERATIONS) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations).hex()


class AuthManager:
    """Thread-safe password store, session table and login rate limiter."""

    def __init__(self, auth_file: Path, enabled: bool = True) -> None:
        self.auth_file = Path(auth_file)
        self.enabled = bool(enabled)
        self._lock = threading.Lock()
        # sha256(token) -> wall-clock expiry. Persisted next to auth.json so a
        # server restart (deploy, crash, reboot) does not log every browser out.
        self.sessions_file = self.auth_file.with_name("sessions.json")
        self._sessions: dict[str, float] = self._load_sessions()
        self._failures: dict[str, list[float]] = {}
        self._locked_until: dict[str, float] = {}
        self._record: dict[str, Any] | None = self._load()

    @staticmethod
    def _token_key(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def _load_sessions(self) -> dict[str, float]:
        try:
            data = json.loads(self.sessions_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        now = time.time()
        if not isinstance(data, dict):
            return {}
        return {str(k): float(v) for k, v in data.items() if isinstance(v, (int, float)) and v > now}

    def _save_sessions_locked(self) -> None:
        try:
            self.sessions_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.sessions_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(self._sessions), encoding="utf-8")
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            tmp.replace(self.sessions_file)
        except OSError:
            pass  # sessions still work in memory

    # -- password store -------------------------------------------------
    def _load(self) -> dict[str, Any] | None:
        try:
            data = json.loads(self.auth_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if isinstance(data, dict) and {"salt", "hash", "iterations"} <= set(data):
            return data
        return None

    @property
    def password_set(self) -> bool:
        return self._record is not None

    def set_password(self, password: str) -> None:
        if len(password) < MIN_PASSWORD_LEN:
            raise ValueError(f"Password must be at least {MIN_PASSWORD_LEN} characters.")
        salt = os.urandom(16)
        record = {
            "username": ADMIN_USERNAME,
            "salt": salt.hex(),
            "iterations": PBKDF2_ITERATIONS,
            "hash": _hash_password(password, salt),
        }
        self.auth_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.auth_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(record, indent=2), encoding="utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(self.auth_file)
        with self._lock:
            self._record = record
            self._sessions.clear()  # password change logs everyone out
            self._save_sessions_locked()

    def _check_password(self, password: str) -> bool:
        rec = self._record
        if rec is None:
            return False
        try:
            digest = _hash_password(password, bytes.fromhex(rec["salt"]), int(rec["iterations"]))
        except (ValueError, TypeError):
            return False
        return hmac.compare_digest(digest, str(rec["hash"]))

    # -- rate limiting --------------------------------------------------
    def retry_after(self, client: str) -> float:
        with self._lock:
            return max(0.0, self._locked_until.get(client, 0.0) - time.monotonic())

    def _record_failure(self, client: str) -> None:
        now = time.monotonic()
        with self._lock:
            recent = [t for t in self._failures.get(client, []) if now - t < FAILURE_WINDOW_SEC]
            recent.append(now)
            self._failures[client] = recent
            if len(recent) >= MAX_FAILURES:
                self._locked_until[client] = now + LOCKOUT_SEC
                self._failures[client] = []

    # -- sessions -------------------------------------------------------
    def login(self, username: str, password: str, client: str) -> str | None:
        """Return a new session token, or ``None`` on bad credentials."""
        if self.retry_after(client) > 0:
            return None
        ok = (
            hmac.compare_digest(str(username).strip().lower(), ADMIN_USERNAME)
            and self._check_password(str(password))
        )
        if not ok:
            self._record_failure(client)
            return None
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._failures.pop(client, None)
            now = time.time()
            self._sessions = {t: exp for t, exp in self._sessions.items() if exp > now}
            self._sessions[self._token_key(token)] = now + SESSION_TTL_SEC
            self._save_sessions_locked()
        return token

    def validate(self, token: str | None) -> bool:
        if not token:
            return False
        key = self._token_key(token)
        with self._lock:
            exp = self._sessions.get(key)
            if exp is None:
                return False
            if exp <= time.time():
                self._sessions.pop(key, None)
                self._save_sessions_locked()
                return False
            return True

    def logout(self, token: str | None) -> None:
        if token:
            with self._lock:
                if self._sessions.pop(self._token_key(token), None) is not None:
                    self._save_sessions_locked()


def is_loopback(host: str | None) -> bool:
    return str(host or "") in ("127.0.0.1", "::1", "localhost", "testclient")


__all__ = [
    "ADMIN_USERNAME",
    "AuthManager",
    "MIN_PASSWORD_LEN",
    "SESSION_COOKIE",
    "SESSION_TTL_SEC",
    "is_loopback",
]
