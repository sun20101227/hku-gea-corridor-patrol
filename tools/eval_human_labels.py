"""Benchmark B: score models only on boxes a human classified.

For every box the team labelled by hand as flammable / non_flammable in the
validation split (``dataset_v3`` classes 1 / 2; ``clutter`` boxes are ignored
because nobody decided their material), find the model's best-overlapping
detection (IoU >= ``--iou``) and report:

* found   - a detection overlaps the human box
* correct - ... and its class (mapped to flammable / non_flammable) matches

No model output or teacher label is used as ground truth, so this is the
benchmark to quote. Works with any Ultralytics-loadable model (.pt / .onnx);
open-vocabulary prompt classes are mapped with ``backend.vision.taxonomy``.

    python tools/eval_human_labels.py --data dataset_v3 --model gen1=best.pt --model gen2=best2.pt
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.vision.taxonomy import classify_label  # noqa: E402

IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp")
HUMAN = {1: "flammable", 2: "non_flammable"}


def _iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _category(name: str) -> str:
    if name in ("flammable", "non_flammable"):
        return name
    return classify_label(name)[0]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, required=True, help="dataset_v3 root (images/val, labels/val)")
    ap.add_argument("--model", action="append", required=True, help="name=path")
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--conf", type=float, default=0.15)
    ap.add_argument("--iou", type=float, default=0.3)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    from ultralytics import YOLO

    items = []
    for lbl in sorted((args.data / "labels" / "val").glob("*.txt")):
        boxes = []
        for ln in lbl.read_text(encoding="utf-8").splitlines():
            p = ln.split()
            if len(p) >= 5 and int(p[0]) in HUMAN:
                c, x, y, w, h = int(p[0]), *map(float, p[1:5])
                boxes.append((HUMAN[c], (x - w / 2, y - h / 2, x + w / 2, y + h / 2)))
        if not boxes:
            continue
        img = next((p for e in IMG_EXT for p in [args.data / "images" / "val" / f"{lbl.stem}{e}"] if p.exists()), None)
        if img is not None:
            items.append((img, boxes))

    results = {}
    for spec in args.model:
        name, _, path = spec.partition("=")
        model = YOLO(path, task="detect")
        stats = {c: {"boxes": 0, "found": 0, "correct": 0} for c in HUMAN.values()}
        for img, boxes in items:
            r = model.predict(str(img), imgsz=args.imgsz, conf=args.conf, verbose=False)[0]
            preds = [
                (_category(model.names[int(c)]), tuple(b))
                for c, b in zip(r.boxes.cls.tolist(), r.boxes.xyxyn.tolist())
            ]
            for cat, hb in boxes:
                stats[cat]["boxes"] += 1
                best = max(preds, key=lambda p: _iou(p[1], hb), default=None)
                if best is not None and _iou(best[1], hb) >= args.iou:
                    stats[cat]["found"] += 1
                    stats[cat]["correct"] += int(best[0] == cat)
        total = {k: sum(s[k] for s in stats.values()) for k in ("boxes", "found", "correct")}
        results[name] = {
            "per_class": stats,
            "found_rate": round(total["found"] / max(1, total["boxes"]), 3),
            "class_accuracy_when_found": round(total["correct"] / max(1, total["found"]), 3),
            "correct_overall": round(total["correct"] / max(1, total["boxes"]), 3),
            "boxes": total["boxes"],
        }
        print(name, json.dumps(results[name], ensure_ascii=False), flush=True)

    if args.out:
        args.out.write_text(
            json.dumps({"benchmark": "B: human-classified boxes only (val)", "iou": args.iou, "conf": args.conf, "results": results}, indent=1, ensure_ascii=False),
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
