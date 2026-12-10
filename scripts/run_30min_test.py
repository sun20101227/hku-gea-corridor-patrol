#!/usr/bin/env python3
"""Guided 5-stage 30-min field benchmark (Pi 5 + ESP32/STS3215 + USB Cam): headless-first, ref-space polygons, `--round-interval` pacing, per-stage PASS/FAIL, report always written in `finally`."""
from __future__ import annotations
import argparse, sys, time
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from backend.core.storage import DEFAULT_POLYGON, DEFAULT_ZONE, StorageManager  # noqa: E402
from backend.hardware.camera_capture import USBCameraStream  # noqa: E402
from backend.hardware.sts3215_driver import STS3215GimbalDriver  # noqa: E402
from backend.vision.baseline_diff import BaselineDiffAnalyzer, Detection  # noqa: E402
from backend.vision.hazard_scoring import LOCATION_COEFF_DEFAULTS, CrossRoundTracker, compute_hazard_score, compute_round_coeff  # noqa: E402
from backend.vision.spot_matcher import SpotMatcher, SpotRef  # noqa: E402
from backend.vision.yolo_detector import BaseYoloDetector, UltralyticsYoloDetector  # noqa: E402

STAGES = (("empty", "0-5 min", "空楼道基线", 300.0, "CLEAR"), ("lighting", "5-10 min", "开关灯/阴影变化", 300.0, "CLEAR/UNREADABLE"), ("passerby", "10-15 min", "行人经过", 300.0, "无持续响铃误报"), ("chair_vs_box", "15-25 min", "金属椅 vs 纸箱互换", 600.0, "DETECTED(易燃>不易燃)"), ("edge_cases", "25-30 min", "挡镜头/未知物/未知点/清理", 300.0, "UNREADABLE/UNKNOWN/CLEAR"))
SPOT_NAMES = {"A": "A 楼梯口", "B": "B 出口门前", "C": "C 走廊尽头"}

def is_false_alarm(stage_key: str, res: dict[str, Any]) -> bool:
    if stage_key in ("empty", "lighting"):
        return str(res.get("state", "")) in ("DETECTED", "UNKNOWN_OBJ", "BLOCKED")
    return bool(res.get("sound_alert", False)) if stage_key == "passerby" else False  # chair_vs_box/edge_cases: judged by stage_verdict

def _get(it: Any, k: str, d: Any = None) -> Any: return it.get(k, d) if isinstance(it, dict) else getattr(it, k, d)
def new_row(key: str, window: str, title: str) -> dict[str, Any]: return {"key": key, "window": window, "title": title, "frames": 0, "false_alarms": 0, "max_score": 0.0, "states": {}, "cat_max": {}, "needs_human": 0}

def accumulate(row: dict[str, Any], res: dict[str, Any]) -> None:
    st, items = str(res.get("state", "")), list(res.get("items") or [])
    row["frames"] += 1; row["states"][st] = row["states"].get(st, 0) + 1; row["false_alarms"] += int(is_false_alarm(row["key"], res))
    row["max_score"], row["needs_human"] = max(row["max_score"], float(res.get("top_score", 0.0))), row["needs_human"] + int(any(_get(it, "needs_human", False) for it in items))
    for it in items: row["cat_max"][str(_get(it, "category"))] = max(row["cat_max"].get(str(_get(it, "category")), 0.0), float(_get(it, "hazard_score", 0.0)))

def stage_verdict(row: dict[str, Any]) -> tuple[bool, str]:
    """Per-stage verdict vs the STAGES expected column; a blind (all-CLEAR / all-abstain) run can never PASS."""
    s, cm, fa = row.get("states", {}), row.get("cat_max", {}), int(row.get("false_alarms", 0))
    f, nf = cm.get("flammable", 0.0), cm.get("non_flammable")
    checks = {"empty": [(not fa, f"{fa}次误报"), (s.get("CLEAR"), "无 CLEAR 帧，基线未被看清")], "lighting": [(not fa, f"{fa}次误报"), (s.get("CLEAR") or s.get("UNREADABLE"), "无 CLEAR/UNREADABLE 帧")], "passerby": [(not fa, f"{fa}次响铃误报")],
              "chair_vs_box": [(s.get("DETECTED") or s.get("UNKNOWN_OBJ"), "全程无检出（全部 CLEAR/弃权）"), (f > 0.0, "未检出易燃物（纸箱）"), (nf is not None, "未检出不易燃物（金属椅），无法对比"), (nf is None or f > nf, f"易燃最高分 {f:.2f} ≤ 不易燃最高分 {nf or 0.0:.2f}")],
              "edge_cases": [(s.get("UNREADABLE"), "缺 UNREADABLE（挡镜头）"), (s.get("UNKNOWN_OBJ") or row.get("needs_human"), "缺 UNKNOWN_OBJ/needs_human（未知物）"), (s.get("CLEAR"), "缺 CLEAR（清理后）")]}
    fails = [why for ok, why in [(row.get("frames"), "无采样帧"), *checks.get(row["key"], [(False, "未知阶段")])] if not ok]
    return not fails, "；".join(fails) or "PASS"

