"""Stand-alone corridor photo analysis (upload page, independent of live patrol).

Runs the patrol detector on one uploaded photo, full frame, and scores every
item with the unchanged §5.3 formula::

    hazard_score = flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0

A single photo is one observation, so ``round_coeff`` is always 1.0 (round 1):
the "rounds >= 2 and score > 6.0" audible-alert rule cannot apply to a photo and
is reported as ``high_score`` only. Exit obstruction uses the same thresholds as
patrol (``>= 15 %`` of the frame at an exit/stairwell, ``>= 30 %`` elsewhere),
minus the two-revisit requirement that a single photo cannot satisfy.

People are detected only to be excluded (they are not corridor clutter).
All boxes are normalized ``0..1``.
"""

from __future__ import annotations

import base64
import time
from typing import Any

import cv2
import numpy as np

from .baseline_diff import AnalysisResult, Detection, QualityReport
from .hazard_scoring import (
    FLAMMABLE_COEFF,
    compute_hazard_score,
    compute_polygon_overlap_pct,
    obstruction_threshold_pct,
)

# Longest side the photo is reduced to before inference / annotation.
MAX_SIDE_PX = 1280
MAX_UPLOAD_BYTES = 15 * 1024 * 1024
HIGH_SCORE_THRESHOLD = 6.0
FULL_FRAME_POLYGON: list[tuple[float, float]] = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
SCORED_CATEGORIES = ("flammable", "non_flammable", "unknown")
LOCATION_PRESETS: dict[str, float] = {"exit": 3.0, "stairwell": 3.0, "corridor": 1.0}


class PhotoAnalysisError(ValueError):
    """Bad upload (not an image, too large, unreadable)."""


def decode_image(data: bytes) -> np.ndarray:
    if not data:
        raise PhotoAnalysisError("empty upload")
    if len(data) > MAX_UPLOAD_BYTES:
        raise PhotoAnalysisError(f"image larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB")
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise PhotoAnalysisError("not a readable image (JPEG / PNG / WebP / BMP)")
    h, w = img.shape[:2]
    scale = MAX_SIDE_PX / float(max(h, w))
    if scale < 1.0:
        img = cv2.resize(img, (int(round(w * scale)), int(round(h * scale))), interpolation=cv2.INTER_AREA)
    return img


def analyze_photo(
    image_bgr: np.ndarray,
    detector: Any,
    *,
    location_coeff: float = 3.0,
    conf: float = 0.35,
    obstruction_base_pct: float = 15.0,
    jpeg_quality: int = 85,
) -> dict[str, Any]:
    """Detect, score and annotate one photo. Returns a JSON-ready dict."""
    loc = max(0.0, min(10.0, float(location_coeff)))
    h, w = image_bgr.shape[:2]
    t0 = time.perf_counter()
    detections: list[Detection] = list(detector.detect(image_bgr, conf=conf))
    infer_ms = (time.perf_counter() - t0) * 1000.0

    obstruction_pct = obstruction_threshold_pct(loc, obstruction_base_pct)
    items: list[dict[str, Any]] = []
    for det in detections:
        if det.category not in SCORED_CATEGORIES:
            continue  # people etc. are not corridor clutter
        occ = compute_polygon_overlap_pct(det.bbox, FULL_FRAME_POLYGON)
        score = compute_hazard_score(det.category, occ, loc, rounds=1)
        items.append(
            {
                "label": det.label,
                "category": det.category,
                "confidence": round(float(det.confidence), 4),
                "bbox": [round(float(v), 4) for v in det.bbox],
                "occupancy_pct": round(occ, 2),
                "flammable_coeff": FLAMMABLE_COEFF.get(det.category, 1.0),
                "location_coeff": loc,
                "round_coeff": 1.0,
                "hazard_score": score,
                "high_score": score > HIGH_SCORE_THRESHOLD,
                "obstruction": occ >= obstruction_pct,
                "needs_human": det.category == "unknown",
            }
        )
    items.sort(key=lambda it: it["hazard_score"], reverse=True)

    counts = {cat: sum(1 for it in items if it["category"] == cat) for cat in SCORED_CATEGORIES}
    max_score = items[0]["hazard_score"] if items else 0.0
    total_occ = _union_occupancy_pct([it["bbox"] for it in items])
    summary = {
        "item_count": len(items),
        "counts": counts,
        "max_hazard_score": max_score,
        "total_hazard_score": round(sum(it["hazard_score"] for it in items), 2),
        "occupied_pct": round(total_occ, 2),
        "high_score": any(it["high_score"] for it in items),
        "obstruction": any(it["obstruction"] for it in items),
        "needs_human": any(it["needs_human"] for it in items),
        "obstruction_threshold_pct": obstruction_pct,
        "level": _risk_level(max_score, any(it["obstruction"] for it in items)),
        "danger": photo_level(max_score, any(it["obstruction"] for it in items)),
    }

    annotated = _annotate(image_bgr, detections)
    ok, enc = cv2.imencode(".jpg", annotated, [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)])
    return {
        "ok": True,
        "width": w,
        "height": h,
        "location_coeff": loc,
        "summary": summary,
        "items": items,
        "people_excluded": sum(1 for d in detections if d.category == "person"),
        "infer_ms": round(infer_ms, 1),
        "is_simulated": bool(getattr(detector, "is_simulated", False)),
        "formula": "hazard_score = flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10",
        "annotated_jpeg_base64": base64.b64encode(enc.tobytes()).decode("ascii") if ok else None,
    }


from .danger_level import photo_level  # noqa: E402


def _risk_level(max_score: float, obstruction: bool) -> str:
    if obstruction or max_score > HIGH_SCORE_THRESHOLD:
        return "high"
    if max_score > 2.0:
        return "medium"
    if max_score > 0.0:
        return "low"
    return "clear"


def _union_occupancy_pct(boxes: list[list[float]], grid: int = 200) -> float:
    """% of the photo covered by at least one item (overlapping boxes counted once)."""
    if not boxes:
        return 0.0
    mask = np.zeros((grid, grid), dtype=bool)
    for x1, y1, x2, y2 in boxes:
        mask[int(y1 * grid):int(np.ceil(y2 * grid)), int(x1 * grid):int(np.ceil(x2 * grid))] = True
    return float(mask.mean() * 100.0)


def _annotate(image_bgr: np.ndarray, detections: list[Detection]) -> np.ndarray:
    try:
        from .yolo_detector import render_overlay

        quality = QualityReport(True, 0.0, 0.0, True, 1.0, None)
        result = AnalysisResult("CHECKING", "NONE", "", 0.0, quality, detections, None, None, 0.0)
        return render_overlay(image_bgr, result, (0.0, 0.0, 1.0, 1.0), mode="hud", show_banner=False)
    except Exception:
        return image_bgr
