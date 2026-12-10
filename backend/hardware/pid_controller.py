"""Dual-Axis Gimbal PID Controller.

Faithfully ports the anti-windup PID + deadzone + max_output + smoothing +
direction reversal logic from the official HKU GEA ``yolotracker.py`` for
centering detected targets in the camera frame.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import asdict, dataclass, replace
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_INTEGRAL_LIMIT = 100.0


@dataclass
class PIDConfig:
    """Tunable 2-axis PID gains and behavior matching the HKU GEA gimbal contract."""

    kp_x: float = 0.22
    ki_x: float = 0.0
    kd_x: float = 0.04
    kp_y: float = 0.22
    ki_y: float = 0.0
    kd_y: float = 0.04
    deadzone: int = 30
    max_output: int = 500
    smoothing: float = 0.3
    reverse_x: bool = True
    reverse_y: bool = True

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class GimbalPIDController:
    """Thread-safe 2-axis PID tracker computing ``(delta_yaw, delta_pitch)`` ticks."""

    def __init__(
        self,
        config: PIDConfig | None = None,
        integral_limit: float = DEFAULT_INTEGRAL_LIMIT,
    ) -> None:
        self._lock = threading.RLock()
        self._config: PIDConfig = replace(config) if config is not None else PIDConfig()
        self._integral_limit: float = max(1.0, float(integral_limit))

        self._integral_x: float = 0.0
        self._integral_y: float = 0.0
        self._prev_error_x: float | None = None
        self._prev_error_y: float | None = None

    @property
    def config(self) -> PIDConfig:
        """Return a snapshot copy of the current PID configuration."""
        with self._lock:
            return replace(self._config)

    @property
    def integral_x(self) -> float:
        with self._lock:
            return self._integral_x

    @property
    def integral_y(self) -> float:
        with self._lock:
            return self._integral_y

    def update_config(self, **kwargs: Any) -> PIDConfig:
        """Safely update one or more :class:`PIDConfig` fields at runtime."""
        with self._lock:
            cfg = self._config
            for key, raw_val in kwargs.items():
                if raw_val is None:
                    continue
                if key in ("kp_x", "ki_x", "kd_x", "kp_y", "ki_y", "kd_y"):
                    setattr(cfg, key, max(0.0, float(raw_val)))
                elif key == "deadzone":
                    cfg.deadzone = max(0, int(raw_val))
                elif key == "max_output":
                    cfg.max_output = max(1, int(raw_val))
                elif key == "smoothing":
                    cfg.smoothing = max(0.0, min(1.0, float(raw_val)))
                elif key in ("reverse_x", "reverse_y"):
                    setattr(cfg, key, bool(raw_val))
                else:
                    logger.debug("Ignoring unknown PID config field: %s", key)
            return replace(cfg)

    def reset(self) -> None:
        """Clear accumulated integral and derivative history (e.g. target lost)."""
        with self._lock:
            self._integral_x = 0.0
            self._integral_y = 0.0
            self._prev_error_x = None
            self._prev_error_y = None

    def _compute_axis(
        self,
        error: float,
        prev_error: float | None,
        integral: float,
        kp: float,
        ki: float,
        kd: float,
        deadzone: int,
        max_output: int,
        dt: float,
    ) -> tuple[float, float, float]:
        """Compute one axis PID output with deadzone, anti-windup, and clamping.

        Returns ``(output, new_integral, new_prev_error)``.
        """
        if abs(error) > deadzone:
            p_term = kp * error

            # Integral term with symmetric anti-windup clamp
            new_integral = integral + error * dt
            new_integral = max(-self._integral_limit, min(self._integral_limit, new_integral))
            i_term = ki * new_integral

            # Derivative term (zero on first frame after reset to prevent step kick)
            if prev_error is None:
                derivative = 0.0
            else:
                derivative = (error - prev_error) / dt
            d_term = kd * derivative

            output = p_term + i_term + d_term
            output = max(-float(max_output), min(float(max_output), output))
            return output, new_integral, error

        # Inside deadzone: reset integral to prevent windup and decay error history
        decayed_prev = error * 0.9
        return 0.0, 0.0, decayed_prev

    def compute(
        self,
        target_cx: float,
        target_cy: float,
        frame_w: int,
        frame_h: int,
        dt: float = 0.05,
    ) -> tuple[int, int]:
        """Compute incremental ``(delta_yaw, delta_pitch)`` servo ticks for target center.

        Args:
            target_cx: Target horizontal center in pixels (0..frame_w).
            target_cy: Target vertical center in pixels (0..frame_h).
            frame_w: Frame width in pixels.
            frame_h: Frame height in pixels.
            dt: Elapsed time since previous update in seconds.

        Returns:
            ``(delta_yaw, delta_pitch)`` integer servo tick steps to apply.
        """
        with self._lock:
            if frame_w <= 0 or frame_h <= 0:
                return 0, 0

            cfg = self._config
            safe_dt = max(float(dt), 1e-3)

            frame_center_x = frame_w / 2.0
            frame_center_y = frame_h / 2.0
            error_x = float(target_cx) - frame_center_x
            error_y = float(target_cy) - frame_center_y

            # Target centered within deadzone on both axes (matches yolotracker.py)
            if abs(error_x) <= cfg.deadzone and abs(error_y) <= cfg.deadzone:
                self._integral_x = 0.0
                self._integral_y = 0.0
                self._prev_error_x = error_x * 0.9
                self._prev_error_y = error_y * 0.9
                return 0, 0

            out_x, self._integral_x, self._prev_error_x = self._compute_axis(
                error=error_x,
                prev_error=self._prev_error_x,
                integral=self._integral_x,
                kp=cfg.kp_x,
                ki=cfg.ki_x,
                kd=cfg.kd_x,
                deadzone=cfg.deadzone,
                max_output=cfg.max_output,
                dt=safe_dt,
            )

            out_y, self._integral_y, self._prev_error_y = self._compute_axis(
                error=error_y,
                prev_error=self._prev_error_y,
                integral=self._integral_y,
                kp=cfg.kp_y,
                ki=cfg.ki_y,
                kd=cfg.kd_y,
                deadzone=cfg.deadzone,
                max_output=cfg.max_output,
                dt=safe_dt,
            )

            # Apply gimbal mount direction reversal (both True on official HKU GEA kit)
            if cfg.reverse_x:
                out_x = -out_x
            if cfg.reverse_y:
                out_y = -out_y

            # Ignore sub-half-tick jitter (matches yolotracker.py line 242)
            if abs(out_x) < 0.5 and abs(out_y) < 0.5:
                return 0, 0

            # Post-PID smoothing matches yolotracker.py:
            # current*(1 - s) + (current + delta)*s == current + delta*s
            factor = cfg.smoothing if cfg.smoothing > 0.0 else 1.0
            delta_yaw = int(round(out_x * factor)) if abs(out_x) >= 0.5 else 0
            delta_pitch = int(round(out_y * factor)) if abs(out_y) >= 0.5 else 0

            # Guarantee output remains strictly within [-max_output, max_output]
            delta_yaw = max(-cfg.max_output, min(cfg.max_output, delta_yaw))
            delta_pitch = max(-cfg.max_output, min(cfg.max_output, delta_pitch))
            return delta_yaw, delta_pitch
