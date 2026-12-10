"""Configuration management for HKU GEA Corridor Sentinel backend.

Supports environment variable overrides (`SENTINEL_*`), programmatic overrides
from CLI arguments, and clean path resolution relative to the repository root.
"""

from __future__ import annotations

import os
import platform
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    val = raw.strip().lower()
    if val in {"1", "true", "yes", "y", "on"}:
        return True
    if val in {"0", "false", "no", "n", "off"}:
        return False
    return default


def _parse_int(raw: str | None, default: int) -> int:
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


def _parse_optional_int(raw: str | None, default: int | None) -> int | None:
    if raw is None or not raw.strip():
        return default
    val = raw.strip().lower()
    if val in {"auto", "none", "null"}:
        return None
    try:
        return int(val)
    except ValueError:
        return default


def _default_yolo_imgsz() -> int:
    """Auto-select fast 416px inference on ARM/Raspberry Pi 5 and 640px on x86."""
    arch = platform.machine().lower()
    if arch.startswith(("arm", "aarch")):
        return 416
    return 640


def _parse_float(raw: str | None, default: float) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        return float(raw.strip())
    except ValueError:
        return default


def _resolve_project_path(value: str | Path, root: Path = PROJECT_ROOT) -> Path:
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = (root / path).resolve()
    return path


def _default_data_dir() -> Path:
    return (PROJECT_ROOT / "data").resolve()


def _default_frontend_dist_dir() -> Path:
    return (PROJECT_ROOT / "frontend" / "dist").resolve()


