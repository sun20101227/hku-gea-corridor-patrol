"""Core patrol, spot recognition, hazard scoring, and PID engine (V3).

Implements `openspec/changes/flammable-patrol-v3/proposal.md` (§5.1–5.7):
- Spot recognition via `SpotMatcher` (ArUco `DICT_4X4_50` 0/1/2 + ORB/RANSAC)
  and `FrameStabilityGate`.
- Strict 2-class (`0 flammable`, `1 non_flammable`) + open-set diff (`>5%` ->
  `unknown`) hazard scoring and cross-round IoU >= 0.5 tracking.
- History-driven self-adjustment: round multiplier (`1.0 / 1.5 / 2.0`), audible
  alert (`rounds_present >= 2 and hazard_score > 6.0`), and repeat-dumping
  dynamic scheduling (`patrol_schedule` + `next_spot_id`).
- Unified building cleanup queue (`cleanup_queue`), 4-action operator review,
  and state-change-only 14-column CSV audit logging.
- Preserves optional 2-axis STS3215 gimbal control, Freewheel torque interlock,
  Smart Manual Takeover, pan-transition settle protection, and workshop PID tracking.
"""

from __future__ import annotations

import inspect
import logging
import os
import platform
import threading
import time
from collections import deque
from dataclasses import asdict, is_dataclass, replace
from datetime import datetime, timezone
import json
from pathlib import Path
from urllib.parse import urlparse
from typing import TYPE_CHECKING, Any, Callable

import numpy as np

from backend.core.storage import (
    CleanupItem,
    DEFAULT_ZONE,
    PresetSpot,
    StorageManager,
    VALID_CLEANUP_ACTIONS,
)
from backend.vision.baseline_diff import (
    AnalysisResult,
    BaselineDiffAnalyzer,
    Detection,
    QualityReport,
    bbox_to_pixels,
    normalize_bbox,
)
from backend.vision.box_smoother import BoxSmoother
from backend.vision.danger_level import annotate_item as annotate_danger
from backend.vision.danger_level import summarize_items as summarize_danger
from backend.vision.hazard_scoring import (
    CrossRoundTracker,
    TrackedHazard,
    compute_hazard_score,
    compute_round_coeff,
    obstruction_threshold_pct,
)
from backend.vision.spot_matcher import (
    FrameStabilityGate,
    SpotMatchResult,
    SpotMatcher,
    SpotRef,
)

try:
    import cv2
except ImportError:  # pragma: no cover - graceful fallback without OpenCV
    cv2 = None  # type: ignore[assignment]

if TYPE_CHECKING:
    from backend.hardware.camera_capture import BaseCamera
    from backend.hardware.pid_controller import GimbalPIDController, PIDConfig
    from backend.hardware.sts3215_driver import BaseGimbalDriver, ServoPose
    from backend.vision.yolo_detector import BaseYoloDetector

logger = logging.getLogger(__name__)


class GimbalUnavailableError(RuntimeError):
    """Motion refused: the real camera is not paired with a real gimbal."""


VALID_MODES: frozenset[str] = frozenset({"patrol", "track", "manual"})
VALID_OVERLAYS: frozenset[str] = frozenset({"hud", "diff", "raw"})
VALID_RECOGNITION_MODES: frozenset[str] = frozenset({"auto", "orb", "aruco"})
VALID_SIM_SCENARIOS: frozenset[str] = frozenset(
    {
        "clear",
        "metal_chair",
        "cardboard_boxes",
        "mixed_compare",
        "unknown_item",
        "occluded",
        "dim_light",
        "unknown_spot",
        # Legacy backwards-compatible aliases
        "box",
        "ebike",
        "bicycle",
        "person",
        "hard_shadow",
    }
)
VALID_DETECTION_CATEGORIES: frozenset[str] = frozenset(
    {"flammable", "non_flammable", "ebike", "bicycle", "person", "unknown"}
)

RUN_SPEED, RUN_ACC = 2400, 150
PATROL_SPEED, PATROL_ACC = 1200, 100

# 360° area scan: the gimbal visits a yaw x pitch grid, runs the detector at each
# stop and turns the most flammable directions into new patrol spots.
SCAN_TICKS_PER_DEG = 4096.0 / 360.0
SCAN_MIN_FLAMMABLE_PCT = float(os.environ.get("SENTINEL_SCAN_MIN_FLAMMABLE_PCT", "8"))
SCAN_MIN_SCORE = float(os.environ.get("SENTINEL_SCAN_MIN_SCORE", "1.5"))
SCAN_SAME_PLACE_DEG = (25.0, 30.0)  # this close (yaw, pitch) = same place (camera sees ~40° vertically)
JOG_SPEED, JOG_ACC = 500, 50

_CACHED_HOST_PLATFORM: str | None = None


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _clamp_float(val: float, lo: float, hi: float) -> float:
    return lo if val < lo else (hi if val > hi else val)