def render_markdown_table(rows: list[dict[str, Any]], note: str = "", is_smoke: bool = False) -> str:
    h1 = "# 30 分钟测试流程冒烟报告（非现场实测 · 请勿粘贴至 Slide 10）" if is_smoke else "# 30 分钟结构化测试结果（Raspberry Pi 5 实测 · Slide 10 可直接粘贴）"
    lines = [h1, "", *(["*" + note + "*", ""] if note else []), "| 阶段 | 时间段 | 测试内容 | 采样帧数 | 误报次数 | 最高风险分 | 观测状态分布 | 结论 |", "| --- | --- | --- | ---: | ---: | ---: | --- | --- |"]
    for r in rows:
        dist, (ok, why), fa = ", ".join(f"{k}:{v}" for k, v in sorted(r["states"].items())), stage_verdict(r), (r["false_alarms"] if r["key"] in ("empty", "lighting", "passerby") else "—")
        lines.append(f"| {r['key']} | {r['window']} | {r['title']} | {r['frames']} | {fa} | {r['max_score']:.2f} | {dist or '—'} | {'PASS' if ok else 'FAIL（' + why + '）'} |")
    return "\n".join(lines) + "\n"

def _box_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    inter = max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return 0.0 if inter <= 0.0 else inter / max(1e-9, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)

def _score_intra_round(sid: str, loc_c: float, raw_items: list[Any], tracker: CrossRoundTracker) -> list[Any]:
    if not raw_items:
        tracker.clear_spot(sid); return []
    prevs = tracker.get_spot_hazards(sid)
    return [replace(it, object_id=(mp.object_id if mp else it.object_id), rounds_present=(r := mp.rounds_present if mp else 1), round_coeff=compute_round_coeff(r), hazard_score=(sc := compute_hazard_score(it.category, it.occupancy_pct, loc_c, r)), sound_alert=(r >= 2 and sc > 6.0)) for it in raw_items for mp in (next((p for p in prevs if _box_iou(it.bbox, p.bbox) >= 0.5), None),)]

def evaluate_sample(frame_bgr: np.ndarray, refs: dict[str, SpotRef], matcher: SpotMatcher, analyzer: BaselineDiffAnalyzer, tracker: CrossRoundTracker, detector: BaseYoloDetector | None, mode: str = "auto", conf: float = 0.40, advance_round: bool = True) -> dict[str, Any]:
    empty = {"spot_id": None, "items": [], "top_score": 0.0, "sound_alert": False}
    if not analyzer.check_quality(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)).ok:
        return {"state": "UNREADABLE", **empty}
    m = matcher.match(frame_bgr, refs, mode=mode)
    if not m.ok or m.spot_id is None:
        return {"state": m.state, **empty, "spot_id": m.spot_id}
    sid, ref = m.spot_id, refs[m.spot_id]
    poly = ref.polygon if analyzer.enable_align else (m.warped_polygon or ref.polygon)  # P0-3 ref-space align
    zone = (min(p[0] for p in poly), min(p[1] for p in poly), max(p[0] for p in poly), max(p[1] for p in poly)) if poly else DEFAULT_ZONE
    analysis = analyzer.analyze(ref.ref_bgr, frame_bgr, zone, detector, conf=conf)
    if analysis.state in ("UNREADABLE", "MISALIGNED"):
        return {"state": analysis.state, **empty, "spot_id": sid}
    now_iso, loc_c = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), LOCATION_COEFF_DEFAULTS.get(sid, 2.0)
    src = tracker if advance_round else CrossRoundTracker()
    raw = src.update_spot(sid, SPOT_NAMES.get(sid, sid), loc_c, analysis.detections, analysis.diff_mask, poly, now_iso)
    items = raw if advance_round else _score_intra_round(sid, loc_c, raw, tracker)
    state = "CLEAR" if not items else ("UNKNOWN_OBJ" if all(it.category == "unknown" for it in items) else "DETECTED")
    return {"state": state, "spot_id": sid, "items": items, "top_score": max((it.hazard_score for it in items), default=0.0), "sound_alert": any(it.sound_alert for it in items)}

