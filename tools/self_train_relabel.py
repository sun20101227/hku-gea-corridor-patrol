"""Round-2 dataset: relabel with our own generation-1 model (self-training).

Builds the generation-2 training set from the team's own data, with labels taken
in this order of trust:

1. Human labels (``dataset_v3`` ``flammable`` / ``non_flammable``) - never changed.
2. ``clutter`` boxes (human-drawn, unclassified): the class our generation-1
   model gives the overlapping box when it is confident (>= ``--student-conf``);
   otherwise the round-1 label (open-vocabulary teacher, or the flammable
   default). The report counts how many came from each source.
3. Field frames from the robot's own camera (``tools/collect_field_frames.py``):
   boxes = the team's self-trained ``blockage`` model (clutter) merged with
   confident generation-1 boxes; classes from generation 1. Images with any box
   generation 1 cannot classify are left out rather than guessed.

    python tools/self_train_relabel.py --human data/dataset_v3 --round1 distill_x \
        --gen1 runs/distill_x_11n/weights/best.pt --blockage models/blockage.onnx \
        --field field_frames --out gen2
"""
from __future__ import annotations

import argparse
import json
import random
import shutil
from collections import Counter
from pathlib import Path

IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp")
HUMAN_FIXED = {1: 0, 2: 1}  # dataset_v3 flammable/non_flammable -> output 0/1
HUMAN_CLUTTER = 0


def _read(path: Path) -> list[list[float]]:
    if not path.exists():
        return []
    return [list(map(float, ln.split()[:5])) for ln in path.read_text(encoding="utf-8").splitlines() if len(ln.split()) >= 5]


def _xywh_to_xyxy(b):
    cx, cy, w, h = b
    return (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)


def _iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _student_boxes(model, img_path: Path, conf: float):
    r = model.predict(str(img_path), imgsz=640, conf=conf, verbose=False)[0]
    return [(tuple(b), int(c), float(s)) for b, c, s in zip(r.boxes.xyxyn.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist())]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--human", type=Path, required=True, help="dataset_v3 root (0 clutter/1 flammable/2 non_flammable)")
    ap.add_argument("--round1", type=Path, required=True, help="round-1 distilled dataset (0 flammable/1 non_flammable)")
    ap.add_argument("--gen1", required=True, help="generation-1 student weights (.pt)")
    ap.add_argument("--blockage", help="team's self-trained clutter model (.onnx)")
    ap.add_argument("--field", type=Path, help="unlabelled field frames from the robot camera")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--student-conf", type=float, default=0.55)
    ap.add_argument("--match-iou", type=float, default=0.45)
    ap.add_argument("--field-val", type=float, default=0.2)
    args = ap.parse_args()

    from ultralytics import YOLO

    student = YOLO(args.gen1)
    stats: Counter[str] = Counter()

    for split in ("train", "val"):
        out_img = args.out / "images" / split
        out_lab = args.out / "labels" / split
        out_img.mkdir(parents=True, exist_ok=True)
        out_lab.mkdir(parents=True, exist_ok=True)
        for img_path in sorted(p for p in (args.round1 / "images" / split).iterdir() if p.suffix.lower() in IMG_EXT):
            human = _read(args.human / "labels" / split / f"{img_path.stem}.txt")
            round1 = _read(args.round1 / "labels" / split / f"{img_path.stem}.txt")
            preds = None
            lines = []
            # round-1 rows are written in the same order as the human rows.
            for h_row, r_row in zip(human, round1):
                hcls, box = int(h_row[0]), h_row[1:5]
                if hcls in HUMAN_FIXED:
                    cls = HUMAN_FIXED[hcls]
                    stats["human_label"] += 1
                else:
                    if preds is None:
                        preds = _student_boxes(student, img_path, 0.25)
                    hb = _xywh_to_xyxy(box)
                    best = max(preds, key=lambda p: _iou(hb, p[0]), default=None)
                    if best is not None and _iou(hb, best[0]) >= args.match_iou and best[2] >= args.student_conf:
                        cls = best[1]
                        stats["clutter_from_gen1_model"] += 1
                        if cls != int(r_row[0]):
                            stats["gen1_changed_round1_label"] += 1
                    else:
                        cls = int(r_row[0])
                        stats["clutter_kept_round1_label"] += 1
                lines.append(f"{cls} {box[0]:.6f} {box[1]:.6f} {box[2]:.6f} {box[3]:.6f}")
            shutil.copy2(img_path, out_img / img_path.name)
            (out_lab / f"{img_path.stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            stats[f"images_{split}"] += 1

    if args.field and args.field.exists():
        blockage = YOLO(args.blockage, task="detect") if args.blockage else None
        frames = sorted(p for p in args.field.iterdir() if p.suffix.lower() in IMG_EXT)
        random.Random(0).shuffle(frames)
        n_val = int(round(len(frames) * args.field_val))
        for i, img_path in enumerate(frames):
            split = "val" if i < n_val else "train"
            preds = _student_boxes(student, img_path, 0.25)
            boxes = [p for p in preds if p[2] >= args.student_conf]
            unresolved = False
            if blockage is not None:
                r = blockage.predict(str(img_path), imgsz=640, conf=0.4, verbose=False)[0]
                for bb in r.boxes.xyxyn.tolist():
                    if any(_iou(bb, b[0]) >= args.match_iou for b in boxes):
                        continue  # already covered by a confident gen-1 box
                    best = max(preds, key=lambda p: _iou(bb, p[0]), default=None)
                    if best is not None and _iou(bb, best[0]) >= args.match_iou and best[2] >= 0.35:
                        boxes.append((tuple(bb), best[1], best[2]))
                        stats["field_box_from_blockage_classed_by_gen1"] += 1
                    else:
                        unresolved = True
            if unresolved:
                stats["field_frames_skipped_unclassified_box"] += 1
                continue
            lines = []
            for (x1, y1, x2, y2), cls, _ in boxes:
                lines.append(f"{cls} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}")
            shutil.copy2(img_path, args.out / "images" / split / img_path.name)
            (args.out / "labels" / split / f"{img_path.stem}.txt").write_text(
                "\n".join(lines) + ("\n" if lines else ""), encoding="utf-8"
            )
            stats[f"field_frames_{split}"] += 1
            stats["field_boxes"] += len(lines)

    (args.out / "dataset.yaml").write_text(
        f"path: {args.out.resolve().as_posix()}\ntrain: images/train\nval: images/val\n"
        "names:\n  0: flammable\n  1: non_flammable\n",
        encoding="utf-8",
    )
    (args.out / "relabel_report.json").write_text(json.dumps(dict(stats), indent=2), encoding="utf-8")
    print(json.dumps(dict(stats), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
