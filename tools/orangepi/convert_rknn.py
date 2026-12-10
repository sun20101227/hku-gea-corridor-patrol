"""Convert a fixed-size YOLO ONNX export to RKNN for the Orange Pi 5 Plus (RK3588).

Runs on x86-64 Linux (Colab works): ``pip install rknn-toolkit2``.

    python convert_rknn.py --onnx monster_fireguard_g3_416.onnx --calib calib_dir/ --out g3_416.rknn
    python convert_rknn.py --onnx yolo_world_x_416.onnx --fp16 --out yolo_world_x_416_fp16.rknn

INT8 needs calibration photos (the team's own, 50-100 are enough). Use --fp16
for open-vocabulary models: their low zero-shot scores do not survive INT8
(the ONNX Runtime INT8 build of YOLO-World-X returned no boxes at all).
The .rknn takes uint8 RGB NHWC; /255 normalisation is folded into the model.
"""
from __future__ import annotations

import argparse
import random
import tempfile
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--onnx", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--calib", type=Path, default=None, help="folder of calibration photos (INT8)")
    ap.add_argument("--calib-count", type=int, default=80)
    ap.add_argument("--fp16", action="store_true", help="no quantisation")
    args = ap.parse_args()
    if not args.fp16 and args.calib is None:
        ap.error("INT8 needs --calib (or pass --fp16)")

    from rknn.api import RKNN  # type: ignore

    rknn = RKNN(verbose=False)
    rknn.config(mean_values=[[0, 0, 0]], std_values=[[255, 255, 255]], target_platform="rk3588",
                quantized_algorithm="normal", optimization_level=3)
    if rknn.load_onnx(model=str(args.onnx)) != 0:
        raise SystemExit("load_onnx failed")
    dataset = None
    if not args.fp16:
        photos = sorted(p for p in args.calib.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"})
        random.Random(0).shuffle(photos)
        tmp = Path(tempfile.mkdtemp()) / "calib.txt"
        tmp.write_text("\n".join(str(p.resolve()) for p in photos[: args.calib_count]) + "\n", encoding="utf-8")
        dataset = str(tmp)
    if rknn.build(do_quantization=not args.fp16, dataset=dataset) != 0:
        raise SystemExit("build failed")
    if rknn.export_rknn(str(args.out)) != 0:
        raise SystemExit("export failed")
    print(f"wrote {args.out} ({args.out.stat().st_size / 1e6:.1f} MB, {'fp16' if args.fp16 else 'int8'})")
    rknn.release()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
