"""Add public online datasets to a 2-class training set (train split only).

The validation split is left untouched (the team's own photos), so every
generation is scored on the same images. Each source is mapped to the patrol's
two classes (0 flammable / 1 non_flammable) by an explicit table; classes that
are not clutter (door, person) are dropped, and an image containing a class of
unclear material (e.g. chair) is skipped entirely rather than left with an
unlabelled object in it. Unlabelled images are never used as "empty"
backgrounds: nobody checked them.

    python tools/merge_external.py --base gen2_base --out gen2 \\
        --source passage=ext/passage --source openimages=ext/openimages
"""
from __future__ import annotations

import argparse
import json
import shutil
from collections import Counter
from pathlib import Path

IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp")

# source name -> {source class id: 0 flammable | 1 non_flammable | "drop" | "skip_image"}
MAPPINGS: dict[str, dict[int, int | str]] = {
    # Roboflow "Passage block detection" (CC BY 4.0): Box Cart Chair Door Ladder Person
    "passage": {0: 0, 1: 1, 2: "skip_image", 3: "drop", 4: 1, 5: "drop"},
    # tools/fetch_open_images.py output is already 0/1
    "openimages": {0: 0, 1: 1},
    # Roboflow "inspection-robot" v21: piles in front of facilities are clutter whose
    # material nobody labelled -> classified by our generation-1 model ("classify");
    # facility states (exit off, door open) are not clutter -> dropped.
    "inspection": {0: "classify", 1: "drop", 2: "classify", 3: "drop", 4: "drop", 5: "classify", 6: "classify"},
}

LICENSES = {
    "passage": "CC BY 4.0 - Roboflow Universe, gloves-qtk7n/passage-block-detection v1",
    "openimages": "CC BY 2.0 - Google Open Images V7 (per-image ids in sources.csv)",
    "inspection": "Roboflow Universe workspace-028eb/inspection-robot-m6lie v21 - export says CC BY 4.0, project page "
    "says BY-NC-SA 4.0: treat as non-commercial, share-alike",
}


class Gen1Classifier:
    """Material of a human-drawn pile box, from our generation-1 model.

    Area-weighted vote of the confident (>= conf) detections whose centre lies
    inside the box; None when there is none (the image is then skipped)."""

    def __init__(self, weights: str, conf: float) -> None:
        from ultralytics import YOLO

        self.model = YOLO(weights)
        self.conf = conf
        self._cache: dict[Path, list[tuple[int, float, tuple[float, float, float, float]]]] = {}

    def _preds(self, img: Path):
        if img not in self._cache:
            r = self.model.predict(str(img), imgsz=640, conf=self.conf, verbose=False)[0]
            self._cache = {img: [(int(c), float(s), tuple(b)) for c, s, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxyn.tolist())]}
        return self._cache[img]

    def classify(self, img: Path, xc: float, yc: float, w: float, h: float) -> int | None:
        x1, y1, x2, y2 = xc - w / 2, yc - h / 2, xc + w / 2, yc + h / 2
        votes = [0.0, 0.0]
        for cls, score, (a, b, c, d) in self._preds(img):
            cx, cy = (a + c) / 2, (b + d) / 2
            if x1 <= cx <= x2 and y1 <= cy <= y2:
                votes[cls] += score * (c - a) * (d - b)
        if votes == [0.0, 0.0]:
            return None
        return 0 if votes[0] >= votes[1] else 1


def _pairs(root: Path):
    """Yield (image, label) for a YOLO tree (Roboflow train/valid/test or flat images/labels)."""
    for img in sorted(root.rglob("*")):
        if img.suffix.lower() not in IMG_EXT or "images" not in img.parts:
            continue
        parts = list(img.parts)
        parts[len(parts) - 1 - parts[::-1].index("images")] = "labels"
        yield img, Path(*parts).with_suffix(".txt")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", type=Path, required=True, help="generation dataset to extend (images/labels train+val)")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--source", action="append", default=[], help="name=path, name must be in MAPPINGS")
    ap.add_argument("--gen1", help="generation-1 weights, for sources whose boxes need a material ('classify')")
    ap.add_argument("--gen1-conf", type=float, default=0.5)
    args = ap.parse_args()
    classifier = Gen1Classifier(args.gen1, args.gen1_conf) if args.gen1 else None

    if args.out.exists():
        shutil.rmtree(args.out)
    shutil.copytree(args.base, args.out)
    report: dict[str, dict[str, int]] = {}

    for spec in args.source:
        name, _, path = spec.partition("=")
        mapping = MAPPINGS[name]
        stats: Counter[str] = Counter()
        dst_img = args.out / "images" / "train"
        dst_lbl = args.out / "labels" / "train"
        for img, lbl in _pairs(Path(path)):
            rows = [ln.split() for ln in (lbl.read_text(encoding="utf-8").splitlines() if lbl.exists() else []) if ln.strip()]
            if not rows:
                stats["skipped_unlabelled"] += 1
                continue
            out_rows: list[str] = []
            skip = None
            for r in rows:
                if len(r) != 5:
                    stats["skipped_polygon_rows"] += 1
                    continue
                m = mapping.get(int(r[0]), "drop")
                if m == "skip_image":
                    skip = "skipped_unclear_class"
                    break
                if m == "classify":
                    if classifier is None:
                        raise SystemExit(f"source {name} needs --gen1")
                    m = classifier.classify(img, *map(float, r[1:5]))
                    if m is None:
                        skip = "skipped_gen1_unsure"
                        break
                    stats["boxes_material_from_gen1"] += 1
                if m == "drop":
                    stats["boxes_dropped"] += 1
                    continue
                out_rows.append(" ".join([str(m)] + r[1:]))
                stats["boxes_flammable" if m == 0 else "boxes_non_flammable"] += 1
            if skip:
                stats[skip] += 1
                continue
            if not out_rows:
                stats["skipped_no_clutter"] += 1
                continue
            stem = f"{name}_{img.stem}"[:150]
            shutil.copy2(img, dst_img / f"{stem}{img.suffix.lower()}")
            (dst_lbl / f"{stem}.txt").write_text("\n".join(out_rows) + "\n", encoding="utf-8")
            stats["images_added"] += 1
        report[name] = dict(stats)
        print(name, dict(stats), flush=True)

    (args.out / "dataset.yaml").write_text(
        f"path: {args.out.resolve().as_posix()}\ntrain: images/train\nval: images/val\nnames:\n  0: flammable\n  1: non_flammable\n",
        encoding="utf-8",
    )
    base_report = args.base / "relabel_report.json"
    merged = {
        "base": json.loads(base_report.read_text(encoding="utf-8")) if base_report.exists() else str(args.base),
        "external_train_only": report,
        "licenses": {k: LICENSES[k] for k in report},
        "val": "unchanged: the team's own photos",
    }
    (args.out / "merge_report.json").write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
