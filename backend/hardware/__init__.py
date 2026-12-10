"""Hardware abstraction layer for the HKU GEA Corridor Sentinel gimbal & camera."""

from __future__ import annotations

from typing import Any

from .pid_controller import DEFAULT_INTEGRAL_LIMIT, GimbalPIDController, PIDConfig
from .sts3215_driver import (
    ADDR_EEPROM_LOCK,
    ADDR_MODE,
    ADDR_OFFSET,
    ADDR_TORQUE,
    BAUDRATE,
    CALIB_ACC,
    CALIB_SPEED,
    CALIBRATE_MIDDLE,
    CENTER_POS,
    DEFAULT_PORT,
    MAX_POS,
    MIN_POS,
    RUN_ACC,
    RUN_SPEED,
    SCSERVO_AVAILABLE,
    SERVO_ID_PITCH,
    SERVO_ID_YAW,
    BaseGimbalDriver,
    CalibrationResult,
    CommunicationError,
    MockGimbalDriver,
    ServoFault,
    ServoPose,
    STS3215GimbalDriver,
    clamp_pos,
    create_gimbal_driver,
    decode_offset,
    detect_host_platform,
    discover_serial_ports,
    normalize_load_pct,
    offset_error,
    ticks_to_deg,
)

_CAMERA_EXPORTS = (
    "BaseCamera",
    "USBCameraStream",
    "SyntheticCorridorCamera",
    "create_camera",
)

__all__ = [
    # Servo constants & helpers
    "SERVO_ID_YAW",
    "SERVO_ID_PITCH",
    "BAUDRATE",
    "DEFAULT_PORT",
    "MIN_POS",
    "MAX_POS",
    "CENTER_POS",
    "CALIB_SPEED",
    "CALIB_ACC",
    "RUN_SPEED",
    "RUN_ACC",
    "ADDR_OFFSET",
    "ADDR_MODE",
    "ADDR_TORQUE",
    "ADDR_EEPROM_LOCK",
    "CALIBRATE_MIDDLE",
    "SCSERVO_AVAILABLE",
    "ticks_to_deg",
    "clamp_pos",
    "decode_offset",
    "offset_error",
    "normalize_load_pct",
    "detect_host_platform",
    "discover_serial_ports",
    # Servo drivers & dataclasses
    "CommunicationError",
    "ServoFault",
    "ServoPose",
    "CalibrationResult",
    "BaseGimbalDriver",
    "STS3215GimbalDriver",
    "MockGimbalDriver",
    "create_gimbal_driver",
    # PID controller
    "DEFAULT_INTEGRAL_LIMIT",
    "PIDConfig",
    "GimbalPIDController",
    # Camera exports (lazily re-exported from .camera_capture)
    "BaseCamera",
    "USBCameraStream",
    "SyntheticCorridorCamera",
    "create_camera",
]


def __getattr__(name: str) -> Any:
    """Lazily re-export camera classes from ``.camera_capture`` when requested."""
    if name in _CAMERA_EXPORTS:
        from . import camera_capture

        value = getattr(camera_capture, name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted(set(globals().keys()) | set(__all__))
