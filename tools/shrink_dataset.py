"""Shrink a YOLO dataset's images in place so the long side is <= --max-side.

Training runs at imgsz 640, so pixels above ~800 are thrown away by the loader
anyway, but decoding a 4000 px photo still costs ~50 ms per image per epoch.
Labels are normalized, so they stay valid. Runs on all CPU cores.

    python tools/shrink_dataset.py gen2 --max-side 800
"""
from __future__ import annotations

import argparse
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

IMG_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp")


def _shrink(args: tuple[str, int]) -> str:
    import cv2

    cv2.setNumThreads(1)
    path, max_side = args
    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        return "unreadable"
    h, w = img.shape[:2]
    scale = max_side / max(h, w)
    out = Path(path)
    if scale >= 1.0 and out.suffix.lower() == ".jpg":
        return "kept"
    if scale < 1.0:
        img = cv2.resize(img, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
    jpg = out.with_suffix(".jpg")
    cv2.imwrite(str(jpg), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
    if jpg != out:
        out.unlink()
    return "resized" if scale < 1.0 else "converted"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", type=Path)
    ap.add_argument("--max-side", type=int, default=800)
    args = ap.parse_args()
    files = [str(p) for p in (args.root / "images").rglob("*") if p.suffix.lower() in IMG_EXT]
    counts: dict[str, int] = {}
    # Few single-threaded workers: one per core plus OpenBLAS threads ran a laptop out of memory.
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    with ProcessPoolExecutor(max_workers=min(4, max(1, (os.cpu_count() or 2) - 1))) as pool:
        for res in pool.map(_shrink, [(f, args.max_side) for f in files], chunksize=32):
            counts[res] = counts.get(res, 0) + 1
    print(len(files), "images:", counts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
