"""FastAPI TestClient smoke and contract tests for Corridor Sentinel backend API.

Runs with either `python -m unittest tests/test_server.py` or `pytest tests/test_server.py`.
"""

from __future__ import annotations

import os
from pathlib import Path
import tempfile
import unittest
from typing import Any
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import (
    _build_browser_command,
    _launch_preview_browser,
    _should_auto_open,
    build_arg_parser,
)
from backend.server.app import create_app
from backend.server.schemas import (
    CleanupItem,
    GimbalTelemetry,
    SentinelState,
    SpotMatchInfo,
)

# Minimal valid 1x1 JPEG bytes for MJPEG stream & alert snapshot tests
_TINY_JPEG = bytes(
    [
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
        0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43,
        0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
        0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
        0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20,
        0x24, 0x2E, 0x27, 0x20, 0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29,
        0x2C, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1F, 0x27, 0x39, 0x3D, 0x38, 0x32,
        0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01,
        0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x14, 0x00, 0x01,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x09, 0xFF, 0xC4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00,
        0xD2, 0xCF, 0x20, 0xFF, 0xD9,
    ]
)


class FakePatrolEngine:
    """Deterministic in-memory PatrolEngine stub matching Section 2.5 & 3 contracts."""

    def __init__(self, alerts_dir: Path) -> None:
        self.started = False
        self.stopped = False
        self.listeners: list[Any] = []
        self.calibrate_calls: list[tuple[str, str]] = []
        self.storage = type("FakeStorage", (), {"alerts_dir": alerts_dir})()

        self.mode = "patrol"
        self.patrol_running = True
        self.active_spot_id = "F3-A"
        self.sim_scenario = "clear"
        self.negative_bank_count = 0
        self.patrol_round = 1
        self.repeat_threshold = 2
        self.recognition_mode = "auto"
        self.spot_match = {
            "method": "aruco",
            "match_count": 4,
            "runner_up_count": 0,
            "recognized_spot_id": "F3-A",
            "stable": True,
        }
        self._cleanup_items: list[dict[str, Any]] = [
            {
                "id": "cln-box-1",
                "rank": 1,
                "hazard_score": 7.8,
                "spot_id": "F3-A",
                "spot_name": "Elevator Lobby / 电梯前室",
                "category": "flammable",
                "label": "易燃物 / Flammable",
                "confidence": 0.91,
                "occupancy_pct": 13.0,
                "flammable_coeff": 2.0,
                "location_coeff": 3.0,
                "rounds_present": 1,
                "round_coeff": 1.0,
                "first_seen": "2026-12-10T12:00:00Z",
                "flags": ["simulated"],
                "sound_alert": False,
                "review_status": "pending",
                "snapshot_url": "/api/alerts/alert_test.jpg",
                "is_simulated": True,
            },
            {
                "id": "cln-chair-1",
                "rank": 2,
                "hazard_score": 0.78,
                "spot_id": "F3-A",
                "spot_name": "Elevator Lobby / 电梯前室",
                "category": "non_flammable",
                "label": "不易燃物 / Non-Flammable",
                "confidence": 0.89,
                "occupancy_pct": 13.0,
                "flammable_coeff": 0.2,
                "location_coeff": 3.0,
                "rounds_present": 1,
                "round_coeff": 1.0,
                "first_seen": "2026-12-10T12:00:00Z",
                "flags": ["simulated"],
                "sound_alert": False,
                "review_status": "pending",
                "snapshot_url": "/api/alerts/alert_test.jpg",
                "is_simulated": True,
            },
        ]
        self.gimbal = {
            "yaw": 1500,
            "pitch": 2100,
            "yaw_deg": round((1500 - 2048) * 360.0 / 4096.0, 2),
            "pitch_deg": round((2100 - 2048) * 360.0 / 4096.0, 2),
            "connected": True,
            "simulated": True,
            "torque_enabled": True,
            "moving": False,
            "last_error": None,
            "port": "SIM-BUS",
            "detected_ids": [1, 2],
            "yaw_voltage_v": 11.9,
            "pitch_voltage_v": 11.9,
            "yaw_temp_c": 34.0,
            "pitch_temp_c": 35.0,
            "yaw_load_pct": 8.5,
            "pitch_load_pct": 6.2,
            "host_platform": "Raspberry Pi 5 Model B (Sim)",
        }
        self.pid = {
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
        self.thresholds = {
            "check_interval_sec": 1.0,
            "ebike_conf": 0.40,
            "min_brightness": 35.0,
            "min_sharpness": 25.0,
            "enable_align": True,
        }
        self.presets = [
            {
                "id": "F3-A",
                "name": "Elevator Lobby / 电梯前室",
                "floor": "3F",
                "yaw": 1500,
                "pitch": 2100,
                "zone": [0.18, 0.38, 0.82, 0.94],
                "has_reference": True,
                "last_state": "CLEAR",
                "last_checked": "2026-12-10T12:00:00Z",
                "occupancy_ratio": 0.0,
                "location_coeff": 3.0,
                "aruco_id": 0,
                "redump_count": 0,
                "repeat_dumping": False,
                "polygon": [[0.18, 0.42], [0.82, 0.42], [0.88, 0.92], [0.12, 0.92]],
            },
            {
                "id": "F3-B",
                "name": "Stairwell Entry / 楼梯口",
                "floor": "3F",
                "yaw": 2048,
                "pitch": 2048,
                "zone": [0.18, 0.38, 0.82, 0.94],
                "has_reference": True,
                "last_state": "CLEAR",
                "last_checked": "2026-12-10T12:00:00Z",
                "occupancy_ratio": 0.0,
                "location_coeff": 3.0,
                "aruco_id": 1,
                "redump_count": 0,
                "repeat_dumping": False,
                "polygon": [[0.18, 0.42], [0.82, 0.42], [0.88, 0.92], [0.12, 0.92]],
            },
            {
                "id": "F3-C",
                "name": "Fire Exit Door / 安全出口",
                "floor": "3F",
                "yaw": 2600,
                "pitch": 2080,
                "zone": [0.18, 0.38, 0.82, 0.94],
                "has_reference": False,
                "last_state": "NO_REF",
                "last_checked": None,
                "occupancy_ratio": 0.0,
                "location_coeff": 1.0,
                "aruco_id": 2,
                "redump_count": 0,
                "repeat_dumping": False,
                "polygon": [[0.18, 0.42], [0.82, 0.42], [0.88, 0.92], [0.12, 0.92]],
            },
        ]
        self.incidents = [
            {
                "id": "inc-001",
                "timestamp": "2026-12-10T12:01:00Z",
                "spot_id": "F3-A",
                "spot_name": "Elevator Lobby / 电梯前室",
                "state": "BLOCKED",
                "priority": "P1_FLAMMABLE",
                "label": "e-bike",
                "occupancy_ratio": 0.31,
                "streak": 3,
                "snapshot_url": "/api/alerts/alert_test.jpg",
                "review_status": "pending",
                "is_simulated": True,
            }
        ]
        self.weekly_hotspots = [
            {
                "spot_id": "F3-A",
                "spot_name": "Elevator Lobby / 电梯前室",
                "floor": "3F",
                "total_blocks": 19,
                "ebike_blocks": 11,
                "avg_duration_min": 42.5,
                "daily_counts": [2, 3, 2, 4, 3, 3, 2],
                "is_simulated": True,
            }
        ]

    def start(self) -> None:
        self.started = True

    def stop(self) -> None:
        self.stopped = True

    def register_listener(self, cb: Any) -> None:
        self.listeners.append(cb)

    def unregister_listener(self, cb: Any) -> None:
        if cb in self.listeners:
            self.listeners.remove(cb)

    def _compute_schedule(self) -> list[str]:
        repeat_ids: list[str] = []
        normal_ids: list[str] = []
        for preset in self.presets:
            is_rep = int(preset.get("redump_count", 0)) >= self.repeat_threshold
            preset["repeat_dumping"] = is_rep
            if is_rep:
                repeat_ids.extend([preset["id"], preset["id"]])
            else:
                normal_ids.append(preset["id"])
        return repeat_ids + normal_ids

    def _sorted_cleanup_queue(self) -> list[dict[str, Any]]:
        active = [
            dict(item)
            for item in self._cleanup_items
            if item.get("review_status") != "mark_cleared"
        ]
        active.sort(key=lambda x: (-float(x["hazard_score"]), x["id"]))
        for idx, item in enumerate(active, start=1):
            item["rank"] = idx
        return active

    def get_snapshot_state(self) -> dict[str, Any]:
        state = (
            "BLOCKED"
            if self.sim_scenario in {"ebike", "box", "cardboard_boxes", "mixed_compare"}
            else "CLEAR"
        )
        priority = (
            "P1_FLAMMABLE"
            if self.sim_scenario in {"ebike", "cardboard_boxes", "mixed_compare"}
            else ("P2_OBSTACLE" if self.sim_scenario == "box" else "NONE")
        )
        schedule = self._compute_schedule()
        queue = self._sorted_cleanup_queue()
        sound_alert = any(bool(item["sound_alert"]) for item in queue)
        return {
            "connection": "backend_sim",
            "mode": self.mode,
            "patrol_running": self.patrol_running,
            "active_spot_id": self.active_spot_id,
            "state": state,
            "priority": priority,
            "primary_label": "易燃物" if state == "BLOCKED" else "",
            "occupancy_ratio": 0.13 if state == "BLOCKED" else 0.0,
            "streak": 2 if state == "BLOCKED" else 0,
            "fps": 18.5,
            "latency_ms": 22.4,
            "local_alert_active": priority == "P1_FLAMMABLE",
            "sim_scenario": self.sim_scenario,
            "gimbal": dict(self.gimbal),
            "quality": {
                "ok": True,
                "brightness": 124.0,
                "sharpness": 180.5,
                "alignment_ok": True,
                "alignment_score": 0.94,
                "reason": None,
            },
            "detections": [],
            "presets": [dict(p) for p in self.presets],
            "incidents": [dict(i) for i in self.incidents],
            "weekly_hotspots": [dict(w) for w in self.weekly_hotspots],
            "pid": dict(self.pid),
            "thresholds": dict(self.thresholds),
            "negative_bank_count": self.negative_bank_count,
            "updated_at": "2026-12-10T12:05:00Z",
            "v3_state": "DETECTED" if queue else "CLEAR",
            "patrol_round": self.patrol_round,
            "next_spot_id": schedule[0] if schedule else self.active_spot_id,
            "patrol_schedule": schedule,
            "repeat_threshold": self.repeat_threshold,
            "recognition_mode": self.recognition_mode,
            "spot_match": dict(self.spot_match),
            "sound_alert_active": sound_alert,
            "cleanup_queue": queue,
        }

    def get_jpeg_frame(self, overlay: str = "hud") -> bytes:
        return _TINY_JPEG

    def _find_preset(self, spot_id: str) -> dict[str, Any]:
        for preset in self.presets:
            if preset["id"] == spot_id:
                return preset
        raise KeyError(f"Unknown spot_id: {spot_id}")

    def set_mode(self, mode: str) -> dict[str, Any]:
        self.mode = mode
        return {"ok": True, "mode": self.mode}

    def set_patrol_running(self, running: bool) -> dict[str, Any]:
        self.patrol_running = running
        return {"ok": True, "patrol_running": self.patrol_running}

    def goto_preset(self, spot_id: str) -> dict[str, Any]:
        preset = self._find_preset(spot_id)
        self.active_spot_id = spot_id
        self.gimbal["yaw"] = preset["yaw"]
        self.gimbal["pitch"] = preset["pitch"]
        return {"ok": True, "active_spot_id": spot_id}

    def save_preset_pose(self, spot_id: str) -> dict[str, Any]:
        preset = self._find_preset(spot_id)
        preset["yaw"] = self.gimbal["yaw"]
        preset["pitch"] = self.gimbal["pitch"]
        return {
            "ok": True,
            "spot_id": spot_id,
            "yaw": preset["yaw"],
            "pitch": preset["pitch"],
        }

    def update_preset_zone(self, spot_id: str, zone: list[float]) -> dict[str, Any]:
        preset = self._find_preset(spot_id)
        preset["zone"] = list(zone)
        return {"ok": True, "spot_id": spot_id, "zone": list(zone)}

    def capture_reference(self, spot_id: str | None = None) -> dict[str, Any]:
        target_id = spot_id or self.active_spot_id
        preset = self._find_preset(target_id)
        preset["has_reference"] = True
        return {"ok": True, "spot_id": target_id, "message": "Reference captured."}

    def move_gimbal(
        self, yaw: int | None = None, pitch: int | None = None
    ) -> dict[str, Any]:
        if yaw is not None:
            self.gimbal["yaw"] = yaw
            self.gimbal["yaw_deg"] = round((yaw - 2048) * 360.0 / 4096.0, 2)
        if pitch is not None:
            self.gimbal["pitch"] = pitch
            self.gimbal["pitch_deg"] = round((pitch - 2048) * 360.0 / 4096.0, 2)
        return dict(self.gimbal)

    def jog_gimbal(self, delta_yaw: int = 0, delta_pitch: int = 0) -> dict[str, Any]:
        new_yaw = max(0, min(4095, self.gimbal["yaw"] + delta_yaw))
        new_pitch = max(0, min(4095, self.gimbal["pitch"] + delta_pitch))
        return self.move_gimbal(yaw=new_yaw, pitch=new_pitch)

    def center_gimbal(self) -> dict[str, Any]:
        return self.move_gimbal(yaw=2048, pitch=2048)

    def set_torque(self, enabled: bool) -> dict[str, Any]:
        self.gimbal["torque_enabled"] = bool(enabled)
        return {
            "ok": True,
            "torque_enabled": self.gimbal["torque_enabled"],
            "gimbal": dict(self.gimbal),
        }

    def calibrate_gimbal(self, axis: str, confirm_token: str) -> dict[str, Any]:
        self.calibrate_calls.append((axis, confirm_token))
        if confirm_token != "YES":
            return {
                "ok": False,
                "yaw": self.gimbal["yaw"],
                "pitch": self.gimbal["pitch"],
                "yaw_offset": 0,
                "pitch_offset": 0,
                "message": "Rejected without YES confirmation.",
            }
        if axis in {"both", "yaw"}:
            self.gimbal["yaw"] = 2048
            self.gimbal["yaw_deg"] = 0.0
        if axis in {"both", "pitch"}:
            self.gimbal["pitch"] = 2048
            self.gimbal["pitch_deg"] = 0.0
        return {
            "ok": True,
            "yaw": self.gimbal["yaw"],
            "pitch": self.gimbal["pitch"],
            "yaw_offset": 0,
            "pitch_offset": 0,
            "message": f"Calibrated {axis} midpoint to 2048.",
        }

    def update_pid(self, patch: dict[str, Any]) -> dict[str, Any]:
        self.pid.update(patch)
        return dict(self.pid)

    def update_thresholds(self, patch: dict[str, Any]) -> dict[str, Any]:
        self.thresholds.update(patch)
        return dict(self.thresholds)

    def review_incident(self, incident_id: str, action: str) -> dict[str, Any]:
        for item in self.incidents:
            if item["id"] == incident_id:
                item["review_status"] = action
                if action == "false_positive":
                    self.negative_bank_count += 1
                return {
                    "ok": True,
                    "incident_id": incident_id,
                    "action": action,
                    "negative_bank_count": self.negative_bank_count,
                }
        raise KeyError(f"Incident not found: {incident_id}")

    def set_sim_scenario(self, scenario: str) -> dict[str, Any]:
        self.sim_scenario = scenario
        return {"ok": True, "scenario": scenario}

    def advance_round(self) -> dict[str, Any]:
        self.patrol_round += 1
        for item in self._cleanup_items:
            if item.get("review_status") == "mark_cleared":
                continue
            item["rounds_present"] += 1
            r = int(item["rounds_present"])
            rc = 1.0 if r <= 1 else (1.5 if r == 2 else 2.0)
            item["round_coeff"] = rc
            item["hazard_score"] = round(
                float(item["flammable_coeff"])
                * float(item["occupancy_pct"])
                * float(item["location_coeff"])
                * rc
                / 10.0,
                2,
            )
            item["sound_alert"] = bool(r >= 2 and item["hazard_score"] > 6.0)
        schedule = self._compute_schedule()
        queue = self._sorted_cleanup_queue()
        return {
            "ok": True,
            "patrol_round": self.patrol_round,
            "active_spot_id": self.active_spot_id,
            "next_spot_id": schedule[0],
            "patrol_schedule": schedule,
            "sound_alert_active": any(bool(i["sound_alert"]) for i in queue),
            "cleanup_queue": queue,
        }

    def review_cleanup_item(self, item_id: str, action: str) -> dict[str, Any]:
        for item in self._cleanup_items:
            if item["id"] == item_id:
                item["review_status"] = action
                if action == "mark_wrong":
                    self.negative_bank_count += 1
                elif action == "mark_cleared":
                    preset = self._find_preset(item["spot_id"])
                    preset["redump_count"] = int(preset.get("redump_count", 0)) + 1
                    self._compute_schedule()
                return {
                    "ok": True,
                    "item_id": item_id,
                    "action": action,
                    "negative_bank_count": self.negative_bank_count,
                }
        raise KeyError(f"Cleanup item not found: {item_id}")

    def set_recognition_mode(self, mode: str) -> dict[str, Any]:
        self.recognition_mode = mode
        return {"ok": True, "recognition_mode": self.recognition_mode}

    def set_repeat_threshold(self, threshold: int) -> dict[str, Any]:
        self.repeat_threshold = max(1, int(threshold))
        schedule = self._compute_schedule()
        return {
            "ok": True,
            "repeat_threshold": self.repeat_threshold,
            "next_spot_id": schedule[0],
            "patrol_schedule": schedule,
        }


class TestConfigAndCli(unittest.TestCase):
    def test_defaults_support_auto_serial_and_imgsz(self) -> None:
        cfg = Settings()
        self.assertEqual(cfg.serial_port, "auto")
        self.assertIsNone(cfg.yolo_imgsz)
        self.assertIn(cfg.resolved_yolo_imgsz, (416, 640))

    def test_settings_from_env_overrides(self) -> None:
        env = {
            "SENTINEL_HOST": "127.0.0.1",
            "SENTINEL_PORT": "9001",
            "SENTINEL_SERIAL_PORT": "/dev/ttyUSB9",
            "SENTINEL_CAM_INDEX": "2",
            "SENTINEL_FORCE_SIM": "true",
            "SENTINEL_MODEL": "custom_ebike.pt",
            "SENTINEL_IMGSZ": "416",
            "SENTINEL_DATA_DIR": "tmp_sentinel_data",
        }
        with patch.dict(os.environ, env, clear=False):
            cfg = Settings.from_env()
        self.assertEqual(cfg.host, "127.0.0.1")
        self.assertEqual(cfg.port, 9001)
        self.assertEqual(cfg.serial_port, "/dev/ttyUSB9")
        self.assertEqual(cfg.camera_index, 2)
        self.assertTrue(cfg.force_sim)
        self.assertEqual(cfg.ebike_model_path, "custom_ebike.pt")
        self.assertEqual(cfg.yolo_imgsz, 416)
        self.assertEqual(cfg.resolved_yolo_imgsz, 416)
        self.assertTrue(cfg.data_dir.is_absolute())
        self.assertEqual(cfg.data_dir.name, "tmp_sentinel_data")

    def test_cli_arg_parser(self) -> None:
        parser = build_arg_parser(Settings())
        args = parser.parse_args(
            [
                "--port",
                "8080",
                "--sim",
                "--serial",
                "/dev/ttyUSB1",
                "--cam",
                "3",
                "--model",
                "ebike_v2.pt",
                "--imgsz",
                "416",
            ]
        )
        self.assertEqual(args.port, 8080)
        self.assertTrue(args.sim)
        self.assertEqual(args.serial_port, "/dev/ttyUSB1")
        self.assertEqual(args.camera_index, 3)
        self.assertEqual(args.ebike_model_path, "ebike_v2.pt")
        self.assertEqual(args.yolo_imgsz, 416)
        self.assertIsNone(args.auto_open)
        self.assertFalse(args.kiosk)

        args_open = parser.parse_args(["--open", "--kiosk"])
        self.assertTrue(args_open.auto_open)
        self.assertTrue(args_open.kiosk)

        args_no_open = parser.parse_args(["--no-open"])
        self.assertFalse(args_no_open.auto_open)

    def test_auto_open_detection_for_pi5_desktop_and_overrides(self) -> None:
        # Linux GUI desktop (Pi 5 HDMI via X11 DISPLAY or Wayland) -> auto-open ON
        self.assertTrue(
            _should_auto_open(None, env={"DISPLAY": ":0"}, platform_name="linux")
        )
        self.assertTrue(
            _should_auto_open(
                None, env={"WAYLAND_DISPLAY": "wayland-0"}, platform_name="linux"
            )
        )
        # Headless Linux SSH -> auto-open OFF
        self.assertFalse(_should_auto_open(None, env={}, platform_name="linux"))
        # Explicit --no-open overrides Linux GUI & --kiosk
        self.assertFalse(
            _should_auto_open(
                False, kiosk=True, env={"DISPLAY": ":0"}, platform_name="linux"
            )
        )
        # SENTINEL_AUTO_OPEN=0 disables even with DISPLAY
        self.assertFalse(
            _should_auto_open(
                None,
                env={"DISPLAY": ":0", "SENTINEL_AUTO_OPEN": "0"},
                platform_name="linux",
            )
        )
        # Windows/macOS default OFF, ON via --open or SENTINEL_AUTO_OPEN=1 or --kiosk
        self.assertFalse(_should_auto_open(None, env={}, platform_name="win32"))
        self.assertTrue(_should_auto_open(True, env={}, platform_name="win32"))
        self.assertTrue(
            _should_auto_open(
                None, env={"SENTINEL_AUTO_OPEN": "1"}, platform_name="win32"
            )
        )
        self.assertTrue(
            _should_auto_open(None, kiosk=True, env={}, platform_name="darwin")
        )

    def test_browser_command_builder_and_launch_flow(self) -> None:
        url = "http://localhost:8000"
        # Linux with chromium
        cmd = _build_browser_command(
            url,
            kiosk=False,
            platform_name="linux",
            which=lambda name: "/usr/bin/chromium" if name == "chromium" else None,
        )
        self.assertEqual(
            cmd,
            [
                "/usr/bin/chromium",
                "--app=http://localhost:8000",
                "--start-maximized",
                "--noerrdialogs",
                "--disable-infobars",
                "--disable-session-crashed-bubble",
            ],
        )

        # Linux with chromium-browser + kiosk
        cmd_kiosk = _build_browser_command(
            url,
            kiosk=True,
            platform_name="linux",
            which=lambda name: (
                "/usr/bin/chromium-browser" if name == "chromium-browser" else None
            ),
        )
        self.assertIsNotNone(cmd_kiosk)
        assert cmd_kiosk is not None
        self.assertEqual(cmd_kiosk[0], "/usr/bin/chromium-browser")
        self.assertIn("--kiosk", cmd_kiosk)
        self.assertIn("--app=http://localhost:8000", cmd_kiosk)

        # Linux xdg-open fallback
        cmd_xdg = _build_browser_command(
            url,
            kiosk=False,
            platform_name="linux",
            which=lambda name: "/usr/bin/xdg-open" if name == "xdg-open" else None,
        )
        self.assertEqual(cmd_xdg, ["/usr/bin/xdg-open", url])

        # Non-Linux delegates to webbrowser.open
        self.assertIsNone(
            _build_browser_command(url, kiosk=False, platform_name="win32")
        )

        # End-to-end mocked _launch_preview_browser: 1 transient error -> HTTP 200 -> Popen
        calls = {"count": 0}

        class _OkResp:
            status = 200

            def __enter__(self) -> "_OkResp":
                return self

            def __exit__(self, *_args: Any) -> None:
                return None

        def _fake_urlopen(_req: Any, timeout: float = 1.0) -> _OkResp:
            calls["count"] += 1
            if calls["count"] == 1:
                raise OSError("starting up")
            return _OkResp()

        with (
            patch("backend.main.urllib.request.urlopen", side_effect=_fake_urlopen),
            patch(
                "backend.main.shutil.which",
                side_effect=lambda name: "/usr/bin/chromium" if name == "chromium" else None,
            ),
            patch("backend.main.subprocess.Popen") as mock_popen,
        ):
            launched = _launch_preview_browser(
                url,
                kiosk=True,
                timeout_sec=2.0,
                poll_interval_sec=0.01,
                platform_name="linux",
            )
            self.assertTrue(launched)
            self.assertGreaterEqual(calls["count"], 2)
            mock_popen.assert_called_once()
            spawned_cmd = mock_popen.call_args[0][0]
            self.assertEqual(spawned_cmd[0], "/usr/bin/chromium")
            self.assertIn("--kiosk", spawned_cmd)

        # Fallback to webbrowser.open on Windows/macOS when ready
        with (
            patch("backend.main.urllib.request.urlopen", return_value=_OkResp()),
            patch("backend.main.webbrowser.open", return_value=True) as mock_wb,
        ):
            launched_wb = _launch_preview_browser(
                url,
                kiosk=False,
                timeout_sec=1.0,
                poll_interval_sec=0.01,
                platform_name="win32",
            )
            self.assertTrue(launched_wb)
            mock_wb.assert_called_once_with(url)

        # Server never comes up -> times out cleanly without opening browser
        with (
            patch("backend.main.urllib.request.urlopen", side_effect=OSError("refused")),
            patch("backend.main.webbrowser.open") as mock_wb_never,
        ):
            launched_fail = _launch_preview_browser(
                url,
                timeout_sec=0.05,
                poll_interval_sec=0.01,
                platform_name="win32",
            )
            self.assertFalse(launched_fail)
            mock_wb_never.assert_not_called()


class TestFastApiServer(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_root = Path(self._tmpdir.name)
        self.data_dir = self.tmp_root / "data"
        self.dist_dir = self.tmp_root / "frontend_dist"
        self.dist_dir.mkdir(parents=True, exist_ok=True)
        (self.dist_dir / "index.html").write_text(
            "<!doctype html><html><body>Sentinel SPA</body></html>",
            encoding="utf-8",
        )
        (self.dist_dir / "assets").mkdir(exist_ok=True)

        self.settings = Settings(
            data_dir=self.data_dir,
            frontend_dist_dir=self.dist_dir,
            force_sim=True,
            auth_enabled=False,  # route contracts; login itself is covered by TestAdminAuth
        )
        self.settings.ensure_data_dirs()
        (self.settings.alerts_dir / "alert_test.jpg").write_bytes(_TINY_JPEG)

        self.engine = FakePatrolEngine(alerts_dir=self.settings.alerts_dir)
        self.app = create_app(settings=self.settings, engine=self.engine)
        self.client_ctx = TestClient(self.app)
        self.client = self.client_ctx.__enter__()

    def tearDown(self) -> None:
        self.client_ctx.__exit__(None, None, None)
        self._tmpdir.cleanup()

    def test_lifespan_and_status_contract(self) -> None:
        self.assertTrue(self.engine.started)
        resp = self.client.get("/api/status")
        self.assertEqual(resp.status_code, 200)
        payload = resp.json()
        # Validate strictly against Section 3 + V2 SentinelState Pydantic model
        validated = SentinelState.model_validate(payload)
        self.assertEqual(validated.connection, "backend_sim")
        self.assertEqual(validated.active_spot_id, "F3-A")
        self.assertEqual(len(validated.presets), 3)
        self.assertEqual(validated.gimbal.port, "SIM-BUS")
        self.assertEqual(validated.gimbal.detected_ids, [1, 2])
        self.assertAlmostEqual(validated.gimbal.yaw_voltage_v, 11.9)
        self.assertAlmostEqual(validated.gimbal.pitch_voltage_v, 11.9)
        self.assertAlmostEqual(validated.gimbal.yaw_temp_c, 34.0)
        self.assertAlmostEqual(validated.gimbal.pitch_temp_c, 35.0)
        self.assertIn("Raspberry Pi 5", validated.gimbal.host_platform)

    def test_mode_and_patrol_endpoints(self) -> None:
        for mode in ("patrol", "track", "manual"):
            resp = self.client.post("/api/mode", json={"mode": mode})
            self.assertEqual(resp.status_code, 200)
            self.assertTrue(resp.json()["ok"])
            self.assertEqual(resp.json()["mode"], mode)

        bad_mode = self.client.post("/api/mode", json={"mode": "turbo"})
        self.assertEqual(bad_mode.status_code, 422)

        toggle = self.client.post("/api/patrol/toggle", json={"running": False})
        self.assertEqual(toggle.status_code, 200)
        self.assertFalse(toggle.json()["patrol_running"])

    def test_presets_and_reference_capture(self) -> None:
        goto = self.client.post("/api/presets/F3-B/goto")
        self.assertEqual(goto.status_code, 200)
        self.assertEqual(goto.json()["active_spot_id"], "F3-B")

        missing = self.client.post("/api/presets/NO-SUCH-SPOT/goto")
        self.assertEqual(missing.status_code, 404)

        save_pose = self.client.post("/api/presets/F3-B/save-pose")
        self.assertEqual(save_pose.status_code, 200)
        self.assertEqual(save_pose.json()["yaw"], 2048)

        zone_ok = self.client.post(
            "/api/presets/F3-B/zone", json={"zone": [0.15, 0.35, 0.85, 0.92]}
        )
        self.assertEqual(zone_ok.status_code, 200)
        self.assertEqual(zone_ok.json()["zone"], [0.15, 0.35, 0.85, 0.92])

        zone_bad = self.client.post(
            "/api/presets/F3-B/zone", json={"zone": [0.8, 0.4, 0.2, 0.9]}
        )
        self.assertEqual(zone_bad.status_code, 422)

        cap_default = self.client.post("/api/reference/capture")
        self.assertEqual(cap_default.status_code, 200)
        self.assertEqual(cap_default.json()["spot_id"], "F3-B")

        cap_named = self.client.post(
            "/api/reference/capture", json={"spot_id": "F3-C"}
        )
        self.assertEqual(cap_named.status_code, 200)
        self.assertEqual(cap_named.json()["spot_id"], "F3-C")

    def test_gimbal_control_and_calibration_safety_guard(self) -> None:
        move = self.client.post("/api/gimbal/move", json={"yaw": 1800, "pitch": 2000})
        self.assertEqual(move.status_code, 200)
        self.assertEqual(move.json()["gimbal"]["yaw"], 1800)

        out_of_range = self.client.post("/api/gimbal/move", json={"yaw": 9999})
        self.assertEqual(out_of_range.status_code, 422)

        jog = self.client.post(
            "/api/gimbal/jog", json={"delta_yaw": 80, "delta_pitch": -40}
        )
        self.assertEqual(jog.status_code, 200)
        self.assertEqual(jog.json()["gimbal"]["yaw"], 1880)
        self.assertEqual(jog.json()["gimbal"]["pitch"], 1960)

        center = self.client.post("/api/gimbal/center")
        self.assertEqual(center.status_code, 200)
        self.assertEqual(center.json()["gimbal"]["yaw"], 2048)

        # V2 Torque ON / Freewheel endpoint
        torque_off = self.client.post("/api/gimbal/torque", json={"enabled": False})
        self.assertEqual(torque_off.status_code, 200)
        off_body = torque_off.json()
        self.assertTrue(off_body["ok"])
        self.assertFalse(off_body["torque_enabled"])
        self.assertFalse(GimbalTelemetry.model_validate(off_body["gimbal"]).torque_enabled)

        torque_on = self.client.post("/api/gimbal/torque", json={"enabled": True})
        self.assertEqual(torque_on.status_code, 200)
        on_body = torque_on.json()
        self.assertTrue(on_body["ok"])
        self.assertTrue(on_body["torque_enabled"])
        self.assertTrue(GimbalTelemetry.model_validate(on_body["gimbal"]).torque_enabled)

        torque_bad = self.client.post("/api/gimbal/torque", json={"enabled": "not-a-bool", "extra": 1})
        self.assertEqual(torque_bad.status_code, 422)

        # Safety guard: ANY confirm token other than exact "YES" MUST be rejected
        for bad_token in ("", "yes", "Yes", "NO", "CONFIRM"):
            res = self.client.post(
                "/api/gimbal/calibrate",
                json={"axis": "both", "confirm": bad_token},
            )
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertFalse(body["ok"])
            self.assertIn("YES", body["message"])
        self.assertEqual(len(self.engine.calibrate_calls), 0)

        # Exact "YES" unlocks EEPROM midpoint calibration
        ok_res = self.client.post(
            "/api/gimbal/calibrate",
            json={"axis": "both", "confirm": "YES"},
        )
        self.assertEqual(ok_res.status_code, 200)
        ok_body = ok_res.json()
        self.assertTrue(ok_body["ok"])
        self.assertEqual(ok_body["yaw"], 2048)
        self.assertEqual(ok_body["pitch"], 2048)
        self.assertEqual(self.engine.calibrate_calls, [("both", "YES")])

    def test_sim_scenario_config_incidents_and_weekly(self) -> None:
        for scenario in (
            "clear",
            "box",
            "ebike",
            "bicycle",
            "person",
            "occluded",
            "dim_light",
            "hard_shadow",
        ):
            res = self.client.post("/api/sim/scenario", json={"scenario": scenario})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["scenario"], scenario)

        bad_scenario = self.client.post(
            "/api/sim/scenario", json={"scenario": "spaceship"}
        )
        self.assertEqual(bad_scenario.status_code, 422)

        pid_res = self.client.post(
            "/api/config/pid", json={"kp_x": 0.35, "deadzone": 24, "reverse_x": False}
        )
        self.assertEqual(pid_res.status_code, 200)
        self.assertAlmostEqual(pid_res.json()["pid"]["kp_x"], 0.35)

        thresh_res = self.client.post(
            "/api/config/thresholds",
            json={"check_interval_sec": 0.5, "ebike_conf": 0.45, "enable_align": False},
        )
        self.assertEqual(thresh_res.status_code, 200)
        self.assertEqual(thresh_res.json()["thresholds"]["enable_align"], False)

        incidents = self.client.get("/api/incidents")
        self.assertEqual(incidents.status_code, 200)
        self.assertEqual(len(incidents.json()), 1)

        review = self.client.post(
            "/api/incidents/inc-001/review", json={"action": "false_positive"}
        )
        self.assertEqual(review.status_code, 200)
        self.assertEqual(review.json()["negative_bank_count"], 1)

        weekly = self.client.get("/api/analytics/weekly")
        self.assertEqual(weekly.status_code, 200)
        self.assertEqual(weekly.json()[0]["spot_id"], "F3-A")

    def test_alert_snapshot_and_path_traversal_protection(self) -> None:
        ok = self.client.get("/api/alerts/alert_test.jpg")
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.headers["content-type"], "image/jpeg")
        self.assertEqual(ok.content, _TINY_JPEG)

        missing = self.client.get("/api/alerts/missing.jpg")
        self.assertEqual(missing.status_code, 404)

        for evil in ("..%2Fconfig.py", "..\\config.py", ".hidden.jpg", "secret.txt"):
            res = self.client.get(f"/api/alerts/{evil}")
            self.assertIn(res.status_code, (400, 404))

    def test_mjpeg_stream_and_websocket_telemetry(self) -> None:
        bad_overlay = self.client.get("/api/stream?overlay=invalid")
        self.assertEqual(bad_overlay.status_code, 422)

        stream_resp = self.client.get("/api/stream?overlay=hud&max_frames=2")
        self.assertEqual(stream_resp.status_code, 200)
        self.assertIn("multipart/x-mixed-replace", stream_resp.headers["content-type"])
        self.assertEqual(stream_resp.content.count(b"--frame\r\n"), 2)
        self.assertIn(b"Content-Type: image/jpeg", stream_resp.content)
        self.assertIn(_TINY_JPEG, stream_resp.content)

        with self.client.websocket_connect("/ws/telemetry") as ws:
            msg = ws.receive_json()
            validated = SentinelState.model_validate(msg)
            self.assertEqual(validated.connection, "backend_sim")
            ws.send_text("ping")
            # Receive up to 3 frames in case a scheduled 5Hz JSON heartbeat precedes pong
            saw_pong = False
            for _ in range(3):
                frame = ws.receive_text()
                if frame == "pong":
                    saw_pong = True
                    break
            self.assertTrue(saw_pong)

    def test_spa_static_mount_and_api_404_isolation(self) -> None:
        root = self.client.get("/")
        self.assertEqual(root.status_code, 200)
        self.assertIn("Sentinel SPA", root.text)

        spa_route = self.client.get("/analytics/weekly")
        self.assertEqual(spa_route.status_code, 200)
        self.assertIn("Sentinel SPA", spa_route.text)

        # Unknown /api/* routes must NEVER fall back to index.html
        api_404 = self.client.get("/api/nonexistent")
        self.assertEqual(api_404.status_code, 404)
        self.assertIn("application/json", api_404.headers["content-type"])

    def test_v3_flammable_patrol_endpoints_scoring_and_repeat_dumping(self) -> None:
        # 1. Verify Guide 6 scenarios are accepted by /api/sim/scenario
        for scenario in (
            "clear",
            "metal_chair",
            "cardboard_boxes",
            "mixed_compare",
            "unknown_item",
            "occluded",
            "dim_light",
            "unknown_spot",
        ):
            r = self.client.post("/api/sim/scenario", json={"scenario": scenario})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["scenario"], scenario)

        # 2. Verify initial V3 status schema & Round 1 Hazard Score ordering (7.8 > 0.78)
        st1 = SentinelState.model_validate(self.client.get("/api/status").json())
        self.assertEqual(st1.patrol_round, 1)
        self.assertIsNotNone(st1.spot_match)
        assert st1.spot_match is not None
        SpotMatchInfo.model_validate(st1.spot_match.model_dump())
        self.assertFalse(st1.sound_alert_active)
        assert st1.cleanup_queue is not None
        self.assertEqual(len(st1.cleanup_queue), 2)
        self.assertAlmostEqual(st1.cleanup_queue[0].hazard_score, 7.8)
        self.assertAlmostEqual(st1.cleanup_queue[1].hazard_score, 0.78)
        self.assertGreater(
            st1.cleanup_queue[0].hazard_score, st1.cleanup_queue[1].hazard_score
        )

        # 3. POST /api/patrol/advance-round -> Round 2 (11.7 vs 1.17, sound_alert ON!)
        adv2 = self.client.post("/api/patrol/advance-round")
        self.assertEqual(adv2.status_code, 200)
        body2 = adv2.json()
        self.assertTrue(body2["ok"])
        self.assertEqual(body2["patrol_round"], 2)
        self.assertTrue(body2["sound_alert_active"])
        q2 = [CleanupItem.model_validate(item) for item in body2["cleanup_queue"]]
        self.assertAlmostEqual(q2[0].hazard_score, 11.7)
        self.assertTrue(q2[0].sound_alert)
        self.assertAlmostEqual(q2[1].hazard_score, 1.17)
        self.assertFalse(q2[1].sound_alert)

        # 4. Advance to Round 3 -> 2.0x cap (15.6 vs 1.56)
        adv3 = self.client.post("/api/patrol/advance-round")
        self.assertEqual(adv3.status_code, 200)
        q3 = [CleanupItem.model_validate(item) for item in adv3.json()["cleanup_queue"]]
        self.assertAlmostEqual(q3[0].hazard_score, 15.6)
        self.assertAlmostEqual(q3[1].hazard_score, 1.56)

        # 5. POST /api/config/recognition (mode + repeat_threshold)
        rec_orb = self.client.post(
            "/api/config/recognition", json={"mode": "orb", "repeat_threshold": 2}
        )
        self.assertEqual(rec_orb.status_code, 200)
        self.assertEqual(rec_orb.json()["recognition_mode"], "orb")
        self.assertEqual(rec_orb.json()["repeat_threshold"], 2)

        rec_aruco = self.client.post(
            "/api/config/recognition", json={"mode": "aruco"}
        )
        self.assertEqual(rec_aruco.status_code, 200)
        self.assertEqual(rec_aruco.json()["recognition_mode"], "aruco")

        rec_bad = self.client.post(
            "/api/config/recognition", json={"mode": "lidar"}
        )
        self.assertEqual(rec_bad.status_code, 422)

        # 6. POST /api/cleanup/{item_id}/action + repeat-dumping promotion
        act_confirm = self.client.post(
            "/api/cleanup/cln-box-1/action", json={"action": "confirm_correct"}
        )
        self.assertEqual(act_confirm.status_code, 200)
        self.assertEqual(act_confirm.json()["action"], "confirm_correct")

        act_wrong = self.client.post(
            "/api/cleanup/cln-chair-1/action", json={"action": "mark_wrong"}
        )
        self.assertEqual(act_wrong.status_code, 200)
        self.assertEqual(act_wrong.json()["negative_bank_count"], 1)

        # Trigger 2 clear events on F3-B -> repeat_dumping=True -> F3-B promoted to front twice!
        self.engine._find_preset("F3-B")["redump_count"] = 2
        st_rep = SentinelState.model_validate(self.client.get("/api/status").json())
        self.assertEqual(st_rep.next_spot_id, "F3-B")
        assert st_rep.patrol_schedule is not None
        self.assertEqual(st_rep.patrol_schedule[:2], ["F3-B", "F3-B"])

        # Raising repeat_threshold to 3 clears repeat_dumping flag immediately
        rec_dep = self.client.post(
            "/api/config/recognition", json={"repeat_threshold": 3}
        )
        self.assertEqual(rec_dep.status_code, 200)
        self.assertEqual(rec_dep.json()["repeat_threshold"], 3)
        self.assertEqual(rec_dep.json()["next_spot_id"], "F3-A")

        # Unknown item -> 404, invalid action -> 422
        self.assertEqual(
            self.client.post(
                "/api/cleanup/does-not-exist/action", json={"action": "mark_cleared"}
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.post(
                "/api/cleanup/cln-box-1/action", json={"action": "delete_all"}
            ).status_code,
            422,
        )


def _login_admin(app: Any, client: TestClient, password: str = "test-admin-pw") -> None:
    app.state.auth.set_password(password)
    resp = client.post("/api/auth/login", json={"username": "admin", "password": password})
    assert resp.status_code == 200, resp.text


def _wait_gimbal_settled(client: TestClient, timeout: float = 5.0) -> None:
    import time

    deadline = time.monotonic() + timeout
    while client.get("/api/status").json()["gimbal"].get("moving") and time.monotonic() < deadline:
        time.sleep(0.1)


def _capture_when_settled(client: TestClient, spot_id: str, timeout: float = 5.0) -> Any:
    """Reference capture is refused while the gimbal is still moving; retry until it settles."""
    import time

    deadline = time.monotonic() + timeout
    while True:
        resp = client.post("/api/reference/capture", json={"spot_id": spot_id})
        if resp.status_code != 409 or resp.json().get("code") != "gimbal_moving" or time.monotonic() > deadline:
            return resp
        time.sleep(0.1)


class _StubPhotoDetector:
    """One flammable box covering 50% of the photo, one non-flammable 10%, one person."""

    is_simulated = False

    def detect(self, frame_bgr: Any, conf: float = 0.4) -> list[Any]:
        from backend.vision.baseline_diff import Detection

        return [
            Detection("Flammable", 0.9, (0.0, 0.0, 0.5, 1.0), "flammable"),
            Detection("Non-Flammable", 0.8, (0.6, 0.0, 0.8, 0.5), "non_flammable"),
            Detection("Person", 0.9, (0.8, 0.0, 1.0, 1.0), "person"),
        ]


class TestPhotoAnalysis(unittest.TestCase):
    """Stand-alone upload analysis: §5.3 score per item, full frame, no login, no state."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        cfg = Settings(data_dir=Path(self._tmp.name) / "data", force_sim=True)  # auth on, no password
        cfg.ensure_data_dirs()
        self.engine = FakePatrolEngine(alerts_dir=cfg.alerts_dir)
        self.engine.detector = _StubPhotoDetector()
        self.app = create_app(settings=cfg, engine=self.engine)
        self.ctx = TestClient(self.app)
        self.client = self.ctx.__enter__()

    def tearDown(self) -> None:
        self.ctx.__exit__(None, None, None)
        self._tmp.cleanup()

    def _png(self) -> bytes:
        import cv2
        import numpy as np

        ok, enc = cv2.imencode(".png", np.full((240, 320, 3), 200, dtype=np.uint8))
        self.assertTrue(ok)
        return enc.tobytes()

    def test_scores_items_with_unchanged_formula_and_needs_no_login(self) -> None:
        r = self.client.post(
            "/api/analyze/image",
            files={"file": ("corridor.png", self._png(), "image/png")},
            data={"location_coeff": "3.0"},
        )
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual([it["category"] for it in body["items"]], ["flammable", "non_flammable"])
        flam, non = body["items"]
        # 2.0 * 50% * 3.0 * 1.0 / 10 = 30.0 ; 0.2 * 10% * 3.0 / 10 = 0.6
        self.assertAlmostEqual(flam["occupancy_pct"], 50.0, places=1)
        self.assertAlmostEqual(flam["hazard_score"], 30.0, places=1)
        self.assertAlmostEqual(non["hazard_score"], 0.6, places=1)
        self.assertTrue(flam["obstruction"])  # >= 15% at an exit
        self.assertFalse(non["obstruction"])
        self.assertEqual(body["people_excluded"], 1)
        self.assertEqual(body["summary"]["level"], "high")
        self.assertAlmostEqual(body["summary"]["occupied_pct"], 60.0, delta=1.0)
        self.assertTrue(all(0.0 <= v <= 1.0 for it in body["items"] for v in it["bbox"]))
        self.assertTrue(body["annotated_jpeg_base64"])

    def test_corridor_location_uses_30_percent_obstruction_threshold(self) -> None:
        r = self.client.post(
            "/api/analyze/image",
            files={"file": ("c.png", self._png(), "image/png")},
            data={"location_coeff": "1.0"},
        )
        body = r.json()
        self.assertEqual(body["summary"]["obstruction_threshold_pct"], 30.0)
        self.assertAlmostEqual(body["items"][0]["hazard_score"], 10.0, places=1)

    def test_rejects_non_image(self) -> None:
        r = self.client.post("/api/analyze/image", files={"file": ("x.txt", b"hello", "text/plain")})
        self.assertEqual(r.status_code, 400)
        self.assertFalse(r.json()["ok"])


class TestAdminAuth(unittest.TestCase):
    """Gate 3 P0-8: control endpoints need the admin login; viewing stays public."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        cfg = Settings(data_dir=Path(self._tmp.name) / "data", force_sim=True)
        cfg.ensure_data_dirs()
        self.engine = FakePatrolEngine(alerts_dir=cfg.alerts_dir)
        self.app = create_app(settings=cfg, engine=self.engine)
        self.ctx = TestClient(self.app)
        self.client = self.ctx.__enter__()
        self.cfg = cfg

    def tearDown(self) -> None:
        self.ctx.__exit__(None, None, None)
        self._tmp.cleanup()

    def test_no_password_set_blocks_control_but_not_viewing(self) -> None:
        self.assertEqual(self.client.get("/api/status").status_code, 200)
        r = self.client.post("/api/config/thresholds", json={"min_brightness": 50})
        self.assertEqual(r.status_code, 401)
        self.assertEqual(r.json()["code"], "password_not_set")
        me = self.client.get("/api/auth/me").json()
        self.assertFalse(me["password_set"])
        self.assertFalse(me["authenticated"])

    def test_login_logout_cycle_and_hash_only_on_disk(self) -> None:
        self.app.state.auth.set_password("s3cret-pass")
        self.assertNotIn("s3cret-pass", self.cfg.auth_file.read_text(encoding="utf-8"))
        self.assertEqual(self.client.post("/api/patrol/toggle", json={"running": True}).status_code, 401)
        bad = self.client.post("/api/auth/login", json={"username": "admin", "password": "nope"})
        self.assertEqual(bad.status_code, 401)
        ok = self.client.post("/api/auth/login", json={"username": "admin", "password": "s3cret-pass"})
        self.assertEqual(ok.status_code, 200)
        self.assertIn("httponly", ok.headers.get("set-cookie", "").lower())
        self.assertEqual(self.client.post("/api/patrol/toggle", json={"running": True}).status_code, 200)
        self.assertTrue(self.client.get("/api/auth/me").json()["authenticated"])
        self.client.post("/api/auth/logout")
        self.assertEqual(self.client.post("/api/patrol/toggle", json={"running": False}).status_code, 401)

    def test_repeated_failures_are_rate_limited(self) -> None:
        self.app.state.auth.set_password("s3cret-pass")
        codes = [
            self.client.post("/api/auth/login", json={"username": "admin", "password": f"x{i}"}).status_code
            for i in range(6)
        ]
        self.assertEqual(codes[:5], [401] * 5)
        self.assertEqual(codes[5], 429)
        # Even the right password is refused while locked out
        locked = self.client.post("/api/auth/login", json={"username": "admin", "password": "s3cret-pass"})
        self.assertEqual(locked.status_code, 429)

    def test_threshold_upper_bounds_reject_blinding_values(self) -> None:
        _login_admin(self.app, self.client)
        self.assertEqual(self.client.post("/api/config/thresholds", json={"min_brightness": 255}).status_code, 422)
        self.assertEqual(self.client.post("/api/config/thresholds", json={"ebike_conf": 0.99}).status_code, 422)

    def test_eeprom_calibration_is_local_only(self) -> None:
        _login_admin(self.app, self.client)
        remote = TestClient(self.app, client=("192.168.1.50", 50000))
        remote.cookies.update(self.client.cookies)
        r = remote.post("/api/gimbal/calibrate", json={"confirm": "YES"})
        self.assertEqual(r.status_code, 403)


class TestRealEngineIntegration(unittest.TestCase):
    """End-to-end smoke test wiring FastAPI with the real PatrolEngine in sim mode."""

    def test_real_patrol_engine_end_to_end(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                _login_admin(app, client)
                status = client.get("/api/status")
                self.assertEqual(status.status_code, 200)
                parsed = SentinelState.model_validate(status.json())
                self.assertEqual(parsed.connection, "backend_sim")
                self.assertGreaterEqual(len(parsed.presets), 2)
                target_spot = parsed.presets[1].id

                self.assertEqual(
                    client.post("/api/mode", json={"mode": "manual"}).status_code, 200
                )
                self.assertEqual(
                    client.post("/api/patrol/toggle", json={"running": False}).status_code,
                    200,
                )
                self.assertEqual(
                    client.post(f"/api/presets/{target_spot}/goto").status_code, 200
                )
                _wait_gimbal_settled(client)
                self.assertEqual(
                    client.post(f"/api/presets/{target_spot}/save-pose").status_code, 200
                )
                self.assertEqual(
                    client.post(
                        f"/api/presets/{target_spot}/zone",
                        json={"zone": [0.16, 0.36, 0.84, 0.92]},
                    ).status_code,
                    200,
                )
                cap = _capture_when_settled(client, target_spot)
                self.assertEqual(cap.status_code, 200, cap.text)
                # Gate 3 P1-1: capturing another spot's reference from here is refused
                other_spot = next(p.id for p in parsed.presets if p.id != target_spot)
                wrong = client.post("/api/reference/capture", json={"spot_id": other_spot})
                self.assertEqual(wrong.status_code, 409, wrong.text)
                self.assertEqual(wrong.json()["code"], "not_at_spot")
                forced_no_reason = client.post(
                    "/api/reference/capture", json={"spot_id": target_spot, "force": True}
                )
                self.assertEqual(forced_no_reason.status_code, 400)
                self.assertEqual(
                    client.post("/api/gimbal/move", json={"yaw": 1900, "pitch": 2050}).status_code,
                    200,
                )
                self.assertEqual(
                    client.post(
                        "/api/gimbal/jog", json={"delta_yaw": 40, "delta_pitch": -20}
                    ).status_code,
                    200,
                )
                self.assertEqual(
                    client.post("/api/gimbal/center").status_code, 200
                )

                torque_off = client.post("/api/gimbal/torque", json={"enabled": False})
                self.assertEqual(torque_off.status_code, 200)
                self.assertTrue(torque_off.json()["ok"])
                self.assertFalse(torque_off.json()["torque_enabled"])
                self.assertIn("gimbal", torque_off.json())
                GimbalTelemetry.model_validate(torque_off.json()["gimbal"])

                torque_on = client.post("/api/gimbal/torque", json={"enabled": True})
                self.assertEqual(torque_on.status_code, 200)
                self.assertTrue(torque_on.json()["torque_enabled"])

                reject = client.post(
                    "/api/gimbal/calibrate", json={"axis": "both", "confirm": "NO"}
                )
                self.assertEqual(reject.status_code, 200)
                self.assertFalse(reject.json()["ok"])

                confirm = client.post(
                    "/api/gimbal/calibrate", json={"axis": "both", "confirm": "YES"}
                )
                self.assertEqual(confirm.status_code, 200)
                self.assertTrue(confirm.json()["ok"])

                self.assertEqual(
                    client.post("/api/config/pid", json={"kp_x": 0.25}).status_code, 200
                )
                self.assertEqual(
                    client.post(
                        "/api/config/thresholds", json={"ebike_conf": 0.42}
                    ).status_code,
                    200,
                )
                self.assertEqual(
                    client.post("/api/sim/scenario", json={"scenario": "ebike"}).status_code,
                    200,
                )
                self.assertEqual(client.get("/api/incidents").status_code, 200)
                self.assertEqual(client.get("/api/analytics/weekly").status_code, 200)

                stream = client.get("/api/stream?overlay=hud&max_frames=1")
                self.assertEqual(stream.status_code, 200)
                self.assertIn(b"--frame\r\n", stream.content)
                self.assertIn(b"Content-Type: image/jpeg", stream.content)

                with client.websocket_connect("/ws/telemetry") as ws:
                    ws_state = SentinelState.model_validate(ws.receive_json())
                    self.assertEqual(ws_state.connection, "backend_sim")

    def test_freewheel_torque_interlock_inhibits_patrol_and_pid(self) -> None:
        """Regression test for P1 #1 (#78/#85): Freewheel pauses patrol and blocks moves."""
        import time

        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                _login_admin(app, client)
                engine = app.state.engine
                # Ensure patrol starts running with torque enabled
                self.assertEqual(
                    client.post("/api/mode", json={"mode": "patrol"}).status_code, 200
                )
                self.assertEqual(
                    client.post("/api/patrol/toggle", json={"running": True}).status_code,
                    200,
                )
                before = client.get("/api/status").json()
                self.assertTrue(before["patrol_running"])
                self.assertTrue(before["gimbal"]["torque_enabled"])

                # Release torque (Freewheel): must immediately pause patrol
                off = client.post("/api/gimbal/torque", json={"enabled": False})
                self.assertEqual(off.status_code, 200)
                self.assertFalse(off.json()["torque_enabled"])
                self.assertFalse(off.json()["gimbal"]["torque_enabled"])

                status_free = client.get("/api/status").json()
                self.assertFalse(status_free["patrol_running"])
                self.assertFalse(status_free["gimbal"]["torque_enabled"])
                spot_before = status_free["active_spot_id"]

                with (
                    patch.object(
                        engine.gimbal, "move_to", wraps=engine.gimbal.move_to
                    ) as spy_move,
                    patch.object(
                        engine.gimbal, "jog", wraps=engine.gimbal.jog
                    ) as spy_jog,
                ):
                    # Attempting to resume patrol while freewheeling must stay inhibited
                    res_toggle = client.post("/api/patrol/toggle", json={"running": True})
                    self.assertEqual(res_toggle.status_code, 200)
                    self.assertFalse(client.get("/api/status").json()["patrol_running"])

                    # Forcing a patrol dwell tick must not advance spot or energize servos
                    engine._maybe_advance_patrol(time.monotonic() + 999.0)
                    self.assertEqual(spy_move.call_count, 0)
                    self.assertEqual(spy_jog.call_count, 0)
                    self.assertEqual(
                        client.get("/api/status").json()["active_spot_id"], spot_before
                    )

                    # Switching to PID track mode with an active e-bike target must also not jog
                    self.assertEqual(
                        client.post("/api/mode", json={"mode": "track"}).status_code, 200
                    )
                    self.assertEqual(
                        client.post("/api/sim/scenario", json={"scenario": "ebike"}).status_code,
                        200,
                    )
                    time.sleep(0.25)
                    self.assertEqual(spy_move.call_count, 0)
                    self.assertEqual(spy_jog.call_count, 0)
                    self.assertFalse(
                        client.get("/api/status").json()["gimbal"]["torque_enabled"]
                    )

                    # Re-enable torque -> patrol and gimbal moves cleanly resume
                    on = client.post("/api/gimbal/torque", json={"enabled": True})
                    self.assertEqual(on.status_code, 200)
                    self.assertTrue(on.json()["torque_enabled"])
                    self.assertTrue(on.json()["gimbal"]["torque_enabled"])

                    self.assertEqual(
                        client.post("/api/mode", json={"mode": "patrol"}).status_code, 200
                    )
                    self.assertEqual(
                        client.post("/api/patrol/toggle", json={"running": True}).status_code,
                        200,
                    )
                    self.assertTrue(client.get("/api/status").json()["patrol_running"])

                    engine._maybe_advance_patrol(time.monotonic() + 999.0)
                    self.assertGreaterEqual(spy_move.call_count, 1)
                    self.assertNotEqual(
                        client.get("/api/status").json()["active_spot_id"], spot_before
                    )


if __name__ == "__main__":
    unittest.main()


class TestSimulatedReferenceInvalidation(unittest.TestCase):
    """Gate 3 P0-5: cartoon simulator baselines are dropped once a real camera is used."""

    def test_sim_marked_refs_are_dropped_but_real_captures_survive(self) -> None:
        import numpy as np

        from backend.core.storage import StorageManager

        with tempfile.TemporaryDirectory() as tmp:
            store = StorageManager(data_dir=Path(tmp) / "data")
            frame = np.full((48, 64, 3), 120, dtype=np.uint8)
            store.save_reference("A", frame)
            store.mark_reference_simulated("A")
            store.save_reference("B", frame)
            store.mark_reference_simulated("B")
            store.save_reference("B", frame)  # real capture over B clears its sim marker
            self.assertEqual(store.drop_simulated_references(), ["A"])
            self.assertFalse(store.has_reference("A"))
            self.assertTrue(store.has_reference("B"))
            store.close()


class TestPoseSpotRecognition(unittest.TestCase):
    """No reference image: the real gimbal's resting pose names the spot."""

    def _engine(self, pose):
        from backend.core.patrol_engine import PatrolEngine

        eng = PatrolEngine.__new__(PatrolEngine)
        eng._cached_pose = pose
        eng._pitch_sweep_ticks = 300
        return eng

    def _pose(self, yaw, pitch, *, simulated=False, connected=True, moving=False):
        from backend.hardware.sts3215_driver import ServoPose

        return ServoPose(yaw, pitch, 0.0, 0.0, connected, simulated, True, moving)

    def test_pose_picks_the_preset_the_gimbal_rests_at(self) -> None:
        from backend.core.storage import PresetSpot

        presets = [PresetSpot("A", "a", "3F", 1500, 2048), PresetSpot("B", "b", "3F", 2048, 2048)]
        self.assertEqual(self._engine(self._pose(2070, 2048))._spot_from_pose(presets).id, "B")
        # Pitch sweep (±300 ticks) still counts as the same spot.
        self.assertEqual(self._engine(self._pose(1490, 2048 + 350))._spot_from_pose(presets).id, "A")
        # Between spots, moving, or simulated: no pose match.
        self.assertIsNone(self._engine(self._pose(1800, 2048))._spot_from_pose(presets))
        self.assertIsNone(self._engine(self._pose(2048, 2048, moving=True))._spot_from_pose(presets))
        self.assertIsNone(self._engine(self._pose(2048, 2048, simulated=True))._spot_from_pose(presets))


class TestIncidentFlickerDedup(unittest.TestCase):
    """Real-camera flicker (seen on the Pi): BLOCKED/CLEAR/UNREADABLE and P1/P2 flips
    every few seconds must not log a new incident each time."""

    def test_flicker_within_cooldown_is_one_incident(self) -> None:
        from backend.core.storage import StorageManager

        with tempfile.TemporaryDirectory() as tmp:
            sm = StorageManager(data_dir=Path(tmp) / "data", simulated=False)
            seq = [
                ("BLOCKED", "P1_FLAMMABLE"), ("CLEAR", "NONE"), ("BLOCKED", "P1_FLAMMABLE"),
                ("BLOCKED", "P2_OBSTACLE"), ("BLOCKED", "P1_FLAMMABLE"), ("UNREADABLE", "P3_REVIEW"),
                ("BLOCKED", "P1_FLAMMABLE"), ("CLEAR", "NONE"), ("BLOCKED", "P1_FLAMMABLE"),
            ]
            created = [
                sm.record_inspection(spot_id="B", spot_name="b", state=st, priority=pr, label="x",
                                     occupancy_ratio=0.2, streak=1)
                for st, pr in seq
            ]
            self.assertEqual(sum(c is not None for c in created), 1)
            sm.close()


class TestSessionPersistence(unittest.TestCase):
    def test_login_survives_a_server_restart_and_logout_ends_it(self) -> None:
        from backend.server.auth import AuthManager

        with tempfile.TemporaryDirectory() as tmp:
            auth_file = Path(tmp) / "auth.json"
            first = AuthManager(auth_file)
            first.set_password("secret-pw")
            token = first.login("admin", "secret-pw", "1.2.3.4")
            self.assertTrue(first.validate(token))
            self.assertNotIn(token, (Path(tmp) / "sessions.json").read_text())  # only hashes on disk
            restarted = AuthManager(auth_file)
            self.assertTrue(restarted.validate(token))
            restarted.logout(token)
            self.assertFalse(AuthManager(auth_file).validate(token))


class TestPlacerSnapshot(unittest.TestCase):
    """A new item gets the latest person-in-view frame from the same spot (within 3 min)."""

    def test_latest_person_frame_at_the_same_spot_is_used(self) -> None:
        import threading
        import time as _time
        from collections import deque
        from types import SimpleNamespace

        import numpy as np

        from backend.core.patrol_engine import PatrolEngine
        from backend.vision.baseline_diff import Detection, QualityReport

        saved: list[str] = []
        eng = PatrolEngine.__new__(PatrolEngine)
        eng._lock = threading.RLock()
        eng._quality = QualityReport(True, 100.0, 100.0, True, 1.0, None)
        eng._render_frame = lambda frame, res, zone, mode="hud": frame
        eng.storage = SimpleNamespace(
            save_alert_snapshot=lambda spot, img: (saved.append(spot) or ("p", f"/api/alerts/{spot}.jpg"))
        )
        person = Detection(label="person", confidence=0.6, bbox=(0.1, 0.1, 0.4, 0.9), category="person")
        frame = np.zeros((48, 64, 3), dtype=np.uint8)
        now = _time.monotonic()
        eng._person_sightings = deque(
            [(now - 400, "B", frame, [person]), (now - 30, "A", frame, [person]), (now - 20, "B", frame, [person])]
        )
        self.assertEqual(eng._placer_snapshot("B"), "/api/alerts/B_person.jpg")
        self.assertIsNone(eng._placer_snapshot("C"))  # nobody seen at C
        eng._person_sightings = deque([(now - 400, "B", frame, [person])])
        self.assertIsNone(eng._placer_snapshot("B"))  # too long ago


class TestSpotCount(unittest.TestCase):
    """Patrol spots can be added and removed: at least 1, at most 5."""

    def test_add_up_to_five_and_delete_down_to_one(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                # Writes need the admin login.
                self.assertEqual(client.post("/api/presets", json={"name": "x"}).status_code, 401)
                _login_admin(app, client)
                ids = lambda: [p["id"] for p in client.get("/api/status").json()["presets"]]  # noqa: E731
                self.assertEqual(ids(), ["A", "B", "C"])

                r = client.post("/api/presets", json={"name": "Lift lobby / 电梯厅", "location_coeff": 2.0})
                self.assertEqual(r.status_code, 200, r.text)
                self.assertEqual(r.json()["spot"]["id"], "D")
                self.assertEqual(client.post("/api/presets", json={"location_coeff": 3.0}).status_code, 200)
                self.assertEqual(ids(), ["A", "B", "C", "D", "E"])
                over = client.post("/api/presets", json={"location_coeff": 1.0})
                self.assertEqual(over.status_code, 400)  # a 6th spot is refused
                self.assertEqual(client.post("/api/presets", json={"location_coeff": 7.0}).status_code, 400)

                for sid in ("B", "C", "D", "E"):
                    self.assertEqual(client.delete(f"/api/presets/{sid}").status_code, 200)
                self.assertEqual(ids(), ["A"])
                self.assertEqual(client.delete("/api/presets/A").status_code, 400)  # last one stays
                self.assertEqual(client.delete("/api/presets/Z").status_code, 404)
                status = client.get("/api/status").json()
                self.assertEqual(status["patrol_schedule"], ["A"])
                self.assertEqual(status["active_spot_id"], "A")
                # A freed id is reused.
                self.assertEqual(client.post("/api/presets", json={"location_coeff": 1.0}).json()["spot"]["id"], "B")


import time  # noqa: E402


class TestAreaScan(unittest.TestCase):
    """360° scan: hot directions become spots; existing directions are not duplicated."""

    def test_scan_adds_hotspots_only_where_flammables_pile_up(self) -> None:
        from backend.vision.baseline_diff import Detection

        class _HotEastDetector:
            """Big flammable pile when the gimbal faces yaw ~ +90° (tick ~3072)."""

            is_simulated = False

            def __init__(self, engine_ref: list) -> None:
                self.engine_ref = engine_ref

            def detect(self, frame, conf=0.4):
                yaw = self.engine_ref[0].gimbal.get_pose().yaw
                if abs(yaw - 3072) < 200:
                    return [Detection(label="flammable", confidence=0.9, bbox=[0.1, 0.1, 0.6, 0.7],
                                      category="flammable", in_zone=False)]
                return []

        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                _login_admin(app, client)
                eng = app.state.engine
                ref: list = [eng]
                eng.detector = _HotEastDetector(ref)
                before = {p.id for p in eng.storage.list_presets()}
                res = client.post("/api/scan/start", json={"yaw_step_deg": 90})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(client.post("/api/scan/start", json={}).status_code, 409)  # already running
                deadline = time.time() + 60
                while time.time() < deadline and eng.get_snapshot_state()["area_scan"]["running"]:
                    time.sleep(0.2)
                scan = eng.get_snapshot_state()["area_scan"]
                self.assertFalse(scan["running"])
                self.assertEqual(scan["done"], scan["total"])
                self.assertEqual(len(scan["added"]), 1, scan)
                hot = scan["added"][0]
                self.assertAlmostEqual(hot["yaw_deg"], 90.0, delta=1.0)
                after = {p.id for p in eng.storage.list_presets()}
                self.assertEqual(after - before, {hot["id"]})
                # A second scan finds the same pile but does not add the same place twice.
                self.assertEqual(client.post("/api/scan/start", json={"yaw_step_deg": 90}).status_code, 200)
                deadline = time.time() + 60
                while time.time() < deadline and eng.get_snapshot_state()["area_scan"]["running"]:
                    time.sleep(0.2)
                self.assertEqual(eng.get_snapshot_state()["area_scan"]["added"], [])

    def test_patrol_pause_and_stop_interrupt_a_scan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                _login_admin(app, client)
                eng = app.state.engine
                for stop in (lambda: client.post("/api/patrol/toggle", json={"running": False}),
                             lambda: client.post("/api/scan/stop"),
                             lambda: client.post("/api/gimbal/jog", json={"delta_yaw": 20})):
                    self.assertEqual(client.post("/api/scan/start", json={"yaw_step_deg": 10}).status_code, 200)
                    time.sleep(1.0)
                    t0 = time.time()
                    self.assertEqual(stop().status_code, 200)
                    while time.time() - t0 < 10 and eng.get_snapshot_state()["area_scan"]["running"]:
                        time.sleep(0.1)
                    st = eng.get_snapshot_state()["area_scan"]
                    self.assertFalse(st["running"])
                    self.assertEqual(st["message"], "stopped")
                    self.assertLess(time.time() - t0, 8.0)
                    self.assertEqual(st["added"], [])

    def test_scan_requires_admin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
            app = create_app(settings=cfg)
            with TestClient(app) as client:
                self.assertEqual(client.post("/api/scan/start", json={}).status_code, 401)


import json  # noqa: E402
import threading  # noqa: E402


class TestAutoRecheck(unittest.TestCase):
    """Items not seen for N s are rechecked: gone -> deleted, still there -> message."""

    def _engine(self, tmp: str):
        cfg = Settings(data_dir=Path(tmp) / "data", force_sim=True, pitch_sweep_ticks=0)
        app = create_app(settings=cfg)
        return app, cfg

    def _seed(self, eng, spot_id: str, bbox=(0.2, 0.3, 0.5, 0.8)):
        from backend.vision.hazard_scoring import TrackedHazard

        hz = TrackedHazard(object_id=f"{spot_id}-H9001", spot_id=spot_id, spot_name="x", category="flammable",
                           label="flammable", confidence=0.8, bbox=bbox, occupancy_pct=15.0, flammable_coeff=2.0,
                           location_coeff=2.0, rounds_present=1, round_coeff=1.0, hazard_score=6.0,
                           first_seen="2026-12-11T00:00:00Z", needs_human=False, sound_alert=False)
        with eng.tracker._lock:
            eng.tracker._active[spot_id] = [hz]
        preset = eng.storage.get_preset(spot_id)
        eng._note_items_seen(preset, [hz])
        eng._item_meta[hz.object_id]["seen_mono"] -= 1000  # long ago
        return hz, preset

    def _fake_inspections(self, eng, preset, present: list):
        """Stand-in for two readable inspections of ``preset`` (real ones are disabled)."""
        def run():
            for _ in range(2):
                time.sleep(0.4)
                with eng.tracker._lock:
                    eng.tracker._active[preset.id] = list(present)
                eng._note_items_seen(preset, present)
        threading.Thread(target=run, daemon=True).start()

    def test_removed_item_is_deleted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app, _ = self._engine(tmp)
            with TestClient(app):
                eng = app.state.engine
                eng._run_inspection_step = lambda **kw: None
                eng._recheck_after_sec = 0.0  # keep the background loop out of the way
                hz, preset = self._seed(eng, "B")
                self._fake_inspections(eng, preset, present=[])
                eng._run_recheck(preset, [hz])
                self.assertEqual([h.object_id for h in eng.tracker.get_all_hazards()], [])
                msgs = eng.notifier.recent()
                self.assertEqual(msgs[0]["kind"], "removed")
                self.assertEqual(eng.get_snapshot_state()["recheck"]["last"]["result"], "removed")

    def test_item_still_there_sends_message(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app, _ = self._engine(tmp)
            with TestClient(app):
                eng = app.state.engine
                eng._run_inspection_step = lambda **kw: None
                eng._recheck_after_sec = 0.0
                hz, preset = self._seed(eng, "B")
                self._fake_inspections(eng, preset, present=[hz])
                eng._run_recheck(preset, [hz])
                self.assertEqual([h.object_id for h in eng.tracker.get_all_hazards()], [hz.object_id])
                msg = eng.notifier.recent()[0]
                self.assertEqual(msg["kind"], "still_there")
                self.assertIn("易燃物", msg["text_zh"])
                item = eng.get_snapshot_state()["cleanup_queue"][0] if eng.get_snapshot_state()["cleanup_queue"] else None
                if item is not None:
                    self.assertEqual(item["location"]["spot_id"], "B")

    def test_background_loop_picks_stale_items_and_respects_manual_quiet(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app, _ = self._engine(tmp)
            with TestClient(app):
                eng = app.state.engine
                eng._run_inspection_step = lambda **kw: None
                eng._recheck_after_sec = 0.0
                hz, preset = self._seed(eng, "C")
                eng._recheck_after_sec = 60.0
                eng._last_manual_at = time.monotonic()  # operator just moved the gimbal
                self.assertIsNone(eng._recheck_candidate())
                eng._last_manual_at = 0.0
                cand = eng._recheck_candidate()
                self.assertIsNotNone(cand)
                self.assertEqual(cand[0].id, "C")

    def test_config_api_validates_and_persists(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            app, cfg = self._engine(tmp)
            with TestClient(app) as client:
                self.assertEqual(client.post("/api/recheck", json={"after_sec": 120}).status_code, 401)
                _login_admin(app, client)
                self.assertEqual(client.post("/api/recheck", json={"after_sec": 5}).status_code, 400)
                self.assertEqual(client.post("/api/recheck", json={"webhook_url": "ftp://x"}).status_code, 400)
                res = client.post("/api/recheck", json={"after_sec": 120, "webhook_url": ""})
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(client.get("/api/recheck").json()["after_sec"], 120)
                saved = json.loads((Path(cfg.data_dir) / "recheck.json").read_text(encoding="utf-8"))
                self.assertEqual(saved["after_sec"], 120)
                self.assertEqual(client.post("/api/notify/test").status_code, 200)
                self.assertEqual(client.get("/api/status").json()["notifications"][0]["kind"], "test")


class TestWebhookBody(unittest.TestCase):
    def test_bot_formats(self) -> None:
        from backend.core.notifier import webhook_body

        self.assertEqual(webhook_body("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k", "hi", {})["msgtype"], "text")
        self.assertEqual(webhook_body("https://oapi.dingtalk.com/robot/send?access_token=t", "hi", {})["text"]["content"], "hi")
        self.assertEqual(webhook_body("https://open.feishu.cn/open-apis/bot/v2/hook/x", "hi", {})["content"]["text"], "hi")
        self.assertEqual(webhook_body("https://example.org/hook", "hi", {"kind": "x"}), {"text": "hi", "kind": "x"})


class TestLiveStaticGate(unittest.TestCase):
    """The live model is skipped while the view is unchanged and runs again on change."""

    def _engine(self):
        from backend.core.patrol_engine import PatrolEngine

        eng = PatrolEngine.__new__(PatrolEngine)
        eng._live_gate_enabled = True
        eng._live_gate_thumb = None
        eng._live_gate_at = 0.0
        eng._live_apply_lock = threading.Lock()
        eng._cached_pose = None
        return eng

    def test_static_frame_is_skipped_and_change_is_not(self):
        import numpy as np

        eng = self._engine()
        rng = np.random.default_rng(0)
        frame = rng.integers(0, 255, (360, 640, 3), dtype=np.uint8)
        self.assertFalse(eng._live_scene_unchanged(frame))  # first frame: run the model
        noisy = np.clip(frame.astype(np.int16) + rng.integers(-3, 4, frame.shape), 0, 255).astype(np.uint8)
        self.assertTrue(eng._live_scene_unchanged(noisy))  # sensor noise: reuse
        changed = frame.copy()
        changed[150:210, 300:380] = 255  # a small new object (~2 % of the frame)
        self.assertFalse(eng._live_scene_unchanged(changed))

    def test_forced_refresh_after_timeout(self):
        import numpy as np

        eng = self._engine()
        frame = np.full((360, 640, 3), 90, np.uint8)
        eng._live_scene_unchanged(frame)
        eng._live_gate_at -= eng.LIVE_STATIC_REFRESH_SEC + 0.1
        self.assertFalse(eng._live_scene_unchanged(frame))


class TestGimbalMissingRefusesMotion(unittest.TestCase):
    """Real camera + simulated gimbal: motion must be refused, not silently faked."""

    def _engine(self):
        from types import SimpleNamespace

        from backend.core.patrol_engine import PatrolEngine

        eng = PatrolEngine.__new__(PatrolEngine)
        eng._cached_pose = SimpleNamespace(simulated=True)
        eng.camera = SimpleNamespace(is_simulated=False)
        eng.gimbal = SimpleNamespace(is_simulated=True)
        return eng

    def test_motion_refused_with_real_camera_and_sim_gimbal(self):
        from backend.core.patrol_engine import GimbalUnavailableError

        eng = self._engine()
        self.assertIsNotNone(eng.gimbal_unavailable_reason())
        with self.assertRaises(GimbalUnavailableError):
            eng.set_patrol_running(True)
        with self.assertRaises(GimbalUnavailableError):
            eng.goto_preset("A")
        with self.assertRaises(GimbalUnavailableError):
            eng._manual_gimbal_command(lambda: None)

    def test_full_simulation_still_moves(self):
        eng = self._engine()
        eng.camera.is_simulated = True
        self.assertIsNone(eng.gimbal_unavailable_reason())

    def test_api_returns_409_with_code(self):
        import tempfile

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        app = create_app(settings=Settings(data_dir=Path(tmp.name) / "data", force_sim=True))
        with TestClient(app) as c:
            _login_admin(app, c)
            eng = app.state.engine
            eng.gimbal_unavailable_reason = lambda: "Gimbal not connected"
            r = c.post("/api/patrol/toggle", json={"running": True})
            self.assertEqual(r.status_code, 409, r.text)
            self.assertEqual(r.json()["code"], "gimbal_unavailable")
            self.assertEqual(c.get("/api/status").json()["gimbal_unavailable"], "Gimbal not connected")
