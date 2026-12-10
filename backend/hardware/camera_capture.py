"""Camera capture abstractions, threaded USB camera stream, and 3D corridor simulator.

Strictly implements Section 2.3 of the HKU GEA Corridor Sentinel architecture contract:
- ``BaseCamera``: unified camera interface with non-blocking ``read()`` and simulation hooks.
- ``USBCameraStream``: zero-lag threaded OpenCV USB capture stream with ring-buffer flushing,
  640x480 resolution lock, automatic disconnect/reconnect handling, and rolling FPS tracking.
- ``SyntheticCorridorCamera``: procedural 3D-perspective high-rise residential corridor
  renderer (OpenCV + NumPy, with pure-NumPy fallback when OpenCV is unavailable) supporting
  gimbal pose parallax across presets (Elevator Lobby, Stairwell Entry, Fire Exit Door),
  all 8 injectable test scenarios, and pixel-aligned normalized ground-truth boxes.
- ``create_camera``: automatic hardware probe with seamless fallback to simulation mode.
"""

from __future__ import annotations

import glob
import logging
import math
import os
import re
import sys
import threading
import time
from abc import ABC, abstractmethod
from collections import deque
from typing import Any

import numpy as np

try:
    import cv2  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover - optional dependency fallback
    cv2 = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

# V4L2 driver buffers for USBCameraStream (see _configure_capture for why not 1).
V4L2_BUFFER_COUNT = 2
# Max time one grab() may block before we treat the camera as stalled.
V4L2_READ_TIMEOUT_MS = 1500

# Sensor mode requested from the USB camera, independent of the 640x480 output.
# The kit camera (SIGMA-W420) has no 640x480 mode; asking for it negotiates
# 800x480, which the camera produces by cropping its 16:9 image and stretching it
# 24% horizontally (measured with ORB affine fit against 1280x720: x/y = 1.24).
# 960x544 and 640x360 are geometrically true (x/y = 1.00), so request a 16:9
# mode and centre-crop it to the output aspect. Override with
# SENTINEL_CAMERA_CAPTURE_SIZE=WxH (e.g. "640x480" for a native 4:3 camera).
DEFAULT_CAPTURE_SIZE = (960, 540)


def _capture_size_from_env(default: tuple[int, int]) -> tuple[int, int]:
    raw = os.environ.get("SENTINEL_CAMERA_CAPTURE_SIZE", "").strip().lower()
    match = re.fullmatch(r"(\d{2,4})\s*x\s*(\d{2,4})", raw)
    if match is None:
        return default
    return int(match.group(1)), int(match.group(2))

VALID_SCENARIOS: tuple[str, ...] = (
    # Guide 6 V3 primary scenarios (Flammable Corridor Patrol)
    "clear",
    "metal_chair",
    "cardboard_boxes",
    "mixed_compare",
    "unknown_item",
    "occluded",
    "dim_light",
    "unknown_spot",
    # Backwards-compatible V1/V2 scenarios
    "box",
    "ebike",
    "bicycle",
    "person",
    "hard_shadow",
)

# Guide 6 V3 preset gimbal anchor poses (A=Stairwell, B=Fire Exit, C=Corridor End)
_PRESET_ANCHORS: dict[str, tuple[int, int]] = {
    "A": (1500, 2100),  # Spot A: Stairwell (Blue landmark + ArUco #0)
    "B": (2048, 2048),  # Spot B: Fire Exit (Green landmark + ArUco #1)
    "C": (2600, 2080),  # Spot C: Corridor End (Amber landmark + ArUco #2)
}

_SPOT_ALIASES: dict[str, str] = {
    "a": "A",
    "f3-a": "A",
    "stairwell": "A",
    "b": "B",
    "f3-b": "B",
    "fire_exit": "B",
    "c": "C",
    "f3-c": "C",
    "corridor_end": "C",
    "elevator": "C",
}

_SPOT_ARUCO_IDS: dict[str, int] = {
    "A": 0,
    "B": 1,
    "C": 2,
}

_YAW_SPOT_A_MAX = 1774
_YAW_SPOT_C_MIN = 2324


def _clamp(val: float, lo: float, hi: float) -> float:
    return lo if val < lo else (hi if val > hi else val)


def _clamp_int(val: int, lo: int, hi: int) -> int:
    return lo if val < lo else (hi if val > hi else val)


# =============================================================================
# Abstract Base Interface
# =============================================================================


class BaseCamera(ABC):
    """Abstract base class for live USB and synthetic corridor camera streams."""

    def __init__(self, width: int = 640, height: int = 480) -> None:
        self._width = max(64, int(width))
        self._height = max(64, int(height))

    @property
    def width(self) -> int:
        return self._width

    @property
    def height(self) -> int:
        return self._height

    @property
    @abstractmethod
    def is_simulated(self) -> bool:
        """Return ``True`` for synthetic cameras, ``False`` for real hardware."""

    @abstractmethod
    def start(self) -> bool:
        """Start camera acquisition. Idempotent if already running."""

    @abstractmethod
    def stop(self) -> None:
        """Stop acquisition and release underlying camera resources."""

    @abstractmethod
    def read(self) -> tuple[bool, np.ndarray | None]:
        """Return the latest BGR frame ``(height, width, 3)`` without blocking."""

    @abstractmethod
    def get_fps(self) -> float:
        """Return current rolling capture frame rate in frames per second."""

    def set_sim_scenario(self, scenario: str) -> None:
        """Switch synthetic scenario (no-op on physical USB cameras)."""
        return None

    def get_sim_scenario(self) -> str:
        """Return active synthetic scenario name (``'clear'`` on physical cameras)."""
        return "clear"

    def set_sim_pose(self, yaw: int, pitch: int) -> None:
        """Update simulated gimbal yaw/pitch ticks (no-op on physical cameras)."""
        return None

    def set_sim_spot(self, spot_id: str) -> None:
        """Jump simulator pose to a named spot A/B/C (no-op on physical cameras)."""
        return None

    def get_ground_truth_boxes(self) -> list[dict[str, Any]]:
        """Return normalized ``[x1, y1, x2, y2]`` ground-truth boxes for sim coherence."""
        return []

    def __enter__(self) -> BaseCamera:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.stop()


# =============================================================================
# Closed-loop low-light assist (gain / backlight compensation / brightness)
# =============================================================================


class ExposureAssist:
    """Brighten a dim scene through the UVC controls instead of longer exposure.

    Every ``period`` seconds the mean luma of the latest frame is measured; below
    ``low`` the next brighter step is applied, above ``high`` the previous one.
    Steps raise sensor gain, backlight compensation and brightness together;
    exposure stays automatic, so the frame rate does not drop and motion does
    not smear. Disable with ``SENTINEL_EXPOSURE_ASSIST=0``.
    """

    # (gain, backlight_compensation, brightness) - SIGMA-W420 ranges:
    # gain 0..255, backlight 1..5, brightness 0..255 (default 0 / 1 / 128).
    STEPS: tuple[tuple[int, int, int], ...] = (
        (0, 1, 128),
        (32, 2, 138),
        (64, 3, 148),
        (104, 4, 158),
        (150, 5, 168),
        (200, 5, 178),
    )

    def __init__(self, low: float = 90.0, high: float = 165.0, period: float = 1.5) -> None:
        self.enabled = os.environ.get("SENTINEL_EXPOSURE_ASSIST", "1").strip().lower() not in ("0", "false", "no", "off")
        self.low, self.high, self.period = float(low), float(high), float(period)
        self.step = 0
        self.luma = 0.0
        self._last = 0.0
        self._applied: int | None = None

    def reset(self, cap: Any) -> None:
        """New capture handle: start from the camera defaults."""
        self.step, self._applied, self._last = 0, None, 0.0
        if self.enabled:
            self._apply(cap)

    def update(self, cap: Any, frame: np.ndarray, now: float) -> None:
        if not self.enabled or cv2 is None or now - self._last < self.period:
            return
        self._last = now
        small = cv2.resize(frame, (64, 48), interpolation=cv2.INTER_AREA)
        self.luma = float(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).mean())
        if self.luma < self.low and self.step < len(self.STEPS) - 1:
            self.step += 1
        elif self.luma > self.high and self.step > 0:
            self.step -= 1
        self._apply(cap)

    def _apply(self, cap: Any) -> None:
        if self._applied == self.step or cap is None or cv2 is None:
            return
        gain, backlight, brightness = self.STEPS[self.step]
        try:
            cap.set(cv2.CAP_PROP_GAIN, float(gain))
            cap.set(cv2.CAP_PROP_BACKLIGHT, float(backlight))
            cap.set(cv2.CAP_PROP_BRIGHTNESS, float(brightness))
            self._applied = self.step
            logger.info("Low-light assist: luma %.0f -> step %d (gain %d, backlight %d, brightness %d)",
                        self.luma, self.step, gain, backlight, brightness)
        except Exception as exc:  # control not supported by this camera
            logger.debug("Low-light assist unavailable: %s", exc)
            self.enabled = False

    def status(self) -> dict[str, Any]:
        gain, backlight, brightness = self.STEPS[self.step]
        return {"enabled": self.enabled, "step": self.step, "max_step": len(self.STEPS) - 1,
                "luma": round(self.luma, 1), "gain": gain, "backlight": backlight, "brightness": brightness}


# =============================================================================
# Threaded Zero-Lag USB Camera Stream
# =============================================================================


