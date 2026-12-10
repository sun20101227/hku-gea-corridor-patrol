"""Unit tests for backend.hardware STS3215 gimbal drivers and PID controller.

Runnable with either ``pytest tests/test_hardware.py`` or
``python -m unittest tests/test_hardware.py``.
"""

from __future__ import annotations

import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

# Ensure project root is importable when invoked directly.
_PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

import backend.hardware as hw_pkg
import backend.hardware.sts3215_driver as drv_mod
from backend.hardware import (
    ADDR_EEPROM_LOCK,
    ADDR_MODE,
    ADDR_OFFSET,
    ADDR_TORQUE,
    BAUDRATE,
    CALIBRATE_MIDDLE,
    CENTER_POS,
    MAX_POS,
    MIN_POS,
    SERVO_ID_PITCH,
    SERVO_ID_YAW,
    BaseGimbalDriver,
    CalibrationResult,
    GimbalPIDController,
    MockGimbalDriver,
    PIDConfig,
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


class _FakePortHandler:
    """In-memory stand-in for scservo_sdk.PortHandler."""

    allowed_ports: set[str] | None = None

    def __init__(self, port_name: str) -> None:
        self.port_name = port_name
        self.is_open = False
        self.is_using = False
        self.baudrate: int | None = None
        self.open_count = 0
        self.close_count = 0
        self.set_baud_count = 0

    def openPort(self) -> bool:
        if self.allowed_ports is not None and self.port_name not in self.allowed_ports:
            return False
        self.is_open = True
        self.open_count += 1
        return True

    def closePort(self) -> None:
        self.is_open = False
        self.close_count += 1

    def setBaudRate(self, baudrate: int) -> bool:
        self.baudrate = baudrate
        self.is_open = True
        self.set_baud_count += 1
        return True


class _FakeSmsSts:
    """In-memory stand-in for scservo_sdk.sms_sts matching STS3215 firmware."""

    respond_ports: set[str] | None = None

    def __init__(self, port_handler: _FakePortHandler) -> None:
        self.portHandler = port_handler
        self.regs: dict[int, dict[int, int]] = {
            SERVO_ID_YAW: {
                ADDR_MODE: 0,
                ADDR_TORQUE: 1,
                ADDR_EEPROM_LOCK: 1,
                ADDR_OFFSET: 0,
            },
            SERVO_ID_PITCH: {
                ADDR_MODE: 0,
                ADDR_TORQUE: 1,
                ADDR_EEPROM_LOCK: 1,
                ADDR_OFFSET: 0,
            },
        }
        self.pos: dict[int, int] = {SERVO_ID_YAW: 2200, SERVO_ID_PITCH: 1900}
        self.moving: dict[int, int] = {SERVO_ID_YAW: 0, SERVO_ID_PITCH: 0}
        self.volt_decivolt: dict[int, int] = {SERVO_ID_YAW: 119, SERVO_ID_PITCH: 118}
        self.temp_c: dict[int, int] = {SERVO_ID_YAW: 36, SERVO_ID_PITCH: 37}
        self.load_raw: dict[int, int] = {SERVO_ID_YAW: -145, SERVO_ID_PITCH: 0x400 | 220}
        self.writes: list[tuple[int, int, int]] = []
        self.fail_next_reads: int = 0
        self.inject_servo_fault_on_read: bool = False
        self.drop_calibrate_ack: bool = False
        self.calibrate_write_count: int = 0
        self.health_read_calls: int = 0
        self.pos_read_calls: int = 0

    @staticmethod
    def _encode_offset(signed_val: int) -> int:
        mag = abs(signed_val) & 0x7FF
        return (mag | 0x800) if signed_val < 0 else mag

    def getTxRxResult(self, result: int) -> str:
        return f"COMM_ERR({result})"

    def getRxPacketError(self, error: int) -> str:
        return f"SERVO_FAULT({error})"

    def ping(self, servo_id: int) -> tuple[int, int, int]:
        if self.respond_ports is not None and self.portHandler.port_name not in self.respond_ports:
            return 0, -1, 0
        if servo_id in self.pos:
            return 777, 0, 0
        return 0, -1, 0

    def ReadPos(self, servo_id: int) -> tuple[int, int, int]:
        self.pos_read_calls += 1
        if self.inject_servo_fault_on_read:
            return 0, 0, 0x04
        if self.fail_next_reads > 0:
            self.fail_next_reads -= 1
            self.portHandler.is_using = True
            return 0, -1, 0
        return self.pos[servo_id], 0, 0

    def ReadMoving(self, servo_id: int) -> tuple[int, int, int]:
        return self.moving[servo_id], 0, 0

    def ReadVolt(self, servo_id: int) -> tuple[int, int, int]:
        self.health_read_calls += 1
        return self.volt_decivolt[servo_id], 0, 0

    def ReadTemper(self, servo_id: int) -> tuple[int, int, int]:
        return self.temp_c[servo_id], 0, 0

    def ReadLoad(self, servo_id: int) -> tuple[int, int, int]:
        return self.load_raw[servo_id], 0, 0

    def read1ByteTxRx(self, servo_id: int, address: int) -> tuple[int, int, int]:
        return self.regs[servo_id][address], 0, 0

    def read2ByteTxRx(self, servo_id: int, address: int) -> tuple[int, int, int]:
        return self.regs[servo_id][address], 0, 0

    def write1ByteTxRx(self, servo_id: int, address: int, value: int) -> tuple[int, int]:
        self.writes.append((servo_id, address, value))
        if address == ADDR_TORQUE and value == CALIBRATE_MIDDLE:
            self.calibrate_write_count += 1
            if self.regs[servo_id][ADDR_EEPROM_LOCK] != 0:
                return 0, 0x20  # Fault if EEPROM locked
            old_signed = decode_offset(self.regs[servo_id][ADDR_OFFSET])
            delta = self.pos[servo_id] - CENTER_POS
            self.regs[servo_id][ADDR_OFFSET] = self._encode_offset(old_signed + delta)
            self.pos[servo_id] = CENTER_POS
            if self.drop_calibrate_ack:
                return -1, 0  # Firmware applied write, but serial reply was dropped
            return 0, 0
        self.regs[servo_id][address] = value
        return 0, 0

    def WritePosEx(self, servo_id: int, target: int, speed: int, acc: int) -> tuple[int, int]:
        self.pos[servo_id] = target
        self.regs[servo_id][ADDR_TORQUE] = 1
        return 0, 0


class TestRegisterConstantsAndHelpers(unittest.TestCase):
    """Verify exact HKU GEA hardware register constants, math, platform & port helpers."""

    def test_official_constants(self) -> None:
        self.assertEqual(SERVO_ID_YAW, 1)
        self.assertEqual(SERVO_ID_PITCH, 2)
        self.assertEqual(BAUDRATE, 115200)
        self.assertEqual(MIN_POS, 0)
        self.assertEqual(MAX_POS, 4095)
        self.assertEqual(CENTER_POS, 2048)
        self.assertEqual(ADDR_OFFSET, 31)
        self.assertEqual(ADDR_MODE, 33)
        self.assertEqual(ADDR_TORQUE, 40)
        self.assertEqual(ADDR_EEPROM_LOCK, 55)
        self.assertEqual(CALIBRATE_MIDDLE, 128)

    def test_ticks_to_deg_accuracy(self) -> None:
        self.assertAlmostEqual(ticks_to_deg(2048), 0.0, places=9)
        self.assertAlmostEqual(ticks_to_deg(3072), 90.0, places=9)
        self.assertAlmostEqual(ticks_to_deg(1024), -90.0, places=9)
        self.assertAlmostEqual(ticks_to_deg(0), -180.0, places=9)
        self.assertAlmostEqual(ticks_to_deg(4095), (4095 - 2048) * 360.0 / 4096.0, places=9)

    def test_clamp_offset_and_load_math(self) -> None:
        self.assertEqual(clamp_pos(-50), 0)
        self.assertEqual(clamp_pos(5000), 4095)
        self.assertEqual(clamp_pos(2047.6), 2048)
        self.assertEqual(decode_offset(0x0000), 0)
        self.assertEqual(decode_offset(0x0098), 152)
        self.assertEqual(decode_offset(0x0898), -152)
        self.assertEqual(offset_error(0x0000, 0x0098, 2200, 2048), 0)
        self.assertEqual(offset_error(0x0000, 0x0894, 1900, 2048), 0)

        # STS3215 ReadLoad normalization (signed scs_tohost & raw bit-10 sign-magnitude)
        self.assertAlmostEqual(normalize_load_pct(0), 0.0)
        self.assertAlmostEqual(normalize_load_pct(250), 25.0)
        self.assertAlmostEqual(normalize_load_pct(-325), 32.5)
        self.assertAlmostEqual(normalize_load_pct(0x400 | 180), 18.0)
        self.assertAlmostEqual(normalize_load_pct(1000), 100.0)

    def test_detect_host_platform_pi5_device_tree_and_fallback(self) -> None:
        with mock.patch.object(Path, "is_file", return_value=True), mock.patch.object(
            Path, "read_bytes", return_value=b"Raspberry Pi 5 Model B Rev 1.0\x00"
        ):
            self.assertEqual(detect_host_platform(simulated=False), "Raspberry Pi 5 Model B Rev 1.0")
            self.assertEqual(
                detect_host_platform(simulated=True), "Raspberry Pi 5 Model B Rev 1.0 (Sim)"
            )

        with mock.patch.object(Path, "is_file", return_value=False):
            host = detect_host_platform(simulated=True)
            self.assertTrue(len(host) > 0)
            self.assertIn("Sim", host)

    def test_discover_serial_ports_prioritizes_esp32_and_deduplicates(self) -> None:
        fake_globs = {
            "/dev/serial/by-id/*": [
                "/dev/serial/by-id/usb-Generic_Device-if00",
                "/dev/serial/by-id/usb-1a86_USB_Single_Serial_CH340-if00",
            ],
            "/dev/ttyUSB*": ["/dev/ttyUSB0"],
            "/dev/ttyACM*": ["/dev/ttyACM0"],
        }
        fake_list_ports = [
            SimpleNamespace(
                device="/dev/ttyAMA0", description="PL011 UART", manufacturer="", product="", hwid="", vid=None
            ),
            SimpleNamespace(
                device="/dev/ttyACM0",
                description="ESP32-S3 USB JTAG/serial",
                manufacturer="Espressif",
                product="ESP32",
                hwid="USB VID:PID=303A:1001",
                vid=0x303A,
            ),
        ]
        realpaths = {
            "/dev/serial/by-id/usb-1a86_USB_Single_Serial_CH340-if00": "/dev/ttyUSB0",
            "/dev/serial/by-id/usb-Generic_Device-if00": "/dev/ttyUSB9",
            "/dev/ttyUSB0": "/dev/ttyUSB0",
            "/dev/ttyACM0": "/dev/ttyACM0",
        }
        fake_serial_tools = SimpleNamespace(
            list_ports=SimpleNamespace(comports=lambda: fake_list_ports)
        )
        with mock.patch.object(drv_mod.os, "name", "posix"), mock.patch.object(
            drv_mod.glob, "glob", side_effect=lambda pat: fake_globs.get(pat, [])
        ), mock.patch.object(
            drv_mod.os.path, "exists", side_effect=lambda p: p in realpaths
        ), mock.patch.object(
            drv_mod.os.path, "realpath", side_effect=lambda p: realpaths.get(p, p)
        ), mock.patch.dict(
            sys.modules,
            {"serial": SimpleNamespace(tools=fake_serial_tools), "serial.tools": fake_serial_tools},
        ):
            ports = discover_serial_ports("auto")
            # CH340 by-id comes first; /dev/ttyUSB0 deduplicated against its symlink;
            # /dev/ttyACM0 included; /dev/ttyAMA0 system UART excluded.
            self.assertEqual(ports[0], "/dev/serial/by-id/usb-1a86_USB_Single_Serial_CH340-if00")
            self.assertIn("/dev/ttyACM0", ports)
            self.assertNotIn("/dev/ttyUSB0", ports)
            self.assertNotIn("/dev/ttyAMA0", ports)


class TestMockGimbalDriver(unittest.TestCase):
    """Verify MockGimbalDriver smooth interpolation, V2 telemetry, soft limits, and guard."""

    def test_initial_pose_v2_telemetry_and_factory_fallback(self) -> None:
        driver = create_gimbal_driver(force_sim=True)
        self.assertIsInstance(driver, BaseGimbalDriver)
        self.assertIsInstance(driver, MockGimbalDriver)

        pose = driver.get_pose()
        self.assertIsInstance(pose, ServoPose)
        self.assertEqual(pose.yaw, 2048)
        self.assertEqual(pose.pitch, 2048)
        self.assertAlmostEqual(pose.yaw_deg, 0.0, places=9)
        self.assertAlmostEqual(pose.pitch_deg, 0.0, places=9)
        self.assertTrue(pose.connected)
        self.assertTrue(pose.simulated)
        self.assertTrue(pose.torque_enabled)
        self.assertFalse(pose.moving)
        self.assertIsNone(pose.last_error)

        # V2 hardware telemetry fields
        self.assertEqual(pose.port, "SIM-BUS")
        self.assertEqual(pose.detected_ids, [1, 2])
        self.assertTrue(11.5 <= pose.yaw_voltage_v <= 12.2)
        self.assertTrue(11.5 <= pose.pitch_voltage_v <= 12.2)
        self.assertTrue(33 <= pose.yaw_temp_c <= 38)
        self.assertTrue(34 <= pose.pitch_temp_c <= 39)
        self.assertGreater(pose.yaw_load_pct, 0.0)
        self.assertGreater(pose.pitch_load_pct, 0.0)
        self.assertTrue(len(pose.host_platform) > 0)

    def test_graceful_fallback_without_hardware_and_auto_port(self) -> None:
        driver = create_gimbal_driver(port="auto", force_sim=False)
        self.assertIsInstance(driver, MockGimbalDriver)
        self.assertTrue(driver.get_pose().connected)
        self.assertTrue(driver.get_pose().simulated)

    def test_smooth_non_blocking_interpolation_degrees_and_dynamic_load(self) -> None:
        driver = MockGimbalDriver()
        idle_pose = driver.get_pose()
        start_pose = driver.move_to(yaw=2648, pitch=1748, speed=1200, acc=100)
        self.assertTrue(start_pose.moving)

        time.sleep(0.22)
        mid = driver.get_pose()
        self.assertGreater(mid.yaw, 2048)
        self.assertLess(mid.yaw, 2648)
        self.assertLess(mid.pitch, 2048)
        self.assertGreater(mid.pitch, 1748)
        self.assertAlmostEqual(mid.yaw_deg, (mid.yaw - 2048) * 360.0 / 4096.0, places=9)
        self.assertAlmostEqual(mid.pitch_deg, (mid.pitch - 2048) * 360.0 / 4096.0, places=9)
        # Motor load rises dynamically while moving
        self.assertGreater(mid.yaw_load_pct, idle_pose.yaw_load_pct)

        time.sleep(0.55)
        done = driver.get_pose()
        self.assertEqual(done.yaw, 2648)
        self.assertEqual(done.pitch, 1748)
        self.assertFalse(done.moving)
        self.assertAlmostEqual(done.yaw_deg, (2648 - 2048) * 360.0 / 4096.0, places=9)

    def test_soft_mechanical_limits_clamp_move_and_jog(self) -> None:
        driver = create_gimbal_driver(
            force_sim=True, yaw_min=1200, yaw_max=2900, pitch_min=1600, pitch_max=2400
        )
        self.assertEqual((driver.yaw_min, driver.yaw_max), (1200, 2900))
        self.assertEqual((driver.pitch_min, driver.pitch_max), (1600, 2400))

        driver.move_to(yaw=4000, pitch=500, speed=4095, acc=255)
        time.sleep(0.35)
        pose = driver.get_pose()
        self.assertEqual(pose.yaw, 2900)
        self.assertEqual(pose.pitch, 1600)

        # Jog beyond soft limits must also clamp
        driver.jog(delta_yaw=500, delta_pitch=-500, speed=4095, acc=255)
        time.sleep(0.15)
        pose2 = driver.get_pose()
        self.assertEqual(pose2.yaw, 2900)
        self.assertEqual(pose2.pitch, 1600)

        # Runtime soft limit update + invalid range guard
        driver.set_soft_limits(yaw_min=1500, yaw_max=2500)
        self.assertEqual(driver.yaw_limits, (1500, 2500))
        with self.assertRaises(ValueError):
            driver.set_soft_limits(yaw_min=3000, yaw_max=2000)

    def test_clamping_jog_center_and_torque_toggle(self) -> None:
        driver = MockGimbalDriver()
        driver.move_to(yaw=9999, pitch=-500, speed=4095, acc=255)
        time.sleep(0.6)
        pose = driver.get_pose()
        self.assertEqual(pose.yaw, MAX_POS)
        self.assertEqual(pose.pitch, MIN_POS)

        # Start a slow move and disable torque mid-flight -> must stop & drop load to 0%
        driver.move_to(yaw=1000, pitch=3000, speed=400, acc=50)
        time.sleep(0.08)
        self.assertTrue(driver.set_torque(False))
        stopped = driver.get_pose()
        self.assertFalse(stopped.torque_enabled)
        self.assertFalse(stopped.moving)
        self.assertEqual(stopped.yaw_load_pct, 0.0)
        self.assertEqual(stopped.pitch_load_pct, 0.0)
        frozen_yaw = stopped.yaw
        time.sleep(0.1)
        self.assertEqual(driver.get_pose().yaw, frozen_yaw)

        # Jog re-enables torque and steps cleanly; center returns to (2048, 2048)
        driver.jog(delta_yaw=-100, delta_pitch=100, speed=4095, acc=255)
        time.sleep(0.15)
        jogged = driver.get_pose()
        self.assertTrue(jogged.torque_enabled)
        self.assertEqual(jogged.yaw, clamp_pos(frozen_yaw - 100))

        driver.center()
        driver.move_to(yaw=CENTER_POS, pitch=CENTER_POS, speed=4095, acc=255)
        time.sleep(0.6)
        centered = driver.get_pose()
        self.assertEqual(centered.yaw, CENTER_POS)
        self.assertEqual(centered.pitch, CENTER_POS)

    def test_calibration_strict_confirm_guard_and_offset_reset(self) -> None:
        driver = MockGimbalDriver(initial_yaw=2348, initial_pitch=1898)

        # Every token other than exact "YES" MUST be rejected without mutating state
        for invalid_token in ("", "yes", "Yes", "YES ", " YES", "y", "true", "1", "CONFIRM"):
            res = driver.calibrate_midpoint(axis="both", confirm_token=invalid_token)
            self.assertIsInstance(res, CalibrationResult)
            self.assertFalse(res.ok, f"Token {invalid_token!r} must be rejected")
            self.assertEqual(driver.get_pose().yaw, 2348)
            self.assertEqual(driver.get_pose().pitch, 1898)
            self.assertEqual(res.yaw_offset, 0)
            self.assertEqual(res.pitch_offset, 0)

        # Invalid axis must also be rejected
        bad_axis = driver.calibrate_midpoint(axis="roll", confirm_token="YES")
        self.assertFalse(bad_axis.ok)

        # Single-axis yaw calibration resets only yaw to 2048 and updates yaw_offset
        res_yaw = driver.calibrate_midpoint(axis="yaw", confirm_token="YES")
        self.assertTrue(res_yaw.ok)
        self.assertEqual(res_yaw.yaw, 2048)
        self.assertEqual(res_yaw.pitch, 1898)
        self.assertEqual(res_yaw.yaw_offset, 300)
        self.assertEqual(res_yaw.pitch_offset, 0)

        # Single-axis pitch calibration resets pitch to 2048 and updates pitch_offset
        res_pitch = driver.calibrate_midpoint(axis="pitch", confirm_token="YES")
        self.assertTrue(res_pitch.ok)
        self.assertEqual(res_pitch.yaw, 2048)
        self.assertEqual(res_pitch.pitch, 2048)
        self.assertEqual(res_pitch.yaw_offset, 300)
        self.assertEqual(res_pitch.pitch_offset, -150)

        # Close sets connected=False
        driver.close()
        self.assertFalse(driver.get_pose().connected)


class TestSTS3215GimbalDriverProtocol(unittest.TestCase):
    """Verify real STS3215GimbalDriver SDK protocol, auto-port, health telemetry, and EEPROM."""

    def setUp(self) -> None:
        _FakePortHandler.allowed_ports = None
        _FakeSmsSts.respond_ports = None
        self._patches = [
            mock.patch.object(drv_mod, "PortHandler", _FakePortHandler),
            mock.patch.object(drv_mod, "sms_sts", _FakeSmsSts),
            mock.patch.object(drv_mod, "CALIBRATION_SETTLE_TIME", 0.02),
            mock.patch.object(drv_mod, "RETRY_DELAY", 0.01),
            mock.patch.object(
                drv_mod, "discover_serial_ports", side_effect=lambda p=None: [p or "/dev/ttyUSB0"]
            ),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        _FakePortHandler.allowed_ports = None
        _FakeSmsSts.respond_ports = None
        for p in reversed(self._patches):
            p.stop()

    def test_auto_port_discovery_and_health_telemetry_throttling(self) -> None:
        _FakePortHandler.allowed_ports = {"/dev/ttyUSB0", "/dev/ttyACM0"}
        _FakeSmsSts.respond_ports = {"/dev/ttyACM0"}

        with mock.patch.object(
            drv_mod,
            "discover_serial_ports",
            return_value=["/dev/ttyUSB0", "/dev/ttyACM0"],
        ):
            driver = STS3215GimbalDriver(
                port="auto",
                baudrate=115200,
                yaw_min=1000,
                yaw_max=3000,
                pitch_min=1500,
                pitch_max=2600,
                health_poll_interval=0.25,
            )
            self.assertTrue(driver.connect())
            self.assertEqual(driver.port_name, "/dev/ttyACM0")

            pkt: _FakeSmsSts = driver._packet_handler
            pose = driver.get_pose()
            self.assertEqual(pose.port, "/dev/ttyACM0")
            self.assertEqual(pose.detected_ids, [1, 2])
            self.assertAlmostEqual(pose.yaw_voltage_v, 11.9, places=2)
            self.assertAlmostEqual(pose.pitch_voltage_v, 11.8, places=2)
            self.assertEqual(pose.yaw_temp_c, 36)
            self.assertEqual(pose.pitch_temp_c, 37)
            self.assertAlmostEqual(pose.yaw_load_pct, 14.5, places=1)
            self.assertAlmostEqual(pose.pitch_load_pct, 22.0, places=1)
            self.assertTrue(len(pose.host_platform) > 0)

            # Health reads must be throttled across rapid consecutive get_pose() calls
            reads_after_connect = pkt.health_read_calls
            driver.get_pose()
            driver.get_pose()
            self.assertEqual(pkt.health_read_calls, reads_after_connect)

            # After throttle window elapses, updated sensor readings refresh
            pkt.volt_decivolt[SERVO_ID_YAW] = 121
            pkt.temp_c[SERVO_ID_PITCH] = 39
            time.sleep(0.28)
            pose_refreshed = driver.get_pose()
            self.assertGreater(pkt.health_read_calls, reads_after_connect)
            self.assertAlmostEqual(pose_refreshed.yaw_voltage_v, 12.1, places=2)
            self.assertEqual(pose_refreshed.pitch_temp_c, 39)

            # Soft limits clamp real WritePosEx targets too
            clamped = driver.move_to(yaw=4000, pitch=900)
            self.assertEqual(clamped.yaw, 3000)
            self.assertEqual(clamped.pitch, 1500)
            self.assertEqual(pkt.pos[SERVO_ID_YAW], 3000)
            self.assertEqual(pkt.pos[SERVO_ID_PITCH], 1500)
            driver.close()

    def test_connect_retry_reconnect_and_eeprom_calibration(self) -> None:
        driver = STS3215GimbalDriver(port="/dev/ttyUSB0", baudrate=115200)
        self.assertTrue(driver.connect())
        pkt: _FakeSmsSts = driver._packet_handler
        port: _FakePortHandler = driver._port_handler

        # Trigger 2 consecutive transport failures -> 3rd attempt must reconnect and clear is_using
        pkt.fail_next_reads = 2
        reopens_before = port.set_baud_count
        pose = driver.get_pose()
        self.assertEqual(pose.yaw, 2200)
        self.assertEqual(pose.pitch, 1900)
        self.assertIsNone(pose.last_error)
        self.assertGreater(port.set_baud_count, reopens_before)
        self.assertFalse(port.is_using)

        # Strict YES guard: zero register writes when confirm_token != "YES"
        writes_before = len(pkt.writes)
        rejected = driver.calibrate_midpoint(axis="both", confirm_token="yes")
        self.assertFalse(rejected.ok)
        self.assertEqual(len(pkt.writes), writes_before)
        self.assertEqual(pkt.calibrate_write_count, 0)

        # Confirmed calibration: unlock(0) -> torque(128) -> lock(1) for both servos
        res = driver.calibrate_midpoint(axis="both", confirm_token="YES")
        self.assertTrue(res.ok, res.message)
        self.assertEqual(res.yaw, 2048)
        self.assertEqual(res.pitch, 2048)
        self.assertEqual(res.yaw_offset, 152)
        self.assertEqual(res.pitch_offset, -148)
        self.assertEqual(pkt.calibrate_write_count, 2)
        self.assertEqual(pkt.regs[SERVO_ID_YAW][ADDR_EEPROM_LOCK], 1)
        self.assertEqual(pkt.regs[SERVO_ID_PITCH][ADDR_EEPROM_LOCK], 1)
        self.assertIn((SERVO_ID_YAW, ADDR_EEPROM_LOCK, 0), pkt.writes)
        self.assertIn((SERVO_ID_YAW, ADDR_TORQUE, CALIBRATE_MIDDLE), pkt.writes)
        self.assertIn((SERVO_ID_YAW, ADDR_EEPROM_LOCK, 1), pkt.writes)

        driver.close()
        self.assertFalse(driver.get_pose().connected)

    def test_calibration_recovery_after_uncertain_ack_never_repeats_write(self) -> None:
        driver = STS3215GimbalDriver()
        self.assertTrue(driver.connect())
        pkt: _FakeSmsSts = driver._packet_handler
        pkt.drop_calibrate_ack = True

        res = driver.calibrate_midpoint(axis="yaw", confirm_token="YES")
        self.assertTrue(res.ok, res.message)
        # Crucial safety invariant: CALIBRATE_MIDDLE is written AT MOST ONCE per axis!
        self.assertEqual(pkt.calibrate_write_count, 1)
        self.assertEqual(pkt.regs[SERVO_ID_YAW][ADDR_EEPROM_LOCK], 1)
        self.assertEqual(res.yaw, 2048)
        self.assertEqual(res.yaw_offset, 152)
        driver.close()

    def test_servo_fault_not_retried_and_non_position_mode_rejected(self) -> None:
        driver = STS3215GimbalDriver()
        self.assertTrue(driver.connect())
        pkt: _FakeSmsSts = driver._packet_handler
        port: _FakePortHandler = driver._port_handler

        # Explicit ServoFault must NOT trigger serial reconnect retries
        reopens_before = port.set_baud_count
        pkt.inject_servo_fault_on_read = True
        pose = driver.get_pose()
        self.assertIsNotNone(pose.last_error)
        self.assertIn("SERVO_FAULT", pose.last_error or "")
        self.assertEqual(port.set_baud_count, reopens_before)

        # Calibration must reject servo not in position mode (ADDR_MODE != 0)
        pkt.inject_servo_fault_on_read = False
        pkt.regs[SERVO_ID_YAW][ADDR_MODE] = 1
        res = driver.calibrate_midpoint(axis="yaw", confirm_token="YES")
        self.assertFalse(res.ok)
        self.assertEqual(pkt.calibrate_write_count, 0)
        driver.close()

    def test_get_pose_cache_throttle_and_write_invalidation(self) -> None:
        driver = STS3215GimbalDriver(
            port="/dev/ttyUSB0",
            baudrate=115200,
            pose_cache_ttl_sec=0.12,
        )
        self.assertTrue(driver.connect())
        pkt: _FakeSmsSts = driver._packet_handler

        # First get_pose() hits serial bus (2 ReadPos calls: yaw + pitch)
        reads_after_connect = pkt.pos_read_calls
        p1 = driver.get_pose()
        self.assertEqual(p1.yaw, 2200)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 2)

        # Rapid consecutive calls within TTL MUST be served from cache (0 extra bus reads)
        pkt.pos[SERVO_ID_YAW] = 2250
        for _ in range(5):
            cached = driver.get_pose()
            self.assertEqual(cached.yaw, 2200)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 2)

        # Explicit force=True bypasses cache immediately
        forced = driver.get_pose(force=True)
        self.assertEqual(forced.yaw, 2250)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 4)

        # After TTL expires, normal get_pose() refreshes from bus
        pkt.pos[SERVO_ID_YAW] = 2310
        time.sleep(0.14)
        refreshed = driver.get_pose()
        self.assertEqual(refreshed.yaw, 2310)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 6)

        # Write commands (move_to / set_torque) invalidate cache so next get_pose() reads fresh
        driver.move_to(yaw=2400)
        pkt.pos[SERVO_ID_YAW] = 2405
        after_move = driver.get_pose()
        self.assertEqual(after_move.yaw, 2405)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 8)

        driver.set_torque(False)
        pkt.pos[SERVO_ID_YAW] = 2412
        after_torque = driver.get_pose()
        self.assertEqual(after_torque.yaw, 2412)
        self.assertEqual(pkt.pos_read_calls, reads_after_connect + 10)
        driver.close()

    def test_check_pi5_hardware_yolo_profile_classification(self) -> None:
        from scripts.check_pi5_hardware import classify_yolo_model_profile

        self.assertEqual(
            classify_yolo_model_profile({0: "flammable", 1: "non_flammable"}),
            "flammable_patrol_v3",
        )
        self.assertEqual(
            classify_yolo_model_profile({0: "易燃物", 1: "不易燃物"}),
            "flammable_patrol_v3",
        )
        self.assertEqual(
            classify_yolo_model_profile({0: "non_flammable", 1: "flammable"}),
            "flammable_patrol_v3_reversed",
        )
        self.assertEqual(
            classify_yolo_model_profile({0: "head", 1: "helmet"}),
            "hku_workshop_helmet",
        )
        coco = {i: f"cls_{i}" for i in range(80)}
        coco[0], coco[1], coco[2] = "person", "bicycle", "car"
        self.assertEqual(classify_yolo_model_profile(coco), "coco_pretrained")
        self.assertEqual(classify_yolo_model_profile({0: "widget"}), "custom_yolo")


