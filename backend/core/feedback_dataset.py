"""Human review -> training data (the "learn" step of the patrol loop).

Every time an operator reviews a cleanup item (核实 / 误报 / 新设施) or saves a
corrected photo analysis, the frame and its corrected boxes are written here in
YOLO format, ready to be merged into the next training run:

    data/training_feedback/
        images/<id>.jpg
        labels/<id>.txt        class cx cy w h  (0 flammable, 1 non_flammable)
        manifest.jsonl         one line per sample: source, action, item, model...
        dataset.yaml

Boxes are normalised 0..1 (x1, y1, x2, y2) on the way in, as everywhere else in
the API. A box marked wrong is left out of the labels (a hard negative); the
other boxes the model saw in that frame stay, so they are not taught as
background.
"""

from __future__ import annotations

import io
import json
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Iterable, Sequence

import cv2
import numpy as np

CLASSES = ("flammable", "non_flammable")
_CLASS_ID = {name: i for i, name in enumerate(CLASSES)}


def _iou(a: Sequence[float], b: Sequence[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


class FeedbackDataset:
    def __init__(self, data_dir: str | Path) -> None:
        self.root = Path(data_dir) / "training_feedback"
        self.images = self.root / "images"
        self.labels = self.root / "labels"
        self.manifest = self.root / "manifest.jsonl"
        self._lock = threading.Lock()
        self.images.mkdir(parents=True, exist_ok=True)
        self.labels.mkdir(parents=True, exist_ok=True)
        yaml = self.root / "dataset.yaml"
        if not yaml.exists():
            yaml.write_text(
                "# Operator-reviewed samples (merge into the next training run)\n"
                "path: .\ntrain: images\nval: images\nnames:\n  0: flammable\n  1: non_flammable\n",
                encoding="utf-8",
            )

    # ------------------------------------------------------------------ #
    def add(
        self,
        frame_bgr: np.ndarray,
        boxes: Iterable[tuple[str, Sequence[float]]],
        *,
        source: str,
        action: str,
        meta: dict[str, Any] | None = None,
    ) -> str | None:
        """Store one frame with its corrected boxes; returns the sample id."""
        if frame_bgr is None or getattr(frame_bgr, "size", 0) == 0:
            return None
        rows = []
        for category, bbox in boxes:
            cid = _CLASS_ID.get(str(category))
            if cid is None or len(bbox) != 4:
                continue
            x1, y1, x2, y2 = (min(1.0, max(0.0, float(v))) for v in bbox)
            if x2 - x1 < 0.005 or y2 - y1 < 0.005:
                continue
            rows.append(f"{cid} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {x2 - x1:.6f} {y2 - y1:.6f}")
        sid = f"{time.strftime('%Y%m%d_%H%M%S')}_{source}_{action}_{int(time.time() * 1000) % 100000:05d}"
        ok, enc = cv2.imencode(".jpg", frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        if not ok:
            return None
        with self._lock:
            (self.images / f"{sid}.jpg").write_bytes(enc.tobytes())
            (self.labels / f"{sid}.txt").write_text("\n".join(rows) + ("\n" if rows else ""), encoding="utf-8")
            entry = {"id": sid, "at": time.time(), "source": source, "action": action, "boxes": len(rows)}
            entry.update(meta or {})
            with self.manifest.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return sid

    def add_review(
        self,
        frame_bgr: np.ndarray | None,
        action: str,
        target: tuple[str, Sequence[float]] | None,
        others: Iterable[tuple[str, Sequence[float]]],
        meta: dict[str, Any] | None = None,
    ) -> str | None:
        """A cleanup-item review. confirm -> the item is a positive; wrong / facility -> left out."""
        if frame_bgr is None:
            return None
        boxes: list[tuple[str, Sequence[float]]] = []
        for cat, bb in others:
            if target is not None and _iou(bb, target[1]) > 0.5:
                continue  # the reviewed box itself: decided below
            boxes.append((cat, bb))
        if action == "confirm_correct" and target is not None:
            boxes.append(target)
        return self.add(frame_bgr, boxes, source="patrol", action=action, meta=meta)

    # ------------------------------------------------------------------ #
    def stats(self) -> dict[str, Any]:
        counts: dict[str, int] = {}
        total = 0
        try:
            with self.manifest.open(encoding="utf-8") as fh:
                for line in fh:
                    try:
                        e = json.loads(line)
                    except ValueError:
                        continue
                    total += 1
                    counts[e.get("action", "?")] = counts.get(e.get("action", "?"), 0) + 1
        except OSError:
            pass
        return {"total": total, "by_action": counts}

    def export_zip(self) -> bytes:
        buf = io.BytesIO()
        with self._lock, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for path in sorted(self.root.rglob("*")):
                if path.is_file():
                    zf.write(path, Path("training_feedback") / path.relative_to(self.root))
        return buf.getvalue()
