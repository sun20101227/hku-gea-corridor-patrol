"""Flammable hazard scoring and cross-round IoU tracking for Corridor Patrol V3.

Implements Section 2.1(2) of ``openspec/changes/flammable-patrol-v3/proposal.md``
and Section 5.3 / 5.4 of the ``monster maker`` master plan:
  - Strict 2-class coefficients: ``flammable`` (2.0), ``non_flammable`` (0.2),
    plus ``unknown`` / ``认不出`` (1.0, ``needs_human=True``).
  - Exact formula:
    ``hazard_score = round(flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0, 2)``
  - Round multiplier: round 1 -> 1.0, round 2 -> 1.5, round >= 3 -> 2.0 (capped).
  - Exact analytical polygon-vs-bbox overlap area ratio (Sutherland-Hodgman).
  - Cross-round IoU >= 0.5 persistence tracker with audible alert gate
    (``rounds_present >= 2 and hazard_score > 6.0``) and uncovered baseline diff
    fallback (``> 5%`` -> ``unknown`` / ``认不出``).
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any, Sequence

import cv2
import numpy as np

from .baseline_diff import Detection, bbox_to_pixels, normalize_bbox

FLAMMABLE_COEFF: dict[str, float] = {
    "flammable": 2.0,
    "non_flammable": 0.2,
    "unknown": 1.0,
}

LOCATION_COEFF_DEFAULTS: dict[str, float] = {
    "A": 3.0,
    "B": 3.0,
    "C": 1.0,
}

_CANONICAL_LABELS: dict[str, str] = {
    "flammable": "易燃物",
    "non_flammable": "不易燃物",
    "unknown": "认不出",
}


def compute_round_coeff(rounds: int) -> float:
    """Return persistence multiplier: Round 1 -> 1.0, Round 2 -> 1.5, Round >= 3 -> 2.0."""
    r = int(rounds)
    if r <= 1:
        return 1.0
    if r == 2:
        return 1.5
    return 2.0


def compute_hazard_score(
    category: str,
    occupancy_pct: float,
    location_coeff: float,
    rounds: int,
) -> float:
    """Compute exact §5.3 Fire Hazard Score.

    Formula::
        hazard_score = flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0
    """
    cat = _normalize_v3_category(category)
    flam_c = FLAMMABLE_COEFF.get(cat, 1.0)
    round_c = compute_round_coeff(rounds)
    occ = max(0.0, min(100.0, float(occupancy_pct)))
    loc = max(0.0, float(location_coeff))
    return round(flam_c * occ * loc * round_c / 10.0, 2)


def _normalize_v3_category(raw_category: str) -> str:
    cat = str(raw_category or "").strip().lower()
    if cat in ("flammable", "ebike"):
        return "flammable"
    if cat in ("non_flammable", "non-flammable", "bicycle"):
        return "non_flammable"
    if cat == "person":
        return "person"
    return "unknown"


def _shoelace_area(poly: Sequence[tuple[float, float]]) -> float:
    n = len(poly)
    if n < 3:
        return 0.0
    acc = 0.0
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        acc += x1 * y2 - x2 * y1
    return abs(acc) * 0.5


def _clip_polygon_halfplane(
    poly: list[tuple[float, float]],
    inside_fn: Any,
    intersect_fn: Any,
) -> list[tuple[float, float]]:
    if not poly:
        return []
    out: list[tuple[float, float]] = []
    prev = poly[-1]
    prev_in = inside_fn(prev)
    for curr in poly:
        curr_in = inside_fn(curr)
        if curr_in:
            if not prev_in:
                out.append(intersect_fn(prev, curr))
            out.append(curr)
        elif prev_in:
            out.append(intersect_fn(prev, curr))
        prev, prev_in = curr, curr_in
    return out


def _coerce_polygon_norm(
    polygon_norm: Sequence[Any],
) -> list[tuple[float, float]]:
    """Accept either ``[(x, y), ...]`` polygon vertices or a flat ``[x1, y1, x2, y2]`` zone."""
    if not polygon_norm:
        return []
    first = polygon_norm[0]
    if isinstance(first, (int, float)) and len(polygon_norm) == 4:
        x1, y1, x2, y2 = (float(v) for v in polygon_norm)
        return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
    return [(float(pt[0]), float(pt[1])) for pt in polygon_norm]


def compute_polygon_overlap_pct(
    bbox_norm: tuple[float, float, float, float] | Sequence[float],
    polygon_norm: Sequence[tuple[float, float]],
) -> float:
    """Compute exact ``(area(bbox ∩ polygon) / area(polygon)) * 100`` in ``0.0..100.0``."""
    poly = _coerce_polygon_norm(polygon_norm)
    poly_area = _shoelace_area(poly)
    if poly_area <= 1e-9 or len(bbox_norm) < 4:
        return 0.0

    x1, y1, x2, y2 = normalize_bbox(bbox_norm, 1, 1)
    if x2 <= x1 or y2 <= y1:
        return 0.0

    # Sutherland-Hodgman clipping of polygon against axis-aligned bbox [x1, y1, x2, y2]
    clipped = list(poly)
    clipped = _clip_polygon_halfplane(
        clipped,
        lambda p: p[0] >= x1,
        lambda a, b: (
            x1,
            a[1] + (b[1] - a[1]) * ((x1 - a[0]) / (b[0] - a[0]))
            if abs(b[0] - a[0]) > 1e-12
            else a[1],
        ),
    )
    clipped = _clip_polygon_halfplane(
        clipped,
        lambda p: p[0] <= x2,
        lambda a, b: (
            x2,
            a[1] + (b[1] - a[1]) * ((x2 - a[0]) / (b[0] - a[0]))
            if abs(b[0] - a[0]) > 1e-12
            else a[1],
        ),
    )
    clipped = _clip_polygon_halfplane(
        clipped,
        lambda p: p[1] >= y1,
        lambda a, b: (
            a[0] + (b[0] - a[0]) * ((y1 - a[1]) / (b[1] - a[1]))
            if abs(b[1] - a[1]) > 1e-12
            else a[0],
            y1,
        ),
    )
    clipped = _clip_polygon_halfplane(
        clipped,
        lambda p: p[1] <= y2,
        lambda a, b: (
            a[0] + (b[0] - a[0]) * ((y2 - a[1]) / (b[1] - a[1]))
            if abs(b[1] - a[1]) > 1e-12
            else a[0],
            y2,
        ),
    )

    inter_area = _shoelace_area(clipped)
    pct = max(0.0, min(100.0, (inter_area / poly_area) * 100.0))
    return round(pct, 2)


def _box_iou(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter <= 0.0:
        return 0.0
    area_a = max(1e-9, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-9, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(1e-9, area_a + area_b - inter)


@dataclass
class TrackedHazard:
    """Single tracked hazard item scored for the unified building cleanup table."""

    object_id: str
    spot_id: str
    spot_name: str
    category: str  # "flammable" | "non_flammable" | "unknown"
    label: str
    confidence: float
    bbox: tuple[float, float, float, float]
    occupancy_pct: float
    flammable_coeff: float
    location_coeff: float
    rounds_present: int
    round_coeff: float
    hazard_score: float
    first_seen: str
    needs_human: bool
    sound_alert: bool
    # Evacuation-route obstruction (any class), independent of the fire-hazard score.
    obstruction: bool = False
    item: str = ""  # specific object ("paper bag") for open-vocabulary models

    def to_dict(self) -> dict[str, Any]:
        return {
            "object_id": self.object_id,
            "spot_id": self.spot_id,
            "spot_name": self.spot_name,
            "category": self.category,
            "label": self.label,
            "confidence": round(float(self.confidence), 4),
            "bbox": [round(float(v), 5) for v in self.bbox],
            "occupancy_pct": round(float(self.occupancy_pct), 2),
            "flammable_coeff": round(float(self.flammable_coeff), 2),
            "location_coeff": round(float(self.location_coeff), 2),
            "rounds_present": int(self.rounds_present),
            "round_coeff": round(float(self.round_coeff), 2),
            "hazard_score": round(float(self.hazard_score), 2),
            "first_seen": self.first_seen,
            "needs_human": bool(self.needs_human),
            "sound_alert": bool(self.sound_alert),
            "obstruction": bool(self.obstruction),
        }


class CrossRoundTracker:
    """Tracks per-spot hazard persistence across patrol rounds via IoU >= 0.5."""

    def __init__(self, low_conf_human_thresh: float = 0.45) -> None:
        self._lock = threading.RLock()
        self._active: dict[str, list[TrackedHazard]] = {}
        self._seq: int = 0
        self.low_conf_human_thresh = float(low_conf_human_thresh)
        # spot_id -> (bbox, consecutive checks) of an unconfirmed "unknown" diff blob
        self._pending_unknown: dict[str, tuple[tuple[float, float, float, float], int]] = {}

    def _next_id(self, spot_id: str) -> str:
        self._seq += 1
        return f"{spot_id}-H{self._seq:04d}"

    def update_spot(
        self,
        spot_id: str,
        spot_name: str,
        location_coeff: float,
        detections: Sequence[Detection],
        diff_mask: np.ndarray | None,
        polygon_norm: Sequence[tuple[float, float]],
        now_iso: str,
        iou_thresh: float = 0.5,
        min_occ_pct: float = 3.0,
        unknown_diff_pct: float = 5.0,
        advance_round: bool = True,
        obstruction_min_pct: float | None = None,
        unknown_min_streak: int = 1,
    ) -> list[TrackedHazard]:
        """Match current spot detections + uncovered baseline diff against prior round.

        - ``advance_round``: ``True`` when this call is a genuine new patrol round
          for the spot (gimbal left and came back after the minimum interval);
          ``False`` for repeated checks inside one visit, which keep the round count.
        - ``obstruction_min_pct``: when set, any object (any category) occupying at
          least this % of the safety polygon for >= 2 rounds is an evacuation-route
          obstruction and sounds the alert, independent of the fire-hazard score.
        - ``unknown_min_streak``: an uncovered diff blob must stay in place for this
          many consecutive checks before it becomes an "unknown" hazard (filters
          people walking through when no person model is loaded).
        """
        poly = _coerce_polygon_norm(polygon_norm)
        loc_c = float(location_coeff)

        # 1. Build candidate hazards from YOLO detections overlapping the safety polygon
        candidates: list[dict[str, Any]] = []
        covered_boxes: list[tuple[float, float, float, float]] = []

        for det in detections:
            cat = _normalize_v3_category(det.category)
            nb = normalize_bbox(det.bbox, 1, 1)
            if cat == "person":
                # Transient person is ignored as a hazard and excluded from uncovered diff
                covered_boxes.append(nb)
                continue

            occ_pct = compute_polygon_overlap_pct(nb, poly)
            if occ_pct < float(min_occ_pct):
                continue

            covered_boxes.append(nb)
            needs_human = cat == "unknown" or float(det.confidence) < self.low_conf_human_thresh
            display_label = det.label.strip() if det.label else _CANONICAL_LABELS.get(cat, "认不出")
            candidates.append(
                {
                    "category": cat,
                    "label": display_label,
                    "item": str(getattr(det, "item", "") or ""),
                    "confidence": float(det.confidence),
                    "bbox": nb,
                    "occupancy_pct": occ_pct,
                    "needs_human": needs_human,
                }
            )

        # 2. Check uncovered baseline-diff region inside polygon -> "unknown" / "认不出"
        if diff_mask is not None and diff_mask.size > 0 and len(poly) >= 3:
            h, w = diff_mask.shape[:2]
            poly_px = np.array(
                [[int(round(x * w)), int(round(y * h))] for x, y in poly],
                dtype=np.int32,
            )
            poly_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.fillPoly(poly_mask, [poly_px], 255)
            poly_area_px = int(np.count_nonzero(poly_mask))

            if poly_area_px > 0:
                uncovered = cv2.bitwise_and(diff_mask, poly_mask)
                for cb in covered_boxes:
                    bx1, by1, bx2, by2 = bbox_to_pixels(cb, w, h)
                    if bx2 > bx1 and by2 > by1:
                        uncovered[by1:by2, bx1:bx2] = 0

                uncovered_px = int(np.count_nonzero(uncovered))
                uncovered_pct = round((uncovered_px / float(poly_area_px)) * 100.0, 2)
                if uncovered_pct >= float(unknown_diff_pct):
                    ys, xs = np.nonzero(uncovered)
                    ubbox = normalize_bbox(
                        (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1),
                        w,
                        h,
                    )
                    if self._unknown_blob_confirmed(spot_id, ubbox, iou_thresh, unknown_min_streak):
                        candidates.append(
                            {
                                "category": "unknown",
                                "label": _CANONICAL_LABELS["unknown"],
                                "confidence": 0.0,
                                "bbox": ubbox,
                                "occupancy_pct": min(100.0, uncovered_pct),
                                "needs_human": True,
                            }
                        )
                else:
                    self._unknown_blob_confirmed(spot_id, None, iou_thresh, unknown_min_streak)
            else:
                self._unknown_blob_confirmed(spot_id, None, iou_thresh, unknown_min_streak)
        else:
            self._unknown_blob_confirmed(spot_id, None, iou_thresh, unknown_min_streak)

        # 3. Greedy 1-to-1 cross-round IoU matching against previous hazards at this spot
        with self._lock:
            prev_items = list(self._active.get(spot_id, []))
            pairs: list[tuple[float, int, int]] = []
            for ci, cand in enumerate(candidates):
                for pi, prev in enumerate(prev_items):
                    iou = _box_iou(cand["bbox"], prev.bbox)
                    if iou >= float(iou_thresh):
                        pairs.append((iou, ci, pi))
            pairs.sort(key=lambda t: t[0], reverse=True)

            matched_prev_for_cand: dict[int, TrackedHazard] = {}
            used_prev: set[int] = set()
            for _iou, ci, pi in pairs:
                if ci in matched_prev_for_cand or pi in used_prev:
                    continue
                matched_prev_for_cand[ci] = prev_items[pi]
                used_prev.add(pi)

            next_items: list[TrackedHazard] = []
            for ci, cand in enumerate(candidates):
                prev_match = matched_prev_for_cand.get(ci)
                if prev_match is not None:
                    obj_id = prev_match.object_id
                    first_seen = prev_match.first_seen
                    if not advance_round:
                        # Same visit: keep the count (reset if the class changed).
                        rounds_present = (
                            prev_match.rounds_present if prev_match.category == cand["category"] else 1
                        )
                    else:
                        rounds_present = prev_match.rounds_present + 1
                else:
                    obj_id = self._next_id(spot_id)
                    first_seen = now_iso
                    rounds_present = 1

                cat = cand["category"]
                occ_pct = round(float(cand["occupancy_pct"]), 2)
                flam_c = FLAMMABLE_COEFF.get(cat, 1.0)
                round_c = compute_round_coeff(rounds_present)
                score = compute_hazard_score(cat, occ_pct, loc_c, rounds_present)
                obstruction = (
                    obstruction_min_pct is not None
                    and rounds_present >= 2
                    and occ_pct >= float(obstruction_min_pct)
                )
                sound_alert = ((rounds_present >= 2) and (score > 6.0)) or obstruction

                next_items.append(
                    TrackedHazard(
                        object_id=obj_id,
                        spot_id=spot_id,
                        spot_name=spot_name,
                        category=cat,
                        label=cand["label"],
                        confidence=round(float(cand["confidence"]), 4),
                        bbox=cand["bbox"],
                        occupancy_pct=occ_pct,
                        flammable_coeff=flam_c,
                        location_coeff=loc_c,
                        rounds_present=rounds_present,
                        round_coeff=round_c,
                        hazard_score=score,
                        first_seen=first_seen,
                        needs_human=bool(cand["needs_human"]),
                        sound_alert=sound_alert,
                        obstruction=bool(obstruction),
                        item=str(cand.get("item", "")),
                    )
                )

            next_items.sort(key=lambda h: (-h.hazard_score, -h.rounds_present, h.object_id))
            self._active[spot_id] = next_items
            return list(next_items)

    def _unknown_blob_confirmed(
        self,
        spot_id: str,
        bbox: tuple[float, float, float, float] | None,
        iou_thresh: float,
        min_streak: int,
    ) -> bool:
        """Count consecutive checks with a stationary diff blob; ``bbox=None`` resets."""
        with self._lock:
            if bbox is None:
                self._pending_unknown.pop(spot_id, None)
                return False
            # A blob already tracked as a hazard at this spot is confirmed.
            if any(
                hz.category == "unknown" and _box_iou(hz.bbox, bbox) >= float(iou_thresh)
                for hz in self._active.get(spot_id, [])
            ):
                self._pending_unknown[spot_id] = (bbox, max(1, int(min_streak)))
                return True
            prev = self._pending_unknown.get(spot_id)
            streak = prev[1] + 1 if prev is not None and _box_iou(prev[0], bbox) >= float(iou_thresh) else 1
            self._pending_unknown[spot_id] = (bbox, streak)
            return streak >= max(1, int(min_streak))

    def get_spot_hazards(self, spot_id: str) -> list[TrackedHazard]:
        with self._lock:
            return list(self._active.get(spot_id, []))

    def get_all_hazards(self) -> list[TrackedHazard]:
        with self._lock:
            combined: list[TrackedHazard] = []
            for items in self._active.values():
                combined.extend(items)
            combined.sort(key=lambda h: (-h.hazard_score, -h.rounds_present, h.object_id))
            return combined

    def remove_object(self, object_id: str) -> bool:
        with self._lock:
            for sid, items in self._active.items():
                filtered = [item for item in items if item.object_id != object_id]
                if len(filtered) != len(items):
                    self._active[sid] = filtered
                    return True
            return False

    def clear_spot(self, spot_id: str) -> None:
        with self._lock:
            self._active[spot_id] = []
            self._pending_unknown.pop(spot_id, None)

    def reset(self) -> None:
        with self._lock:
            self._active.clear()
            self._pending_unknown.clear()


def obstruction_threshold_pct(location_coeff: float, base_pct: float = 15.0) -> float:
    """Exit / stairwell spots (location_coeff >= 3.0) use ``base_pct``; other spots twice that."""
    return float(base_pct) if float(location_coeff) >= 3.0 else float(base_pct) * 2.0


__all__ = [
    "CrossRoundTracker",
    "obstruction_threshold_pct",
    "FLAMMABLE_COEFF",
    "LOCATION_COEFF_DEFAULTS",
    "TrackedHazard",
    "compute_hazard_score",
    "compute_polygon_overlap_pct",
    "compute_round_coeff",
]