class TestGimbalPIDController(unittest.TestCase):
    """Verify GimbalPIDController deadzone, anti-windup, derivative, smoothing, and reversal."""

    def test_default_config_matches_contract(self) -> None:
        pid = GimbalPIDController()
        cfg = pid.config
        self.assertIsInstance(cfg, PIDConfig)
        self.assertAlmostEqual(cfg.kp_x, 0.22)
        self.assertAlmostEqual(cfg.ki_x, 0.0)
        self.assertAlmostEqual(cfg.kd_x, 0.04)
        self.assertAlmostEqual(cfg.kp_y, 0.22)
        self.assertAlmostEqual(cfg.ki_y, 0.0)
        self.assertAlmostEqual(cfg.kd_y, 0.04)
        self.assertEqual(cfg.deadzone, 30)
        self.assertEqual(cfg.max_output, 500)
        self.assertAlmostEqual(cfg.smoothing, 0.3)
        self.assertTrue(cfg.reverse_x)
        self.assertTrue(cfg.reverse_y)

    def test_deadzone_zeroes_output_and_resets_integral(self) -> None:
        pid = GimbalPIDController(PIDConfig(kp_x=0.25, ki_x=0.1, kd_x=0.0, deadzone=30))
        dy, dp = pid.compute(500, 240, 640, 480, dt=0.1)
        self.assertNotEqual(dy, 0)
        self.assertEqual(dp, 0)
        self.assertNotEqual(pid.integral_x, 0.0)

        # Enter deadzone (<= 30px from center (320, 240)) -> zero output & integral reset
        self.assertEqual(pid.compute(345, 265, 640, 480, dt=0.1), (0, 0))
        self.assertEqual(pid.integral_x, 0.0)
        self.assertEqual(pid.integral_y, 0.0)

    def test_reverse_direction_control(self) -> None:
        pid_rev = GimbalPIDController(
            PIDConfig(
                kp_x=0.2,
                kp_y=0.2,
                kd_x=0.0,
                kd_y=0.0,
                smoothing=1.0,
                reverse_x=True,
                reverse_y=True,
            )
        )
        dy_rev, dp_rev = pid_rev.compute(520, 340, 640, 480, dt=0.05)
        self.assertEqual(dy_rev, -40)
        self.assertEqual(dp_rev, -20)

        pid_norm = GimbalPIDController(
            PIDConfig(
                kp_x=0.2,
                kp_y=0.2,
                kd_x=0.0,
                kd_y=0.0,
                smoothing=1.0,
                reverse_x=False,
                reverse_y=False,
            )
        )
        dy_norm, dp_norm = pid_norm.compute(520, 340, 640, 480, dt=0.05)
        self.assertEqual(dy_norm, 40)
        self.assertEqual(dp_norm, 20)

    def test_anti_windup_and_max_output_clamp(self) -> None:
        pid = GimbalPIDController(
            PIDConfig(kp_x=2.0, ki_x=1.5, kd_x=0.0, max_output=120, smoothing=1.0, reverse_x=False),
            integral_limit=100.0,
        )
        for _ in range(50):
            dy, _ = pid.compute(640, 240, 640, 480, dt=1.0)
            self.assertLessEqual(abs(dy), 120)
        self.assertAlmostEqual(pid.integral_x, 100.0, places=6)

        pid.reset()
        for _ in range(50):
            dy, _ = pid.compute(0, 240, 640, 480, dt=1.0)
            self.assertGreaterEqual(dy, -120)
        self.assertAlmostEqual(pid.integral_x, -100.0, places=6)

    def test_derivative_damping_and_smoothing(self) -> None:
        pid = GimbalPIDController(
            PIDConfig(kp_x=0.2, ki_x=0.0, kd_x=0.05, smoothing=0.5, reverse_x=False)
        )
        dy1, _ = pid.compute(520, 240, 640, 480, dt=0.05)
        self.assertEqual(dy1, 20)

        dy2, _ = pid.compute(470, 240, 640, 480, dt=0.05)
        self.assertLess(dy2, int(round(0.2 * 150 * 0.5)))

    def test_update_config_and_thread_safety(self) -> None:
        pid = GimbalPIDController()
        updated = pid.update_config(kp_x=0.35, deadzone=20, reverse_x=False, ignored_field=123)
        self.assertAlmostEqual(updated.kp_x, 0.35)
        self.assertEqual(updated.deadzone, 20)
        self.assertFalse(updated.reverse_x)

        self.assertEqual(pid.compute(100, 100, 0, 480), (0, 0))
        dy, _ = pid.compute(500, 240, 640, 480, dt=0.0)
        self.assertIsInstance(dy, int)

        gimbal = MockGimbalDriver()
        errors: list[Exception] = []

        def _worker(tid: int) -> None:
            try:
                for step in range(40):
                    dy_s, dp_s = pid.compute(
                        160 + (step * 7) % 320, 120 + (step * 5) % 240, 640, 480
                    )
                    gimbal.jog(delta_yaw=dy_s, delta_pitch=dp_s, speed=2400, acc=150)
                    _ = gimbal.get_pose()
                    if step % 10 == 0:
                        pid.update_config(deadzone=25 + tid)
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=_worker, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])


