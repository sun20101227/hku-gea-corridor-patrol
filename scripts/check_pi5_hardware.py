#!/usr/bin/env python3
"""5-second read-only on-device self-test for Raspberry Pi 5 + ESP32 + 2x STS3215 + USB Camera.

Checks:
  1. Host board model (`/proc/device-tree/model` on Pi 5), OS, Python `.venv`, hardware groups
  2. ESP32 serial port discovery (`/dev/serial/by-id/*`, `/dev/ttyUSB*`, `/dev/ttyACM*`, `list_ports`)
  3. STS3215 Servo 1 (Yaw) & Servo 2 (Pitch) read-only diagnostics via `scservo_sdk`:
     ping, `ADDR_MODE == 0`, raw encoder pos & degrees, midpoint offset (`ADDR_OFFSET=31`),
     bus voltage (`ReadVolt / 10.0`), temperature (`ReadTemper`), load (`ReadLoad`), torque state
  4. USB camera live capture (`USBCameraStream` V4L2 + MJPG + `0..3` auto-probe):
     active index, backend, FourCC, measured FPS, frame brightness & Laplacian sharpness
  5. AI runtime check (`ultralytics`, `torch`, `best.pt` / `yolo11n.pt` weights & class names)

Safety: Strictly READ-ONLY on the servo bus — sends NO movement or EEPROM write commands.

Usage:
    python3 scripts/check_pi5_hardware.py
    python3 scripts/check_pi5_hardware.py --serial /dev/ttyUSB0 --cam 0 --model best.pt
    python3 scripts/check_pi5_hardware.py --json
"""

from __future__ import annotations

import argparse
import glob
import importlib
import json
import os
import platform
import sys
import time
from pathlib import Path
from typing import Any

# Ensure project root and official HKU GEA workshop directory (~/gimbal) are importable
SCRIPT_PATH = Path(__file__).resolve()
PROJECT_ROOT = SCRIPT_PATH.parent.parent
for extra_path in (str(PROJECT_ROOT), str(Path.home() / "gimbal")):
    if os.path.isdir(extra_path) and extra_path not in sys.path:
        sys.path.insert(0, extra_path)

# Official HKU GEA STS3215 register constants
SERVO_IDS = ((1, "Yaw"), (2, "Pitch"))
ADDR_OFFSET = 31
ADDR_MODE = 33
ADDR_TORQUE = 40
CENTER_POS = 2048
TICKS_PER_REV = 4096


def _decode_offset(raw: int) -> int:
    return -(raw & 0x7FF) if (raw & 0x800) else (raw & 0x7FF)


def _ticks_to_deg(ticks: int) -> float:
    return round((ticks - CENTER_POS) * 360.0 / float(TICKS_PER_REV), 1)


def detect_host_info() -> dict[str, Any]:
    """Detect Raspberry Pi 5 / Linux board model, Python venv, and device groups."""
    board_model = ""
    dt_model = Path("/proc/device-tree/model")
    if dt_model.is_file():
        try:
            board_model = dt_model.read_bytes().replace(b"\x00", b"").decode("utf-8", errors="ignore").strip()
        except OSError:
            board_model = ""

    if not board_model:
        board_model = f"{platform.system()} {platform.release()} ({platform.machine()})"

    in_venv = sys.prefix != getattr(sys, "base_prefix", sys.prefix)
    groups: list[str] = []
    missing_groups: list[str] = []
    if sys.platform.startswith("linux"):
        try:
            import grp

            gid_set = set(os.getgroups())
            gid_set.add(os.getgid())
            for gid in gid_set:
                try:
                    groups.append(grp.getgrgid(gid).gr_name)
                except KeyError:
                    pass
            for required in ("dialout", "video"):
                if required not in groups:
                    missing_groups.append(required)
        except Exception:
            pass

    is_arm = platform.machine().lower() in ("aarch64", "arm64", "armv7l", "armv8l")
    return {
        "board_model": board_model,
        "arch": platform.machine(),
        "is_arm": is_arm,
        "recommended_imgsz": 416 if is_arm else 640,
        "python": platform.python_version(),
        "python_executable": sys.executable,
        "in_venv": in_venv,
        "groups": sorted(groups),
        "missing_hw_groups": missing_groups,
    }


