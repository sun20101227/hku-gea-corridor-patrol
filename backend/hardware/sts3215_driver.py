"""STS3215 Dual-Axis Serial Bus Servo Driver & Smooth Virtual Simulator.

Faithfully ports the HKU GEA Training AI Workshop hardware register map,
retry/reconnect handling, and safe EEPROM midpoint calibration from
``gimbal_calibration.py`` using ``scservo_sdk`` (``ftservo-python-sdk``).

V2 Raspberry Pi 5 + ESP32 + STS3215 hardening:
- Automatic ``~/gimbal`` & parent-directory ``sys.path`` fallback for ``scservo_sdk``.
- Automatic serial port discovery (``port="auto"`` or fallback when ``/dev/ttyUSB0``
  is absent): probes ``/dev/serial/by-id/*``, ``/dev/ttyUSB*``, ``/dev/ttyACM*``,
  and ``serial.tools.list_ports``.
- Real servo ``ping(1/2)`` bus detection and throttled (~1.5s) ``ReadVolt``,
  ``ReadTemper``, and ``ReadLoad`` health telemetry.
- Safe configurable soft mechanical limits (``yaw_min``, ``yaw_max``, ``pitch_min``,
  ``pitch_max``) clamping every ``move_to``/``jog`` target.
- Automatic host platform identification via ``/proc/device-tree/model``
  (Raspberry Pi 5) with clean cross-platform fallback.

When hardware or ``scservo_sdk`` is unavailable (e.g. dev laptop or offline
demo), :func:`create_gimbal_driver` falls back cleanly to
:class:`MockGimbalDriver`.
"""

from __future__ import annotations

import glob
import logging
import math
import os
import platform
import sys
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable, TypeVar

logger = logging.getLogger(__name__)


def _extend_scservo_search_paths() -> list[str]:
    """Append ``~/gimbal`` and parent directories to ``sys.path`` if present."""
    here = Path(__file__).resolve()
    candidates = [
        Path.home() / "gimbal",
        here.parent.parent.parent,         # workspace root
        here.parent.parent.parent.parent,  # parent of workspace (matches yolotracker.py "..")
        Path.cwd(),
        Path.cwd().parent,
    ]
    added: list[str] = []
    for candidate in candidates:
        try:
            if candidate.is_dir():
                text = str(candidate)
                if text not in sys.path:
                    sys.path.append(text)
                    added.append(text)
        except OSError:
            continue
    return added


def _load_scservo_sdk() -> tuple[int, Any, Any, bool, Exception | None]:
    """Import ``scservo_sdk`` directly or via ``~/gimbal`` & parent fallback paths."""
    try:
        from scservo_sdk import COMM_SUCCESS as _comm_ok, PortHandler as _ph, sms_sts as _sms

        return int(_comm_ok), _ph, _sms, True, None
    except ImportError:
        _extend_scservo_search_paths()
        try:
            from scservo_sdk import COMM_SUCCESS as _comm_ok, PortHandler as _ph, sms_sts as _sms

            return int(_comm_ok), _ph, _sms, True, None
        except ImportError as exc:  # pragma: no cover - optional on non-Pi hosts
            return 0, None, None, False, exc


COMM_SUCCESS, PortHandler, sms_sts, SCSERVO_AVAILABLE, _SCSERVO_IMPORT_ERROR = _load_scservo_sdk()

# Official HKU GEA kit constants (exact match to gimbal_calibration.py)
SERVO_ID_YAW = 1
SERVO_ID_PITCH = 2
BAUDRATE = 115200
DEFAULT_PORT = "/dev/ttyUSB0"
DEVICENAME = DEFAULT_PORT
SIM_PORT_NAME = "SIM-BUS"

MIN_POS = 0
MAX_POS = 4095
CENTER_POS = 2048
CENTER = CENTER_POS
TICKS_PER_REV = 4096

CALIB_SPEED = 500
CALIB_ACC = 50
RUN_SPEED = 2400
RUN_ACC = 150

CENTER_TOLERANCE = 3
POSE_TOLERANCE = 3
CALIBRATION_SETTLE_TIME = 1.0
READ_ATTEMPTS = 3
RETRY_DELAY = 0.3
OFFSET_TOLERANCE = 6
HEALTH_POLL_INTERVAL = 1.5
POSE_CACHE_TTL_SEC = 0.05

# STS3215 register map (decimal addresses)
ADDR_OFFSET = 31        # two-byte nonvolatile position correction (sign-magnitude)
ADDR_MODE = 33          # 0 = position servo mode
ADDR_TORQUE = 40        # 0 = disable, 1 = enable, 128 = firmware midpoint calibration
ADDR_EEPROM_LOCK = 55   # 0 = unlock EEPROM, 1 = lock EEPROM
CALIBRATE_MIDDLE = 128

_USB_SERIAL_HINTS = (
    "cp210",
    "ch340",
    "ch341",
    "ch9102",
    "ftdi",
    "esp32",
    "espressif",
    "silicon_labs",
    "silicon labs",
    "qinheng",
    "wch",
    "usb serial",
    "uart",
    "ttyusb",
    "ttyacm",
)

_T = TypeVar("_T")


class CommunicationError(RuntimeError):
    """Missing or invalid SDK response."""


class ServoFault(RuntimeError):
    """Explicit error reported by a servo."""


def ticks_to_deg(ticks: int) -> float:
    """Convert raw STS3215 ticks (0..4095, center 2048) to degrees (-180..+180)."""
    return (ticks - CENTER_POS) * 360.0 / float(TICKS_PER_REV)


def clamp_pos(value: int | float, lo: int = MIN_POS, hi: int = MAX_POS) -> int:
    """Clamp a servo tick target to the configured inclusive limits."""
    return max(lo, min(hi, int(round(value))))


def decode_offset(raw: int) -> int:
    """Decode STS3215 sign-magnitude offset register (direction at bit 11)."""
    return -(raw & 0x7FF) if (raw & 0x800) else (raw & 0x7FF)


def offset_error(old_raw: int, new_raw: int, before: int, after: int) -> int:
    """Verify offset delta consistency across the single-turn wrap boundary."""
    difference = decode_offset(new_raw) - decode_offset(old_raw) - (before - after)
    return abs((difference + CENTER_POS) % TICKS_PER_REV - CENTER_POS)


def normalize_load_pct(raw_load: int) -> float:
    """Normalize STS3215 ``ReadLoad`` (-1000..+1000 or raw bit-10 sign-magnitude) to ``0..100``%."""
    val = int(raw_load)
    if val > 1023:
        mag = val & 0x3FF
    else:
        mag = abs(val)
    return round(min(100.0, max(0.0, mag / 10.0)), 1)


