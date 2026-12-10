"""Baseline-difference computer vision analyzer for HKU GEA Corridor Sentinel.

Implements an illumination-resilient, alignment-verified corridor obstruction
pipeline fixing six common real-world CV failure modes:
  1. Unchecked alignment fallback: validates ORB + RANSAC similarity scale,
     rotation, and translation; fails explicitly to ``MISALIGNED`` instead of
     subtracting unaligned frames.
  2. Warp-border Gaussian bleed: warps BGR and grayscale with the same matrix
     and erodes the valid mask inward by 24 px so ``sigma=25`` blur never leaks
     black borders into the foreground mask.
  3. Optical quality gate: computes brightness and Laplacian sharpness to reject
     occluded, dark, or severely blurred frames as ``UNREADABLE``.
  4. Same-luminance & shadow ambiguity: combines Retinex high-pass luminance,
     log-luminance Sobel vector edge delta, and CIELAB ``a/b`` chromaticity
     delta with multiplicative shadow suppression and resolution-scaled contour
     filtering.
  5. Detector coordinate mismatch: runs YOLO on ``warped_bgr`` (not raw input)
     so detections align 100% with ``diff_mask`` and baseline coordinates.
  6. Fragile class gating & person masking: masks ``person`` boxes
     conservatively without erasing nearby vehicles/obstacles, and classifies
     ``e-bike`` only when foreground overlap within ``bbox ∩ zone`` reaches
     ``min_ebike_overlap`` (default 0.15) rather than a 1-pixel ``.any()``.
"""

from __future__ import annotations

import logging
import math
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Sequence

import cv2
import numpy as np

if TYPE_CHECKING:
    from .yolo_detector import BaseYoloDetector

logger = logging.getLogger(__name__)


def normalize_bbox(
    bbox: Sequence[float], width: int, height: int
) -> tuple[float, float, float, float]:
    """Return a strictly clamped normalized ``(x1, y1, x2, y2)`` box in ``[0, 1]``.

    Accepts either normalized ``0..1`` coordinates or pixel coordinates
    (detected when any coordinate exceeds ``1.5``).
    """
    if len(bbox) < 4:
        return (0.0, 0.0, 0.0, 0.0)
    x1, y1, x2, y2 = float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])
    if max(abs(x1), abs(y1), abs(x2), abs(y2)) > 1.5:
        w = max(1.0, float(width))
        h = max(1.0, float(height))
        x1, x2 = x1 / w, x2 / w
        y1, y2 = y1 / h, y2 / h

    x1 = max(0.0, min(1.0, x1))
    y1 = max(0.0, min(1.0, y1))
    x2 = max(0.0, min(1.0, x2))
    y2 = max(0.0, min(1.0, y2))
    if x2 < x1:
        x1, x2 = x2, x1
    if y2 < y1:
        y1, y2 = y2, y1
    return (round(x1, 5), round(y1, 5), round(x2, 5), round(y2, 5))


def bbox_to_pixels(
    bbox: Sequence[float], width: int, height: int
) -> tuple[int, int, int, int]:
    """Convert a normalized (or pixel) bbox into clamped pixel ``(x1, y1, x2, y2)``."""
    nx1, ny1, nx2, ny2 = normalize_bbox(bbox, width, height)
    px1 = max(0, min(width, int(round(nx1 * width))))
    py1 = max(0, min(height, int(round(ny1 * height))))
    px2 = max(0, min(width, int(round(nx2 * width))))
    py2 = max(0, min(height, int(round(ny2 * height))))
    return (px1, py1, px2, py2)


@dataclass
class Detection:
    """Single object detection with normalized ``[0, 1]`` bounding box."""

    label: str
    confidence: float
    bbox: tuple[float, float, float, float]  # normalized (x1, y1, x2, y2) in 0..1
    category: str  # "ebike" | "bicycle" | "person" | "unknown"
    in_zone: bool = False
    # Specific object for open-vocabulary models ("paper bag"); "" otherwise.
    item: str = ""

    def to_dict(self) -> dict[str, Any]:
        out = {
            "label": self.label,
            "confidence": round(float(self.confidence), 4),
            "bbox": [round(float(v), 5) for v in self.bbox],
            "category": self.category,
            "in_zone": bool(self.in_zone),
        }
        if self.item:
            from .taxonomy import item_en, item_zh

            out["item"] = item_en(self.item)
            out["item_zh"] = item_zh(self.item)
        return out