@dataclass
class Settings:
    """Runtime configuration for Corridor Sentinel backend services."""

    # Server networking
    host: str = "0.0.0.0"
    port: int = 8000

    # Official HKU GEA ESP32 + 2x STS3215 serial bus configuration
    # `"auto"` probes /dev/serial/by-id/*, /dev/ttyUSB*, /dev/ttyACM* on Pi 5
    serial_port: str = "auto"
    baudrate: int = 115200

    # USB camera capture defaults
    camera_index: int = 0
    frame_width: int = 640
    frame_height: int = 480
    # Requested sensor frame rate; also paces the engine loop and the MJPEG stream.
    # SIGMA-W420 (official kit camera) tops out at 30 FPS in every mode.
    camera_fps: int = 30

    # YOLO model weights & inference resolution (`None` -> auto 416 on ARM/Pi 5, 640 on x86)
    ebike_model_path: str = "best.pt"
    people_model_path: str = "yolo11n.pt"
    yolo_imgsz: int | None = None

    # Simulation override (graceful automatic fallback also applies when HW missing)
    force_sim: bool = False
    # With a real camera, a missing / unloadable YOLO model is a startup error
    # unless this is set (then the UI shows a red "detector disabled" banner).
    allow_no_model: bool = False

    # Admin login for every state-changing /api/* request (status/video stay public).
    auth_enabled: bool = True

    # Patrol rounds: a spot's round counter only advances when the gimbal left
    # the spot and came back at least this many seconds after the last count.
    round_min_interval_sec: float = 30.0
    # Exit obstruction: any object (any class) covering at least this % of an
    # exit spot's safety polygon on two real revisits raises an alert.
    obstruction_min_pct: float = 15.0
    # Vertical look-around at each patrol spot: after the dwell the gimbal tilts
    # +/- this many servo ticks (~0.088 deg/tick) before moving on. 0 disables it.
    pitch_sweep_ticks: int = 300
    pitch_sweep_hold_sec: float = 0.8

    # Persistent storage root (`data/refs`, `data/alerts`, `data/negatives`, `data/logs`)
    data_dir: Path = field(default_factory=_default_data_dir)

    # CV & inspection thresholds
    check_interval_sec: float = 1.0
    ebike_conf: float = 0.40
    min_area_frac: float = 0.03
    min_ebike_overlap: float = 0.15
    min_brightness: float = 35.0
    min_sharpness: float = 25.0
    enable_align: bool = True

    # V3 Flammable Corridor Patrol defaults (`monster maker` team)
    recognition_mode: str = "auto"  # "auto" | "orb" | "aruco"
    repeat_threshold: int = 2       # 2 for stage demo, 3 for 7-day building deploy

    # Project layout paths
    project_root: Path = field(default_factory=lambda: PROJECT_ROOT)
    frontend_dist_dir: Path = field(default_factory=_default_frontend_dist_dir)

    def __post_init__(self) -> None:
        self.project_root = Path(self.project_root).expanduser().resolve()
        self.data_dir = _resolve_project_path(self.data_dir, self.project_root)
        self.frontend_dist_dir = _resolve_project_path(
            self.frontend_dist_dir, self.project_root
        )

    @property
    def refs_dir(self) -> Path:
        return self.data_dir / "refs"

    @property
    def alerts_dir(self) -> Path:
        return self.data_dir / "alerts"

    @property
    def negatives_dir(self) -> Path:
        return self.data_dir / "negatives"

    @property
    def logs_dir(self) -> Path:
        return self.data_dir / "logs"

    def resolve_model_path(self, raw_path: str) -> str:
        """Resolve a local model file relative to project root when present.

        Leaves bare Ultralytics model names (e.g. ``yolo11n.pt``) intact if not
        present locally so Ultralytics can resolve cached/hub weights normally.
        """
        candidate = Path(raw_path).expanduser()
        if candidate.is_absolute():
            return str(candidate)
        project_candidate = (self.project_root / candidate).resolve()
        if project_candidate.exists():
            return str(project_candidate)
        models_candidate = (self.project_root / "models" / candidate).resolve()
        if models_candidate.exists():
            return str(models_candidate)
        return raw_path

    @property
    def auth_file(self) -> Path:
        return self.data_dir / "auth.json"

    @property
    def resolved_ebike_model_path(self) -> str:
        return self.resolve_model_path(self.ebike_model_path)

    @property
    def resolved_people_model_path(self) -> str:
        return self.resolve_model_path(self.people_model_path)

    @property
    def resolved_yolo_imgsz(self) -> int:
        return self.yolo_imgsz if self.yolo_imgsz is not None else _default_yolo_imgsz()

    def ensure_data_dirs(self) -> None:
        """Ensure all expected runtime data subdirectories exist."""
        for directory in (
            self.data_dir,
            self.refs_dir,
            self.alerts_dir,
            self.negatives_dir,
            self.logs_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

    @classmethod
    def from_env(cls, **overrides: Any) -> "Settings":
        """Construct Settings from `SENTINEL_*` environment variables + overrides."""
        env = os.environ

        ebike_model = (
            env.get("SENTINEL_MODEL")
            or env.get("SENTINEL_EBIKE_MODEL")
            or cls.ebike_model_path
        )
        check_interval_raw = env.get("SENTINEL_CHECK_INTERVAL_SEC") or env.get(
            "SENTINEL_CHECK_INTERVAL"
        )
        imgsz_raw = env.get("SENTINEL_IMGSZ") or env.get("SENTINEL_YOLO_IMGSZ")
        data_dir_raw = env.get("SENTINEL_DATA_DIR")
        frontend_dist_raw = env.get("SENTINEL_FRONTEND_DIST")

        base = cls(
            host=env.get("SENTINEL_HOST", cls.host),
            port=_parse_int(env.get("SENTINEL_PORT"), cls.port),
            serial_port=env.get("SENTINEL_SERIAL_PORT", cls.serial_port),
            baudrate=_parse_int(env.get("SENTINEL_BAUDRATE"), cls.baudrate),
            camera_index=_parse_int(env.get("SENTINEL_CAM_INDEX"), cls.camera_index),
            frame_width=_parse_int(env.get("SENTINEL_FRAME_WIDTH"), cls.frame_width),
            frame_height=_parse_int(env.get("SENTINEL_FRAME_HEIGHT"), cls.frame_height),
            camera_fps=max(1, min(120, _parse_int(env.get("SENTINEL_CAMERA_FPS"), cls.camera_fps))),
            ebike_model_path=ebike_model,
            people_model_path=env.get("SENTINEL_PEOPLE_MODEL", cls.people_model_path),
            yolo_imgsz=_parse_optional_int(imgsz_raw, cls.yolo_imgsz),
            force_sim=_parse_bool(env.get("SENTINEL_FORCE_SIM"), cls.force_sim),
            allow_no_model=_parse_bool(env.get("SENTINEL_ALLOW_NO_MODEL"), cls.allow_no_model),
            auth_enabled=_parse_bool(env.get("SENTINEL_AUTH_ENABLED"), cls.auth_enabled),
            round_min_interval_sec=max(
                0.0,
                _parse_float(env.get("SENTINEL_ROUND_MIN_INTERVAL_SEC"), cls.round_min_interval_sec),
            ),
            pitch_sweep_ticks=max(
                0, min(1000, _parse_int(env.get("SENTINEL_PITCH_SWEEP"), cls.pitch_sweep_ticks))
            ),
            pitch_sweep_hold_sec=max(
                0.0, _parse_float(env.get("SENTINEL_PITCH_SWEEP_HOLD_SEC"), cls.pitch_sweep_hold_sec)
            ),
            obstruction_min_pct=max(
                0.0,
                _parse_float(env.get("SENTINEL_OBSTRUCTION_MIN_PCT"), cls.obstruction_min_pct),
            ),
            data_dir=(
                _resolve_project_path(data_dir_raw, PROJECT_ROOT)
                if data_dir_raw
                else _default_data_dir()
            ),
            check_interval_sec=_parse_float(check_interval_raw, cls.check_interval_sec),
            ebike_conf=_parse_float(env.get("SENTINEL_EBIKE_CONF"), cls.ebike_conf),
            min_area_frac=_parse_float(
                env.get("SENTINEL_MIN_AREA_FRAC"), cls.min_area_frac
            ),
            min_ebike_overlap=_parse_float(
                env.get("SENTINEL_MIN_EBIKE_OVERLAP"), cls.min_ebike_overlap
            ),
            min_brightness=_parse_float(
                env.get("SENTINEL_MIN_BRIGHTNESS"), cls.min_brightness
            ),
            min_sharpness=_parse_float(
                env.get("SENTINEL_MIN_SHARPNESS"), cls.min_sharpness
            ),
            enable_align=_parse_bool(env.get("SENTINEL_ENABLE_ALIGN"), cls.enable_align),
            recognition_mode=env.get(
                "SENTINEL_RECOGNITION_MODE", cls.recognition_mode
            ).strip().lower()
            or cls.recognition_mode,
            repeat_threshold=max(
                1,
                _parse_int(env.get("SENTINEL_REPEAT_THRESHOLD"), cls.repeat_threshold),
            ),
            frontend_dist_dir=(
                _resolve_project_path(frontend_dist_raw, PROJECT_ROOT)
                if frontend_dist_raw
                else _default_frontend_dist_dir()
            ),
        )

        clean_overrides = {k: v for k, v in overrides.items() if v is not None}
        if clean_overrides:
            return replace(base, **clean_overrides)
        return base


_ACTIVE_SETTINGS: Settings | None = None


def set_settings(settings: Settings | None) -> None:
    """Register an explicit Settings instance (e.g. parsed by CLI in main.py)."""
    global _ACTIVE_SETTINGS
    _ACTIVE_SETTINGS = settings


def get_settings(**overrides: Any) -> Settings:
    """Return active Settings (or load fresh from `SENTINEL_*` environment vars).

    When ``overrides`` are passed, returns a copy with those fields replaced.
    """
    base = _ACTIVE_SETTINGS if _ACTIVE_SETTINGS is not None else Settings.from_env()
    clean_overrides = {k: v for k, v in overrides.items() if v is not None}
    if clean_overrides:
        return replace(base, **clean_overrides)
    return base


__all__ = ["PROJECT_ROOT", "Settings", "get_settings", "set_settings"]