class USBCameraStream(BaseCamera):
    """Dedicated-thread OpenCV USB camera grabber with zero stale-frame lag.

    Continuously drains the OS/OpenCV driver ring buffer via ``cap.grab()`` and
    decodes the freshest frame with ``cap.retrieve()``. On Linux (including
    Raspberry Pi 5 Bookworm), prefers ``CAP_V4L2`` + ``MJPG`` FourCC with clean
    fallback to default backends and automatic index ``0..3`` probing.
    """

    def __init__(
        self,
        index: int = 0,
        width: int = 640,
        height: int = 480,
        target_fps: int = 30,
        reconnect_interval: float = 0.75,
        stale_timeout_sec: float = 2.5,
        auto_probe: bool = True,
        prefer_mjpg: bool = True,
    ) -> None:
        super().__init__(width=width, height=height)
        self._index = int(index)
        self._active_index = self._index
        self._target_fps = max(1, int(target_fps))
        self._reconnect_interval = max(0.2, float(reconnect_interval))
        self._stale_timeout_sec = max(0.5, float(stale_timeout_sec))
        self._auto_probe = bool(auto_probe)
        self._prefer_mjpg = bool(prefer_mjpg)

        self._cap: Any = None
        self._cap_lock = threading.Lock()
        self._frame_lock = threading.Lock()
        # Signalled whenever a new sensor frame lands, so consumers can block
        # (releasing the GIL) instead of busy-polling for frame_seq changes.
        self._frame_cond = threading.Condition(self._frame_lock)
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

        self._running = False
        self._connected = False
        self._backend_name: str = "UNINITIALIZED"
        self._pixel_format: str = ""
        self._latest_frame: np.ndarray | None = None
        self._latest_ts: float = 0.0
        self._fps_timestamps: deque[float] = deque(maxlen=30)
        # Increments once per new sensor frame so consumers can skip duplicates.
        self._frame_seq: int = 0
        self._native_size: tuple[int, int] | None = None
        self._negotiated_fps: float = 0.0
        self.exposure = ExposureAssist()
        self._exposure_cap: Any = None

    @property
    def is_simulated(self) -> bool:
        return False

    @property
    def frame_seq(self) -> int:
        with self._frame_lock:
            return self._frame_seq

    def wait_for_new_frame(self, last_seq: int | None, timeout: float) -> int:
        """Block until ``frame_seq`` differs from ``last_seq`` (or timeout); returns the current seq."""
        with self._frame_cond:
            if last_seq is None or self._frame_seq != last_seq:
                return self._frame_seq
            self._frame_cond.wait(timeout=max(0.0, float(timeout)))
            return self._frame_seq

    @property
    def native_size(self) -> tuple[int, int] | None:
        """Resolution the camera actually delivers before crop/resize."""
        return self._native_size

    @property
    def is_connected(self) -> bool:
        return self._connected

    @property
    def active_index(self) -> int:
        return self._active_index

    @property
    def backend_name(self) -> str:
        return self._backend_name

    @property
    def pixel_format(self) -> str:
        return self._pixel_format

    @staticmethod
    def _decode_fourcc(cap: Any) -> str:
        if cv2 is None or not hasattr(cv2, "CAP_PROP_FOURCC"):
            return ""
        try:
            raw = int(cap.get(cv2.CAP_PROP_FOURCC))
            if raw <= 0:
                return ""
            chars = "".join(chr((raw >> (8 * i)) & 0xFF) for i in range(4))
            return chars if all(32 <= ord(c) < 127 for c in chars) else ""
        except Exception:
            return ""

    def _configure_capture(self, cap: Any, *, use_mjpg: bool = False) -> None:
        """Lock FourCC (MJPG on Linux/Pi 5), resolution, and minimal buffer size."""
        if cv2 is None:
            return
        if (
            use_mjpg
            and hasattr(cv2, "VideoWriter_fourcc")
            and hasattr(cv2, "CAP_PROP_FOURCC")
        ):
            try:
                fourcc = cv2.VideoWriter_fourcc(*"MJPG")
                cap.set(cv2.CAP_PROP_FOURCC, float(fourcc))
            except Exception as exc:
                logger.debug("MJPG FourCC negotiation skipped: %s", exc)
        # 2 V4L2 buffers, not 1: with a single buffer the sensor has nowhere to write
        # while we hold the previous frame, so every other frame is dropped
        # (measured on Pi 5 + SIGMA-W420: 1 buffer = 15-20 FPS, 2 buffers = 30 FPS).
        # The capture thread drains continuously, so latency stays <= 1 frame.
        cap.set(cv2.CAP_PROP_BUFFERSIZE, V4L2_BUFFER_COUNT)
        cap_w, cap_h = _capture_size_from_env(DEFAULT_CAPTURE_SIZE)
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, float(cap_w))
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, float(cap_h))
        cap.set(cv2.CAP_PROP_FPS, float(self._target_fps))
        # Re-assert buffer size after resolution/FourCC negotiation (required by V4L2)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, V4L2_BUFFER_COUNT)
        # A wedged/unplugged camera otherwise blocks grab() for OpenCV's 10 s V4L2
        # select timeout per call (5 failures = ~50 s before any reconnect attempt).
        timeout_prop = getattr(cv2, "CAP_PROP_READ_TIMEOUT_MSEC", None)
        if timeout_prop is not None:
            try:
                cap.set(timeout_prop, float(V4L2_READ_TIMEOUT_MS))
            except Exception:
                pass

    def _candidate_indices(self) -> list[int]:
        """Return ordered device indices: active/requested, Linux by-id, then 0..15."""
        ordered: list[int] = []
        for idx in (self._active_index, self._index):
            if idx >= 0 and idx not in ordered:
                ordered.append(idx)
        if not self._auto_probe:
            return ordered

        if sys.platform.startswith("linux"):
            # 1. Dynamic /dev/v4l/by-id/* symlinks (handles USB unplug/replug re-enumeration)
            for link in sorted(glob.glob("/dev/v4l/by-id/*")):
                try:
                    target = os.path.realpath(link)
                except OSError:
                    continue
                match = re.fullmatch(r"video(\d+)", os.path.basename(target))
                if match is not None:
                    idx = int(match.group(1))
                    if 0 <= idx < 19 and idx not in ordered:
                        ordered.append(idx)
            # 2. Existing /dev/video0..15 nodes (skip Pi 5 ISP/codec nodes >= 19)
            for idx in range(16):
                if idx in ordered:
                    continue
                if os.path.exists(f"/dev/video{idx}"):
                    ordered.append(idx)
        else:
            for idx in range(4):
                if idx not in ordered:
                    ordered.append(idx)
        return ordered

    def _candidate_backends(self) -> list[tuple[int | None, bool, str]]:
        """Return ordered ``(cv2_backend, use_mjpg, label)`` attempts per platform."""
        if cv2 is None:
            return []
        if sys.platform.startswith("linux"):
            attempts: list[tuple[int | None, bool, str]] = []
            if hasattr(cv2, "CAP_V4L2"):
                if self._prefer_mjpg:
                    attempts.append((cv2.CAP_V4L2, True, "V4L2+MJPG"))
                attempts.append((cv2.CAP_V4L2, False, "V4L2"))
            attempts.append((None, False, "DEFAULT"))
            return attempts
        if sys.platform == "win32" and hasattr(cv2, "CAP_DSHOW"):
            return [(None, False, "DEFAULT"), (cv2.CAP_DSHOW, False, "DSHOW")]
        return [(None, False, "DEFAULT")]

    def _open_capture(self) -> tuple[Any | None, np.ndarray | None]:
        """Attempt to open the USB camera (with Pi 5 V4L2+MJPG and 0..3 fallback)."""
        if cv2 is None:
            return None, None

        indices = self._candidate_indices()
        backends = self._candidate_backends()

        for cam_idx in indices:
            for backend, use_mjpg, label in backends:
                if self._stop_event.is_set():
                    return None, None
                cap = None
                try:
                    if backend is None:
                        cap = cv2.VideoCapture(cam_idx)
                    else:
                        cap = cv2.VideoCapture(cam_idx, backend)
                except Exception as exc:
                    logger.debug(
                        "VideoCapture(%s, backend=%s) failed: %s",
                        cam_idx,
                        label,
                        exc,
                    )
                    cap = None

                if cap is None or not cap.isOpened():
                    if cap is not None:
                        try:
                            cap.release()
                        except Exception:
                            pass
                    continue

                self._configure_capture(cap, use_mjpg=use_mjpg)

                # Warmup grabs: discard stale/empty startup frames and validate stream
                frame = None
                for _ in range(8):
                    if self._stop_event.is_set():
                        cap.release()
                        return None, None
                    if cap.grab():
                        ok, candidate = cap.retrieve()
                        if ok and candidate is not None and candidate.size > 0:
                            frame = self._normalize_frame(candidate)
                            break
                    time.sleep(0.05)

                if frame is not None:
                    self._active_index = cam_idx
                    self._backend_name = label
                    self._pixel_format = self._decode_fourcc(cap)
                    try:
                        self._negotiated_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
                    except Exception:
                        self._negotiated_fps = 0.0
                    logger.info(
                        "USBCameraStream negotiated native %s @ %.1f FPS (requested %s @ %d), "
                        "output %dx%d (centre-cropped, aspect preserved).",
                        "x".join(str(v) for v in (self._native_size or (0, 0))),
                        self._negotiated_fps,
                        "x".join(str(v) for v in _capture_size_from_env(DEFAULT_CAPTURE_SIZE)),
                        self._target_fps,
                        self._width, self._height,
                    )
                    if cam_idx != self._index:
                        logger.info(
                            "USBCameraStream primary index %d unavailable; locked onto "
                            "fallback index %d (%s, fourcc=%s).",
                            self._index,
                            cam_idx,
                            label,
                            self._pixel_format or "auto",
                        )
                    return cap, frame

                try:
                    cap.release()
                except Exception:
                    pass

        return None, None

    def _normalize_frame(self, frame: np.ndarray) -> np.ndarray:
        """Ensure returned BGR frame matches exact configured ``(height, width, 3)``."""
        if frame.ndim == 2 and cv2 is not None:
            frame = cv2.cvtColor(frame, cv2.COLOR_GRAY2BGR)
        elif frame.ndim == 3 and frame.shape[2] == 4 and cv2 is not None:
            frame = cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)

        h, w = frame.shape[:2]
        self._native_size = (w, h)
        if (w != self._width or h != self._height) and cv2 is not None:
            # Centre-crop to the target aspect ratio first, so objects are never
            # stretched (e.g. SIGMA-W420 has no 640x480 mode and delivers 800x480;
            # resizing that straight to 640x480 squashed everything by 20%).
            target_ar = self._width / float(self._height)
            if w / float(h) > target_ar + 1e-3:
                crop_w = int(round(h * target_ar))
                x0 = (w - crop_w) // 2
                frame = frame[:, x0 : x0 + crop_w]
            elif w / float(h) < target_ar - 1e-3:
                crop_h = int(round(w / target_ar))
                y0 = (h - crop_h) // 2
                frame = frame[y0 : y0 + crop_h, :]
            ch, cw = frame.shape[:2]
            if cw != self._width or ch != self._height:
                # INTER_AREA only pays off for big reductions; for the usual
                # 725x544 -> 640x480 step it cost ~10% of the Pi's CPU at 30 FPS.
                interp = cv2.INTER_AREA if (cw > 2 * self._width or ch > 2 * self._height) else cv2.INTER_LINEAR
                frame = cv2.resize(frame, (self._width, self._height), interpolation=interp)

        if frame.dtype != np.uint8:
            frame = np.clip(frame, 0, 255).astype(np.uint8)
        return np.ascontiguousarray(frame)

    def start(self, wait_for_device: bool = False) -> bool:
        """Open the camera and start the capture thread.

        With ``wait_for_device=True`` a missing camera is not an error: the thread
        starts anyway and keeps re-probing (the UI shows "camera disconnected")
        until the camera appears. There is no simulated-camera fallback.
        """
        if cv2 is None:
            logger.warning("OpenCV (cv2) is unavailable; USBCameraStream cannot start.")
            return False

        with self._cap_lock:
            if self._running and self._thread is not None and self._thread.is_alive():
                return True

            self._stop_event.clear()
            cap, initial_frame = self._open_capture()
            if cap is None or initial_frame is None:
                self._connected = False
                if not wait_for_device:
                    logger.info("USB camera index %d unavailable.", self._index)
                    self._running = False
                    return False
                logger.warning(
                    "USB camera index %d not available yet; retrying in the background "
                    "(no simulated fallback).", self._index,
                )
                self._running = True
                self._thread = threading.Thread(
                    target=self._capture_loop, name=f"usb-camera-{self._index}", daemon=True
                )
                self._thread.start()
                return True

            self._cap = cap
            self._connected = True
            self._running = True

            now = time.monotonic()
            with self._frame_lock:
                self._latest_frame = initial_frame
                self._frame_seq += 1
                self._frame_cond.notify_all()
                self._latest_ts = now
                self._fps_timestamps.clear()
                self._fps_timestamps.append(now)

            self._thread = threading.Thread(
                target=self._capture_loop,
                name=f"usb-camera-{self._index}",
                daemon=True,
            )
            self._thread.start()
            logger.info(
                "USBCameraStream started on index %d (%dx%d, backend=%s, fourcc=%s).",
                self._active_index,
                self._width,
                self._height,
                self._backend_name,
                self._pixel_format or "auto",
            )
            return True

    def _capture_loop(self) -> None:
        """Continuously grab frames to flush driver buffers and auto-recover on unplug."""
        consecutive_failures = 0
        reconnect_delay = self._reconnect_interval
        max_failures_before_reconnect = 5

        while not self._stop_event.is_set():
            with self._cap_lock:
                cap = self._cap

            if cap is None or not cap.isOpened():
                self._connected = False
                if self._stop_event.wait(reconnect_delay):
                    break
                new_cap, initial_frame = self._open_capture()
                if new_cap is not None and initial_frame is not None:
                    with self._cap_lock:
                        self._cap = new_cap
                    now = time.monotonic()
                    with self._frame_lock:
                        self._latest_frame = initial_frame
                        self._frame_seq += 1
                        self._frame_cond.notify_all()
                        self._latest_ts = now
                        self._fps_timestamps.clear()
                        self._fps_timestamps.append(now)
                    self._connected = True
                    consecutive_failures = 0
                    reconnect_delay = self._reconnect_interval
                    logger.info(
                        "USBCameraStream reconnected on index %d (%s).",
                        self._active_index,
                        self._backend_name,
                    )
                else:
                    reconnect_delay = min(1.5, reconnect_delay * 1.5)
                continue

            try:
                grabbed = cap.grab()
                if not grabbed:
                    consecutive_failures += 1
                else:
                    ok, raw_frame = cap.retrieve()
                    if ok and raw_frame is not None and raw_frame.size > 0:
                        frame = self._normalize_frame(raw_frame)
                        now = time.monotonic()
                        if cap is not self._exposure_cap:
                            self._exposure_cap = cap
                            self.exposure.reset(cap)
                        self.exposure.update(cap, frame, now)
                        with self._frame_lock:
                            self._latest_frame = frame
                            self._frame_seq += 1
                            self._frame_cond.notify_all()
                            self._latest_ts = now
                            self._fps_timestamps.append(now)
                        consecutive_failures = 0
                        self._connected = True
                        continue
                    consecutive_failures += 1
            except Exception as exc:
                logger.debug("USBCameraStream grab/retrieve error: %s", exc)
                consecutive_failures += 1

            with self._frame_lock:
                last_ts = self._latest_ts
            stale = last_ts > 0.0 and (time.monotonic() - last_ts) > self._stale_timeout_sec
            if consecutive_failures >= max_failures_before_reconnect or stale:
                reason = (
                    "stale frame timeout"
                    if (stale and consecutive_failures < max_failures_before_reconnect)
                    else "lost signal"
                )
                logger.warning(
                    "USBCameraStream %s on index %d; attempting reconnect.",
                    reason,
                    self._active_index,
                )
                self._connected = False
                with self._cap_lock:
                    if self._cap is not None:
                        try:
                            self._cap.release()
                        except Exception:
                            pass
                        self._cap = None
                consecutive_failures = 0
                reconnect_delay = self._reconnect_interval
            else:
                self._stop_event.wait(0.015)

        # Clean up on loop exit
        with self._cap_lock:
            if self._cap is not None:
                try:
                    self._cap.release()
                except Exception:
                    pass
                self._cap = None
        self._connected = False
        self._running = False

    def read(self) -> tuple[bool, np.ndarray | None]:
        if not self._running:
            return False, None
        now = time.monotonic()
        with self._frame_lock:
            if self._latest_frame is None:
                return False, None
            if not self._connected or (now - self._latest_ts) > self._stale_timeout_sec:
                return False, None
            return True, self._latest_frame.copy()

    def get_fps(self) -> float:
        if not self._running:
            return 0.0
        now = time.monotonic()
        with self._frame_lock:
            if len(self._fps_timestamps) < 2:
                return 0.0
            newest = self._fps_timestamps[-1]
            if (now - newest) > 1.5:
                return 0.0
            span = newest - self._fps_timestamps[0]
            if span <= 1e-6:
                return 0.0
            return round((len(self._fps_timestamps) - 1) / span, 2)

    def stop(self) -> None:
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)
        self._thread = None

        with self._cap_lock:
            if self._cap is not None:
                try:
                    self._cap.release()
                except Exception:
                    pass
                self._cap = None

        with self._frame_lock:
            self._latest_frame = None
            self._fps_timestamps.clear()

        self._connected = False
        self._running = False


# =============================================================================
# Procedural 3D-Perspective High-Rise Residential Corridor Simulator
# =============================================================================