class _StubDetector(BaseYoloDetector):
    boxes: list[Detection] = []
    is_simulated = True  # type: ignore[assignment]
    def detect(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]: return list(self.boxes)

def _write_report(out_dir: Path, rows: list[dict[str, Any]], note: str, is_smoke: bool = False) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True); (path := out_dir / "test_30min_report.md").write_text(render_markdown_table(rows, note, is_smoke=is_smoke), encoding="utf-8")
    return path

def run_smoke_test(out_dir: Path) -> tuple[list[dict[str, Any]], Path]:
    """Headless fast verification of all 5 stages through real backend CV & scoring."""
    adict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    mk = cv2.aruco.generateImageMarker(adict, 0, 64) if hasattr(cv2.aruco, "generateImageMarker") else cv2.aruco.drawMarker(adict, 0, 64)
    ref = np.full((480, 640, 3), (186, 190, 194), dtype=np.uint8)
    for x in range(40, 640, 60): cv2.line(ref, (x, 180), (x, 480), (142, 146, 150), 2)
    cv2.rectangle(ref, (36, 26), (120, 110), (255, 255, 255), -1)
    ref[36:100, 46:110] = cv2.cvtColor(mk, cv2.COLOR_GRAY2BGR)
    refs, matcher, analyzer, tracker, stub = {"A": SpotRef("A", ref, list(DEFAULT_POLYGON), 0)}, SpotMatcher(), BaselineDiffAnalyzer(enable_align=False), CrossRoundTracker(), _StubDetector()
    box_img, shadow, unk_obj = cv2.rectangle(ref.copy(), (256, 286), (384, 396), (68, 118, 174), -1), ref.copy(), cv2.rectangle(ref.copy(), (240, 270), (400, 410), (190, 40, 200), -1)
    shadow[240:440, 200:460] = (shadow[240:440, 200:460].astype(np.float32) * 0.65).astype(np.uint8)
    dim, dark, unk_spot = np.clip(ref.astype(np.float32) * 0.14, 0, 255).astype(np.uint8), np.full((480, 640, 3), 14, dtype=np.uint8), cv2.line(np.full((480, 640, 3), 175, dtype=np.uint8), (0, 240), (640, 240), (120, 120, 120), 2)
    b = (0.40, 0.595, 0.60, 0.825)
    samples = {"empty": [(ref.copy(), [])] * 3, "lighting": [(dim, []), (shadow, [])], "passerby": [(box_img, [Detection("Person", 0.92, b, "person")]), (ref.copy(), [])], "chair_vs_box": [(box_img, [Detection("Non-Flammable", 0.90, b, "non_flammable")]), (box_img, [Detection("Flammable", 0.94, b, "flammable")])], "edge_cases": [(dark, []), (unk_obj, []), (unk_spot, []), (ref.copy(), [])]}
    rows: list[dict[str, Any]] = []
    for key, win, title, _d, _e in STAGES:
        rows.append(row := new_row(key, win, title))
        for idx, (fr, dets) in enumerate(samples[key]):
            stub.boxes = dets
            accumulate(row, evaluate_sample(fr, refs, matcher, analyzer, tracker, stub, mode="aruco", advance_round=(idx == 0 or key == "chair_vs_box")))
    return rows, _write_report(out_dir, rows, "注：本次为 --smoke-test 流程冒烟自测，仅验证管线，不代表真实模型准确率。", is_smoke=True)

