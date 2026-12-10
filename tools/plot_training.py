"""Plot training curves of one or more Ultralytics runs on one figure.

    python tools/plot_training.py --run gen1=runs/distill_x_11n/results.csv \\
        --run gen2=runs/gen2_11s/results.csv --out training_record/curves.png
"""
from __future__ import annotations

import argparse
import csv
from pathlib import Path


def _load(path: Path) -> dict[str, list[float]]:
    with open(path, newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    cols: dict[str, list[float]] = {}
    for row in rows:
        for k, v in row.items():
            try:
                cols.setdefault(k.strip(), []).append(float(v))
            except (TypeError, ValueError):
                pass
    return cols


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", action="append", required=True, help="name=results.csv")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    panels = [
        ("metrics/mAP50(B)", "Validation mAP50"),
        ("metrics/mAP50-95(B)", "Validation mAP50-95"),
        ("train/box_loss", "Train box loss"),
        ("train/cls_loss", "Train class loss"),
    ]
    fig, axes = plt.subplots(2, 2, figsize=(11, 7.5), dpi=130)
    for spec in args.run:
        name, _, path = spec.partition("=")
        cols = _load(Path(path))
        epochs = cols.get("epoch", [])
        for ax, (key, title) in zip(axes.flat, panels):
            if key in cols:
                ax.plot(epochs, cols[key], label=name, linewidth=1.8)
                ax.set_title(title, fontsize=11)
    for ax in axes.flat:
        ax.set_xlabel("epoch")
        ax.grid(alpha=0.3)
        ax.legend(frameon=False)
    fig.suptitle("Flammable / non-flammable detector - training curves", fontsize=13)
    fig.tight_layout()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.out)
    print("saved", args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