def discover_serial_ports(requested: str = "auto") -> dict[str, Any]:
    """Scan ESP32 USB-serial adapters across by-id, ttyUSB*, ttyACM*, and pyserial."""
    candidates: list[dict[str, str]] = []
    seen_real: set[str] = set()

    def _add(device: str, description: str = "", source: str = "glob") -> None:
        real = os.path.realpath(device) if os.path.exists(device) else device
        if real in seen_real:
            return
        seen_real.add(real)
        candidates.append(
            {
                "device": device,
                "realpath": real,
                "description": description,
                "source": source,
            }
        )

    if sys.platform.startswith("linux"):
        for pattern, src in (
            ("/dev/serial/by-id/*", "by-id"),
            ("/dev/ttyUSB*", "ttyUSB"),
            ("/dev/ttyACM*", "ttyACM"),
        ):
            for path in sorted(glob.glob(pattern)):
                _add(path, description=Path(path).name, source=src)

    try:
        from serial.tools import list_ports  # type: ignore[import-untyped]

        for info in list_ports.comports():
            dev = str(info.device or "")
            # Filter built-in non-USB system UARTs on Linux (ttyS*, ttyAMA*) unless USB-tagged
            if sys.platform.startswith("linux") and (
                dev.startswith("/dev/ttyS") or dev.startswith("/dev/ttyAMA")
            ):
                continue
            desc = " ".join(p for p in (info.description, info.manufacturer, info.hwid) if p)
            _add(dev, description=desc, source="pyserial")
    except Exception:
        pass

    preferred_tokens = ("cp210", "ch340", "ch341", "ftdi", "esp32", "usb", "acm", "serial")
    scored = sorted(
        candidates,
        key=lambda c: (
            0 if any(tok in (c["device"] + " " + c["description"]).lower() for tok in preferred_tokens) else 1,
            0 if c["source"] in ("by-id", "ttyUSB") else 1,
        ),
    )

    ordered_candidates: list[str] = []
    req_clean = (requested or "").strip()
    if req_clean and req_clean.lower() != "auto":
        ordered_candidates.append(req_clean)
        # Match STS3215GimbalDriver fallback: if explicit port doesn't exist on Linux, append discovered ports
        if sys.platform.startswith("linux") and not os.path.exists(req_clean):
            for c in scored:
                if c["device"] not in ordered_candidates:
                    ordered_candidates.append(c["device"])
    else:
        ordered_candidates = [c["device"] for c in scored]

    selected: str | None = ordered_candidates[0] if ordered_candidates else None

    return {
        "requested": requested,
        "selected": selected,
        "ordered_candidates": ordered_candidates,
        "detected_ports": scored,
    }


def _decode_load_pct(raw_load: int) -> float:
    """Decode STS3215 sign-magnitude load (bits 0..9 = 0..1000 -> 0..100%)."""
    mag = abs(int(raw_load)) & 0x3FF
    return round(min(100.0, mag / 10.0), 1)


