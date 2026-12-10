"""Spot recognition (ArUco + ORB) and camera stability gating for Corridor Patrol V3.

Implements Section 2.1(1) of ``openspec/changes/flammable-patrol-v3/proposal.md``:
- ``SpotRef``: reference snapshot, normalized safety polygon, and ArUco ID per spot.
- ``SpotMatchResult``: match verdict (``MATCHED`` / ``UNKNOWN_SPOT`` / ``MISALIGNED``),
  recognition method (``aruco`` / ``orb`` / ``manual`` / ``none``), match counts,
  homography ``H`` (reference -> live frame), and warped normalized safety polygon.
- ``FrameStabilityGate``: waits until inter-frame grayscale MAD stays low for
  ``stable_sec`` (~0.8-1.0 s) so hand-moved camera stands settle before matching.
- ``SpotMatcher``: supports ``mode="auto" | "aruco" | "orb"`` with
  ``DICT_4X4_50`` IDs ``0/1/2`` plus ORB (>=30 ratio-filtered matches & >=1.5x
  runner-up + RANSAC homography validation).
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

import cv2
import numpy as np

logger = logging.getLogger(__name__)


def _clamp01(val: float) -> float:
    return 0.0 if val < 0.0 else (1.0 if val > 1.0 else float(val))


def _polygon_signed_area(pts: np.ndarray) -> float:
    """Shoelace signed area for an Nx2 array of 2D vertices."""
    if len(pts) < 3:
        return 0.0
    x = pts[:, 0]
    y = pts[:, 1]
    return 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))


def _warp_polygon_norm(
    polygon_norm: Sequence[tuple[float, float]],
    homography: np.ndarray,
    ref_w: int,
    ref_h: int,
    cur_w: int,
    cur_h: int,
) -> tuple[list[tuple[float, float]] | None, bool]:
    """Warp normalized reference polygon via ``H`` (ref->cur pixels) and validate geometry."""
    if not polygon_norm or len(polygon_norm) < 3:
        return (None, False)

    ref_pts = np.array(
        [[float(x) * ref_w, float(y) * ref_h] for x, y in polygon_norm],
        dtype=np.float32,
    )
    ref_area = _polygon_signed_area(ref_pts)
    if abs(ref_area) < 10.0:
        return (None, False)

    # Check projective denominator stays strictly positive at every vertex
    ones = np.ones((len(ref_pts), 1), dtype=np.float64)
    hom_pts = np.hstack([ref_pts.astype(np.float64), ones])
    proj = (homography.astype(np.float64) @ hom_pts.T).T
    if np.any(proj[:, 2] <= 1e-4):
        return (None, False)

    warped_px = (proj[:, :2] / proj[:, 2:3]).astype(np.float32)
    warped_area = _polygon_signed_area(warped_px)

    # Orientation flip (sign change) indicates folded/degenerate homography
    if warped_area * ref_area <= 0.0:
        return (None, False)

    ref_norm_area = abs(ref_area) / max(1.0, float(ref_w * ref_h))
    cur_norm_area = abs(warped_area) / max(1.0, float(cur_w * cur_h))
    area_ratio = cur_norm_area / max(1e-6, ref_norm_area)
    if not (0.20 <= area_ratio <= 4.0):
        return (None, False)

    # Ensure warped polygon is convex-like / not wildly outside the live frame
    if cur_w > 0 and cur_h > 0:
        in_x = np.clip(warped_px[:, 0], 0.0, float(cur_w))
        in_y = np.clip(warped_px[:, 1], 0.0, float(cur_h))
        clipped_span_x = float(in_x.max() - in_x.min()) / float(cur_w)
        clipped_span_y = float(in_y.max() - in_y.min()) / float(cur_h)
        if clipped_span_x < 0.08 or clipped_span_y < 0.08:
            return (None, False)

        # Reject extreme out-of-frame drift (polygon centroid shifted > 35% of frame)
        ref_cx = float(np.mean(ref_pts[:, 0])) / max(1.0, float(ref_w))
        ref_cy = float(np.mean(ref_pts[:, 1])) / max(1.0, float(ref_h))
        cur_cx = float(np.mean(warped_px[:, 0])) / float(cur_w)
        cur_cy = float(np.mean(warped_px[:, 1])) / float(cur_h)
        if abs(cur_cx - ref_cx) > 0.38 or abs(cur_cy - ref_cy) > 0.38:
            return (None, False)

    warped_norm = [
        (round(_clamp01(float(px) / max(1.0, float(cur_w))), 5),
         round(_clamp01(float(py) / max(1.0, float(cur_h))), 5))
        for px, py in warped_px
    ]
    return (warped_norm, True)


def _validate_homography_matrix(homography: np.ndarray | None) -> bool:
    """Reject singular or violently skewed projective homographies."""
    if homography is None or homography.shape != (3, 3):
        return False
    if not np.all(np.isfinite(homography)):
        return False
    h22 = float(homography[2, 2])
    if abs(h22) < 1e-6:
        return False
    H = homography.astype(np.float64) / h22
    det_aff = float(H[0, 0] * H[1, 1] - H[0, 1] * H[1, 0])
    if not (0.15 <= det_aff <= 5.0):
        return False
    # Reject extreme perspective keystone terms
    if abs(float(H[2, 0])) > 3e-3 or abs(float(H[2, 1])) > 3e-3:
        return False
    return True


def _detect_aruco_markers(gray: np.ndarray, dict_id: int) -> dict[int, np.ndarray]:
    """Detect ArUco markers across OpenCV 4.5..5.0 returning ``{id: 4x2 float32 corners}``."""
    aruco_mod = getattr(cv2, "aruco", None)
    if aruco_mod is None or gray is None or gray.size == 0:
        return {}

    try:
        if hasattr(aruco_mod, "getPredefinedDictionary"):
            dictionary = aruco_mod.getPredefinedDictionary(dict_id)
        elif hasattr(aruco_mod, "Dictionary_get"):
            dictionary = aruco_mod.Dictionary_get(dict_id)
        else:
            return {}

        if hasattr(aruco_mod, "ArucoDetector") and hasattr(aruco_mod, "DetectorParameters"):
            params = aruco_mod.DetectorParameters()
            detector = aruco_mod.ArucoDetector(dictionary, params)
            corners_list, ids, _rejected = detector.detectMarkers(gray)
        elif hasattr(aruco_mod, "detectMarkers"):
            params = (
                aruco_mod.DetectorParameters_create()
                if hasattr(aruco_mod, "DetectorParameters_create")
                else aruco_mod.DetectorParameters()
            )
            corners_list, ids, _rejected = aruco_mod.detectMarkers(
                gray, dictionary, parameters=params
            )
        else:
            return {}
    except Exception as exc:  # pragma: no cover - OpenCV build variance shield
        logger.debug("ArUco detection unavailable: %s", exc)
        return {}

    if ids is None or len(ids) == 0:
        return {}

    found: dict[int, np.ndarray] = {}
    for corners, raw_id in zip(corners_list, ids.flatten()):
        mid = int(raw_id)
        pts = np.asarray(corners, dtype=np.float32).reshape(4, 2)
        if mid not in found or abs(_polygon_signed_area(pts)) > abs(
            _polygon_signed_area(found[mid])
        ):
            found[mid] = pts
    return found


@dataclass
class SpotRef:
    """Reference snapshot and normalized safety zone polygon for a single corridor spot."""

    spot_id: str
    ref_bgr: np.ndarray
    polygon: list[tuple[float, float]]
    aruco_id: int = -1


@dataclass
class SpotMatchResult:
    """Result of matching a live camera frame against registered corridor spots."""

    ok: bool
    spot_id: str | None
    method: str  # "aruco" | "orb" | "manual" | "none"
    match_count: int
    runner_up_count: int
    homography: np.ndarray | None
    warped_polygon: list[tuple[float, float]] | None
    state: str  # "MATCHED" | "UNKNOWN_SPOT" | "MISALIGNED"

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": bool(self.ok),
            "spot_id": self.spot_id,
            "method": self.method,
            "match_count": int(self.match_count),
            "runner_up_count": int(self.runner_up_count),
            "warped_polygon": (
                [[round(float(x), 5), round(float(y), 5)] for x, y in self.warped_polygon]
                if self.warped_polygon is not None
                else None
            ),
            "state": self.state,
        }


class FrameStabilityGate:
    """Requires low inter-frame grayscale MAD for ``stable_sec`` before inspection."""

    def __init__(
        self,
        stable_sec: float = 0.85,
        mad_threshold: float = 4.5,
        sample_size: tuple[int, int] = (160, 120),
    ) -> None:
        self.stable_sec = max(0.0, float(stable_sec))
        self.mad_threshold = max(0.1, float(mad_threshold))
        self._sample_size = (max(32, int(sample_size[0])), max(24, int(sample_size[1])))
        self._prev_small: np.ndarray | None = None
        self._prev_ts: float | None = None
        self._stable_since: float | None = None
        self._is_stable: bool = False
        self._last_mad: float = 0.0

    @property
    def is_stable(self) -> bool:
        return self._is_stable

    @property
    def last_mad(self) -> float:
        return self._last_mad

    def reset(self) -> None:
        self._prev_small = None
        self._prev_ts = None
        self._stable_since = None
        self._is_stable = False
        self._last_mad = 0.0

    def update(self, gray: np.ndarray, now: float | None = None) -> bool:
        """Feed a live frame (BGR or gray) and return ``True`` once steady for ``stable_sec``."""
        if gray is None or gray.size == 0:
            self._stable_since = None
            self._is_stable = False
            return False

        ts = time.monotonic() if now is None else float(now)
        gray_2d = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY) if gray.ndim == 3 else gray
        small = cv2.resize(gray_2d, self._sample_size, interpolation=cv2.INTER_AREA).astype(
            np.float32
        )

        if self._prev_small is None:
            self._prev_small = small
            self._prev_ts = ts
            self._stable_since = ts if self.stable_sec <= 0.0 else None
            self._last_mad = 0.0
            self._is_stable = self.stable_sec <= 0.0
            return self._is_stable

        mad = float(np.mean(np.abs(small - self._prev_small)))
        prev_ts = self._prev_ts if self._prev_ts is not None else ts
        self._prev_small = small
        self._prev_ts = ts
        self._last_mad = round(mad, 3)

        if mad <= self.mad_threshold:
            if self._stable_since is None:
                self._stable_since = prev_ts
            self._is_stable = (ts - self._stable_since) >= self.stable_sec
        else:
            self._stable_since = None
            self._is_stable = False

        return self._is_stable


class SpotMatcher:
    """Identifies corridor spot (A/B/C) via ArUco (DICT_4X4_50) and/or ORB + RANSAC."""

    DEFAULT_MIN_ORB_MATCHES: int = 30
    DEFAULT_RUNNER_UP_RATIO: float = 1.5
    DEFAULT_MIN_INLIERS: int = 12
    DEFAULT_LOWE_RATIO: float = 0.75

    def __init__(
        self,
        min_orb_matches: int = DEFAULT_MIN_ORB_MATCHES,
        runner_up_ratio: float = DEFAULT_RUNNER_UP_RATIO,
        min_inliers: int = DEFAULT_MIN_INLIERS,
        max_reproj_err: float = 5.0,
        aruco_dict_id: int | None = None,
    ) -> None:
        self.min_orb_matches = max(8, int(min_orb_matches))
        self.runner_up_ratio = max(1.0, float(runner_up_ratio))
        self.min_inliers = max(4, int(min_inliers))
        self.max_reproj_err = max(1.0, float(max_reproj_err))

        aruco_mod = getattr(cv2, "aruco", None)
        if aruco_dict_id is not None:
            self._aruco_dict_id = int(aruco_dict_id)
        elif aruco_mod is not None and hasattr(aruco_mod, "DICT_4X4_50"):
            self._aruco_dict_id = int(aruco_mod.DICT_4X4_50)
        else:
            self._aruco_dict_id = 0

        self._lock = threading.Lock()
        self._orb = cv2.ORB_create(nfeatures=1000, fastThreshold=10)
        self._matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
        self._ref_cache: OrderedDict[
            tuple[str, tuple[int, int], bytes],
            tuple[Any, Any, dict[int, np.ndarray]],
        ] = OrderedDict()
        self._ref_cache_max = 16

    def _get_ref_features(
        self, ref: SpotRef
    ) -> tuple[Any, Any, dict[int, np.ndarray]]:
        ref_gray = (
            cv2.cvtColor(ref.ref_bgr, cv2.COLOR_BGR2GRAY)
            if ref.ref_bgr.ndim == 3
            else ref.ref_bgr
        )
        h, w = ref_gray.shape[:2]
        key = (ref.spot_id, (h, w), ref_gray[::32, ::32].tobytes())
        with self._lock:
            cached = self._ref_cache.get(key)
            if cached is not None:
                self._ref_cache.move_to_end(key)
                return cached
            kp, des = self._orb.detectAndCompute(ref_gray, None)
            markers = _detect_aruco_markers(ref_gray, self._aruco_dict_id)
            self._ref_cache[key] = (kp, des, markers)
            while len(self._ref_cache) > self._ref_cache_max:
                self._ref_cache.popitem(last=False)
            return (kp, des, markers)

    def _compute_orb_homography(
        self,
        ref: SpotRef,
        kp_ref: Any,
        des_ref: Any,
        kp_cur: Any,
        des_cur: Any,
        cur_w: int,
        cur_h: int,
        good_matches: list[Any] | None = None,
    ) -> tuple[np.ndarray | None, list[tuple[float, float]] | None, int]:
        if good_matches is None:
            if (
                des_ref is None
                or des_cur is None
                or len(kp_ref) < 8
                or len(kp_cur) < 8
            ):
                return (None, None, 0)
            with self._lock:
                knn = self._matcher.knnMatch(des_cur, des_ref, k=2)
            good_matches = []
            for pair in knn:
                if len(pair) == 2 and pair[0].distance < self.DEFAULT_LOWE_RATIO * pair[1].distance:
                    good_matches.append(pair[0])

        if len(good_matches) < self.min_inliers:
            return (None, None, 0)

        ordered = sorted(good_matches, key=lambda m: m.distance)[:300]
        src_pts = np.float32([kp_ref[m.trainIdx].pt for m in ordered]).reshape(-1, 1, 2)
        dst_pts = np.float32([kp_cur[m.queryIdx].pt for m in ordered]).reshape(-1, 1, 2)

        H, inliers = cv2.findHomography(
            src_pts, dst_pts, cv2.RANSAC, self.max_reproj_err
        )
        if not _validate_homography_matrix(H) or inliers is None:
            return (None, None, 0)

        inlier_count = int(np.sum(inliers))
        if inlier_count < self.min_inliers:
            return (None, None, inlier_count)

        ref_h, ref_w = ref.ref_bgr.shape[:2]
        warped_poly, poly_ok = _warp_polygon_norm(
            ref.polygon, H, ref_w, ref_h, cur_w, cur_h
        )
        if not poly_ok or warped_poly is None:
            return (None, None, inlier_count)

        return (H, warped_poly, inlier_count)

    def _match_aruco(
        self,
        cur_gray: np.ndarray,
        references: Mapping[str, SpotRef],
    ) -> SpotMatchResult | None:
        cur_h, cur_w = cur_gray.shape[:2]
        cur_markers = _detect_aruco_markers(cur_gray, self._aruco_dict_id)
        if not cur_markers:
            return None

        # Map aruco_id -> SpotRef
        aruco_to_ref: dict[int, SpotRef] = {
            int(ref.aruco_id): ref
            for ref in references.values()
            if ref.aruco_id is not None and int(ref.aruco_id) >= 0
        }
        matched_ids = [mid for mid in cur_markers if mid in aruco_to_ref]
        if not matched_ids:
            return None

        # Pick marker with largest apparent area (primary spot facing camera)
        best_mid = max(
            matched_ids, key=lambda mid: abs(_polygon_signed_area(cur_markers[mid]))
        )
        ref = aruco_to_ref[best_mid]
        cur_corners = cur_markers[best_mid]
        ref_h, ref_w = ref.ref_bgr.shape[:2]

        kp_ref, des_ref, ref_markers = self._get_ref_features(ref)

        # Prefer full-frame ORB homography when available for sub-pixel polygon accuracy
        with self._lock:
            kp_cur, des_cur = self._orb.detectAndCompute(cur_gray, None)

        H_orb, poly_orb, inliers = self._compute_orb_homography(
            ref, kp_ref, des_ref, kp_cur, des_cur, cur_w, cur_h
        )
        if H_orb is not None and poly_orb is not None:
            return SpotMatchResult(
                ok=True,
                spot_id=ref.spot_id,
                method="aruco",
                match_count=max(4, inliers),
                runner_up_count=0,
                homography=H_orb,
                warped_polygon=poly_orb,
                state="MATCHED",
            )

        # Fallback: compute homography directly from ArUco marker 4 corners
        if best_mid in ref_markers:
            ref_corners = ref_markers[best_mid]
            H_marker = cv2.getPerspectiveTransform(ref_corners, cur_corners)
            if _validate_homography_matrix(H_marker):
                poly_m, poly_ok = _warp_polygon_norm(
                    ref.polygon, H_marker, ref_w, ref_h, cur_w, cur_h
                )
                if poly_ok and poly_m is not None:
                    return SpotMatchResult(
                        ok=True,
                        spot_id=ref.spot_id,
                        method="aruco",
                        match_count=4,
                        runner_up_count=0,
                        homography=H_marker,
                        warped_polygon=poly_m,
                        state="MATCHED",
                    )

            # Marker found in both images but perspective severely skewed -> MISALIGNED
            return SpotMatchResult(
                ok=False,
                spot_id=ref.spot_id,
                method="aruco",
                match_count=4,
                runner_up_count=0,
                homography=None,
                warped_polygon=None,
                state="MISALIGNED",
            )

        # Marker was added to the live scene after ref capture: accept spot with reference polygon
        fallback_poly = [
            (round(_clamp01(x), 5), round(_clamp01(y), 5)) for x, y in ref.polygon
        ]
        return SpotMatchResult(
            ok=True,
            spot_id=ref.spot_id,
            method="aruco",
            match_count=4,
            runner_up_count=0,
            homography=np.eye(3, dtype=np.float64),
            warped_polygon=fallback_poly,
            state="MATCHED",
        )

    def _match_orb(
        self,
        cur_gray: np.ndarray,
        references: Mapping[str, SpotRef],
    ) -> SpotMatchResult:
        cur_h, cur_w = cur_gray.shape[:2]
        with self._lock:
            kp_cur, des_cur = self._orb.detectAndCompute(cur_gray, None)

        if des_cur is None or len(kp_cur) < self.min_inliers:
            return SpotMatchResult(
                ok=False,
                spot_id=None,
                method="orb",
                match_count=0,
                runner_up_count=0,
                homography=None,
                warped_polygon=None,
                state="UNKNOWN_SPOT",
            )

        scored: list[tuple[int, SpotRef, Any, Any, list[Any]]] = []
        for ref in references.values():
            if ref.ref_bgr is None or ref.ref_bgr.size == 0:
                continue
            kp_ref, des_ref, _ = self._get_ref_features(ref)
            if des_ref is None or len(kp_ref) < self.min_inliers:
                scored.append((0, ref, kp_ref, des_ref, []))
                continue
            with self._lock:
                knn = self._matcher.knnMatch(des_cur, des_ref, k=2)
            good = []
            for pair in knn:
                if (
                    len(pair) == 2
                    and pair[0].distance < self.DEFAULT_LOWE_RATIO * pair[1].distance
                ):
                    good.append(pair[0])
            scored.append((len(good), ref, kp_ref, des_ref, good))

        if not scored:
            return SpotMatchResult(
                ok=False,
                spot_id=None,
                method="orb",
                match_count=0,
                runner_up_count=0,
                homography=None,
                warped_polygon=None,
                state="UNKNOWN_SPOT",
            )

        scored.sort(key=lambda item: item[0], reverse=True)
        best_count, best_ref, best_kp_ref, best_des_ref, best_good = scored[0]
        runner_up_count = scored[1][0] if len(scored) > 1 else 0

        # Strict §5.2 gate: >= 30 matches AND >= 1.5x runner-up
        if best_count < self.min_orb_matches:
            return SpotMatchResult(
                ok=False,
                spot_id=None,
                method="orb",
                match_count=best_count,
                runner_up_count=runner_up_count,
                homography=None,
                warped_polygon=None,
                state="UNKNOWN_SPOT",
            )
        if runner_up_count > 0 and best_count < self.runner_up_ratio * runner_up_count:
            return SpotMatchResult(
                ok=False,
                spot_id=None,
                method="orb",
                match_count=best_count,
                runner_up_count=runner_up_count,
                homography=None,
                warped_polygon=None,
                state="UNKNOWN_SPOT",
            )

        H, warped_poly, _inliers = self._compute_orb_homography(
            best_ref,
            best_kp_ref,
            best_des_ref,
            kp_cur,
            des_cur,
            cur_w,
            cur_h,
            good_matches=best_good,
        )
        if H is None or warped_poly is None:
            return SpotMatchResult(
                ok=False,
                spot_id=best_ref.spot_id,
                method="orb",
                match_count=best_count,
                runner_up_count=runner_up_count,
                homography=None,
                warped_polygon=None,
                state="MISALIGNED",
            )

        return SpotMatchResult(
            ok=True,
            spot_id=best_ref.spot_id,
            method="orb",
            match_count=best_count,
            runner_up_count=runner_up_count,
            homography=H,
            warped_polygon=warped_poly,
            state="MATCHED",
        )

    def match(
        self,
        frame_bgr: np.ndarray,
        references: Mapping[str, SpotRef],
        mode: str = "auto",
    ) -> SpotMatchResult:
        """Recognize which corridor spot ``frame_bgr`` shows and warp its safety polygon."""
        if frame_bgr is None or frame_bgr.size == 0 or not references:
            return SpotMatchResult(
                ok=False,
                spot_id=None,
                method="none",
                match_count=0,
                runner_up_count=0,
                homography=None,
                warped_polygon=None,
                state="UNKNOWN_SPOT",
            )

        cur_gray = (
            cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
            if frame_bgr.ndim == 3
            else frame_bgr
        )
        eff_mode = str(mode or "auto").strip().lower()

        if eff_mode in ("auto", "aruco"):
            aruco_res = self._match_aruco(cur_gray, references)
            if aruco_res is not None:
                return aruco_res
            if eff_mode == "aruco":
                return SpotMatchResult(
                    ok=False,
                    spot_id=None,
                    method="aruco",
                    match_count=0,
                    runner_up_count=0,
                    homography=None,
                    warped_polygon=None,
                    state="UNKNOWN_SPOT",
                )

        return self._match_orb(cur_gray, references)


__all__ = [
    "FrameStabilityGate",
    "SpotMatchResult",
    "SpotMatcher",
    "SpotRef",
]
