"""Export a trained 2-class student (.pt) to ONNX + INT8 ONNX for the Pi 5.

The INT8 step reuses ``export_open_vocab.quantize_int8`` (static QDQ on Conv
layers, detection head kept float), calibrated on the team's own validation
photos. Class names (flammable / non_flammable) travel in the ONNX metadata, so
the backend maps them without any prompt table.

    python tools/export_student.py --weights runs/gen2_11s/weights/best.pt \\
        --name monster_fireguard_g2 --imgsz 416 --calib dataset_v3/images/val --out models_out
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_open_vocab import quantize_int8  # noqa: E402


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--weights", type=Path, required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--imgsz", type=int, default=416)
    ap.add_argument("--calib", type=Path, required=True, help="folder of the team's own photos")
    ap.add_argument("--calib-count", type=int, default=60)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    from ultralytics import YOLO

    args.out.mkdir(parents=True, exist_ok=True)
    model = YOLO(str(args.weights))
    exported = Path(model.export(format="onnx", imgsz=args.imgsz, opset=17, simplify=True, dynamic=False))
    fp32 = args.out / f"{args.name}_{args.imgsz}.onnx"
    shutil.copy2(exported, fp32)

    imgs = sorted(p for p in args.calib.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    random.Random(0).shuffle(imgs)
    with tempfile.TemporaryDirectory() as tmp:
        import cv2  # type: ignore

        for p in imgs[: args.calib_count]:
            # Calibration runs at imgsz (~416): decode big photos at 1/4 size to save memory.
            im = cv2.imread(str(p), cv2.IMREAD_REDUCED_COLOR_4 if p.stat().st_size > 1_500_000 else cv2.IMREAD_COLOR)
            if im is not None:
                cv2.imwrite(str(Path(tmp) / f"{p.stem}.jpg"), im)
        int8 = args.out / f"{args.name}_{args.imgsz}_int8.onnx"
        quantize_int8(fp32, int8, Path(tmp), args.imgsz)

    card = {
        "name": args.name,
        "classes": dict(model.names),
        "imgsz": args.imgsz,
        "source_weights": str(args.weights),
        "files": {f.name: {"bytes": f.stat().st_size, "sha256": _sha256(f)} for f in (fp32, int8)},
    }
    (args.out / f"{args.name}_{args.imgsz}.json").write_text(json.dumps(card, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(card, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
