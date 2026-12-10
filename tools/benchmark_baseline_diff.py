#!/usr/bin/env python3
"""Real-photo benchmark for BaselineDiffAnalyzer (empty / lighting / clutter / alignment)."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.vision.baseline_diff import BaselineDiffAnalyzer  # noqa: E402

IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


def _imread_unicode(path: Path) -> np.ndarray | None:
    if not path.is_file():
        return None
    buf = np.fromfile(str(path), dtype=np.uint8)
    return cv2.imdecode(buf, cv2.IMREAD_COLOR) if buf.size > 0 else None


def _parse_zone(raw: str) -> tuple[float, float, float, float]:
    vals = [float(x.strip()) for x in raw.split(",")]
    if len(vals) != 4:
        raise ValueError("Zone must be 4 comma-separated floats: x1,y1,x2,y2")
    return (vals[0], vals[1], vals[2], vals[3])


def _eval_folder(
    analyzer: BaselineDiffAnalyzer,
    ref_bgr: np.ndarray,
    folder: Path | None,
    zone: tuple[float, float, float, float],
    enable_align: bool,
) -> dict[str, Any] | None:
    if folder is None:
        return None
    paths = sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTS)
    counts = {"total": 0, "CLEAR": 0, "BLOCKED": 0, "MISALIGNED": 0, "UNREADABLE": 0}
    latencies: list[float] = []
    for p in paths:
        frame = _imread_unicode(p)
        if frame is None:
            continue
        res = analyzer.analyze(ref_bgr, frame, zone, detector=None, enable_align=enable_align)
        counts["total"] += 1
        counts[res.state] = counts.get(res.state, 0) + 1
        latencies.append(res.latency_ms)
    counts["median_ms"] = round(float(np.median(latencies)), 1) if latencies else 0.0
    return counts


def benchmark_baseline_diff(
    ref_path: str | Path,
    clear_dir: str | Path | None = None,
    lighting_dir: str | Path | None = None,
    clutter_dir: str | Path | None = None,
    zone: tuple[float, float, float, float] = (0.18, 0.38, 0.82, 0.94),
    enable_align: bool = True,
) -> dict[str, Any]:
    """Benchmark BaselineDiffAnalyzer across real corridor photo subsets."""
    ref_file = Path(ref_path).expanduser().resolve()
    ref_bgr = _imread_unicode(ref_file)
    if ref_bgr is None:
        raise FileNotFoundError(f"Could not read reference image: {ref_file}")

    analyzer = BaselineDiffAnalyzer(enable_align=enable_align)
    groups = {
        "clear": _eval_folder(analyzer, ref_bgr, Path(clear_dir) if clear_dir else None, zone, enable_align),
        "lighting": _eval_folder(analyzer, ref_bgr, Path(lighting_dir) if lighting_dir else None, zone, enable_align),
        "clutter": _eval_folder(analyzer, ref_bgr, Path(clutter_dir) if clutter_dir else None, zone, enable_align),
    }

    total_frames = sum(g["total"] for g in groups.values() if g)
    total_misaligned = sum(g["MISALIGNED"] for g in groups.values() if g)
    clear_fp = groups["clear"]["BLOCKED"] if groups["clear"] else 0
    clear_n = groups["clear"]["total"] if groups["clear"] else 0
    light_fp = groups["lighting"]["BLOCKED"] if groups["lighting"] else 0
    light_n = groups["lighting"]["total"] if groups["lighting"] else 0
    clutter_tp = groups["clutter"]["BLOCKED"] if groups["clutter"] else 0
    clutter_n = groups["clutter"]["total"] if groups["clutter"] else 0

    rows = [
        "| 分组 | 样本数 | CLEAR | BLOCKED | MISALIGNED | UNREADABLE | 关键指标 | 中位耗时(ms) |",
        "|---|---:|---:|---:|---:|---:|---|---:|",
    ]
    for name, label in (("clear", "空楼道(Clear)"), ("lighting", "光照/阴影(Lighting)"), ("clutter", "有杂物(Clutter)")):
        g = groups[name]
        if g is None:
            continue
        metric = (
            f"TP {g['BLOCKED']}/{g['total']}" if name == "clutter" else f"FP {g['BLOCKED']}/{g['total']}"
        )
        rows.append(
            f"| {label} | {g['total']} | {g['CLEAR']} | {g['BLOCKED']} | {g['MISALIGNED']} | {g['UNREADABLE']} | {metric} | {g['median_ms']} |"
        )
    rows.append(f"\n- 对齐失败 (`MISALIGNED`) 汇总：{total_misaligned}/{total_frames}")
    markdown = "\n".join(rows)

    return {
        "ref": str(ref_file),
        "zone": list(zone),
        "groups": groups,
        "total_frames": total_frames,
        "total_misaligned": total_misaligned,
        "clear_fp_rate": round(clear_fp / max(1, clear_n), 4),
        "lighting_fp_rate": round(light_fp / max(1, light_n), 4),
        "clutter_tp_rate": round(clutter_tp / max(1, clutter_n), 4),
        "misaligned_rate": round(total_misaligned / max(1, total_frames), 4),
        "markdown": markdown,
    }


def main(argv: list[str] | None = None) -> int:
    for _s in (sys.stdout, sys.stderr): getattr(_s, "reconfigure", lambda **_k: None)(encoding="utf-8", errors="replace")  # cp1252-safe Chinese output
    ap = argparse.ArgumentParser(description="Benchmark BaselineDiffAnalyzer on real corridor photo folders")
    ap.add_argument("--ref", required=True, help="Clean reference corridor photo")
    ap.add_argument("--clear-dir", help="Empty corridor test photos (measures FP)")
    ap.add_argument("--lighting-dir", help="Lighting/shadow change photos (measures FP)")
    ap.add_argument("--clutter-dir", help="Cluttered corridor photos (measures TP)")
    ap.add_argument("--zone", default="0.18,0.38,0.82,0.94", help="Normalized ROI x1,y1,x2,y2")
    ap.add_argument("--no-align", action="store_true", help="Disable ORB+RANSAC alignment")
    ap.add_argument("--out", help="Optional path to save Markdown summary table")
    args = ap.parse_args(argv)
    if not any((args.clear_dir, args.lighting_dir, args.clutter_dir)):
        ap.error("Provide at least one of --clear-dir, --lighting-dir, or --clutter-dir")
    try:
        res = benchmark_baseline_diff(
            args.ref, args.clear_dir, args.lighting_dir, args.clutter_dir,
            zone=_parse_zone(args.zone), enable_align=not args.no_align,
        )
    except (FileNotFoundError, ValueError) as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 2
    print(res["markdown"])
    if args.out:
        Path(args.out).write_text(res["markdown"] + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
