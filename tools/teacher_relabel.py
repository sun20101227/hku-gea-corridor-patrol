"""Re-label a 2-class training set with a big open-vocabulary teacher (YOLO-World-X).

Gen-3 distillation step. The teacher finds individual items that the team's
pile-level labels and the gen-1/gen-2 students miss; the student trained on
these labels stays small enough for the Pi 5.

Label policy per training image (file-name prefix says where it came from):
  * openimages_* / passage_*  (human-drawn boxes): keep every human box, add
    teacher boxes that do not overlap one (IoU < --keep-iou).
  * everything else (team photos b1..b4, inspection_*): teacher boxes replace
    the pile-level boxes; if the teacher finds nothing, the old labels stay.
Validation labels are NOT touched: benchmark A stays the team's own labels.

    python tools/teacher_relabel.py --teacher C:/yolo-work/world/yolov8x-worldv2.pt \
        --data C:/yolo-work/gen2 --out C:/yolo-work/gen3_labels
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_open_vocab import PROMPTS  # noqa: E402

CLS = {"flammable": 0, "non_flammable": 1}
HUMAN_PREFIXES = ("openimages_", "passage_")


def iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def read_labels(path: Path) -> list[tuple[int, list[float]]]:
    out = []
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            p = line.split()
            if len(p) >= 5:
                c, x, y, w, h = int(p[0]), *map(float, p[1:5])
                out.append((c, [x - w / 2, y - h / 2, x + w / 2, y + h / 2]))
    return out


def fmt(c: int, b: list[float]) -> str:
    x1, y1, x2, y2 = (min(1.0, max(0.0, v)) for v in b)
    return f"{c} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}"


def main() -> int:
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--teacher", required=True)
    ap.add_argument("--data", type=Path, required=True, help="dataset root with images/train, labels/train")
    ap.add_argument("--out", type=Path, required=True, help="writes labels/train + report.json here")
    ap.add_argument("--conf", type=float, default=0.25)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--keep-iou", type=float, default=0.5)
    ap.add_argument("--min-area", type=float, default=0.0015, help="drop teacher boxes smaller than this (frame share)")
    args = ap.parse_args()

    from ultralytics import YOLOWorld  # type: ignore

    prompts = list(PROMPTS)
    model = YOLOWorld(args.teacher)
    model.set_classes(prompts)

    img_dir = args.data / "images" / "train"
    lbl_dir = args.data / "labels" / "train"
    out_dir = args.out / "labels" / "train"
    out_dir.mkdir(parents=True, exist_ok=True)
    images = sorted(p for p in img_dir.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})

    stats: Counter = Counter()
    for i, img in enumerate(images):  # one image per call: a list would be loaded into RAM all at once
        res = model.predict(str(img), conf=args.conf, iou=0.5, imgsz=args.imgsz,
                            agnostic_nms=True, verbose=False, half=True)[0]
        teacher: list[tuple[int, list[float]]] = []
        for c, s, b in zip(res.boxes.cls.tolist(), res.boxes.conf.tolist(), res.boxes.xyxyn.tolist()):
            cat = PROMPTS[prompts[int(c)]]
            if cat not in CLS or (b[2] - b[0]) * (b[3] - b[1]) < args.min_area:
                continue
            teacher.append((CLS[cat], b))
        old = read_labels(lbl_dir / f"{img.stem}.txt")
        if img.name.startswith(HUMAN_PREFIXES):
            final = list(old) + [t for t in teacher if all(iou(t[1], o[1]) < args.keep_iou for o in old)]
            stats["human_kept"] += len(old)
            stats["teacher_added_to_human"] += len(final) - len(old)
        elif teacher:
            final = teacher
            stats["pile_boxes_replaced"] += len(old)
            stats["teacher_boxes"] += len(teacher)
        else:
            final = old
            stats["no_teacher_kept_old"] += 1
        for c, _ in final:
            stats[f"class_{c}"] += 1
        (out_dir / f"{img.stem}.txt").write_text("\n".join(fmt(c, b) for c, b in final) + ("\n" if final else ""), encoding="utf-8")
        if (i + 1) % 200 == 0:
            print(f"{i + 1}/{len(images)}", flush=True)

    report = {"teacher": Path(args.teacher).name, "conf": args.conf, "imgsz": args.imgsz,
              "images": len(images), "prompts": PROMPTS, **dict(stats)}
    (args.out / "report.json").write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "prompts"}, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
