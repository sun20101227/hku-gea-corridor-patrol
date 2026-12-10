"""Computer vision modules for HKU GEA Corridor Flammable Patrol V3."""

from __future__ import annotations

from .baseline_diff import (
    AnalysisResult,
    BaselineDiffAnalyzer,
    Detection,
    QualityReport,
    bbox_to_pixels,
    normalize_bbox,
)
from .hazard_scoring import (
    FLAMMABLE_COEFF,
    LOCATION_COEFF_DEFAULTS,
    CrossRoundTracker,
    TrackedHazard,
    compute_hazard_score,
    compute_polygon_overlap_pct,
    compute_round_coeff,
    obstruction_threshold_pct,
)
from .spot_matcher import (
    FrameStabilityGate,
    SpotMatcher,
    SpotMatchResult,
    SpotRef,
)
from .yolo_detector import (
    BaseYoloDetector,
    MockYoloDetector,
    UltralyticsYoloDetector,
    create_detector,
    detector_status,
    default_yolo_imgsz,
    render_overlay,
    resolve_yolo_imgsz,
)

__all__ = [
    "AnalysisResult",
    "BaseYoloDetector",
    "BaselineDiffAnalyzer",
    "CrossRoundTracker",
    "Detection",
    "FLAMMABLE_COEFF",
    "FrameStabilityGate",
    "LOCATION_COEFF_DEFAULTS",
    "MockYoloDetector",
    "QualityReport",
    "SpotMatchResult",
    "SpotMatcher",
    "SpotRef",
    "TrackedHazard",
    "UltralyticsYoloDetector",
    "bbox_to_pixels",
    "compute_hazard_score",
    "compute_polygon_overlap_pct",
    "compute_round_coeff",
    "obstruction_threshold_pct",
    "create_detector",
    "detector_status",
    "default_yolo_imgsz",
    "normalize_bbox",
    "render_overlay",
    "resolve_yolo_imgsz",
]