def _probe_single_sts3215_port(
    port: str,
    baudrate: int,
    comm_success: int,
    port_handler_cls: Any,
    sms_sts_cls: Any,
) -> dict[str, Any]:
    """Read-only probe of Servo 1 (Yaw) and Servo 2 (Pitch) on one serial port."""
    report: dict[str, Any] = {
        "sdk_available": True,
        "port": port,
        "baudrate": baudrate,
        "port_opened": False,
        "detected_ids": [],
        "servos": {},
        "status": "WARN",
        "error": None,
    }

    port_handler = None
    try:
        port_handler = port_handler_cls(port)
        packet_handler = sms_sts_cls(port_handler)

        if not port_handler.openPort():
            report["error"] = f"Failed to open serial port {port} (check permissions / dialout group)."
            report["status"] = "FAIL"
            return report
        if not port_handler.setBaudRate(baudrate):
            report["error"] = f"Failed to set baudrate {baudrate} on {port}."
            report["status"] = "FAIL"
            return report

        report["port_opened"] = True

        all_ok = True
        for sid, axis_name in SERVO_IDS:
            sinfo: dict[str, Any] = {
                "id": sid,
                "axis": axis_name,
                "ping_ok": False,
                "model_number": None,
                "mode": None,
                "mode_ok": False,
                "pos": None,
                "deg": None,
                "offset": None,
                "voltage_v": None,
                "temp_c": None,
                "load_pct": None,
                "torque_enabled": None,
                "warnings": [],
            }

            # 1. Ping servo (or fallback to ReadPos if older SDK build lacks ping)
            ping_fn = getattr(packet_handler, "ping", None)
            if callable(ping_fn):
                try:
                    res = ping_fn(sid)
                    if isinstance(res, tuple) and len(res) == 3:
                        model_num, comm_res, err = res
                        if comm_res == comm_success and err == 0:
                            sinfo["ping_ok"] = True
                            sinfo["model_number"] = int(model_num)
                    elif isinstance(res, tuple) and len(res) == 2:
                        comm_res, err = res
                        if comm_res == comm_success and err == 0:
                            sinfo["ping_ok"] = True
                except Exception as exc:
                    sinfo["warnings"].append(f"ping error: {exc}")

            # 2. Read position (also validates reachability if ping unavailable)
            try:
                pos, comm_res, err = packet_handler.ReadPos(sid)
                if comm_res == comm_success and err == 0:
                    sinfo["ping_ok"] = True
                    sinfo["pos"] = int(pos)
                    sinfo["deg"] = _ticks_to_deg(int(pos))
                else:
                    sinfo["warnings"].append(f"ReadPos failed (comm={comm_res}, err={err})")
            except Exception as exc:
                sinfo["warnings"].append(f"ReadPos error: {exc}")

            if not sinfo["ping_ok"]:
                all_ok = False
                report["servos"][str(sid)] = sinfo
                continue

            report["detected_ids"].append(sid)

            # 3. Verify ADDR_MODE == 0 (Position Servo Mode)
            try:
                mode_val, comm_res, err = packet_handler.read1ByteTxRx(sid, ADDR_MODE)
                if comm_res == comm_success and err == 0:
                    sinfo["mode"] = int(mode_val)
                    sinfo["mode_ok"] = int(mode_val) == 0
                    if not sinfo["mode_ok"]:
                        all_ok = False
                        sinfo["warnings"].append(f"ADDR_MODE={mode_val} (expected 0 = position mode)")
            except Exception as exc:
                sinfo["warnings"].append(f"mode read error: {exc}")

            # 4. Read midpoint offset (ADDR_OFFSET=31, 2 bytes)
            try:
                raw_off, comm_res, err = packet_handler.read2ByteTxRx(sid, ADDR_OFFSET)
                if comm_res == comm_success and err == 0:
                    sinfo["offset"] = _decode_offset(int(raw_off))
            except Exception:
                pass

            # 5. Read torque register (ADDR_TORQUE=40)
            try:
                tq, comm_res, err = packet_handler.read1ByteTxRx(sid, ADDR_TORQUE)
                if comm_res == comm_success and err == 0:
                    sinfo["torque_enabled"] = bool(tq)
            except Exception:
                pass

            # 6. Read Voltage / Temperature / Load via safe getattr
            read_volt = getattr(packet_handler, "ReadVolt", None)
            if callable(read_volt):
                try:
                    raw_v, comm_res, err = read_volt(sid)
                    if comm_res == comm_success and err == 0:
                        volts = round(float(raw_v) / 10.0, 2)
                        sinfo["voltage_v"] = volts
                        if volts < 9.5 or volts > 13.5:
                            sinfo["warnings"].append(
                                f"Voltage {volts}V outside typical 12V STS3215 range (9.5-13.5V)"
                            )
                except Exception:
                    pass

            read_temp = getattr(packet_handler, "ReadTemper", None)
            if callable(read_temp):
                try:
                    raw_t, comm_res, err = read_temp(sid)
                    if comm_res == comm_success and err == 0:
                        temp_c = int(raw_t)
                        sinfo["temp_c"] = temp_c
                        if temp_c >= 60:
                            sinfo["warnings"].append(f"High servo temperature: {temp_c}C")
                except Exception:
                    pass

            read_load = getattr(packet_handler, "ReadLoad", None)
            if callable(read_load):
                try:
                    raw_l, comm_res, err = read_load(sid)
                    if comm_res == comm_success and err == 0:
                        sinfo["load_pct"] = _decode_load_pct(int(raw_l))
                except Exception:
                    pass

            report["servos"][str(sid)] = sinfo

        if report["detected_ids"] == [1, 2] and all_ok:
            report["status"] = "PASS"
        elif report["detected_ids"]:
            report["status"] = "WARN"
            report["error"] = (
                f"Detected servo IDs {report['detected_ids']} on {port} (expected [1, 2] in mode=0). "
                "Verify 12V servo power & daisy-chain bus cables."
            )
        else:
            report["status"] = "FAIL"
            report["error"] = (
                f"Port {port} opened, but neither Servo 1 nor Servo 2 responded. "
                "Verify 12V power adapter is plugged into ESP32 driver board."
            )
    except Exception as exc:
        report["status"] = "FAIL"
        report["error"] = str(exc)
    finally:
        if port_handler is not None:
            try:
                port_handler.closePort()
            except Exception:
                pass

    return report