class TestHardwarePackageExports(unittest.TestCase):
    """Verify backend.hardware public API and lazy camera re-exports."""

    def test_exports_present(self) -> None:
        for name in (
            "ServoPose",
            "CalibrationResult",
            "BaseGimbalDriver",
            "STS3215GimbalDriver",
            "MockGimbalDriver",
            "create_gimbal_driver",
            "PIDConfig",
            "GimbalPIDController",
            "detect_host_platform",
            "discover_serial_ports",
            "normalize_load_pct",
            "BaseCamera",
            "USBCameraStream",
            "SyntheticCorridorCamera",
            "create_camera",
        ):
            self.assertIn(name, hw_pkg.__all__)
            self.assertIsNotNone(getattr(hw_pkg, name))


if __name__ == "__main__":
    unittest.main()


class TestUsbCameraFrameRateAndAspect(unittest.TestCase):
    """Camera FPS fix: 2 V4L2 buffers (1 buffer halved the rate on Pi 5) and no stretching."""

    def test_buffer_count_is_not_one(self) -> None:
        from backend.hardware import camera_capture

        self.assertGreaterEqual(camera_capture.V4L2_BUFFER_COUNT, 2)

    def test_capture_requests_a_true_aspect_16x9_mode_not_800x480(self) -> None:
        import os
        from unittest.mock import patch

        from backend.hardware import camera_capture

        # 800x480 on the kit camera is a cropped + 24% horizontally stretched mode.
        self.assertEqual(camera_capture.DEFAULT_CAPTURE_SIZE, (960, 540))
        with patch.dict(os.environ, {"SENTINEL_CAMERA_CAPTURE_SIZE": "640x480"}):
            self.assertEqual(camera_capture._capture_size_from_env((960, 540)), (640, 480))
        with patch.dict(os.environ, {"SENTINEL_CAMERA_CAPTURE_SIZE": "garbage"}):
            self.assertEqual(camera_capture._capture_size_from_env((960, 540)), (960, 540))

    def test_800x480_native_frame_is_centre_cropped_not_squashed(self) -> None:
        import numpy as np

        from backend.hardware.camera_capture import USBCameraStream

        cam = USBCameraStream(index=0, width=640, height=480)
        native = np.zeros((480, 800, 3), dtype=np.uint8)
        native[:, :80] = (0, 0, 255)    # left 80 px red
        native[:, 720:] = (255, 0, 0)   # right 80 px blue
        native[:, 80:720] = (0, 255, 0) # centre 640 px green
        out = cam._normalize_frame(native)
        self.assertEqual(out.shape, (480, 640, 3))
        self.assertEqual(cam.native_size, (800, 480))
        # Exactly the centre 640 px survive: no red/blue edges, nothing resampled
        self.assertTrue((out == (0, 255, 0)).all())

    def test_640x360_native_frame_keeps_aspect(self) -> None:
        import numpy as np

        from backend.hardware.camera_capture import USBCameraStream

        cam = USBCameraStream(index=0, width=640, height=480)
        native = np.zeros((360, 640, 3), dtype=np.uint8)
        native[:, 320:] = 255
        out = cam._normalize_frame(native)
        self.assertEqual(out.shape, (480, 640, 3))
        # 16:9 -> 4:3 crops the sides (480 px kept), so the bright/dark split stays centred
        self.assertLess(int(out[:, 300].mean()), 30)
        self.assertGreater(int(out[:, 340].mean()), 225)

    def test_engine_default_loop_rate_follows_camera(self) -> None:
        import inspect

        from backend.core.patrol_engine import PatrolEngine

        default = inspect.signature(PatrolEngine.__init__).parameters["target_fps"].default
        self.assertGreaterEqual(default, 30.0)
