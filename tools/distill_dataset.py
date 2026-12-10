"""Build a strict 2-class (flammable / non_flammable) YOLO dataset by distillation.

Inputs: the team's own labelled corridor dataset (``corridor-fire-guard-v3``
``data/dataset_v3``: classes ``0 clutter / 1 flammable / 2 non_flammable``).

* Boxes always come from the team's labels (their self-trained ``blockage``
  model was trained on exactly these, so the student learns the same
  localisation).
* ``flammable`` / ``non_flammable`` labels are kept as labelled.
* Every ``clutter`` box is re-labelled by a teacher: YOLO-World (open
  vocabulary, the prompt -> class table of ``tools/export_open_vocab.py``) is
  run on the padded crop, and the class with the larger confidence mass wins.
  Crops the teacher cannot decide default to ``flammable`` (corridor clutter is
  overwhelmingly cardboard, bags and textiles, and missing a fire load is the
  worse error); their count is reported so it can be audited.

Output: ``<out>/images/{train,val}``, ``<out>/labels/{train,val}``,
``<out>/dataset.yaml`` (``0 flammable / 1 non_flammable``) and
``<out>/distill_report.json``.

Run in the training venv (needs ultralytics + torch)::

    python tools/distill_dataset.py --src data/dataset_v3 --out distill_v1 \
        --teacher yolov8s-worldv2.pt
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_open_vocab import PROMPTS  # noqa: E402

CLASS_OUT = {"flammable": 0, "non_flammable": 1}
SRC_FIXED = {1: "flammable", 2: "non_flammable"}  # dataset_v3 ids kept as labelled
SRC_CLUTTER = 0


def _read_labels(path: Path) -> list[tuple[int, float, float, float, float]]:
    rows = []
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) >= 5:
                rows.append((int(float(parts[0])), *map(float, parts[1:5])))
    return rows


def _crop(img, box_xywhn):
    h, w = img.shape[:2]
    cx, cy, bw, bh = box_xywhn
    pad_w, pad_h = bw * w * 0.15 + 8, bh * h * 0.15 + 8
    x1 = int(max(0, cx * w - bw * w / 2 - pad_w))
    y1 = int(max(0, cy * h - bh * h / 2 - pad_h))
    x2 = int(min(w, cx * w + bw * w / 2 + pad_w))
    y2 = int(min(h, cy * h + bh * h / 2 + pad_h))
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None
    return img[y1:y2, x1:x2]


class SiglipTeacher:
    """Zero-shot crop classifier (SigLIP 2): softmax over object/material prompts,
    probability mass summed per patrol class."""

    GENERIC = {
        "flammable": [
            "a pile of flammable clutter made of paper, cardboard, cloth, plastic or wood",
            "combustible materials stored in a corridor",
        ],
        "non_flammable": [
            "non-flammable objects made of metal, glass, ceramic or stone",
            "a metal object standing in a corridor",
        ],
    }

    def __init__(self, model_id: str, margin: float) -> None:
        import torch
        from transformers import AutoModel, AutoProcessor

        self.torch = torch
        self.margin = margin
        self.processor = AutoProcessor.from_pretrained(model_id)
        self.model = AutoModel.from_pretrained(model_id, torch_dtype=torch.float16).cuda().eval()
        texts, self.text_cat = [], []
        for prompt, cat in PROMPTS.items():
            if cat in CLASS_OUT:
                texts.append(f"a photo of a {prompt} in a corridor")
                self.text_cat.append(cat)
        for cat, items in self.GENERIC.items():
            for t in items:
                texts.append(t)
                self.text_cat.append(cat)
        with torch.no_grad():
            tin = self.processor(text=texts, padding="max_length", max_length=64, return_tensors="pt").to("cuda")
            tf = self.model.get_text_features(**tin)
            self.text_feat = tf / tf.norm(dim=-1, keepdim=True)

    def vote(self, img, box_xywhn) -> tuple[str | None, dict[str, float]]:
        import cv2

        crop = _crop(img, box_xywhn)
        if crop is None:
            return None, {}
        rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
        with self.torch.no_grad():
            pin = self.processor(images=rgb, return_tensors="pt").to("cuda")
            pin["pixel_values"] = pin["pixel_values"].half()
            f = self.model.get_image_features(**pin)
            f = f / f.norm(dim=-1, keepdim=True)
            logits = (f @ self.text_feat.T)[0].float() * 100.0
            prob = logits.softmax(dim=-1).tolist()
        mass = {"flammable": 0.0, "non_flammable": 0.0}
        for p_, cat in zip(prob, self.text_cat):
            mass[cat] += p_
        if abs(mass["flammable"] - mass["non_flammable"]) < self.margin:
            return None, mass
        return max(mass, key=mass.get), mass


class YoloWorldTeacher:
    def __init__(self, weights: str, conf: float) -> None:
        from ultralytics import YOLOWorld

        self.conf = conf
        self.model = YOLOWorld(weights)
        self.model.set_classes([p for p, cat in PROMPTS.items() if cat in CLASS_OUT])

    def vote(self, img, box_xywhn):
        return _teacher_vote(self.model, img, box_xywhn, self.conf)


def _teacher_vote(model, img, box_xywhn, conf: float) -> tuple[str | None, dict[str, float]]:
    """Run the open-vocab teacher on the padded crop; return the winning class."""
    h, w = img.shape[:2]
    cx, cy, bw, bh = box_xywhn
    pad_w, pad_h = bw * w * 0.15 + 8, bh * h * 0.15 + 8
    x1 = int(max(0, cx * w - bw * w / 2 - pad_w))
    y1 = int(max(0, cy * h - bh * h / 2 - pad_h))
    x2 = int(min(w, cx * w + bw * w / 2 + pad_w))
    y2 = int(min(h, cy * h + bh * h / 2 + pad_h))
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None, {}
    crop = img[y1:y2, x1:x2]
    res = model.predict(crop, imgsz=320, conf=conf, verbose=False)[0]
    names = res.names
    mass: dict[str, float] = {"flammable": 0.0, "non_flammable": 0.0}
    crop_area = float((x2 - x1) * (y2 - y1))
    for (bx1, by1, bx2, by2), c, k in zip(
        res.boxes.xyxy.tolist(), res.boxes.conf.tolist(), res.boxes.cls.tolist()
    ):
        cat = PROMPTS.get(names[int(k)])
        if cat not in mass:
            continue
        # Weight by how much of the crop the teacher's box explains.
        frac = max(0.0, (bx2 - bx1) * (by2 - by1)) / crop_area
        mass[cat] += float(c) * min(1.0, 0.25 + frac)
    if max(mass.values()) <= 0.0:
        return None, mass
    return max(mass, key=mass.get), mass


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", type=Path, required=True, help="dataset_v3 root (images/, labels/)")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--teacher", default="google/siglip2-so400m-patch14-384",
                    help="Hugging Face SigLIP id, or a YOLO-World .pt")
    ap.add_argument("--conf", type=float, default=0.05, help="YOLO-World confidence floor on crops")
    ap.add_argument("--margin", type=float, default=0.10,
                    help="SigLIP: min probability gap between the two classes to decide")
    args = ap.parse_args()

    import cv2

    if args.teacher.endswith(".pt"):
        teacher = YoloWorldTeacher(args.teacher, args.conf)
    else:
        teacher = SiglipTeacher(args.teacher, args.margin)

    stats: Counter[str] = Counter()
    audit: Counter[str] = Counter()  # teacher vs the team's own flammable / non_flammable labels
    for split in ("train", "val"):
        img_dir = args.src / "images" / split
        lab_dir = args.src / "labels" / split
        out_img = args.out / "images" / split
        out_lab = args.out / "labels" / split
        out_img.mkdir(parents=True, exist_ok=True)
        out_lab.mkdir(parents=True, exist_ok=True)
        for img_path in sorted(p for p in img_dir.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".bmp")):
            rows = _read_labels(lab_dir / f"{img_path.stem}.txt")
            img = cv2.imread(str(img_path)) if rows else None
            lines = []
            for cls, cx, cy, bw, bh in rows:
                if cls in SRC_FIXED:
                    cat = SRC_FIXED[cls]
                    stats[f"kept_{cat}"] += 1
                    if img is not None:
                        guess, _ = teacher.vote(img, (cx, cy, bw, bh))
                        audit[f"{cat}->{guess or 'undecided'}"] += 1
                elif cls == SRC_CLUTTER:
                    cat, _ = teacher.vote(img, (cx, cy, bw, bh)) if img is not None else (None, {})
                    if cat is None:
                        cat = "flammable"
                        stats["clutter_undecided_default_flammable"] += 1
                    else:
                        stats[f"clutter_to_{cat}"] += 1
                else:
                    stats["dropped_unknown_class"] += 1
                    continue
                lines.append(f"{CLASS_OUT[cat]} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
            shutil.copy2(img_path, out_img / img_path.name)
            (out_lab / f"{img_path.stem}.txt").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
            stats[f"images_{split}"] += 1

    (args.out / "dataset.yaml").write_text(
        f"path: {args.out.resolve().as_posix()}\ntrain: images/train\nval: images/val\n"
        "names:\n  0: flammable\n  1: non_flammable\n",
        encoding="utf-8",
    )
    decided = sum(v for k, v in audit.items() if not k.endswith("undecided"))
    correct = sum(v for k, v in audit.items() if k.split("->")[0] == k.split("->")[1])
    report = {
        "teacher": args.teacher,
        "counts": dict(stats),
        "teacher_vs_human_labels": dict(audit),
        "teacher_accuracy_on_human_labels": round(correct / decided, 4) if decided else None,
        "teacher_decided_fraction": round(decided / max(1, sum(audit.values())), 4),
    }
    (args.out / "distill_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
