#!/usr/bin/env python3
"""Real-photo evaluation tool (Guide 4) reporting exact integer counts out of N (no fake decimals)."""
from __future__ import annotations

import argparse, collections, sys
from pathlib import Path
from typing import Any, Callable

import cv2
import numpy as np

IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
PredictorFn = Callable[[np.ndarray], list[dict[str, Any]]]
ERR_KEYS = (
    "correct", "class_swap_0_to_1", "class_swap_1_to_0",
    "missed_small", "missed_dark", "missed_other", "false_positive",
)
ERR_LABELS_ZH = {
    "correct": "认对", "class_swap_0_to_1": "易燃误判为不易燃(0->1)",
    "class_swap_1_to_0": "不易燃误判为易燃(1->0)", "missed_small": "漏检(目标过小)",
    "missed_dark": "漏检(光线过暗)", "missed_other": "漏检(其他)", "false_positive": "误报(多出假框)",
}


def _imread_unicode(path: Path) -> np.ndarray | None:
    if not path.is_file(): return None
    buf = np.fromfile(str(path), dtype=np.uint8)
    return cv2.imdecode(buf, cv2.IMREAD_COLOR) if buf.size > 0 else None

def _imwrite_unicode(path: Path, img: np.ndarray) -> bool:
    ok, encoded = cv2.imencode(path.suffix or ".jpg", img)
    if not ok: return False
    encoded.tofile(str(path))
    return True

