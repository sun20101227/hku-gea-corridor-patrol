#!/usr/bin/env python3
"""Guide 4 15-shot A/B/C + 3-shot unknown spot recognition benchmark (Raspberry Pi 5).

Headless-first (`opencv-python-headless` safe), optional `--gui` with `cv2.error`
fallback, optional `--use-gimbal` (ESP32 + 2x STS3215), and headless `--self-test`.
"""
from __future__ import annotations
import argparse, sys, time
from pathlib import Path
from typing import Any, Callable
import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from backend.core.storage import DEFAULT_POLYGON, DEFAULT_PRESETS, StorageManager  # noqa: E402
from backend.hardware.camera_capture import BaseCamera, USBCameraStream  # noqa: E402
from backend.hardware.sts3215_driver import BaseGimbalDriver, STS3215GimbalDriver  # noqa: E402
from backend.vision.spot_matcher import SpotMatcher, SpotRef  # noqa: E402

MARKER_FILES = {"A": "aruco_0_A_stairwell.png", "B": "aruco_1_B_fire_exit.png", "C": "aruco_2_C_corridor_end.png"}
SPOT_NAMES = {"A": "A 楼梯口", "B": "B 出口门前", "C": "C 走廊尽头"}
SPOT_ARUCO = {"A": 0, "B": 1, "C": 2}
DEFAULT_POSES = {p["id"]: (int(p["yaw"]), int(p["pitch"])) for p in DEFAULT_PRESETS}
SHOT_OFFSETS = ((0, 0), (18, -10), (-20, 12), (12, 14), (-14, -8))

def format_recommendation(known_ok: int, unknown_ok: int, mode: str) -> str:
    advice = "建议：>=14/15 达标，可直接用 ORB / auto 模式。" if known_ok >= 14 else "建议：低于 14/15，切换至 ArUco 模式（--mode aruco）。"
    return f"15 次认对 {known_ok} 次；未知点位 3 次正确拒识 {unknown_ok} 次（模式：{mode}）\n{advice}"

def _ensure_refs(refs: dict[str, SpotRef], mode: str) -> dict[str, SpotRef]:
    out = dict(refs)
    if mode == "aruco":
        blank = np.zeros((480, 640, 3), dtype=np.uint8)
        for sid, aid in SPOT_ARUCO.items():
            out.setdefault(sid, SpotRef(sid, blank, list(DEFAULT_POLYGON), aid))
    return out

def _compose_scene(sid: str, marker_path: Path, w: int = 640, h: int = 480) -> np.ndarray:
    card = cv2.imread(str(marker_path))
    if card is None:
        raise FileNotFoundError(f"Marker image not found: {marker_path}")
    canvas = np.full((h, w, 3), (202, 206, 210), dtype=np.uint8)
    for i in range(6):
        if sid == "A":
            cv2.rectangle(canvas, (18, 40 + i * 68), (110, 74 + i * 68), (150, 110, 60), -1)
            cv2.line(canvas, (520, 40 + i * 64), (620, 88 + i * 64), (70, 95, 130), 4)
        elif sid == "B":
            cv2.circle(canvas, (575, 60 + i * 64), 18, (65, 135, 95), 3)
            cv2.line(canvas, (30, 56 + i * 64), (112, 76 + i * 64), (80, 148, 92), 4)
        else:
            cv2.polylines(canvas, [np.array([[56, 56 + i * 66], [96, 86 + i * 66], [56, 116 + i * 66], [16, 86 + i * 66]], np.int32)], True, (55, 115, 185), 3)
            cv2.rectangle(canvas, (530, 48 + i * 66), (618, 92 + i * 66), (75, 125, 185), 3)
    tw = int(w * 0.56)
    resized = cv2.resize(card, (tw, max(80, int(card.shape[0] * tw / float(card.shape[1])))), interpolation=cv2.INTER_AREA)
    y0, x0 = max(10, (h - resized.shape[0]) // 2), (w - resized.shape[1]) // 2
    canvas[y0 : y0 + resized.shape[0], x0 : x0 + resized.shape[1]] = resized
    return canvas

def _perturb_frame(img: np.ndarray, idx: int) -> np.ndarray:
    h, w = img.shape[:2]
    ang, scale, tx, ty, gain = [(0.0, 1.0, 0, 0, 1.0), (2.2, 0.97, 10, -8, 0.92), (-2.6, 1.03, -12, 9, 1.06), (1.6, 0.95, 7, 10, 0.89), (-1.8, 1.02, -9, -6, 1.04)][idx % 5]
    M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), ang, scale)
    M[0, 2], M[1, 2] = M[0, 2] + tx, M[1, 2] + ty
    return np.clip(cv2.warpAffine(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE).astype(np.float32) * gain, 0, 255).astype(np.uint8)