@dataclass
class QualityReport:
    """Optical readability and geometric frame-alignment diagnostics."""

    ok: bool
    brightness: float
    sharpness: float
    alignment_ok: bool
    alignment_score: float
    reason: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": bool(self.ok),
            "brightness": round(float(self.brightness), 2),
            "sharpness": round(float(self.sharpness), 2),
            "alignment_ok": bool(self.alignment_ok),
            "alignment_score": round(float(self.alignment_score), 4),
            "reason": self.reason,
        }


@dataclass
class AnalysisResult:
    """Complete per-frame baseline-diff + YOLO inspection output."""

    state: str  # "CLEAR" | "CHECKING" | "BLOCKED" | "UNREADABLE" | "MISALIGNED" | "NO_REF"
    priority: str  # "NONE" | "P1_FLAMMABLE" | "P2_OBSTACLE" | "P3_REVIEW"
    primary_label: str
    occupancy_ratio: float
    quality: QualityReport
    detections: list[Detection]
    diff_mask: np.ndarray | None
    warped_frame: np.ndarray | None
    latency_ms: float


class BaselineDiffAnalyzer:
    """Alignment-verified Retinex + Edge + Lab baseline-difference analyzer."""

    SCALE_MIN: float = 0.88
    SCALE_MAX: float = 1.12
    MAX_ROTATION_DEG: float = 12.0
    MAX_SHIFT_FRAC: float = 0.15
    VALID_MASK_EROSION_PX: int = 24
    MIN_GOOD_MATCHES: int = 8
    MIN_INLIERS: int = 8
    MIN_INLIER_RATIO: float = 0.22
    MIN_VALID_AREA_FRAC: float = 0.25

    RETINEX_SIGMA_SMALL: float = 7.0
    RETINEX_SIGMA_LARGE: float = 25.0

    def __init__(
        self,
        min_brightness: float = 35.0,
        min_sharpness: float = 25.0,
        min_area_frac: float = 0.03,
        min_ebike_overlap: float = 0.15,
        enable_align: bool = True,
        ebike_conf: float = 0.40,
    ) -> None:
        self.min_brightness = float(min_brightness)
        self.min_sharpness = float(min_sharpness)
        self.min_area_frac = float(min_area_frac)
        self.min_ebike_overlap = float(min_ebike_overlap)
        self.enable_align = bool(enable_align)
        self.ebike_conf = float(ebike_conf)

        self._orb_lock = threading.Lock()
        self._orb = cv2.ORB_create(nfeatures=1000, fastThreshold=10)
        self._matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
        self._ref_orb_cache: OrderedDict[tuple[tuple[int, int], bytes], tuple[Any, Any]] = (
            OrderedDict()
        )
        self._ref_orb_cache_max: int = 8

    def update_thresholds(self, **kwargs: Any) -> None:
        """Dynamically update analyzer thresholds from runtime config."""
        for attr in (
            "min_brightness",
            "min_sharpness",
            "min_area_frac",
            "min_ebike_overlap",
            "ebike_conf",
        ):
            if attr in kwargs and kwargs[attr] is not None:
                setattr(self, attr, float(kwargs[attr]))
        if "enable_align" in kwargs and kwargs["enable_align"] is not None:
            self.enable_align = bool(kwargs["enable_align"])

    def check_quality(self, gray: np.ndarray) -> QualityReport:
        """Evaluate frame brightness and Laplacian focus variance."""
        if gray is None or gray.size == 0:
            return QualityReport(
                ok=False,
                brightness=0.0,
                sharpness=0.0,
                alignment_ok=False,
                alignment_score=0.0,
                reason="too_dark",
            )

        if gray.ndim == 3:
            gray_2d = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)
        else:
            gray_2d = gray

        brightness = float(np.mean(gray_2d))
        sharpness = float(cv2.Laplacian(gray_2d, cv2.CV_64F).var())

        reason: str | None = None
        ok = True
        if brightness < self.min_brightness:
            ok = False
            reason = "too_dark"
        elif sharpness < self.min_sharpness:
            ok = False
            reason = "too_blurry"

        return QualityReport(
            ok=ok,
            brightness=round(brightness, 2),
            sharpness=round(sharpness, 2),
            alignment_ok=True,
            alignment_score=1.0,
            reason=reason,
        )

    def align_frames(
        self, ref_gray: np.ndarray, frame_bgr: np.ndarray
    ) -> tuple[np.ndarray | None, np.ndarray | None, np.ndarray | None, float]:
        """Align ``frame_bgr`` to ``ref_gray`` via ORB + RANSAC partial affine.

        Returns ``(warped_bgr, warped_gray, eroded_valid_mask, score)`` on
        validated alignment, or ``(None, None, None, 0.0)`` when matching or
        geometric validation fails so callers never subtract unaligned frames.
        """
        if ref_gray is None or frame_bgr is None or ref_gray.size == 0 or frame_bgr.size == 0:
            return (None, None, None, 0.0)

        if ref_gray.ndim == 3:
            ref_gray = cv2.cvtColor(ref_gray, cv2.COLOR_BGR2GRAY)

        h, w = ref_gray.shape[:2]
        if frame_bgr.shape[0] != h or frame_bgr.shape[1] != w:
            frame_resized = cv2.resize(frame_bgr, (w, h), interpolation=cv2.INTER_LINEAR)
        else:
            frame_resized = frame_bgr

        cur_gray = (
            cv2.cvtColor(frame_resized, cv2.COLOR_BGR2GRAY)
            if frame_resized.ndim == 3
            else frame_resized
        )

        ref_key = ((h, w), ref_gray[::32, ::32].tobytes())
        with self._orb_lock:
            cached = self._ref_orb_cache.get(ref_key)
            if cached is not None:
                kp_ref, des_ref = cached
                self._ref_orb_cache.move_to_end(ref_key)
            else:
                kp_ref, des_ref = self._orb.detectAndCompute(ref_gray, None)
                self._ref_orb_cache[ref_key] = (kp_ref, des_ref)
                while len(self._ref_orb_cache) > self._ref_orb_cache_max:
                    self._ref_orb_cache.popitem(last=False)

            kp_cur, des_cur = self._orb.detectAndCompute(cur_gray, None)

            if (
                des_ref is None
                or des_cur is None
                or len(kp_ref) < self.MIN_GOOD_MATCHES
                or len(kp_cur) < self.MIN_GOOD_MATCHES
            ):
                return (None, None, None, 0.0)

            knn_matches = self._matcher.knnMatch(des_cur, des_ref, k=2)

        good_matches = []
        for pair in knn_matches:
            if len(pair) == 2:
                m, n = pair
                if m.distance < 0.78 * n.distance:
                    good_matches.append(m)

        if len(good_matches) < self.MIN_GOOD_MATCHES:
            return (None, None, None, 0.0)

        good_matches.sort(key=lambda m: m.distance)
        good_matches = good_matches[:250]

        src_pts = np.float32([kp_cur[m.queryIdx].pt for m in good_matches]).reshape(-1, 1, 2)
        dst_pts = np.float32([kp_ref[m.trainIdx].pt for m in good_matches]).reshape(-1, 1, 2)

        matrix, inliers = cv2.estimateAffinePartial2D(
            src_pts,
            dst_pts,
            method=cv2.RANSAC,
            ransacReprojThreshold=4.0,
            maxIters=2000,
            confidence=0.99,
        )

        if matrix is None or inliers is None:
            return (None, None, None, 0.0)

        inlier_count = int(np.sum(inliers))
        inlier_ratio = float(inlier_count) / max(1, len(good_matches))
        if inlier_count < self.MIN_INLIERS or inlier_ratio < self.MIN_INLIER_RATIO:
            return (None, None, None, 0.0)

        # Validate similarity transform geometry: scale, rotation, and center shift
        scale = float(math.hypot(matrix[0, 0], matrix[1, 0]))
        angle_deg = abs(math.degrees(math.atan2(matrix[1, 0], matrix[0, 0])))

        cx, cy = w * 0.5, h * 0.5
        warped_cx = float(matrix[0, 0] * cx + matrix[0, 1] * cy + matrix[0, 2])
        warped_cy = float(matrix[1, 0] * cx + matrix[1, 1] * cy + matrix[1, 2])
        shift_x = abs(warped_cx - cx)
        shift_y = abs(warped_cy - cy)

        if not (self.SCALE_MIN <= scale <= self.SCALE_MAX):
            return (None, None, None, 0.0)
        if angle_deg > self.MAX_ROTATION_DEG:
            return (None, None, None, 0.0)
        if shift_x > self.MAX_SHIFT_FRAC * w or shift_y > self.MAX_SHIFT_FRAC * h:
            return (None, None, None, 0.0)

        # Warp BOTH BGR and grayscale using the exact same affine matrix A
        warped_bgr = cv2.warpAffine(
            frame_resized,
            matrix,
            (w, h),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0, 0, 0),
        )
        warped_gray = cv2.warpAffine(
            cur_gray,
            matrix,
            (w, h),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=0,
        )

        # Build valid mask and erode inward by 24 px away from warped black borders
        # Using borderValue=255 preserves unshifted outer frame edges where
        # GaussianBlur uses BORDER_REFLECT_101 without black-pixel bleed.
        ones = np.full((h, w), 255, dtype=np.uint8)
        raw_valid = cv2.warpAffine(
            ones,
            matrix,
            (w, h),
            flags=cv2.INTER_NEAREST,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=0,
        )
        erosion_ksize = 2 * self.VALID_MASK_EROSION_PX + 1
        erode_kernel = np.ones((erosion_ksize, erosion_ksize), dtype=np.uint8)
        eroded_valid = cv2.erode(
            raw_valid,
            erode_kernel,
            borderType=cv2.BORDER_CONSTANT,
            borderValue=255,
        )

        valid_frac = float(np.count_nonzero(eroded_valid)) / max(1, h * w)
        if valid_frac < self.MIN_VALID_AREA_FRAC:
            return (None, None, None, 0.0)

        geom_penalty = (
            abs(scale - 1.0) / 0.12 * 0.25
            + (angle_deg / self.MAX_ROTATION_DEG) * 0.25
            + max(shift_x / (self.MAX_SHIFT_FRAC * w), shift_y / (self.MAX_SHIFT_FRAC * h)) * 0.25
        )
        score = float(np.clip(inlier_ratio * (1.0 - 0.4 * geom_penalty), 0.0, 1.0))
        return (warped_bgr, warped_gray, eroded_valid, round(score, 4))

    def compute_diff_mask(
        self,
        ref_bgr: np.ndarray,
        cur_bgr: np.ndarray,
        valid_mask: np.ndarray | None = None,
    ) -> np.ndarray:
        """Compute illumination- and shadow-resilient binary obstacle diff mask.

        Combines three complementary cues:
          1. Retinex high-pass luminance: ``|log(G7) - log(G25)|`` delta
          2. Log-luminance Sobel vector gradient delta (invariant to uniform dimming)
          3. CIELAB ``a/b`` chromaticity distance (catches same-luminance brown boxes)

        Applies multiplicative shadow suppression where darkening occurs without
        chromatic shift or brightening, followed by resolution-scaled morphology
        and proportional contour-area filtering.
        """
        h, w = ref_bgr.shape[:2]
        if cur_bgr.shape[0] != h or cur_bgr.shape[1] != w:
            cur_bgr = cv2.resize(cur_bgr, (w, h), interpolation=cv2.INTER_LINEAR)

        # Light smoothing reduces camera sensor noise before Lab & gradient cues
        ref_smooth = cv2.GaussianBlur(ref_bgr, (5, 5), 0)
        cur_smooth = cv2.GaussianBlur(cur_bgr, (5, 5), 0)

        lab_ref = cv2.cvtColor(ref_smooth, cv2.COLOR_BGR2LAB).astype(np.float32)
        lab_cur = cv2.cvtColor(cur_smooth, cv2.COLOR_BGR2LAB).astype(np.float32)

        l_ref = lab_ref[:, :, 0]
        l_cur = lab_cur[:, :, 0]

        # Cue 1: Retinex high-pass luminance difference (log(G7) - log(G25))
        gray_ref = cv2.cvtColor(ref_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
        gray_cur = cv2.cvtColor(cur_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)

        g7_ref = cv2.GaussianBlur(gray_ref, (0, 0), sigmaX=self.RETINEX_SIGMA_SMALL)
        g25_ref = self._fast_gaussian_large(gray_ref, self.RETINEX_SIGMA_LARGE)
        ret_ref = np.log(g7_ref + 10.0) - np.log(g25_ref + 10.0)

        g7_cur = cv2.GaussianBlur(gray_cur, (0, 0), sigmaX=self.RETINEX_SIGMA_SMALL)
        g25_cur = self._fast_gaussian_large(gray_cur, self.RETINEX_SIGMA_LARGE)
        ret_cur = np.log(g7_cur + 10.0) - np.log(g25_cur + 10.0)

        retinex_diff = np.abs(ret_cur - ret_ref)

        # Cue 2: Log-luminance Sobel vector edge delta
        # Taking gradients in log-space cancels multiplicative shadow scaling.
        log_ref = np.log(l_ref + 10.0)
        log_cur = np.log(l_cur + 10.0)

        gx_ref = cv2.Sobel(log_ref, cv2.CV_32F, 1, 0, ksize=3)
        gy_ref = cv2.Sobel(log_ref, cv2.CV_32F, 0, 1, ksize=3)
        gx_cur = cv2.Sobel(log_cur, cv2.CV_32F, 1, 0, ksize=3)
        gy_cur = cv2.Sobel(log_cur, cv2.CV_32F, 0, 1, ksize=3)

        edge_diff = np.hypot(gx_cur - gx_ref, gy_cur - gy_ref)
        edge_diff = cv2.GaussianBlur(edge_diff, (5, 5), 0)

        # Cue 3: CIELAB chromaticity shift (catches same-luminance colored/brown boxes)
        da = lab_cur[:, :, 1] - lab_ref[:, :, 1]
        db = lab_cur[:, :, 2] - lab_ref[:, :, 2]
        chroma_diff = np.hypot(da, db)

        # Multiplicative shadow suppression:
        # Shadows darken surfaces (ratio ~0.24..1.0) without local brightening
        # or chromaticity shift, whereas Retinex creates a wide dipole halo at
        # hard shadow boundaries. Attenuating luminance cues inside purely
        # achromatic darkening zones keeps hard shadows quiet while preserving
        # colored boxes, bright objects, and deep-black tires/frames.
        lum_ratio = (l_cur + 8.0) / (l_ref + 8.0)
        shadow_kernel = np.ones((11, 11), dtype=np.uint8)
        local_min_ratio = cv2.erode(lum_ratio, shadow_kernel)
        local_max_ratio = cv2.dilate(lum_ratio, shadow_kernel)

        shadow_candidate = (
            (local_min_ratio >= 0.24)
            & (local_max_ratio <= 1.08)
            & (chroma_diff < 8.5)
        )

        retinex_eff = np.where(shadow_candidate, retinex_diff * 0.22, retinex_diff)
        edge_eff = np.where(shadow_candidate, edge_diff * 0.45, edge_diff)

        # Fuse normalized cues
        ret_norm = retinex_eff / 0.14
        edge_norm = edge_eff / 0.34
        chroma_norm = chroma_diff / 11.5

        combined = np.maximum.reduce(
            [
                ret_norm,
                chroma_norm,
                0.55 * ret_norm + 0.55 * edge_norm + 0.50 * chroma_norm,
            ]
        )

        raw_mask = np.where(combined >= 1.0, 255, 0).astype(np.uint8)

        if valid_mask is not None:
            if valid_mask.shape[:2] != (h, w):
                vm = cv2.resize(valid_mask, (w, h), interpolation=cv2.INTER_NEAREST)
            else:
                vm = valid_mask
            raw_mask = cv2.bitwise_and(raw_mask, vm)
        else:
            vm = None

        # Resolution-scaled morphology (open removes thin noise/shadow seams,
        # close consolidates solid object interiors)
        res_scale = max(0.5, math.sqrt((h * w) / (640.0 * 480.0)))
        open_sz = max(3, int(round(5 * res_scale)) | 1)
        close_sz = max(5, int(round(13 * res_scale)) | 1)

        open_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (open_sz, open_sz))
        close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_sz, close_sz))

        cleaned = cv2.morphologyEx(raw_mask, cv2.MORPH_OPEN, open_kernel)
        cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_CLOSE, close_kernel)

        if vm is not None:
            cleaned = cv2.bitwise_and(cleaned, vm)

        # Proportional contour area threshold (~460 px^2 at 640x480)
        min_contour_area = max(64, int(round(0.0015 * h * w)))
        contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        diff_mask = np.zeros((h, w), dtype=np.uint8)
        for contour in contours:
            if cv2.contourArea(contour) >= min_contour_area:
                cv2.drawContours(diff_mask, [contour], -1, 255, thickness=cv2.FILLED)

        if vm is not None:
            diff_mask = cv2.bitwise_and(diff_mask, vm)

        return diff_mask

    def analyze(
        self,
        ref_bgr: np.ndarray | None,
        frame_bgr: np.ndarray,
        zone: tuple[float, float, float, float] | Sequence[float],
        detector: BaseYoloDetector | None,
        enable_align: bool | None = None,
        conf: float | None = None,
    ) -> AnalysisResult:
        """Run full corridor inspection pipeline on ``frame_bgr`` against ``ref_bgr``."""
        t0 = time.perf_counter()
        use_align = self.enable_align if enable_align is None else bool(enable_align)
        detect_conf = self.ebike_conf if conf is None else float(conf)

        if frame_bgr is None or frame_bgr.size == 0:
            quality = QualityReport(
                ok=False,
                brightness=0.0,
                sharpness=0.0,
                alignment_ok=False,
                alignment_score=0.0,
                reason="too_dark",
            )
            return AnalysisResult(
                state="UNREADABLE",
                priority="P3_REVIEW",
                primary_label="Camera Unreadable",
                occupancy_ratio=0.0,
                quality=quality,
                detections=[],
                diff_mask=None,
                warped_frame=None,
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        h, w = frame_bgr.shape[:2]
        cur_gray = (
            cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
            if frame_bgr.ndim == 3
            else frame_bgr
        )
        px1, py1, px2, py2 = bbox_to_pixels(zone, w, h)
        if px2 <= px1 or py2 <= py1:
            px1, py1, px2, py2 = 0, 0, w, h

        # 1. Optical quality gate
        quality = self.check_quality(cur_gray)
        if not quality.ok:
            label = "Too Dark" if quality.reason == "too_dark" else "Too Blurry"
            return AnalysisResult(
                state="UNREADABLE",
                priority="P3_REVIEW",
                primary_label=label,
                occupancy_ratio=0.0,
                quality=quality,
                detections=[],
                diff_mask=None,
                warped_frame=frame_bgr,
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        # 2. Missing baseline reference handling
        if ref_bgr is None or ref_bgr.size == 0:
            detections = self._run_detector(detector, frame_bgr, detect_conf, (px1, py1, px2, py2))
            return AnalysisResult(
                state="NO_REF",
                priority="NONE",
                primary_label="No Reference",
                occupancy_ratio=0.0,
                quality=quality,
                detections=detections,
                diff_mask=None,
                warped_frame=frame_bgr,
                latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            )

        if ref_bgr.shape[0] != h or ref_bgr.shape[1] != w:
            ref_resized = cv2.resize(ref_bgr, (w, h), interpolation=cv2.INTER_LINEAR)
        else:
            ref_resized = ref_bgr
        ref_gray = (
            cv2.cvtColor(ref_resized, cv2.COLOR_BGR2GRAY)
            if ref_resized.ndim == 3
            else ref_resized
        )

        # 3. Frame alignment (explicit MISALIGNED on failure, never silent subtraction!)
        if use_align:
            warped_bgr, _warped_gray, valid_mask, align_score = self.align_frames(
                ref_gray, frame_bgr
            )
            if warped_bgr is None or valid_mask is None:
                quality.alignment_ok = False
                quality.alignment_score = 0.0
                quality.reason = "misaligned"
                return AnalysisResult(
                    state="MISALIGNED",
                    priority="P3_REVIEW",
                    primary_label="Camera Misaligned",
                    occupancy_ratio=0.0,
                    quality=quality,
                    detections=[],
                    diff_mask=None,
                    warped_frame=None,
                    latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                )
            quality.alignment_ok = True
            quality.alignment_score = align_score
        else:
            warped_bgr = frame_bgr
            valid_mask = np.full((h, w), 255, dtype=np.uint8)
            quality.alignment_ok = True
            quality.alignment_score = 1.0

        # 4. Baseline-diff mask on aligned frame
        diff_mask = self.compute_diff_mask(ref_resized, warped_bgr, valid_mask)

        # 5. Run YOLO detector on warped_bgr so bboxes align 100% with diff_mask
        detections = self._run_detector(detector, warped_bgr, detect_conf, (px1, py1, px2, py2))

        # 6. Conservative person masking (never erase pixels inside clutter/vehicle boxes)
        effective_diff = diff_mask.copy()
        protected_mask = np.zeros((h, w), dtype=np.uint8)
        for det in detections:
            if det.category in ("flammable", "non_flammable", "ebike", "bicycle"):
                bx1, by1, bx2, by2 = bbox_to_pixels(det.bbox, w, h)
                if bx2 > bx1 and by2 > by1:
                    protected_mask[by1:by2, bx1:bx2] = 255

        for det in detections:
            if det.category == "person":
                bx1, by1, bx2, by2 = bbox_to_pixels(det.bbox, w, h)
                if bx2 > bx1 and by2 > by1:
                    person_region = np.zeros((h, w), dtype=np.uint8)
                    person_region[by1:by2, bx1:bx2] = 255
                    # Keep any overlap with a protected vehicle intact
                    erase_region = cv2.bitwise_and(
                        person_region, cv2.bitwise_not(protected_mask)
                    )
                    effective_diff[erase_region > 0] = 0

        # 7. Zone occupancy ratio & overlap-gated classification
        zone_mask = np.zeros((h, w), dtype=np.uint8)
        zone_mask[py1:py2, px1:px2] = 255
        zone_valid = cv2.bitwise_and(zone_mask, valid_mask)

        valid_zone_area = int(np.count_nonzero(zone_valid))
        if valid_zone_area == 0:
            valid_zone_area = max(1, (px2 - px1) * (py2 - py1))

        diff_in_zone = cv2.bitwise_and(effective_diff, zone_valid)
        occupied_pixels = int(np.count_nonzero(diff_in_zone))
        occupancy_ratio = float(np.clip(occupied_pixels / valid_zone_area, 0.0, 1.0))

        # Check flammable / non_flammable / legacy e-bike & bicycle foreground overlap inside bbox ∩ zone
        confirmed_ebike: Detection | None = None
        confirmed_bicycle: Detection | None = None
        confirmed_flammable: Detection | None = None
        confirmed_non_flammable: Detection | None = None
        max_ebike_overlap_px = 0
        max_flam_overlap_px = 0

        for det in detections:
            if not det.in_zone or det.category not in (
                "flammable",
                "non_flammable",
                "ebike",
                "bicycle",
            ):
                continue
            bx1, by1, bx2, by2 = bbox_to_pixels(det.bbox, w, h)
            ix1, iy1 = max(bx1, px1), max(by1, py1)
            ix2, iy2 = min(bx2, px2), min(by2, py2)
            if ix2 <= ix1 or iy2 <= iy1:
                continue

            bbox_in_zone_area = max(1, (ix2 - ix1) * (iy2 - iy1))
            overlap_pixels = int(np.count_nonzero(diff_in_zone[iy1:iy2, ix1:ix2]))
            overlap_ratio = overlap_pixels / bbox_in_zone_area

            if overlap_ratio >= self.min_ebike_overlap:
                if det.category == "flammable":
                    if confirmed_flammable is None or det.confidence > confirmed_flammable.confidence:
                        confirmed_flammable = det
                        max_flam_overlap_px = max(max_flam_overlap_px, overlap_pixels)
                elif det.category == "non_flammable":
                    if (
                        confirmed_non_flammable is None
                        or det.confidence > confirmed_non_flammable.confidence
                    ):
                        confirmed_non_flammable = det
                elif det.category == "ebike":
                    if confirmed_ebike is None or det.confidence > confirmed_ebike.confidence:
                        confirmed_ebike = det
                        max_ebike_overlap_px = max(max_ebike_overlap_px, overlap_pixels)
                elif det.category == "bicycle":
                    if (
                        confirmed_bicycle is None
                        or det.confidence > confirmed_bicycle.confidence
                    ):
                        confirmed_bicycle = det

        min_ebike_pixels = max(64, int(round(0.0015 * h * w)))
        has_person_in_zone = any(d.category == "person" and d.in_zone for d in detections)

        if confirmed_flammable is not None and (
            occupancy_ratio >= self.min_area_frac or max_flam_overlap_px >= min_ebike_pixels
        ):
            state = "BLOCKED"
            priority = "P1_FLAMMABLE"
            primary_label = "Flammable"
        elif confirmed_ebike is not None and (
            occupancy_ratio >= self.min_area_frac or max_ebike_overlap_px >= min_ebike_pixels
        ):
            state = "BLOCKED"
            priority = "P1_FLAMMABLE"
            primary_label = "E-bike"
        elif occupancy_ratio >= self.min_area_frac:
            state = "BLOCKED"
            priority = "P2_OBSTACLE"
            if confirmed_non_flammable is not None:
                primary_label = "Non-Flammable"
            elif confirmed_bicycle is not None:
                primary_label = "Bicycle"
            else:
                primary_label = "Obstacle"
        else:
            state = "CLEAR"
            priority = "NONE"
            primary_label = "Person Passing" if has_person_in_zone else "Clear"

        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return AnalysisResult(
            state=state,
            priority=priority,
            primary_label=primary_label,
            occupancy_ratio=round(occupancy_ratio, 4),
            quality=quality,
            detections=detections,
            diff_mask=effective_diff,
            warped_frame=warped_bgr,
            latency_ms=latency_ms,
        )

    @staticmethod
    def _fast_gaussian_large(img_f32: np.ndarray, sigma: float) -> np.ndarray:
        """Compute large-sigma Gaussian blur via half-res pyramid (~10x faster on ARM/CPU)."""
        h, w = img_f32.shape[:2]
        if h >= 120 and w >= 120 and sigma >= 12.0:
            small = cv2.resize(
                img_f32, (max(1, w // 2), max(1, h // 2)), interpolation=cv2.INTER_AREA
            )
            blurred = cv2.GaussianBlur(small, (0, 0), sigmaX=sigma * 0.5)
            return cv2.resize(blurred, (w, h), interpolation=cv2.INTER_LINEAR)
        return cv2.GaussianBlur(img_f32, (0, 0), sigmaX=sigma)

    @staticmethod
    def _run_detector(
        detector: BaseYoloDetector | None,
        frame_bgr: np.ndarray,
        conf: float,
        zone_px: tuple[int, int, int, int],
    ) -> list[Detection]:
        if detector is None:
            return []

        h, w = frame_bgr.shape[:2]
        px1, py1, px2, py2 = zone_px

        try:
            raw_detections = detector.detect(frame_bgr, conf=conf)
        except Exception as exc:  # pragma: no cover - defensive runtime shield
            logger.warning("YOLO detector failed cleanly: %s", exc)
            return []

        annotated: list[Detection] = []
        for det in raw_detections:
            nb = normalize_bbox(det.bbox, w, h)
            bx1, by1, bx2, by2 = bbox_to_pixels(nb, w, h)
            ix1, iy1 = max(bx1, px1), max(by1, py1)
            ix2, iy2 = min(bx2, px2), min(by2, py2)
            inter_area = max(0, ix2 - ix1) * max(0, iy2 - iy1)
            box_area = max(1, (bx2 - bx1) * (by2 - by1))
            in_zone = (inter_area / box_area) >= 0.10

            annotated.append(
                Detection(
                    label=det.label,
                    confidence=round(float(det.confidence), 4),
                    bbox=nb,
                    category=det.category,
                    in_zone=in_zone,
                )
            )
        return annotated


__all__ = [
    "AnalysisResult",
    "BaselineDiffAnalyzer",
    "Detection",
    "QualityReport",
    "bbox_to_pixels",
    "normalize_bbox",
]