def _box_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix1, iy1, ix2, iy2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0.0: return 0.0
    return inter / max(1e-9, (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)

def _load_gt_boxes(label_path: Path | None) -> list[dict[str, Any]]:
    if label_path is None or not label_path.is_file(): return []
    boxes: list[dict[str, Any]] = []
    for line in label_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = line.strip().split()
        if len(parts) < 5: continue
        cid, (xc, yc, bw, bh) = int(float(parts[0])), (float(v) for v in parts[1:5])
        boxes.append({"cls": cid, "bbox": (max(0.0, xc - bw / 2), max(0.0, yc - bh / 2), min(1.0, xc + bw / 2), min(1.0, yc + bh / 2))})
    return boxes


def _load_yolo_predictor(model_path: Path, conf: float, imgsz: int = 416) -> PredictorFn:
    if not model_path.is_file():
        raise FileNotFoundError(f"Model file not found: {model_path}. Train a 2-class best.pt first; never fakes accuracy.")
    try:
        from ultralytics import YOLO  # type: ignore[import-untyped]
    except ImportError as exc:
        raise RuntimeError("ultralytics is not installed. Run `pip install ultralytics` first.") from exc
    model = YOLO(str(model_path))

    def _predict(frame_bgr: np.ndarray) -> list[dict[str, Any]]:
        h, w = frame_bgr.shape[:2]
        out: list[dict[str, Any]] = []
        for res in model.predict(frame_bgr, conf=conf, imgsz=imgsz, verbose=False):
            boxes = getattr(res, "boxes", None)
            if boxes is None or len(boxes) == 0: continue
            for xyxy, score, cls_id in zip(boxes.xyxy.cpu().numpy(), boxes.conf.cpu().numpy(), boxes.cls.cpu().numpy().astype(int)):
                out.append({"cls": int(cls_id), "conf": float(score), "bbox": (float(xyxy[0]) / w, float(xyxy[1]) / h, float(xyxy[2]) / w, float(xyxy[3]) / h)})
        return out
    return _predict


def categorize_image(
    gt_boxes: list[dict[str, Any]],
    pred_boxes: list[dict[str, Any]],
    brightness: float,
    iou_thresh: float = 0.5,
) -> str:
    """Classify one evaluated image into an exact error category (same-class IoU matched first)."""
    if not gt_boxes: return "correct" if not pred_boxes else "false_positive"
    ordered_preds = sorted(pred_boxes, key=lambda d: float(d.get("conf", 1.0)), reverse=True)
    used_preds: set[int] = set()
    matched_gt: set[int] = set()
    swaps: list[str] = []
    # Pass 1: greedy same-class IoU matches so nearby boxes never steal true matches
    for gi, gt in enumerate(gt_boxes):
        best_idx, best_iou = -1, 0.0
        for pi, pr in enumerate(ordered_preds):
            if pi in used_preds or int(pr["cls"]) != int(gt["cls"]): continue
            ov = _box_iou(tuple(gt["bbox"]), tuple(pr["bbox"]))
            if ov >= iou_thresh and ov > best_iou: best_iou, best_idx = ov, pi
        if best_idx >= 0:
            used_preds.add(best_idx)
            matched_gt.add(gi)
    # Pass 2: cross-class swaps or misses for remaining GT boxes
    missed: list[dict[str, Any]] = []
    for gi, gt in enumerate(gt_boxes):
        if gi in matched_gt: continue
        best_idx, best_iou = -1, 0.0
        for pi, pr in enumerate(ordered_preds):
            if pi in used_preds: continue
            ov = _box_iou(tuple(gt["bbox"]), tuple(pr["bbox"]))
            if ov >= iou_thresh and ov > best_iou: best_iou, best_idx = ov, pi
        if best_idx < 0: missed.append(gt)
        else:
            used_preds.add(best_idx)
            swaps.append("class_swap_0_to_1" if int(gt["cls"]) == 0 else "class_swap_1_to_0")
    if swaps: return swaps[0]
    if missed:
        if brightness < 60.0: return "missed_dark"
        if any((g["bbox"][2] - g["bbox"][0]) * (g["bbox"][3] - g["bbox"][1]) < 0.04 for g in missed):
            return "missed_small"
        return "missed_other"
    return "false_positive" if len(used_preds) < len(ordered_preds) else "correct"


def _draw_panel(img: np.ndarray, boxes: list[dict[str, Any]], title: str) -> np.ndarray:
    canvas = img.copy()
    h, w = canvas.shape[:2]
    cv2.rectangle(canvas, (0, 0), (w, 28), (24, 24, 28), cv2.FILLED)
    cv2.putText(canvas, title, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (245, 245, 245), 1, cv2.LINE_AA)
    for b in boxes:
        x1, y1, x2, y2 = (int(b["bbox"][0] * w), int(b["bbox"][1] * h), int(b["bbox"][2] * w), int(b["bbox"][3] * h))
        cid = int(b["cls"])
        col = (48, 59, 255) if cid == 0 else ((227, 113, 0) if cid == 1 else (180, 90, 220))
        cv2.rectangle(canvas, (x1, y1), (x2, y2), col, 2)
        tag = f"C{cid}" + (f" {b['conf']:.2f}" if "conf" in b else " GT")
        cv2.putText(canvas, tag, (x1 + 2, max(44, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.48, col, 2, cv2.LINE_AA)
    return canvas


def evaluate_real_photos(
    images_dir: str | Path,
    predictor_v1: PredictorFn,
    labels_dir: str | Path | None = None,
    predictor_v2: PredictorFn | None = None,
    iou_thresh: float = 0.5,
    out_dir: str | Path = "eval_out",
) -> dict[str, Any]:
    """Run Guide 4 evaluation on real corridor/prop photos and write integer-count report."""
    img_root = Path(images_dir).expanduser().resolve()
    lbl_root = Path(labels_dir).expanduser().resolve() if labels_dir else None
    has_gt = lbl_root is not None
    out_root = Path(out_dir).expanduser().resolve()
    cards_dir = out_root / "failure_cards"
    cards_dir.mkdir(parents=True, exist_ok=True)
    img_paths = sorted(p for p in img_root.iterdir() if p.is_file() and p.suffix.lower() in IMG_EXTS)
    if not img_paths: raise FileNotFoundError(f"No images found in {img_root}")

    v1_counts: collections.Counter[str] = collections.Counter()
    v2_counts: collections.Counter[str] = collections.Counter()
    items, failure_saved = [], []
    unlabeled_v1_boxes = unlabeled_v2_boxes = 0

    for ip in img_paths:
        frame = _imread_unicode(ip)
        if frame is None: continue
        bri = float(np.mean(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)))
        p1 = predictor_v1(frame)
        p2 = predictor_v2(frame) if predictor_v2 else []
        if has_gt:
            gt = _load_gt_boxes(lbl_root / f"{ip.stem}.txt")
            c1 = categorize_image(gt, p1, bri, iou_thresh)
            v1_counts[c1] += 1
            c2 = categorize_image(gt, p2, bri, iou_thresh) if predictor_v2 else ""
            if predictor_v2: v2_counts[c2] += 1
            panels = [_draw_panel(frame, gt, f"GT | {ip.stem}"), _draw_panel(frame, p1, f"v1 | {c1}")]
            if predictor_v2: panels.append(_draw_panel(frame, p2, f"v2 | {c2}"))
        else:
            c1, c2 = "unlabeled", ("unlabeled" if predictor_v2 else "")
            unlabeled_v1_boxes += len(p1)
            unlabeled_v2_boxes += len(p2)
            panels = [_draw_panel(frame, p1, f"v1 | {len(p1)} boxes")]
            if predictor_v2: panels.append(_draw_panel(frame, p2, f"v2 | {len(p2)} boxes"))
        strip = np.hstack(panels)
        _imwrite_unicode(out_root / f"cmp_{ip.stem}.jpg", strip)
        if has_gt and (c1 != "correct" or (predictor_v2 and c2 != "correct")) and len(failure_saved) < 3:
            card_path = cards_dir / f"fail_{len(failure_saved) + 1}_{ip.stem}.jpg"
            _imwrite_unicode(card_path, strip)
            failure_saved.append(str(card_path))
        items.append({"file": ip.name, "v1": c1, "v2": c2 or None, "v1_boxes": len(p1), "v2_boxes": len(p2) if predictor_v2 else None, "brightness": round(bri, 1)})

    n = len(items)
    if has_gt:
        v1_ok = v1_counts["correct"]
        v2_ok = v2_counts["correct"] if predictor_v2 else None
        headline = f"v1：{n} 张里认对 {v1_ok} 张；v2：{n} 张里认对 {v2_ok} 张" if v2_ok is not None else f"v1：{n} 张里认对 {v1_ok} 张"
        lines = ["# 真实照片评测报告（Guide 4）", "", f"- **核心结果**：{headline}", ""]
        lines.append("| 错误类型 | v1 计数 | v2 计数 |" if v2_ok is not None else "| 错误类型 | v1 计数 |")
        lines.append("|---|---:|---:|" if v2_ok is not None else "|---|---:|")
        for k in ERR_KEYS:
            lines.append(f"| {ERR_LABELS_ZH[k]} | {v1_counts[k]} | {v2_counts[k]} |" if v2_ok is not None else f"| {ERR_LABELS_ZH[k]} | {v1_counts[k]} |")
        lines.extend(["", "## 典型错例图（最多 3 张）"] + ([f"- `{Path(p).name}`" for p in failure_saved] or ["- 无错例"]))
        unlabeled_info = None
    else:
        v1_ok = v2_ok = None
        headline = f"未提供真实标签（--labels），已导出 {n} 张预测图（v1 共检出 {unlabeled_v1_boxes} 框）"
        lines = ["# 真实照片无标签预测导出（Guide 4）", "", f"- **提示**：{headline}", "- 请补充 `--labels <gt_yolo_dir>` 以统计认对张数与错误分类（无标签时不计为误报）。"]
        unlabeled_info = {"images": n, "v1_boxes": unlabeled_v1_boxes, "v2_boxes": unlabeled_v2_boxes if predictor_v2 else None}
    report_path = out_root / "report.md"
    report_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {
        "total": n, "has_gt": has_gt, "v1_correct": v1_ok, "v2_correct": v2_ok, "headline": headline,
        "v1_counts": {k: v1_counts[k] for k in ERR_KEYS},
        "v2_counts": ({k: v2_counts[k] for k in ERR_KEYS} if predictor_v2 else None),
        "unlabeled_predictions": unlabeled_info, "failure_cards": failure_saved, "report_path": str(report_path), "items": items,
    }


def main(argv: list[str] | None = None) -> int:
    for _s in (sys.stdout, sys.stderr): getattr(_s, "reconfigure", lambda **_k: None)(encoding="utf-8", errors="replace")  # cp1252-safe Chinese output
    ap = argparse.ArgumentParser(description="Evaluate v1 / v2 models on real corridor photos (integer counts only)")
    ap.add_argument("--model", required=True, help="Path to v1 .pt model")
    ap.add_argument("--model-v2", dest="model_v2", help="Optional path to v2 .pt model")
    ap.add_argument("--images", required=True, help="Directory of test photos")
    ap.add_argument("--labels", help="Optional YOLO ground-truth label directory")
    ap.add_argument("--conf", type=float, default=0.40)
    ap.add_argument("--iou", type=float, default=0.50)
    ap.add_argument("--imgsz", type=int, default=416, help="Inference resolution (default 416 matching Pi 5 ARM)")
    ap.add_argument("--out", default="eval_out")
    args = ap.parse_args(argv)
    try:
        pred_v1 = _load_yolo_predictor(Path(args.model), args.conf, imgsz=args.imgsz)
        pred_v2 = _load_yolo_predictor(Path(args.model_v2), args.conf, imgsz=args.imgsz) if args.model_v2 else None
        res = evaluate_real_photos(args.images, pred_v1, args.labels, pred_v2, args.iou, args.out)
    except (FileNotFoundError, RuntimeError) as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 2
    print(res["headline"])
    print(f"Report saved -> {res['report_path']} (failure cards: {len(res['failure_cards'])})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