def _box_iou(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0.0:
        return 0.0
    area_a = max(1e-9, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-9, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(1e-9, area_a + area_b - inter)


def _project_bbox_homography(
    bbox_norm: tuple[float, float, float, float],
    homography: np.ndarray,
    width: int,
    height: int,
) -> tuple[float, float, float, float]:
    """Project a normalized `[x1, y1, x2, y2]` box through pixel homography `H` (`ref -> live`)."""
    if width <= 0 or height <= 0 or homography.shape != (3, 3):
        return bbox_norm
    x1, y1, x2, y2 = bbox_norm
    corners = np.array(
        [
            [x1 * width, y1 * height, 1.0],
            [x2 * width, y1 * height, 1.0],
            [x2 * width, y2 * height, 1.0],
            [x1 * width, y2 * height, 1.0],
        ],
        dtype=np.float64,
    )
    proj = (homography.astype(np.float64) @ corners.T).T
    if np.any(proj[:, 2] <= 1e-4) or not np.all(np.isfinite(proj)):
        return bbox_norm
    pts = proj[:, :2] / proj[:, 2:3]
    nx1 = _clamp_float(float(pts[:, 0].min()) / float(width), 0.0, 1.0)
    ny1 = _clamp_float(float(pts[:, 1].min()) / float(height), 0.0, 1.0)
    nx2 = _clamp_float(float(pts[:, 0].max()) / float(width), 0.0, 1.0)
    ny2 = _clamp_float(float(pts[:, 1].max()) / float(height), 0.0, 1.0)
    if nx2 <= nx1 or ny2 <= ny1:
        return bbox_norm
    return (round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4))


def _detect_default_host_platform(simulated: bool = False) -> str:
    global _CACHED_HOST_PLATFORM
    if _CACHED_HOST_PLATFORM is None:
        detected = ""
        dt_model = Path("/proc/device-tree/model")
        try:
            if dt_model.is_file():
                detected = dt_model.read_text(encoding="utf-8", errors="ignore").strip("\x00\r\n ")
        except OSError:
            detected = ""
        if not detected:
            sys_name, machine = platform.system() or "Unknown", platform.machine() or ""
            if sys_name == "Linux" and machine.lower() in {"aarch64", "arm64"}:
                detected = "Linux ARM64"
            elif sys_name == "Windows":
                detected = "Windows Dev"
            elif sys_name == "Darwin":
                detected = f"macOS {machine}".strip()
            else:
                detected = f"{sys_name} {machine}".strip()
        _CACHED_HOST_PLATFORM = detected
    if simulated and "(sim" not in _CACHED_HOST_PLATFORM.lower() and "simulated" not in _CACHED_HOST_PLATFORM.lower():
        return f"{_CACHED_HOST_PLATFORM} (Sim)"
    return _CACHED_HOST_PLATFORM


def _is_no_helmet_detection(det: Detection) -> bool:
    norm = str(det.label).strip().upper().replace("_", " ").replace("-", " ")
    return norm in {"NO HELMET", "HEAD"} or "NO HELMET" in norm


def _is_helmet_detection(det: Detection) -> bool:
    if _is_no_helmet_detection(det):
        return False
    norm = str(det.label).strip().upper().replace("_", " ").replace("-", " ")
    return "HELMET" in norm


class ReferenceCaptureRejected(Exception):
    """A baseline capture was refused; ``status_code``/``code`` map to the HTTP reply."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


# Gimbal must be within this many servo ticks (~4.4 deg) of the spot's saved pose.
REFERENCE_POSE_TOLERANCE_TICKS = 50

# Whole-frame inspection: the per-spot "safety zone" rectangle was removed (user
# decision 2026-12-10). Occupancy is still a polygon overlap %, now against the
# full frame. Stored preset zones are kept in the DB but no longer used.
FULL_FRAME_ZONE: tuple[float, float, float, float] = (0.0, 0.0, 1.0, 1.0)


FULL_FRAME_POLYGON: tuple[tuple[float, float], ...] = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))

# Pose-based spot recognition (no reference image needed): the real gimbal must
# be within this many servo ticks (0..4095 = 360°, so 90 ≈ 8°) of a preset's yaw.
POSE_MATCH_YAW_TOL = 90
POSE_MATCH_PITCH_TOL = 90

# Repeat dumping (occupied -> cleared -> occupied) on a real camera: "cleared"
# needs this many clear checks spanning at least this long, so a flickering
# low-confidence detection does not count as clear-then-dumped-again.
REDUMP_CLEAR_MIN_CHECKS = 3

# Smallest PID tracking step (servo ticks) the STS3215 reliably executes.
TRACK_MIN_STEP = 8
REDUMP_CLEAR_MIN_SEC = 60.0


def _effective_zone(spot: Any) -> tuple[float, float, float, float]:
    """Inspection polygon for a spot: always the full frame."""
    return FULL_FRAME_ZONE


def detector_status(detector: Any) -> dict[str, Any]:
    """Lazy wrapper around ``yolo_detector.detector_status`` (keeps cv2-free imports cheap)."""
    try:
        from backend.vision.yolo_detector import detector_status as _status
    except Exception:  # pragma: no cover - OpenCV missing
        return {
            "kind": type(detector).__name__,
            "simulated": bool(getattr(detector, "is_simulated", True)),
            "main_model_loaded": False,
            "people_masking": False,
            "fallback_reason": None,
        }
    return _status(detector)


def _load_overlay_renderer() -> Callable[..., np.ndarray] | None:
    try:
        from backend.vision.yolo_detector import render_overlay

        return render_overlay
    except Exception:
        return None


def _build_camera_disconnected_frame(width: int = 640, height: int = 480) -> np.ndarray:
    """Create a clean dark status frame so MJPEG stays alive while USB camera reconnects."""
    w, h = max(320, int(width)), max(240, int(height))
    canvas = np.full((h, w, 3), (24, 24, 28), dtype=np.uint8)
    if cv2 is None:
        return canvas
    cv2.rectangle(canvas, (16, 16), (w - 16, h - 16), (62, 66, 76), 2)
    cx, cy = w // 2, h // 2 - 28
    cv2.circle(canvas, (cx, cy), 24, (48, 159, 255), 2, cv2.LINE_AA)
    cv2.line(canvas, (cx, cy - 11), (cx, cy + 3), (48, 159, 255), 3, cv2.LINE_AA)
    cv2.circle(canvas, (cx, cy + 11), 2, (48, 159, 255), -1, cv2.LINE_AA)
    line1 = "CAMERA DISCONNECTED"
    line2 = "AUTO RECONNECTING..."
    font = cv2.FONT_HERSHEY_SIMPLEX
    for text, scale, thick, color, dy in (
        (line1, 0.72, 2, (242, 244, 248), 26),
        (line2, 0.56, 1, (165, 195, 255), 58),
    ):
        (tw, _), _ = cv2.getTextSize(text, font, scale, thick)
        cv2.putText(canvas, text, ((w - tw) // 2, h // 2 + dy), font, scale, color, thick, cv2.LINE_AA)
    return canvas


def _fallback_render_overlay(
    frame_bgr: np.ndarray,
    result: AnalysisResult | None,
    zone: tuple[float, float, float, float],
    mode: str = "hud",
) -> np.ndarray:
    """Minimal OpenCV fallback renderer when `render_overlay` is unavailable."""
    out = frame_bgr.copy()
    if mode == "raw" or cv2 is None:
        return out
    h, w = out.shape[:2]
    px1, py1, px2, py2 = bbox_to_pixels(zone, w, h)
    if mode == "diff" and result is not None and result.diff_mask is not None:
        mask = result.diff_mask
        if mask.shape[:2] != (h, w):
            mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)
        heat = np.zeros_like(out)
        heat[mask > 0] = (48, 149, 255)
        out = cv2.addWeighted((out.astype(np.float32) * 0.45).astype(np.uint8), 0.85, heat, 0.75, 0)
        cv2.rectangle(out, (px1, py1), (px2, py2), (240, 200, 80), 2)
        return out

    state = result.state if result is not None else "NO_REF"
    priority = result.priority if result is not None else "NONE"
    accent = (
        (48, 59, 255)
        if priority == "P1_FLAMMABLE"
        else (0, 149, 255)
        if state in ("BLOCKED", "CHECKING")
        else (214, 86, 88)
        if state in ("UNREADABLE", "MISALIGNED")
        else (89, 199, 52)
    )
    cv2.rectangle(out, (px1, py1), (px2, py2), accent, 2)
    if result is not None:
        for det in result.detections:
            bx1, by1, bx2, by2 = bbox_to_pixels(det.bbox, w, h)
            color = (
                (48, 59, 255)
                if det.category in ("flammable", "ebike")
                else (89, 199, 52)
                if det.category in ("non_flammable", "bicycle")
                else (240, 190, 60)
            )
            cv2.rectangle(out, (bx1, by1), (bx2, by2), color, 2)
    return out


def _bbox_iou(a: Any, b: Any) -> float:
    ax1, ay1, ax2, ay2 = (float(v) for v in a)
    bx1, by1, bx2, by2 = (float(v) for v in b)
    iw, ih = max(0.0, min(ax2, bx2) - max(ax1, bx1)), max(0.0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter
    return inter / union if union > 0 else 0.0


def _bbox_area_pct(b: Any) -> float:
    x1, y1, x2, y2 = (float(v) for v in b)
    return max(0.0, x2 - x1) * max(0.0, y2 - y1) * 100.0


def _union_pct(boxes: list[Any], grid: int = 100) -> float:
    """Share of the frame covered by the union of normalised boxes, in %."""
    if not boxes:
        return 0.0
    cells = np.zeros((grid, grid), dtype=bool)
    for x1, y1, x2, y2 in boxes:
        cells[int(max(0.0, y1) * grid):int(np.ceil(min(1.0, y2) * grid)),
              int(max(0.0, x1) * grid):int(np.ceil(min(1.0, x2) * grid))] = True
    return float(cells.mean() * 100.0)


def _blur_heads(frame: np.ndarray, people: list[Detection]) -> np.ndarray:
    """Privacy: blur the head area (top third of every person box) before saving."""
    if cv2 is None or not people:
        return frame
    out = frame.copy()
    h, w = out.shape[:2]
    for d in people:
        x1, y1, x2, y2 = d.bbox
        px1, px2 = int(max(0.0, x1) * w), int(min(1.0, x2) * w)
        py1 = int(max(0.0, y1) * h)
        py2 = int(min(1.0, y1 + (y2 - y1) * 0.35) * h)
        if px2 - px1 < 4 or py2 - py1 < 4:
            continue
        roi = out[py1:py2, px1:px2]
        k = max(15, (min(roi.shape[:2]) // 3) | 1)
        out[py1:py2, px1:px2] = cv2.GaussianBlur(roi, (k, k), 0)
    return out


def _sweep_schedule(presets: list[Any]) -> list[str]:
    """Patrol route that follows the gimbal's rotation instead of jumping around.

    Spots are visited in yaw order (left -> right, pitch breaks ties); on the way
    back (right -> left) only the repeat-dumping spots are visited a second time.
    An end spot that is a repeat-dumping spot gets its second visit as a one-step
    detour to its neighbour. No spot is ever visited twice in a row (also across
    the wrap from the end of the route to its start).
    """
    order = sorted(presets, key=lambda p: (int(p.yaw), int(p.pitch), p.id))
    ids = [p.id for p in order]
    rep = {p.id for p in order if p.repeat_dumping}
    if len(ids) < 2:
        return ids
    route = list(ids)
    if ids[-1] in rep:  # right end: ...D, E, D, E
        route += [ids[-2], ids[-1]]
    back = [i for i in reversed(ids[1:-1]) if i in rep]
    if ids[0] in rep:  # left end: come back to A then step to B before the next sweep
        back += [ids[0], ids[1]]
    route += back
    # Drop any back-to-back duplicate (cyclic) the detours may create.
    out: list[str] = []
    for i in route:
        if not out or out[-1] != i:
            out.append(i)
    while len(out) > 1 and out[-1] == out[0]:
        out.pop()
    return out


class PatrolEngine:
    """Thread-safe V3 Flammable Corridor Patrol, Spot Recognition & Gimbal Engine."""

    def __init__(
        self,
        gimbal: BaseGimbalDriver,
        pid: GimbalPIDController,
        camera: BaseCamera,
        analyzer: BaselineDiffAnalyzer,
        detector: BaseYoloDetector,
        storage: StorageManager,
        *,
        settings: Any | None = None,
        spot_matcher: SpotMatcher | None = None,
        tracker: CrossRoundTracker | None = None,
        stability_gate: FrameStabilityGate | None = None,
        recognition_mode: str = "auto",
        repeat_threshold: int = 2,
        check_interval_sec: float | None = None,
        ebike_conf: float | None = None,
        min_brightness: float | None = None,
        min_sharpness: float | None = None,
        enable_align: bool | None = None,
        dwell_sec: float = 6.0,
        settle_sec: float = 1.2,
        cleared_grace_sec: float = 5.0,
        target_fps: float = 30.0,
        jpeg_quality: int = 72,
    ) -> None:
        self.gimbal = gimbal
        self.pid = pid
        self.camera = camera
        self.analyzer = analyzer
        self.detector = detector
        self.storage = storage
        self._settings = settings

        self.spot_matcher = spot_matcher if spot_matcher is not None else SpotMatcher()
        self.tracker = tracker if tracker is not None else CrossRoundTracker()
        self.stability_gate = (
            stability_gate if stability_gate is not None else FrameStabilityGate(stable_sec=0.85)
        )

        def _cfg(arg: Any, attr: str, default: Any) -> Any:
            if arg is not None:
                return arg
            if settings is not None and hasattr(settings, attr):
                return getattr(settings, attr)
            return getattr(analyzer, attr, default)

        self._check_interval_sec = _clamp_float(float(_cfg(check_interval_sec, "check_interval_sec", 1.0)), 0.1, 60.0)
        self._ebike_conf = _clamp_float(float(_cfg(ebike_conf, "ebike_conf", 0.40)), 0.05, 0.99)
        self._min_brightness = _clamp_float(float(_cfg(min_brightness, "min_brightness", 35.0)), 0.0, 255.0)
        self._min_sharpness = _clamp_float(float(_cfg(min_sharpness, "min_sharpness", 25.0)), 0.0, 1000.0)
        self._enable_align = bool(_cfg(enable_align, "enable_align", True))
        self._min_area_frac = _clamp_float(float(_cfg(None, "min_area_frac", 0.03)), 0.001, 0.9)
        self._min_ebike_overlap = _clamp_float(float(_cfg(None, "min_ebike_overlap", 0.15)), 0.01, 1.0)
        self._sync_analyzer_thresholds()

        self._dwell_sec = max(1.5, float(dwell_sec))
        # A spot's round only advances on a real revisit at least this long after the last count.
        self._round_min_interval_sec = max(0.0, float(_cfg(None, "round_min_interval_sec", 30.0)))
        # Evacuation obstruction threshold (% of safety polygon) for exit spots; 2x elsewhere.
        self._obstruction_min_pct = _clamp_float(float(_cfg(None, "obstruction_min_pct", 15.0)), 1.0, 100.0)
        # Vertical look-around after each spot's dwell (0 = off). Without a settings
        # object (unit tests) it defaults to off so patrol timing stays deterministic.
        self._pitch_sweep_ticks = int(max(0, min(1000, int(_cfg(None, "pitch_sweep_ticks", 0) or 0))))
        self._pitch_sweep_hold_sec = max(0.0, float(_cfg(None, "pitch_sweep_hold_sec", 0.8) or 0.0))
        self._sweep_plan: list[int] | None = None  # pending pitch targets; None = not started
        self._sweep_step_at = 0.0
        self._sweeping = False
        # Uncovered diff blob must be stationary for this many checks before it counts as "unknown".
        self._unknown_min_streak = 3
        self._settle_sec = max(0.0, float(settle_sec))
        self._cleared_grace_sec = max(0.0, float(cleared_grace_sec))
        self._target_fps = _clamp_float(float(target_fps), 5.0, 60.0)
        self._last_camera_seq: int | None = None
        self._last_camera_seq_at: float = 0.0
        # Latest gimbal pose, refreshed by a background thread: one STS3215 pose read
        # takes ~62 ms on the Pi 5 kit (4 serial transactions), which blocked the
        # capture loop and dropped camera frames when polled inline.
        self._cached_pose: ServoPose | None = None
        self._pose_thread: threading.Thread | None = None
        self._pose_wakeup = threading.Event()
        self._pose_fast_until = 0.0
        self._pose_cmd_seq = 0
        # Live full-frame detection overlay: the patrol model runs back-to-back on
        # the newest frame, independent of spot matching, so boxes are always drawn.
        # It is display only: scoring / the cleanup queue still require a matched spot.
        self._live_enabled = not bool(getattr(detector, "is_simulated", True))
        self._live_dets: list[Detection] = []
        self._live_gate_enabled = os.environ.get("SENTINEL_LIVE_STATIC_GATE", "1") != "0"
        self._live_gate_thumb: np.ndarray | None = None
        self._live_gate_at = 0.0
        self._live_static_at = 0.0
        self._live_static_skips = 0
        # Matches boxes across frames so the overlay does not flicker (display only).
        self._live_smoother = BoxSmoother()
        # Recent frames with a person in view, per spot: when a new item shows up the
        # latest one becomes its "possible placer" photo. Person detection only (boxes
        # around people); there is no face recognition or identification.
        self._person_sightings: deque[tuple[float, str, np.ndarray, list[Detection]]] = deque(maxlen=8)
        self._last_person_sighting_at = 0.0
        self._cleanup_person_snaps: dict[str, str | None] = {}
        self._live_at = 0.0
        self._live_infer_ms = 0.0
        self._live_seq = 0
        self._live_fps_ts: deque[float] = deque(maxlen=20)
        self._live_thread: threading.Thread | None = None
        self._live_extra_threads: list[threading.Thread] = []
        # Where each tracked item was last seen, for auto-recheck and the UI.
        from backend.core.notifier import Notifier

        self.notifier = Notifier()
        self._item_meta: dict[str, dict[str, Any]] = {}
        self._spot_inspect_seq: dict[str, int] = {}
        self._last_manual_at = 0.0
        self._recheck_hold = False
        self._recheck_thread: threading.Thread | None = None
        self._recheck_state: dict[str, Any] = {"active": False, "spot_id": None, "last": None}
        self._recheck_after_sec = 300.0
        self._load_recheck_config()
        self._live_apply_lock = threading.Lock()
        self._live_claimed_seq = -1
        self._live_applied_seq = -1
        self._live_next_dispatch = 0.0
        self._jpeg_quality = max(40, min(98, int(jpeg_quality)))

        # Concurrency primitives (strict lock order: _inspection_lock -> _motion_lock -> _lock)
        self._inspection_lock = threading.RLock()
        self._lock = threading.RLock()
        self._motion_lock = threading.RLock()
        self._sim_capture_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._scan_abort = threading.Event()
        self._scan_abort_reason = ""
        self._scan_thread: threading.Thread | None = None
        self._scan_state: dict[str, Any] = {"running": False, "stops": [], "added": [], "message": None}
        self._analysis_wakeup = threading.Event()
        self._capture_thread: threading.Thread | None = None
        self._analysis_thread: threading.Thread | None = None
        self._started = False

        self._listeners_lock = threading.Lock()
        self._listeners: list[Callable[[dict[str, Any]], Any]] = []

        # Mode, patrol & V3 scheduling state
        self._mode: str = "patrol"
        # Auto patrol is off at start-up: the operator turns it on (SENTINEL_AUTO_PATROL=1 restores the old behaviour).
        self._patrol_running: bool = os.environ.get("SENTINEL_AUTO_PATROL", "0").strip().lower() in ("1", "true", "yes", "on")
        self._torque_enabled: bool = True
        presets = self.storage.list_presets()
        self._active_spot_id: str = presets[0].id if presets else "A"
        self._spot_entered_at: float = time.monotonic()
        self._settle_until: float = 0.0
        self._last_inspection_at: float = 0.0
        self._last_track_at: float = 0.0
        self._last_track_live_seq = -1
        self._track_target_bbox: tuple[float, float, float, float] | None = None
        self._pending_ref_refresh: set[str] = set()

        rec_mode = str(recognition_mode or "auto").strip().lower()
        self._recognition_mode: str = rec_mode if rec_mode in VALID_RECOGNITION_MODES else "auto"
        self._repeat_threshold: int = max(1, min(20, int(repeat_threshold)))
        self._patrol_round: int = 1
        self._v3_state: str = "NO_REF"
        self._spot_match: dict[str, Any] = {
            "method": "none",
            "match_count": 0,
            "runner_up_count": 0,
            "recognized_spot_id": None,
            "stable": True,
        }
        self._sound_alert_active: bool = False
        self._cleanup_queue: list[CleanupItem] = []
        self._cleanup_review_status: dict[str, str] = {}
        self._cleanup_snapshots: dict[str, str | None] = {}
        self._suppressed_boxes: dict[str, list[tuple[float, float, float, float]]] = {}
        self._spot_currently_occupied: dict[str, bool] = {}
        self._spot_cleared_after_occupied: dict[str, bool] = {}
        self._spot_cleared_grace_until: dict[str, float] = {}
        # spot -> (monotonic time the spot first looked clear, clear checks since)
        self._spot_clear_since: dict[str, tuple[float, int]] = {}
        self._spot_needs_round_increment: set[str] = set()
        self._last_round_counted_at: dict[str, float] = {}
        self._last_recognized_spot_id: str | None = None
        self._last_ref_to_live_H: np.ndarray | None = None

        # Telemetry & hysteresis state
        self._state: str = "NO_REF"
        self._priority: str = "NONE"
        self._primary_label: str = "Initializing"
        self._occupancy_ratio: float = 0.0
        self._streak: int = 0
        self._transient_unreadable: int = 0
        self._local_alert_active: bool = False
        self._latency_ms: float = 0.0
        self._updated_at: str = _utc_now_iso()
        self._quality = QualityReport(True, 0.0, 0.0, True, 1.0, None)
        self._detections: list[Detection] = []
        self._latest_result: AnalysisResult | None = None

        # Frame, JPEG & USB camera recovery state
        self._latest_frame: np.ndarray | None = None
        self._frame_seq: int = 0
        self._analysis_seq: int = 0
        self._jpeg_cache: dict[str, tuple[tuple[int, int, str, str, int], bytes]] = {}
        self._fps_timestamps: deque[float] = deque(maxlen=30)
        self._camera_lost_since: float | None = None
        self._camera_disconnected: bool = False
        self._camera_disconnect_timeout_sec: float = 1.2
        self._disconnected_frame_cache: np.ndarray | None = None

        self._ref_cache: dict[str, np.ndarray | None] = {}
        self._presets_cache: list[PresetSpot] = presets
        self._incidents_cache = self.storage.list_incidents(limit=50)
        self._weekly_cache = self.storage.get_weekly_hotspots()
        self._negative_bank_count = self.storage.get_negative_bank_count()

        self._patrol_schedule: list[str] = []
        self._schedule_cursor: int = 0
        self._next_spot_id: str = self._active_spot_id
        self._rebuild_patrol_schedule_locked(reset_cursor=True)

        self._analyze_accepts_conf = self._supports_kwarg(self.analyzer.analyze, "conf")

    # ------------------------------------------------------------------
    # Lifecycle & Telemetry Listeners
    # ------------------------------------------------------------------

    def start(self) -> None:
        """Start camera, connect gimbal, seed sim baselines, and launch worker threads."""
        with self._lock:
            if self._started:
                return
            self._started = True
            self._stop_event.clear()

        try:
            self.gimbal.connect()
        except Exception as exc:
            logger.warning("Gimbal connect raised error (continuing gracefully): %s", exc)
        try:
            self.camera.start()
        except Exception as exc:
            logger.warning("Camera start raised error (continuing gracefully): %s", exc)

        if not self.camera.is_simulated:
            self._drop_simulated_references("real camera at startup")
        self._auto_seed_simulated_references()
        pose = self.gimbal.get_pose()
        with self._lock:
            self._refresh_storage_caches_locked()
            self._rebuild_patrol_schedule_locked(reset_cursor=True)
            active_preset = self._find_preset_locked(self._active_spot_id)

        if active_preset is not None:
            pose = self.gimbal.move_to(
                yaw=active_preset.yaw, pitch=active_preset.pitch, speed=PATROL_SPEED, acc=PATROL_ACC
            )
        self._sync_camera_pose(pose.yaw, pose.pitch)
        initial_torque = bool(pose.torque_enabled)

        ok, seed_frame = self._read_camera_frame()
        now = time.monotonic()
        if ok and seed_frame is not None:
            try:
                self.stability_gate.update(seed_frame, now=now)
            except Exception:
                pass
        with self._lock:
            if ok and seed_frame is not None:
                self._latest_frame = seed_frame
                self._frame_seq += 1
            self._torque_enabled = initial_torque
            if not initial_torque:
                self._patrol_running = False
            self._spot_entered_at = now
            self._settle_until = now + min(0.3, self._settle_sec)
            self._last_inspection_at = 0.0

        self._capture_thread = threading.Thread(
            target=self._capture_loop, name="sentinel-capture-loop", daemon=True
        )
        self._analysis_thread = threading.Thread(
            target=self._analysis_loop, name="sentinel-analysis-loop", daemon=True
        )
        # The start-up move to the active spot may still be running.
        self._note_pose(self.gimbal.get_pose(), motion=active_preset is not None)
        self._pose_thread = threading.Thread(
            target=self._pose_poll_loop, name="sentinel-pose-poll", daemon=True
        )
        self._pose_thread.start()
        self._recheck_thread = threading.Thread(target=self._recheck_loop, name="sentinel-recheck", daemon=True)
        self._recheck_thread.start()
        self._capture_thread.start()
        self._analysis_thread.start()
        if self._live_enabled:
            self._live_thread = threading.Thread(
                target=self._live_detect_loop, name="sentinel-live-detect", daemon=True
            )
            self._live_thread.start()
            self._live_extra_threads = [
                threading.Thread(target=self._live_detect_loop, args=(i,), name=f"sentinel-live-detect-{i}", daemon=True)
                for i in range(1, self.LIVE_WORKERS)
            ]
            for th in self._live_extra_threads:
                th.start()
        self._analysis_wakeup.set()
        self._notify_listeners()

    def stop(self) -> None:
        """Stop background threads cleanly and release camera, gimbal, and storage."""
        with self._lock:
            if not self._started:
                return
            self._started = False
        self._stop_event.set()
        self._analysis_wakeup.set()
        self._pose_wakeup.set()
        for thread in (self._capture_thread, self._analysis_thread, self._pose_thread, self._live_thread,
                       *self._live_extra_threads):
            if thread is not None and thread.is_alive():
                thread.join(timeout=2.5)
        self._capture_thread = None
        self._analysis_thread = None
        self._pose_thread = None
        for closer in (self.camera.stop, self.gimbal.close, self.storage.close):
            try:
                closer()
            except Exception as exc:
                logger.debug("Cleanup error during stop: %s", exc)

    def register_listener(self, cb: Callable[[dict[str, Any]], Any]) -> None:
        if callable(cb):
            with self._listeners_lock:
                if cb not in self._listeners:
                    self._listeners.append(cb)

    def unregister_listener(self, cb: Callable[[dict[str, Any]], Any]) -> None:
        with self._listeners_lock:
            self._listeners = [c for c in self._listeners if c != cb]

    def _notify_listeners(self) -> None:
        with self._listeners_lock:
            callbacks = list(self._listeners)
        if not callbacks:
            return
        snapshot = self.get_snapshot_state()
        for cb in callbacks:
            try:
                cb(snapshot)
            except TypeError:
                try:
                    cb()  # type: ignore[call-arg]
                except Exception as exc:
                    logger.debug("Telemetry listener error: %s", exc)
            except Exception as exc:
                logger.debug("Telemetry listener error: %s", exc)

    # ------------------------------------------------------------------
    # Dynamic Patrol Schedule (§5.5) & Background Loops
    # ------------------------------------------------------------------

    def _rebuild_patrol_schedule_locked(self, reset_cursor: bool = False) -> None:
        presets = list(self._presets_cache)
        if not presets:
            self._patrol_schedule, self._schedule_cursor, self._next_spot_id = ["A", "B", "C"], 0, "A"
            return

        self._patrol_schedule = _sweep_schedule(presets)
        schedule = self._patrol_schedule
        self._patrol_schedule = schedule or [presets[0].id]

        if reset_cursor or self._schedule_cursor >= len(self._patrol_schedule):
            try:
                self._schedule_cursor = self._patrol_schedule.index(self._active_spot_id)
            except ValueError:
                self._schedule_cursor = 0

        self._next_spot_id = self._patrol_schedule[(self._schedule_cursor + 1) % len(self._patrol_schedule)]

    def _get_disconnected_frame(self) -> np.ndarray:
        if self._disconnected_frame_cache is None:
            w = int(getattr(self.camera, "width", 640) or 640)
            h = int(getattr(self.camera, "height", 480) or 480)
            self._disconnected_frame_cache = _build_camera_disconnected_frame(w, h)
        return self._disconnected_frame_cache

    def _handle_camera_disconnect(self, now: float) -> None:
        if self._camera_lost_since is None:
            self._camera_lost_since = now
            return
        if (now - self._camera_lost_since) < self._camera_disconnect_timeout_sec:
            return
        placeholder = self._get_disconnected_frame()
        notify = False
        with self._lock:
            was_disconnected = self._camera_disconnected
            self._camera_disconnected = True
            self._latest_frame = placeholder
            self._frame_seq += 1
            self._fps_timestamps.clear()
            if not was_disconnected:
                self._v3_state = self._state = "UNREADABLE"
                self._priority, self._primary_label = "P3_REVIEW", "Camera Disconnected"
                self._occupancy_ratio = 0.0
                self._quality = QualityReport(False, 0.0, 0.0, False, 0.0, "camera_disconnected")
                self._detections = []
                self._latest_result = AnalysisResult(
                    "UNREADABLE", "P3_REVIEW", "Camera Disconnected", 0.0, self._quality, [], None, placeholder, 0.0
                )
                self._spot_match["stable"] = False
                self._last_ref_to_live_H = None
                self._jpeg_cache.clear()
                self._updated_at = _utc_now_iso()
                self._analysis_seq += 1
                notify = True
        if notify:
            logger.warning("USB camera disconnected — publishing reconnect frame while auto-recovering.")
            self._notify_listeners()

    def _handle_camera_recovered(self, frame: np.ndarray, now: float) -> None:
        was_disconnected = self._camera_disconnected
        self._camera_lost_since = None
        if not was_disconnected:
            return
        try:
            self.stability_gate.reset()
            self.stability_gate.update(frame, now=now)
        except Exception:
            pass
        with self._lock:
            self._camera_disconnected = False
            self._latest_frame = frame
            self._frame_seq += 1
            self._quality = QualityReport(True, 0.0, 0.0, True, 1.0, None)
            self._primary_label = "Camera Reconnected"
            self._last_inspection_at = 0.0
            self._jpeg_cache.clear()
            self._updated_at = _utc_now_iso()
        logger.info("USB camera recovered — resumed live video.")
        self._analysis_wakeup.set()
        self._notify_listeners()

    def _pose_poll_loop(self) -> None:
        """Keep ``_cached_pose`` fresh off the capture thread (serial reads are slow)."""
        while not self._stop_event.is_set():
            seq = self._pose_cmd_seq
            try:
                polled = self.gimbal.get_pose()
                # Drop a read that started before the latest motion/torque command:
                # it could report the old pose as "not moving" and let callers act
                # (save pose, capture a reference) while the gimbal is still travelling.
                if seq == self._pose_cmd_seq:
                    self._cached_pose = polled
            except Exception as exc:  # pragma: no cover - driver already logs
                logger.debug("Pose poll failed: %s", exc)
            if self._stop_event.is_set():
                break
            # The scservo SDK busy-spins in Python while waiting for each serial reply
            # (~62 ms per pose read, holding the GIL), which starved the web server.
            # Poll fast while the gimbal moves or was just commanded; 1 Hz is enough
            # to notice a hand moving it while idle. Motion commands wake us at once.
            pose = self._cached_pose
            busy = (pose is not None and pose.moving) or time.monotonic() < self._pose_fast_until
            self._pose_wakeup.wait(timeout=0.1 if busy else 1.0)
            self._pose_wakeup.clear()

    # Live overlay boxes older than this are not drawn (camera stalled / model slow).
    LIVE_DETECTION_MAX_AGE_SEC = 1.0
    # Cap so the live loop leaves CPU for the camera, MJPEG encoding and the Pi's browser.
    # 6 Hz is smooth with the box tracker and keeps the Pi 5 well below thermal throttling
    # (at ~10 Hz two ONNX threads used ~1.7 cores and the SoC sat at ~74 C).
    LIVE_DETECTION_MAX_HZ = float(os.environ.get("SENTINEL_LIVE_DETECT_HZ", "6") or 6)

    # With the Orange Pi NPU (one model copy per NPU core) several frames can be in
    # flight at once; on the Pi CPU extra workers would only fight for the cores.
    LIVE_WORKERS = max(1, int(os.environ.get("SENTINEL_LIVE_WORKERS", "3") or 3))

    def _live_npu_active(self) -> bool:
        remote = getattr(self.detector, "_ort_model", None)
        status = getattr(remote, "status", None)
        if not callable(status) or not hasattr(remote, "url"):
            return False
        try:
            return bool(status().get("active"))
        except Exception:  # noqa: BLE001
            return False

    def _live_detect_loop(self, worker: int = 0) -> None:
        """Run the patrol model on the newest frame, back to back, for the live overlay.

        Worker 0 always runs; workers 1.. only while the NPU answers, so each one
        keeps another frame in flight. Frames are claimed once (no duplicates) and a
        result older than the one already shown is dropped, keeping boxes in order.
        """
        min_period = 1.0 / self.LIVE_DETECTION_MAX_HZ
        while not self._stop_event.is_set():
            if worker > 0 and not self._live_npu_active():
                self._stop_event.wait(1.0)
                continue
            with self._lock:
                frame, seq = self._latest_frame, self._frame_seq
                disconnected = self._camera_disconnected
                conf = self._ebike_conf
                now = time.monotonic()
                wait = self._live_next_dispatch - now
                ready = not (frame is None or disconnected or seq <= self._live_claimed_seq or wait > 0)
                if ready:
                    self._live_claimed_seq = seq
                    self._live_next_dispatch = now + min_period
            if not ready:
                self._stop_event.wait(min(0.02, wait) if wait > 0 else 0.02)
                continue
            if self._live_scene_unchanged(frame):
                # Same view as the last inference: keep its boxes, skip the model.
                with self._lock:
                    self._live_at = self._live_static_at = time.monotonic()
                    self._live_static_skips += 1
                continue
            try:
                t0 = time.perf_counter()
                det = self.detector  # re-read: the web UI can hot-swap the live model
                detect = getattr(det, "detect_fast", None) or det.detect
                dets = detect(frame, conf=conf)
                infer_ms = (time.perf_counter() - t0) * 1000.0
            except Exception as exc:
                logger.warning("Live detection failed: %s", exc)
                self._stop_event.wait(1.0)
                continue
            with self._live_apply_lock:
                if seq <= self._live_applied_seq:
                    continue  # a newer frame already came back from another worker
                self._live_applied_seq = seq
                now = time.monotonic()
                smoothed = self._live_smoother.update(list(dets))
                self._note_person_sighting(frame, smoothed, now)
                with self._lock:
                    self._live_dets = smoothed
                    self._live_at = now
                    self._live_infer_ms = infer_ms
                    self._live_seq += 1
                    self._live_fps_ts.append(now)

    # A person seen at a spot up to this long before a new item appears there is
    # offered as the "possible placer" photo; sightings are sampled at most every 2 s.
    PLACER_WINDOW_SEC = 180.0
    PERSON_SIGHTING_PERIOD_SEC = 2.0

    def _note_person_sighting(self, frame: np.ndarray, dets: list[Detection], now: float) -> None:
        people = [d for d in dets if d.category == "person"]
        if not people or (now - self._last_person_sighting_at) < self.PERSON_SIGHTING_PERIOD_SEC:
            return
        with self._lock:
            presets = list(self._presets_cache)
        spot = self._spot_from_pose(presets)
        if spot is None:
            return
        self._last_person_sighting_at = now
        self._person_sightings.append((now, spot.id, frame.copy(), people))

    def _placer_snapshot(self, spot_id: str) -> str | None:
        """Save the latest frame with a person at ``spot_id`` (within the window) as a JPEG."""
        now = time.monotonic()
        for seen_at, sid, frame, people in reversed(self._person_sightings):
            if sid != spot_id or (now - seen_at) > self.PLACER_WINDOW_SEC:
                continue
            with self._lock:
                quality = self._quality
            res = AnalysisResult("CLEAR", "NONE", "", 0.0, quality, people, None, None, 0.0)
            img = self._render_frame(_blur_heads(frame, people), res, FULL_FRAME_ZONE, mode="hud")
            _, url = self.storage.save_alert_snapshot(f"{spot_id}_person", img)
            self._purge_old_person_snaps()
            return url
        return None

    PERSON_SNAP_KEEP_DAYS = float(os.environ.get("SENTINEL_PERSON_SNAP_DAYS", "7"))

    def _purge_old_person_snaps(self) -> None:
        """Privacy: "possible placer" photos are deleted after PERSON_SNAP_KEEP_DAYS."""
        cutoff = time.time() - self.PERSON_SNAP_KEEP_DAYS * 86400.0
        try:
            alerts = getattr(self.storage, "alerts_dir", None)
            if alerts is None:
                return
            for f in Path(alerts).glob("alert_*_person*.jpg"):
                if f.stat().st_mtime < cutoff:
                    f.unlink(missing_ok=True)
        except OSError as exc:
            logger.debug("Person-photo purge failed: %s", exc)
        return None

    def _live_snapshot_locked(self) -> tuple[list[Detection] | None, float, float]:
        """(fresh live detections or None, inference ms, live detection FPS); caller holds _lock."""
        fresh = self._live_enabled and (time.monotonic() - self._live_at) <= self.LIVE_DETECTION_MAX_AGE_SEC
        ts = self._live_fps_ts
        fps = (len(ts) - 1) / (ts[-1] - ts[0]) if len(ts) >= 2 and ts[-1] > ts[0] else 0.0
        return (list(self._live_dets) if fresh else None), self._live_infer_ms, round(fps, 1)

    def _live_status_locked(self) -> dict[str, Any]:
        """Live overlay telemetry for /api/status (display-only, not scored)."""
        dets, infer_ms, fps = self._live_snapshot_locked()
        return {
            "enabled": bool(self._live_enabled),
            "fps": fps,
            "infer_ms": round(float(infer_ms), 1),
            # sticky for 1 s so the label does not blink on the forced 2 s refresh
            "static": bool((time.monotonic() - self._live_static_at) < 1.0),
            "detections": [d.to_dict() for d in (dets or [])],
        }

    # Live-detection motion gate: when the gimbal is still and the downscaled frame
    # matches the one last sent to the model, reuse its boxes instead of running the
    # model again (a static corridor is the common case). A forced refresh every
    # LIVE_STATIC_REFRESH_SEC still catches slow changes.
    LIVE_STATIC_REFRESH_SEC = 2.0
    LIVE_STATIC_PIXEL_DELTA = 18  # grey levels, on a 64x36 area-averaged thumbnail
    LIVE_STATIC_MAX_CHANGED = 2  # changed thumbnail pixels tolerated (~0.1 %)

    def _live_scene_unchanged(self, frame: np.ndarray) -> bool:
        if cv2 is None or not self._live_gate_enabled:
            return False
        try:
            thumb = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36), interpolation=cv2.INTER_AREA)
        except Exception:
            return False
        now = time.monotonic()
        pose = self._cached_pose
        with self._live_apply_lock:
            ref, ref_at = self._live_gate_thumb, self._live_gate_at
            moving = bool(pose is not None and pose.moving)
            same = (
                ref is not None
                and not moving
                and (now - ref_at) < self.LIVE_STATIC_REFRESH_SEC
                and int(np.count_nonzero(cv2.absdiff(thumb, ref) > self.LIVE_STATIC_PIXEL_DELTA))
                <= self.LIVE_STATIC_MAX_CHANGED
            )
            if not same:
                self._live_gate_thumb, self._live_gate_at = thumb, now
        return same

    def _note_pose(self, pose: ServoPose, *, motion: bool = True) -> None:
        """Record a pose returned by a motion/torque command and poll fast for a while.

        After a motion command the cache reports ``moving=True`` until a poll that
        started after the command replaces it (a command's own return value may not
        reflect the motion yet).
        """
        self._pose_cmd_seq += 1
        self._cached_pose = replace(pose, moving=True) if motion else pose
        self._pose_fast_until = time.monotonic() + 3.0
        self._pose_wakeup.set()

    def _fast_pose(self) -> ServoPose:
        """Non-blocking pose for the capture path; falls back to a direct read before start()."""
        pose = self._cached_pose
        return pose if pose is not None else self.gimbal.get_pose()

    def _capture_loop(self) -> None:
        frame_period = 1.0 / self._target_fps
        while not self._stop_event.is_set():
            tick_start = time.monotonic()
            pose = self._fast_pose()
            self._sync_camera_pose(pose.yaw, pose.pitch)

            # Real USB cameras expose frame_seq: skip ticks with no new sensor frame,
            # so FPS reflects real frames and no work is wasted on duplicates.
            cam_seq = getattr(self.camera, "frame_seq", None)
            if (
                isinstance(cam_seq, int)
                and cam_seq == self._last_camera_seq
                and (tick_start - self._last_camera_seq_at) < 0.5
                and not self._camera_disconnected
                and self._camera_lost_since is None
            ):
                # Sleep until the camera thread publishes the next frame (GIL released).
                # Busy-polling here starved the asyncio loop (GIL convoy): /api/health
                # took 200 ms and the MJPEG stream fell to ~2 FPS.
                waiter = getattr(self.camera, "wait_for_new_frame", None)
                if callable(waiter):
                    waiter(cam_seq, timeout=frame_period * 2)
                else:
                    self._stop_event.wait(timeout=frame_period / 2)
                self._maybe_advance_patrol(time.monotonic())
                self._maybe_wake_analyzer(time.monotonic())
                continue
            ok, frame = self._read_camera_frame()
            now = time.monotonic()
            duplicate = isinstance(cam_seq, int) and cam_seq == self._last_camera_seq
            if ok and frame is not None and duplicate and not self._camera_disconnected:
                # Camera stalled (<= stale timeout): keep the loop alive for patrol/analysis,
                # but do not count the repeated frame as captured.
                self._maybe_advance_patrol(now)
                self._maybe_wake_analyzer(now)
                self._stop_event.wait(timeout=frame_period)
                continue
            if ok and frame is not None:
                if isinstance(cam_seq, int):
                    self._last_camera_seq = cam_seq
                    self._last_camera_seq_at = now
                if self._camera_lost_since is not None or self._camera_disconnected:
                    self._handle_camera_recovered(frame, now)
                try:
                    if pose.moving:
                        self.stability_gate.reset()
                    else:
                        self.stability_gate.update(frame, now=now)
                except Exception:
                    pass
                with self._lock:
                    self._latest_frame = frame
                    self._frame_seq += 1
                    self._fps_timestamps.append(now)
                    if pose.moving:
                        tail = min(0.35, self._settle_sec)
                        if tail > 0.0:
                            self._settle_until = max(self._settle_until, now + tail)
            elif not self.camera.is_simulated:
                self._handle_camera_disconnect(now)

            self._maybe_advance_patrol(now)
            self._maybe_wake_analyzer(now)

            sleep_for = frame_period - (time.monotonic() - tick_start)
            if sleep_for > 0.002:
                self._stop_event.wait(timeout=sleep_for)

    def _is_torque_enabled(self) -> bool:
        with self._lock:
            if not self._torque_enabled:
                return False
        return bool(self._fast_pose().torque_enabled)

    def _maybe_advance_patrol(self, now: float) -> None:
        with self._motion_lock:
            if not self._is_torque_enabled():
                return
            next_preset: PresetSpot | None = None
            with self._lock:
                if self._mode != "patrol" or not self._patrol_running or not self._torque_enabled:
                    return
                if self._recheck_hold:
                    return  # an auto-recheck is looking at a spot; patrol resumes after it
                if len(self._presets_cache) < 2:
                    return
                cur = self._find_preset_locked(self._active_spot_id)
                dwell = self._dwell_sec * (2.0 if (cur is not None and cur.repeat_dumping) else 1.0)
                if self._state == "CHECKING" and self._streak == 1:
                    dwell += 1.5
                if (now - self._spot_entered_at) < dwell:
                    return

                sweep_step = self._next_sweep_step_locked(cur, now)
                if sweep_step == "wait":
                    return
                if isinstance(sweep_step, int) and cur is not None:
                    sweep_pose: tuple[int, int] | None = (cur.yaw, sweep_step)
                else:
                    sweep_pose = None

            if sweep_pose is not None:
                pose = self.gimbal.move_to(
                    yaw=sweep_pose[0], pitch=sweep_pose[1], speed=PATROL_SPEED, acc=PATROL_ACC
                )
                self._note_pose(pose)
                self._sync_camera_pose(pose.yaw, pose.pitch)
                self._notify_listeners()
                return

            with self._lock:
                if not self._patrol_schedule:
                    self._rebuild_patrol_schedule_locked(reset_cursor=True)
                next_idx = (self._schedule_cursor + 1) % len(self._patrol_schedule)
                if next_idx == 0:
                    self._patrol_round += 1
                self._schedule_cursor = next_idx
                next_preset = self._find_preset_locked(self._patrol_schedule[next_idx])
                if next_preset is None:
                    return

                self._sweep_plan = None
                self._sweeping = False
                left_spot = next_preset.id != self._active_spot_id
                self._active_spot_id = next_preset.id
                self._spot_entered_at = now
                self._settle_until = now + self._settle_sec
                self._last_inspection_at = 0.0
                self._streak = 0
                self._transient_unreadable = 0
                if left_spot:
                    # Only a real revisit (gimbal left the spot) may count as a new round.
                    self._spot_needs_round_increment.add(next_preset.id)
                self._suppressed_boxes.pop(next_preset.id, None)
                self._last_ref_to_live_H = None
                self._rebuild_patrol_schedule_locked(reset_cursor=False)

            pose = self.gimbal.move_to(
                yaw=next_preset.yaw, pitch=next_preset.pitch, speed=PATROL_SPEED, acc=PATROL_ACC
            )
            self._note_pose(pose)  # reflect "moving" immediately, before the next poll
            self._sync_camera_pose(pose.yaw, pose.pitch)
            self._notify_listeners()

    def _next_sweep_step_locked(self, cur: PresetSpot | None, now: float) -> int | str | None:
        """Vertical look-around state machine (caller holds ``_lock``).

        Returns a pitch target to move to, ``"wait"`` while a sweep pose is being
        reached/held, or ``None`` when the sweep is finished (or disabled) and the
        patrol may move on to the next spot.
        """
        if self._pitch_sweep_ticks <= 0 or cur is None:
            return None
        if self._sweep_plan is None:
            lo, hi = self.gimbal.pitch_limits if hasattr(self.gimbal, "pitch_limits") else (0, 4095)
            targets = []
            for t in (cur.pitch + self._pitch_sweep_ticks, cur.pitch - self._pitch_sweep_ticks):
                t = int(max(lo, min(hi, t)))
                if abs(t - cur.pitch) >= 20:
                    targets.append(t)
            if not targets:
                return None
            self._sweep_plan = targets
            self._sweeping = True
            self._sweep_step_at = now
            return self._sweep_plan.pop(0)
        if self._fast_pose().moving:
            self._sweep_step_at = now  # hold timer starts once the gimbal has stopped
            return "wait"
        if (now - self._sweep_step_at) < self._pitch_sweep_hold_sec:
            return "wait"
        if self._sweep_plan:
            self._sweep_step_at = now
            return self._sweep_plan.pop(0)
        return None  # sweep done: advance (the next spot move resets the plan)

    def _maybe_wake_analyzer(self, now: float) -> None:
        with self._lock:
            if self._latest_frame is None or self._camera_disconnected:
                return
            if self._sweeping:
                if self._patrol_running and self._mode == "patrol":
                    return  # off-pose look-around frames are not inspected
                self._sweeping = False
                self._sweep_plan = None
            if self._mode == "track":
                if (now - self._last_track_at) >= 0.06:
                    self._analysis_wakeup.set()
                return
            if now < self._settle_until:
                return
            due = (now - self._last_inspection_at) >= self._check_interval_sec
        if due and not self._fast_pose().moving:
            self._analysis_wakeup.set()

    def _analysis_loop(self) -> None:
        while not self._stop_event.is_set():
            triggered = self._analysis_wakeup.wait(timeout=0.2)
            if self._stop_event.is_set():
                break
            if not triggered:
                self._maybe_wake_analyzer(time.monotonic())
                continue
            self._analysis_wakeup.clear()
            try:
                with self._lock:
                    mode = self._mode
                if mode == "track":
                    self._run_pid_tracking_step()
                else:
                    self._run_inspection_step()
            except Exception as exc:  # pragma: no cover - defensive worker shield
                logger.exception("PatrolEngine analysis step failed: %s", exc)

    # ------------------------------------------------------------------
    # Workshop PID Tracking Mode (Preserved with Freewheel Interlock)
    # ------------------------------------------------------------------

    def _slew_pid_to_target(
        self, target: Detection, width: int, height: int, dt: float
    ) -> None:
        nx1, ny1, nx2, ny2 = target.bbox
        cx, cy = ((nx1 + nx2) * 0.5) * width, ((ny1 + ny2) * 0.5) * height
        dy, dp = self.pid.compute(cx, cy, width, height, dt=dt)
        # Near the centre the PID asks for ~5-tick steps (70 px x Kp 0.22 x smoothing
        # 0.3), which the STS3215 swallows inside its own position tolerance: on the
        # Pi the target stalled 70 px off-centre. Outside the deadzone, step at least
        # TRACK_MIN_STEP ticks so the servo really moves.
        deadzone = float(getattr(getattr(self.pid, "config", None), "deadzone", 30))
        if abs(cx - width / 2.0) > deadzone and 0 < abs(dy) < TRACK_MIN_STEP:
            dy = TRACK_MIN_STEP if dy > 0 else -TRACK_MIN_STEP
        if abs(cy - height / 2.0) > deadzone and 0 < abs(dp) < TRACK_MIN_STEP:
            dp = TRACK_MIN_STEP if dp > 0 else -TRACK_MIN_STEP
        if dy == 0 and dp == 0:
            return
        with self._motion_lock:
            if self._is_torque_enabled():
                pose = self.gimbal.jog(delta_yaw=int(dy), delta_pitch=int(dp), speed=RUN_SPEED, acc=RUN_ACC)
                self._note_pose(pose)
                self._sync_camera_pose(pose.yaw, pose.pitch)

    def _run_pid_tracking_step(self) -> None:
        """Official HKU GEA workshop PID tracking (`NO HELMET` / `flammable` / `person`)."""
        now = time.monotonic()
        with self._lock:
            if self._mode != "track" or self._latest_frame is None:
                return
            # Reuse the live detection thread's (smoothed) boxes instead of running a
            # second inference in parallel: on a Pi 5 two concurrent ~95 ms runs
            # halved both rates. Act once per new live result so the PID never
            # integrates the same error twice.
            live_dets, _, _ = self._live_snapshot_locked()
            live_seq = self._live_seq
            if live_dets is not None and live_seq == self._last_track_live_seq:
                return
            self._last_track_live_seq = live_seq
            frame = self._latest_frame.copy()
            prev_track_at, self._last_track_at = self._last_track_at, now
            detect_conf = self._ebike_conf
            spot = self._find_preset_locked(self._active_spot_id)
            zone = _effective_zone(spot)

        t0 = time.perf_counter()
        h, w = frame.shape[:2]
        dt = _clamp_float(now - prev_track_at, 0.02, 0.25) if prev_track_at > 0 else 0.06
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if (cv2 is not None and frame.ndim == 3) else frame
        try:
            quality = self.analyzer.check_quality(gray)
        except Exception:
            quality = QualityReport(True, 128.0, 100.0, True, 1.0, None)
        if live_dets is not None:
            raw_dets = list(live_dets)
        else:
            try:
                raw_dets = list(self.detector.detect(frame, conf=detect_conf))
            except Exception as exc:
                logger.debug("Track-mode detector error: %s", exc)
                raw_dets = []

        px1, py1, px2, py2 = bbox_to_pixels(zone, w, h)
        norm_dets: list[Detection] = []
        for det in self._normalize_detections(raw_dets, w, h):
            bx1, by1, bx2, by2 = bbox_to_pixels(det.bbox, w, h)
            inter = max(0, min(bx2, px2) - max(bx1, px1)) * max(0, min(by2, py2) - max(by1, py1))
            area = max(1, (bx2 - bx1) * (by2 - by1))
            norm_dets.append(replace(det, in_zone=(inter / area) >= 0.10))

        helmet_dets = [d for d in norm_dets if _is_no_helmet_detection(d) or _is_helmet_detection(d)]
        eff_state, eff_priority, primary_label, local_alert = "CLEAR", "NONE", "PID Scanning", False

        if not self._is_torque_enabled():
            self.pid.reset()
            primary_label = "PID Paused (Freewheel)"
            if any(_is_no_helmet_detection(d) for d in helmet_dets):
                eff_state, eff_priority = "BLOCKED", "P2_OBSTACLE"
            elif any(d.category in ("flammable", "ebike") for d in norm_dets):
                eff_state, eff_priority, local_alert = "BLOCKED", "P1_FLAMMABLE", True
        elif helmet_dets:
            violators = [d for d in helmet_dets if _is_no_helmet_detection(d)]
            if violators:
                target = max(violators, key=lambda d: max(0.0, d.bbox[2] - d.bbox[0]) * max(0.0, d.bbox[3] - d.bbox[1]))
                self._slew_pid_to_target(target, w, h, dt)
                eff_state, eff_priority, primary_label = "BLOCKED", "P2_OBSTACLE", "PID Lock: NO HELMET"
            else:
                self.pid.reset()
                primary_label = "All Safe: HELMET DETECTED"
        else:
            trackable = [d for d in norm_dets if d.category in ("flammable", "ebike", "person")]
            # Stay on the box that overlaps the previous target; only switch when it
            # is gone (highest confidence wins then). Picking the top score every
            # frame made the gimbal swing between two similar objects.
            prev = self._track_target_bbox
            sticky = [d for d in trackable if prev is not None and _box_iou(d.bbox, prev) >= 0.2]
            pool = sticky or trackable
            target = max(pool, key=lambda d: d.confidence) if pool else None
            self._track_target_bbox = target.bbox if target is not None else None
            if target is not None:
                self._slew_pid_to_target(target, w, h, dt)
                primary_label = f"PID Lock: {target.label}"
                if target.category in ("flammable", "ebike"):
                    eff_state, eff_priority, local_alert = "BLOCKED", "P1_FLAMMABLE", True
            else:
                self.pid.reset()

        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        track_res = AnalysisResult(eff_state, eff_priority, primary_label, 0.0, quality, norm_dets, None, frame, latency_ms)
        with self._lock:
            if self._mode != "track":
                return
            changed = (
                eff_state != self._state
                or primary_label != self._primary_label
                or len(norm_dets) != len(self._detections)
            )
            self._state, self._v3_state = eff_state, ("DETECTED" if eff_state == "BLOCKED" else "CLEAR")
            self._priority, self._primary_label = eff_priority, primary_label
            self._occupancy_ratio, self._streak, self._transient_unreadable = 0.0, 0, 0
            self._local_alert_active, self._quality, self._detections = local_alert, quality, norm_dets
            self._latest_result, self._latency_ms = track_res, latency_ms
            self._updated_at = _utc_now_iso()
            self._analysis_seq += 1
        if changed:
            self._notify_listeners()

    # ------------------------------------------------------------------
    # V3 Inspection Pipeline (5 Decomposed Single-Responsibility Steps)
    # ------------------------------------------------------------------

    def _run_inspection_step(self, *, force_new_round: bool = False) -> None:
        """Orchestrate one §5.2–5.7 inspection pass via 5 focused stages."""
        with self._inspection_lock:
            acq = self._acquire_frame_and_settle_guard(force_new_round=force_new_round)
            if acq is None:
                return
            frame, preset, presets, enable_align, detect_conf, rec_mode, stable, t0 = acq

            res = self._resolve_spot_and_quality_gate(
                frame, preset, presets, rec_mode, stable, t0, force_new_round
            )
            if res is None:
                return
            matched, ref_bgr, ref_poly, live_poly, h_ref_to_live, zone, spot_match = res

            scored = self._run_detection_and_scoring(
                frame, matched, ref_bgr, ref_poly, live_poly, h_ref_to_live, zone, enable_align, detect_conf, spot_match, force_new_round
            )
            if scored is None:
                return
            eff_result, tracked, v3_state, changed = scored

            should_publish = self._apply_queues_and_scheduling(
                matched, frame, zone, eff_result, tracked, v3_state, spot_match, changed, force_new_round
            )
            self._render_and_publish_state(
                frame=frame, eff_result=eff_result, zone_tuple=zone, spot_name=f"{matched.id} {matched.name}", should_publish=should_publish
            )

    def _acquire_frame_and_settle_guard(
        self, *, force_new_round: bool
    ) -> tuple[np.ndarray, PresetSpot, list[PresetSpot], bool, float, str, bool, float] | None:
        """Stage 1: enforce pan/settle & `FrameStabilityGate`, grab latest frame."""
        if not force_new_round and self._fast_pose().moving:
            return None
        frame_stable = bool(self.stability_gate.is_stable) or bool(force_new_round)
        if not frame_stable:
            with self._lock:
                was_stable = bool(self._spot_match.get("stable", True))
                self._spot_match["stable"] = False
                if was_stable:
                    self._updated_at = _utc_now_iso()
            if was_stable:
                self._notify_listeners()
            return None

        now = time.monotonic()
        with self._lock:
            if self._camera_disconnected:
                return None
            if (self._mode == "track" and not force_new_round) or (
                not force_new_round and (now < self._settle_until or self._latest_frame is None)
            ):
                return None
            frame = self._latest_frame.copy() if self._latest_frame is not None else None
            spot_id, presets = self._active_spot_id, list(self._presets_cache)
            preset = self._find_preset_locked(spot_id)
            enable_align, detect_conf, rec_mode = self._enable_align, self._ebike_conf, self._recognition_mode
            needs_refresh = spot_id in self._pending_ref_refresh
            self._last_inspection_at = now

        if frame is None:
            ok, fresh = self._read_camera_frame()
            if not ok or fresh is None:
                return None
            frame = fresh
            with self._lock:
                self._latest_frame, self._frame_seq = frame, self._frame_seq + 1
        if preset is None:
            return None
        if needs_refresh:
            try:
                self.capture_reference(spot_id, force=True, reason="zone changed")
                return None
            except Exception as exc:
                logger.warning("Deferred reference refresh failed for %s: %s", spot_id, exc)
        return frame, preset, presets, enable_align, detect_conf, rec_mode, frame_stable, time.perf_counter()

    def _build_spot_refs(self, presets: list[PresetSpot]) -> dict[str, SpotRef]:
        refs: dict[str, SpotRef] = {}
        for p in presets:
            ref_img = self._get_or_load_reference(p)
            if ref_img is None and self.camera.is_simulated:
                ref_img = self._capture_clean_sim_reference(p)
            if ref_img is not None:
                refs[p.id] = SpotRef(
                    p.id, ref_img, [(float(pt[0]), float(pt[1])) for pt in p.polygon], int(p.aruco_id)
                )
        return refs

    def _resolve_spot_and_quality_gate(
        self,
        frame: np.ndarray,
        preset: PresetSpot,
        presets: list[PresetSpot],
        rec_mode: str,
        frame_stable: bool,
        t0: float,
        force_new_round: bool,
    ) -> tuple[
        PresetSpot,
        np.ndarray | None,
        list[tuple[float, float]],
        list[tuple[float, float]],
        np.ndarray | None,
        tuple[float, float, float, float],
        dict[str, Any],
    ] | None:
        """Stage 2: optical quality gate (`UNREADABLE`), ref check (`NO_REF`), ArUco/ORB spot match."""
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if (cv2 is not None and frame.ndim == 3) else frame
        quality = self.analyzer.check_quality(gray)
        empty = {"method": "none", "match_count": 0, "runner_up_count": 0, "recognized_spot_id": None, "stable": frame_stable}
        elapsed = lambda: round((time.perf_counter() - t0) * 1000.0, 2)
        if not quality.ok:
            label = "Too Dark" if quality.reason == "too_dark" else "Too Blurry"
            raw = AnalysisResult("UNREADABLE", "P3_REVIEW", label, 0.0, quality, [], None, frame, elapsed())
            self._commit_non_hazard_state(preset, frame, raw, "UNREADABLE", empty, force_new_round)
            return None

        full_frame = [(float(x), float(y)) for x, y in FULL_FRAME_POLYGON]
        spot_refs = self._build_spot_refs(presets)
        match_res: SpotMatchResult | None = None
        if spot_refs:
            match_res = self.spot_matcher.match(frame, spot_refs, mode=rec_mode)
            if self.camera.is_simulated and self._safe_get_sim_scenario() == "unknown_spot" and match_res.ok:
                match_res = SpotMatchResult(False, None, "none", 0, 0, None, None, "UNKNOWN_SPOT")

        if match_res is None or not match_res.ok or match_res.spot_id is None:
            # No reference image (or it no longer matches): on the real gimbal, the
            # servo pose says which spot the camera is aimed at. Detection-only
            # scoring, no baseline diff (that needs a reference).
            pose_spot = self._spot_from_pose(presets)
            if pose_spot is not None:
                info = {
                    "method": "pose",
                    "match_count": 0,
                    "runner_up_count": 0,
                    "recognized_spot_id": pose_spot.id,
                    "stable": frame_stable,
                }
                return pose_spot, None, full_frame, full_frame, None, _effective_zone(pose_spot), info

        if match_res is None:
            raw = AnalysisResult("NO_REF", "NONE", "No Reference", 0.0, quality, [], None, frame, elapsed())
            self._commit_non_hazard_state(preset, frame, raw, "NO_REF", empty, force_new_round)
            return None

        info = {
            "method": match_res.method,
            "match_count": int(match_res.match_count),
            "runner_up_count": int(match_res.runner_up_count),
            "recognized_spot_id": match_res.spot_id,
            "stable": frame_stable,
        }
        if not match_res.ok or match_res.spot_id is None:
            v3_fail = "MISALIGNED" if match_res.state == "MISALIGNED" else "UNKNOWN_SPOT"
            q_fail = replace(quality, alignment_ok=False, alignment_score=0.0, reason=v3_fail.lower())
            lbl = "Camera Misaligned" if v3_fail == "MISALIGNED" else "Unknown Spot"
            raw = AnalysisResult("MISALIGNED", "P3_REVIEW", lbl, 0.0, q_fail, [], None, None, elapsed())
            self._commit_non_hazard_state(preset, frame, raw, v3_fail, info, force_new_round)
            return None

        matched = next((p for p in presets if p.id == match_res.spot_id), preset)
        info["recognized_spot_id"] = matched.id
        # Full-frame inspection: occupancy is measured against the whole picture
        # (reference space when aligned, live frame otherwise).
        zone = _effective_zone(matched)
        return matched, spot_refs[matched.id].ref_bgr, full_frame, full_frame, match_res.homography, zone, info

    def _spot_from_pose(self, presets: list[PresetSpot]) -> PresetSpot | None:
        """Preset the real, connected gimbal is resting at (None in simulation)."""
        pose = self._fast_pose()
        if pose.simulated or not pose.connected or pose.moving:
            return None
        pitch_tol = POSE_MATCH_PITCH_TOL + self._pitch_sweep_ticks
        best: tuple[int, PresetSpot] | None = None
        for p in presets:
            dyaw = abs(int(pose.yaw) - int(p.yaw))
            dpitch = abs(int(pose.pitch) - int(p.pitch))
            if dyaw <= POSE_MATCH_YAW_TOL and dpitch <= pitch_tol and (best is None or dyaw < best[0]):
                best = (dyaw, p)
        return best[1] if best else None

    def _apply_suppressed_boxes(
        self, spot_id: str, raw_dets: list[Detection], diff_mask: np.ndarray | None, w: int, h: int
    ) -> tuple[list[Detection], np.ndarray | None]:
        with self._lock:
            suppressed = list(self._suppressed_boxes.get(spot_id, []))
        dets = [d for d in self._normalize_detections(raw_dets, w, h) if not any(_box_iou(d.bbox, sb) >= 0.5 for sb in suppressed)]
        if not suppressed or diff_mask is None:
            return dets, diff_mask
        eff_diff = diff_mask.copy()
        mh, mw = eff_diff.shape[:2]
        for sb in suppressed:
            x1, y1, x2, y2 = bbox_to_pixels(sb, mw, mh)
            eff_diff[y1:y2, x1:x2] = 0
        return dets, eff_diff

    def _run_detection_and_scoring(
        self,
        frame: np.ndarray,
        matched: PresetSpot,
        ref_bgr: np.ndarray | None,
        ref_polygon: list[tuple[float, float]],
        live_polygon: list[tuple[float, float]],
        h_ref_to_live: np.ndarray | None,
        zone: tuple[float, float, float, float],
        enable_align: bool,
        detect_conf: float,
        spot_match: dict[str, Any],
        force_new_round: bool,
    ) -> tuple[AnalysisResult, list[TrackedHazard], str, bool] | None:
        """Stage 3: joint warp + baseline diff + YOLO + coordinate-consistent §5.3 scoring."""
        kwargs: dict[str, Any] = {"enable_align": enable_align}
        if self._analyze_accepts_conf:
            kwargs["conf"] = detect_conf
        raw = self.analyzer.analyze(ref_bgr, frame, zone, self.detector, **kwargs)
        if ref_bgr is None and raw.state == "NO_REF":
            # Spot recognised by gimbal pose: detections only (no baseline diff).
            raw = replace(raw, state="CLEAR", primary_label="Clear")
        if raw.state in ("UNREADABLE", "MISALIGNED", "NO_REF"):
            self._commit_non_hazard_state(matched, frame, raw, raw.state, spot_match, force_new_round)
            return None

        aligned_to_ref = bool(enable_align and raw.quality.alignment_ok)
        scoring_polygon = ref_polygon if aligned_to_ref else live_polygon
        h, w = frame.shape[:2]
        dets, eff_diff = self._apply_suppressed_boxes(matched.id, raw.detections, raw.diff_mask, w, h)
        if not force_new_round and self._fast_pose().moving:
            return None

        now_iso = _utc_now_iso()
        with self._lock:
            if not force_new_round and (self._mode == "track" or time.monotonic() < self._settle_until):
                return None
            switched = self._last_recognized_spot_id not in (None, matched.id)
            self._last_recognized_spot_id = matched.id
            if switched and not self._patrol_running:
                self._active_spot_id = matched.id
            revisit = switched or (matched.id in self._spot_needs_round_increment)
            self._spot_needs_round_increment.discard(matched.id)
            mono = time.monotonic()
            last_counted = self._last_round_counted_at.get(matched.id)
            interval_ok = last_counted is None or (mono - last_counted) >= self._round_min_interval_sec
            # Manual "advance round" (force_new_round) bypasses the interval; patrol
            # revisits only count when enough real time has passed since the last count.
            inc_round = bool(force_new_round or (revisit and interval_ok) or last_counted is None)
            if inc_round:
                self._last_round_counted_at[matched.id] = mono

        # Call CrossRoundTracker outside self._lock (serialized by self._inspection_lock)
        tracked = self.tracker.update_spot(
            matched.id,
            matched.name,
            matched.location_coeff,
            dets,
            eff_diff,
            scoring_polygon,
            now_iso=now_iso,
            advance_round=inc_round,
            obstruction_min_pct=obstruction_threshold_pct(matched.location_coeff, self._obstruction_min_pct),
            unknown_min_streak=1 if force_new_round else self._unknown_min_streak,
        )
        self._note_items_seen(matched, tracked)

        with self._lock:
            if tracked:
                top = tracked[0]
                v3_state = "DETECTED" if any(hz.category != "unknown" for hz in tracked) else "UNKNOWN_OBJ"
                eff_state, eff_prio, label = "BLOCKED", ("P1_FLAMMABLE" if top.category == "flammable" else "P2_OBSTACLE"), top.label
                occ, self._streak = _clamp_float(top.occupancy_pct / 100.0, 0.0, 1.0), max(self._streak + 1, top.rounds_present)
            else:
                v3_state, eff_state, eff_prio, label = "CLEAR", "CLEAR", "NONE", "Clear"
                occ, self._streak = _clamp_float(float(raw.occupancy_ratio), 0.0, 1.0), 0
            self._transient_unreadable = 0

            changed = eff_state != self._state or v3_state != self._v3_state or label != self._primary_label
            eff_res = replace(raw, state=eff_state, priority=eff_prio, primary_label=label, occupancy_ratio=round(occ, 4), detections=dets)
            self._v3_state, self._state, self._priority, self._primary_label = v3_state, eff_state, eff_prio, label
            self._occupancy_ratio, self._quality, self._detections, self._latest_result = round(occ, 4), raw.quality, dets, eff_res
            self._spot_match, self._latency_ms, self._updated_at = spot_match, round(max(0.0, float(raw.latency_ms)), 2), now_iso
            self._last_ref_to_live_H = (h_ref_to_live.copy() if (aligned_to_ref and h_ref_to_live is not None) else None)
            self._analysis_seq += 1
        return eff_res, tracked, v3_state, changed

    def _update_redump_state(self, matched: PresetSpot, now_occupied: bool) -> tuple[bool, int]:
        """Track `occupied -> clear -> occupied` repeat-dumping transitions with grace protection."""
        now_mono = time.monotonic()
        with self._lock:
            was_occ = self._spot_currently_occupied.get(matched.id, False)
            grace_until = self._spot_cleared_grace_until.get(matched.id, 0.0)
            redump_inc, new_redump, new_repeat = False, matched.redump_count, matched.repeat_dumping
            # On a real camera one missed detection must not count as "cleared":
            # the spot has to look clear on several checks spanning a minute.
            # (Simulator scenes switch instantly, so one clear frame is enough there.)
            real = not self.camera.is_simulated
            min_checks = REDUMP_CLEAR_MIN_CHECKS if real else 1
            min_sec = REDUMP_CLEAR_MIN_SEC if real else 0.0
            if not now_occupied:
                # Genuine observed CLEAR frame cancels any post-mark_cleared grace window
                self._spot_cleared_grace_until[matched.id] = 0.0
                if was_occ:
                    self._spot_currently_occupied[matched.id] = False
                    self._spot_clear_since[matched.id] = (now_mono, 0)
                since = self._spot_clear_since.get(matched.id)
                if since is not None:
                    started, checks = since[0], since[1] + 1
                    self._spot_clear_since[matched.id] = (started, checks)
                    if checks >= min_checks and (now_mono - started) >= min_sec:
                        self._spot_cleared_after_occupied[matched.id] = True
                        self._spot_clear_since.pop(matched.id, None)
            elif now_occupied:
                # Occupied again before the clear was confirmed: same pile, no redump.
                self._spot_clear_since.pop(matched.id, None)
            if not was_occ and now_occupied:
                self._spot_currently_occupied[matched.id] = True
                if now_mono < grace_until:
                    # Item still physically in frame right after mark_cleared -> do not misfire redump
                    self._spot_cleared_after_occupied[matched.id] = False
                elif self._spot_cleared_after_occupied.get(matched.id, False):
                    self._spot_cleared_after_occupied[matched.id] = False
                    new_redump = matched.redump_count + 1
                    new_repeat, redump_inc = (new_redump >= self._repeat_threshold), True
        if redump_inc:
            self.storage.update_preset_redump(matched.id, new_redump, new_repeat)
        return redump_inc, new_redump

    def _store_cleanup_snapshot(self, object_id: str, snap_url: str | None, active_ids: set[str]) -> None:
        with self._lock:
            self._cleanup_snapshots[object_id] = snap_url
            if len(self._cleanup_snapshots) > 256:
                stale = [oid for oid in self._cleanup_snapshots if oid not in active_ids]
                for oid in stale[: len(self._cleanup_snapshots) - 256]:
                    self._cleanup_snapshots.pop(oid, None)

    def _apply_queues_and_scheduling(
        self,
        matched: PresetSpot,
        frame: np.ndarray,
        zone: tuple[float, float, float, float],
        eff_result: AnalysisResult,
        tracked: list[TrackedHazard],
        v3_state: str,
        spot_match: dict[str, Any],
        changed: bool,
        force_new_round: bool,
    ) -> bool:
        """Stage 4: repeat-dumping counter, snapshots, cleanup_queue/schedule sync & §5.7 CSV."""
        redump_inc, new_redump = self._update_redump_state(matched, len(tracked) > 0)
        is_sim = bool(self.camera.is_simulated)
        hud_img: np.ndarray | None = None
        all_hazards = self.tracker.get_all_hazards()
        active_ids = {h.object_id for h in all_hazards}
        for hz in tracked:
            with self._lock:
                has_snap = hz.object_id in self._cleanup_snapshots
            if not has_snap:
                if hud_img is None:
                    hud_img = self._render_frame(
                        frame, eff_result, zone, mode="hud", spot_name=matched.name, use_warped=True
                    )
                _, snap_url = self.storage.save_alert_snapshot(matched.id, hud_img)
                self._store_cleanup_snapshot(hz.object_id, snap_url, active_ids)
                # New item: attach the last photo of a person at this spot, if any.
                placer_url = self._placer_snapshot(matched.id)
                with self._lock:
                    self._cleanup_person_snaps[hz.object_id] = placer_url
                    if len(self._cleanup_person_snaps) > 256:
                        for oid in [o for o in self._cleanup_person_snaps if o not in active_ids][:64]:
                            self._cleanup_person_snaps.pop(oid, None)

        with self._lock:
            prev_sound = self._sound_alert_active
            prev_sig = [(c.id, c.rounds_present, c.hazard_score, c.review_status) for c in self._cleanup_queue]
            self._refresh_storage_caches_locked()
            self._rebuild_patrol_schedule_locked(reset_cursor=redump_inc)
            self._rebuild_cleanup_queue_locked(all_hazards, is_simulated=is_sim)
            queue_items, eff_streak = list(self._cleanup_queue), self._streak
            delta_q = (
                self._sound_alert_active != prev_sound
                or [(c.id, c.rounds_present, c.hazard_score, c.review_status) for c in queue_items] != prev_sig
            )

        for item in queue_items:
            if item.spot_id == matched.id:
                self.storage.upsert_cleanup_item(item, active=True)
        if hud_img is None and eff_result.state == "BLOCKED":
            hud_img = self._render_frame(
                frame, eff_result, zone, mode="hud", spot_name=matched.name, use_warped=True
            )

        created_inc = self.storage.record_inspection(
            spot_id=matched.id, spot_name=matched.name, state=eff_result.state, priority=eff_result.priority,
            label=eff_result.primary_label, occupancy_ratio=eff_result.occupancy_ratio, streak=eff_streak,
            frame_bgr=hud_img, is_simulated=is_sim, write_csv=False,
        )
        top = tracked[0] if tracked else None
        with self._lock:
            top_snap = self._cleanup_snapshots.get(top.object_id) if top is not None else None
        self.storage.record_v3_event(
            spot_id=matched.id, match_method=spot_match["method"], match_count=int(spot_match["match_count"]),
            state=v3_state, object_id=(top.object_id if top else ""), category=(top.category if top else ""),
            confidence=(top.confidence if top else 0.0), occupancy_pct=(top.occupancy_pct if top else 0.0),
            rounds_present=(top.rounds_present if top else 0), hazard_score=(top.hazard_score if top else 0.0),
            sound_alert=(top.sound_alert if top else False), redump_count=new_redump,
            snapshot=(top_snap.rsplit("/", 1)[-1] if top_snap else ""), force=(force_new_round or redump_inc),
        )
        with self._lock:
            self._refresh_storage_caches_locked()
        return bool(changed or redump_inc or delta_q or created_inc is not None or force_new_round)

    def _render_and_publish_state(
        self,
        *,
        frame: np.ndarray,
        eff_result: AnalysisResult,
        zone_tuple: tuple[float, float, float, float],
        spot_name: str,
        should_publish: bool,
    ) -> None:
        """Stage 5: refresh HUD JPEG cache (`show_banner=False`) and publish telemetry."""
        if cv2 is not None:
            with self._lock:
                cache_key = (self._frame_seq, self._analysis_seq, self._active_spot_id, self._mode)
            rendered = self._render_frame(frame, eff_result, zone_tuple, mode="hud", spot_name=spot_name)
            ok, encoded = cv2.imencode(".jpg", rendered, [int(cv2.IMWRITE_JPEG_QUALITY), self._jpeg_quality])
            if ok:
                with self._lock:
                    self._jpeg_cache["hud"] = (cache_key, encoded.tobytes())
        if should_publish:
            self._notify_listeners()

    def _commit_non_hazard_state(
        self,
        spot: PresetSpot,
        frame: np.ndarray,
        raw_result: AnalysisResult,
        v3_state: str,
        spot_match: dict[str, Any],
        force_new_round: bool = False,
    ) -> None:
        """Commit `UNREADABLE`, `UNKNOWN_SPOT`, `MISALIGNED`, or `NO_REF` safely."""
        if not force_new_round and self._fast_pose().moving:
            return
        should_log = True
        with self._lock:
            prev_state, prev_v3 = self._state, self._v3_state
            if v3_state == "UNREADABLE":
                self._transient_unreadable += 1
                if self._transient_unreadable == 1 and self._streak > 0:
                    should_log = False
                elif self._transient_unreadable >= 2:
                    self._streak = 0
            else:
                self._streak = 0
                self._transient_unreadable = 0

            self._v3_state, self._state, self._priority = v3_state, raw_result.state, raw_result.priority
            self._primary_label, self._occupancy_ratio = raw_result.primary_label, 0.0
            self._quality, self._detections, self._latest_result = raw_result.quality, [], raw_result
            self._spot_match = spot_match
            self._last_ref_to_live_H = None
            self._latency_ms = round(max(0.0, float(raw_result.latency_ms)), 2)
            self._updated_at = _utc_now_iso()
            self._analysis_seq += 1

        if should_log and v3_state in ("UNREADABLE", "MISALIGNED", "UNKNOWN_SPOT"):
            zone_tuple = _effective_zone(spot)
            snap_frame = self._render_frame(frame, raw_result, zone_tuple, mode="hud", spot_name=spot.name)
            inc = self.storage.record_inspection(
                spot_id=spot.id,
                spot_name=spot.name,
                state=raw_result.state,
                priority=raw_result.priority,
                label=raw_result.primary_label,
                occupancy_ratio=0.0,
                streak=0,
                frame_bgr=snap_frame,
                is_simulated=bool(self.camera.is_simulated),
                write_csv=False,
            )
            snap_name = inc.snapshot_url.rsplit("/", 1)[-1] if (inc is not None and inc.snapshot_url) else ""
            self.storage.record_v3_event(
                spot_id=spot.id if v3_state != "UNKNOWN_SPOT" else "UNKNOWN",
                match_method=spot_match["method"],
                match_count=int(spot_match["match_count"]),
                state=v3_state,
                redump_count=spot.redump_count,
                snapshot=snap_name,
            )
            with self._lock:
                self._refresh_storage_caches_locked()

        if raw_result.state != prev_state or v3_state != prev_v3 or force_new_round:
            self._notify_listeners()

    def _rebuild_cleanup_queue_locked(
        self, hazards: list[TrackedHazard], *, is_simulated: bool
    ) -> None:
        presets_by_id = {p.id: p for p in self._presets_cache}
        items: list[CleanupItem] = []
        for idx, hz in enumerate(hazards, start=1):
            spot = presets_by_id.get(hz.spot_id)
            flags: list[str] = []
            if spot is not None and spot.repeat_dumping:
                flags.append("repeat_dumping")
            if hz.needs_human:
                flags.append("needs_human")
            if getattr(hz, "obstruction", False):
                flags.append("exit_obstruction")
            if is_simulated:
                flags.append("simulated")
            items.append(
                CleanupItem(
                    id=hz.object_id,
                    rank=idx,
                    hazard_score=hz.hazard_score,
                    spot_id=hz.spot_id,
                    spot_name=hz.spot_name,
                    category=hz.category,
                    label=hz.label,
                    confidence=hz.confidence,
                    occupancy_pct=hz.occupancy_pct,
                    flammable_coeff=hz.flammable_coeff,
                    location_coeff=hz.location_coeff,
                    rounds_present=hz.rounds_present,
                    round_coeff=hz.round_coeff,
                    first_seen=hz.first_seen,
                    flags=flags,
                    sound_alert=hz.sound_alert,
                    review_status=self._cleanup_review_status.get(hz.object_id, "pending"),
                    snapshot_url=self._cleanup_snapshots.get(hz.object_id),
                    person_snapshot_url=self._cleanup_person_snaps.get(hz.object_id),
                    is_simulated=is_simulated,
                )
            )
        self._cleanup_queue = items
        self._sound_alert_active = any(item.sound_alert for item in items)
        self._local_alert_active = self._sound_alert_active

    # ------------------------------------------------------------------
    # Public Read APIs
    # ------------------------------------------------------------------

    def get_snapshot_state(self) -> dict[str, Any]:
        """Return the exact `SentinelState` JSON dictionary (V2 + V3 fields)."""
        # Cached pose: a direct STS3215 read costs ~62 ms of GIL-holding serial I/O on
        # every /api/status and WebSocket push. Health/voltage fields come from the
        # driver's own cache, refreshed by the pose-poll thread.
        pose = self._fast_pose()
        sim_scenario = self._safe_get_sim_scenario()
        pid_cfg = self._serialize_pid_config()
        cam_fps = self._safe_get_fps()
        detector_info = detector_status(self.detector)
        # "live_hardware" only when gimbal, camera AND detector are all real.
        all_real = (
            not pose.simulated
            and not self.camera.is_simulated
            and not bool(detector_info.get("simulated", True))
        )
        connection = "live_hardware" if all_real else "backend_sim"
        gimbal_reason = self.gimbal_unavailable_reason()

        with self._lock:
            # Each item gains persistence (transient / lingering / long-term), its
            # danger level, handling deadline and overdue flag.
            queue = [self._with_location_locked(annotate_danger(item.to_dict())) for item in self._cleanup_queue]
            overdue_alert = any(it["overdue"] and it["danger_level"] >= 3 for it in queue)
            return {
                "connection": connection,
                "gimbal_unavailable": gimbal_reason,
                "detector": detector_info,
                "mode": self._mode,
                "patrol_running": bool(self._patrol_running),
                "active_spot_id": self._active_spot_id,
                "state": self._state,
                "priority": self._priority,
                "primary_label": self._primary_label,
                "occupancy_ratio": round(_clamp_float(self._occupancy_ratio, 0.0, 1.0), 4),
                "streak": max(0, int(self._streak)),
                "fps": round(max(0.0, float(cam_fps)), 1),
                "camera_exposure": (getattr(self.camera, "exposure", None).status() if getattr(self.camera, "exposure", None) is not None else None),
                "latency_ms": round(max(0.0, float(self._latency_ms)), 2),
                "live_detection": self._live_status_locked(),
                "area_scan": self._scan_status_locked(),
                "recheck": self._recheck_status_locked(),
                "notifications": self.notifier.recent(20),
                "local_alert_active": bool(self._local_alert_active),
                "sim_scenario": sim_scenario,
                "gimbal": self._serialize_pose(pose),
                "quality": self._serialize_quality(self._quality),
                "detections": [d.to_dict() for d in self._detections],
                "presets": [p.to_dict() for p in self._presets_cache],
                "incidents": [inc.to_dict() for inc in self._incidents_cache],
                "weekly_hotspots": [w.to_dict() for w in self._weekly_cache],
                "pid": pid_cfg,
                "thresholds": self._serialize_thresholds_locked(),
                "negative_bank_count": max(0, int(self._negative_bank_count)),
                "updated_at": self._updated_at,
                "v3_state": self._v3_state,
                "patrol_round": int(self._patrol_round),
                "next_spot_id": self._next_spot_id,
                "patrol_schedule": list(self._patrol_schedule),
                "repeat_threshold": int(self._repeat_threshold),
                "recognition_mode": self._recognition_mode,
                "spot_match": dict(self._spot_match),
                # Overdue Ⅱ/Ⅰ items ring again until someone handles them.
                "sound_alert_active": bool(self._sound_alert_active) or overdue_alert,
                "cleanup_queue": queue,
                # Overall danger level (危险等级) from the open cleanup items.
                "danger_level": summarize_danger(queue),
            }

    def get_jpeg_frame(self, overlay: str = "hud") -> bytes | None:
        """Return a thread-safe cached JPEG frame for `'hud'`, `'diff'`, or `'raw'`."""
        mode = overlay.strip().lower() if isinstance(overlay, str) else "hud"
        if mode not in VALID_OVERLAYS:
            mode = "hud"

        with self._lock:
            disconnected = self._camera_disconnected
            frame, result = self._latest_frame, self._latest_result
            spot_id = self._active_spot_id
            preset = self._find_preset_locked(spot_id)
            live_dets, _, _ = self._live_snapshot_locked()
            cache_key = (self._frame_seq, self._analysis_seq, spot_id, self._mode, self._live_seq)
            cached = self._jpeg_cache.get(mode)
            if cached is not None and cached[0] == cache_key:
                return cached[1]

        if disconnected:
            if cv2 is None:  # pragma: no cover
                return None
            ok, encoded = cv2.imencode(
                ".jpg", self._get_disconnected_frame(), [int(cv2.IMWRITE_JPEG_QUALITY), self._jpeg_quality]
            )
            if not ok:
                return None
            jpeg_bytes = encoded.tobytes()
            with self._lock:
                self._jpeg_cache[mode] = (cache_key, jpeg_bytes)
            return jpeg_bytes

        if frame is None:
            ok, fresh = self._read_camera_frame()
            if not ok or fresh is None:
                if not self.camera.is_simulated and cv2 is not None:
                    enc_ok, encoded = cv2.imencode(
                        ".jpg", self._get_disconnected_frame(), [int(cv2.IMWRITE_JPEG_QUALITY), self._jpeg_quality]
                    )
                    if enc_ok:
                        return encoded.tobytes()
                return None
            frame = fresh
            with self._lock:
                self._latest_frame = frame
                self._frame_seq += 1
                cache_key = (self._frame_seq, self._analysis_seq, spot_id, self._mode, self._live_seq)

        zone = _effective_zone(preset)
        spot_name = f"{preset.id} {preset.name}" if preset is not None else spot_id
        rendered = self._render_frame(
            frame, result, (float(zone[0]), float(zone[1]), float(zone[2]), float(zone[3])), mode=mode,
            spot_name=spot_name, live_dets=live_dets,
        )
        if cv2 is None:  # pragma: no cover
            return None
        ok, encoded = cv2.imencode(".jpg", rendered, [int(cv2.IMWRITE_JPEG_QUALITY), self._jpeg_quality])
        if not ok:
            return None
        jpeg_bytes = encoded.tobytes()
        with self._lock:
            self._jpeg_cache[mode] = (cache_key, jpeg_bytes)
        return jpeg_bytes

    def get_incidents(self, limit: int = 50) -> list[dict[str, Any]]:
        incidents = self.storage.list_incidents(limit=limit)
        with self._lock:
            self._incidents_cache = incidents
        return [inc.to_dict() for inc in incidents]

    def get_weekly_hotspots(self) -> list[dict[str, Any]]:
        weekly = self.storage.get_weekly_hotspots()
        with self._lock:
            self._weekly_cache = weekly
        return [w.to_dict() for w in weekly]

    # ------------------------------------------------------------------
    # Public V3 Patrol, Cleanup Review & Recognition APIs
    # ------------------------------------------------------------------

    def advance_round(self) -> dict[str, Any]:
        """Advance inspection by +1 round on the active spot (serialized by `_inspection_lock`)."""
        with self._inspection_lock:
            ok, fresh = self._read_camera_frame()
            with self._lock:
                if ok and fresh is not None:
                    self._latest_frame = fresh
                    self._frame_seq += 1
                self._patrol_round += 1
                self._settle_until = 0.0
                self._last_inspection_at = 0.0
            self._run_inspection_step(force_new_round=True)
            with self._lock:
                return {
                    "ok": True,
                    "patrol_round": int(self._patrol_round),
                    "active_spot_id": self._active_spot_id,
                    "next_spot_id": self._next_spot_id,
                    "patrol_schedule": list(self._patrol_schedule),
                    "sound_alert_active": bool(self._sound_alert_active),
                    "cleanup_queue": [item.to_dict() for item in self._cleanup_queue],
                }

    def _record_feedback(self, action: str, tracked: Any, frame: Any, item_id: str, spot_id: str) -> None:
        try:
            if getattr(self, "feedback", None) is None:
                from backend.core.feedback_dataset import FeedbackDataset

                self.feedback = FeedbackDataset(self.storage.data_dir)
            with self._lock:
                others = [(d.category, d.bbox) for d in self._live_dets if d.category in ("flammable", "non_flammable")]
            target = (tracked.category, tracked.bbox) if tracked is not None and tracked.category in ("flammable", "non_flammable") else None
            self.feedback.add_review(frame, action, target, others, meta={
                "item": item_id, "spot": spot_id,
                "model": Path(str(getattr(self.detector, "_ebike_model_path", "") or "")).name,
            })
        except Exception as exc:  # noqa: BLE001 - a failed sample never blocks a review
            logger.warning("Could not store the review as a training sample: %s", exc)

    def review_cleanup_item(self, item_id: str, action: str) -> dict[str, Any]:
        """Apply §5.6 4-action review (`confirm_correct`, `mark_wrong`, `new_facility`, `mark_cleared`)."""
        if action not in VALID_CLEANUP_ACTIONS:
            raise ValueError(f"Invalid cleanup action {action!r}. Expected one of {sorted(VALID_CLEANUP_ACTIONS)}.")
        with self._inspection_lock:
            with self._lock:
                target = next((it for it in self._cleanup_queue if it.id == item_id), None)
                if target is None:
                    raise KeyError(f"Cleanup item not found: {item_id}")
                spot_id, label, snap_url = target.spot_id, target.label, target.snapshot_url
                is_active = spot_id == self._active_spot_id
                latest_frame = self._latest_frame.copy() if self._latest_frame is not None else None
            tracked_match = next((h for h in self.tracker.get_spot_hazards(spot_id) if h.object_id == item_id), None)

            ref_refreshed, is_sim = False, bool(self.camera.is_simulated)
            self.storage.set_cleanup_item_review(item_id, action, active=(action == "confirm_correct"))
            # The "learn" step: what the operator decided becomes a labelled training sample.
            if action in ("confirm_correct", "mark_wrong", "new_facility") and is_active and not is_sim:
                self._record_feedback(action, tracked_match, latest_frame, item_id, spot_id)

            if action == "confirm_correct":
                with self._lock:
                    self._cleanup_review_status[item_id] = action
            elif action == "mark_wrong":
                self.storage.archive_negative_sample(
                    item_id=item_id, spot_id=spot_id, label=label, snapshot_url=snap_url, frame_bgr=latest_frame
                )
                self.tracker.remove_object(item_id)
                with self._lock:
                    if tracked_match is not None:
                        self._suppressed_boxes.setdefault(spot_id, []).append(tracked_match.bbox)
                    self._cleanup_review_status.pop(item_id, None)
            elif action == "new_facility":
                self.tracker.clear_spot(spot_id)
                with self._lock:
                    self._cleanup_review_status.pop(item_id, None)
                    self._spot_currently_occupied[spot_id] = self._spot_cleared_after_occupied[spot_id] = False
                    self._spot_cleared_grace_until[spot_id] = 0.0
                    self._suppressed_boxes.pop(spot_id, None)
                ref_refreshed = self._refresh_or_defer_reference(spot_id, is_active)
            elif action == "mark_cleared":
                self.tracker.remove_object(item_id)
                remaining = self.tracker.get_spot_hazards(spot_id)
                grace_deadline = time.monotonic() + self._cleared_grace_sec
                with self._lock:
                    self._cleanup_review_status.pop(item_id, None)
                    if not remaining:
                        self._spot_currently_occupied[spot_id] = False
                        self._spot_cleared_after_occupied[spot_id] = True
                        self._spot_cleared_grace_until[spot_id] = grace_deadline
                        if is_active:
                            self._v3_state = self._state = "CLEAR"
                            self._priority, self._primary_label, self._occupancy_ratio, self._streak = "NONE", "Clear", 0.0, 0
                if not remaining:
                    if is_sim and is_active:
                        self._reset_sim_to_clear()
                    preset = self.storage.get_preset(spot_id)
                    self.storage.record_v3_event(
                        spot_id=spot_id, match_method="manual", match_count=0, state="CLEAR",
                        redump_count=(preset.redump_count if preset else 0), force=True,
                    )

            hazards = self.tracker.get_all_hazards()
            with self._lock:
                self._refresh_storage_caches_locked()
                self._rebuild_cleanup_queue_locked(hazards, is_simulated=is_sim)
                self._updated_at = _utc_now_iso()
                result = {
                    "ok": True, "item_id": item_id, "action": action, "spot_id": spot_id,
                    "negative_bank_count": self._negative_bank_count, "reference_refreshed": ref_refreshed,
                    "sound_alert_active": self._sound_alert_active,
                    "cleanup_queue": [it.to_dict() for it in self._cleanup_queue],
                }
        self._notify_listeners()
        return result

    def set_recognition_mode(self, mode: str) -> dict[str, Any]:
        cleaned = str(mode).strip().lower()
        if cleaned not in VALID_RECOGNITION_MODES:
            raise ValueError(f"Invalid recognition mode {mode!r}. Expected one of {sorted(VALID_RECOGNITION_MODES)}.")
        with self._lock:
            self._recognition_mode = cleaned
            self._last_inspection_at = 0.0
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "recognition_mode": cleaned}

    def set_repeat_threshold(self, threshold: int) -> dict[str, Any]:
        val = int(threshold)
        if not (1 <= val <= 20):
            raise ValueError("repeat_threshold must be between 1 and 20")
        with self._inspection_lock:
            for p in self.storage.list_presets():
                flag = p.redump_count >= val
                if flag != p.repeat_dumping:
                    self.storage.update_preset_redump(p.id, p.redump_count, flag)
            hazards = self.tracker.get_all_hazards()
            with self._lock:
                self._repeat_threshold = val
                self._refresh_storage_caches_locked()
                self._rebuild_patrol_schedule_locked(reset_cursor=True)
                self._rebuild_cleanup_queue_locked(hazards, is_simulated=bool(self.camera.is_simulated))
                self._updated_at = _utc_now_iso()
                next_id, schedule = self._next_spot_id, list(self._patrol_schedule)
        self._notify_listeners()
        return {"ok": True, "repeat_threshold": val, "next_spot_id": next_id, "patrol_schedule": schedule}

    # ------------------------------------------------------------------
    # Public Control APIs (Mode, Presets, Gimbal, Config, Legacy Review)
    # ------------------------------------------------------------------

    def set_mode(self, mode: str) -> dict[str, Any]:
        cleaned = str(mode).strip().lower()
        if cleaned not in VALID_MODES:
            raise ValueError(f"Invalid mode {mode!r}. Expected one of {sorted(VALID_MODES)}.")
        self.pid.reset()
        now = time.monotonic()
        with self._lock:
            self._mode = cleaned
            self._spot_entered_at = now
            self._last_inspection_at = self._last_track_at = 0.0
            self._track_target_bbox = None
            if cleaned == "track":
                self._streak = self._transient_unreadable = 0
                self._local_alert_active = False
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "mode": cleaned}

    def gimbal_unavailable_reason(self) -> str | None:
        """Why motion is refused: a real camera paired with the simulated gimbal.

        Without the servo board the backend falls back to a simulated gimbal. Moving
        it would scan, patrol and recheck directions the real camera never looked
        at (bogus hotspots, items wrongly "removed"), so motion is refused instead.
        A fully simulated rig (demo) still moves.
        """
        pose = self._cached_pose
        sim_gimbal = bool(pose.simulated) if pose is not None else bool(getattr(self.gimbal, "is_simulated", False))
        if sim_gimbal and not self.camera.is_simulated:
            return "Gimbal not connected (servo board missing): motion, patrol, scan and recheck are paused."
        return None

    def _require_gimbal(self) -> None:
        reason = self.gimbal_unavailable_reason()
        if reason:
            raise GimbalUnavailableError(reason)

    def set_patrol_running(self, running: bool) -> dict[str, Any]:
        if running:
            self._require_gimbal()
        self._interrupt_scan("manual" if not running else "patrol")
        flag = bool(running) and self._is_torque_enabled()
        now = time.monotonic()
        with self._lock:
            self._patrol_running = flag
            if flag:
                self._spot_entered_at = now
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "patrol_running": flag}

    def goto_preset(self, spot_id: str) -> dict[str, Any]:
        """Aim gimbal to `spot_id` and pause auto-patrol (Smart Manual Takeover)."""
        self._require_gimbal()
        self._last_manual_at = time.monotonic()
        self._interrupt_scan("manual")
        preset = self.storage.get_preset(spot_id)
        if preset is None:
            raise KeyError(f"Unknown preset spot: {spot_id}")
        with self._motion_lock:
            with self._lock:
                self._patrol_running = False
            pose = self.gimbal.move_to(yaw=preset.yaw, pitch=preset.pitch, speed=PATROL_SPEED, acc=PATROL_ACC)
        self._note_pose(pose)
        with self._lock:
            self._sweeping = False
            self._sweep_plan = None
        if self.camera.is_simulated and self._safe_get_sim_scenario() == "unknown_spot":
            self._reset_sim_to_clear(refresh_frame=False)
        self._sync_camera_pose(pose.yaw, pose.pitch)
        now = time.monotonic()
        with self._lock:
            self._patrol_running = False
            self._torque_enabled = bool(pose.torque_enabled)
            self._active_spot_id = preset.id
            self._spot_entered_at = now
            self._settle_until = now + self._settle_sec
            self._last_inspection_at = 0.0
            self._streak = self._transient_unreadable = 0
            self._suppressed_boxes.pop(preset.id, None)
            self._last_ref_to_live_H = None
            self._rebuild_patrol_schedule_locked(reset_cursor=True)
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": True, "active_spot_id": preset.id, "patrol_running": False, "gimbal": self._serialize_pose(pose)}

    goto_spot = goto_preset

    def save_preset_pose(self, spot_id: str) -> dict[str, Any]:
        pose = self.gimbal.get_pose()
        updated = self.storage.update_preset_pose(spot_id, pose.yaw, pose.pitch)
        if updated is None:
            raise KeyError(f"Unknown preset spot: {spot_id}")
        with self._lock:
            self._refresh_storage_caches_locked()
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": True, "spot_id": updated.id, "yaw": updated.yaw, "pitch": updated.pitch}

    def add_spot(self, name: str, location_coeff: float) -> dict[str, Any]:
        """Add a patrol spot (1..5) at the gimbal's current pose: aim first, then add."""
        pose = self.gimbal.get_pose()
        created = self.storage.add_preset(name, location_coeff, pose.yaw, pose.pitch)
        with self._lock:
            self._refresh_storage_caches_locked()
            self._rebuild_patrol_schedule_locked(reset_cursor=True)
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": True, "spot": created.to_dict(), "patrol_schedule": list(self._patrol_schedule)}

    def delete_spot(self, spot_id: str) -> dict[str, Any]:
        """Remove a patrol spot (at least one stays) with its open cleanup items."""
        removed = self.storage.delete_preset(spot_id)
        self.tracker.clear_spot(removed)
        hazards = self.tracker.get_all_hazards()
        with self._lock:
            self._ref_cache.pop(removed, None)
            self._refresh_storage_caches_locked()
            if self._active_spot_id == removed and self._presets_cache:
                self._active_spot_id = self._presets_cache[0].id
            self._rebuild_patrol_schedule_locked(reset_cursor=True)
            self._rebuild_cleanup_queue_locked(hazards, is_simulated=bool(self.camera.is_simulated))
            self._updated_at = _utc_now_iso()
            schedule = list(self._patrol_schedule)
        self._notify_listeners()
        return {"ok": True, "removed": removed, "patrol_schedule": schedule}

    # ------------------------------------------------------------------ #
    # Item locations + automatic recheck
    # ------------------------------------------------------------------ #
    RECHECK_MIN_SEC = 5.0
    RECHECK_MANUAL_QUIET_SEC = 60.0  # never grab the gimbal right after an operator used it
    RECHECK_TIMEOUT_SEC = 30.0

    def _recheck_config_path(self) -> Path | None:
        data_dir = getattr(self._settings, "data_dir", None)
        return Path(data_dir) / "recheck.json" if data_dir else None

    def _load_recheck_config(self) -> None:
        path = self._recheck_config_path()
        try:
            cfg = json.loads(path.read_text(encoding="utf-8")) if path and path.is_file() else {}
        except (OSError, ValueError):
            cfg = {}
        self._recheck_after_sec = float(cfg.get("after_sec", 300.0))
        self.notifier.webhook_url = str(cfg.get("webhook_url", "") or "")

    def set_recheck_config(self, after_sec: float | None = None, webhook_url: str | None = None) -> dict[str, Any]:
        """``after_sec``: recheck items not seen for this long (0 = off)."""
        if after_sec is not None:
            after = float(after_sec)
            if after != 0 and after < self.RECHECK_MIN_SEC:
                raise ValueError(f"after_sec must be 0 (off) or >= {self.RECHECK_MIN_SEC:.0f}")
            self._recheck_after_sec = after
        if webhook_url is not None:
            url = webhook_url.strip()
            if url and not url.lower().startswith(("http://", "https://")):
                raise ValueError("webhook_url must start with http:// or https://")
            self.notifier.webhook_url = url
        path = self._recheck_config_path()
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"after_sec": self._recheck_after_sec,
                                        "webhook_url": self.notifier.webhook_url}), encoding="utf-8")
        self._notify_listeners()
        return {"ok": True, **self._recheck_status_locked()}

    def test_notification(self) -> dict[str, Any]:
        msg = self.notifier.send("test", "测试消息：提醒通道工作正常。", "Test message: notifications work.")
        self._notify_listeners()
        return {"ok": True, "message": msg}

    def _recheck_status_locked(self) -> dict[str, Any]:
        url = self.notifier.webhook_url
        return {
            "after_sec": self._recheck_after_sec,
            "active": bool(self._recheck_state.get("active")),
            "spot_id": self._recheck_state.get("spot_id"),
            "last": self._recheck_state.get("last"),
            "webhook_set": bool(url),
            "webhook_host": (urlparse(url).hostname if url else None),
            "webhook_error": self.notifier.last_webhook_error,
        }

    def _note_items_seen(self, spot: PresetSpot, tracked: list[TrackedHazard]) -> None:
        pose = self._fast_pose()
        now, iso = time.monotonic(), _utc_now_iso()
        with self._lock:
            for hz in tracked:
                meta = self._item_meta.setdefault(hz.object_id, {})
                meta.update({
                    "item": getattr(hz, "item", "") or meta.get("item", ""),
                    "seen_mono": now, "last_seen": iso, "spot_id": spot.id,
                    "yaw": int(getattr(pose, "yaw", spot.yaw)), "pitch": int(getattr(pose, "pitch", spot.pitch)),
                    "bbox": [round(float(v), 4) for v in hz.bbox],
                })
            self._spot_inspect_seq[spot.id] = self._spot_inspect_seq.get(spot.id, 0) + 1
            if len(self._item_meta) > 512:
                live = {hz.object_id for hz in self.tracker.get_all_hazards()}
                for oid in [k for k in self._item_meta if k not in live]:
                    self._item_meta.pop(oid, None)

    def _with_location_locked(self, item: dict[str, Any]) -> dict[str, Any]:
        meta = self._item_meta.get(item.get("id", ""))
        if not meta:
            return item
        age = max(0.0, time.monotonic() - float(meta.get("seen_mono", 0.0)))
        bx = meta.get("bbox") or [0, 0, 0, 0]
        cx, cy = (bx[0] + bx[2]) / 2.0, (bx[1] + bx[3]) / 2.0
        horiz = "左侧" if cx < 0.33 else ("右侧" if cx > 0.67 else "中间")
        vert = "上方" if cy < 0.33 else ("下方" if cy > 0.67 else "")
        item["location"] = {
            "spot_id": meta.get("spot_id"),
            "yaw": meta.get("yaw"), "pitch": meta.get("pitch"),
            "yaw_deg": round((int(meta.get("yaw", 2048)) - 2048) * 360.0 / 4096.0, 1),
            "pitch_deg": round((int(meta.get("pitch", 2048)) - 2048) * 360.0 / 4096.0, 1),
            "bbox": bx,
            "where_zh": f"画面{horiz}{vert}",
            "where_en": ("left" if cx < 0.33 else "right" if cx > 0.67 else "centre")
                        + (" top" if cy < 0.33 else " bottom" if cy > 0.67 else "") + " of the frame",
        }
        if meta.get("item"):
            from backend.vision.taxonomy import item_en, item_zh

            item["item"] = item_en(meta["item"])
            item["item_zh"] = item_zh(meta["item"])
        item["last_seen"] = meta.get("last_seen")
        item["seen_ago_sec"] = round(age, 1)
        after = self._recheck_after_sec
        item["recheck_in_sec"] = round(max(0.0, after - age), 1) if after > 0 else None
        return item

    def _recheck_candidate(self) -> tuple[PresetSpot, list[TrackedHazard]] | None:
        after = self._recheck_after_sec
        if after <= 0 or self.gimbal_unavailable_reason():
            return None
        now = time.monotonic()
        with self._lock:
            if (self._mode == "track" or not self._torque_enabled
                    or self._scan_state.get("running")
                    or (now - self._last_manual_at) < self.RECHECK_MANUAL_QUIET_SEC):
                return None
            stale: dict[str, list[TrackedHazard]] = {}
            oldest: dict[str, float] = {}
            for hz in self.tracker.get_all_hazards():
                seen = float(self._item_meta.get(hz.object_id, {}).get("seen_mono", now))
                if now - seen >= after:
                    stale.setdefault(hz.spot_id, []).append(hz)
                    oldest[hz.spot_id] = min(oldest.get(hz.spot_id, now), seen)
            if not stale:
                return None
            spot_id = min(oldest, key=oldest.get)
            preset = self._find_preset_locked(spot_id)
        return (preset, stale[spot_id]) if preset is not None else None

    def _recheck_loop(self) -> None:
        while not self._stop_event.wait(2.0):
            try:
                cand = self._recheck_candidate()
                if cand is not None:
                    self._run_recheck(*cand)
            except Exception:  # noqa: BLE001 - never kill the engine
                logger.exception("Auto-recheck failed")
                with self._lock:
                    self._recheck_hold = False
                    self._recheck_state["active"] = False

    def _run_recheck(self, preset: PresetSpot, items: list[TrackedHazard]) -> None:
        """Look at ``preset`` again: drop items that are gone, message about the rest."""
        with self._lock:
            self._recheck_hold = True
            self._recheck_state.update({"active": True, "spot_id": preset.id})
            seq0 = self._spot_inspect_seq.get(preset.id, 0)
        self._notify_listeners()
        logger.info("Auto-recheck of spot %s (%d item(s) not seen for %.0fs)", preset.id, len(items), self._recheck_after_sec)
        with self._motion_lock:
            pose = self.gimbal.move_to(yaw=preset.yaw, pitch=preset.pitch, speed=PATROL_SPEED, acc=PATROL_ACC)
        self._note_pose(pose)
        self._sync_camera_pose(preset.yaw, preset.pitch)
        now = time.monotonic()
        with self._lock:
            self._active_spot_id = preset.id
            self._spot_entered_at = now
            self._settle_until = now + self._settle_sec
            self._last_inspection_at = 0.0
            self._sweeping = False
            self._sweep_plan = None
        self._notify_listeners()

        # Two readable inspections: one missed detection must not delete an item.
        deadline = time.monotonic() + self.RECHECK_TIMEOUT_SEC
        seen_present: set[str] = set()
        readable = 0
        while time.monotonic() < deadline and not self._stop_event.is_set():
            with self._lock:
                seq = self._spot_inspect_seq.get(preset.id, 0)
            if seq - seq0 > readable:
                readable = seq - seq0
                current = self.tracker.get_spot_hazards(preset.id)
                for it in items:
                    if any(_bbox_iou(it.bbox, c.bbox) >= 0.3 for c in current):
                        seen_present.add(it.object_id)
                if readable >= 2:
                    break
            self._stop_event.wait(0.3)

        # Spot names may be "中文 / English": each message gets its own language only.
        zh_name, _, en_name = str(preset.name).partition(" / ")
        spot_label = f"{preset.id} {zh_name.strip()}"
        spot_label_en = f"{preset.id} {(en_name or zh_name).strip()}"
        if readable == 0:
            self.notifier.send("recheck_failed",
                               f"复查 {spot_label} 失败：画面看不清或认不出点位，{len(items)} 件物品状态未知。",
                               f"Recheck of {spot_label_en} failed (unreadable / spot not recognised).",
                               spot_id=preset.id)
            result = "failed"
            with self._lock:  # wait a full interval before trying again
                for it in items:
                    self._item_meta.setdefault(it.object_id, {})["seen_mono"] = time.monotonic()
        else:
            gone = [it for it in items if it.object_id not in seen_present]
            still = [it for it in items if it.object_id in seen_present]
            for it in gone:
                self.tracker.remove_object(it.object_id)
                with self._lock:
                    self._item_meta.pop(it.object_id, None)
            hazards = self.tracker.get_all_hazards()
            with self._lock:
                self._rebuild_cleanup_queue_locked(hazards, is_simulated=bool(self.camera.is_simulated))
            if gone:
                self.notifier.send("removed",
                                   f"复查 {spot_label}：{len(gone)} 件物品已被移走，已从清理列表删除。",
                                   f"Recheck {spot_label_en}: {len(gone)} item(s) removed, deleted from the list.",
                                   spot_id=preset.id, items=[it.object_id for it in gone])
            if still:
                def _name(it: TrackedHazard) -> str:
                    return {"flammable": "易燃物", "non_flammable": "不易燃物"}.get(it.category, "认不出的物品")
                parts = "、".join(f"{_name(it)}（占画面 {it.occupancy_pct:.0f}%）" for it in still[:4])
                self.notifier.send("still_there",
                                   f"复查 {spot_label}：仍有 {len(still)} 件物品未清理：{parts}。请尽快处理。",
                                   f"Recheck {spot_label_en}: {len(still)} item(s) still there, please clear them.",
                                   spot_id=preset.id, items=[it.object_id for it in still])
            result = "removed" if not still else ("still_there" if not gone else "partly_removed")
        with self._lock:
            self._recheck_hold = False
            self._recheck_state.update({"active": False, "spot_id": None,
                                        "last": {"spot_id": preset.id, "result": result, "at": _utc_now_iso()}})
        self._notify_listeners()

    # ------------------------------------------------------------------ #
    # 360° area scan -> auto-added patrol spots
    # ------------------------------------------------------------------ #
    def _scan_status_locked(self) -> dict[str, Any]:
        st = self._scan_state
        return {
            "running": bool(st.get("running")),
            "done": int(st.get("done", 0)),
            "total": int(st.get("total", 0)),
            "stops": list(st.get("stops", [])),
            "added": list(st.get("added", [])),
            "skipped_full": int(st.get("skipped_full", 0)),
            "message": st.get("message"),
            "stopping": bool(st.get("stopping")),
            "finished_at": st.get("finished_at"),
        }

    def start_area_scan(self, yaw_step_deg: float = 30.0, pitch_offsets_deg: tuple[float, ...] = (-12.0, 0.0, 12.0),
                        add_spots: bool = True, replace: bool = False) -> dict[str, Any]:
        """Sweep the gimbal over its whole range and add spots where flammables pile up.

        ``replace``: when the sweep finds hot directions, the old spots are all
        removed and the hot directions become the new spot list (old ones are kept
        if nothing hot is found, so there is never zero spots)."""
        if self._scan_thread is not None and self._scan_thread.is_alive():
            raise RuntimeError("A scan is already running.")
        self._require_gimbal()
        if not self._is_torque_enabled():
            raise RuntimeError("Gimbal torque is off (freewheel): enable torque before scanning.")
        if self.detector is None:
            raise RuntimeError("No detector loaded.")
        y_lo, y_hi = getattr(self.gimbal, "yaw_limits", (0, 4095))
        p_lo, p_hi = getattr(self.gimbal, "pitch_limits", (0, 4095))
        step = max(10.0, float(yaw_step_deg)) * SCAN_TICKS_PER_DEG
        full_turn = (y_hi - y_lo) >= 4096 - step
        yaws, y = [], float(y_lo)
        while y <= y_hi + 0.5 and len(yaws) < 64:
            yaws.append(int(round(y)))
            y += step
        if full_turn and len(yaws) > 1 and (yaws[-1] - yaws[0]) >= 4096 - step / 2:
            yaws.pop()  # 0° and 360° are the same direction
        presets = self.storage.list_presets()
        centre = int(np.median([pp.pitch for pp in presets])) if presets else 2048
        pitches = sorted({int(min(p_hi, max(p_lo, centre + d * SCAN_TICKS_PER_DEG))) for d in pitch_offsets_deg})
        grid = [(yy, pp) for i, yy in enumerate(yaws) for pp in (pitches if i % 2 == 0 else pitches[::-1])]
        with self._lock:
            self._patrol_running = False
            self._sweeping = False
            self._sweep_plan = None
            self._scan_state = {"running": True, "done": 0, "total": len(grid), "stops": [], "added": [],
                                "skipped_full": 0, "message": None, "finished_at": None,
                                "replace": bool(replace), "removed": []}
        self._scan_replace = bool(replace)
        self._scan_abort.clear()
        self._scan_abort_reason = ""
        self._scan_thread = threading.Thread(target=self._area_scan_worker, args=(grid, bool(add_spots)),
                                             name="sentinel-area-scan", daemon=True)
        self._scan_thread.start()
        self._notify_listeners()
        return {"ok": True, "total": len(grid), "yaw_stops": len(yaws), "pitch_rows": len(pitches)}

    def stop_area_scan(self) -> dict[str, Any]:
        running = self._interrupt_scan("stop")
        return {"ok": True, "was_running": running}

    def _interrupt_scan(self, reason: str) -> bool:
        """Abort a running scan (Stop button, patrol pause/start, any manual gimbal move)."""
        if self._scan_thread is None or not self._scan_thread.is_alive():
            return False
        self._scan_abort_reason = reason
        self._scan_abort.set()
        with self._lock:
            self._scan_state["stopping"] = True
        self._notify_listeners()
        return True

    def _wait_gimbal_settled(self, timeout: float = 5.0) -> Any:
        deadline = time.monotonic() + timeout
        pose = self.gimbal.get_pose()
        while time.monotonic() < deadline and not self._scan_abort.is_set():
            pose = self.gimbal.get_pose(force=True) if "force" in self.gimbal.get_pose.__code__.co_varnames else self.gimbal.get_pose()
            if not pose.moving:
                break
            time.sleep(0.1)
        return pose

    def _area_scan_worker(self, grid: list[tuple[int, int]], add_spots: bool) -> None:
        stops: list[dict[str, Any]] = []
        message = None
        try:
            for yaw, pitch in grid:
                if self._scan_abort.is_set() or self._stop_event.is_set():
                    message = "stopped"
                    break
                with self._motion_lock:
                    if self._scan_abort.is_set():
                        message = "stopped"
                        break
                    pose = self.gimbal.move_to(yaw=yaw, pitch=pitch, speed=PATROL_SPEED, acc=PATROL_ACC)
                self._note_pose(pose)
                self._sync_camera_pose(yaw, pitch)
                pose = self._wait_gimbal_settled()
                if self._scan_abort.wait(max(0.4, float(getattr(self, "_settle_sec", 0.6)))):  # auto-exposure settles
                    message = "stopped"
                    break
                ok, frame = self._read_camera_frame()
                if not ok or frame is None:
                    with self._lock:
                        frame = self._latest_frame.copy() if self._latest_frame is not None else None
                if frame is None:
                    continue
                if self._scan_abort.is_set():
                    message = "stopped"
                    break
                det = self.detector
                detect = getattr(det, "detect_fast", None) or det.detect  # NPU path, no people model wait
                dets = [d for d in detect(frame, conf=self._ebike_conf) if d.category in ("flammable", "non_flammable")]
                flam = [d.bbox for d in dets if d.category == "flammable"]
                non = [d.bbox for d in dets if d.category == "non_flammable"]
                flam_pct = _union_pct(flam)
                non_pct = _union_pct(non)
                score = sum((2.0 if d.category == "flammable" else 0.2) * _bbox_area_pct(d.bbox) / 10.0 for d in dets)
                stop = {"yaw": int(yaw), "pitch": int(pitch),
                        "yaw_deg": round((yaw - 2048) / SCAN_TICKS_PER_DEG, 1),
                        "pitch_deg": round((pitch - 2048) / SCAN_TICKS_PER_DEG, 1),
                        "flammable": len(flam), "non_flammable": len(non),
                        "flammable_pct": round(flam_pct, 1), "non_flammable_pct": round(non_pct, 1),
                        "score": round(score, 2)}
                stops.append(stop)
                with self._lock:
                    self._scan_state["stops"] = list(stops)
                    self._scan_state["done"] = len(stops)
                    self._updated_at = _utc_now_iso()
                self._notify_listeners()
            removed: list[str] = []
            if add_spots and message != "stopped" and getattr(self, "_scan_replace", False):
                added, skipped_full, removed = self._replace_with_scan_hotspots(stops)
            else:
                added, skipped_full = (self._add_scan_hotspots(stops) if add_spots and message != "stopped" else ([], 0))
            with self._lock:
                self._scan_state.update({"added": added, "skipped_full": skipped_full, "removed": removed})
        except Exception as exc:  # noqa: BLE001 - report, never kill the engine
            logger.exception("Area scan failed")
            message = f"error: {exc}"
        finally:
            # Go back to the active spot, unless the operator took over the gimbal.
            try:
                preset = self.storage.get_preset(self._active_spot_id)
                if preset is not None and self._scan_abort_reason not in ("manual", "patrol"):
                    with self._motion_lock:
                        pose = self.gimbal.move_to(yaw=preset.yaw, pitch=preset.pitch, speed=PATROL_SPEED, acc=PATROL_ACC)
                    self._note_pose(pose)
                    self._sync_camera_pose(preset.yaw, preset.pitch)
            except Exception:  # noqa: BLE001
                logger.exception("Could not return the gimbal after the scan")
            with self._lock:
                self._scan_state.update({"running": False, "stopping": False, "message": message,
                                         "finished_at": _utc_now_iso()})
                self._settle_until = time.monotonic() + self._settle_sec
                self._updated_at = _utc_now_iso()
            self._notify_listeners()

    def _replace_with_scan_hotspots(
        self, stops: list[dict[str, Any]]
    ) -> tuple[list[dict[str, Any]], int, list[str]]:
        """Drop every old spot and keep only the hot directions this sweep found."""
        hot = [s for s in stops if s["flammable_pct"] >= SCAN_MIN_FLAMMABLE_PCT or s["score"] >= SCAN_MIN_SCORE]
        if not hot:
            return [], 0, []  # nothing hot: keep the old spots rather than end with none
        old = [pp.id for pp in self.storage.list_presets()]
        removed: list[str] = []
        # Storage keeps at least one spot: remove all but one, add, then remove the last.
        for sid in old[:-1]:
            self.delete_spot(sid)
            removed.append(sid)
        added, skipped = self._add_scan_hotspots(stops, ignore_taken=True)
        if added and old:
            self.delete_spot(old[-1])
            removed.append(old[-1])
            more, skipped = self._add_scan_hotspots(stops, ignore_taken=False)
            added += more
        with self._lock:
            if self._presets_cache:
                self._active_spot_id = self._presets_cache[0].id
        return added, skipped, removed

    def _add_scan_hotspots(
        self, stops: list[dict[str, Any]], ignore_taken: bool = False
    ) -> tuple[list[dict[str, Any]], int]:
        from backend.core.storage import MAX_PRESETS

        hot = [s for s in stops if s["flammable_pct"] >= SCAN_MIN_FLAMMABLE_PCT or s["score"] >= SCAN_MIN_SCORE]
        mid = float(np.median([s["pitch"] for s in stops])) if stops else 2048.0
        # Highest score first; on a tie prefer the middle pitch row (the pile is centred there).
        hot.sort(key=lambda s: (-s["score"], abs(s["pitch"] - mid)))
        existing = [(pp.yaw, pp.pitch) for pp in self.storage.list_presets()]
        # ignore_taken: the remaining old spot is about to go, so it neither blocks a
        # nearby hot direction nor counts against the limit (it still holds a slot).
        taken = [] if ignore_taken else list(existing)
        slots = MAX_PRESETS - (len(existing) if ignore_taken else 0)
        dy, dp = (SCAN_SAME_PLACE_DEG[0] * SCAN_TICKS_PER_DEG, SCAN_SAME_PLACE_DEG[1] * SCAN_TICKS_PER_DEG)
        added: list[dict[str, Any]] = []
        skipped_full = 0
        for s in hot:
            if any(abs(s["yaw"] - y) < dy and abs(s["pitch"] - p) < dp for y, p in taken):
                continue
            if len(taken) >= (slots if ignore_taken else MAX_PRESETS):
                skipped_full += 1
                continue
            name = f"扫描热点 {s['yaw_deg']:+.0f}° / Scan hotspot {s['yaw_deg']:+.0f}°"
            created = self.storage.add_preset(name, 2.0, int(s["yaw"]), int(s["pitch"]))
            taken.append((created.yaw, created.pitch))
            added.append({"id": created.id, "name": created.name, **{k: s[k] for k in ("yaw_deg", "pitch_deg", "score", "flammable_pct")}})
        if added:
            with self._lock:
                self._refresh_storage_caches_locked()
                self._rebuild_patrol_schedule_locked(reset_cursor=True)
        return added, skipped_full

    def update_preset_zone(self, spot_id: str, zone: list[float] | tuple[float, ...]) -> dict[str, Any]:
        updated = self.storage.update_preset_zone(spot_id, zone)
        if updated is None:
            raise KeyError(f"Unknown preset spot: {spot_id}")
        with self._lock:
            self._refresh_storage_caches_locked()
            self._last_inspection_at = 0.0
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "spot_id": updated.id, "zone": list(updated.zone)}

    update_zone = update_preset_zone

    def capture_reference(
        self, spot_id: str | None = None, force: bool = False, reason: str | None = None
    ) -> dict[str, Any]:
        """Save the current frame as the clean baseline of ``spot_id``.

        Refused (``ReferenceCaptureRejected``) when the camera is not actually
        looking at that spot (gimbal elsewhere or still moving), the frame is too
        dark / blurry / disconnected, or the spot still has tracked hazards -- a
        "clean" reference taken over clutter would hide that clutter forever.
        ``force=True`` (with a ``reason``) overrides only the hazard check.
        The previous reference is kept as ``<spot>.prev.png``.
        """
        with self._inspection_lock:
            with self._lock:
                raw_target = spot_id or self._active_spot_id
                active_spot = self._active_spot_id
                disconnected = self._camera_disconnected
                frame = self._latest_frame.copy() if self._latest_frame is not None else None
            preset = self.storage.get_preset(raw_target)
            if preset is None:
                raise KeyError(f"Unknown preset spot: {raw_target}")
            if disconnected:
                raise ReferenceCaptureRejected(503, "camera_disconnected", "Camera is disconnected.")
            pose = self.gimbal.get_pose()
            if pose.moving:
                raise ReferenceCaptureRejected(409, "gimbal_moving", "Gimbal is still moving; wait until it settles.")
            if preset.id != self.storage.resolve_spot_id(active_spot):
                raise ReferenceCaptureRejected(
                    409, "not_at_spot",
                    f"Camera is at spot {active_spot}, not {preset.id}. Go to {preset.id} first.",
                )
            off = max(abs(int(pose.yaw) - int(preset.yaw)), abs(int(pose.pitch) - int(preset.pitch)))
            if off > REFERENCE_POSE_TOLERANCE_TICKS:
                raise ReferenceCaptureRejected(
                    409, "pose_mismatch",
                    f"Gimbal is {off} ticks away from {preset.id}'s saved pose; go to the spot or save its pose first.",
                )
            if frame is None:
                ok, fresh = self._read_camera_frame()
                if not ok or fresh is None:
                    raise RuntimeError("No camera frame available to capture baseline reference.")
                frame = fresh
            if cv2 is not None and hasattr(self.analyzer, "check_quality"):
                quality = self.analyzer.check_quality(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))
                if not quality.ok:
                    raise ReferenceCaptureRejected(
                        422, "bad_quality",
                        f"Frame unusable as a reference ({quality.reason or 'too dark or blurry'}).",
                    )
            active = self.tracker.get_spot_hazards(preset.id)
            if active and not force:
                raise ReferenceCaptureRejected(
                    409, "active_hazards",
                    f"{len(active)} hazard(s) still tracked at {preset.id}. Clear the spot first, "
                    "or re-send with force=true and a reason.",
                )
            if active and force:
                logger.warning(
                    "Reference for %s FORCED over %d tracked hazard(s); reason=%r", preset.id, len(active), reason
                )
            self.storage.backup_reference(preset.id)
            self.storage.save_reference(preset.id, frame)
            self.tracker.clear_spot(preset.id)
            hazards = self.tracker.get_all_hazards()
            with self._lock:
                self._ref_cache[preset.id] = frame.copy()
                self._pending_ref_refresh.discard(preset.id)
                self._suppressed_boxes.pop(preset.id, None)
                self._spot_currently_occupied[preset.id] = False
                self._spot_cleared_after_occupied[preset.id] = False
                self._spot_cleared_grace_until[preset.id] = 0.0
                if preset.id == self._active_spot_id:
                    self._streak = self._transient_unreadable = 0
                    self._last_inspection_at = 0.0
                    self._last_ref_to_live_H = None
                self._refresh_storage_caches_locked()
                self._rebuild_cleanup_queue_locked(hazards, is_simulated=bool(self.camera.is_simulated))
                self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "spot_id": preset.id, "message": f"Baseline reference captured for {preset.id}."}

    def _manual_gimbal_command(self, fn: Callable[[], ServoPose]) -> dict[str, Any]:
        """Execute manual gimbal command with Smart Manual Takeover & settle window."""
        self._require_gimbal()
        self._last_manual_at = time.monotonic()
        self._interrupt_scan("manual")
        with self._motion_lock:
            with self._lock:
                self._patrol_running = False
            pose = fn()
        self._note_pose(pose)
        with self._lock:
            self._sweeping = False
            self._sweep_plan = None
        self._sync_camera_pose(pose.yaw, pose.pitch)
        now = time.monotonic()
        with self._lock:
            self._patrol_running = False
            self._torque_enabled = bool(pose.torque_enabled)
            self._settle_until = now + self._settle_sec
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": True, "patrol_running": False, "gimbal": self._serialize_pose(pose)}

    def move_gimbal(
        self, yaw: int | None = None, pitch: int | None = None, speed: int = PATROL_SPEED, acc: int = PATROL_ACC
    ) -> dict[str, Any]:
        return self._manual_gimbal_command(
            lambda: self.gimbal.move_to(yaw=yaw, pitch=pitch, speed=speed, acc=acc)
        )

    def jog_gimbal(
        self, delta_yaw: int = 0, delta_pitch: int = 0, speed: int = JOG_SPEED, acc: int = JOG_ACC
    ) -> dict[str, Any]:
        return self._manual_gimbal_command(
            lambda: self.gimbal.jog(delta_yaw=int(delta_yaw), delta_pitch=int(delta_pitch), speed=speed, acc=acc)
        )

    def center_gimbal(self) -> dict[str, Any]:
        return self._manual_gimbal_command(self.gimbal.center)

    def set_torque(self, enabled: bool) -> dict[str, Any]:
        """Enable or release STS3215 torque with Freewheel interlock."""
        flag = bool(enabled)
        with self._motion_lock:
            if not flag:
                with self._lock:
                    self._torque_enabled = False
                    self._patrol_running = False
                self.pid.reset()
            ok = bool(self.gimbal.set_torque(flag))
            pose = self.gimbal.get_pose(force=True) if self._supports_kwarg(self.gimbal.get_pose, "force") else self.gimbal.get_pose()
            self._note_pose(pose, motion=False)  # interlock checks read the cache: never let it lag a torque change
            eff_torque = bool(pose.torque_enabled)
            with self._lock:
                self._torque_enabled = eff_torque
                if not eff_torque:
                    self._patrol_running = False
                self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": ok, "torque_enabled": eff_torque, "gimbal": self._serialize_pose(pose)}

    def calibrate_gimbal(
        self, axis: str = "both", confirm_token: str = "", *, confirm: str | None = None
    ) -> dict[str, Any]:
        """Forward STS3215 EEPROM midpoint calibration (double-layer `YES` guard)."""
        token = confirm if confirm is not None else confirm_token
        result = self.gimbal.calibrate_midpoint(axis=axis, confirm_token=token)
        pose = self.gimbal.get_pose()
        self._note_pose(pose, motion=False)
        self._sync_camera_pose(pose.yaw, pose.pitch)
        with self._lock:
            self._settle_until = time.monotonic() + self._settle_sec
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        data = asdict(result) if (is_dataclass(result) and not isinstance(result, type)) else (
            dict(result) if isinstance(result, dict) else {}
        )
        return {
            "ok": bool(data.get("ok", getattr(result, "ok", False))),
            "yaw": int(data.get("yaw", getattr(result, "yaw", pose.yaw))),
            "pitch": int(data.get("pitch", getattr(result, "pitch", pose.pitch))),
            "yaw_offset": int(data.get("yaw_offset", getattr(result, "yaw_offset", 0))),
            "pitch_offset": int(data.get("pitch_offset", getattr(result, "pitch_offset", 0))),
            "message": str(data.get("message", getattr(result, "message", ""))),
        }

    def update_pid(self, patch: dict[str, Any] | None = None, **kwargs: Any) -> dict[str, Any]:
        merged = {**(patch if isinstance(patch, dict) else {}), **kwargs}
        clean = {k: v for k, v in merged.items() if v is not None}
        if clean:
            self.pid.update_config(**clean)
        pid_dict = self._serialize_pid_config()
        with self._lock:
            self._updated_at = _utc_now_iso()
        self._notify_listeners()
        return {"ok": True, "pid": pid_dict}

    def update_thresholds(self, patch: dict[str, Any] | None = None, **kwargs: Any) -> dict[str, Any]:
        merged = {**(patch if isinstance(patch, dict) else {}), **kwargs}
        bounds = {
            "check_interval_sec": ("_check_interval_sec", 0.1, 60.0),
            "ebike_conf": ("_ebike_conf", 0.05, 0.99),
            "min_brightness": ("_min_brightness", 0.0, 255.0),
            "min_sharpness": ("_min_sharpness", 0.0, 1000.0),
            "min_area_frac": ("_min_area_frac", 0.001, 0.9),
            "min_ebike_overlap": ("_min_ebike_overlap", 0.01, 1.0),
        }
        with self._lock:
            for key, (attr, lo, hi) in bounds.items():
                if merged.get(key) is not None:
                    setattr(self, attr, _clamp_float(float(merged[key]), lo, hi))
            if merged.get("enable_align") is not None:
                self._enable_align = bool(merged["enable_align"])
            self._sync_analyzer_thresholds()
            thresholds = self._serialize_thresholds_locked()
            self._last_inspection_at = 0.0
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "thresholds": thresholds}

    def review_incident(self, incident_id: str, action: str) -> dict[str, Any]:
        updated = self.storage.review_incident(incident_id, action)
        if updated is None:
            raise KeyError(f"Incident not found: {incident_id}")
        with self._lock:
            is_active = updated.spot_id == self._active_spot_id
        ref_refreshed = self._refresh_or_defer_reference(updated.spot_id, is_active) if action == "facility_updated" else False
        with self._lock:
            if is_active:
                self._streak = self._transient_unreadable = 0
                self._last_inspection_at = 0.0
            self._refresh_storage_caches_locked()
            neg_count = self._negative_bank_count
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {
            "ok": True,
            "incident_id": updated.id,
            "action": action,
            "spot_id": updated.spot_id,
            "negative_bank_count": neg_count,
            "reference_refreshed": ref_refreshed,
        }

    def set_sim_scenario(self, scenario: str) -> dict[str, Any]:
        cleaned = str(scenario).strip().lower()
        if cleaned not in VALID_SIM_SCENARIOS:
            raise ValueError(f"Invalid sim scenario {scenario!r}. Expected one of {sorted(VALID_SIM_SCENARIOS)}.")
        with self._sim_capture_lock:
            self.camera.set_sim_scenario(cleaned)
        ok, fresh = self._read_camera_frame()
        with self._lock:
            if ok and fresh is not None:
                self._latest_frame = fresh
                self._frame_seq += 1
            self._patrol_running = False
            self._suppressed_boxes.pop(self._active_spot_id, None)
            self._spot_cleared_grace_until[self._active_spot_id] = 0.0
            self._last_inspection_at = 0.0
            self._updated_at = _utc_now_iso()
        self._analysis_wakeup.set()
        self._notify_listeners()
        return {"ok": True, "scenario": cleaned}

    # ------------------------------------------------------------------
    # Internal Helpers & Serializers
    # ------------------------------------------------------------------

    @staticmethod
    def _supports_kwarg(fn: Callable[..., Any], name: str) -> bool:
        try:
            sig = inspect.signature(fn)
            return name in sig.parameters or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
            )
        except Exception:
            return False

    def _refresh_or_defer_reference(self, spot_id: str, is_active: bool) -> bool:
        if is_active:
            try:
                self.capture_reference(spot_id, force=True, reason="zone changed")
                return True
            except Exception as exc:
                logger.warning("Immediate reference refresh failed for %s: %s", spot_id, exc)
        with self._lock:
            self._pending_ref_refresh.add(spot_id)
        return False

    def _reset_sim_to_clear(self, *, refresh_frame: bool = True) -> None:
        try:
            with self._sim_capture_lock:
                self.camera.set_sim_scenario("clear")
            if refresh_frame:
                ok, fresh = self._read_camera_frame()
                if ok and fresh is not None:
                    with self._lock:
                        self._latest_frame = fresh
                        self._frame_seq += 1
        except Exception:
            pass

    def _sync_analyzer_thresholds(self) -> None:
        vals = {
            "min_brightness": self._min_brightness,
            "min_sharpness": self._min_sharpness,
            "enable_align": self._enable_align,
            "ebike_conf": self._ebike_conf,
            "min_area_frac": self._min_area_frac,
            "min_ebike_overlap": self._min_ebike_overlap,
        }
        if callable(getattr(self.analyzer, "update_thresholds", None)):
            self.analyzer.update_thresholds(**vals)
        else:
            for attr, val in vals.items():
                if hasattr(self.analyzer, attr):
                    setattr(self.analyzer, attr, val)

    def _refresh_storage_caches_locked(self) -> None:
        self._presets_cache = self.storage.list_presets()
        self._incidents_cache = self.storage.list_incidents(limit=50)
        self._weekly_cache = self.storage.get_weekly_hotspots()
        self._negative_bank_count = self.storage.get_negative_bank_count()

    def _find_preset_locked(self, spot_id: str) -> PresetSpot | None:
        for p in self._presets_cache:
            if p.id == spot_id:
                return p
        return self._presets_cache[0] if self._presets_cache else None

    def _get_or_load_reference(self, preset: PresetSpot) -> np.ndarray | None:
        with self._lock:
            cached = self._ref_cache.get(preset.id)
            if cached is not None:
                return cached
        loaded = self.storage.load_reference(preset.id)
        with self._lock:
            self._ref_cache[preset.id] = loaded
        return loaded

    def _capture_sim_refs_for(self, presets: list[PresetSpot]) -> dict[str, np.ndarray]:
        if not self.camera.is_simulated or not presets:
            return {}
        pose, prev_scenario = self.gimbal.get_pose(), self._safe_get_sim_scenario()
        captured: dict[str, np.ndarray] = {}
        with self._sim_capture_lock:
            try:
                self.camera.set_sim_scenario("clear")
                for preset in presets:
                    self.camera.set_sim_pose(preset.yaw, preset.pitch)
                    ok, ref_frame = self.camera.read()
                    if ok and ref_frame is not None:
                        self.storage.save_reference(preset.id, ref_frame)
                        self.storage.mark_reference_simulated(preset.id)
                        captured[preset.id] = ref_frame
                        with self._lock:
                            self._ref_cache[preset.id] = ref_frame.copy()
            except Exception as exc:
                logger.warning("Simulated baseline capture failed: %s", exc)
            finally:
                for restore in (
                    lambda: self.camera.set_sim_scenario(prev_scenario),
                    lambda: self.camera.set_sim_pose(pose.yaw, pose.pitch),
                ):
                    try:
                        restore()
                    except Exception:
                        pass
        return captured

    def _drop_simulated_references(self, why: str) -> None:
        """Cartoon simulator baselines must never be compared with real camera frames."""
        try:
            dropped = self.storage.drop_simulated_references()
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Could not drop simulated references: %s", exc)
            return
        if dropped:
            with self._lock:
                for sid in dropped:
                    self._ref_cache.pop(sid, None)
                self._refresh_storage_caches_locked()
            logger.warning(
                "%s: removed simulated baseline references for %s; capture real references "
                "(go to each spot, keep it clear, press 'capture reference').", why, ", ".join(dropped),
            )

    def _auto_seed_simulated_references(self) -> None:
        missing = [p for p in self.storage.list_presets() if not self.storage.has_reference(p.id)]
        self._capture_sim_refs_for(missing)

    def _capture_clean_sim_reference(self, preset: PresetSpot) -> np.ndarray | None:
        captured = self._capture_sim_refs_for([preset])
        if preset.id in captured:
            with self._lock:
                self._refresh_storage_caches_locked()
            return captured[preset.id]
        return None

    def _read_camera_frame(self) -> tuple[bool, np.ndarray | None]:
        with self._sim_capture_lock:
            try:
                return self.camera.read()
            except Exception as exc:
                logger.debug("Camera read error: %s", exc)
                return False, None

    def _sync_camera_pose(self, yaw: int, pitch: int) -> None:
        if not self.camera.is_simulated:
            return
        with self._sim_capture_lock:
            try:
                self.camera.set_sim_pose(int(yaw), int(pitch))
            except Exception:
                pass

    def _safe_get_sim_scenario(self) -> str:
        try:
            scenario = str(self.camera.get_sim_scenario()).strip().lower()
            return scenario if scenario in VALID_SIM_SCENARIOS else "clear"
        except Exception:
            return "clear"

    def _safe_get_fps(self) -> float:
        with self._lock:
            if self._camera_disconnected:
                return 0.0
            if len(self._fps_timestamps) >= 2:
                span = self._fps_timestamps[-1] - self._fps_timestamps[0]
                if span > 1e-6:
                    return min(60.0, (len(self._fps_timestamps) - 1) / span)
        try:
            return float(self.camera.get_fps())
        except Exception:
            return 0.0

    def _render_frame(
        self,
        frame_bgr: np.ndarray,
        result: AnalysisResult | None,
        zone: tuple[float, float, float, float],
        mode: str = "hud",
        spot_name: str = "",
        *,
        use_warped: bool = False,
        live_dets: list[Detection] | None = None,
    ) -> np.ndarray:
        if mode == "raw":
            return frame_bgr
        render_img = frame_bgr
        render_res = result
        render_zone = zone

        if result is not None:
            if (mode == "diff" or use_warped) and result.warped_frame is not None:
                # Reference-space frame matches reference-space diff_mask, zone & detections 1:1
                render_img = result.warped_frame
            elif mode == "hud":
                with self._lock:
                    homography = self._last_ref_to_live_H
                    is_aligned_patrol = self._enable_align and self._mode != "track"
                if (
                    is_aligned_patrol
                    and homography is not None
                    and np.max(np.abs(homography - np.eye(3))) > 1e-3
                ):
                    h, w = frame_bgr.shape[:2]
                    render_zone = _project_bbox_homography(zone, homography, w, h)
                    proj_dets = [
                        replace(d, bbox=_project_bbox_homography(d.bbox, homography, w, h))
                        for d in result.detections
                    ]
                    proj_diff = result.diff_mask
                    if proj_diff is not None and cv2 is not None:
                        proj_diff = cv2.warpPerspective(
                            proj_diff, homography.astype(np.float64), (w, h), flags=cv2.INTER_NEAREST
                        )
                    render_res = replace(result, detections=proj_dets, diff_mask=proj_diff)

        if mode == "hud" and live_dets is not None and not use_warped:
            # Live boxes are in live-frame coordinates already: draw them instead of the
            # (slower, spot-gated) inspection's boxes, even when the spot is not matched.
            if render_res is not None:
                render_res = replace(render_res, detections=live_dets)
            else:
                with self._lock:
                    state, quality = self._state, self._quality
                render_res = AnalysisResult(
                    state, "NONE", "", 0.0, quality, live_dets, None, None, 0.0
                )

        renderer = _load_overlay_renderer()
        if renderer is not None:
            try:
                if self._supports_kwarg(renderer, "show_banner"):
                    return renderer(render_img, render_res, render_zone, mode=mode, spot_name=spot_name, show_banner=False)
                return renderer(render_img, render_res, render_zone, mode=mode, spot_name=spot_name)
            except Exception as exc:
                logger.debug("External render_overlay failed, using fallback: %s", exc)
        return _fallback_render_overlay(render_img, render_res, render_zone, mode=mode)

    @staticmethod
    def _normalize_detections(detections: list[Detection], width: int, height: int) -> list[Detection]:
        return [
            Detection(
                label=str(det.label),
                confidence=round(_clamp_float(float(det.confidence), 0.0, 1.0), 4),
                bbox=normalize_bbox(det.bbox, width, height),
                category=(det.category if det.category in VALID_DETECTION_CATEGORIES else "unknown"),
                in_zone=bool(det.in_zone),
                item=str(getattr(det, "item", "") or ""),
            )
            for det in detections
        ]

    @staticmethod
    def _serialize_pose(pose: ServoPose) -> dict[str, Any]:
        simulated, connected = bool(pose.simulated), bool(pose.connected)
        raw_port = getattr(pose, "port", None)
        raw_ids = getattr(pose, "detected_ids", None)
        raw_platform = getattr(pose, "host_platform", None)

        def _f(attr: str, default: float) -> float:
            val = getattr(pose, attr, None)
            return float(default if val is None else val)

        return {
            "yaw": int(max(0, min(4095, pose.yaw))),
            "pitch": int(max(0, min(4095, pose.pitch))),
            "yaw_deg": round(float(pose.yaw_deg), 2),
            "pitch_deg": round(float(pose.pitch_deg), 2),
            "connected": connected,
            "simulated": simulated,
            "torque_enabled": bool(pose.torque_enabled),
            "moving": bool(pose.moving),
            "last_error": pose.last_error,
            "port": str(raw_port) if raw_port else ("SIM-BUS" if simulated else "/dev/ttyUSB0"),
            "detected_ids": ([1, 2] if connected else []) if raw_ids is None else [int(i) for i in raw_ids],
            "yaw_voltage_v": round(_f("yaw_voltage_v", 12.0), 2),
            "pitch_voltage_v": round(_f("pitch_voltage_v", 12.0), 2),
            "yaw_temp_c": int(round(_f("yaw_temp_c", 34.0))),
            "pitch_temp_c": int(round(_f("pitch_temp_c", 35.0))),
            "yaw_load_pct": round(_clamp_float(_f("yaw_load_pct", 0.0), 0.0, 100.0), 1),
            "pitch_load_pct": round(_clamp_float(_f("pitch_load_pct", 0.0), 0.0, 100.0), 1),
            "host_platform": str(raw_platform) if raw_platform else _detect_default_host_platform(simulated=simulated),
        }

    @staticmethod
    def _serialize_quality(quality: QualityReport) -> dict[str, Any]:
        return {
            "ok": bool(quality.ok),
            "brightness": round(float(quality.brightness), 2),
            "sharpness": round(float(quality.sharpness), 2),
            "alignment_ok": bool(quality.alignment_ok),
            "alignment_score": round(_clamp_float(float(quality.alignment_score), 0.0, 1.0), 4),
            "reason": quality.reason,
        }

    def _serialize_pid_config(self) -> dict[str, Any]:
        cfg: PIDConfig | Any = getattr(self.pid, "config", None)
        if cfg is None:
            return {
                "kp_x": 0.22,
                "ki_x": 0.0,
                "kd_x": 0.04,
                "kp_y": 0.22,
                "ki_y": 0.0,
                "kd_y": 0.04,
                "deadzone": 30,
                "max_output": 500,
                "reverse_x": True,
                "reverse_y": True,
            }
        return {
            "kp_x": round(float(cfg.kp_x), 4),
            "ki_x": round(float(cfg.ki_x), 4),
            "kd_x": round(float(cfg.kd_x), 4),
            "kp_y": round(float(cfg.kp_y), 4),
            "ki_y": round(float(cfg.ki_y), 4),
            "kd_y": round(float(cfg.kd_y), 4),
            "deadzone": int(cfg.deadzone),
            "max_output": int(cfg.max_output),
            "reverse_x": bool(cfg.reverse_x),
            "reverse_y": bool(cfg.reverse_y),
        }

    def _serialize_thresholds_locked(self) -> dict[str, Any]:
        return {
            "check_interval_sec": round(float(self._check_interval_sec), 3),
            "ebike_conf": round(float(self._ebike_conf), 3),
            "min_brightness": round(float(self._min_brightness), 2),
            "min_sharpness": round(float(self._min_sharpness), 2),
            "enable_align": bool(self._enable_align),
        }


__all__ = [
    "PatrolEngine",
    "VALID_MODES",
    "VALID_OVERLAYS",
    "VALID_RECOGNITION_MODES",
    "VALID_SIM_SCENARIOS",
]