class SyntheticCorridorCamera(BaseCamera):
    """Procedural 3D-perspective residential corridor camera for offline & stage demos.

    Features:
    - Renders crisp 640x480 BGR architectural corridor scenes with true 1-point perspective
      tile grids, overhead LED luminaires, two-tone wainscoting, wall signage/safety notices
      (providing hundreds of crisp ORB keypoints outside the ROI), and subtle sensor noise.
    - Adapts seamlessly to gimbal ``(yaw, pitch)`` across the 3 HKU GEA presets:
      ``F3-A`` (Elevator Lobby), ``F3-B`` (Stairwell Entry), and ``F3-C`` (Fire Exit Door),
      with realistic 3D parallax and negative-feedback PID tracking geometry.
    - Supports all 8 scenarios: ``clear``, ``box``, ``ebike``, ``bicycle``, ``person``,
      ``occluded``, ``dim_light``, ``hard_shadow``.
    - Exposes pixel-synchronized normalized ``get_ground_truth_boxes()`` for ``MockYoloDetector``.
    - Degrades gracefully to a pure-NumPy renderer if ``cv2`` is not installed.
    """

    def __init__(
        self,
        width: int = 640,
        height: int = 480,
        nominal_fps: float = 20.0,
    ) -> None:
        super().__init__(width=width, height=height)
        self._nominal_fps = max(1.0, float(nominal_fps))

        self._lock = threading.RLock()
        self._running = False
        self._stopped = False
        self._start_time = time.monotonic()

        self._scenario: str = "clear"
        self._yaw: int = 2048
        self._pitch: int = 2048

        self._fps_timestamps: deque[float] = deque(maxlen=30)
        self._backdrop_cache_key: tuple[str, int, int, int, int] | None = None
        self._backdrop_cache_img: np.ndarray | None = None

        self._last_boxes: list[dict[str, Any]] = []
        self._last_box_state_key: tuple[str, int, int] | None = None
        self._rng = np.random.default_rng(2026)

    @property
    def is_simulated(self) -> bool:
        return True

    def start(self) -> bool:
        with self._lock:
            self._running = True
            self._stopped = False
            self._start_time = time.monotonic()
            self._fps_timestamps.clear()
            return True

    def stop(self) -> None:
        with self._lock:
            self._running = False
            self._stopped = True
            self._fps_timestamps.clear()

    def set_sim_scenario(self, scenario: str) -> None:
        cleaned = str(scenario).strip().lower()
        if cleaned not in VALID_SCENARIOS:
            raise ValueError(
                f"Invalid sim scenario {scenario!r}. Expected one of {VALID_SCENARIOS}."
            )
        with self._lock:
            if cleaned != self._scenario:
                self._scenario = cleaned
                self._last_box_state_key = None

    def get_sim_scenario(self) -> str:
        with self._lock:
            return self._scenario

    def set_sim_pose(self, yaw: int, pitch: int) -> None:
        clamped_yaw = _clamp_int(int(yaw), 0, 4095)
        clamped_pitch = _clamp_int(int(pitch), 0, 4095)
        with self._lock:
            if clamped_yaw != self._yaw or clamped_pitch != self._pitch:
                self._yaw = clamped_yaw
                self._pitch = clamped_pitch
                self._last_box_state_key = None

    def set_sim_spot(self, spot_id: str) -> None:
        """Jump simulated camera pose to canonical anchor for spot A/B/C (or F3-A/B/C)."""
        canonical = _SPOT_ALIASES.get(str(spot_id).strip().lower())
        if canonical is None:
            raise ValueError(f"Unknown sim spot {spot_id!r}. Expected A, B, C (or F3-A/B/C).")
        yaw, pitch = _PRESET_ANCHORS[canonical]
        self.set_sim_pose(yaw, pitch)

    def get_fps(self) -> float:
        with self._lock:
            if self._stopped or not self._running:
                return 0.0
            if len(self._fps_timestamps) < 2:
                return round(self._nominal_fps, 2)
            now = time.monotonic()
            newest = self._fps_timestamps[-1]
            if (now - newest) > 1.5:
                return round(self._nominal_fps, 2)
            span = newest - self._fps_timestamps[0]
            if span <= 1e-6:
                return round(self._nominal_fps, 2)
            measured = (len(self._fps_timestamps) - 1) / span
            return round(min(60.0, measured), 2)

    def get_ground_truth_boxes(self) -> list[dict[str, Any]]:
        with self._lock:
            state_key = (self._scenario, self._yaw, self._pitch)
            if self._last_box_state_key == state_key:
                return [
                    {
                        "bbox": list(item["bbox"]),
                        "category": item["category"],
                        "label": item["label"],
                        "confidence": item["confidence"],
                    }
                    for item in self._last_boxes
                ]
            # Pose or scenario changed since last read(); compute synchronized boxes now.
            _, pan_norm, tilt_norm = self._resolve_pose(self._yaw, self._pitch)
            elapsed = time.monotonic() - self._start_time
            boxes = self._compute_scenario_boxes(self._scenario, pan_norm, tilt_norm, elapsed)
            return [
                {
                    "bbox": list(item["bbox"]),
                    "category": item["category"],
                    "label": item["label"],
                    "confidence": item["confidence"],
                }
                for item in boxes
            ]

    def read(self) -> tuple[bool, np.ndarray | None]:
        with self._lock:
            if self._stopped:
                return False, None
            self._running = True
            now = time.monotonic()
            self._fps_timestamps.append(now)

            scenario = self._scenario
            yaw = self._yaw
            pitch = self._pitch
            elapsed = now - self._start_time

            scene_name, pan_norm, tilt_norm = self._resolve_pose(yaw, pitch)
            if cv2 is not None:
                frame, boxes = self._render_cv2_frame(
                    scene_name=scene_name,
                    scenario=scenario,
                    pan_norm=pan_norm,
                    tilt_norm=tilt_norm,
                    elapsed=elapsed,
                )
            else:
                frame, boxes = self._render_numpy_frame(
                    scene_name=scene_name,
                    scenario=scenario,
                    pan_norm=pan_norm,
                    tilt_norm=tilt_norm,
                    elapsed=elapsed,
                )

            self._last_boxes = boxes
            self._last_box_state_key = (scenario, yaw, pitch)
            return True, frame

    # -------------------------------------------------------------------------
    # Pose & Geometry Helpers
    # -------------------------------------------------------------------------

    @staticmethod
    def _resolve_pose(yaw: int, pitch: int) -> tuple[str, float, float]:
        """Map STS3215 (yaw, pitch) ticks to Guide 6 spot ('A'/'B'/'C') + normalized shift.

        - Spot A (yaw < 1774, anchor 1500/2100): Stairwell, Blue landmark + ArUco #0
        - Spot B (1774..2324, anchor 2048/2048): Fire Exit, Green landmark + ArUco #1
        - Spot C (yaw > 2324, anchor 2600/2080): Corridor End, Amber landmark + ArUco #2

        Sign convention matches official HKU GEA ``yolotracker.py`` PID tracking
        (``reverse_x = True``, ``reverse_y = True``): decreasing yaw shifts image
        features left and decreasing pitch shifts image features up.
        """
        if yaw < _YAW_SPOT_A_MAX:
            scene = "A"
        elif yaw > _YAW_SPOT_C_MIN:
            scene = "C"
        else:
            scene = "B"

        anchor_yaw, anchor_pitch = _PRESET_ANCHORS[scene]
        pan_norm = _clamp((yaw - anchor_yaw) * (0.65 / 640.0), -0.26, 0.26)
        tilt_norm = _clamp((pitch - anchor_pitch) * (0.56 / 480.0), -0.24, 0.24)
        return scene, pan_norm, tilt_norm

    def _corridor_planes(
        self, pan_norm: float, tilt_norm: float
    ) -> dict[str, float]:
        """Compute far-wall and near-frame normalized bounds with 3D depth parallax."""
        return {
            "fx1": 0.24 + pan_norm * 0.78,
            "fx2": 0.76 + pan_norm * 0.78,
            "fy1": 0.11 + tilt_norm * 0.78,
            "fy2": 0.46 + tilt_norm * 0.78,
            "nx1": -0.06 + pan_norm * 1.24,
            "nx2": 1.06 + pan_norm * 1.24,
            "ny1": -0.06 + tilt_norm * 1.18,
            "ny2": 1.08 + tilt_norm * 1.18,
        }

    @staticmethod
    def _persp_s(depth_d: float) -> float:
        """Map linear world depth ``d in [0, 1]`` (0=far back wall, 1=near camera)
        to perspective screen interpolation factor ``s in [0, 1]``."""
        z_far = 3.2
        z_near = 1.0
        z = z_far - depth_d * (z_far - z_near)
        inv_far = 1.0 / z_far
        inv_near = 1.0 / z_near
        return (1.0 / z - inv_far) / (inv_near - inv_far)

    def _px(self, nx: float, ny: float) -> tuple[int, int]:
        return int(round(nx * self._width)), int(round(ny * self._height))

    def _floor_pt(self, pl: dict[str, float], u: float, depth_d: float) -> tuple[int, int]:
        s = self._persp_s(depth_d)
        lx = pl["fx1"] + (pl["nx1"] - pl["fx1"]) * s
        rx = pl["fx2"] + (pl["nx2"] - pl["fx2"]) * s
        y = pl["fy2"] + (pl["ny2"] - pl["fy2"]) * s
        return self._px(lx + (rx - lx) * u, y)

    def _ceiling_pt(self, pl: dict[str, float], u: float, depth_d: float) -> tuple[int, int]:
        s = self._persp_s(depth_d)
        lx = pl["fx1"] + (pl["nx1"] - pl["fx1"]) * s
        rx = pl["fx2"] + (pl["nx2"] - pl["fx2"]) * s
        y = pl["fy1"] + (pl["ny1"] - pl["fy1"]) * s
        return self._px(lx + (rx - lx) * u, y)

    def _left_wall_pt(self, pl: dict[str, float], depth_d: float, v: float) -> tuple[int, int]:
        s = self._persp_s(depth_d)
        x = pl["fx1"] + (pl["nx1"] - pl["fx1"]) * s
        ty = pl["fy1"] + (pl["ny1"] - pl["fy1"]) * s
        by = pl["fy2"] + (pl["ny2"] - pl["fy2"]) * s
        return self._px(x, ty + (by - ty) * v)

    def _right_wall_pt(self, pl: dict[str, float], depth_d: float, v: float) -> tuple[int, int]:
        s = self._persp_s(depth_d)
        x = pl["fx2"] + (pl["nx2"] - pl["fx2"]) * s
        ty = pl["fy1"] + (pl["ny1"] - pl["fy1"]) * s
        by = pl["fy2"] + (pl["ny2"] - pl["fy2"]) * s
        return self._px(x, ty + (by - ty) * v)

    def _back_pt(self, pl: dict[str, float], u: float, v: float) -> tuple[int, int]:
        x = pl["fx1"] + (pl["fx2"] - pl["fx1"]) * u
        y = pl["fy1"] + (pl["fy2"] - pl["fy1"]) * v
        return self._px(x, y)

    def _normalize_bbox(
        self, x1: float, y1: float, x2: float, y2: float
    ) -> list[float] | None:
        nx1 = _clamp(x1 / self._width, 0.0, 1.0)
        ny1 = _clamp(y1 / self._height, 0.0, 1.0)
        nx2 = _clamp(x2 / self._width, 0.0, 1.0)
        ny2 = _clamp(y2 / self._height, 0.0, 1.0)
        if (nx2 - nx1) < 0.02 or (ny2 - ny1) < 0.02:
            return None
        return [round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4)]

    # -------------------------------------------------------------------------
    # OpenCV Procedural 3D Architectural Renderer
    # -------------------------------------------------------------------------

    def _get_cached_backdrop(
        self, scene_name: str, pan_norm: float, tilt_norm: float
    ) -> np.ndarray:
        pan_q = int(round(pan_norm * self._width))
        tilt_q = int(round(tilt_norm * self._height))
        key = (scene_name, pan_q, tilt_q, self._width, self._height)
        if self._backdrop_cache_key == key and self._backdrop_cache_img is not None:
            return self._backdrop_cache_img

        img = self._render_corridor_backdrop_cv2(
            scene_name,
            pan_q / float(self._width),
            tilt_q / float(self._height),
        )
        self._backdrop_cache_key = key
        self._backdrop_cache_img = img
        return img

    def _generate_aruco_marker_bgr(self, marker_id: int, size_px: int = 48) -> np.ndarray:
        """Generate a crisp ``DICT_4X4_50`` ArUco marker image (OpenCV 4.x & 5.x safe)."""
        size_px = max(24, int(size_px))
        if cv2 is not None and hasattr(cv2, "aruco"):
            try:
                aruco_dict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
                if hasattr(cv2.aruco, "generateImageMarker"):
                    gray = cv2.aruco.generateImageMarker(aruco_dict, int(marker_id), size_px)
                elif hasattr(aruco_dict, "generateImageMarker"):
                    gray = aruco_dict.generateImageMarker(int(marker_id), size_px)
                else:
                    gray = cv2.aruco.drawMarker(aruco_dict, int(marker_id), size_px)
                return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
            except Exception as exc:
                logger.debug("cv2.aruco marker generation fallback: %s", exc)

        # Fallback exact DICT_4X4_50 4x4 interior bit patterns for IDs 0, 1, 2
        fallback_bits = {
            0: [[1, 0, 1, 1], [0, 1, 0, 1], [0, 0, 1, 1], [0, 0, 1, 0]],
            1: [[0, 0, 0, 0], [1, 1, 1, 1], [1, 0, 0, 1], [1, 0, 1, 0]],
            2: [[0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 0], [1, 1, 0, 1]],
        }
        bits = fallback_bits.get(int(marker_id), fallback_bits[0])
        grid = np.zeros((6, 6), dtype=np.uint8)
        for r in range(4):
            for c in range(4):
                grid[r + 1, c + 1] = 255 if bits[r][c] else 0
        if cv2 is not None:
            gray = cv2.resize(grid, (size_px, size_px), interpolation=cv2.INTER_NEAREST)
            return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
        scale = max(1, size_px // 6)
        up = np.repeat(np.repeat(grid, scale, axis=0), scale, axis=1)
        return np.stack([up, up, up], axis=-1)

    def _draw_aruco_plaque(
        self,
        img: np.ndarray,
        pl: dict[str, float],
        *,
        marker_id: int,
        spot_tag: str,
        accent_bgr: tuple[int, int, int],
        u_center: float,
        v_center: float,
    ) -> None:
        """Mount a crisp white-bordered DICT_4X4_50 ArUco marker plaque on the upper wall."""
        h, w = img.shape[:2]
        cx, cy = self._back_pt(pl, u_center, v_center)
        marker_sz = max(36, int(round(min(w, h) * 0.105)))  # ~50px at 640x480
        quiet = max(7, marker_sz // 6)                      # generous white quiet zone
        hdr_h = max(12, marker_sz // 4)

        card_w = marker_sz + 2 * quiet
        card_h = hdr_h + marker_sz + 2 * quiet

        x1 = cx - card_w // 2
        y1 = cy - card_h // 2
        x2 = x1 + card_w
        y2 = y1 + card_h

        # Keep entire plaque cleanly inside frame bounds
        if x1 < 4:
            x2 += 4 - x1
            x1 = 4
        if y1 < 4:
            y2 += 4 - y1
            y1 = 4
        if x2 > w - 4:
            x1 -= x2 - (w - 4)
            x2 = w - 4
        if y2 > h - 4:
            y1 -= y2 - (h - 4)
            y2 = h - 4

        # Subtle drop shadow behind mounted plaque
        cv2.rectangle(img, (x1 + 2, y1 + 2), (x2 + 2, y2 + 2), (76, 82, 88), -1)
        # Pure-white quiet zone background
        cv2.rectangle(img, (x1, y1), (x2, y2), (255, 255, 255), -1)
        # Color-coded spot header strip ABOVE quiet zone (never touches ArUco border)
        cv2.rectangle(img, (x1, y1), (x2, y1 + hdr_h), accent_bgr, -1)
        cv2.putText(
            img,
            spot_tag,
            (x1 + 5, y1 + hdr_h - 3),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.28, w / 2100.0),
            (255, 255, 255),
            1,
            cv2.LINE_AA,
        )

        # Blit crisp pixel-aligned ArUco marker inside white quiet zone
        marker_bgr = self._generate_aruco_marker_bgr(marker_id, marker_sz)
        mx1 = x1 + quiet
        my1 = y1 + hdr_h + quiet
        mx2 = mx1 + marker_bgr.shape[1]
        my2 = my1 + marker_bgr.shape[0]
        if mx1 >= 0 and my1 >= 0 and mx2 <= w and my2 <= h:
            img[my1:my2, mx1:mx2] = marker_bgr

        cv2.rectangle(img, (x1, y1), (x2, y2), (62, 68, 76), 1)

    def _render_unknown_spot_cv2(
        self, pan_norm: float, tilt_norm: float
    ) -> np.ndarray:
        """Render a plain unregistered hallway with NO ArUco marker and NO A/B/C landmarks.

        Designed to pass brightness/sharpness quality gates cleanly while failing both
        ArUco detection and ORB spot matching (triggering ``UNKNOWN_SPOT`` / 不认识这个地方).
        """
        w, h = self._width, self._height
        img = np.zeros((h, w, 3), dtype=np.uint8)
        pan_px = int(round(pan_norm * w))
        tilt_px = int(round(tilt_norm * h))

        # Plain smooth warm-cream ceiling, plaster walls & beige linoleum floor
        horizon_y = _clamp_int(int(0.49 * h) + tilt_px, int(0.25 * h), int(0.70 * h))
        ceil_y = _clamp_int(int(0.16 * h) + tilt_px, int(0.05 * h), horizon_y - 40)

        img[:ceil_y, :] = (208, 212, 216)
        img[ceil_y:horizon_y, :] = (196, 206, 214)
        img[horizon_y:, :] = (164, 174, 182)

        # Gentle vertical gradient for realistic plaster illumination
        yy = np.linspace(0.92, 1.05, h, dtype=np.float32)[:, np.newaxis, np.newaxis]
        img = np.clip(img.astype(np.float32) * yy, 0, 255).astype(np.uint8)

        # Minimal plain unmarked drywall corner & flush off-center beige door (no signs/tags)
        corner_x = _clamp_int(int(0.32 * w) + pan_px, 40, w - 40)
        cv2.line(img, (corner_x, ceil_y), (corner_x, horizon_y), (168, 176, 184), 2, cv2.LINE_AA)
        cv2.line(img, (0, horizon_y), (w, horizon_y), (138, 146, 154), 2, cv2.LINE_AA)
        cv2.line(img, (0, ceil_y), (w, ceil_y), (176, 182, 188), 1, cv2.LINE_AA)

        # Simple smooth flush apartment door on right (different scale/color from A/B/C)
        dx1 = _clamp_int(int(0.62 * w) + pan_px, 10, w - 80)
        dx2 = _clamp_int(dx1 + int(0.18 * w), dx1 + 20, w - 10)
        dy1 = _clamp_int(ceil_y + int(0.06 * h), 10, horizon_y - 30)
        cv2.rectangle(img, (dx1, dy1), (dx2, horizon_y), (172, 184, 196), -1)
        cv2.rectangle(img, (dx1, dy1), (dx2, horizon_y), (138, 148, 158), 2)
        cv2.circle(img, (dx1 + 14, (dy1 + horizon_y) // 2 + 8), 4, (124, 132, 140), -1, cv2.LINE_AA)

        # Subtle matte drywall micro-grain so Laplacian sharpness stays healthy (> 45)
        # without introducing A/B/C ORB landmarks
        grain_rng = np.random.default_rng(7711)
        grain = grain_rng.normal(0.0, 4.2, size=img.shape).astype(np.float32)
        img = np.clip(img.astype(np.float32) + grain, 0, 255).astype(np.uint8)
        return img

    def _render_corridor_backdrop_cv2(
        self, scene_name: str, pan_norm: float, tilt_norm: float
    ) -> np.ndarray:
        """Render the static 3D architectural corridor backdrop for Guide 6 spot A/B/C."""
        w, h = self._width, self._height
        pl = self._corridor_planes(pan_norm, tilt_norm)
        img = np.zeros((h, w, 3), dtype=np.uint8)

        # Distinct architectural palettes & floor/ceiling layouts per spot (strong ORB separation)
        if scene_name == "A":  # Spot A: Stairwell (Blue landmark + ArUco #0)
            floor_a = (186, 193, 200)
            floor_b = (176, 183, 191)
            wall_upper = (192, 198, 204)
            wall_lower = (142, 150, 158)
            back_col = (160, 166, 174)
            ceil_col = (194, 200, 206)
            tile_cols = 6
        elif scene_name == "B":  # Spot B: Fire Exit (Green landmark + ArUco #1)
            floor_a = (188, 196, 194)
            floor_b = (178, 186, 184)
            wall_upper = (190, 199, 196)
            wall_lower = (138, 148, 146)
            back_col = (160, 168, 166)
            ceil_col = (193, 200, 198)
            tile_cols = 5
        else:  # Spot C: Corridor End (Amber landmark + ArUco #2)
            floor_a = (192, 201, 212)
            floor_b = (181, 191, 202)
            wall_upper = (194, 201, 210)
            wall_lower = (144, 152, 162)
            back_col = (166, 172, 180)
            ceil_col = (198, 204, 210)
            tile_cols = 7

        # 1. Ceiling base polygon
        ceil_poly = np.array(
            [
                self._ceiling_pt(pl, 0.0, 0.0),
                self._ceiling_pt(pl, 1.0, 0.0),
                self._ceiling_pt(pl, 1.0, 1.0),
                self._ceiling_pt(pl, 0.0, 1.0),
            ],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, ceil_poly, ceil_col, cv2.LINE_AA)

        # Distinct ceiling luminaire layouts per spot for extra ORB uniqueness
        if scene_name == "A":
            for d_panel in (0.20, 0.48, 0.76):
                cv2.line(img, self._ceiling_pt(pl, 0.0, d_panel), self._ceiling_pt(pl, 1.0, d_panel), (164, 172, 180), 1, cv2.LINE_AA)
            for d0, d1 in ((0.14, 0.28), (0.46, 0.62), (0.78, 0.92)):
                housing = np.array(
                    [self._ceiling_pt(pl, 0.34, d0), self._ceiling_pt(pl, 0.66, d0), self._ceiling_pt(pl, 0.66, d1), self._ceiling_pt(pl, 0.34, d1)],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, housing, (148, 156, 166), cv2.LINE_AA)
                lens = np.array(
                    [self._ceiling_pt(pl, 0.37, d0 + 0.015), self._ceiling_pt(pl, 0.63, d0 + 0.015), self._ceiling_pt(pl, 0.63, d1 - 0.015), self._ceiling_pt(pl, 0.37, d1 - 0.015)],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, lens, (242, 248, 254), cv2.LINE_AA)
                cv2.polylines(img, [housing], True, (118, 126, 138), 1, cv2.LINE_AA)
        elif scene_name == "B":
            for d_panel in (0.30, 0.68):
                cv2.line(img, self._ceiling_pt(pl, 0.0, d_panel), self._ceiling_pt(pl, 1.0, d_panel), (156, 168, 162), 1, cv2.LINE_AA)
            for d0, d1 in ((0.22, 0.42), (0.64, 0.84)):
                housing = np.array(
                    [self._ceiling_pt(pl, 0.26, d0), self._ceiling_pt(pl, 0.74, d0), self._ceiling_pt(pl, 0.74, d1), self._ceiling_pt(pl, 0.26, d1)],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, housing, (142, 154, 148), cv2.LINE_AA)
                lens = np.array(
                    [self._ceiling_pt(pl, 0.30, d0 + 0.02), self._ceiling_pt(pl, 0.70, d0 + 0.02), self._ceiling_pt(pl, 0.70, d1 - 0.02), self._ceiling_pt(pl, 0.30, d1 - 0.02)],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, lens, (240, 250, 244), cv2.LINE_AA)
                cv2.polylines(img, [housing], True, (110, 124, 116), 1, cv2.LINE_AA)
        else:  # Spot C: twin recessed downlight rows
            for d_spot in (0.18, 0.46, 0.74):
                for u_spot in (0.32, 0.68):
                    c_pt = self._ceiling_pt(pl, u_spot, d_spot)
                    rx = max(6, int((0.022 + 0.026 * d_spot) * w))
                    ry = max(3, int((0.008 + 0.010 * d_spot) * h))
                    cv2.ellipse(img, c_pt, (rx, ry), 0.0, 0.0, 360.0, (124, 130, 138), -1, cv2.LINE_AA)
                    cv2.ellipse(img, c_pt, (max(3, rx - 3), max(2, ry - 1)), 0.0, 0.0, 360.0, (242, 246, 252), -1, cv2.LINE_AA)

        # 2. Perspective tiled corridor floor
        rows = 8
        for r in range(rows):
            d0 = r / rows
            d1 = (r + 1) / rows
            depth_shade = 0.84 + 0.16 * ((d0 + d1) * 0.5)
            for c in range(tile_cols):
                u0 = c / tile_cols
                u1 = (c + 1) / tile_cols
                base = floor_a if ((r + c) % 2 == 0) else floor_b
                center_dist = abs((u0 + u1) * 0.5 - 0.5)
                sheen = max(0.0, 1.0 - center_dist * 2.4) * 11.0
                col = tuple(
                    int(_clamp(ch * depth_shade + sheen, 0, 255)) for ch in base
                )
                quad = np.array(
                    [
                        self._floor_pt(pl, u0, d0),
                        self._floor_pt(pl, u1, d0),
                        self._floor_pt(pl, u1, d1),
                        self._floor_pt(pl, u0, d1),
                    ],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, quad, col, cv2.LINE_AA)
                cv2.polylines(img, [quad], True, (132, 138, 144), 1, cv2.LINE_AA)

        # Subtle architectural border tile inlay along left & right floor edges
        border_col = (126, 114, 96) if scene_name == "A" else ((104, 126, 114) if scene_name == "B" else (112, 122, 136))
        for side_u0, side_u1 in ((0.0, 0.045), (0.955, 1.0)):
            strip = np.array(
                [
                    self._floor_pt(pl, side_u0, 0.0),
                    self._floor_pt(pl, side_u1, 0.0),
                    self._floor_pt(pl, side_u1, 1.0),
                    self._floor_pt(pl, side_u0, 1.0),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, strip, border_col, cv2.LINE_AA)

        # Fire-exit threshold yellow/charcoal keep-clear hazard band on Spot B
        if scene_name == "B":
            self._draw_keep_clear_threshold(img, pl)

        # 3. Left & Right Perspective Walls (distinct blue / green / amber ORB landmarks)
        self._draw_side_walls(img, pl, wall_upper, wall_lower, scene_name)

        # 4. Back Wall (Spot A Stairwell + ArUco #0 | Spot B Fire Exit + ArUco #1 | Spot C Corridor End + ArUco #2)
        back_poly = np.array(
            [
                self._back_pt(pl, 0.0, 0.0),
                self._back_pt(pl, 1.0, 0.0),
                self._back_pt(pl, 1.0, 1.0),
                self._back_pt(pl, 0.0, 1.0),
            ],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, back_poly, back_col, cv2.LINE_AA)

        if scene_name == "A":
            self._draw_back_stairwell(img, pl)
            self._draw_aruco_plaque(
                img,
                pl,
                marker_id=0,
                spot_tag="A #0",
                accent_bgr=(216, 116, 18),
                u_center=0.11,
                v_center=0.31,
            )
        elif scene_name == "B":
            self._draw_back_fire_exit(img, pl)
            self._draw_aruco_plaque(
                img,
                pl,
                marker_id=1,
                spot_tag="B #1",
                accent_bgr=(64, 168, 44),
                u_center=0.89,
                v_center=0.31,
            )
        else:
            self._draw_back_corridor_end(img, pl)
            self._draw_aruco_plaque(
                img,
                pl,
                marker_id=2,
                spot_tag="C #2",
                accent_bgr=(18, 140, 224),
                u_center=0.86,
                v_center=0.31,
            )

        # Crisp structural corner edges between walls, ceiling, and floor
        edge_col = (94, 100, 106)
        cv2.polylines(img, [back_poly], True, edge_col, 1, cv2.LINE_AA)
        for corner in (
            (self._back_pt(pl, 0.0, 0.0), self._ceiling_pt(pl, 0.0, 1.0)),
            (self._back_pt(pl, 1.0, 0.0), self._ceiling_pt(pl, 1.0, 1.0)),
            (self._back_pt(pl, 0.0, 1.0), self._floor_pt(pl, 0.0, 1.0)),
            (self._back_pt(pl, 1.0, 1.0), self._floor_pt(pl, 1.0, 1.0)),
        ):
            cv2.line(img, corner[0], corner[1], edge_col, 1, cv2.LINE_AA)

        # 5. Subtle smooth ambient vignette & overhead LED gradient for photographic depth
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        cx_n = (xx - w * 0.5) / (w * 0.5)
        cy_n = (yy - h * 0.36) / (h * 0.64)
        radial = np.sqrt(cx_n * cx_n * 0.55 + cy_n * cy_n * 0.45)
        ambient = np.clip(1.04 - 0.14 * radial, 0.84, 1.06)[:, :, np.newaxis]
        img = np.clip(img.astype(np.float32) * ambient, 0, 255).astype(np.uint8)
        return img

    def _draw_keep_clear_threshold(
        self, img: np.ndarray, pl: dict[str, float]
    ) -> None:
        """Draw subtle architectural keep-clear chevron band near fire exit threshold."""
        d0, d1 = 0.02, 0.14
        band = np.array(
            [
                self._floor_pt(pl, 0.16, d0),
                self._floor_pt(pl, 0.84, d0),
                self._floor_pt(pl, 0.84, d1),
                self._floor_pt(pl, 0.16, d1),
            ],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, band, (64, 178, 218), cv2.LINE_AA)
        stripes = 10
        for i in range(0, stripes, 2):
            ua = 0.16 + 0.68 * (i / stripes)
            ub = 0.16 + 0.68 * ((i + 1) / stripes)
            ua2 = min(0.84, ua + 0.035)
            ub2 = min(0.84, ub + 0.035)
            stripe = np.array(
                [
                    self._floor_pt(pl, ua, d0),
                    self._floor_pt(pl, ub, d0),
                    self._floor_pt(pl, ub2, d1),
                    self._floor_pt(pl, ua2, d1),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, stripe, (54, 58, 64), cv2.LINE_AA)
        cv2.polylines(img, [band], True, (50, 54, 58), 1, cv2.LINE_AA)

    def _draw_side_walls(
        self,
        img: np.ndarray,
        pl: dict[str, float],
        wall_upper: tuple[int, int, int],
        wall_lower: tuple[int, int, int],
        scene_name: str,
    ) -> None:
        """Draw left and right perspective walls with rich architectural ORB landmarks."""
        # Base upper & lower dado panels (5 depth slices for smooth longitudinal shading)
        slices = 5
        for side in ("left", "right"):
            pt_fn = self._left_wall_pt if side == "left" else self._right_wall_pt
            side_bias = 0.96 if side == "left" else 1.00
            for i in range(slices):
                d0 = i / slices
                d1 = (i + 1) / slices
                shade = (0.85 + 0.15 * ((d0 + d1) * 0.5)) * side_bias
                u_col = tuple(int(_clamp(c * shade, 0, 255)) for c in wall_upper)
                l_col = tuple(int(_clamp(c * shade, 0, 255)) for c in wall_lower)

                upper_q = np.array(
                    [pt_fn(pl, d0, 0.0), pt_fn(pl, d1, 0.0), pt_fn(pl, d1, 0.56), pt_fn(pl, d0, 0.56)],
                    dtype=np.int32,
                )
                lower_q = np.array(
                    [pt_fn(pl, d0, 0.56), pt_fn(pl, d1, 0.56), pt_fn(pl, d1, 0.93), pt_fn(pl, d0, 0.93)],
                    dtype=np.int32,
                )
                skirt_q = np.array(
                    [pt_fn(pl, d0, 0.93), pt_fn(pl, d1, 0.93), pt_fn(pl, d1, 1.0), pt_fn(pl, d0, 1.0)],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, upper_q, u_col, cv2.LINE_AA)
                cv2.fillConvexPoly(img, lower_q, l_col, cv2.LINE_AA)
                cv2.fillConvexPoly(img, skirt_q, (72, 78, 84), cv2.LINE_AA)

            # Architectural dado rail & panel joints
            cv2.line(img, pt_fn(pl, 0.0, 0.56), pt_fn(pl, 1.0, 0.56), (92, 98, 106), 2, cv2.LINE_AA)
            cv2.line(img, pt_fn(pl, 0.0, 0.545), pt_fn(pl, 1.0, 0.545), (218, 222, 226), 1, cv2.LINE_AA)
            for d_seam in (0.25, 0.52, 0.78):
                cv2.line(img, pt_fn(pl, d_seam, 0.0), pt_fn(pl, d_seam, 0.93), (126, 132, 138), 1, cv2.LINE_AA)

        # ---- Left & Right Wall Architectural Landmarks (distinct per Guide 6 spot A/B/C) ----
        if scene_name == "A":  # Spot A: Stairwell (Blue & White landmark + rich ORB corners)
            # Left wall: Tall Electrical Riser Shaft Door + Blue Safety Stripe + Evacuation Grid Map
            riser = np.array(
                [
                    self._left_wall_pt(pl, 0.54, 0.12),
                    self._left_wall_pt(pl, 0.88, 0.12),
                    self._left_wall_pt(pl, 0.88, 0.94),
                    self._left_wall_pt(pl, 0.54, 0.94),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, riser, (124, 134, 146), cv2.LINE_AA)
            cv2.polylines(img, [riser], True, (56, 64, 74), 2, cv2.LINE_AA)
            # Royal-blue architectural landmark header stripe on riser door
            r_blue = np.array(
                [
                    self._left_wall_pt(pl, 0.56, 0.15),
                    self._left_wall_pt(pl, 0.86, 0.15),
                    self._left_wall_pt(pl, 0.86, 0.24),
                    self._left_wall_pt(pl, 0.56, 0.24),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, r_blue, (216, 116, 18), cv2.LINE_AA)
            for v_slat in (0.64, 0.69, 0.74, 0.79, 0.84):
                cv2.line(img, self._left_wall_pt(pl, 0.60, v_slat), self._left_wall_pt(pl, 0.82, v_slat), (62, 70, 82), 2, cv2.LINE_AA)
            tri = np.array(
                [
                    self._left_wall_pt(pl, 0.71, 0.30),
                    self._left_wall_pt(pl, 0.79, 0.44),
                    self._left_wall_pt(pl, 0.63, 0.44),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, tri, (36, 198, 246), cv2.LINE_AA)
            cv2.polylines(img, [tri], True, (36, 40, 48), 2, cv2.LINE_AA)

            # Blue-framed Evacuation Floor Plan Map (far-left)
            evac = np.array(
                [
                    self._left_wall_pt(pl, 0.14, 0.22),
                    self._left_wall_pt(pl, 0.44, 0.22),
                    self._left_wall_pt(pl, 0.44, 0.52),
                    self._left_wall_pt(pl, 0.14, 0.52),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, evac, (242, 246, 250), cv2.LINE_AA)
            cv2.polylines(img, [evac], True, (212, 112, 16), 2, cv2.LINE_AA)
            for v_g in (0.28, 0.36, 0.44):
                cv2.line(img, self._left_wall_pt(pl, 0.18, v_g), self._left_wall_pt(pl, 0.40, v_g), (156, 108, 56), 1, cv2.LINE_AA)
            for d_g in (0.22, 0.30, 0.38):
                cv2.line(img, self._left_wall_pt(pl, d_g, 0.26), self._left_wall_pt(pl, d_g, 0.48), (156, 108, 56), 1, cv2.LINE_AA)

            # Right wall: Concrete Pillar + Blue Landmark Stripe + Bulkhead Lamp + Blue Stair Placard
            pillar = np.array(
                [
                    self._right_wall_pt(pl, 0.30, 0.00),
                    self._right_wall_pt(pl, 0.56, 0.00),
                    self._right_wall_pt(pl, 0.56, 0.94),
                    self._right_wall_pt(pl, 0.30, 0.94),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, pillar, (156, 164, 172), cv2.LINE_AA)
            cv2.polylines(img, [pillar], True, (84, 90, 98), 1, cv2.LINE_AA)
            bumper = np.array(
                [
                    self._right_wall_pt(pl, 0.30, 0.62),
                    self._right_wall_pt(pl, 0.56, 0.62),
                    self._right_wall_pt(pl, 0.56, 0.72),
                    self._right_wall_pt(pl, 0.30, 0.72),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, bumper, (216, 118, 22), cv2.LINE_AA)
            lamp_box = np.array(
                [
                    self._right_wall_pt(pl, 0.66, 0.16),
                    self._right_wall_pt(pl, 0.86, 0.16),
                    self._right_wall_pt(pl, 0.86, 0.27),
                    self._right_wall_pt(pl, 0.66, 0.27),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, lamp_box, (238, 242, 248), cv2.LINE_AA)
            cv2.polylines(img, [lamp_box], True, (72, 78, 88), 2, cv2.LINE_AA)
            cv2.circle(img, self._right_wall_pt(pl, 0.71, 0.215), max(4, self._width // 110), (248, 252, 255), -1, cv2.LINE_AA)
            cv2.circle(img, self._right_wall_pt(pl, 0.81, 0.215), max(4, self._width // 110), (248, 252, 255), -1, cv2.LINE_AA)
            st_sign = np.array(
                [
                    self._right_wall_pt(pl, 0.66, 0.34),
                    self._right_wall_pt(pl, 0.88, 0.34),
                    self._right_wall_pt(pl, 0.88, 0.52),
                    self._right_wall_pt(pl, 0.66, 0.52),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, st_sign, (206, 110, 18), cv2.LINE_AA)
            cv2.polylines(img, [st_sign], True, (242, 246, 252), 2, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.70, 0.41), self._right_wall_pt(pl, 0.84, 0.41), (246, 250, 255), 2, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.70, 0.47), self._right_wall_pt(pl, 0.80, 0.47), (220, 232, 246), 1, cv2.LINE_AA)

        elif scene_name == "B":  # Spot B: Fire Exit (Green & White landmark)
            # Left wall: Red Fire Hose Reel Cabinet + Horizontal Sprinkler Conduit
            cv2.line(img, self._left_wall_pt(pl, 0.0, 0.09), self._left_wall_pt(pl, 1.0, 0.09), (44, 52, 182), 4, cv2.LINE_AA)
            cab = np.array(
                [
                    self._left_wall_pt(pl, 0.38, 0.24),
                    self._left_wall_pt(pl, 0.72, 0.24),
                    self._left_wall_pt(pl, 0.72, 0.74),
                    self._left_wall_pt(pl, 0.38, 0.74),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, cab, (42, 48, 176), cv2.LINE_AA)
            cv2.polylines(img, [cab], True, (26, 30, 112), 2, cv2.LINE_AA)
            cab_win = np.array(
                [
                    self._left_wall_pt(pl, 0.43, 0.31),
                    self._left_wall_pt(pl, 0.67, 0.31),
                    self._left_wall_pt(pl, 0.67, 0.56),
                    self._left_wall_pt(pl, 0.43, 0.56),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, cab_win, (82, 92, 134), cv2.LINE_AA)
            cv2.polylines(img, [cab_win], True, (224, 228, 232), 1, cv2.LINE_AA)
            cv2.circle(img, self._left_wall_pt(pl, 0.55, 0.44), max(8, self._width // 55), (44, 50, 208), 3, cv2.LINE_AA)

            # Right wall: Emerald-Green Illuminated EXIT Plaque + Green Fire Checklist Board
            r_exit = np.array(
                [
                    self._right_wall_pt(pl, 0.16, 0.16),
                    self._right_wall_pt(pl, 0.46, 0.16),
                    self._right_wall_pt(pl, 0.46, 0.32),
                    self._right_wall_pt(pl, 0.16, 0.32),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, r_exit, (58, 168, 64), cv2.LINE_AA)
            cv2.polylines(img, [r_exit], True, (232, 248, 234), 2, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.22, 0.24), self._right_wall_pt(pl, 0.40, 0.24), (244, 255, 246), 3, cv2.LINE_AA)

            chk = np.array(
                [
                    self._right_wall_pt(pl, 0.54, 0.20),
                    self._right_wall_pt(pl, 0.86, 0.20),
                    self._right_wall_pt(pl, 0.86, 0.54),
                    self._right_wall_pt(pl, 0.54, 0.54),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, chk, (236, 242, 238), cv2.LINE_AA)
            cv2.polylines(img, [chk], True, (56, 64, 60), 2, cv2.LINE_AA)
            chk_hdr = np.array(
                [
                    self._right_wall_pt(pl, 0.56, 0.22),
                    self._right_wall_pt(pl, 0.84, 0.22),
                    self._right_wall_pt(pl, 0.84, 0.29),
                    self._right_wall_pt(pl, 0.56, 0.29),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, chk_hdr, (46, 152, 62), cv2.LINE_AA)
            for v_row in (0.34, 0.39, 0.44, 0.49):
                cv2.line(img, self._right_wall_pt(pl, 0.59, v_row), self._right_wall_pt(pl, 0.81, v_row), (78, 86, 82), 1, cv2.LINE_AA)
            al2 = np.array(
                [
                    self._right_wall_pt(pl, 0.24, 0.42),
                    self._right_wall_pt(pl, 0.38, 0.42),
                    self._right_wall_pt(pl, 0.38, 0.53),
                    self._right_wall_pt(pl, 0.24, 0.53),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, al2, (42, 46, 204), cv2.LINE_AA)
            cv2.polylines(img, [al2], True, (24, 26, 118), 1, cv2.LINE_AA)
            cv2.fillConvexPoly(
                img,
                np.array(
                    [
                        self._right_wall_pt(pl, 0.28, 0.45),
                        self._right_wall_pt(pl, 0.34, 0.45),
                        self._right_wall_pt(pl, 0.34, 0.50),
                        self._right_wall_pt(pl, 0.28, 0.50),
                    ],
                    dtype=np.int32,
                ),
                (238, 242, 246),
                cv2.LINE_AA,
            )

        else:  # Spot C: Corridor End (Amber & White landmark)
            # Left wall: Amber-framed Residential Notice Board + Vertical Acoustic Slats
            board = np.array(
                [
                    self._left_wall_pt(pl, 0.42, 0.16),
                    self._left_wall_pt(pl, 0.78, 0.16),
                    self._left_wall_pt(pl, 0.78, 0.50),
                    self._left_wall_pt(pl, 0.42, 0.50),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, board, (240, 242, 244), cv2.LINE_AA)
            cv2.polylines(img, [board], True, (36, 116, 198), 2, cv2.LINE_AA)
            board_hdr = np.array(
                [
                    self._left_wall_pt(pl, 0.44, 0.18),
                    self._left_wall_pt(pl, 0.76, 0.18),
                    self._left_wall_pt(pl, 0.76, 0.25),
                    self._left_wall_pt(pl, 0.44, 0.25),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, board_hdr, (20, 146, 232), cv2.LINE_AA)
            for d_a, d_b, fill_c in ((0.46, 0.59, (224, 236, 248)), (0.62, 0.75, (230, 240, 244))):
                card = np.array(
                    [
                        self._left_wall_pt(pl, d_a, 0.28),
                        self._left_wall_pt(pl, d_b, 0.28),
                        self._left_wall_pt(pl, d_b, 0.46),
                        self._left_wall_pt(pl, d_a, 0.46),
                    ],
                    dtype=np.int32,
                )
                cv2.fillConvexPoly(img, card, fill_c, cv2.LINE_AA)
                cv2.polylines(img, [card], True, (98, 112, 128), 1, cv2.LINE_AA)
                for v_line in (0.31, 0.35, 0.39, 0.43):
                    cv2.line(img, self._left_wall_pt(pl, d_a + 0.02, v_line), self._left_wall_pt(pl, d_b - 0.02, v_line), (72, 82, 96), 1, cv2.LINE_AA)

            # Amber horizontal landmark stripe along left dado + utility cabinet
            amber_band = np.array(
                [
                    self._left_wall_pt(pl, 0.06, 0.57),
                    self._left_wall_pt(pl, 0.36, 0.57),
                    self._left_wall_pt(pl, 0.36, 0.64),
                    self._left_wall_pt(pl, 0.06, 0.64),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, amber_band, (24, 154, 236), cv2.LINE_AA)
            for d_s in (0.12, 0.18, 0.24, 0.30):
                cv2.line(img, self._left_wall_pt(pl, d_s, 0.16), self._left_wall_pt(pl, d_s, 0.50), (112, 122, 134), 2, cv2.LINE_AA)

            # Right wall: Apartment Utility Door + Amber Corridor-End Zone Plaque
            r_door = np.array(
                [
                    self._right_wall_pt(pl, 0.46, 0.14),
                    self._right_wall_pt(pl, 0.80, 0.14),
                    self._right_wall_pt(pl, 0.80, 0.94),
                    self._right_wall_pt(pl, 0.46, 0.94),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, r_door, (132, 140, 148), cv2.LINE_AA)
            cv2.polylines(img, [r_door], True, (68, 74, 82), 2, cv2.LINE_AA)
            for pv0, pv1 in ((0.20, 0.46), (0.54, 0.84)):
                panel = np.array(
                    [
                        self._right_wall_pt(pl, 0.51, pv0),
                        self._right_wall_pt(pl, 0.75, pv0),
                        self._right_wall_pt(pl, 0.75, pv1),
                        self._right_wall_pt(pl, 0.51, pv1),
                    ],
                    dtype=np.int32,
                )
                cv2.polylines(img, [panel], True, (92, 98, 106), 1, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.52, 0.54), self._right_wall_pt(pl, 0.56, 0.54), (214, 218, 224), 2, cv2.LINE_AA)

            plaque = np.array(
                [
                    self._right_wall_pt(pl, 0.10, 0.18),
                    self._right_wall_pt(pl, 0.36, 0.18),
                    self._right_wall_pt(pl, 0.36, 0.36),
                    self._right_wall_pt(pl, 0.10, 0.36),
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, plaque, (22, 138, 224), cv2.LINE_AA)
            cv2.polylines(img, [plaque], True, (242, 246, 250), 2, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.15, 0.25), self._right_wall_pt(pl, 0.31, 0.25), (246, 250, 254), 2, cv2.LINE_AA)
            cv2.line(img, self._right_wall_pt(pl, 0.17, 0.31), self._right_wall_pt(pl, 0.29, 0.31), (220, 236, 248), 1, cv2.LINE_AA)

    def _draw_back_corridor_end(self, img: np.ndarray, pl: dict[str, float]) -> None:
        """Render Spot C Corridor End back wall (brushed steel doors + amber C header)."""
        p1 = self._back_pt(pl, 0.14, 0.20)
        p2 = self._back_pt(pl, 0.70, 1.00)
        cv2.rectangle(img, p1, p2, (58, 62, 70), -1)
        cv2.rectangle(img, p1, p2, (36, 40, 46), 2)

        d_left_1 = self._back_pt(pl, 0.19, 0.26)
        d_left_2 = self._back_pt(pl, 0.415, 1.00)
        d_right_1 = self._back_pt(pl, 0.425, 0.26)
        d_right_2 = self._back_pt(pl, 0.65, 1.00)

        for (x1, y1), (x2, y2) in ((d_left_1, d_left_2), (d_right_1, d_right_2)):
            xa, xb = max(0, min(x1, x2)), min(self._width, max(x1, x2))
            ya, yb = max(0, min(y1, y2)), min(self._height, max(y1, y2))
            if xb > xa and yb > ya:
                grad_x = np.linspace(0.0, 1.0, xb - xa, dtype=np.float32)
                sheen = 162.0 + 28.0 * np.sin(grad_x * math.pi * 1.4 + 0.4)
                panel = np.empty((yb - ya, xb - xa, 3), dtype=np.uint8)
                panel[:, :, 0] = np.clip(sheen * 0.99, 0, 255).astype(np.uint8)
                panel[:, :, 1] = np.clip(sheen * 1.01, 0, 255).astype(np.uint8)
                panel[:, :, 2] = np.clip(sheen * 1.04, 0, 255).astype(np.uint8)
                img[ya:yb, xa:xb] = panel
                cv2.rectangle(img, (xa, ya), (xb, yb), (82, 88, 96), 1)

        cv2.line(img, self._back_pt(pl, 0.42, 0.26), self._back_pt(pl, 0.42, 1.00), (42, 46, 52), 2)

        # Amber-gold Spot C header ("C CORRIDOR END")
        hdr1 = self._back_pt(pl, 0.16, 0.04)
        hdr2 = self._back_pt(pl, 0.68, 0.15)
        cv2.rectangle(img, hdr1, hdr2, (18, 138, 224), -1)
        cv2.rectangle(img, hdr1, hdr2, (236, 244, 252), 1)
        cv2.putText(
            img,
            "C CORRIDOR END",
            self._back_pt(pl, 0.20, 0.12),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.30, self._width / 1780.0),
            (250, 252, 255),
            1,
            cv2.LINE_AA,
        )

        # Brushed call / utility panel below ArUco #2 plaque
        cp1 = self._back_pt(pl, 0.78, 0.66)
        cp2 = self._back_pt(pl, 0.89, 0.90)
        cv2.rectangle(img, cp1, cp2, (148, 154, 162), -1)
        cv2.rectangle(img, cp1, cp2, (64, 70, 78), 1)
        cv2.circle(img, self._back_pt(pl, 0.835, 0.74), max(3, self._width // 175), (32, 184, 252), -1, cv2.LINE_AA)
        cv2.circle(img, self._back_pt(pl, 0.835, 0.83), max(3, self._width // 175), (96, 102, 110), -1, cv2.LINE_AA)

    def _draw_back_stairwell(self, img: np.ndarray, pl: dict[str, float]) -> None:
        """Render Spot A Stairwell back wall (ascending concrete steps + blue landmark)."""
        # Recessed stairwell archway shifted slightly right so ArUco #0 sits cleanly on left pillar
        arch1 = self._back_pt(pl, 0.26, 0.18)
        arch2 = self._back_pt(pl, 0.92, 1.00)
        cv2.rectangle(img, arch1, arch2, (112, 118, 126), -1)
        cv2.rectangle(img, arch1, arch2, (58, 64, 72), 2)

        inner_wall = np.array(
            [
                self._back_pt(pl, 0.26, 0.18),
                self._back_pt(pl, 0.39, 0.26),
                self._back_pt(pl, 0.39, 1.00),
                self._back_pt(pl, 0.26, 1.00),
            ],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, inner_wall, (134, 140, 148), cv2.LINE_AA)

        steps = 8
        for idx in range(steps):
            v_bot = 0.98 - idx * 0.080
            v_top = v_bot - 0.060
            u_left = 0.37 + idx * 0.015
            u_right = 0.90
            tread_col = (168 - idx * 5, 174 - idx * 5, 180 - idx * 5)
            riser_col = (128 - idx * 4, 134 - idx * 4, 140 - idx * 4)
            cv2.rectangle(img, self._back_pt(pl, u_left, v_top), self._back_pt(pl, u_right, v_bot), riser_col, -1)
            cv2.rectangle(img, self._back_pt(pl, u_left, v_top - 0.018), self._back_pt(pl, u_right, v_top), tread_col, -1)
            cv2.line(img, self._back_pt(pl, u_left, v_top), self._back_pt(pl, u_right, v_top), (54, 62, 74), 2)

        # Distinctive Royal-Blue & Chrome handrail ascending along stairs
        rail_start = self._back_pt(pl, 0.32, 0.74)
        rail_end = self._back_pt(pl, 0.84, 0.28)
        rail_mid_start = self._back_pt(pl, 0.32, 0.86)
        rail_mid_end = self._back_pt(pl, 0.84, 0.40)
        for frac in (0.05, 0.35, 0.65, 0.95):
            px = int(rail_start[0] + (rail_end[0] - rail_start[0]) * frac)
            py_top = int(rail_start[1] + (rail_end[1] - rail_start[1]) * frac)
            py_bot = min(int(py_top + (arch2[1] - arch1[1]) * 0.28), arch2[1])
            cv2.line(img, (px, py_top), (px, py_bot), (56, 62, 70), 3, cv2.LINE_AA)
        cv2.line(img, rail_mid_start, rail_mid_end, (198, 128, 42), 2, cv2.LINE_AA)
        cv2.line(img, rail_start, rail_end, (226, 126, 18), 5, cv2.LINE_AA)
        cv2.line(img, rail_start, rail_end, (252, 186, 98), 1, cv2.LINE_AA)

        # Royal-Blue overhead stairwell directional sign ("A STAIRWELL")
        sg1 = self._back_pt(pl, 0.30, 0.04)
        sg2 = self._back_pt(pl, 0.86, 0.14)
        cv2.rectangle(img, sg1, sg2, (212, 110, 14), -1)
        cv2.rectangle(img, sg1, sg2, (238, 246, 254), 1)
        cv2.putText(
            img,
            "A STAIRWELL",
            self._back_pt(pl, 0.38, 0.115),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.32, self._width / 1700.0),
            (250, 252, 255),
            1,
            cv2.LINE_AA,
        )

        # Lower-left Fire Extinguisher alcove underneath ArUco #0 plaque
        ex1 = self._back_pt(pl, 0.05, 0.64)
        ex2 = self._back_pt(pl, 0.18, 0.96)
        cv2.rectangle(img, ex1, ex2, (82, 88, 96), -1)
        cv2.rectangle(img, ex1, ex2, (44, 48, 54), 1)
        cv2.rectangle(img, self._back_pt(pl, 0.085, 0.72), self._back_pt(pl, 0.145, 0.93), (38, 42, 206), -1)
        cv2.rectangle(img, self._back_pt(pl, 0.10, 0.68), self._back_pt(pl, 0.13, 0.72), (48, 52, 58), -1)

    def _draw_back_fire_exit(self, img: np.ndarray, pl: dict[str, float]) -> None:
        """Render Spot B Fire Exit back wall (steel exit doors, push-bar, green EXIT glow)."""
        # Shift door frame slightly left so ArUco #1 plaque sits cleanly on upper-right wall
        fr1 = self._back_pt(pl, 0.14, 0.20)
        fr2 = self._back_pt(pl, 0.76, 1.00)
        cv2.rectangle(img, fr1, fr2, (56, 64, 72), -1)

        dl1 = self._back_pt(pl, 0.17, 0.24)
        dl2 = self._back_pt(pl, 0.445, 0.99)
        dr1 = self._back_pt(pl, 0.455, 0.24)
        dr2 = self._back_pt(pl, 0.73, 0.99)
        cv2.rectangle(img, dl1, dl2, (108, 102, 88), -1)
        cv2.rectangle(img, dr1, dr2, (102, 96, 82), -1)
        cv2.rectangle(img, dl1, dl2, (54, 58, 64), 1)
        cv2.rectangle(img, dr1, dr2, (54, 58, 64), 1)

        for u0, u1 in ((0.33, 0.40), (0.50, 0.57)):
            g1 = self._back_pt(pl, u0, 0.30)
            g2 = self._back_pt(pl, u1, 0.56)
            cv2.rectangle(img, g1, g2, (198, 214, 212), -1)
            cv2.rectangle(img, g1, g2, (48, 54, 62), 2)
            mid_x = (g1[0] + g2[0]) // 2
            mid_y = (g1[1] + g2[1]) // 2
            cv2.line(img, (mid_x, g1[1]), (mid_x, g2[1]), (142, 152, 156), 1)
            cv2.line(img, (g1[0], mid_y), (g2[0], mid_y), (142, 152, 156), 1)

        for u0, u1 in ((0.20, 0.42), (0.48, 0.70)):
            pb1 = self._back_pt(pl, u0, 0.62)
            pb2 = self._back_pt(pl, u1, 0.66)
            cv2.rectangle(img, pb1, pb2, (216, 222, 228), -1)
            cv2.rectangle(img, pb1, pb2, (62, 68, 76), 1)
            pad1 = self._back_pt(pl, (u0 + u1) * 0.5 - 0.05, 0.625)
            pad2 = self._back_pt(pl, (u0 + u1) * 0.5 + 0.05, 0.655)
            cv2.rectangle(img, pad1, pad2, (52, 56, 208), -1)

        dec1 = self._back_pt(pl, 0.20, 0.48)
        dec2 = self._back_pt(pl, 0.31, 0.56)
        cv2.rectangle(img, dec1, dec2, (46, 52, 198), -1)
        cv2.putText(
            img,
            "PUSH",
            self._back_pt(pl, 0.21, 0.535),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.24, self._width / 2300.0),
            (242, 246, 248),
            1,
            cv2.LINE_AA,
        )

        # Glowing Emerald-Green Illuminated "B EXIT ->" Sign above doorway
        ex1 = self._back_pt(pl, 0.24, 0.04)
        ex2 = self._back_pt(pl, 0.66, 0.16)
        glow_layer = np.zeros_like(img)
        cv2.rectangle(glow_layer, (ex1[0] - 8, ex1[1] - 4), (ex2[0] + 8, ex2[1] + 8), (64, 210, 88), -1)
        glow_layer = cv2.GaussianBlur(glow_layer, (21, 21), 8.0)
        cv2.addWeighted(img, 1.0, glow_layer, 0.28, 0.0, dst=img)

        cv2.rectangle(img, ex1, ex2, (58, 178, 52), -1)
        cv2.rectangle(img, ex1, ex2, (220, 250, 226), 1)
        cv2.putText(
            img,
            "B FIRE EXIT",
            self._back_pt(pl, 0.28, 0.125),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.33, self._width / 1580.0),
            (244, 255, 246),
            1,
            cv2.LINE_AA,
        )

        # Left red fire standpipe riser next to exit frame
        pipe1 = self._back_pt(pl, 0.04, 0.02)
        pipe2 = self._back_pt(pl, 0.075, 1.00)
        cv2.rectangle(img, pipe1, pipe2, (42, 48, 178), -1)
        cv2.line(img, self._back_pt(pl, 0.052, 0.02), self._back_pt(pl, 0.052, 1.00), (88, 96, 228), 1)
        cv2.circle(img, self._back_pt(pl, 0.058, 0.56), max(6, self._width // 85), (36, 42, 162), 2, cv2.LINE_AA)

    # -------------------------------------------------------------------------
    # Foreground Scenario Overlays (OpenCV) & Ground-Truth Box Computation
    # -------------------------------------------------------------------------

    def _compute_scenario_boxes(
        self, scenario: str, pan_norm: float, tilt_norm: float, elapsed: float
    ) -> list[dict[str, Any]]:
        """Compute exact normalized ground-truth boxes without requiring a full draw."""
        w, h = self._width, self._height
        pan_px = pan_norm * w
        tilt_px = tilt_norm * h

        # Guide 6 V3 primary scenarios (same-sized ~13.1% polygon footprint: 0.20w x 0.23h)
        if scenario == "metal_chair":
            cx = 0.50 * w + pan_px
            cy = 0.71 * h + tilt_px
            bw, bh = 0.20 * w, 0.23 * h
            bbox = self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.5, cx + bw * 0.5, cy + bh * 0.5)
            return [{"bbox": bbox, "category": "non_flammable", "label": "Non-Flammable", "confidence": 0.91}] if bbox else []

        if scenario == "cardboard_boxes":
            cx = 0.50 * w + pan_px
            cy = 0.71 * h + tilt_px
            bw, bh = 0.20 * w, 0.23 * h
            bbox = self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.5, cx + bw * 0.5, cy + bh * 0.5)
            return [{"bbox": bbox, "category": "flammable", "label": "Flammable", "confidence": 0.94}] if bbox else []

        if scenario == "mixed_compare":
            bw, bh = 0.20 * w, 0.23 * h
            cy = 0.71 * h + tilt_px
            cx_chair = 0.34 * w + pan_px
            cx_box = 0.66 * w + pan_px
            out: list[dict[str, Any]] = []
            b_chair = self._normalize_bbox(cx_chair - bw * 0.5, cy - bh * 0.5, cx_chair + bw * 0.5, cy + bh * 0.5)
            b_box = self._normalize_bbox(cx_box - bw * 0.5, cy - bh * 0.5, cx_box + bw * 0.5, cy + bh * 0.5)
            if b_chair is not None:
                out.append({"bbox": b_chair, "category": "non_flammable", "label": "Non-Flammable", "confidence": 0.91})
            if b_box is not None:
                out.append({"bbox": b_box, "category": "flammable", "label": "Flammable", "confidence": 0.94})
            return out

        if scenario in ("unknown_item", "unknown_spot", "clear", "occluded", "dim_light", "box", "hard_shadow"):
            return []

        # Backwards-compatible V1/V2 scenarios
        if scenario == "ebike":
            cx = 0.50 * w + pan_px
            cy = 0.67 * h + tilt_px
            bw = 0.48 * w
            bh = 0.44 * h
            bbox = self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.52, cx + bw * 0.5, cy + bh * 0.48)
            return [{"bbox": bbox, "category": "ebike", "label": "e-bike", "confidence": 0.94}] if bbox else []

        if scenario == "bicycle":
            cx = 0.50 * w + pan_px
            cy = 0.69 * h + tilt_px
            bw = 0.45 * w
            bh = 0.39 * h
            bbox = self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.52, cx + bw * 0.5, cy + bh * 0.48)
            return [{"bbox": bbox, "category": "bicycle", "label": "bicycle", "confidence": 0.89}] if bbox else []

        if scenario == "person":
            walk_x_norm = 0.50 + 0.23 * math.sin(elapsed * 0.85)
            stride = math.sin(elapsed * 5.2)
            bob = abs(stride) * 0.008 * h
            cx = walk_x_norm * w + pan_px
            cy = 0.62 * h + tilt_px - bob
            pw = 0.145 * w
            ph = 0.50 * h
            bbox = self._normalize_bbox(cx - pw * 0.5, cy - ph * 0.52, cx + pw * 0.5, cy + ph * 0.48)
            return [{"bbox": bbox, "category": "person", "label": "person", "confidence": 0.92}] if bbox else []

        return []

    def _render_cv2_frame(
        self,
        scene_name: str,
        scenario: str,
        pan_norm: float,
        tilt_norm: float,
        elapsed: float,
    ) -> tuple[np.ndarray, list[dict[str, Any]]]:
        if scenario == "unknown_spot":
            img = self._render_unknown_spot_cv2(pan_norm, tilt_norm)
            noise = self._rng.normal(0.0, 1.3, size=img.shape).astype(np.float32)
            img = np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)
            return img, []

        img = self._get_cached_backdrop(scene_name, pan_norm, tilt_norm).copy()
        boxes: list[dict[str, Any]] = []

        if scenario == "metal_chair":
            bbox = self._draw_metal_chair(img, 0.50 + pan_norm, 0.71 + tilt_norm)
            if bbox is not None:
                boxes.append({"bbox": bbox, "category": "non_flammable", "label": "Non-Flammable", "confidence": 0.91})
        elif scenario == "cardboard_boxes":
            bbox = self._draw_v3_cardboard_boxes(img, 0.50 + pan_norm, 0.71 + tilt_norm)
            if bbox is not None:
                boxes.append({"bbox": bbox, "category": "flammable", "label": "Flammable", "confidence": 0.94})
        elif scenario == "mixed_compare":
            b_chair = self._draw_metal_chair(img, 0.34 + pan_norm, 0.71 + tilt_norm)
            b_box = self._draw_v3_cardboard_boxes(img, 0.66 + pan_norm, 0.71 + tilt_norm)
            if b_chair is not None:
                boxes.append({"bbox": b_chair, "category": "non_flammable", "label": "Non-Flammable", "confidence": 0.91})
            if b_box is not None:
                boxes.append({"bbox": b_box, "category": "flammable", "label": "Flammable", "confidence": 0.94})
        elif scenario == "unknown_item":
            self._draw_unknown_item(img, 0.50 + pan_norm, 0.71 + tilt_norm)
        elif scenario == "box":
            self._draw_cardboard_boxes(img, pan_norm, tilt_norm)
        elif scenario == "ebike":
            bbox = self._draw_ebike(img, pan_norm, tilt_norm)
            if bbox is not None:
                boxes.append({"bbox": bbox, "category": "ebike", "label": "e-bike", "confidence": 0.94})
        elif scenario == "bicycle":
            bbox = self._draw_bicycle(img, pan_norm, tilt_norm)
            if bbox is not None:
                boxes.append({"bbox": bbox, "category": "bicycle", "label": "bicycle", "confidence": 0.89})
        elif scenario == "person":
            bbox = self._draw_walking_person(img, pan_norm, tilt_norm, elapsed)
            if bbox is not None:
                boxes.append({"bbox": bbox, "category": "person", "label": "person", "confidence": 0.92})
        elif scenario == "hard_shadow":
            self._apply_hard_shadow(img, pan_norm, tilt_norm)
        elif scenario == "dim_light":
            self._apply_dim_light(img, scene_name, pan_norm, tilt_norm)
        elif scenario == "occluded":
            self._apply_lens_occlusion(img)

        # Subtle realistic CMOS sensor micro-noise (kept small to avoid diff/ORB jitter)
        if scenario != "occluded":
            noise_std = 1.3 if scenario != "dim_light" else 2.0
            noise = self._rng.normal(0.0, noise_std, size=img.shape).astype(np.float32)
            img = np.clip(img.astype(np.float32) + noise, 0, 255).astype(np.uint8)

        return img, boxes

    def _draw_metal_chair(
        self, img: np.ndarray, cx_norm: float, cy_norm: float
    ) -> list[float] | None:
        """Render a crisp silver tubular metal folding chair (Guide 6: 1 不易燃物, ~13% polygon)."""
        w, h = self._width, self._height
        cx = int(round(cx_norm * w))
        cy = int(round(cy_norm * h))
        bw = 0.20 * w   # ~128px at 640w
        bh = 0.23 * h   # ~110px at 480h
        sx = bw / 128.0
        sy = bh / 110.0

        def p(dx: float, dy: float) -> tuple[int, int]:
            return int(round(cx + dx * sx)), int(round(cy + dy * sy))

        # Grounded floor contact shadow under chair legs
        self._draw_soft_shadow(img, p(2, 50), (int(56 * sx), int(11 * sy)), 0.42)

        tube_dark = (52, 58, 66)
        tube_mid = (182, 190, 198)
        tube_hi = (238, 244, 248)
        thick_outer = max(4, int(round(7 * min(sx, sy))))
        thick_inner = max(2, int(round(4 * min(sx, sy))))

        def _tube(a: tuple[int, int], b: tuple[int, int]) -> None:
            cv2.line(img, a, b, tube_dark, thick_outer, cv2.LINE_AA)
            cv2.line(img, a, b, tube_mid, thick_inner, cv2.LINE_AA)
            cv2.line(img, a, b, tube_hi, 1, cv2.LINE_AA)

        # Back folding legs (tilted slightly rearward)
        _tube(p(-34, -4), p(-52, 49))
        _tube(p(34, -4), p(48, 49))
        # Cross stabilizer bar behind legs
        _tube(p(-46, 32), p(42, 32))

        # Front upright frame & backrest rails
        _tube(p(-42, -52), p(-34, 51))
        _tube(p(42, -52), p(34, 51))
        # Diagonal folding X-braces
        _tube(p(-36, 4), p(42, 36))
        _tube(p(36, 4), p(-42, 36))

        # Dark rubber foot caps
        for fx, fy in ((-52, 49), (48, 49), (-34, 51), (34, 51)):
            cv2.circle(img, p(fx, fy), max(3, int(4 * min(sx, sy))), (34, 38, 44), -1, cv2.LINE_AA)

        # Contoured brushed stainless-steel seat pan (oblique 3D trapezoid)
        seat = np.array([p(-44, -2), p(44, -2), p(52, 16), p(-52, 16)], dtype=np.int32)
        cv2.fillConvexPoly(img, seat, (170, 178, 186), cv2.LINE_AA)
        cv2.polylines(img, [seat], True, (62, 68, 76), 2, cv2.LINE_AA)
        # Front metallic bevel lip & specular highlight
        lip = np.array([p(-52, 16), p(52, 16), p(50, 22), p(-50, 22)], dtype=np.int32)
        cv2.fillConvexPoly(img, lip, (124, 132, 142), cv2.LINE_AA)
        cv2.line(img, p(-40, 4), p(40, 4), (236, 242, 248), 2, cv2.LINE_AA)

        # Brushed-steel curved backrest panel with rivets
        back = np.array([p(-44, -50), p(44, -50), p(42, -22), p(-42, -22)], dtype=np.int32)
        cv2.fillConvexPoly(img, back, (186, 194, 202), cv2.LINE_AA)
        cv2.polylines(img, [back], True, (62, 68, 76), 2, cv2.LINE_AA)
        cv2.line(img, p(-38, -42), p(38, -42), (242, 246, 252), 2, cv2.LINE_AA)
        cv2.line(img, p(-36, -30), p(36, -30), (144, 152, 162), 1, cv2.LINE_AA)
        for rx in (-36, 36):
            for ry in (-44, -28):
                cv2.circle(img, p(rx, ry), max(2, int(2.5 * min(sx, sy))), (76, 82, 92), -1, cv2.LINE_AA)

        return self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.5, cx + bw * 0.5, cy + bh * 0.5)

    def _draw_v3_cardboard_boxes(
        self, img: np.ndarray, cx_norm: float, cy_norm: float
    ) -> list[float] | None:
        """Render stacked brown corrugated cardboard boxes matching metal chair footprint (~13% polygon)."""
        w, h = self._width, self._height
        cx = int(round(cx_norm * w))
        cy = int(round(cy_norm * h))
        bw = 0.20 * w   # ~128px at 640w (exact same footprint as metal_chair!)
        bh = 0.23 * h   # ~110px at 480h
        sx = bw / 128.0
        sy = bh / 110.0

        self._draw_soft_shadow(img, (cx + int(4 * sx), cy + int(48 * sy)), (int(58 * sx), int(13 * sy)), 0.46)

        def _box3d(
            fx: int,
            fy: int,
            box_w: int,
            box_h: int,
            dx: int,
            dy: int,
            front_c: tuple[int, int, int],
            top_c: tuple[int, int, int],
            side_c: tuple[int, int, int],
        ) -> None:
            f_pts = np.array([[fx, fy], [fx + box_w, fy], [fx + box_w, fy + box_h], [fx, fy + box_h]], dtype=np.int32)
            t_pts = np.array([[fx, fy], [fx + dx, fy - dy], [fx + box_w + dx, fy - dy], [fx + box_w, fy]], dtype=np.int32)
            s_pts = np.array([[fx + box_w, fy], [fx + box_w + dx, fy - dy], [fx + box_w + dx, fy + box_h - dy], [fx + box_w, fy + box_h]], dtype=np.int32)
            cv2.fillConvexPoly(img, t_pts, top_c, cv2.LINE_AA)
            cv2.fillConvexPoly(img, s_pts, side_c, cv2.LINE_AA)
            cv2.fillConvexPoly(img, f_pts, front_c, cv2.LINE_AA)

            # Corrugated texture & sealing tape
            for row_y in range(fy + 6, fy + box_h - 3, 7):
                cv2.line(img, (fx + 2, row_y), (fx + box_w - 2, row_y), (front_c[0] - 8, front_c[1] - 8, front_c[2] - 8), 1)
            mx = fx + box_w // 2
            tape_w = max(5, box_w // 12)
            tape_top = np.array([[mx - tape_w, fy], [mx + tape_w, fy], [mx + tape_w + dx, fy - dy], [mx - tape_w + dx, fy - dy]], dtype=np.int32)
            cv2.fillConvexPoly(img, tape_top, (128, 174, 214), cv2.LINE_AA)
            cv2.rectangle(img, (mx - tape_w, fy), (mx + tape_w, fy + int(box_h * 0.28)), (128, 174, 214), -1)

            # Shipping barcode sticker
            lx1, ly1 = fx + int(box_w * 0.12), fy + int(box_h * 0.36)
            lx2, ly2 = fx + int(box_w * 0.44), fy + int(box_h * 0.72)
            if lx2 > lx1 + 6 and ly2 > ly1 + 6:
                cv2.rectangle(img, (lx1, ly1), (lx2, ly2), (238, 242, 246), -1)
                cv2.rectangle(img, (lx1, ly1), (lx2, ly2), (92, 98, 108), 1)
                for bx in range(lx1 + 3, lx2 - 2, 3):
                    cv2.line(img, (bx, ly1 + 4), (bx, ly2 - 4), (38, 42, 48), 1)

            edge = (42, 68, 98)
            cv2.polylines(img, [f_pts], True, edge, 1, cv2.LINE_AA)
            cv2.polylines(img, [t_pts], True, edge, 1, cv2.LINE_AA)
            cv2.polylines(img, [s_pts], True, edge, 1, cv2.LINE_AA)

        # Bottom main cardboard box
        w1, h1 = int(round(94 * sx)), int(round(56 * sy))
        _box3d(
            fx=cx - int(round(58 * sx)),
            fy=cy - int(round(4 * sy)),
            box_w=w1,
            box_h=h1,
            dx=int(round(22 * sx)),
            dy=int(round(14 * sy)),
            front_c=(64, 114, 170),
            top_c=(92, 146, 200),
            side_c=(44, 82, 126),
        )
        # Top stacked carton
        w2, h2 = int(round(68 * sx)), int(round(38 * sy))
        _box3d(
            fx=cx - int(round(44 * sx)),
            fy=cy - int(round(42 * sy)),
            box_w=w2,
            box_h=h2,
            dx=int(round(18 * sx)),
            dy=int(round(12 * sy)),
            front_c=(76, 128, 184),
            top_c=(104, 158, 212),
            side_c=(54, 94, 140),
        )

        return self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.5, cx + bw * 0.5, cy + bh * 0.5)

    def _draw_unknown_item(
        self, img: np.ndarray, cx_norm: float, cy_norm: float
    ) -> None:
        """Render an untrained vivid magenta/cyan abstract parcel caught by diff as 认不出."""
        w, h = self._width, self._height
        cx = int(round(cx_norm * w))
        cy = int(round(cy_norm * h))
        s = min(w / 640.0, h / 480.0)

        def p(dx: float, dy: float) -> tuple[int, int]:
            return int(round(cx + dx * s)), int(round(cy + dy * s))

        self._draw_soft_shadow(img, p(4, 58), (int(74 * s), int(16 * s)), 0.45)

        # Irregular faceted sculptural bundle (distinct magenta + iridescent violet + cyan bands)
        body = np.array(
            [p(-66, 20), p(-52, -46), p(10, -64), p(66, -34), p(72, 34), p(20, 56), p(-46, 52)],
            dtype=np.int32,
        )
        top_facet = np.array([p(-52, -46), p(10, -64), p(66, -34), p(8, -16)], dtype=np.int32)
        side_facet = np.array([p(8, -16), p(66, -34), p(72, 34), p(20, 56)], dtype=np.int32)

        cv2.fillConvexPoly(img, body, (186, 44, 198), cv2.LINE_AA)
        cv2.fillConvexPoly(img, top_facet, (226, 98, 236), cv2.LINE_AA)
        cv2.fillConvexPoly(img, side_facet, (124, 24, 138), cv2.LINE_AA)

        # High-contrast diagonal cyan-teal straps
        cv2.line(img, p(-56, -8), p(56, 36), (222, 212, 44), max(4, int(7 * s)), cv2.LINE_AA)
        cv2.line(img, p(-30, -52), p(42, 46), (232, 224, 88), max(3, int(5 * s)), cv2.LINE_AA)
        cv2.polylines(img, [body], True, (76, 18, 86), 2, cv2.LINE_AA)

        # Crisp "?" emblem signifying untrained open-set unknown item
        cv2.circle(img, p(-4, 2), max(14, int(21 * s)), (248, 246, 252), -1, cv2.LINE_AA)
        cv2.circle(img, p(-4, 2), max(14, int(21 * s)), (124, 24, 138), 2, cv2.LINE_AA)
        cv2.putText(
            img,
            "?",
            p(-14, 13),
            cv2.FONT_HERSHEY_SIMPLEX,
            max(0.75, 1.05 * s),
            (156, 32, 172),
            max(2, int(3 * s)),
            cv2.LINE_AA,
        )

    def _draw_soft_shadow(
        self,
        img: np.ndarray,
        center: tuple[int, int],
        axes: tuple[int, int],
        alpha: float = 0.42,
    ) -> None:
        overlay = img.copy()
        cv2.ellipse(overlay, center, axes, 0.0, 0.0, 360.0, (24, 28, 32), -1, cv2.LINE_AA)
        cv2.addWeighted(overlay, alpha, img, 1.0 - alpha, 0.0, dst=img)

    def _draw_cardboard_boxes(
        self, img: np.ndarray, pan_norm: float, tilt_norm: float
    ) -> None:
        """Render stacked 3D corrugated cardboard boxes with tape, shipping label & shadow."""
        w, h = self._width, self._height
        cx = int(round((0.49 + pan_norm) * w))
        cy = int(round((0.73 + tilt_norm) * h))

        # Grounded contact shadow on corridor tiles
        self._draw_soft_shadow(img, (cx + int(0.02 * w), cy + int(0.11 * h)), (int(0.17 * w), int(0.045 * h)), 0.45)

        def _draw_cube(
            fx: int,
            fy: int,
            bw: int,
            bh: int,
            dx: int,
            dy: int,
            front_c: tuple[int, int, int],
            top_c: tuple[int, int, int],
            side_c: tuple[int, int, int],
        ) -> None:
            # Front face
            f_pts = np.array([[fx, fy], [fx + bw, fy], [fx + bw, fy + bh], [fx, fy + bh]], dtype=np.int32)
            # Top face (oblique perspective)
            t_pts = np.array([[fx, fy], [fx + dx, fy - dy], [fx + bw + dx, fy - dy], [fx + bw, fy]], dtype=np.int32)
            # Right shaded side face
            s_pts = np.array(
                [[fx + bw, fy], [fx + bw + dx, fy - dy], [fx + bw + dx, fy + bh - dy], [fx + bw, fy + bh]],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, t_pts, top_c, cv2.LINE_AA)
            cv2.fillConvexPoly(img, s_pts, side_c, cv2.LINE_AA)
            cv2.fillConvexPoly(img, f_pts, front_c, cv2.LINE_AA)

            # Subtle corrugated cardboard horizontal fluting lines
            for row_y in range(fy + 8, fy + bh - 4, 9):
                cv2.line(img, (fx + 2, row_y), (fx + bw - 2, row_y), (front_c[0] - 8, front_c[1] - 8, front_c[2] - 8), 1)

            # Packing tape across top flap seam and folding down front edge
            tape_c = (128, 174, 214)
            mx = fx + bw // 2
            tape_top = np.array(
                [
                    [mx - 9, fy],
                    [mx + 9, fy],
                    [mx + 9 + dx, fy - dy],
                    [mx - 9 + dx, fy - dy],
                ],
                dtype=np.int32,
            )
            cv2.fillConvexPoly(img, tape_top, tape_c, cv2.LINE_AA)
            cv2.rectangle(img, (mx - 9, fy), (mx + 9, fy + int(bh * 0.24)), tape_c, -1)
            # Horizontal carton sealing tape along top front edge
            cv2.rectangle(img, (fx, fy + 2), (fx + bw, fy + 11), (120, 166, 206), -1)

            # White thermal shipping barcode label on front-left
            lx1, ly1 = fx + int(bw * 0.12), fy + int(bh * 0.34)
            lx2, ly2 = fx + int(bw * 0.44), fy + int(bh * 0.66)
            cv2.rectangle(img, (lx1, ly1), (lx2, ly2), (236, 240, 244), -1)
            cv2.rectangle(img, (lx1, ly1), (lx2, ly2), (96, 102, 110), 1)
            for bx in range(lx1 + 4, lx2 - 4, 4):
                thick = 2 if (bx % 8 == 0) else 1
                cv2.line(img, (bx, ly1 + 6), (bx, ly2 - 8), (38, 42, 48), thick)

            # Crisp box edge outlines
            edge = (42, 68, 98)
            cv2.polylines(img, [f_pts], True, edge, 1, cv2.LINE_AA)
            cv2.polylines(img, [t_pts], True, edge, 1, cv2.LINE_AA)
            cv2.polylines(img, [s_pts], True, edge, 1, cv2.LINE_AA)

        # Main large corrugated moving box
        bw1, bh1 = int(0.24 * w), int(0.22 * h)
        _draw_cube(
            fx=cx - bw1 // 2 - int(0.02 * w),
            fy=cy - int(0.08 * h),
            bw=bw1,
            bh=bh1,
            dx=int(0.055 * w),
            dy=int(0.045 * h),
            front_c=(68, 118, 170),
            top_c=(94, 146, 198),
            side_c=(48, 86, 128),
        )

        # Second smaller parcel carton stacked slightly offset on top
        bw2, bh2 = int(0.15 * w), int(0.13 * h)
        _draw_cube(
            fx=cx - int(0.06 * w),
            fy=cy - int(0.225 * h),
            bw=bw2,
            bh=bh2,
            dx=int(0.04 * w),
            dy=int(0.032 * h),
            front_c=(78, 130, 184),
            top_c=(104, 158, 210),
            side_c=(56, 96, 140),
        )

    def _draw_ebike(
        self, img: np.ndarray, pan_norm: float, tilt_norm: float
    ) -> list[float] | None:
        """Render a distinct scooter-style Chinese electric moped with battery box & headlamp."""
        w, h = self._width, self._height
        cx = int(round((0.50 + pan_norm) * w))
        cy = int(round((0.67 + tilt_norm) * h))
        s = min(w / 640.0, h / 480.0)

        def p(dx: float, dy: float) -> tuple[int, int]:
            return int(round(cx + dx * s)), int(round(cy + dy * s))

        # Grounded shadow
        self._draw_soft_shadow(img, p(0, 92), (int(152 * s), int(22 * s)), 0.46)

        # Rear & Front thick scooter wheels (rear left, front right)
        rw_c = p(-96, 62)
        fw_c = p(98, 62)
        wheel_r = max(12, int(34 * s))
        rim_r = max(7, int(20 * s))

        for wc in (rw_c, fw_c):
            cv2.circle(img, wc, wheel_r, (28, 30, 34), -1, cv2.LINE_AA)
            cv2.circle(img, wc, wheel_r - max(2, int(3 * s)), (44, 48, 54), 2, cv2.LINE_AA)
            cv2.circle(img, wc, rim_r, (148, 156, 166), -1, cv2.LINE_AA)
            cv2.circle(img, wc, max(4, int(13 * s)), (54, 60, 68), -1, cv2.LINE_AA)
            # 5-spoke star alloy wheel
            for k in range(5):
                ang = k * (2.0 * math.pi / 5.0) + 0.3
                ex = int(wc[0] + math.cos(ang) * rim_r)
                ey = int(wc[1] + math.sin(ang) * rim_r)
                cv2.line(img, wc, (ex, ey), (186, 194, 202), max(2, int(3 * s)), cv2.LINE_AA)
            cv2.circle(img, wc, max(3, int(6 * s)), (204, 210, 218), -1, cv2.LINE_AA)

        # Kickstand touching tile floor
        cv2.line(img, p(-24, 52), p(-42, 92), (38, 42, 48), max(2, int(4 * s)), cv2.LINE_AA)

        # Step-through footrest deck + chunky matte-black Lithium Battery Pack box
        deck = np.array([p(-62, 54), p(62, 54), p(68, 36), p(-52, 36)], dtype=np.int32)
        cv2.fillConvexPoly(img, deck, (42, 46, 52), cv2.LINE_AA)
        cv2.polylines(img, [deck], True, (24, 26, 30), 1, cv2.LINE_AA)

        # Distinct rectangular under-seat / footwell lithium battery enclosure
        bat1, bat2 = p(-46, -2), p(28, 44)
        cv2.rectangle(img, bat1, bat2, (34, 38, 44), -1)
        cv2.rectangle(img, bat1, bat2, (82, 88, 96), 2)
        # Yellow high-voltage battery warning badge + LED charge indicator
        cv2.rectangle(img, p(-36, 10), p(-6, 26), (36, 196, 242), -1)
        cv2.circle(img, p(14, 14), max(2, int(4 * s)), (62, 236, 118), -1, cv2.LINE_AA)
        cv2.line(img, p(-36, 34), p(18, 34), (66, 72, 80), 2)

        # Rear glossy crimson-red moped body cowling & fender
        body_red = (44, 50, 206)
        body_dark = (28, 32, 142)
        body_hi = (102, 114, 244)
        rear_body = np.array(
            [p(-134, 28), p(-126, -18), p(-34, -22), p(-16, 12), p(-52, 40), p(-104, 34)],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, rear_body, body_red, cv2.LINE_AA)
        cv2.polylines(img, [rear_body], True, body_dark, 2, cv2.LINE_AA)
        # Specular highlight ribbon on rear fairing
        cv2.line(img, p(-118, -8), p(-42, -10), body_hi, max(2, int(4 * s)), cv2.LINE_AA)

        # Rear red tail light & Mainland green electric-bike license plate
        cv2.rectangle(img, p(-138, -12), p(-128, 6), (48, 62, 252), -1)
        cv2.rectangle(img, p(-144, 14), p(-124, 30), (88, 178, 72), -1)
        cv2.rectangle(img, p(-144, 14), p(-124, 30), (234, 242, 234), 1)

        # Cushioned dark-charcoal contoured moped saddle + rear metallic grab rail
        saddle = np.array(
            [p(-116, -20), p(-104, -36), p(-28, -36), p(-16, -18)],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, saddle, (38, 42, 48), cv2.LINE_AA)
        cv2.polylines(img, [saddle], True, (76, 82, 92), 1, cv2.LINE_AA)
        cv2.line(img, p(-138, -22), p(-112, -26), (176, 184, 192), max(2, int(4 * s)), cv2.LINE_AA)

        # Telescopic front fork + front mudguard
        cv2.line(img, p(74, -52), fw_c, (166, 174, 182), max(3, int(6 * s)), cv2.LINE_AA)
        cv2.line(img, p(82, -46), (fw_c[0] + int(4 * s), fw_c[1]), (46, 50, 58), max(2, int(4 * s)), cv2.LINE_AA)
        cv2.ellipse(img, fw_c, (int(38 * s), int(36 * s)), 0.0, 200.0, 325.0, body_red, max(4, int(7 * s)), cv2.LINE_AA)

        # Front sculpted crimson leg-shield apron & headlamp cowl
        front_shield = np.array(
            [p(46, 42), p(60, -56), p(100, -52), p(108, -16), p(82, 34)],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, front_shield, body_red, cv2.LINE_AA)
        cv2.polylines(img, [front_shield], True, body_dark, 2, cv2.LINE_AA)
        cv2.line(img, p(92, -44), p(96, -14), body_hi, max(2, int(3 * s)), cv2.LINE_AA)

        # Handlebar assembly, digital dash, rubber grip, and twin rear-view mirrors
        cv2.line(img, p(68, -56), p(56, -78), (44, 48, 54), max(3, int(6 * s)), cv2.LINE_AA)
        cv2.line(img, p(34, -76), p(88, -74), (36, 40, 46), max(3, int(6 * s)), cv2.LINE_AA)
        cv2.rectangle(img, p(58, -84), p(82, -70), (28, 32, 38), -1)
        # Rear-view mirror stalks + oval mirrors
        cv2.line(img, p(54, -76), p(40, -104), (58, 64, 72), max(1, int(2 * s)), cv2.LINE_AA)
        cv2.ellipse(img, p(38, -106), (int(13 * s), int(7 * s)), -12.0, 0.0, 360.0, (44, 48, 56), -1, cv2.LINE_AA)
        cv2.ellipse(img, p(38, -106), (int(10 * s), int(4 * s)), -12.0, 0.0, 360.0, (186, 198, 210), -1, cv2.LINE_AA)
        cv2.line(img, p(76, -76), p(88, -102), (58, 64, 72), max(1, int(2 * s)), cv2.LINE_AA)
        cv2.ellipse(img, p(92, -104), (int(12 * s), int(6 * s)), 10.0, 0.0, 360.0, (44, 48, 56), -1, cv2.LINE_AA)

        # Glowing LED Circular Headlamp + subtle beam bloom
        lamp_c = p(104, -50)
        lamp_r = max(5, int(11 * s))
        glow = np.zeros_like(img)
        cv2.circle(glow, (lamp_c[0] + int(8 * s), lamp_c[1]), int(28 * s), (210, 242, 255), -1)
        glow = cv2.GaussianBlur(glow, (25, 25), 9.0)
        cv2.addWeighted(img, 1.0, glow, 0.35, 0.0, dst=img)
        cv2.circle(img, lamp_c, lamp_r, (238, 250, 255), -1, cv2.LINE_AA)
        cv2.circle(img, lamp_c, lamp_r, (84, 92, 102), 2, cv2.LINE_AA)
        # Amber turn indicator
        cv2.circle(img, p(102, -32), max(2, int(4 * s)), (36, 168, 252), -1, cv2.LINE_AA)

        # Exact tight bounding box around the physical e-bike (matches _compute_scenario_boxes)
        bw = 0.48 * w
        bh = 0.44 * h
        return self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.52, cx + bw * 0.5, cy + bh * 0.48)

    def _draw_bicycle(
        self, img: np.ndarray, pan_norm: float, tilt_norm: float
    ) -> list[float] | None:
        """Render a slim diamond-frame road/commuter bicycle with thin spoked tires."""
        w, h = self._width, self._height
        cx = int(round((0.50 + pan_norm) * w))
        cy = int(round((0.69 + tilt_norm) * h))
        s = min(w / 640.0, h / 480.0)

        def p(dx: float, dy: float) -> tuple[int, int]:
            return int(round(cx + dx * s)), int(round(cy + dy * s))

        # Subtle narrow contact shadow
        self._draw_soft_shadow(img, p(0, 86), (int(138 * s), int(14 * s)), 0.36)

        # Thin road tires with open interior & crisp metallic spokes
        rw_c = p(-88, 42)
        fw_c = p(88, 42)
        wheel_r = max(14, int(42 * s))
        for wc in (rw_c, fw_c):
            for k in range(12):
                ang = k * (math.pi / 6.0)
                x1 = int(wc[0] - math.cos(ang) * (wheel_r - 2))
                y1 = int(wc[1] - math.sin(ang) * (wheel_r - 2))
                x2 = int(wc[0] + math.cos(ang) * (wheel_r - 2))
                y2 = int(wc[1] + math.sin(ang) * (wheel_r - 2))
                cv2.line(img, (x1, y1), (x2, y2), (176, 182, 188), 1, cv2.LINE_AA)
            cv2.circle(img, wc, wheel_r, (32, 36, 40), max(3, int(5 * s)), cv2.LINE_AA)
            cv2.circle(img, wc, wheel_r - max(2, int(3 * s)), (192, 198, 206), max(1, int(2 * s)), cv2.LINE_AA)
            cv2.circle(img, wc, max(3, int(6 * s)), (88, 94, 102), -1, cv2.LINE_AA)

        # Classic slim diamond frame (metallic teal-blue tubing)
        frame_c = (176, 128, 34)
        frame_hi = (224, 184, 96)
        bb = p(-12, 42)          # bottom bracket
        seat_lug = p(-36, -34)   # seat cluster
        head_top = p(54, -40)    # head tube top
        head_bot = p(62, -16)    # head tube bottom

        tubes = (
            (rw_c, bb),
            (rw_c, seat_lug),
            (bb, seat_lug),
            (seat_lug, head_top),
            (bb, head_bot),
            (head_top, head_bot),
            (head_bot, fw_c),
        )
        thick = max(3, int(5 * s))
        for a, b in tubes:
            cv2.line(img, a, b, (44, 52, 62), thick + 2, cv2.LINE_AA)
            cv2.line(img, a, b, frame_c, thick, cv2.LINE_AA)
            cv2.line(img, a, b, frame_hi, 1, cv2.LINE_AA)

        # Drivetrain chainring, chain, crank arm & pedal
        cv2.circle(img, bb, max(7, int(14 * s)), (48, 52, 58), 2, cv2.LINE_AA)
        cv2.line(img, p(-88, 36), p(-12, 28), (52, 56, 62), 1, cv2.LINE_AA)
        cv2.line(img, p(-88, 48), p(-12, 56), (52, 56, 62), 1, cv2.LINE_AA)
        cv2.line(img, bb, p(-4, 62), (168, 174, 182), max(2, int(3 * s)), cv2.LINE_AA)
        cv2.line(img, p(-14, 62), p(6, 62), (34, 38, 44), max(2, int(4 * s)), cv2.LINE_AA)

        # Seatpost + slim racing saddle
        cv2.line(img, seat_lug, p(-44, -62), (186, 192, 198), max(2, int(3 * s)), cv2.LINE_AA)
        saddle = np.array([p(-64, -64), p(-24, -62), p(-34, -55), p(-60, -56)], dtype=np.int32)
        cv2.fillConvexPoly(img, saddle, (34, 38, 44), cv2.LINE_AA)

        # Stem + commuter/drop handlebars
        cv2.line(img, head_top, p(50, -64), (176, 182, 188), max(2, int(3 * s)), cv2.LINE_AA)
        cv2.line(img, p(50, -64), p(72, -66), (42, 46, 52), max(2, int(4 * s)), cv2.LINE_AA)
        cv2.ellipse(img, p(72, -56), (int(12 * s), int(10 * s)), 0.0, 270.0, 450.0, (34, 38, 44), max(2, int(4 * s)), cv2.LINE_AA)

        bw = 0.45 * w
        bh = 0.39 * h
        return self._normalize_bbox(cx - bw * 0.5, cy - bh * 0.52, cx + bw * 0.5, cy + bh * 0.48)

    def _draw_walking_person(
        self, img: np.ndarray, pan_norm: float, tilt_norm: float, elapsed: float
    ) -> list[float] | None:
        """Render a smoothly animated walking resident traversing the corridor."""
        w, h = self._width, self._height
        walk_x_norm = 0.50 + 0.23 * math.sin(elapsed * 0.85)
        facing = 1.0 if math.cos(elapsed * 0.85) >= 0 else -1.0
        stride = math.sin(elapsed * 5.2)
        bob = abs(stride) * 0.008 * h

        cx = int(round((walk_x_norm + pan_norm) * w))
        cy = int(round((0.62 + tilt_norm) * h - bob))
        s = min(w / 640.0, h / 480.0)

        def p(dx: float, dy: float) -> tuple[int, int]:
            return int(round(cx + dx * s)), int(round(cy + dy * s))

        # Grounded floor shadow
        self._draw_soft_shadow(img, p(0, 114), (int(34 * s), int(10 * s)), 0.44)

        leg_swing = 22.0 * stride
        arm_swing = -18.0 * stride

        # Back leg & sneaker
        back_knee = p(-leg_swing * 0.45, 58)
        back_foot = p(-leg_swing, 108)
        cv2.line(img, p(-4, 16), back_knee, (46, 52, 62), max(6, int(13 * s)), cv2.LINE_AA)
        cv2.line(img, back_knee, back_foot, (40, 46, 56), max(5, int(11 * s)), cv2.LINE_AA)
        cv2.ellipse(img, (back_foot[0] + int(5 * facing * s), back_foot[1] + int(3 * s)), (int(11 * s), int(5 * s)), 0.0, 0.0, 360.0, (212, 216, 222), -1, cv2.LINE_AA)

        # Back arm
        back_hand = p(-arm_swing + 6 * facing, 22)
        cv2.line(img, p(4 * facing, -58), back_hand, (64, 76, 96), max(4, int(9 * s)), cv2.LINE_AA)

        # Front leg & sneaker
        front_knee = p(leg_swing * 0.55 + 4 * facing, 56)
        front_foot = p(leg_swing, 110)
        cv2.line(img, p(4, 16), front_knee, (58, 64, 76), max(6, int(13 * s)), cv2.LINE_AA)
        cv2.line(img, front_knee, front_foot, (50, 56, 68), max(5, int(11 * s)), cv2.LINE_AA)
        cv2.ellipse(img, (front_foot[0] + int(5 * facing * s), front_foot[1] + int(3 * s)), (int(11 * s), int(5 * s)), 0.0, 0.0, 360.0, (226, 230, 236), -1, cv2.LINE_AA)

        # Sculpted torso / slate-navy jacket
        torso = np.array(
            [p(-20, -64), p(20, -64), p(17, 18), p(-17, 18)],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(img, torso, (88, 66, 48), cv2.LINE_AA)
        cv2.polylines(img, [torso], True, (56, 42, 32), 1, cv2.LINE_AA)
        # Subtle jacket collar & zipper highlight
        cv2.line(img, p(4 * facing, -62), p(4 * facing, 14), (124, 102, 82), 1, cv2.LINE_AA)

        # Neck & Head with rim highlight
        cv2.rectangle(img, p(-6, -80), p(6, -64), (156, 178, 206), -1)
        head_c = p(2 * facing, -96)
        head_r = max(9, int(18 * s))
        cv2.circle(img, head_c, head_r, (162, 184, 212), -1, cv2.LINE_AA)
        # Hair crown
        cv2.ellipse(img, (head_c[0] - int(2 * facing * s), head_c[1] - int(4 * s)), (head_r, int(head_r * 0.78)), 0.0, 180.0, 360.0, (38, 40, 46), -1, cv2.LINE_AA)

        # Front arm + canvas tote bag
        front_hand = p(arm_swing, 20)
        cv2.line(img, p(-6 * facing, -56), front_hand, (98, 76, 56), max(4, int(10 * s)), cv2.LINE_AA)
        # Canvas tote bag swaying gently
        bag1 = (front_hand[0] - int(11 * s), front_hand[1] + int(4 * s))
        bag2 = (front_hand[0] + int(11 * s), front_hand[1] + int(32 * s))
        cv2.rectangle(img, bag1, bag2, (168, 188, 204), -1)
        cv2.rectangle(img, bag1, bag2, (112, 128, 142), 1)

        pw = 0.145 * w
        ph = 0.50 * h
        return self._normalize_bbox(cx - pw * 0.5, cy - ph * 0.52, cx + pw * 0.5, cy + ph * 0.48)

    def _apply_hard_shadow(
        self, img: np.ndarray, pan_norm: float, tilt_norm: float
    ) -> None:
        """Cast a realistic diagonal hallway sunlight/door shadow across the corridor floor.

        Uses physically accurate multiplicative intensity attenuation with optical penumbra
        so chromaticity and floor texture remain preserved (showcasing Retinex + Lab shadow
        immunity in ``BaselineDiffAnalyzer``).
        """
        h, w = img.shape[:2]
        mask = np.ones((h, w), dtype=np.float32) * 1.04

        pan_px = int(round(pan_norm * w))
        tilt_px = int(round(tilt_norm * h))

        # Diagonal doorway shadow polygon slicing across corridor floor & lower right wall
        shadow_poly = np.array(
            [
                [int(0.06 * w) + pan_px, int(0.56 * h) + tilt_px],
                [int(0.68 * w) + pan_px, int(0.42 * h) + tilt_px],
                [w + 40, int(0.68 * h) + tilt_px],
                [w + 40, h + 40],
                [int(0.32 * w) + pan_px, h + 40],
            ],
            dtype=np.int32,
        )
        cv2.fillConvexPoly(mask, shadow_poly, 0.56)

        # Realistic optical penumbra blur (visually sharp diagonal edge, low Sobel spike)
        k = max(15, (min(w, h) // 16) | 1)
        mask = cv2.GaussianBlur(mask, (k, k), sigmaX=max(6.0, k * 0.30))

        shaded = np.clip(img.astype(np.float32) * mask[:, :, np.newaxis], 0, 255).astype(np.uint8)
        img[:] = shaded

    def _apply_dim_light(
        self, img: np.ndarray, scene_name: str, pan_norm: float, tilt_norm: float
    ) -> None:
        """Simulate hallway power-save / lighting switched off (brightness < 35)."""
        dimmed = img.astype(np.float32)
        # Cool dark night attenuation -> mean brightness ~20-25 (< min_brightness=35)
        dimmed[:, :, 0] *= 0.19
        dimmed[:, :, 1] *= 0.165
        dimmed[:, :, 2] *= 0.145

        # Very faint emergency indicator glow so scene remains recognizably a dark corridor
        pl = self._corridor_planes(pan_norm, tilt_norm)
        if scene_name == "B":
            glow_pt = self._back_pt(pl, 0.45, 0.10)
            glow_col = (24.0, 96.0, 22.0)
        elif scene_name == "C":
            glow_pt = self._back_pt(pl, 0.42, 0.10)
            glow_col = (14.0, 48.0, 82.0)
        else:
            glow_pt = self._back_pt(pl, 0.56, 0.08)
            glow_col = (78.0, 44.0, 14.0)

        glow = np.zeros_like(dimmed)
        cv2.circle(glow, glow_pt, max(18, self._width // 14), glow_col, -1)
        glow = cv2.GaussianBlur(glow, (41, 41), 16.0)
        dimmed = np.clip(dimmed + glow * 0.45, 0, 255).astype(np.uint8)
        img[:] = dimmed

    def _apply_lens_occlusion(self, img: np.ndarray) -> None:
        """Simulate hand/object closely blocking lens -> low brightness & very low sharpness."""
        h, w = img.shape[:2]
        # Dark palm + spread fingers silhouette covering ~85% of lens from lower-right
        occl = img.copy()
        palm_col = (24, 28, 36)
        cv2.ellipse(occl, (int(w * 0.58), int(h * 0.62)), (int(w * 0.56), int(h * 0.50)), -18.0, 0.0, 360.0, palm_col, -1)
        # Soft blurred finger bands across upper-left edge
        for fx, fy, rx, ry, ang in (
            (0.24, 0.42, 0.18, 0.34, -26.0),
            (0.42, 0.24, 0.16, 0.32, -16.0),
            (0.64, 0.20, 0.17, 0.30, -8.0),
        ):
            cv2.ellipse(
                occl,
                (int(w * fx), int(h * fy)),
                (int(w * rx), int(h * ry)),
                ang,
                0.0,
                360.0,
                (20, 24, 32),
                -1,
            )

        # Heavy optical defocus blur -> Laplacian variance drops well below 25 (< 6)
        k = max(31, (min(w, h) // 8) | 1)
        blurred = cv2.GaussianBlur(occl, (k, k), sigmaX=max(14.0, k * 0.35))
        # Darken exposure so brightness drops well below 35 (~20-26)
        blurred = np.clip(blurred.astype(np.float32) * 0.62, 0, 255).astype(np.uint8)
        img[:] = blurred

    # -------------------------------------------------------------------------
    # Pure-NumPy Graceful Fallback Renderer (when OpenCV is unavailable)
    # -------------------------------------------------------------------------

    def _render_numpy_frame(
        self,
        scene_name: str,
        scenario: str,
        pan_norm: float,
        tilt_norm: float,
        elapsed: float,
    ) -> tuple[np.ndarray, list[dict[str, Any]]]:
        """Pure-NumPy fallback corridor renderer if ``cv2`` is not installed."""
        w, h = self._width, self._height
        img = np.full((h, w, 3), 178, dtype=np.uint8)

        pl = self._corridor_planes(pan_norm, tilt_norm)
        bx1 = _clamp_int(int(pl["fx1"] * w), 0, w - 1)
        bx2 = _clamp_int(int(pl["fx2"] * w), bx1 + 1, w)
        by1 = _clamp_int(int(pl["fy1"] * h), 0, h - 1)
        by2 = _clamp_int(int(pl["fy2"] * h), by1 + 1, h)

        # Ceiling, side walls, floor, and back wall
        img[:by1, :] = (196, 202, 208)
        img[by2:, :] = (182, 188, 194)
        img[by1:by2, :bx1] = (164, 170, 176)
        img[by1:by2, bx2:] = (160, 166, 172)

        if scenario == "unknown_spot":
            img[:, :] = (192, 202, 210)
            img[by2:, :] = (166, 174, 182)
            return img, []

        if scene_name == "A":
            img[by1:by2, bx1:bx2] = (148, 154, 166)
        elif scene_name == "B":
            img[by1:by2, bx1:bx2] = (112, 124, 114)
        else:
            img[by1:by2, bx1:bx2] = (156, 162, 172)

        # Subtle tile grid lines on floor
        for y_line in range(by2, h, max(16, (h - by2) // 6)):
            img[y_line : y_line + 1, :] = (132, 138, 144)
        for x_line in range(0, w, max(32, w // 8)):
            img[by2:, x_line : x_line + 1] = (138, 144, 150)

        boxes = self._compute_scenario_boxes(scenario, pan_norm, tilt_norm, elapsed)
        if scenario == "box":
            x1, x2 = _clamp_int(int((0.36 + pan_norm) * w), 0, w), _clamp_int(int((0.62 + pan_norm) * w), 0, w)
            y1, y2 = _clamp_int(int((0.56 + tilt_norm) * h), 0, h), _clamp_int(int((0.86 + tilt_norm) * h), 0, h)
            img[y1:y2, x1:x2] = (72, 122, 174)
        elif scenario == "unknown_item":
            x1, x2 = _clamp_int(int((0.40 + pan_norm) * w), 0, w), _clamp_int(int((0.60 + pan_norm) * w), 0, w)
            y1, y2 = _clamp_int(int((0.59 + tilt_norm) * h), 0, h), _clamp_int(int((0.82 + tilt_norm) * h), 0, h)
            img[y1:y2, x1:x2] = (186, 44, 198)
        elif boxes:
            for item in boxes:
                bx = item["bbox"]
                x1, y1 = int(bx[0] * w), int(bx[1] * h)
                x2, y2 = int(bx[2] * w), int(bx[3] * h)
                cat = item["category"]
                if cat == "flammable":
                    col = (68, 118, 174)
                elif cat == "non_flammable":
                    col = (182, 190, 198)
                elif cat == "ebike":
                    col = (44, 52, 206)
                elif cat == "bicycle":
                    col = (176, 128, 34)
                else:
                    col = (88, 66, 48)
                img[y1:y2, x1:x2] = col
        elif scenario == "hard_shadow":
            yy, xx = np.mgrid[0:h, 0:w]
            shadow_mask = (xx + yy * 1.1) > (w * 0.85)
            img[shadow_mask] = (img[shadow_mask].astype(np.float32) * 0.58).astype(np.uint8)
        elif scenario == "dim_light":
            img = (img.astype(np.float32) * 0.16).astype(np.uint8)
        elif scenario == "occluded":
            img[:] = (22, 24, 30)

        return img, boxes


# =============================================================================
# Factory Function
# =============================================================================


def create_camera(
    index: int = 0,
    width: int = 640,
    height: int = 480,
    force_sim: bool = False,
    fps: int = 30,
) -> BaseCamera:
    """Create and start the camera.

    Real mode (``force_sim=False``) always returns a ``USBCameraStream``: if the
    camera is missing at start-up it keeps re-probing in the background and the
    UI shows "camera disconnected" until it appears. It never silently switches
    to the simulated corridor (that hid real faults behind fake video).

    Parameters
    ----------
    index:
        OpenCV camera device index (default ``0``).
    width, height:
        Target frame resolution in pixels (default ``640x480``).
    force_sim:
        When ``True`` (``--sim``), returns a started ``SyntheticCorridorCamera``.
    """
    if not force_sim:
        if cv2 is None:
            raise RuntimeError("OpenCV (cv2) is required for the real USB camera; use --sim to simulate.")
        usb_cam = USBCameraStream(index=index, width=width, height=height, target_fps=fps)
        usb_cam.start(wait_for_device=True)
        logger.info(
            "Camera initialized in REAL USB hardware mode (index=%d, %s).",
            index, "streaming" if usb_cam.is_connected else "waiting for device",
        )
        return usb_cam

    sim_cam = SyntheticCorridorCamera(width=width, height=height)
    sim_cam.start()
    logger.info("Camera initialized in SIMULATED corridor mode (%dx%d).", width, height)
    return sim_cam


__all__ = [
    "BaseCamera",
    "USBCameraStream",
    "SyntheticCorridorCamera",
    "VALID_SCENARIOS",
    "create_camera",
]
