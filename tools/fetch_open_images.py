"""Fetch a 2-class (flammable / non_flammable) subset of Open Images V7.

Open Images (Google) images are CC BY 2.0 and the boxes are human-drawn. Only
classes whose material is clear are taken; ambiguous ones (shelf, stool, bin,
cart, barrel) are left out rather than guessed.

Writes ``<out>/images/*.jpg``, ``<out>/labels/*.txt`` (YOLO, 0 flammable /
1 non_flammable), ``<out>/sources.csv`` (image id, split, original URL,
licence) and ``<out>/README.txt``.

    python tools/fetch_open_images.py --out oi_subset --per-class 60
"""
from __future__ import annotations

import argparse
import csv
import io
import random
import time
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

ANN_URL = "https://storage.googleapis.com/openimages/v5/{split}-annotations-bbox.csv"
CLASSES_URL = "https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions-boxable.csv"
IMG_URL = "https://s3.amazonaws.com/open-images-dataset/{split}/{image_id}.jpg"

FLAMMABLE = [
    "Box", "Plastic bag", "Backpack", "Handbag", "Luggage and bags", "Suitcase", "Pillow",
    "Couch", "Studio couch", "Bed", "Book", "Paper towel", "Toilet paper",
    "Chest of drawers", "Bookcase", "Cupboard",
]
NON_FLAMMABLE = ["Bicycle", "Ladder", "Filing cabinet", "Refrigerator", "Washing machine", "Wheelchair"]
CLASS_OUT = {**{n: 0 for n in FLAMMABLE}, **{n: 1 for n in NON_FLAMMABLE}}


def _get(url: str, timeout: float = 120.0) -> bytes:
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return r.read()
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))
    raise RuntimeError("unreachable")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--splits", nargs="+", default=["validation", "test"])
    ap.add_argument("--per-class", type=int, default=60, help="max images picked per class")
    ap.add_argument("--min-area", type=float, default=0.02, help="min box area (fraction of image)")
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    (args.out / "images").mkdir(parents=True, exist_ok=True)
    (args.out / "labels").mkdir(parents=True, exist_ok=True)

    mid_to_name = {}
    for row in csv.reader(io.StringIO(_get(CLASSES_URL).decode("utf-8"))):
        if len(row) >= 2 and row[1] in CLASS_OUT:
            mid_to_name[row[0]] = row[1]
    print("classes found:", len(mid_to_name), "of", len(CLASS_OUT), flush=True)

    boxes: dict[tuple[str, str], list[tuple[int, float, float, float, float]]] = defaultdict(list)
    big_by_class: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for split in args.splits:
        print("downloading", split, "annotations...", flush=True)
        text = _get(ANN_URL.format(split=split), timeout=600).decode("utf-8")
        for row in csv.DictReader(io.StringIO(text)):
            name = mid_to_name.get(row["LabelName"])
            if name is None or row.get("IsDepiction") == "1":
                continue
            x1, x2, y1, y2 = (float(row[k]) for k in ("XMin", "XMax", "YMin", "YMax"))
            key = (split, row["ImageID"])
            boxes[key].append((CLASS_OUT[name], x1, y1, x2, y2))
            if (x2 - x1) * (y2 - y1) >= args.min_area:
                big_by_class[name].append(key)
        del text

    rng = random.Random(args.seed)
    picked: dict[tuple[str, str], str] = {}
    for name in FLAMMABLE + NON_FLAMMABLE:
        cands = sorted(set(big_by_class.get(name, [])))
        rng.shuffle(cands)
        for key in cands[: args.per_class]:
            picked.setdefault(key, name)
    print("images picked:", len(picked), flush=True)

    stats: Counter[str] = Counter()
    with open(args.out / "sources.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["file", "open_images_id", "split", "picked_for_class", "url", "license"])
        for i, ((split, image_id), name) in enumerate(sorted(picked.items())):
            url = IMG_URL.format(split=split, image_id=image_id)
            dst = args.out / "images" / f"oi_{image_id}.jpg"
            if not dst.exists():
                try:
                    dst.write_bytes(_get(url, timeout=60))
                except Exception as exc:
                    stats["download_failed"] += 1
                    print("skip", image_id, exc, flush=True)
                    continue
            lines = []
            for cls, x1, y1, x2, y2 in boxes[(split, image_id)]:
                lines.append(f"{cls} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}")
                stats["boxes_flammable" if cls == 0 else "boxes_non_flammable"] += 1
            (args.out / "labels" / f"oi_{image_id}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
            w.writerow([dst.name, image_id, split, name, url, "CC BY 2.0 (Open Images V7)"])
            stats["images"] += 1
            if i % 50 == 0:
                print(f"{i}/{len(picked)} images", flush=True)

    (args.out / "README.txt").write_text(
        "Open Images V7 subset (https://storage.googleapis.com/openimages/web/index.html)\n"
        "Images: CC BY 2.0 (see sources.csv for each image's id and URL). Boxes: human-annotated by Google.\n"
        "Classes mapped to the patrol's two classes: 0 flammable / 1 non_flammable\n"
        f"flammable: {', '.join(FLAMMABLE)}\nnon_flammable: {', '.join(NON_FLAMMABLE)}\n"
        f"counts: {dict(stats)}\n",
        encoding="utf-8",
    )
    print("done", dict(stats), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
