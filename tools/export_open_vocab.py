#!/usr/bin/env python3
"""Export an open-vocabulary YOLO-World detector as a two-class patrol model.

The trained ``blockage.onnx`` cannot tell flammable from non-flammable (its
dataset had 1386 "clutter" images and 22 "flammable" ones). YOLO-World detects
whatever its text prompts describe, so this script fixes a prompt list, maps
each prompt to ``flammable`` / ``non_flammable`` / ``person``, and exports an
ONNX the Pi runs with onnxruntime like any other YOLO export.

Class names written into the ONNX are ``"<category>|<prompt>"`` (for example
``"flammable|cardboard box"``); ``backend/vision/taxonomy.py`` maps the part
before ``|`` explicitly and shows the prompt as the label.

Needs a PC with ``ultralytics`` (and its CLIP dependency); not the Pi.

    python tools/export_open_vocab.py --weights yolov8s-worldv2.pt --imgsz 320 --out models/open_vocab.onnx
    python tools/export_open_vocab.py ... --eval-dir photos/     # also save annotated previews
    python tools/export_open_vocab.py ... --int8-calib photos/   # + models/open_vocab_int8.onnx for the Pi

Measured 2026-12-10 on a Pi 5 (onnxruntime, 2 threads): float 253 ms, INT8 130 ms
per 320px frame; blockage.onnx (no flammable/non-flammable split) 81 ms.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

# Prompt -> patrol category. Edit this list to tune what the model looks for.
# Rule of thumb: paper / cloth / wood / plastic / foam / rubber / batteries burn;
# metal / glass / ceramic / stone do not. People are only used for masking.
PROMPTS: dict[str, str] = {
    "cardboard box": "flammable",
    "paper bag": "flammable",
    "stack of paper": "flammable",
    "newspaper": "flammable",
    "plastic bag": "flammable",
    "garbage bag": "flammable",
    "plastic bottle": "flammable",
    "plastic box": "flammable",
    "plastic bucket": "flammable",
    "backpack": "flammable",
    "handbag": "flammable",
    "suitcase": "flammable",
    "clothes": "flammable",
    "blanket": "flammable",
    "pillow": "flammable",
    "mattress": "flammable",
    "sofa": "flammable",
    "wooden chair": "flammable",
    "wooden table": "flammable",
    "wooden cabinet": "flammable",
    "wooden board": "flammable",
    "foam board": "flammable",
    "shoes": "flammable",
    "stroller": "flammable",
    "electric scooter": "flammable",
    "gas cylinder": "flammable",  # LPG: a fire hazard even though the shell is metal
    # v2 (2026-12-11): red plastic buckets scored as "metal bucket" on a real stairwell
    # photo; specific plastic words fix that, "metal bucket" itself is dropped.
    "red plastic bucket": "flammable",
    "plastic basin": "flammable",
    "plastic crate": "flammable",
    "plastic storage box": "flammable",
    "foam box": "flammable",
    "woven sack": "flammable",
    "toy": "flammable",
    "broom": "flammable",
    "pile of cardboard boxes": "flammable",
    "vegetables": "non_flammable",
    "potted plant": "non_flammable",
    "metal trash can": "non_flammable",
    "metal chair": "non_flammable",
    "metal cabinet": "non_flammable",
    "metal shelf": "non_flammable",
    "bicycle": "non_flammable",
    "ladder": "non_flammable",
    "glass bottle": "non_flammable",
    "person": "person",
}


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--weights", default="yolov8s-worldv2.pt", help="YOLO-World .pt (downloaded by ultralytics if missing)")
    ap.add_argument("--imgsz", type=int, default=320, help="fixed input size (Pi 5: 320 keeps ~10 FPS)")
    ap.add_argument("--out", type=Path, default=Path("models/open_vocab.onnx"))
    ap.add_argument("--eval-dir", type=Path, default=None, help="optional folder of photos to preview with the prompts")
    ap.add_argument(
        "--conf", type=float, default=0.18,
        help="zero-shot scores are low (0.15-0.45 on real corridor photos); written into the "
             "ONNX as patrol_conf, which the backend uses instead of the 2-class model slider",
    )
    ap.add_argument(
        "--int8-calib", type=Path, default=None,
        help="folder of real corridor photos: also write <out>_int8.onnx (static INT8, ~2x faster on Pi 5)",
    )
    args = ap.parse_args()

    from ultralytics import YOLOWorld  # type: ignore

    prompts = list(PROMPTS)
    model = YOLOWorld(args.weights)
    model.set_classes(prompts)

    if args.eval_dir is not None:
        preview = args.out.parent / "open_vocab_preview"
        preview.mkdir(parents=True, exist_ok=True)
        for img in sorted(p for p in args.eval_dir.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"}):
            res = model.predict(str(img), imgsz=args.imgsz, conf=args.conf, verbose=False)[0]
            found = [
                f"{PROMPTS[prompts[int(c)]]}:{prompts[int(c)]}:{float(s):.2f}"
                for c, s in zip(res.boxes.cls.tolist(), res.boxes.conf.tolist())
            ]
            print(f"{img.name}: {found}")
            res.save(filename=str(preview / img.name))

    # opset 17: per-channel INT8 (DequantizeLinear axis) needs opset >= 13.
    exported = Path(model.export(format="onnx", imgsz=args.imgsz, simplify=True, opset=17))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(exported, args.out)

    import onnx  # type: ignore

    proto = onnx.load(str(args.out))
    names = {i: f"{PROMPTS[p]}|{p}" for i, p in enumerate(prompts)}
    for prop in proto.metadata_props:
        if prop.key == "names":
            prop.value = repr(names)
    conf_prop = proto.metadata_props.add()
    conf_prop.key, conf_prop.value = "patrol_conf", f"{args.conf:.3f}"
    onnx.save(proto, str(args.out))
    args.out.with_suffix(".classes.json").write_text(json.dumps(names, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {args.out} ({args.out.stat().st_size / 1e6:.1f} MB), {len(prompts)} prompts")

    if args.int8_calib is not None:
        int8 = args.out.with_name(args.out.stem + "_int8.onnx")
        quantize_int8(args.out, int8, args.int8_calib, args.imgsz)
        print(f"wrote {int8} ({int8.stat().st_size / 1e6:.1f} MB)")
    return 0


def _letterbox_blob(img, size: int):
    import cv2  # type: ignore
    import numpy as np

    h, w = img.shape[:2]
    s = size / max(h, w)
    nw, nh = int(w * s), int(h * s)
    canvas = np.full((size, size, 3), 114, np.uint8)
    py, px = (size - nh) // 2, (size - nw) // 2
    canvas[py:py + nh, px:px + nw] = cv2.resize(img, (nw, nh))
    return canvas[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0


def quantize_int8(src: Path, dst: Path, calib_dir: Path, imgsz: int) -> None:
    """Static INT8 (QDQ) on the conv layers only: ~2x faster on a Pi 5 (253 -> 130 ms).

    Attention MatMuls and the last 40 nodes (box decode + text-similarity head)
    stay float: low zero-shot scores are the first thing quantisation noise kills.
    Calibrate with real corridor photos (flips / crops / exposure variants are added).
    """
    import cv2  # type: ignore
    import numpy as np
    import onnx  # type: ignore
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
    from onnxruntime.quantization.shape_inference import quant_pre_process

    samples = []
    for f in sorted(p for p in calib_dir.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"}):
        img = cv2.imread(str(f))
        if img is None:
            continue
        h, w = img.shape[:2]
        for v in (img, img[:, ::-1], img[: h * 3 // 4], img[h // 4:], img[:, : w * 3 // 4], img[:, w // 4:],
                  cv2.convertScaleAbs(img, alpha=0.6), cv2.convertScaleAbs(img, alpha=1.3, beta=10)):
            samples.append(_letterbox_blob(np.ascontiguousarray(v), imgsz))
    if not samples:
        raise SystemExit(f"no calibration images in {calib_dir}")

    class _Reader(CalibrationDataReader):
        def __init__(self) -> None:
            self._it = iter(samples)

        def get_next(self):  # type: ignore[override]
            x = next(self._it, None)
            return None if x is None else {"images": x}

    pre = dst.with_name(dst.stem + "_pre.onnx")
    quant_pre_process(str(src), str(pre), skip_symbolic_shape=True)
    tail = [n.name for n in onnx.load(str(pre)).graph.node][-40:]
    quantize_static(
        str(pre), str(dst), _Reader(),
        quant_format=QuantFormat.QDQ, per_channel=True,
        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8,
        nodes_to_exclude=tail, op_types_to_quantize=["Conv"],
    )
    pre.unlink(missing_ok=True)
    model = onnx.load(str(dst))
    del model.metadata_props[:]
    for prop in onnx.load(str(src)).metadata_props:
        model.metadata_props.add().CopyFrom(prop)
    onnx.save(model, str(dst))


if __name__ == "__main__":
    raise SystemExit(main())