def detect_host_platform(simulated: bool = False) -> str:
    """Identify host board via ``/proc/device-tree/model`` (Raspberry Pi 5) or OS platform."""
    model_path = Path("/proc/device-tree/model")
    try:
        if model_path.is_file():
            raw = (
                model_path.read_bytes()
                .replace(b"\x00", b"")
                .decode("utf-8", errors="ignore")
                .strip()
            )
            if raw:
                return f"{raw} (Sim)" if simulated else raw
    except OSError:
        pass

    system = platform.system()
    machine = platform.machine().lower()
    if system == "Linux":
        arch = "ARM64" if machine in ("aarch64", "arm64") else (machine.upper() or "x86_64")
        return f"Linux {arch} (Sim)" if simulated else f"Linux {arch}"
    if system == "Windows":
        return "Windows Dev (Sim)" if simulated else "Windows Dev"
    if system == "Darwin":
        arch = "Apple Silicon" if machine in ("arm64", "aarch64") else (machine or "Intel")
        return f"macOS {arch} (Sim)" if simulated else f"macOS {arch}"
    label = system or "Unknown Host"
    return f"{label} (Sim)" if simulated else label


def _is_preferred_usb_serial(name: str, desc: str = "") -> bool:
    haystack = f"{name} {desc}".lower()
    return any(hint in haystack for hint in _USB_SERIAL_HINTS)


def discover_serial_ports(preferred_port: str | None = None) -> list[str]:
    """Discover candidate ESP32/STS3215 USB serial ports in priority order.

    Probes ``/dev/serial/by-id/*``, ``/dev/ttyUSB*``, ``/dev/ttyACM*``, and
    ``serial.tools.list_ports`` (filtering out unrelated non-USB system UARTs).
    """
    candidates: list[str] = []
    seen_realpaths: set[str] = set()

    def _add(port_path: str) -> None:
        if not port_path:
            return
        try:
            key = (
                os.path.realpath(port_path)
                if port_path.startswith("/") and os.path.exists(port_path)
                else port_path
            )
        except OSError:
            key = port_path
        if key not in seen_realpaths:
            seen_realpaths.add(key)
            candidates.append(port_path)

    requested = (preferred_port or "").strip()
    is_auto = (not requested) or (requested.lower() == "auto")

    # 1. If an explicit port exists (or is a Windows COM port), try it first.
    if not is_auto:
        if os.name == "nt" and requested.upper().startswith("COM"):
            _add(requested)
        elif os.path.exists(requested):
            _add(requested)

    # 2. Linux / Raspberry Pi 5 udev & USB-serial device nodes.
    if os.name != "nt":
        by_id = sorted(glob.glob("/dev/serial/by-id/*"))
        # Prefer ESP32 / CH340 / CP210x / FTDI adapters first.
        for path in sorted(by_id, key=lambda p: (0 if _is_preferred_usb_serial(p) else 1, p)):
            _add(path)
        for pattern in ("/dev/ttyUSB*", "/dev/ttyACM*"):
            for path in sorted(glob.glob(pattern)):
                _add(path)

    # 3. Cross-platform pyserial port enumeration (USB serial devices prioritized).
    try:
        from serial.tools import list_ports  # type: ignore[import-untyped]

        ports = list(list_ports.comports())
        usb_ports = []
        for info in ports:
            device = getattr(info, "device", "") or ""
            desc = " ".join(
                str(getattr(info, attr, "") or "")
                for attr in ("description", "manufacturer", "product", "hwid")
            )
            has_usb_id = getattr(info, "vid", None) is not None
            is_usb_name = any(tok in device.lower() for tok in ("ttyusb", "ttyacm", "cu.usb", "com"))
            if has_usb_id or is_usb_name:
                priority = 0 if _is_preferred_usb_serial(device, desc) else 1
                usb_ports.append((priority, device))
        for _, device in sorted(usb_ports):
            _add(device)
    except Exception:
        pass

    # 4. Keep explicit non-auto path as final fallback (supports virtual/mocked ports).
    if not is_auto:
        _add(requested)

    return candidates


def _wrap_signed_offset(offset: int) -> int:
    """Wrap an integer offset into the STS3215 sign-magnitude range [-2047, 2047]."""
    wrapped = (offset + CENTER_POS) % TICKS_PER_REV - CENTER_POS
    if wrapped == -CENTER_POS:
        return -2047
    return wrapped


def _parse_axis(axis: str) -> str | None:
    if not isinstance(axis, str):
        return None
    norm = axis.strip().lower()
    return norm if norm in ("both", "yaw", "pitch") else None


def _resolve_limits(
    limits: tuple[int, int],
    min_override: int | None,
    max_override: int | None,
    name: str,
) -> tuple[int, int]:
    lo = int(limits[0]) if min_override is None else int(min_override)
    hi = int(limits[1]) if max_override is None else int(max_override)
    if not (MIN_POS <= lo <= hi <= MAX_POS):
        raise ValueError(
            f"Invalid {name} limits ({lo}, {hi}); must be ordered within {MIN_POS}..{MAX_POS}"
        )
    return lo, hi


