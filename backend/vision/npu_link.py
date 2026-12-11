"""Route manager for the Orange Pi NPU co-processor (USB first, Wi-Fi fallback).

The Pi reaches the Orange Pi's ``npu_server.py`` either over the USB debug link
(``adb forward tcp:9000 tcp:9000`` -> ``http://127.0.0.1:9000``) or over Wi-Fi.
Both can come and go: the USB cable is plugged in after boot, the Orange Pi's
USB-C port boots in host mode, the hotspot hands out a new address. A single
URL chosen at start-up therefore left the Pi on its CPU (seconds per frame)
until someone restarted the backend.

:class:`NpuLink` keeps every candidate route and, from a background thread:

* re-creates the adb port forward whenever an adb device is attached;
* probes ``/health`` on each route (USB first) and records which models, with
  how many classes, the server holds;
* switches to the next healthy route immediately when a request fails.

Config (environment):

``SENTINEL_NPU_URL``      comma-separated routes, in order of preference
``SENTINEL_ADB``          adb executable; enables the USB forward keeper
``SENTINEL_NPU_WIFI_FILE`` file holding the Orange Pi's last Wi-Fi address
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

USB_URL = "http://127.0.0.1:9000"


class NpuLink:
    def __init__(
        self,
        urls: list[str],
        *,
        adb: str | None = None,
        wifi_file: str | None = None,
        probe_sec: float = 5.0,
        timeout: float = 1.5,
        start: bool = True,
    ) -> None:
        self._static = [u.rstrip("/") for u in urls if u.strip()]
        self.adb = adb
        self.wifi_file = wifi_file
        self.probe_sec = float(probe_sec)
        self.timeout = float(timeout)
        self._lock = threading.Lock()
        self._health: dict[str, dict[str, Any]] = {}  # url -> last /health (+ "ok", "ms", "at")
        self._failed_until: dict[str, float] = {}
        self._adb_state = "off" if not adb else "unknown"
        # Operator choice of where inference runs: auto | cpu | usb | wifi.
        self.prefer = "auto"
        self.prefer_file: str | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        if start:
            self.probe_once()
            self._thread = threading.Thread(target=self._loop, name="sentinel-npu-link", daemon=True)
            self._thread.start()

    # ---- routes -------------------------------------------------------- #
    def candidates(self) -> list[str]:
        urls = list(self._static)
        if self.wifi_file:
            try:
                ip = Path(os.path.expanduser(self.wifi_file)).read_text(encoding="utf-8").strip()
            except OSError:
                ip = ""
            if ip:
                url = f"http://{ip}:9000"
                if url not in urls:
                    urls.append(url)
        return urls

    def current(self, key: str | None = None, nc: int | None = None) -> str | None:
        """First healthy route serving ``key`` (with ``nc`` classes), or None."""
        now = time.monotonic()
        if self.prefer == "cpu":
            return None
        with self._lock:
            for url in self.candidates():
                if self.prefer == "usb" and url != USB_URL:
                    continue
                if self.prefer == "wifi" and url == USB_URL:
                    continue
                if self._failed_until.get(url, 0.0) > now:
                    continue
                h = self._health.get(url)
                if not h or not h.get("ok"):
                    continue
                if key is not None and not _serves(h, key, nc):
                    continue
                return url
        return None

    def mark_failed(self, url: str, hold_sec: float = 3.0) -> None:
        with self._lock:
            self._failed_until[url] = time.monotonic() + hold_sec
            h = self._health.get(url)
            if h is not None:
                h["ok"] = False

    def serves(self, key: str, nc: int | None = None) -> bool:
        return self.current(key, nc) is not None

    # ---- background ---------------------------------------------------- #
    def probe_once(self) -> None:
        if self.adb:
            self._keep_adb_forward()
        for url in self.candidates():
            t0 = time.perf_counter()
            try:
                with urllib.request.urlopen(url + "/health", timeout=self.timeout) as resp:  # noqa: S310
                    h = json.loads(resp.read().decode("utf-8"))
                h["ok"] = bool(h.get("ok"))
            except Exception as exc:  # noqa: BLE001
                h = {"ok": False, "error": str(exc)}
            h["ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
            h["at"] = time.time()
            with self._lock:
                was = self._health.get(url, {}).get("ok")
                self._health[url] = h
            if was is not None and was != h["ok"]:
                logger.info("NPU route %s is now %s.", url, "up" if h["ok"] else "down")

    def _keep_adb_forward(self) -> None:
        try:
            devices = subprocess.run([self.adb, "devices"], capture_output=True, text=True, timeout=5).stdout
            attached = any(line.endswith("\tdevice") for line in devices.splitlines())
            if not attached:
                self._adb_state = "no device"
                return
            forwards = subprocess.run([self.adb, "forward", "--list"], capture_output=True, text=True, timeout=5).stdout
            if "tcp:9000" not in forwards:
                subprocess.run([self.adb, "forward", "tcp:9000", "tcp:9000"], capture_output=True, timeout=5)
                logger.info("USB link to the Orange Pi (re)established: adb forward tcp:9000.")
            self._adb_state = "forwarded"
        except Exception as exc:  # noqa: BLE001
            self._adb_state = f"error: {exc}"

    def _loop(self) -> None:
        while not self._stop.wait(self.probe_sec):
            try:
                self.probe_once()
            except Exception as exc:  # noqa: BLE001 - never kill the keeper
                logger.debug("NPU probe failed: %s", exc)

    def stop(self) -> None:
        self._stop.set()

    def status(self) -> dict[str, Any]:
        with self._lock:
            routes = [
                {
                    "url": url,
                    "via": "usb" if url == USB_URL else "wifi",
                    "ok": bool(self._health.get(url, {}).get("ok")),
                    "ms": self._health.get(url, {}).get("ms"),
                    "models": [m.get("key") for m in self._health.get(url, {}).get("models", [])]
                    or ([self._health[url]["key"]] if self._health.get(url, {}).get("key") else []),
                }
                for url in self.candidates()
            ]
        return {"routes": routes, "adb": self._adb_state, "prefer": self.prefer}

    def set_prefer(self, mode: str) -> str:
        mode = str(mode).strip().lower()
        if mode not in ("auto", "cpu", "usb", "wifi"):
            raise ValueError("mode must be auto, cpu, usb or wifi")
        self.prefer = mode
        if self.prefer_file:
            try:
                Path(self.prefer_file).write_text(mode, encoding="utf-8")
            except OSError as exc:
                logger.warning("Could not save the compute choice: %s", exc)
        logger.info("Inference device preference set to %s.", mode)
        return mode

    def load_prefer(self, path: str) -> None:
        self.prefer_file = path
        try:
            mode = Path(path).read_text(encoding="utf-8").strip().lower()
        except OSError:
            return
        if mode in ("auto", "cpu", "usb", "wifi"):
            self.prefer = mode


def _serves(health: dict[str, Any], key: str, nc: int | None) -> bool:
    models = health.get("models")
    if not models:  # older npu_server.py: one model, no class count
        models = [{"key": health.get("key"), "nc": health.get("nc")}]
    for m in models:
        if m.get("key") == key:
            got = m.get("nc")
            return nc is None or got is None or int(got) == int(nc)
    return False


_SHARED: NpuLink | None = None
_SHARED_LOCK = threading.Lock()


def shared_link() -> NpuLink | None:
    """Process-wide link from the environment (None when no NPU is configured)."""
    global _SHARED
    urls = [u for u in os.environ.get("SENTINEL_NPU_URL", "").split(",") if u.strip()]
    adb = os.environ.get("SENTINEL_ADB", "").strip() or None
    wifi_file = os.environ.get("SENTINEL_NPU_WIFI_FILE", "").strip() or None
    if not urls and not adb and not wifi_file:
        return None
    with _SHARED_LOCK:
        if _SHARED is None:
            if adb and USB_URL not in urls:
                urls.insert(0, USB_URL)
            _SHARED = NpuLink(urls, adb=adb, wifi_file=wifi_file)
        return _SHARED