def check_sts3215_bus(
    port: str | None,
    baudrate: int = 115200,
    candidate_ports: list[str] | None = None,
) -> dict[str, Any]:
    """Read-only probe of Servo 1 (Yaw) & Servo 2 (Pitch), iterating all candidate ports."""
    ports_to_try: list[str] = []
    if candidate_ports:
        for cand in candidate_ports:
            if cand and cand not in ports_to_try:
                ports_to_try.append(cand)
    elif port:
        ports_to_try.append(port)

    report: dict[str, Any] = {
        "sdk_available": False,
        "port": ports_to_try[0] if ports_to_try else port,
        "probed_ports": [],
        "baudrate": baudrate,
        "port_opened": False,
        "detected_ids": [],
        "servos": {},
        "status": "WARN",
        "error": None,
    }

    try:
        from scservo_sdk import COMM_SUCCESS, PortHandler, sms_sts  # type: ignore[import-untyped]

        report["sdk_available"] = True
    except ImportError as exc:
        report["error"] = f"scservo_sdk not installed ({exc}). Install via: pip install ftservo-python-sdk pyserial"
        return report

    if not ports_to_try:
        report["error"] = "No ESP32 serial port detected. Connect USB-C data cable to Raspberry Pi 5."
        return report

    probed_ports: list[str] = []
    best_report: dict[str, Any] | None = None
    best_score: tuple[int, int, int] = (-1, -1, -1)

    for candidate in ports_to_try:
        probed_ports.append(candidate)
        attempt = _probe_single_sts3215_port(
            port=candidate,
            baudrate=baudrate,
            comm_success=COMM_SUCCESS,
            port_handler_cls=PortHandler,
            sms_sts_cls=sms_sts,
        )
        attempt["probed_ports"] = list(probed_ports)
        if attempt["status"] == "PASS":
            return attempt

        # Rank partial results: more detected IDs > port opened > non-FAIL status
        score = (
            len(attempt["detected_ids"]),
            1 if attempt["port_opened"] else 0,
            1 if attempt["status"] != "FAIL" else 0,
        )
        if score > best_score:
            best_score = score
            best_report = attempt

    assert best_report is not None
    best_report["probed_ports"] = probed_ports
    return best_report