@dataclass
class ServoPose:
    """Current 2-axis gimbal telemetry snapshot (V1 core + V2 Pi 5/STS3215 health)."""

    yaw: int
    pitch: int
    yaw_deg: float
    pitch_deg: float
    connected: bool
    simulated: bool
    torque_enabled: bool
    moving: bool
    last_error: str | None = None
    port: str = DEFAULT_PORT
    detected_ids: list[int] = field(default_factory=list)
    yaw_voltage_v: float = 12.0
    pitch_voltage_v: float = 12.0
    yaw_temp_c: int = 34
    pitch_temp_c: int = 35
    yaw_load_pct: float = 0.0
    pitch_load_pct: float = 0.0
    host_platform: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class CalibrationResult:
    """Result of an STS3215 EEPROM (or simulated) midpoint calibration."""

    ok: bool
    yaw: int
    pitch: int
    yaw_offset: int
    pitch_offset: int
    message: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class BaseGimbalDriver(ABC):
    """Thread-safe abstract base class for real and simulated 2-axis gimbals."""

    def __init__(
        self,
        yaw_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        pitch_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        yaw_min: int | None = None,
        yaw_max: int | None = None,
        pitch_min: int | None = None,
        pitch_max: int | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self.yaw_limits: tuple[int, int] = _resolve_limits(yaw_limits, yaw_min, yaw_max, "yaw")
        self.pitch_limits: tuple[int, int] = _resolve_limits(
            pitch_limits, pitch_min, pitch_max, "pitch"
        )

    @property
    def yaw_min(self) -> int:
        return self.yaw_limits[0]

    @property
    def yaw_max(self) -> int:
        return self.yaw_limits[1]

    @property
    def pitch_min(self) -> int:
        return self.pitch_limits[0]

    @property
    def pitch_max(self) -> int:
        return self.pitch_limits[1]

    def set_soft_limits(
        self,
        yaw_min: int | None = None,
        yaw_max: int | None = None,
        pitch_min: int | None = None,
        pitch_max: int | None = None,
    ) -> tuple[tuple[int, int], tuple[int, int]]:
        """Safely update soft mechanical limits at runtime."""
        with self._lock:
            new_yaw = _resolve_limits(self.yaw_limits, yaw_min, yaw_max, "yaw")
            new_pitch = _resolve_limits(self.pitch_limits, pitch_min, pitch_max, "pitch")
            self.yaw_limits = new_yaw
            self.pitch_limits = new_pitch
            return self.yaw_limits, self.pitch_limits

    def __enter__(self) -> BaseGimbalDriver:
        self.connect()
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    @abstractmethod
    def connect(self) -> bool:
        """Open connection to gimbal hardware or initialize simulation."""

    @abstractmethod
    def close(self) -> None:
        """Release serial port or stop simulation cleanly."""

    @abstractmethod
    def get_pose(self, force: bool = False) -> ServoPose:
        """Return latest 2-axis pose telemetry."""

    @abstractmethod
    def move_to(
        self,
        yaw: int | None = None,
        pitch: int | None = None,
        speed: int = 1200,
        acc: int = 100,
    ) -> ServoPose:
        """Command non-blocking movement toward target yaw/pitch ticks."""

    @abstractmethod
    def jog(
        self,
        delta_yaw: int = 0,
        delta_pitch: int = 0,
        speed: int = 500,
        acc: int = 50,
    ) -> ServoPose:
        """Incrementally step yaw and/or pitch relative to current pose."""

    @abstractmethod
    def center(self) -> ServoPose:
        """Return both axes to center position (2048, 2048) within soft limits."""

    @abstractmethod
    def set_torque(self, enabled: bool) -> bool:
        """Enable or disable holding torque on both servos."""

    @abstractmethod
    def calibrate_midpoint(
        self,
        axis: str = "both",
        confirm_token: str = "",
    ) -> CalibrationResult:
        """Set current mechanical position as midpoint (2048).

        MUST reject unless ``confirm_token == "YES"``.
        """


class STS3215GimbalDriver(BaseGimbalDriver):
    """Real USB-C ESP32 + 2x Feetech STS3215 serial bus servo driver."""

    def __init__(
        self,
        port: str = DEFAULT_PORT,
        baudrate: int = BAUDRATE,
        yaw_id: int = SERVO_ID_YAW,
        pitch_id: int = SERVO_ID_PITCH,
        yaw_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        pitch_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        yaw_min: int | None = None,
        yaw_max: int | None = None,
        pitch_min: int | None = None,
        pitch_max: int | None = None,
        health_poll_interval: float = HEALTH_POLL_INTERVAL,
        pose_cache_ttl_sec: float = POSE_CACHE_TTL_SEC,
    ) -> None:
        super().__init__(
            yaw_limits=yaw_limits,
            pitch_limits=pitch_limits,
            yaw_min=yaw_min,
            yaw_max=yaw_max,
            pitch_min=pitch_min,
            pitch_max=pitch_max,
        )

        self._requested_port: str = port or "auto"
        self.port_name: str = port or DEFAULT_PORT
        self.baudrate: int = int(baudrate)
        self.yaw_id: int = int(yaw_id)
        self.pitch_id: int = int(pitch_id)
        self._health_poll_interval: float = max(0.2, float(health_poll_interval))
        self._pose_cache_ttl_sec: float = max(0.0, float(pose_cache_ttl_sec))
        self._host_platform: str = detect_host_platform(simulated=False)

        self._port_handler: Any = None
        self._packet_handler: Any = None
        self._connected: bool = False
        self._torque_enabled: bool = True
        self._yaw: int = CENTER_POS
        self._pitch: int = CENTER_POS
        self._moving: bool = False
        self._last_error: str | None = None

        # V2 bus & servo health telemetry
        self._detected_ids: list[int] = []
        self._yaw_voltage_v: float = 12.0
        self._pitch_voltage_v: float = 12.0
        self._yaw_temp_c: int = 34
        self._pitch_temp_c: int = 35
        self._yaw_load_pct: float = 0.0
        self._pitch_load_pct: float = 0.0
        self._last_health_poll: float = 0.0
        self._last_pose_poll: float = 0.0

    def _build_pose(self) -> ServoPose:
        return ServoPose(
            yaw=self._yaw,
            pitch=self._pitch,
            yaw_deg=ticks_to_deg(self._yaw),
            pitch_deg=ticks_to_deg(self._pitch),
            connected=self._connected,
            simulated=False,
            torque_enabled=self._torque_enabled,
            moving=self._moving,
            last_error=self._last_error,
            port=self.port_name,
            detected_ids=list(self._detected_ids),
            yaw_voltage_v=self._yaw_voltage_v,
            pitch_voltage_v=self._pitch_voltage_v,
            yaw_temp_c=self._yaw_temp_c,
            pitch_temp_c=self._pitch_temp_c,
            yaw_load_pct=self._yaw_load_pct,
            pitch_load_pct=self._pitch_load_pct,
            host_platform=self._host_platform,
        )

    def _ping_servo(self, servo_id: int) -> bool:
        """Ping a single STS3215 ID via ``packet.ping`` (or mode read fallback)."""
        if self._packet_handler is None:
            return False
        ping_fn = getattr(self._packet_handler, "ping", None)
        if callable(ping_fn):
            try:
                resp = ping_fn(servo_id)
                if isinstance(resp, tuple):
                    if len(resp) >= 3:
                        _, comm_res, err = resp[0], resp[1], resp[2]
                        return comm_res == COMM_SUCCESS and err == 0
                    if len(resp) == 2:
                        comm_res, err = resp[0], resp[1]
                        return comm_res == COMM_SUCCESS and err == 0
                return bool(resp)
            except (CommunicationError, ServoFault, OSError, RuntimeError):
                return False
        # Fallback when packet wrapper doesn't implement ping()
        try:
            self._read_register(servo_id, ADDR_MODE)
            return True
        except (CommunicationError, ServoFault, OSError, RuntimeError):
            return False

    def _poll_health_telemetry(self, force: bool = False) -> None:
        """Read STS3215 voltage, temperature, and load safely (throttled ~1.5s)."""
        if not self._packet_handler:
            return
        now = time.monotonic()
        if not force and (now - self._last_health_poll) < self._health_poll_interval:
            return
        self._last_health_poll = now

        read_volt = getattr(self._packet_handler, "ReadVolt", None)
        read_temper = getattr(self._packet_handler, "ReadTemper", None)
        read_load = getattr(self._packet_handler, "ReadLoad", None)

        for servo_id, is_yaw in ((self.yaw_id, True), (self.pitch_id, False)):
            if callable(read_volt):
                try:
                    raw_v, comm_res, err = read_volt(servo_id)
                    if comm_res == COMM_SUCCESS and err == 0:
                        volts = round(float(raw_v) / 10.0, 2)
                        if is_yaw:
                            self._yaw_voltage_v = volts
                        else:
                            self._pitch_voltage_v = volts
                except Exception:
                    pass

            if callable(read_temper):
                try:
                    raw_t, comm_res, err = read_temper(servo_id)
                    if comm_res == COMM_SUCCESS and err == 0:
                        temp_c = int(round(float(raw_t)))
                        if is_yaw:
                            self._yaw_temp_c = temp_c
                        else:
                            self._pitch_temp_c = temp_c
                except Exception:
                    pass

            if callable(read_load):
                try:
                    raw_l, comm_res, err = read_load(servo_id)
                    if comm_res == COMM_SUCCESS and err == 0:
                        load_pct = normalize_load_pct(raw_l)
                        if is_yaw:
                            self._yaw_load_pct = load_pct
                        else:
                            self._pitch_load_pct = load_pct
                except Exception:
                    pass

    def _connect_candidate_port(self, port_candidate: str) -> None:
        """Open a single serial port candidate, ping servos, and read initial state."""
        port_handler = PortHandler(port_candidate)
        packet_handler = sms_sts(port_handler)
        packet_handler.calibration_baudrate = self.baudrate

        try:
            if not port_handler.openPort():
                raise CommunicationError(f"Failed to open serial port {port_candidate}")
            if not port_handler.setBaudRate(self.baudrate):
                raise CommunicationError(
                    f"Failed to set baudrate {self.baudrate} on {port_candidate}"
                )

            self.port_name = port_candidate
            self._port_handler = port_handler
            self._packet_handler = packet_handler

            # Ping both STS3215 servos on the serial bus (matches ESP32 OLED "Detected: 1 2")
            detected: list[int] = []
            for servo_id in (self.yaw_id, self.pitch_id):
                if self._ping_servo(servo_id):
                    detected.append(servo_id)
            self._detected_ids = detected

            if len(detected) < 2:
                missing = [sid for sid in (self.yaw_id, self.pitch_id) if sid not in detected]
                raise CommunicationError(
                    f"STS3215 servo(s) {missing} did not respond to ping on {port_candidate} "
                    f"(detected={detected})"
                )

            # Verify both servos are in position mode (ADDR_MODE == 0)
            for servo_id in (self.yaw_id, self.pitch_id):
                mode = self._read_register(servo_id, ADDR_MODE)
                if mode != 0:
                    raise RuntimeError(f"Servo {servo_id}: not in position mode (mode={mode})")

            self._yaw = self._read_position(self.yaw_id)
            self._pitch = self._read_position(self.pitch_id)
            moving_yaw = self._read_moving(self.yaw_id)
            moving_pitch = self._read_moving(self.pitch_id)
            self._moving = bool(moving_yaw or moving_pitch)

            torque_yaw = self._read_register(self.yaw_id, ADDR_TORQUE)
            torque_pitch = self._read_register(self.pitch_id, ADDR_TORQUE)
            self._torque_enabled = bool(torque_yaw and torque_pitch)

            # Initial forced health telemetry read (voltage / temp / load)
            self._poll_health_telemetry(force=True)
            self._last_pose_poll = 0.0
        except Exception:
            self._packet_handler = None
            self._port_handler = None
            try:
                port_handler.closePort()
            except (OSError, AttributeError):
                pass
            raise

    def connect(self) -> bool:
        with self._lock:
            if self._connected and self._port_handler is not None and self._packet_handler is not None:
                return True

            if PortHandler is None or sms_sts is None:
                self._last_error = f"scservo_sdk unavailable: {_SCSERVO_IMPORT_ERROR}"
                self._connected = False
                return False

            candidates = discover_serial_ports(self._requested_port)
            if not candidates:
                self._last_error = (
                    f"No serial ports found for '{self._requested_port}' "
                    "(checked /dev/serial/by-id, /dev/ttyUSB*, /dev/ttyACM*, list_ports)"
                )
                self._connected = False
                self._detected_ids = []
                logger.warning("STS3215 connect failed: %s", self._last_error)
                return False

            errors: list[str] = []
            for candidate in candidates:
                try:
                    self._connect_candidate_port(candidate)
                    self._connected = True
                    self._last_error = None
                    logger.info(
                        "Connected to STS3215 gimbal on %s @ %d baud (ids=%s, yaw=%d, pitch=%d, V=%.1f/%.1fV)",
                        self.port_name,
                        self.baudrate,
                        self._detected_ids,
                        self._yaw,
                        self._pitch,
                        self._yaw_voltage_v,
                        self._pitch_voltage_v,
                    )
                    return True
                except Exception as exc:
                    errors.append(f"{candidate}: {exc}")
                    logger.debug("STS3215 candidate port %s failed: %s", candidate, exc)

            self._connected = False
            self._packet_handler = None
            self._port_handler = None
            self._last_error = "; ".join(errors) if errors else "Failed to connect to STS3215 bus"
            logger.warning("STS3215 connect failed (%s)", self._last_error)
            return False

    def close(self) -> None:
        with self._lock:
            port_handler = self._port_handler
            self._port_handler = None
            self._packet_handler = None
            self._connected = False
            self._moving = False
            self._last_pose_poll = 0.0
            if port_handler is not None:
                try:
                    port_handler.closePort()
                except (OSError, AttributeError) as exc:
                    logger.warning("Serial port close warning: %s", exc)

    # --- Low-level SDK helpers (faithful port of gimbal_calibration.py) ---

    def _check(self, servo_id: int, result: int, error: int, action: str) -> None:
        if result != COMM_SUCCESS:
            raise CommunicationError(
                f"Servo {servo_id}: {action}: {self._packet_handler.getTxRxResult(result)}"
            )
        if error:
            raise ServoFault(
                f"Servo {servo_id}: {action}: {self._packet_handler.getRxPacketError(error)}"
            )

    def _reconnect(self) -> None:
        """Reopen the existing port object without sending servo commands."""
        if self._packet_handler is None:
            raise CommunicationError("Serial port not initialized")
        port = self._packet_handler.portHandler
        logger.warning("Reconnecting serial port %s (no movement commands)...", self.port_name)
        if getattr(port, "is_open", True):
            port.closePort()
        time.sleep(RETRY_DELAY)
        baudrate = getattr(self._packet_handler, "calibration_baudrate", self.baudrate)
        if not port.setBaudRate(baudrate):
            raise CommunicationError("Could not reopen serial port at configured baud rate")
        # A failed SDK transaction can leave this software flag set.
        if hasattr(port, "is_using"):
            port.is_using = False
        time.sleep(RETRY_DELAY)

    def _retry_read(self, action: Callable[[], _T]) -> _T:
        """Retry only communication/transport failures, not explicit servo faults."""
        last: Exception | None = None
        for attempt in range(1, READ_ATTEMPTS + 1):
            try:
                if attempt == READ_ATTEMPTS:
                    self._reconnect()
                return action()
            except (CommunicationError, OSError) as exc:
                last = exc
                logger.warning("Read attempt %d/%d: %s", attempt, READ_ATTEMPTS, exc)
                if attempt < READ_ATTEMPTS:
                    time.sleep(RETRY_DELAY)
        raise CommunicationError(f"Readback failed after {READ_ATTEMPTS} attempts: {last}") from last

    def _read_position(self, servo_id: int) -> int:
        def read() -> int:
            pos, result, error = self._packet_handler.ReadPos(servo_id)
            self._check(servo_id, result, error, "read position")
            return int(pos)

        pos = self._retry_read(read)
        if not MIN_POS <= pos <= MAX_POS:
            raise RuntimeError(f"Servo {servo_id}: position {pos} outside single-turn range")
        return pos

    def _read_moving(self, servo_id: int) -> bool:
        def read() -> bool:
            moving, result, error = self._packet_handler.ReadMoving(servo_id)
            self._check(servo_id, result, error, "read moving flag")
            return bool(moving)

        return self._retry_read(read)

    def _read_register(self, servo_id: int, address: int, size: int = 1) -> int:
        read_fn = (
            self._packet_handler.read1ByteTxRx
            if size == 1
            else self._packet_handler.read2ByteTxRx
        )

        def attempt() -> int:
            value, result, error = read_fn(servo_id, address)
            self._check(servo_id, result, error, f"read register {address}")
            return int(value)

        return self._retry_read(attempt)

    def _write_register(self, servo_id: int, address: int, value: int) -> None:
        result, error = self._packet_handler.write1ByteTxRx(servo_id, address, value)
        self._check(servo_id, result, error, f"write register {address} = {value}")

    def _write_pos_ex(self, servo_id: int, target: int, speed: int, acc: int) -> None:
        """Write goal position with one transport-only reconnect retry."""
        last_exc: Exception | None = None
        for attempt in range(2):
            try:
                result, error = self._packet_handler.WritePosEx(servo_id, target, speed, acc)
                self._check(servo_id, result, error, "move")
                return
            except (CommunicationError, OSError) as exc:
                last_exc = exc
                if attempt == 0:
                    logger.warning("Servo %d move failed (%s); reconnecting once...", servo_id, exc)
                    self._reconnect()
        assert last_exc is not None
        raise last_exc

    def _stationary_position(self, servo_id: int, timeout: float = 3.0) -> int:
        """Require stopped servo and stable actual encoder readings."""
        deadline = time.monotonic() + timeout
        previous: int | None = None
        while time.monotonic() < deadline:
            pos = self._read_position(servo_id)
            moving = self._read_moving(servo_id)
            if not moving and previous is not None and abs(pos - previous) <= POSE_TOLERANCE:
                return pos
            previous = pos if not moving else None
            time.sleep(0.1)
        raise RuntimeError(f"Servo {servo_id}: not stationary; calibration aborted")

    def _set_lock(self, servo_id: int, desired: int) -> None:
        """A lock/unlock write is idempotent; verify before any repeat."""
        for attempt in range(1, READ_ATTEMPTS + 1):
            try:
                self._write_register(servo_id, ADDR_EEPROM_LOCK, desired)
            except (CommunicationError, OSError) as exc:
                logger.warning(
                    "Servo %d: lock write acknowledgement uncertain: %s", servo_id, exc
                )
            time.sleep(0.1)
            if self._read_register(servo_id, ADDR_EEPROM_LOCK) == desired:
                return
            if attempt < READ_ATTEMPTS:
                time.sleep(RETRY_DELAY)
        raise RuntimeError(f"Servo {servo_id}: EEPROM lock state {desired} not verified")

    def _calibrate_middle_axis(self, servo_id: int, expected_position: int) -> tuple[int, int]:
        """One midpoint write at most; verify even after a missing acknowledgement."""
        if self._read_register(servo_id, ADDR_MODE) != 0:
            raise RuntimeError(f"Servo {servo_id}: not in position mode")

        old_offset = self._read_register(servo_id, ADDR_OFFSET, 2)
        before = self._stationary_position(servo_id)
        if abs(before - expected_position) > POSE_TOLERANCE:
            raise RuntimeError(
                f"Servo {servo_id}: pose changed since confirmation; not calibrated"
            )

        uncertain = False
        pre_write = before
        try:
            self._set_lock(servo_id, 0)
            pre_write = self._stationary_position(servo_id)
            if abs(pre_write - before) > POSE_TOLERANCE:
                raise RuntimeError(f"Servo {servo_id}: pose changed while unlocking")
            try:
                self._write_register(servo_id, ADDR_TORQUE, CALIBRATE_MIDDLE)
            except (CommunicationError, OSError) as exc:
                uncertain = True
                logger.warning(
                    "Servo %d: calibration acknowledgement uncertain (%s); verifying instead of repeating.",
                    servo_id,
                    exc,
                )
            finally:
                # Even on an invalid reply or explicit fault, let firmware settle.
                time.sleep(CALIBRATION_SETTLE_TIME)
        finally:
            try:
                self._set_lock(servo_id, 1)
            except (RuntimeError, OSError, KeyboardInterrupt) as exc:
                logger.error(
                    "WARNING: Servo %d EEPROM lock could not be verified: %s", servo_id, exc
                )
                raise

        new_offset = self._read_register(servo_id, ADDR_OFFSET, 2)
        after = self._stationary_position(servo_id)
        logger.info(
            "Servo %d calibrated: pos %d -> %d; offset %d -> %d (raw 0x%04x -> 0x%04x)",
            servo_id,
            before,
            after,
            decode_offset(old_offset),
            decode_offset(new_offset),
            old_offset,
            new_offset,
        )

        if abs(after - CENTER_POS) > CENTER_TOLERANCE:
            raise RuntimeError(
                f"Servo {servo_id}: midpoint {after} not near {CENTER_POS}; do not retry blindly"
            )
        if uncertain and offset_error(old_offset, new_offset, pre_write, after) > OFFSET_TOLERANCE:
            raise RuntimeError(f"Servo {servo_id}: offset change inconsistent with encoder change")
        if uncertain and new_offset == old_offset:
            raise RuntimeError(
                f"Servo {servo_id}: acknowledgement lost and offset unchanged; write not verified"
            )
        return after, decode_offset(new_offset)

    # --- Public BaseGimbalDriver interface ---

    def get_pose(self, force: bool = False) -> ServoPose:
        with self._lock:
            if not self._connected or self._packet_handler is None:
                if self._last_error is None:
                    self._last_error = "Serial driver not connected"
                return self._build_pose()

            now = time.monotonic()
            if (
                not force
                and self._pose_cache_ttl_sec > 0.0
                and self._last_pose_poll > 0.0
                and (now - self._last_pose_poll) < self._pose_cache_ttl_sec
            ):
                return self._build_pose()

            try:
                yaw = self._read_position(self.yaw_id)
                pitch = self._read_position(self.pitch_id)
                moving_yaw = self._read_moving(self.yaw_id)
                moving_pitch = self._read_moving(self.pitch_id)
                self._yaw = yaw
                self._pitch = pitch
                self._moving = bool(moving_yaw or moving_pitch)
                self._last_error = None
                self._poll_health_telemetry(force=False)
            except (CommunicationError, ServoFault, RuntimeError, OSError) as exc:
                self._last_error = str(exc)
                logger.warning("STS3215 get_pose error: %s", exc)
            finally:
                self._last_pose_poll = time.monotonic()

            return self._build_pose()

    def move_to(
        self,
        yaw: int | None = None,
        pitch: int | None = None,
        speed: int = 1200,
        acc: int = 100,
    ) -> ServoPose:
        with self._lock:
            if not self._connected or self._packet_handler is None:
                self._last_error = "Serial driver not connected"
                return self._build_pose()

            clamped_speed = max(0, min(MAX_POS, int(speed)))
            clamped_acc = max(0, min(255, int(acc)))

            try:
                moved = False
                if yaw is not None:
                    target_yaw = clamp_pos(yaw, *self.yaw_limits)
                    self._write_pos_ex(self.yaw_id, target_yaw, clamped_speed, clamped_acc)
                    self._yaw = target_yaw
                    moved = True
                if pitch is not None:
                    target_pitch = clamp_pos(pitch, *self.pitch_limits)
                    self._write_pos_ex(self.pitch_id, target_pitch, clamped_speed, clamped_acc)
                    self._pitch = target_pitch
                    moved = True

                if moved:
                    self._torque_enabled = True
                    self._moving = True
                    self._last_pose_poll = 0.0
                self._last_error = None
            except (CommunicationError, ServoFault, RuntimeError, OSError) as exc:
                self._last_error = str(exc)
                logger.warning("STS3215 move_to error: %s", exc)

            return self._build_pose()

    def jog(
        self,
        delta_yaw: int = 0,
        delta_pitch: int = 0,
        speed: int = 500,
        acc: int = 50,
    ) -> ServoPose:
        with self._lock:
            pose = self.get_pose(force=True)
            if not self._connected:
                return pose
            if delta_yaw == 0 and delta_pitch == 0:
                return pose

            target_yaw = (
                clamp_pos(pose.yaw + delta_yaw, *self.yaw_limits) if delta_yaw != 0 else None
            )
            target_pitch = (
                clamp_pos(pose.pitch + delta_pitch, *self.pitch_limits)
                if delta_pitch != 0
                else None
            )
            return self.move_to(yaw=target_yaw, pitch=target_pitch, speed=speed, acc=acc)

    def center(self) -> ServoPose:
        return self.move_to(
            yaw=CENTER_POS,
            pitch=CENTER_POS,
            speed=CALIB_SPEED,
            acc=CALIB_ACC,
        )

    def set_torque(self, enabled: bool) -> bool:
        with self._lock:
            if not self._connected or self._packet_handler is None:
                self._last_error = "Serial driver not connected"
                return False

            value = 1 if enabled else 0
            try:
                for servo_id in (self.yaw_id, self.pitch_id):
                    self._write_register(servo_id, ADDR_TORQUE, value)
                self._torque_enabled = bool(enabled)
                self._last_pose_poll = 0.0
                if not enabled:
                    self._moving = False
                    self._yaw_load_pct = 0.0
                    self._pitch_load_pct = 0.0
                self._last_error = None
                return True
            except (CommunicationError, ServoFault, RuntimeError, OSError) as exc:
                self._last_error = str(exc)
                logger.warning("STS3215 set_torque(%s) failed: %s", enabled, exc)
                return False

    def calibrate_midpoint(
        self,
        axis: str = "both",
        confirm_token: str = "",
    ) -> CalibrationResult:
        with self._lock:
            # Strict safety guard before any register read or EEPROM write.
            if confirm_token != "YES":
                return CalibrationResult(
                    ok=False,
                    yaw=self._yaw,
                    pitch=self._pitch,
                    yaw_offset=0,
                    pitch_offset=0,
                    message=(
                        "Calibration rejected: confirm_token must equal 'YES'. "
                        "No EEPROM registers changed."
                    ),
                )

            axis_norm = _parse_axis(axis)
            if axis_norm is None:
                return CalibrationResult(
                    ok=False,
                    yaw=self._yaw,
                    pitch=self._pitch,
                    yaw_offset=0,
                    pitch_offset=0,
                    message=f"Invalid axis '{axis}'. Expected 'both', 'yaw', or 'pitch'.",
                )

            if not self._connected or self._packet_handler is None:
                return CalibrationResult(
                    ok=False,
                    yaw=self._yaw,
                    pitch=self._pitch,
                    yaw_offset=0,
                    pitch_offset=0,
                    message="Calibration failed: STS3215 serial driver is not connected.",
                )

            if axis_norm == "both":
                target_ids: tuple[int, ...] = (self.yaw_id, self.pitch_id)
            elif axis_norm == "yaw":
                target_ids = (self.yaw_id,)
            else:
                target_ids = (self.pitch_id,)

            completed: list[int] = []
            try:
                # Preflight all selected axes before modifying any servo EEPROM.
                before: dict[int, int] = {}
                for servo_id in target_ids:
                    if self._read_register(servo_id, ADDR_MODE) != 0:
                        raise RuntimeError(f"Servo {servo_id}: not in position mode")
                    before[servo_id] = self._stationary_position(servo_id)

                for servo_id in target_ids:
                    self._calibrate_middle_axis(servo_id, before[servo_id])
                    completed.append(servo_id)

                # Confirm the final pose of every selected axis after all writes.
                for servo_id in target_ids:
                    pos = self._stationary_position(servo_id)
                    if abs(pos - CENTER_POS) > CENTER_TOLERANCE:
                        raise RuntimeError(
                            f"Servo {servo_id}: final midpoint check failed ({pos})"
                        )

                # Read back final state for both axes.
                self._yaw = self._read_position(self.yaw_id)
                self._pitch = self._read_position(self.pitch_id)
                self._moving = False
                yaw_offset = decode_offset(self._read_register(self.yaw_id, ADDR_OFFSET, 2))
                pitch_offset = decode_offset(self._read_register(self.pitch_id, ADDR_OFFSET, 2))
                self._last_error = None
                self._poll_health_telemetry(force=True)
                self._last_pose_poll = 0.0

                return CalibrationResult(
                    ok=True,
                    yaw=self._yaw,
                    pitch=self._pitch,
                    yaw_offset=yaw_offset,
                    pitch_offset=pitch_offset,
                    message=(
                        f"EEPROM midpoint calibration verified for '{axis_norm}' "
                        f"(yaw={self._yaw} offset={yaw_offset}, pitch={self._pitch} offset={pitch_offset})."
                    ),
                )
            except (CommunicationError, ServoFault, RuntimeError, OSError) as exc:
                self._last_error = str(exc)
                yaw_offset = 0
                pitch_offset = 0
                try:
                    yaw_offset = decode_offset(self._read_register(self.yaw_id, ADDR_OFFSET, 2))
                    pitch_offset = decode_offset(self._read_register(self.pitch_id, ADDR_OFFSET, 2))
                except Exception:
                    pass
                return CalibrationResult(
                    ok=False,
                    yaw=self._yaw,
                    pitch=self._pitch,
                    yaw_offset=yaw_offset,
                    pitch_offset=pitch_offset,
                    message=(
                        f"Calibration not fully verified (completed={completed}): {exc}. "
                        "Inspect the gimbal and read back both servos before moving."
                    ),
                )


class MockGimbalDriver(BaseGimbalDriver):
    """Smooth non-blocking time-interpolated virtual 2-axis STS3215 gimbal."""

    def __init__(
        self,
        yaw_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        pitch_limits: tuple[int, int] = (MIN_POS, MAX_POS),
        initial_yaw: int = CENTER_POS,
        initial_pitch: int = CENTER_POS,
        yaw_min: int | None = None,
        yaw_max: int | None = None,
        pitch_min: int | None = None,
        pitch_max: int | None = None,
    ) -> None:
        super().__init__(
            yaw_limits=yaw_limits,
            pitch_limits=pitch_limits,
            yaw_min=yaw_min,
            yaw_max=yaw_max,
            pitch_min=pitch_min,
            pitch_max=pitch_max,
        )

        start_yaw = float(clamp_pos(initial_yaw, *self.yaw_limits))
        start_pitch = float(clamp_pos(initial_pitch, *self.pitch_limits))
        now = time.monotonic()

        self._connected: bool = True
        self._torque_enabled: bool = True
        self._last_error: str | None = None
        self._host_platform: str = detect_host_platform(simulated=True)
        self._t_boot: float = now

        # Per-axis cubic ease-in-out trajectory state
        self._yaw_pos: float = start_yaw
        self._yaw_start: float = start_yaw
        self._yaw_target: float = start_yaw
        self._yaw_t0: float = now
        self._yaw_duration: float = 0.0
        self._yaw_norm_vel: float = 0.0

        self._pitch_pos: float = start_pitch
        self._pitch_start: float = start_pitch
        self._pitch_target: float = start_pitch
        self._pitch_t0: float = now
        self._pitch_duration: float = 0.0
        self._pitch_norm_vel: float = 0.0

        # Virtual EEPROM midpoint offsets (signed ticks)
        self._yaw_offset: int = 0
        self._pitch_offset: int = 0

    @staticmethod
    def _eval_axis(
        now: float,
        start: float,
        target: float,
        t0: float,
        duration: float,
    ) -> tuple[float, bool, float]:
        """Evaluate cubic smoothstep position, moving flag, and normalized speed ``0..1``."""
        if duration <= 0.0 or now >= t0 + duration:
            return target, False, 0.0
        u = max(0.0, min(1.0, (now - t0) / duration))
        # Smoothstep cubic ease-in-out: s(u) = 3u^2 - 2u^3; s'(u) = 6u(1-u) peaks at 1.5
        s = u * u * (3.0 - 2.0 * u)
        vel_norm = min(1.0, (4.0 * u * (1.0 - u)))
        return start + (target - start) * s, True, vel_norm

    def _advance_locked(self, now: float | None = None) -> bool:
        """Advance virtual trajectories to ``now``; returns True if moving."""
        ts = time.monotonic() if now is None else now
        if not self._connected or not self._torque_enabled:
            self._yaw_start = self._yaw_pos
            self._yaw_target = self._yaw_pos
            self._yaw_duration = 0.0
            self._yaw_norm_vel = 0.0
            self._pitch_start = self._pitch_pos
            self._pitch_target = self._pitch_pos
            self._pitch_duration = 0.0
            self._pitch_norm_vel = 0.0
            return False

        self._yaw_pos, moving_yaw, self._yaw_norm_vel = self._eval_axis(
            ts, self._yaw_start, self._yaw_target, self._yaw_t0, self._yaw_duration
        )
        if not moving_yaw:
            self._yaw_start = self._yaw_pos
            self._yaw_duration = 0.0

        self._pitch_pos, moving_pitch, self._pitch_norm_vel = self._eval_axis(
            ts, self._pitch_start, self._pitch_target, self._pitch_t0, self._pitch_duration
        )
        if not moving_pitch:
            self._pitch_start = self._pitch_pos
            self._pitch_duration = 0.0

        return moving_yaw or moving_pitch

    def _build_pose_locked(self, moving: bool) -> ServoPose:
        yaw_int = clamp_pos(self._yaw_pos, *self.yaw_limits)
        pitch_int = clamp_pos(self._pitch_pos, *self.pitch_limits)

        # Realistic STS3215 12V bus telemetry (11.9V nominal, 34-37°C, dynamic load %)
        elapsed = time.monotonic() - self._t_boot
        ripple = 0.03 * math.sin(elapsed * 0.7)
        if not self._connected or not self._torque_enabled:
            yaw_load = 0.0
            pitch_load = 0.0
            yaw_v = round(11.95 + ripple, 2)
            pitch_v = round(11.94 + ripple, 2)
            yaw_temp = 34
            pitch_temp = 35
        else:
            # Holding torque load (pitch holds camera weight slightly higher than yaw)
            pitch_tilt_factor = abs(pitch_int - CENTER_POS) / float(CENTER_POS)
            yaw_load = round(2.4 + self._yaw_norm_vel * 24.0, 1)
            pitch_load = round(4.6 + pitch_tilt_factor * 5.0 + self._pitch_norm_vel * 29.0, 1)
            sag = 0.004 * (yaw_load + pitch_load)
            yaw_v = round(11.94 - sag + ripple, 2)
            pitch_v = round(11.91 - sag + ripple, 2)
            yaw_temp = 34 + (2 if self._yaw_norm_vel > 0.25 else 0)
            pitch_temp = 35 + (2 if self._pitch_norm_vel > 0.25 else 0)

        return ServoPose(
            yaw=yaw_int,
            pitch=pitch_int,
            yaw_deg=ticks_to_deg(yaw_int),
            pitch_deg=ticks_to_deg(pitch_int),
            connected=self._connected,
            simulated=True,
            torque_enabled=self._torque_enabled,
            moving=moving,
            last_error=self._last_error,
            port=SIM_PORT_NAME,
            detected_ids=[SERVO_ID_YAW, SERVO_ID_PITCH] if self._connected else [],
            yaw_voltage_v=yaw_v,
            pitch_voltage_v=pitch_v,
            yaw_temp_c=yaw_temp,
            pitch_temp_c=pitch_temp,
            yaw_load_pct=yaw_load,
            pitch_load_pct=pitch_load,
            host_platform=self._host_platform,
        )

    def connect(self) -> bool:
        with self._lock:
            self._connected = True
            self._last_error = None
            return True

    def close(self) -> None:
        with self._lock:
            self._advance_locked()
            self._connected = False
            self._yaw_start = self._yaw_pos
            self._yaw_target = self._yaw_pos
            self._yaw_duration = 0.0
            self._yaw_norm_vel = 0.0
            self._pitch_start = self._pitch_pos
            self._pitch_target = self._pitch_pos
            self._pitch_duration = 0.0
            self._pitch_norm_vel = 0.0

    def get_pose(self, force: bool = False) -> ServoPose:
        with self._lock:
            moving = self._advance_locked()
            return self._build_pose_locked(moving)

    def move_to(
        self,
        yaw: int | None = None,
        pitch: int | None = None,
        speed: int = 1200,
        acc: int = 100,
    ) -> ServoPose:
        with self._lock:
            now = time.monotonic()
            moving = self._advance_locked(now)
            if not self._connected:
                self._last_error = "Simulated gimbal not connected"
                return self._build_pose_locked(False)

            # Commanding a move re-enables torque, matching STS3215 WritePosEx behavior.
            if yaw is not None or pitch is not None:
                self._torque_enabled = True

            # STS3215 speed=0 means max speed; otherwise units are ~steps/sec.
            speed_tps = float(MAX_POS if speed <= 0 else max(50, min(MAX_POS, int(speed))))
            acc_factor = 1.0 + (0.15 if 0 < acc < 80 else 0.0)

            if yaw is not None:
                target_yaw = float(clamp_pos(yaw, *self.yaw_limits))
                dist_yaw = abs(target_yaw - self._yaw_pos)
                self._yaw_start = self._yaw_pos
                self._yaw_target = target_yaw
                self._yaw_t0 = now
                self._yaw_duration = (dist_yaw / speed_tps) * acc_factor if dist_yaw > 0.0 else 0.0
                if dist_yaw > 0.0:
                    moving = True

            if pitch is not None:
                target_pitch = float(clamp_pos(pitch, *self.pitch_limits))
                dist_pitch = abs(target_pitch - self._pitch_pos)
                self._pitch_start = self._pitch_pos
                self._pitch_target = target_pitch
                self._pitch_t0 = now
                self._pitch_duration = (
                    (dist_pitch / speed_tps) * acc_factor if dist_pitch > 0.0 else 0.0
                )
                if dist_pitch > 0.0:
                    moving = True

            self._last_error = None
            return self._build_pose_locked(moving)

    def jog(
        self,
        delta_yaw: int = 0,
        delta_pitch: int = 0,
        speed: int = 500,
        acc: int = 50,
    ) -> ServoPose:
        with self._lock:
            now = time.monotonic()
            moving = self._advance_locked(now)
            if not self._connected:
                self._last_error = "Simulated gimbal not connected"
                return self._build_pose_locked(False)
            if delta_yaw == 0 and delta_pitch == 0:
                return self._build_pose_locked(moving)

            # Accumulate from active target so rapid button clicks feel responsive.
            base_yaw = self._yaw_target if self._torque_enabled else self._yaw_pos
            base_pitch = self._pitch_target if self._torque_enabled else self._pitch_pos
            target_yaw = (
                clamp_pos(base_yaw + delta_yaw, *self.yaw_limits) if delta_yaw != 0 else None
            )
            target_pitch = (
                clamp_pos(base_pitch + delta_pitch, *self.pitch_limits)
                if delta_pitch != 0
                else None
            )
            return self.move_to(yaw=target_yaw, pitch=target_pitch, speed=speed, acc=acc)

    def center(self) -> ServoPose:
        return self.move_to(
            yaw=CENTER_POS,
            pitch=CENTER_POS,
            speed=CALIB_SPEED,
            acc=CALIB_ACC,
        )

    def set_torque(self, enabled: bool) -> bool:
        with self._lock:
            if not self._connected:
                self._last_error = "Simulated gimbal not connected"
                return False
            self._advance_locked()
            self._torque_enabled = bool(enabled)
            if not enabled:
                self._yaw_start = self._yaw_pos
                self._yaw_target = self._yaw_pos
                self._yaw_duration = 0.0
                self._yaw_norm_vel = 0.0
                self._pitch_start = self._pitch_pos
                self._pitch_target = self._pitch_pos
                self._pitch_duration = 0.0
                self._pitch_norm_vel = 0.0
            self._last_error = None
            return True

    def calibrate_midpoint(
        self,
        axis: str = "both",
        confirm_token: str = "",
    ) -> CalibrationResult:
        with self._lock:
            self._advance_locked()
            cur_yaw = clamp_pos(self._yaw_pos, *self.yaw_limits)
            cur_pitch = clamp_pos(self._pitch_pos, *self.pitch_limits)

            if confirm_token != "YES":
                return CalibrationResult(
                    ok=False,
                    yaw=cur_yaw,
                    pitch=cur_pitch,
                    yaw_offset=self._yaw_offset,
                    pitch_offset=self._pitch_offset,
                    message=(
                        "Calibration rejected: confirm_token must equal 'YES'. "
                        "No virtual offsets changed."
                    ),
                )

            axis_norm = _parse_axis(axis)
            if axis_norm is None:
                return CalibrationResult(
                    ok=False,
                    yaw=cur_yaw,
                    pitch=cur_pitch,
                    yaw_offset=self._yaw_offset,
                    pitch_offset=self._pitch_offset,
                    message=f"Invalid axis '{axis}'. Expected 'both', 'yaw', or 'pitch'.",
                )

            if not self._connected:
                return CalibrationResult(
                    ok=False,
                    yaw=cur_yaw,
                    pitch=cur_pitch,
                    yaw_offset=self._yaw_offset,
                    pitch_offset=self._pitch_offset,
                    message="Calibration failed: simulated gimbal is not connected.",
                )

            if axis_norm in ("both", "yaw"):
                self._yaw_offset = _wrap_signed_offset(self._yaw_offset + (cur_yaw - CENTER_POS))
                self._yaw_pos = float(CENTER_POS)
                self._yaw_start = float(CENTER_POS)
                self._yaw_target = float(CENTER_POS)
                self._yaw_duration = 0.0
                self._yaw_norm_vel = 0.0

            if axis_norm in ("both", "pitch"):
                self._pitch_offset = _wrap_signed_offset(
                    self._pitch_offset + (cur_pitch - CENTER_POS)
                )
                self._pitch_pos = float(CENTER_POS)
                self._pitch_start = float(CENTER_POS)
                self._pitch_target = float(CENTER_POS)
                self._pitch_duration = 0.0
                self._pitch_norm_vel = 0.0

            new_yaw = clamp_pos(self._yaw_pos, *self.yaw_limits)
            new_pitch = clamp_pos(self._pitch_pos, *self.pitch_limits)
            self._last_error = None

            return CalibrationResult(
                ok=True,
                yaw=new_yaw,
                pitch=new_pitch,
                yaw_offset=self._yaw_offset,
                pitch_offset=self._pitch_offset,
                message=(
                    f"[Simulated] Midpoint calibration complete for '{axis_norm}' "
                    f"(yaw={new_yaw} offset={self._yaw_offset}, "
                    f"pitch={new_pitch} offset={self._pitch_offset})."
                ),
            )


def create_gimbal_driver(
    port: str = DEFAULT_PORT,
    baudrate: int = BAUDRATE,
    force_sim: bool = False,
    yaw_min: int = MIN_POS,
    yaw_max: int = MAX_POS,
    pitch_min: int = MIN_POS,
    pitch_max: int = MAX_POS,
) -> BaseGimbalDriver:
    """Create and connect a real STS3215 driver, falling back gracefully to simulation."""
    if not force_sim:
        try:
            real_driver = STS3215GimbalDriver(
                port=port,
                baudrate=baudrate,
                yaw_min=yaw_min,
                yaw_max=yaw_max,
                pitch_min=pitch_min,
                pitch_max=pitch_max,
            )
            if real_driver.connect():
                return real_driver
            err = real_driver.get_pose().last_error
            real_driver.close()
            logger.info(
                "Falling back to MockGimbalDriver (real STS3215 unavailable on %s: %s)",
                port,
                err,
            )
        except Exception as exc:
            logger.info("Falling back to MockGimbalDriver (hardware init error: %s)", exc)

    sim_driver = MockGimbalDriver(
        yaw_min=yaw_min,
        yaw_max=yaw_max,
        pitch_min=pitch_min,
        pitch_max=pitch_max,
    )
    sim_driver.connect()
    return sim_driver