def _make_unknown_frame(seed: int, w: int = 640, h: int = 480) -> np.ndarray:
    base = np.full((h, w, 3), 188 - (seed % 5) * 6, dtype=np.uint8)
    cv2.line(base, (0, h // 2), (w, h // 2), (140, 146, 152), 2)
    return np.clip(base.astype(np.float32) + np.random.default_rng(seed).normal(0.0, 4.0, base.shape), 0, 255).astype(np.uint8)

def _eval_plan(frames: list[tuple[str, np.ndarray]], refs: dict[str, SpotRef], mode: str, verbose: bool = False) -> dict[str, Any]:
    matcher, eff_refs, known_ok, unknown_ok, details = SpotMatcher(), _ensure_refs(refs, mode), 0, 0, []
    for idx, (expected, frame) in enumerate(frames, 1):
        res = matcher.match(frame, eff_refs, mode=mode)
        hit = (not res.ok) if expected == "UNKNOWN" else (res.ok and res.spot_id == expected)
        unknown_ok, known_ok = unknown_ok + int(hit and expected == "UNKNOWN"), known_ok + int(hit and expected != "UNKNOWN")
        details.append({"expected": expected, "predicted": res.spot_id, "method": res.method, "matches": res.match_count, "ok": hit})
        if verbose:
            print(f"  [{idx:02d}/18] 目标={expected:<7} 识别={res.spot_id or res.state:<12} ({res.method}, {res.match_count}pts) | {'OK' if hit else 'MISS'}")
    return {"mode": mode, "known_ok": known_ok, "known_total": 15, "unknown_ok": unknown_ok, "unknown_total": 3, "summary": format_recommendation(known_ok, unknown_ok, mode), "details": details}

def run_self_test(mode: str = "auto", markers_dir: Path | None = None) -> dict[str, Any]:
    """Headless 15-shot A/B/C + 3-shot unknown test using assets/markers/."""
    mdir = markers_dir or (PROJECT_ROOT / "assets" / "markers")
    refs = {s: SpotRef(s, _compose_scene(s, mdir / f), list(DEFAULT_POLYGON), SPOT_ARUCO[s]) for s, f in MARKER_FILES.items()}
    samples = [(s, _perturb_frame(refs[s].ref_bgr, i)) for s in ("A", "B", "C") for i in range(5)] + [("UNKNOWN", _make_unknown_frame(100 + u)) for u in range(3)]
    return _eval_plan(samples, refs, mode=mode)

def load_spot_refs(data_dir: Path) -> tuple[dict[str, SpotRef], dict[str, tuple[int, int]]]:
    store = StorageManager(data_dir=data_dir)
    try:
        presets = store.list_presets()
        poses = {**DEFAULT_POSES, **{p.id: (int(p.yaw), int(p.pitch)) for p in presets}}
        refs = {p.id: SpotRef(p.id, img, [(float(x), float(y)) for x, y in p.polygon], int(p.aruco_id)) for p in presets if (img := store.load_reference(p.id)) is not None}
        return refs, poses
    finally:
        store.close()

def _read_fresh(camera: BaseCamera) -> np.ndarray | None:
    for _ in range(30):
        ok, fr = camera.read()
        if ok and fr is not None:
            return fr
        time.sleep(0.02)
    return None

def run_live_benchmark(camera: BaseCamera, refs: dict[str, SpotRef], poses: dict[str, tuple[int, int]], mode: str = "auto", gimbal: BaseGimbalDriver | None = None, settle_sec: float = 1.2, interactive: bool = True, gui: bool = False, input_fn: Callable[[str], str] = input) -> dict[str, Any]:
    for _s in (sys.stdout, sys.stderr): getattr(_s, "reconfigure", lambda **_k: None)(encoding="utf-8", errors="replace")  # also when called without main()
    plan, samples, use_gui, shot_idx = ["A"] * 5 + ["B"] * 5 + ["C"] * 5 + ["UNKNOWN"] * 3, [], (gui and interactive and gimbal is None), {"A": 0, "B": 0, "C": 0}
    try:
        for idx, expected in enumerate(plan, 1):
            if gimbal is not None:
                if expected in poses:
                    dy, dp = SHOT_OFFSETS[shot_idx[expected] % len(SHOT_OFFSETS)]
                    shot_idx[expected] += 1
                    yaw, pitch = max(0, min(4095, poses[expected][0] + dy)), max(0, min(4095, poses[expected][1] + dp))
                else:
                    yaw, pitch = 900 + idx * 15, 1850
                gimbal.move_to(yaw=yaw, pitch=pitch, speed=1200, acc=100)
                if settle_sec > 0:
                    time.sleep(settle_sec)
            frame: np.ndarray | None = None
            if use_gui:
                try:
                    while (fr := _read_fresh(camera)) is not None:
                        cv2.imshow("Pi5 Spot 15+3 Test", cv2.putText(fr.copy(), f"Shot {idx}/18 Target:{expected} (SPACE=ok, q=quit)", (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.56, (255, 255, 255), 2))
                        k = cv2.waitKey(15) & 0xFF
                        if k == ord("q"):
                            return _eval_plan(samples, refs, mode=mode, verbose=True)
                        if k == ord(" "):
                            frame = fr
                            break
                except cv2.error:
                    print("[提示] OpenCV 无 GUI 支持（headless），已自动切回命令行模式。")
                    use_gui = False
            if frame is None:
                if interactive and gimbal is None and input_fn(f"第 {idx}/18 次：对准 {SPOT_NAMES.get(expected, '未登记点位')}，按 Enter 采样（q 退出）：").strip().lower() == "q":
                    break
                frame = _read_fresh(camera)
            if frame is not None:
                samples.append((expected, frame))
    finally:
        if use_gui:
            try: cv2.destroyAllWindows()
            except cv2.error: pass
    return _eval_plan(samples, refs, mode=mode, verbose=True)

def main(argv: list[str] | None = None) -> int:
    for _s in (sys.stdout, sys.stderr): getattr(_s, "reconfigure", lambda **_k: None)(encoding="utf-8", errors="replace")  # cp1252-safe Chinese output
    ap = argparse.ArgumentParser(description="Guide 4: 15-shot A/B/C + 3-shot unknown test (Raspberry Pi 5)")
    for flag, kw in (("--mode", {"choices": ("auto", "orb", "aruco"), "default": "auto"}), ("--cam", {"type": int, "default": 0}), ("--data-dir", {"default": "data"}), ("--serial", {"default": "auto"}), ("--settle-sec", {"type": float, "default": 1.2})):
        ap.add_argument(flag, **kw)
    for flag in ("--use-gimbal", "--gui", "--self-test"):
        ap.add_argument(flag, action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        out = run_self_test(mode=args.mode)
        print(out["summary"])
        return 0 if (out["known_ok"] == 15 and out["unknown_ok"] == 3) else 2
    refs, poses = load_spot_refs(Path(args.data_dir))
    if len(refs) < 3 and args.mode != "aruco":
        print(f"[提示] {args.data_dir}/refs 下不足 3 张参考图（A/B/C），请先抓拍空楼道基准图。"); return 1
    cam, gimbal = USBCameraStream(index=args.cam), (STS3215GimbalDriver(port=args.serial) if args.use_gimbal else None)
    if not cam.start():
        print(f"[错误] 无法打开 USB 摄像头 index={args.cam}"); return 1
    try:
        if gimbal is not None and not gimbal.connect():
            print(f"[错误] 无法连接 ESP32/STS3215 云台（serial={args.serial}）"); return 1
        print("\n" + run_live_benchmark(cam, refs, poses, args.mode, gimbal, args.settle_sec, True, args.gui)["summary"])
        return 0
    finally:
        cam.stop()
        if gimbal is not None: gimbal.close()

if __name__ == "__main__":
    raise SystemExit(main())