def check_usb_camera(
    index: int = 0,
    width: int = 640,
    height: int = 480,
    duration_sec: float = 2.0,
) -> dict[str, Any]:
    """Probe physical USB camera with production USBCameraStream and measure live FPS."""
    report: dict[str, Any] = {
        "requested_index": index,
        "active_index": None,
        "backend": None,
        "pixel_format": None,
        "resolution": None,
        "frames_sampled": 0,
        "measured_fps": 0.0,
        "brightness": None,
        "sharpness": None,
        "status": "WARN",
        "error": None,
    }

    try:
        import cv2  # type: ignore[import-untyped]
    except ImportError as exc:
        report["error"] = f"OpenCV (cv2) not installed ({exc})."
        report["status"] = "FAIL"
        return report

    from backend.hardware.camera_capture import USBCameraStream

    cam = USBCameraStream(index=index, width=width, height=height, auto_probe=True, prefer_mjpg=True)
    try:
        if not cam.start():
            report["error"] = (
                f"No USB camera delivered frames on index {index} (or auto-probe 0..3). "
                "Corridor Sentinel will fall back to SyntheticCorridorCamera."
            )
            report["status"] = "WARN"
            return report

        report["active_index"] = cam.active_index
        report["backend"] = cam.backend_name
        report["pixel_format"] = cam.pixel_format or "auto"

        # Measure real camera capture cadence over duration_sec
        deadline = time.monotonic() + max(0.5, float(duration_sec))
        last_frame = None
        samples = 0
        while time.monotonic() < deadline:
            ok, frame = cam.read()
            if ok and frame is not None:
                last_frame = frame
                samples += 1
            time.sleep(0.03)

        report["frames_sampled"] = samples
        report["measured_fps"] = cam.get_fps()

        if last_frame is not None:
            h, w = last_frame.shape[:2]
            report["resolution"] = f"{w}x{h}"
            gray = cv2.cvtColor(last_frame, cv2.COLOR_BGR2GRAY)
            report["brightness"] = round(float(gray.mean()), 1)
            report["sharpness"] = round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 1)
            if report["brightness"] < 5.0 and report["sharpness"] < 1.0:
                report["status"] = "WARN"
                report["error"] = (
                    "Camera delivered blank/black frames (brightness < 5). "
                    "Check privacy shutter, lens cap, or try another --cam index."
                )
            else:
                report["status"] = "PASS" if report["measured_fps"] >= 5.0 else "WARN"
        else:
            report["status"] = "FAIL"
            report["error"] = "Camera opened but returned no valid frames."
    except Exception as exc:
        report["status"] = "FAIL"
        report["error"] = str(exc)
    finally:
        cam.stop()

    return report


def classify_yolo_model_profile(model_classes: dict[int, str] | None) -> str:
    """Classify a loaded YOLO weight's class table honestly into a known profile."""
    if not model_classes:
        return "custom_yolo"

    def _norm(raw: str) -> str:
        return raw.strip().lower().replace("-", "_").replace(" ", "_")

    normalized = {int(k): _norm(str(v)) for k, v in model_classes.items()}
    values = set(normalized.values())

    def _is_non_flammable(tok: str) -> bool:
        return any(
            marker in tok
            for marker in ("non_flammable", "nonflammable", "not_flammable", "不易燃", "不燃")
        )

    def _is_flammable(tok: str) -> bool:
        if _is_non_flammable(tok):
            return False
        return any(marker in tok for marker in ("flammable", "combustible", "易燃", "可燃"))

    # 1. V3 strict 2-class Flammable Patrol model (0: 易燃物 / flammable, 1: 不易燃物 / non_flammable)
    if len(normalized) == 2:
        c0 = normalized.get(0, "")
        c1 = normalized.get(1, "")
        if _is_flammable(c0) and _is_non_flammable(c1):
            return "flammable_patrol_v3"
        if _is_non_flammable(c0) and _is_flammable(c1):
            return "flammable_patrol_v3_reversed"

    # 2. Official HKU GEA Workshop Part 3 helmet tracker model
    if any("helmet" in v or v == "head" or "no_helmet" in v for v in values):
        return "hku_workshop_helmet"

    # 3. Standard 80-class COCO pretrained fallback (e.g. yolo11n.pt / yolo11s.pt)
    if len(normalized) >= 70 and {"person", "bicycle", "car"}.issubset(values):
        return "coco_pretrained"

    # 4. Legacy corridor e-bike weights
    if any(
        any(tok in v for tok in ("ebike", "e_bike", "scooter", "moped"))
        for v in values
    ):
        return "corridor_legacy_ebike"

    return "custom_yolo"