def run_live(args: argparse.Namespace) -> int:
    store = StorageManager(data_dir=Path(args.data_dir))
    try:
        presets = {p.id: p for p in store.list_presets()}
        refs = {sid: SpotRef(sid, img, [(float(x), float(y)) for x, y in p.polygon], int(p.aruco_id)) for sid, p in presets.items() if (img := store.load_reference(sid)) is not None}
    finally: store.close()
    if not refs: print(f"[提示] {args.data_dir}/refs 下无基准图，请先抓拍 A/B/C 参考图。"); return 1
    ppl = args.people_model if (args.people_model and Path(args.people_model).is_file()) else None
    det = UltralyticsYoloDetector(ebike_model_path=args.model, people_model_path=ppl, imgsz=args.imgsz) if (Path(args.model).is_file() or ppl) else None
    model_note = f"{Path(args.model).name if Path(args.model).is_file() else 'diff_only'}{' + ' + Path(ppl).name if ppl else ''} (imgsz={args.imgsz})"
    cam, gimbal, use_gui = USBCameraStream(index=args.cam), (STS3215GimbalDriver(port=args.serial) if args.use_gimbal else None), bool(args.gui)
    if not cam.start(): print(f"[错误] 无法打开 USB 摄像头 index={args.cam}"); return 1
    matcher, analyzer, tracker, rows = SpotMatcher(), BaselineDiffAnalyzer(enable_align=True), CrossRoundTracker(), []
    try:
        if gimbal is not None and gimbal.connect() and "A" in presets:
            gimbal.move_to(yaw=int(presets["A"].yaw), pitch=int(presets["A"].pitch), speed=1200, acc=100); time.sleep(1.0)
        for key, win, title, raw_dur, exp in STAGES:
            dur, t0, last_r, last_log, row = raw_dur * float(args.time_scale), time.monotonic(), 0.0, 0.0, new_row(key, win, title)
            print(f"\n[阶段 {win}] {title}（预期：{exp}，时长 {dur:.0f}s，Ctrl+C 提前结束并导出报告）")
            try:
                while (now := time.monotonic()) - t0 < dur:
                    ok, frame = cam.read()
                    if not ok or frame is None: time.sleep(0.05); continue
                    if adv := (row["frames"] == 0) or ((now - last_r) >= float(args.round_interval)): last_r = now
                    accumulate(row, res := evaluate_sample(frame, refs, matcher, analyzer, tracker, det, mode=args.mode, conf=args.conf, advance_round=adv))
                    if now - last_log >= 5.0:
                        last_log = now; print(f"  [{key}] t={now - t0:.0f}/{dur:.0f}s frames={row['frames']} state={res['state']} score={res['top_score']:.2f} fa={row['false_alarms']}")
                    if use_gui:
                        try:
                            cv2.imshow("Pi5 30-Min Field Benchmark", frame); k = cv2.waitKey(50) & 0xFF
                            if k == ord("s"): break
                            if k == ord("q"): raise KeyboardInterrupt
                        except cv2.error:
                            print("[提示] OpenCV 为 headless 版本，已自动切回命令行模式。"); use_gui = False
                    else: time.sleep(0.2)
            finally:
                rows.append(row)
    except KeyboardInterrupt:
        print("\n[中断] 收到退出信号，正在导出已采样阶段的 Markdown 报告...")
    finally:
        cam.stop()
        if gimbal is not None: gimbal.close()
        if use_gui:
            try: cv2.destroyAllWindows()
            except cv2.error: pass
        if rows:
            print(f"\n[完成] Slide 10 Markdown 报告已导出（{sum(stage_verdict(r)[0] for r in rows)}/{len(rows)} 阶段 PASS）：{_write_report(Path(args.out_dir), rows, f'Raspberry Pi 5 现场实测（模型：{model_note}，模式：{args.mode}）', is_smoke=False)}")
    return 0 if rows and all(stage_verdict(r)[0] for r in rows) else 2

def main(argv: list[str] | None = None) -> int:
    for _s in (sys.stdout, sys.stderr): getattr(_s, "reconfigure", lambda **_k: None)(encoding="utf-8", errors="replace")  # cp1252-safe Chinese output
    ap = argparse.ArgumentParser(description="5-stage 30-min field benchmark (Raspberry Pi 5 + STS3215 + USB Cam)")
    for flag, kw in (("--cam", {"type": int, "default": 0}), ("--model", {"default": "best.pt"}), ("--people-model", {"default": "yolo11n.pt"}), ("--imgsz", {"type": int, "default": 416}), ("--mode", {"choices": ("auto", "orb", "aruco"), "default": "auto"}), ("--conf", {"type": float, "default": 0.4}), ("--round-interval", {"type": float, "default": 60.0}), ("--data-dir", {"default": "data"}), ("--out-dir", {"default": "data/logs"}), ("--serial", {"default": "auto"}), ("--time-scale", {"type": float, "default": 1.0})): ap.add_argument(flag, **kw)
    for flag in ("--use-gimbal", "--gui", "--smoke-test"): ap.add_argument(flag, action="store_true")
    args = ap.parse_args(argv)
    if args.smoke_test:
        rows, path = run_smoke_test(Path(args.out_dir)); print(path.read_text(encoding="utf-8"))
        return 0 if all(stage_verdict(r)[0] for r in rows) else 2
    return run_live(args)

if __name__ == "__main__":
    raise SystemExit(main())