def check_ai_stack(model_path: str = "best.pt", people_model_path: str = "yolo11n.pt") -> dict[str, Any]:
    """Check Python CV/AI packages and locate/inspect YOLO model weights."""
    pkgs: dict[str, str | None] = {}
    for pkg in ("cv2", "numpy", "fastapi", "uvicorn", "pydantic", "serial", "ultralytics", "torch"):
        try:
            mod = importlib.import_module(pkg)
            pkgs[pkg] = str(getattr(mod, "__version__", "installed"))
        except Exception:
            pkgs[pkg] = None

    def _find_weight(name: str) -> str | None:
        raw = Path(name)
        search_paths = [
            raw,
            PROJECT_ROOT / name,
            PROJECT_ROOT / "models" / name,
            Path.home() / "gimbal" / name,
        ]
        for candidate in search_paths:
            if candidate.is_file():
                return str(candidate.resolve())
        return None

    found_ebike = _find_weight(model_path)
    found_people = _find_weight(people_model_path)

    model_classes: dict[int, str] | None = None
    model_profile = "missing"
    load_error: str | None = None

    if found_ebike and pkgs.get("ultralytics"):
        try:
            from ultralytics import YOLO  # type: ignore[import-untyped]

            mdl = YOLO(found_ebike)
            names = getattr(mdl, "names", None)
            if isinstance(names, dict):
                model_classes = {int(k): str(v) for k, v in names.items()}
                model_profile = classify_yolo_model_profile(model_classes)
            elif isinstance(names, (list, tuple)):
                model_classes = {idx: str(v) for idx, v in enumerate(names)}
                model_profile = classify_yolo_model_profile(model_classes)
        except Exception as exc:
            load_error = str(exc)
    elif found_ebike:
        model_profile = "found_but_ultralytics_missing"

    if pkgs.get("ultralytics") and found_ebike and load_error is None:
        status = "PASS"
    elif pkgs.get("cv2") and pkgs.get("numpy"):
        status = "WARN"
    else:
        status = "FAIL"

    return {
        "packages": pkgs,
        "best_pt_path": found_ebike,
        "people_model_path": found_people,
        "model_profile": model_profile,
        "model_classes": model_classes,
        "load_error": load_error,
        "status": status,
    }


def _print_report(report: dict[str, Any]) -> None:
    host = report["host"]
    serial_info = report["serial"]
    servo = report["sts3215"]
    cam = report["camera"]
    ai = report["ai"]

    sep = "=" * 74
    sub = "-" * 74
    print("")
    print(sep)
    print("  HKU GEA CORRIDOR SENTINEL  |  Raspberry Pi 5 + ESP32 + STS3215 Self-Test")
    print(sep)

    # 1. Host
    print(f"[1/4] HOST & PYTHON")
    print(f"      Board Model   : {host['board_model']}")
    print(f"      Architecture  : {host['arch']} (recommended YOLO --imgsz {host['recommended_imgsz']})")
    print(f"      Python        : {host['python']} ({'venv active' if host['in_venv'] else 'system python'})")
    print(f"      Executable    : {host['python_executable']}")
    if host["missing_hw_groups"]:
        print(f"      [WARN] Missing Linux hardware groups: {', '.join(host['missing_hw_groups'])}")
        print(f"             Fix: sudo usermod -aG dialout,video $USER && re-login")
    print(sub)

    # 2. Serial + STS3215
    print(f"[2/4] ESP32 SERIAL BUS & 2x STS3215 SERVOS  [{servo['status']}]")
    ports = serial_info["detected_ports"]
    if ports:
        for p in ports:
            mark = "*" if p["device"] == serial_info["selected"] else " "
            desc = f" ({p['description']})" if p["description"] else ""
            print(f"      {mark} Port        : {p['device']}{desc}")
    else:
        print("        Port        : <none detected>")
    if len(servo.get("probed_ports", [])) > 1:
        print(f"      Probed Ports  : {', '.join(servo['probed_ports'])}")

    print(f"      scservo_sdk   : {'installed' if servo['sdk_available'] else 'NOT installed'}")
    print(f"      Detected IDs  : {servo['detected_ids']} (expected [1, 2])")
    for sid, axis in SERVO_IDS:
        s = servo["servos"].get(str(sid))
        if not s:
            continue
        if not s["ping_ok"]:
            print(f"      Servo {sid} ({axis:5s}): [NO RESPONSE] {'; '.join(s['warnings'])}")
            continue
        mode_tag = "mode=0 OK" if s["mode_ok"] else f"mode={s['mode']} WARN"
        volt_str = f"{s['voltage_v']:.1f}V" if s["voltage_v"] is not None else "n/a"
        temp_str = f"{s['temp_c']}C" if s["temp_c"] is not None else "n/a"
        load_str = f"{s['load_pct']:.1f}%" if s["load_pct"] is not None else "n/a"
        off_str = f"{s['offset']:+d}" if s["offset"] is not None else "n/a"
        tq_str = "ON" if s["torque_enabled"] else ("OFF" if s["torque_enabled"] is False else "n/a")
        print(
            f"      Servo {sid} ({axis:5s}): ping=OK | pos={s['pos']:4d} ({s['deg']:+6.1f} deg) | "
            f"off={off_str} | {mode_tag} | {volt_str} | {temp_str} | load={load_str} | torque={tq_str}"
        )
        for w in s["warnings"]:
            print(f"                     [WARN] {w}")
    if servo["error"]:
        print(f"      [NOTE] {servo['error']}")
    print(sub)

    # 3. USB Camera
    print(f"[3/4] USB CAMERA STREAM  [{cam['status']}]")
    if cam["active_index"] is not None:
        print(
            f"      Active Index  : {cam['active_index']} (requested {cam['requested_index']}) | "
            f"Backend: {cam['backend']} | FourCC: {cam['pixel_format']}"
        )
        print(
            f"      Live Stream   : {cam['resolution']} @ {cam['measured_fps']:.1f} FPS "
            f"(brightness={cam['brightness']}, sharpness={cam['sharpness']})"
        )
    if cam["error"]:
        print(f"      [NOTE] {cam['error']}")
    print(sub)

    # 4. AI Runtime & YOLO Weights
    print(f"[4/4] AI RUNTIME & YOLO WEIGHTS  [{ai['status']}]")
    pkgs = ai["packages"]
    print(
        f"      Core Packages : cv2={pkgs['cv2'] or 'MISSING'} | numpy={pkgs['numpy'] or 'MISSING'} | "
        f"fastapi={pkgs['fastapi'] or 'MISSING'} | ultralytics={pkgs['ultralytics'] or 'MISSING'}"
    )
    print(f"      best.pt       : {ai['best_pt_path'] or 'NOT FOUND (will use MockYoloDetector in sim)'}")
    if ai["model_classes"]:
        cls_str = ", ".join(f"{k}:{v}" for k, v in sorted(ai["model_classes"].items())[:8])
        if len(ai["model_classes"]) > 8:
            cls_str += f", ... ({len(ai['model_classes'])} classes)"
        profile_notes = {
            "flammable_patrol_v3": "V3 2-class Flammable Patrol (0: flammable, 1: non_flammable)",
            "flammable_patrol_v3_reversed": "WARN: class order 0/1 reversed vs V3 spec!",
            "hku_workshop_helmet": "HKU GEA Workshop Part 3 helmet model",
            "coco_pretrained": "Standard COCO pretrained fallback (not V3 2-class flammable model)",
            "corridor_legacy_ebike": "Legacy corridor e-bike model",
            "custom_yolo": "Custom YOLO weights",
        }
        note = profile_notes.get(ai["model_profile"], ai["model_profile"])
        print(f"      Model Classes : [{ai['model_profile']}] {cls_str}")
        print(f"      Model Profile : {note}")
    if ai["people_model_path"]:
        print(f"      people model  : {ai['people_model_path']}")
    if ai["load_error"]:
        print(f"      [WARN] Weight load error: {ai['load_error']}")
    print(sep)

    # Summary
    statuses = [servo["status"], cam["status"], ai["status"]]
    if all(s == "PASS" for s in statuses):
        print("  VERDICT: ALL HARDWARE CHECKS PASSED — Ready for Live Pi 5 Deployment!")
        print(f"  Launch : bash scripts/run_sentinel.sh --serial auto --imgsz {host['recommended_imgsz']}")
    elif "FAIL" in statuses:
        print("  VERDICT: HARDWARE ATTENTION NEEDED (see notes above).")
        print("  Tip    : You can still run full Simulation Mode right now:")
        print("           bash scripts/run_sentinel.sh --sim")
    else:
        print("  VERDICT: PARTIAL HARDWARE / SIMULATION READY (graceful fallback enabled).")
        print("  Launch : bash scripts/run_sentinel.sh --sim")
    print(f"  Elapsed: {report['elapsed_sec']:.2f}s")
    print(sep)
    print("")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="5-second read-only self-test for Raspberry Pi 5 + ESP32 + 2x STS3215 + USB Camera."
    )
    parser.add_argument("--serial", default="auto", help="Serial device path or 'auto' (default: auto).")
    parser.add_argument("--baudrate", type=int, default=115200, help="STS3215 bus baudrate (default: 115200).")
    parser.add_argument("--cam", type=int, default=0, help="Primary USB camera index (default: 0).")
    parser.add_argument("--width", type=int, default=640, help="Camera width (default: 640).")
    parser.add_argument("--height", type=int, default=480, help="Camera height (default: 480).")
    parser.add_argument("--cam-seconds", type=float, default=2.0, help="Camera FPS benchmark duration in seconds.")
    parser.add_argument("--model", default="best.pt", help="Custom YOLO weight path (default: best.pt).")
    parser.add_argument("--people-model", default="yolo11n.pt", help="People YOLO weight path (default: yolo11n.pt).")
    parser.add_argument("--json", action="store_true", help="Output machine-readable JSON instead of text.")
    args = parser.parse_args(argv)

    t0 = time.monotonic()
    host = detect_host_info()
    serial_info = discover_serial_ports(args.serial)
    servo = check_sts3215_bus(
        serial_info["selected"],
        baudrate=args.baudrate,
        candidate_ports=serial_info["ordered_candidates"],
    )
    if servo.get("port"):
        serial_info["selected"] = servo["port"]
    cam = check_usb_camera(index=args.cam, width=args.width, height=args.height, duration_sec=args.cam_seconds)
    ai = check_ai_stack(model_path=args.model, people_model_path=args.people_model)

    report = {
        "host": host,
        "serial": serial_info,
        "sts3215": servo,
        "camera": cam,
        "ai": ai,
        "elapsed_sec": round(time.monotonic() - t0, 2),
    }

    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        _print_report(report)

    all_pass = all(section["status"] == "PASS" for section in (servo, cam, ai))
    return 0 if all_pass else 2


if __name__ == "__main__":
    raise SystemExit(main())
