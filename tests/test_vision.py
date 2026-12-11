"""Comprehensive verification suite for backend.vision (all 6 CV bug fixes + overlays).

Runs cleanly via ``python -m unittest tests/test_vision.py`` or ``pytest``.
"""

from __future__ import annotations

import math
import unittest
from typing import Any

import cv2
import numpy as np

from backend.hardware.camera_capture import SyntheticCorridorCamera
from backend.vision import (
    AnalysisResult,
    BaseYoloDetector,
    BaselineDiffAnalyzer,
    CrossRoundTracker,
    Detection,
    FLAMMABLE_COEFF,
    FrameStabilityGate,
    LOCATION_COEFF_DEFAULTS,
    MockYoloDetector,
    QualityReport,
    SpotMatcher,
    SpotMatchResult,
    SpotRef,
    TrackedHazard,
    UltralyticsYoloDetector,
    compute_hazard_score,
    compute_polygon_overlap_pct,
    compute_round_coeff,
    obstruction_threshold_pct,
    create_detector,
    default_yolo_imgsz,
    render_overlay,
    resolve_yolo_imgsz,
)
from backend.vision.yolo_detector import _classify_label, _deduplicate_detections

DEFAULT_ZONE = (0.18, 0.38, 0.82, 0.94)


class _SpyDetector(BaseYoloDetector):
    """Test double that records the exact frame passed into detect()."""

    def __init__(self, detections: list[Detection] | None = None) -> None:
        self._detections = list(detections or [])
        self.last_frame: np.ndarray | None = None
        self.call_count: int = 0

    @property
    def is_simulated(self) -> bool:
        return True

    def detect(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        self.last_frame = frame_bgr.copy()
        self.call_count += 1
        return [d for d in self._detections if d.confidence >= conf]


def _make_textured_corridor(w: int = 640, h: int = 480) -> np.ndarray:
    """Create a deterministic textured corridor-like BGR scene with rich ORB features."""
    rng = np.random.default_rng(42)
    img = np.full((h, w, 3), (175, 178, 182), dtype=np.uint8)

    # Architectural floor tile grid & wall trim for abundant ORB corners
    for x in range(20, w, 40):
        cv2.line(img, (x, 0), (x, h), (135, 138, 142), 1)
    for y in range(20, h, 36):
        cv2.line(img, (0, y), (w, y), (140, 143, 148), 1)

    # High-contrast wall posters / fire safety signs outside ROI (top & sides)
    cv2.rectangle(img, (35, 30), (165, 145), (235, 238, 240), cv2.FILLED)
    cv2.rectangle(img, (35, 30), (165, 145), (55, 60, 68), 2)
    cv2.putText(img, "FIRE EXIT", (45, 78), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (35, 140, 45), 2)
    cv2.putText(img, "FLOOR 03", (48, 118), cv2.FONT_HERSHEY_SIMPLEX, 0.60, (45, 48, 55), 2)

    cv2.rectangle(img, (455, 35), (605, 150), (228, 232, 236), cv2.FILLED)
    cv2.rectangle(img, (455, 35), (605, 150), (60, 64, 70), 2)
    cv2.putText(img, "NO E-BIKE", (465, 82), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (40, 45, 210), 2)
    cv2.circle(img, (530, 118), 18, (45, 50, 200), 3)
    cv2.line(img, (518, 106), (542, 130), (45, 50, 200), 3)

    # Crisp corner markers along side walls
    for cx, cy in ((50, 220), (85, 310), (565, 225), (595, 320), (300, 65), (360, 110)):
        cv2.rectangle(img, (cx - 14, cy - 14), (cx + 14, cy + 14), (95, 100, 108), 2)
        cv2.line(img, (cx - 10, cy), (cx + 10, cy), (70, 75, 82), 2)
        cv2.line(img, (cx, cy - 10), (cx, cy + 10), (70, 75, 82), 2)

    # Subtle realistic camera grain
    noise = rng.integers(-3, 4, size=img.shape, dtype=np.int16)
    img = np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    return img


def _warp_sim_transform(
    img: np.ndarray, angle_deg: float = 0.0, scale: float = 1.0, tx: float = 0.0, ty: float = 0.0
) -> np.ndarray:
    h, w = img.shape[:2]
    mat = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle_deg, scale)
    mat[0, 2] += tx
    mat[1, 2] += ty
    return cv2.warpAffine(img, mat, (w, h), borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))


class TestVisionFixes(unittest.TestCase):
    def setUp(self) -> None:
        self.analyzer = BaselineDiffAnalyzer(
            min_brightness=35.0,
            min_sharpness=25.0,
            min_area_frac=0.03,
            min_ebike_overlap=0.15,
            enable_align=True,
        )
        self.ref_bgr = _make_textured_corridor()

    # ------------------------------------------------------------------
    # Bug 1: Alignment validation & explicit MISALIGNED failure
    # ------------------------------------------------------------------
    def test_failed_alignment_excessive_rotation_returns_misaligned(self) -> None:
        rotated = _warp_sim_transform(self.ref_bgr, angle_deg=24.0)
        ref_gray = cv2.cvtColor(self.ref_bgr, cv2.COLOR_BGR2GRAY)
        wbgr, wgray, vmask, score = self.analyzer.align_frames(ref_gray, rotated)
        self.assertIsNone(wbgr)
        self.assertIsNone(wgray)
        self.assertIsNone(vmask)
        self.assertEqual(score, 0.0)

        res = self.analyzer.analyze(self.ref_bgr, rotated, DEFAULT_ZONE, detector=None)
        self.assertEqual(res.state, "MISALIGNED")
        self.assertEqual(res.priority, "P3_REVIEW")
        self.assertFalse(res.quality.alignment_ok)
        self.assertEqual(res.quality.alignment_score, 0.0)
        self.assertIsNone(res.diff_mask)

    def test_failed_alignment_excessive_shift_returns_misaligned(self) -> None:
        shifted = _warp_sim_transform(self.ref_bgr, tx=150.0)  # > 15% of 640px
        res = self.analyzer.analyze(self.ref_bgr, shifted, DEFAULT_ZONE, detector=None)
        self.assertEqual(res.state, "MISALIGNED")
        self.assertFalse(res.quality.alignment_ok)

    def test_failed_alignment_excessive_scale_returns_misaligned(self) -> None:
        zoomed = _warp_sim_transform(self.ref_bgr, scale=1.28)  # > 1.12
        res = self.analyzer.analyze(self.ref_bgr, zoomed, DEFAULT_ZONE, detector=None)
        self.assertEqual(res.state, "MISALIGNED")
        self.assertFalse(res.quality.alignment_ok)

    # ------------------------------------------------------------------
    # Bug 2: Color+gray warp + 24px valid-mask border erosion (no G25 bleed)
    # ------------------------------------------------------------------
    def test_valid_alignment_erodes_black_border_and_prevents_bleed(self) -> None:
        jittered = _warp_sim_transform(self.ref_bgr, angle_deg=3.0, scale=1.02, tx=14.0, ty=-10.0)
        ref_gray = cv2.cvtColor(self.ref_bgr, cv2.COLOR_BGR2GRAY)
        wbgr, wgray, vmask, score = self.analyzer.align_frames(ref_gray, jittered)

        self.assertIsNotNone(wbgr)
        self.assertIsNotNone(wgray)
        self.assertIsNotNone(vmask)
        self.assertGreater(score, 0.45)

        # Verify border created by tx=+14 (on left when warped back, or right edge) is eroded >= 24px
        assert vmask is not None
        assert wbgr is not None
        # Where frame was shifted +14 in x, warping back introduces black band on right edge
        self.assertEqual(int(vmask[240, -1]), 0)
        self.assertEqual(int(vmask[240, -24]), 0)

        res = self.analyzer.analyze(self.ref_bgr, jittered, DEFAULT_ZONE, detector=None)
        self.assertEqual(res.state, "CLEAR")
        self.assertTrue(res.quality.alignment_ok)
        self.assertLess(res.occupancy_ratio, 0.01)

    # ------------------------------------------------------------------
    # Bug 3: Optical quality gate (brightness & sharpness)
    # ------------------------------------------------------------------
    def test_check_quality_too_dark_and_too_blurry(self) -> None:
        dark = np.full((480, 640, 3), 12, dtype=np.uint8)
        q_dark = self.analyzer.check_quality(cv2.cvtColor(dark, cv2.COLOR_BGR2GRAY))
        self.assertFalse(q_dark.ok)
        self.assertEqual(q_dark.reason, "too_dark")

        res_dark = self.analyzer.analyze(self.ref_bgr, dark, DEFAULT_ZONE, detector=None)
        self.assertEqual(res_dark.state, "UNREADABLE")
        self.assertEqual(res_dark.priority, "P3_REVIEW")

        blurry = cv2.GaussianBlur(self.ref_bgr, (51, 51), 0)
        q_blur = self.analyzer.check_quality(cv2.cvtColor(blurry, cv2.COLOR_BGR2GRAY))
        self.assertFalse(q_blur.ok)
        self.assertEqual(q_blur.reason, "too_blurry")

        res_blur = self.analyzer.analyze(self.ref_bgr, blurry, DEFAULT_ZONE, detector=None)
        self.assertEqual(res_blur.state, "UNREADABLE")
        self.assertEqual(res_blur.priority, "P3_REVIEW")

    # ------------------------------------------------------------------
    # Bug 4: Same-luminance brown box caught via Lab chroma & shadow immunity
    # ------------------------------------------------------------------
    def test_same_luminance_brown_cardboard_box_detected(self) -> None:
        cur = self.ref_bgr.copy()
        # Match exact Lab luminance L of corridor floor (~182) with warm cardboard chromaticity!
        floor_lab = cv2.cvtColor(cur[300:301, 300:301], cv2.COLOR_BGR2LAB)[0, 0]
        box_lab = np.array([[[floor_lab[0], 140, 162]]], dtype=np.uint8)  # same L, warm brown a/b
        box_bgr = tuple(int(c) for c in cv2.cvtColor(box_lab, cv2.COLOR_LAB2BGR)[0, 0])

        cv2.rectangle(cur, (240, 270), (400, 410), box_bgr, cv2.FILLED)

        res = self.analyzer.analyze(self.ref_bgr, cur, DEFAULT_ZONE, detector=None)
        self.assertEqual(res.state, "BLOCKED")
        self.assertEqual(res.priority, "P2_OBSTACLE")
        self.assertEqual(res.primary_label, "Obstacle")
        self.assertGreater(res.occupancy_ratio, 0.12)

    def test_hard_diagonal_shadow_and_uniform_dimming_stay_clear(self) -> None:
        h, w = self.ref_bgr.shape[:2]
        # 1) Sharp diagonal 50% shadow across floor
        yy, xx = np.mgrid[0:h, 0:w]
        shadow_region = (xx * 0.75 + yy * 0.65) > 420
        cur_shadow = self.ref_bgr.copy().astype(np.float32)
        cur_shadow[shadow_region] *= 0.52
        cur_shadow_u8 = np.clip(cur_shadow, 0, 255).astype(np.uint8)

        res_shadow = self.analyzer.analyze(self.ref_bgr, cur_shadow_u8, DEFAULT_ZONE, detector=None)
        self.assertEqual(res_shadow.state, "CLEAR")
        self.assertLess(res_shadow.occupancy_ratio, 0.02)

        # 2) Global hallway dimming (65% brightness, still well above min_brightness=35)
        cur_dim = np.clip(self.ref_bgr.astype(np.float32) * 0.65, 0, 255).astype(np.uint8)
        res_dim = self.analyzer.analyze(self.ref_bgr, cur_dim, DEFAULT_ZONE, detector=None)
        self.assertEqual(res_dim.state, "CLEAR")
        self.assertLess(res_dim.occupancy_ratio, 0.01)

    # ------------------------------------------------------------------
    # Bug 5: Detector runs on warped_bgr + conservative person masking
    # ------------------------------------------------------------------
    def test_detector_runs_on_warped_frame_not_raw(self) -> None:
        jittered = _warp_sim_transform(self.ref_bgr, angle_deg=2.5, tx=10.0, ty=-8.0)
        spy = _SpyDetector()
        res = self.analyzer.analyze(self.ref_bgr, jittered, DEFAULT_ZONE, detector=spy)
        self.assertEqual(spy.call_count, 1)
        self.assertIsNotNone(spy.last_frame)
        self.assertIsNotNone(res.warped_frame)
        assert spy.last_frame is not None and res.warped_frame is not None
        self.assertTrue(np.array_equal(spy.last_frame, res.warped_frame))
        self.assertFalse(np.array_equal(spy.last_frame, jittered))

    def test_conservative_person_masking_ignores_walker_but_protects_ebike(self) -> None:
        # Case A: Walking person alone inside ROI -> CLEAR
        cur_person = self.ref_bgr.copy()
        cv2.rectangle(cur_person, (270, 210), (350, 420), (45, 65, 130), cv2.FILLED)
        person_det = Detection(
            label="Person",
            confidence=0.92,
            bbox=(270 / 640.0, 210 / 480.0, 350 / 640.0, 420 / 480.0),
            category="person",
        )
        res_p = self.analyzer.analyze(
            self.ref_bgr, cur_person, DEFAULT_ZONE, detector=_SpyDetector([person_det])
        )
        self.assertEqual(res_p.state, "CLEAR")
        self.assertEqual(res_p.primary_label, "Person Passing")

        # Case B: Person standing overlapping with an e-bike -> e-bike NOT erased!
        cur_both = cur_person.copy()
        cv2.rectangle(cur_both, (320, 260), (470, 420), (30, 35, 195), cv2.FILLED)
        ebike_det = Detection(
            label="E-bike",
            confidence=0.91,
            bbox=(320 / 640.0, 260 / 480.0, 470 / 640.0, 420 / 480.0),
            category="ebike",
        )
        res_both = self.analyzer.analyze(
            self.ref_bgr, cur_both, DEFAULT_ZONE, detector=_SpyDetector([person_det, ebike_det])
        )
        self.assertEqual(res_both.state, "BLOCKED")
        self.assertEqual(res_both.priority, "P1_FLAMMABLE")

    # ------------------------------------------------------------------
    # Bug 6: E-bike overlap >= 0.15 gate (rejects 1-pixel false positives!)
    # ------------------------------------------------------------------
    def test_ebike_requires_overlap_ratio_not_single_pixel(self) -> None:
        # Inject tiny 6x6 speckle (well below 15% of a 160x160 e-bike box)
        cur = self.ref_bgr.copy()
        cv2.rectangle(cur, (300, 300), (306, 306), (10, 10, 240), cv2.FILLED)

        false_ebike = Detection(
            label="E-bike",
            confidence=0.88,
            bbox=(0.35, 0.50, 0.65, 0.85),
            category="ebike",
        )
        res = self.analyzer.analyze(
            self.ref_bgr, cur, DEFAULT_ZONE, detector=_SpyDetector([false_ebike])
        )
        self.assertEqual(res.state, "CLEAR")
        self.assertEqual(res.priority, "NONE")

        # Now place an actual e-bike object filling >40% of the bbox
        cur_real = self.ref_bgr.copy()
        cv2.rectangle(cur_real, (235, 250), (405, 400), (30, 40, 200), cv2.FILLED)
        cv2.circle(cur_real, (265, 395), 24, (20, 20, 20), cv2.FILLED)
        cv2.circle(cur_real, (375, 395), 24, (20, 20, 20), cv2.FILLED)

        res_real = self.analyzer.analyze(
            self.ref_bgr, cur_real, DEFAULT_ZONE, detector=_SpyDetector([false_ebike])
        )
        self.assertEqual(res_real.state, "BLOCKED")
        self.assertEqual(res_real.priority, "P1_FLAMMABLE")
        self.assertEqual(res_real.primary_label, "E-bike")

    # ------------------------------------------------------------------
    # End-to-End Integration with SyntheticCorridorCamera (all 8 scenarios!)
    # ------------------------------------------------------------------
    def test_synthetic_corridor_camera_all_scenarios(self) -> None:
        cam = SyntheticCorridorCamera(width=640, height=480)
        cam.start()
        try:
            cam.set_sim_pose(2048, 2048)
            cam.set_sim_scenario("clear")
            ok, ref_frame = cam.read()
            self.assertTrue(ok and ref_frame is not None)
            assert ref_frame is not None

            detector = create_detector(camera=cam, force_sim=True)
            self.assertIsInstance(detector, MockYoloDetector)
            self.assertTrue(detector.is_simulated)

            # NO_REF check
            res_noref = self.analyzer.analyze(None, ref_frame, DEFAULT_ZONE, detector)
            self.assertEqual(res_noref.state, "NO_REF")

            # Check all 8 scenarios against baseline
            expected = {
                "clear": ("CLEAR", "NONE"),
                "box": ("BLOCKED", "P2_OBSTACLE"),
                "ebike": ("BLOCKED", "P1_FLAMMABLE"),
                "bicycle": ("BLOCKED", "P2_OBSTACLE"),
                "person": ("CLEAR", "NONE"),
                "occluded": ("UNREADABLE", "P3_REVIEW"),
                "hard_shadow": ("CLEAR", "NONE"),
            }
            for scenario, (exp_state, exp_prio) in expected.items():
                cam.set_sim_scenario(scenario)
                ok, frame = cam.read()
                self.assertTrue(ok and frame is not None)
                assert frame is not None

                res = self.analyzer.analyze(ref_frame, frame, DEFAULT_ZONE, detector)
                self.assertEqual(
                    res.state,
                    exp_state,
                    msg=f"scenario={scenario} got state={res.state} occ={res.occupancy_ratio} q={res.quality}",
                )
                self.assertEqual(
                    res.priority,
                    exp_prio,
                    msg=f"scenario={scenario} got prio={res.priority} label={res.primary_label}",
                )
                if scenario == "bicycle":
                    self.assertEqual(res.primary_label, "Bicycle")
                for det in res.detections:
                    for coord in det.bbox:
                        self.assertGreaterEqual(coord, 0.0)
                        self.assertLessEqual(coord, 1.0)

            # dim_light: either UNREADABLE (if below min_brightness) or CLEAR (never false BLOCKED!)
            cam.set_sim_scenario("dim_light")
            ok, dim_frame = cam.read()
            self.assertTrue(ok and dim_frame is not None)
            assert dim_frame is not None
            res_dim = self.analyzer.analyze(ref_frame, dim_frame, DEFAULT_ZONE, detector)
            self.assertIn(res_dim.state, ("UNREADABLE", "CLEAR"))
        finally:
            cam.stop()

    # ------------------------------------------------------------------
    # Overlay Renderer Modes ("raw", "diff", "hud")
    # ------------------------------------------------------------------
    def test_render_overlay_modes(self) -> None:
        cam = SyntheticCorridorCamera(width=640, height=480)
        cam.start()
        try:
            cam.set_sim_pose(1500, 2100)
            cam.set_sim_scenario("clear")
            _, ref = cam.read()
            cam.set_sim_scenario("ebike")
            _, frame = cam.read()
            assert ref is not None and frame is not None

            det = create_detector(camera=cam, force_sim=True)
            res = self.analyzer.analyze(ref, frame, DEFAULT_ZONE, det)
            self.assertEqual(res.state, "BLOCKED")
            self.assertEqual(res.priority, "P1_FLAMMABLE")

            spot_bilingual = "F3-A Elevator Lobby / 电梯前室"
            raw_out = render_overlay(frame, res, DEFAULT_ZONE, mode="raw", spot_name=spot_bilingual)
            diff_out = render_overlay(frame, res, DEFAULT_ZONE, mode="diff", spot_name=spot_bilingual)
            hud_out = render_overlay(frame, res, DEFAULT_ZONE, mode="hud", spot_name=spot_bilingual)
            hud_banner_out = render_overlay(
                frame, res, DEFAULT_ZONE, mode="hud", spot_name=spot_bilingual, show_banner=True
            )

            self.assertEqual(raw_out.shape, frame.shape)
            self.assertEqual(diff_out.shape, frame.shape)
            self.assertEqual(hud_out.shape, frame.shape)
            self.assertEqual(hud_banner_out.shape, frame.shape)
            self.assertTrue(np.array_equal(raw_out, frame))
            self.assertIsNot(raw_out, frame)  # clean copy, no mutation
            self.assertFalse(np.array_equal(diff_out, frame))
            self.assertFalse(np.array_equal(hud_out, frame))
            # Default show_banner=False keeps top strip clean (no duplicate OpenCV bar behind React Dynamic Island)
            self.assertTrue(np.array_equal(hud_out[:36, :], frame[:36, :]))
            # Optional show_banner=True draws frosted top banner cleanly
            self.assertFalse(np.array_equal(hud_banner_out[:36, :], frame[:36, :]))
            # Diff backdrop should be noticeably darker outside active regions
            self.assertLess(float(np.mean(diff_out)), float(np.mean(frame)))
        finally:
            cam.stop()

    # ------------------------------------------------------------------
    # V2: HKU Workshop Part 3 Helmet Model Classes & Configurable imgsz
    # ------------------------------------------------------------------
    def test_v2_workshop_helmet_class_mapping(self) -> None:
        # Negative helmet / head classes MUST resolve to NO HELMET (never HELMET DETECTED!)
        for raw in ("head", "no_helmet", "no-helmet", "NO HELMET", "without_helmet", "bare_head"):
            cat, lbl = _classify_label(raw)
            self.assertEqual((cat, lbl), ("person", "NO HELMET"), msg=f"raw={raw!r}")

        for raw in ("helmet", "HELMET DETECTED", "with_helmet", "safety_helmet", "hardhat"):
            cat, lbl = _classify_label(raw)
            self.assertEqual((cat, lbl), ("person", "HELMET DETECTED"), msg=f"raw={raw!r}")

        # Corridor classes remain completely intact
        self.assertEqual(_classify_label("e-bike"), ("ebike", "E-bike"))
        self.assertEqual(_classify_label("ebike"), ("ebike", "E-bike"))
        self.assertEqual(_classify_label("bicycle"), ("bicycle", "Bicycle"))
        self.assertEqual(_classify_label("person"), ("person", "Person"))

    def test_v2_ultralytics_extract_results_and_mock_helmet_compatibility(self) -> None:
        class _FakeTensor:
            def __init__(self, arr: np.ndarray) -> None:
                self._arr = arr

            def cpu(self) -> "_FakeTensor":
                return self

            def numpy(self) -> np.ndarray:
                return self._arr

        class _FakeBoxes:
            def __init__(self) -> None:
                self.xyxy = _FakeTensor(
                    np.array([[160.0, 120.0, 280.0, 260.0], [340.0, 140.0, 440.0, 260.0]])
                )
                self.conf = _FakeTensor(np.array([0.91, 0.88]))
                self.cls = _FakeTensor(np.array([0, 1]))

            def __len__(self) -> int:
                return 2

        class _FakeResult:
            names = {0: "head", 1: "helmet"}
            boxes = _FakeBoxes()

        extracted = UltralyticsYoloDetector._extract_results([_FakeResult()], width=640, height=480)
        self.assertEqual(len(extracted), 2)
        self.assertEqual(extracted[0].category, "person")
        self.assertEqual(extracted[0].label, "NO HELMET")
        self.assertEqual(extracted[1].category, "person")
        self.assertEqual(extracted[1].label, "HELMET DETECTED")
        for det in extracted:
            for c in det.bbox:
                self.assertGreaterEqual(c, 0.0)
                self.assertLessEqual(c, 1.0)

        # MockYoloDetector also normalizes raw helmet ground-truth boxes cleanly
        class _FakeHelmetCam:
            is_simulated = True

            def get_ground_truth_boxes(self) -> list[dict[str, Any]]:
                return [
                    {"category": "no_helmet", "label": "no_helmet", "bbox": [0.25, 0.42, 0.45, 0.72]},
                    {"category": "helmet", "label": "helmet", "bbox": [0.55, 0.42, 0.72, 0.72]},
                ]

        mock_det = create_detector(camera=_FakeHelmetCam(), force_sim=True, yolo_imgsz=416)  # type: ignore[arg-type]
        self.assertEqual(mock_det.imgsz, 416)  # type: ignore[attr-defined]
        dets = mock_det.detect(self.ref_bgr, conf=0.40)
        labels = {d.label for d in dets}
        self.assertEqual(labels, {"NO HELMET", "HELMET DETECTED"})
        self.assertTrue(all(d.category == "person" for d in dets))

        # Analyze & HUD overlay with helmet detections runs cleanly without false corridor block
        res = self.analyzer.analyze(self.ref_bgr, self.ref_bgr.copy(), DEFAULT_ZONE, mock_det)
        self.assertEqual(res.state, "CLEAR")
        self.assertEqual({d.label for d in res.detections}, {"NO HELMET", "HELMET DETECTED"})
        hud = render_overlay(self.ref_bgr, res, DEFAULT_ZONE, mode="hud", spot_name="F3-A")
        self.assertEqual(hud.shape, self.ref_bgr.shape)

    def test_v2_configurable_yolo_imgsz_arm_vs_x86(self) -> None:
        self.assertEqual(default_yolo_imgsz("aarch64"), 416)
        self.assertEqual(default_yolo_imgsz("armv7l"), 416)
        self.assertEqual(default_yolo_imgsz("arm64"), 416)
        self.assertEqual(default_yolo_imgsz("x86_64"), 640)
        self.assertEqual(default_yolo_imgsz("AMD64"), 640)

        self.assertEqual(resolve_yolo_imgsz(None, "aarch64"), 416)
        self.assertEqual(resolve_yolo_imgsz(None, "x86_64"), 640)
        self.assertEqual(resolve_yolo_imgsz(0, "aarch64"), 416)
        self.assertEqual(resolve_yolo_imgsz(320, "x86_64"), 320)
        self.assertEqual(resolve_yolo_imgsz(128, "aarch64"), 128)

        det_explicit = create_detector(force_sim=True, yolo_imgsz=416)
        self.assertEqual(det_explicit.imgsz, 416)  # type: ignore[attr-defined]
        self.assertEqual(det_explicit.yolo_imgsz, 416)  # type: ignore[attr-defined]

        det_imgsz = create_detector(force_sim=True, imgsz=320)
        self.assertEqual(det_imgsz.imgsz, 320)  # type: ignore[attr-defined]

    def test_v2_dedup_preserves_helmet_labels_over_coco_person(self) -> None:
        # Close-up overlap (IoU > 0.80): higher-confidence COCO Person MUST NOT
        # suppress HELMET DETECTED or NO HELMET!
        coco_person = Detection(
            label="Person",
            confidence=0.96,
            bbox=(0.20, 0.15, 0.60, 0.75),
            category="person",
        )
        helmet_ok = Detection(
            label="HELMET DETECTED",
            confidence=0.78,
            bbox=(0.21, 0.16, 0.59, 0.73),
            category="person",
        )
        kept_safe = _deduplicate_detections([coco_person, helmet_ok], iou_thresh=0.60)
        self.assertEqual({d.label for d in kept_safe}, {"Person", "HELMET DETECTED"})

        no_helmet = Detection(
            label="NO HELMET",
            confidence=0.81,
            bbox=(0.21, 0.16, 0.59, 0.73),
            category="person",
        )
        kept_violator = _deduplicate_detections([coco_person, no_helmet], iou_thresh=0.60)
        self.assertEqual({d.label for d in kept_violator}, {"Person", "NO HELMET"})

        # Contradictory helmet vs no-helmet on the exact same head still dedupes
        # to the higher-confidence helmet-model prediction.
        weak_helmet = Detection(
            label="HELMET DETECTED",
            confidence=0.52,
            bbox=(0.22, 0.17, 0.58, 0.72),
            category="person",
        )
        kept_conflict = _deduplicate_detections(
            [coco_person, no_helmet, weak_helmet], iou_thresh=0.60
        )
        self.assertEqual({d.label for d in kept_conflict}, {"Person", "NO HELMET"})

        # Duplicate generic COCO Person boxes still dedupe cleanly
        dup_person = Detection(
            label="Person",
            confidence=0.72,
            bbox=(0.21, 0.16, 0.59, 0.74),
            category="person",
        )
        kept_persons = _deduplicate_detections([coco_person, dup_person], iou_thresh=0.60)
        self.assertEqual(len(kept_persons), 1)
        self.assertAlmostEqual(kept_persons[0].confidence, 0.96)

    # ------------------------------------------------------------------
    # V3: Flammable Hazard Scoring, Cross-Round IoU Tracker, SpotMatcher
    # ------------------------------------------------------------------
    def test_v3_hazard_score_exact_formula_and_polygon_overlap(self) -> None:
        self.assertEqual(FLAMMABLE_COEFF, {"flammable": 2.0, "non_flammable": 0.2, "unknown": 1.0})
        self.assertEqual(LOCATION_COEFF_DEFAULTS, {"A": 3.0, "B": 3.0, "C": 1.0})

        self.assertEqual(compute_round_coeff(1), 1.0)
        self.assertEqual(compute_round_coeff(2), 1.5)
        self.assertEqual(compute_round_coeff(3), 2.0)
        self.assertEqual(compute_round_coeff(9), 2.0)

        # Exact §5.3 examples: cardboard box 13% at A (loc=3)
        self.assertEqual(compute_hazard_score("flammable", 13.0, 3.0, 1), 7.8)
        self.assertEqual(compute_hazard_score("flammable", 13.0, 3.0, 2), 11.7)
        self.assertEqual(compute_hazard_score("flammable", 13.0, 3.0, 3), 15.6)

        # Same-size metal chair 13% at A (loc=3)
        self.assertEqual(compute_hazard_score("non_flammable", 13.0, 3.0, 1), 0.78)
        self.assertEqual(compute_hazard_score("non_flammable", 13.0, 3.0, 2), 1.17)
        self.assertEqual(compute_hazard_score("non_flammable", 13.0, 3.0, 3), 1.56)

        # Unknown item ("认不出", coeff=1.0)
        self.assertEqual(compute_hazard_score("unknown", 13.0, 3.0, 1), 3.9)
        self.assertEqual(compute_hazard_score("unknown", 13.0, 3.0, 3), 7.8)

        # Analytical polygon overlap checks
        rect_poly = [(0.2, 0.4), (0.8, 0.4), (0.8, 0.9), (0.2, 0.9)]  # area = 0.6 * 0.5 = 0.30
        self.assertAlmostEqual(compute_polygon_overlap_pct((0.2, 0.4, 0.8, 0.9), rect_poly), 100.0, places=1)
        self.assertAlmostEqual(compute_polygon_overlap_pct((0.2, 0.4, 0.5, 0.9), rect_poly), 50.0, places=1)
        self.assertAlmostEqual(compute_polygon_overlap_pct((0.0, 0.0, 0.1, 0.1), rect_poly), 0.0, places=2)

        # Trapezoid safety polygon
        trap_poly = [(0.18, 0.42), (0.82, 0.42), (0.88, 0.92), (0.12, 0.92)]
        mid_occ = compute_polygon_overlap_pct((0.40, 0.55, 0.60, 0.80), trap_poly)
        self.assertGreater(mid_occ, 10.0)
        self.assertLess(mid_occ, 20.0)

    def test_v3_cross_round_tracker_persistence_sound_alert_and_unknown_diff(self) -> None:
        tracker = CrossRoundTracker()
        poly = [(0.2, 0.4), (0.8, 0.4), (0.8, 0.9), (0.2, 0.9)]  # area = 0.30
        # Box of area 0.039 inside poly -> 0.039 / 0.30 = 13.0% occupancy!
        box_13pct = (0.40, 0.55, 0.595, 0.75)  # 0.195 * 0.20 = 0.039 -> exact 13.0%
        flam_det = Detection(label="Flammable", confidence=0.92, bbox=box_13pct, category="flammable", in_zone=True)

        # Round 1: score=7.8, rounds_present=1 -> sound_alert MUST be False
        r1 = tracker.update_spot("A", "楼梯口 / Stairwell", 3.0, [flam_det], None, poly, "2026-12-10T10:00:00Z")
        self.assertEqual(len(r1), 1)
        self.assertAlmostEqual(r1[0].occupancy_pct, 13.0, places=1)
        self.assertEqual(r1[0].rounds_present, 1)
        self.assertEqual(r1[0].hazard_score, 7.8)
        self.assertFalse(r1[0].sound_alert)
        obj_id = r1[0].object_id

        # Round 2 (same object, slight jitter IoU > 0.8): rounds=2, score=11.7 -> sound_alert=True!
        flam_det_r2 = Detection(
            label="Flammable",
            confidence=0.90,
            bbox=(0.405, 0.552, 0.60, 0.752),
            category="flammable",
            in_zone=True,
        )
        r2 = tracker.update_spot("A", "楼梯口 / Stairwell", 3.0, [flam_det_r2], None, poly, "2026-12-10T10:05:00Z")
        self.assertEqual(r2[0].object_id, obj_id)
        self.assertEqual(r2[0].first_seen, "2026-12-10T10:00:00Z")
        self.assertEqual(r2[0].rounds_present, 2)
        self.assertEqual(r2[0].hazard_score, 11.7)
        self.assertTrue(r2[0].sound_alert)

        # Round 3: rounds=3, score=15.6 -> sound_alert=True
        r3 = tracker.update_spot("A", "楼梯口 / Stairwell", 3.0, [flam_det], None, poly, "2026-12-10T10:10:00Z")
        self.assertEqual(r3[0].rounds_present, 3)
        self.assertEqual(r3[0].hazard_score, 15.6)
        self.assertTrue(r3[0].sound_alert)

        # Same-size non_flammable metal chair at B: low fire-hazard score (1.56) and,
        # at 13% occupancy, below the 15% exit-obstruction threshold -> no alert.
        chair_det = Detection(label="Non-Flammable", confidence=0.89, bbox=box_13pct, category="non_flammable", in_zone=True)
        for idx in range(3):
            rb = tracker.update_spot(
                "B", "出口门前 / Fire Exit", 3.0, [chair_det], None, poly, f"2026-12-10T10:0{idx}:00Z",
                obstruction_min_pct=obstruction_threshold_pct(3.0),
            )
        self.assertEqual(rb[0].rounds_present, 3)
        self.assertEqual(rb[0].hazard_score, 1.56)
        self.assertFalse(rb[0].obstruction)
        self.assertFalse(rb[0].sound_alert)

        # Uncovered baseline diff > 5% with empty detections -> "unknown" ("认不出"), coeff=1.0, needs_human=True
        diff_mask = np.zeros((480, 640), dtype=np.uint8)
        cv2.rectangle(diff_mask, (260, 260), (420, 390), 255, cv2.FILLED)
        ru = tracker.update_spot("C", "走廊尽头 / Corridor End", 1.0, [], diff_mask, poly, "2026-12-10T10:15:00Z")
        self.assertEqual(len(ru), 1)
        self.assertEqual(ru[0].category, "unknown")
        self.assertEqual(ru[0].label, "认不出")
        self.assertEqual(ru[0].flammable_coeff, 1.0)
        self.assertTrue(ru[0].needs_human)

        # Unified ranking puts A (15.6) ahead of B (1.56)
        all_h = tracker.get_all_hazards()
        self.assertEqual(all_h[0].spot_id, "A")
        self.assertGreater(all_h[0].hazard_score, all_h[-1].hazard_score)

    def test_v3_two_class_flammable_yolo_mapping_and_mock_scenarios(self) -> None:
        # Strict 2-class mapping (non_flammable MUST be checked before flammable!)
        for raw in ("non_flammable", "non-flammable", "不易燃物", "不易燃", "metal_chair"):
            self.assertEqual(_classify_label(raw), ("non_flammable", "Non-Flammable"), msg=f"raw={raw!r}")
        for raw in ("flammable", "易燃物", "易燃", "cardboard_boxes", "cardboard"):
            self.assertEqual(_classify_label(raw), ("flammable", "Flammable"), msg=f"raw={raw!r}")

        # Numeric {0: "0", 1: "1"} 2-class export maps cleanly to 0=flammable, 1=non_flammable
        class _FakeTensor:
            def __init__(self, arr: np.ndarray) -> None:
                self._arr = arr

            def cpu(self) -> "_FakeTensor":
                return self

            def numpy(self) -> np.ndarray:
                return self._arr

        class _FakeBoxes:
            xyxy = _FakeTensor(np.array([[120.0, 200.0, 280.0, 380.0], [340.0, 220.0, 500.0, 390.0]]))
            conf = _FakeTensor(np.array([0.92, 0.88]))
            cls = _FakeTensor(np.array([0, 1]))

            def __len__(self) -> int:
                return 2

        class _NumResult:
            names = {0: "0", 1: "1"}
            boxes = _FakeBoxes()

        extracted = UltralyticsYoloDetector._extract_results([_NumResult()], width=640, height=480)
        self.assertEqual([(d.category, d.label) for d in extracted], [("flammable", "Flammable"), ("non_flammable", "Non-Flammable")])

        # MockYoloDetector enforces empty detections on unknown_item/clear/occluded/unknown_spot
        class _StubGuide6Cam:
            is_simulated = True

            def __init__(self) -> None:
                self.scenario = "clear"

            def get_sim_scenario(self) -> str:
                return self.scenario

            def get_ground_truth_boxes(self) -> list[dict[str, Any]]:
                if self.scenario == "cardboard_boxes":
                    return [{"category": "flammable", "label": "cardboard_boxes", "bbox": [0.35, 0.50, 0.62, 0.82]}]
                if self.scenario == "metal_chair":
                    return [{"category": "non_flammable", "label": "metal_chair", "bbox": [0.35, 0.50, 0.62, 0.82]}]
                if self.scenario == "mixed_compare":
                    return [
                        {"category": "flammable", "label": "cardboard_boxes", "bbox": [0.22, 0.52, 0.45, 0.82]},
                        {"category": "non_flammable", "label": "metal_chair", "bbox": [0.54, 0.52, 0.77, 0.82]},
                    ]
                if self.scenario == "unknown_item":
                    return [{"category": "unknown", "label": "mystery", "bbox": [0.35, 0.50, 0.62, 0.82]}]
                return []

        stub_cam = _StubGuide6Cam()
        mock_det = create_detector(camera=stub_cam, force_sim=True)  # type: ignore[arg-type]

        stub_cam.scenario = "cardboard_boxes"
        d_box = mock_det.detect(self.ref_bgr)
        self.assertEqual([d.category for d in d_box], ["flammable"])

        stub_cam.scenario = "metal_chair"
        d_chair = mock_det.detect(self.ref_bgr)
        self.assertEqual([d.category for d in d_chair], ["non_flammable"])

        stub_cam.scenario = "mixed_compare"
        d_mix = mock_det.detect(self.ref_bgr)
        self.assertEqual({d.category for d in d_mix}, {"flammable", "non_flammable"})

        for empty_sc in ("unknown_item", "clear", "occluded", "unknown_spot"):
            stub_cam.scenario = empty_sc
            self.assertEqual(mock_det.detect(self.ref_bgr), [], msg=f"scenario={empty_sc}")

    def test_v3_frame_stability_gate_and_spot_matcher_aruco_and_orb(self) -> None:
        # 1. FrameStabilityGate
        gate = FrameStabilityGate(stable_sec=0.8, mad_threshold=4.5)
        f1 = self.ref_bgr.copy()
        f_moved = np.roll(self.ref_bgr, 40, axis=1)
        self.assertFalse(gate.update(f1, now=10.0))
        self.assertFalse(gate.update(f1, now=10.4))
        self.assertTrue(gate.update(f1, now=11.0))
        self.assertFalse(gate.update(f_moved, now=11.2))
        self.assertFalse(gate.is_stable)

        # 2. Build 3 distinct corridor references with real DICT_4X4_50 ArUco IDs 0, 1, 2
        aruco_dict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)

        def _make_spot_scene(seed: int, marker_id: int, tag: str) -> np.ndarray:
            rng = np.random.default_rng(seed)
            scene = np.full((480, 640, 3), (180, 182, 186), dtype=np.uint8)
            # Unique rich architectural corners per spot so ORB discriminates cleanly
            for _ in range(38):
                x = int(rng.integers(20, 580))
                y = int(rng.integers(20, 440))
                rw = int(rng.integers(14, 52))
                rh = int(rng.integers(14, 48))
                col = tuple(int(c) for c in rng.integers(40, 220, size=3))
                cv2.rectangle(scene, (x, y), (min(635, x + rw), min(475, y + rh)), col, 2)
                cv2.line(scene, (x, y), (min(635, x + rw), min(475, y + rh)), col, 1)
            cv2.putText(scene, tag, (30, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (25, 30, 40), 2)
            # Crisp ArUco marker with white quiet border
            marker_img = cv2.aruco.generateImageMarker(aruco_dict, marker_id, 96)
            cv2.rectangle(scene, (496, 36), (612, 152), (255, 255, 255), cv2.FILLED)
            scene[46:142, 506:602] = cv2.cvtColor(marker_img, cv2.COLOR_GRAY2BGR)
            return scene

        poly_std = [(0.18, 0.42), (0.82, 0.42), (0.88, 0.92), (0.12, 0.92)]
        ref_a = _make_spot_scene(101, 0, "SPOT A STAIR")
        ref_b = _make_spot_scene(202, 1, "SPOT B EXIT")
        ref_c = _make_spot_scene(303, 2, "SPOT C END")
        refs = {
            "A": SpotRef(spot_id="A", ref_bgr=ref_a, polygon=poly_std, aruco_id=0),
            "B": SpotRef(spot_id="B", ref_bgr=ref_b, polygon=poly_std, aruco_id=1),
            "C": SpotRef(spot_id="C", ref_bgr=ref_c, polygon=poly_std, aruco_id=2),
        }

        matcher = SpotMatcher(min_orb_matches=30, runner_up_ratio=1.5)

        # ArUco mode matches Spot B cleanly even under mild camera shift/tilt
        live_b = _warp_sim_transform(ref_b, angle_deg=3.0, tx=12.0, ty=-8.0)
        res_aruco = matcher.match(live_b, refs, mode="aruco")
        self.assertTrue(res_aruco.ok)
        self.assertEqual(res_aruco.spot_id, "B")
        self.assertEqual(res_aruco.method, "aruco")
        self.assertEqual(res_aruco.state, "MATCHED")
        self.assertIsNotNone(res_aruco.warped_polygon)

        # Auto mode also prefers ArUco on Spot A
        res_auto = matcher.match(ref_a, refs, mode="auto")
        self.assertTrue(res_auto.ok)
        self.assertEqual(res_auto.spot_id, "A")
        self.assertEqual(res_auto.method, "aruco")

        # ORB mode matches Spot C cleanly (>=30 matches, >=1.5x runner-up, valid homography)
        live_c = _warp_sim_transform(ref_c, angle_deg=-2.5, tx=-10.0, ty=6.0)
        res_orb = matcher.match(live_c, refs, mode="orb")
        self.assertTrue(res_orb.ok)
        self.assertEqual(res_orb.spot_id, "C")
        self.assertEqual(res_orb.method, "orb")
        self.assertEqual(res_orb.state, "MATCHED")
        self.assertGreaterEqual(res_orb.match_count, 30)
        self.assertIsNotNone(res_orb.warped_polygon)

        # Unknown plain corridor -> UNKNOWN_SPOT in both auto and aruco modes
        plain_unknown = np.full((480, 640, 3), (170, 170, 170), dtype=np.uint8)
        cv2.line(plain_unknown, (0, 240), (640, 240), (140, 140, 140), 2)
        res_unk = matcher.match(plain_unknown, refs, mode="auto")
        self.assertFalse(res_unk.ok)
        self.assertIsNone(res_unk.spot_id)
        self.assertEqual(res_unk.state, "UNKNOWN_SPOT")

        # Ambiguous ORB tie (identical reference scenes -> ratio 1.0 < 1.5) -> UNKNOWN_SPOT
        tied_refs = {
            "A": SpotRef(spot_id="A", ref_bgr=ref_a, polygon=poly_std, aruco_id=-1),
            "B": SpotRef(spot_id="B", ref_bgr=ref_a.copy(), polygon=poly_std, aruco_id=-1),
        }
        res_tie = matcher.match(ref_a, tied_refs, mode="orb")
        self.assertFalse(res_tie.ok)
        self.assertEqual(res_tie.state, "UNKNOWN_SPOT")


if __name__ == "__main__":
    unittest.main()



class TestGate3EvacuationAndRounds(unittest.TestCase):
    """Gate 3 regressions: exit obstruction, real-revisit rounds, stationary unknown blobs."""

    POLY = [(0.2, 0.4), (0.8, 0.4), (0.8, 0.9), (0.2, 0.9)]
    HALF = (0.2, 0.4, 0.5, 0.9)  # 50% of POLY

    def _chair(self) -> Detection:
        return Detection(label="Non-Flammable", confidence=0.9, bbox=self.HALF, category="non_flammable", in_zone=True)

    def test_non_flammable_blocking_half_the_route_alerts_at_every_spot(self) -> None:
        for spot, loc in (("A", 3.0), ("B", 3.0), ("C", 1.0)):
            tracker = CrossRoundTracker()
            thr = obstruction_threshold_pct(loc)
            r1 = tracker.update_spot(spot, spot, loc, [self._chair()], None, self.POLY, "t1", obstruction_min_pct=thr)
            self.assertFalse(r1[0].sound_alert, msg=f"{spot}: round 1 must stay silent")
            r2 = tracker.update_spot(spot, spot, loc, [self._chair()], None, self.POLY, "t2", obstruction_min_pct=thr)
            self.assertTrue(r2[0].obstruction, msg=spot)
            self.assertTrue(r2[0].sound_alert, msg=spot)
            self.assertLess(r2[0].hazard_score, 6.0, msg="fire score itself stays low; alert comes from obstruction")

    def test_flammable_still_ranks_above_non_flammable_at_equal_occupancy(self) -> None:
        tracker = CrossRoundTracker()
        flam = Detection(label="Flammable", confidence=0.9, bbox=self.HALF, category="flammable", in_zone=True)
        tracker.update_spot("A", "A", 3.0, [flam], None, self.POLY, "t", obstruction_min_pct=15.0)
        tracker.update_spot("B", "B", 3.0, [self._chair()], None, self.POLY, "t", obstruction_min_pct=15.0)
        ranked = tracker.get_all_hazards()
        self.assertEqual([h.category for h in ranked], ["flammable", "non_flammable"])

    def test_checks_within_one_visit_do_not_advance_rounds(self) -> None:
        tracker = CrossRoundTracker()
        flam = Detection(label="Flammable", confidence=0.9, bbox=self.HALF, category="flammable", in_zone=True)
        tracker.update_spot("B", "B", 3.0, [flam], None, self.POLY, "t0")
        for _ in range(5):
            r = tracker.update_spot("B", "B", 3.0, [flam], None, self.POLY, "t", advance_round=False)
        self.assertEqual(r[0].rounds_present, 1)
        self.assertFalse(r[0].sound_alert)
        r = tracker.update_spot("B", "B", 3.0, [flam], None, self.POLY, "t", advance_round=True)
        self.assertEqual(r[0].rounds_present, 2)
        self.assertTrue(r[0].sound_alert)

    def test_moving_diff_blob_never_becomes_unknown_but_stationary_one_does(self) -> None:
        tracker = CrossRoundTracker()

        def blob(x: int) -> np.ndarray:
            m = np.zeros((480, 640), dtype=np.uint8)
            cv2.rectangle(m, (x, 220), (x + 80, 420), 255, cv2.FILLED)
            return m

        # Person walking across the spot: blob moves every check -> nothing tracked
        for x in (140, 230, 320, 410):
            out = tracker.update_spot("A", "A", 3.0, [], blob(x), self.POLY, "t", advance_round=False, unknown_min_streak=3)
            self.assertEqual(out, [])
        # Stationary unknown object: confirmed on the 3rd consecutive check
        outs = [tracker.update_spot("A", "A", 3.0, [], blob(300), self.POLY, "t", advance_round=False, unknown_min_streak=3) for _ in range(3)]
        self.assertEqual([len(o) for o in outs], [0, 0, 1])
        self.assertEqual(outs[-1][0].category, "unknown")


class TestGate3PatrolSchedule(unittest.TestCase):
    def test_repeat_spot_is_never_scheduled_twice_in_a_row(self) -> None:
        from backend.core.patrol_engine import PatrolEngine
        from backend.core.storage import PresetSpot

        def spot(sid: str, loc: float, repeat: bool) -> PresetSpot:
            return PresetSpot(id=sid, name=sid, floor="3F", yaw=2048, pitch=2048, location_coeff=loc, repeat_dumping=repeat)

        for presets in (
            [spot("A", 3.0, False), spot("B", 3.0, True), spot("C", 1.0, False)],
            [spot("A", 3.0, True), spot("B", 3.0, True), spot("C", 1.0, False)],
            [spot("A", 3.0, False), spot("B", 3.0, True)],
        ):
            fake = PatrolEngine.__new__(PatrolEngine)
            fake._presets_cache, fake._schedule_cursor, fake._active_spot_id = presets, 0, presets[0].id
            PatrolEngine._rebuild_patrol_schedule_locked(fake, reset_cursor=True)
            sched = fake._patrol_schedule
            cyc = sched + sched[:1]
            self.assertFalse(any(a == b for a, b in zip(cyc, cyc[1:])), msg=f"consecutive repeat in {sched}")
            for p in presets:
                if p.repeat_dumping and len(presets) > 2:
                    self.assertGreaterEqual(sched.count(p.id), 2, msg=str(sched))

    def test_route_follows_the_gimbal_rotation(self) -> None:
        from backend.core.patrol_engine import _sweep_schedule
        from backend.core.storage import PresetSpot

        def spot(sid: str, yaw: int, repeat: bool = False) -> PresetSpot:
            return PresetSpot(id=sid, name=sid, floor="3F", yaw=yaw, pitch=2048, location_coeff=1.0, repeat_dumping=repeat)

        # Spots created in a scrambled order (E far left, B far right ...)
        presets = [spot("E", 300), spot("A", 1200), spot("B", 3800, True), spot("C", 2600), spot("D", 400, True)]
        sched = _sweep_schedule(presets)
        self.assertEqual(sched[:5], ["E", "D", "A", "C", "B"])  # one sweep left -> right
        yaw = {p.id: p.yaw for p in presets}
        moves = [yaw[b] - yaw[a] for a, b in zip(sched, sched[1:])]
        # direction changes only at the ends of the sweep (plus the one-step end detour)
        flips = sum(1 for x, y in zip(moves, moves[1:]) if (x > 0) != (y > 0))
        self.assertLessEqual(flips, 3, msg=str(sched))
        cyc = sched + sched[:1]
        self.assertFalse(any(a == b for a, b in zip(cyc, cyc[1:])), msg=str(sched))
        self.assertGreaterEqual(sched.count("B"), 2)
        self.assertGreaterEqual(sched.count("D"), 2)


    def test_pitch_sweep_tilts_up_then_down_then_moves_on(self) -> None:
        from types import SimpleNamespace

        from backend.core.patrol_engine import PatrolEngine
        from backend.core.storage import PresetSpot

        cur = PresetSpot(id="A", name="A", floor="3F", yaw=1500, pitch=2100, location_coeff=3.0)
        fake = PatrolEngine.__new__(PatrolEngine)
        fake._pitch_sweep_ticks, fake._pitch_sweep_hold_sec = 300, 0.5
        fake._sweep_plan, fake._sweeping, fake._sweep_step_at = None, False, 0.0
        fake.gimbal = SimpleNamespace(pitch_limits=(1000, 3000))
        fake._cached_pose = SimpleNamespace(moving=False)
        step = PatrolEngine._next_sweep_step_locked
        self.assertEqual(step(fake, cur, 10.0), 2400)
        self.assertTrue(fake._sweeping)
        self.assertEqual(step(fake, cur, 10.2), "wait")  # holding the up pose
        self.assertEqual(step(fake, cur, 10.6), 1800)
        fake._cached_pose = SimpleNamespace(moving=True)
        self.assertEqual(step(fake, cur, 11.5), "wait")  # still travelling
        fake._cached_pose = SimpleNamespace(moving=False)
        self.assertEqual(step(fake, cur, 11.7), "wait")  # hold timer restarts after the move
        self.assertIsNone(step(fake, cur, 12.1))  # done: patrol may advance
        # Soft limits clamp the look-around; a disabled sweep never blocks the patrol.
        fake._sweep_plan, fake.gimbal = None, SimpleNamespace(pitch_limits=(2090, 2110))
        self.assertIsNone(step(fake, cur, 20.0))
        fake._pitch_sweep_ticks, fake._sweep_plan = 0, None
        self.assertIsNone(step(fake, cur, 30.0))


class TestGate3PatrolModelClasses(unittest.TestCase):
    def test_helmet_model_is_not_accepted_as_patrol_model(self) -> None:
        from backend.vision.taxonomy import missing_patrol_classes

        self.assertEqual(missing_patrol_classes({0: "head", 1: "helmet"}), ["flammable", "non_flammable"])
        self.assertEqual(missing_patrol_classes({0: "flammable", 1: "non_flammable"}), [])
        self.assertEqual(missing_patrol_classes({0: "0易燃物", 1: "1不易燃物"}), [])
        self.assertEqual(missing_patrol_classes({0: "0", 1: "1"}), [])
        self.assertEqual(missing_patrol_classes({0: "flammable"}), ["non_flammable"])

    def test_onnxruntime_fast_path_letterbox_and_nms(self) -> None:
        from types import SimpleNamespace

        from backend.vision.yolo_detector import _OrtYoloModel

        # 640x480 frame -> 320 letterbox: scale 0.5, pad_y 40. One flammable box
        # (frame px 100..300 x 80..240) detected twice (NMS must merge) + a weak one.
        preds = np.zeros((1, 6, 3), dtype=np.float32)  # [cx, cy, w, h, s_flam, s_non]
        preds[0, :, 0] = [100, 120, 100, 80, 0.9, 0.1]
        preds[0, :, 1] = [101, 121, 100, 80, 0.8, 0.1]
        preds[0, :, 2] = [250, 200, 20, 20, 0.1, 0.2]  # below conf
        model = _OrtYoloModel.__new__(_OrtYoloModel)
        model._session = SimpleNamespace(run=lambda _o, _i: [preds])
        model._input_name, model.imgsz = "images", 320
        model.names = {0: "flammable", 1: "non_flammable"}
        dets = model.detect(np.zeros((480, 640, 3), dtype=np.uint8), conf=0.35)
        self.assertEqual(len(dets), 1)
        self.assertEqual(dets[0].category, "flammable")
        for got, want in zip(dets[0].bbox, (100 / 640, 80 / 480, 300 / 640, 240 / 480)):
            self.assertAlmostEqual(got, want, places=3)

    def test_v3_blockage_model_clutter_class_maps_to_unknown_not_a_third_class(self) -> None:
        from backend.vision.taxonomy import classify_label, missing_patrol_classes, unmapped_model_classes

        names = {0: "clutter", 1: "flammable", 2: "non_flammable"}  # corridor-fire-guard-v3 blockage.onnx
        self.assertEqual(missing_patrol_classes(names), [])
        self.assertEqual(unmapped_model_classes(names), [])
        self.assertEqual(classify_label("clutter")[0], "unknown")
        self.assertEqual({classify_label(n)[0] for n in names.values()}, {"unknown", "flammable", "non_flammable"})
        # A truly unheard-of class is still rejected.
        self.assertEqual(unmapped_model_classes({0: "flammable", 1: "non_flammable", 2: "banana"}), ["banana"])


class TestLiveOverlayStability(unittest.TestCase):
    def test_nms_keeps_one_box_when_two_classes_fire_on_the_same_object(self) -> None:
        from types import SimpleNamespace

        from backend.vision.yolo_detector import _OrtYoloModel

        # Same bag: one anchor says "clutter", a neighbouring one says "flammable".
        preds = np.zeros((1, 7, 2), dtype=np.float32)  # [cx, cy, w, h, clutter, flam, non]
        preds[0, :, 0] = [160, 160, 100, 120, 0.60, 0.10, 0.0]
        preds[0, :, 1] = [162, 158, 100, 120, 0.10, 0.55, 0.0]
        model = _OrtYoloModel.__new__(_OrtYoloModel)
        model._session = SimpleNamespace(run=lambda _o, _i: [preds])
        model._input_name, model.imgsz = "images", 320
        model.names = {0: "clutter", 1: "flammable", 2: "non_flammable"}
        dets = model.detect(np.zeros((320, 320, 3), dtype=np.uint8), conf=0.35)
        self.assertEqual(len(dets), 1)
        self.assertEqual(dets[0].category, "unknown")  # the higher-scoring box wins

    def test_box_smoother_holds_boxes_and_votes_on_the_class(self) -> None:
        from backend.vision.baseline_diff import Detection
        from backend.vision.box_smoother import BoxSmoother

        def det(cat: str, conf: float, x: float = 0.3) -> Detection:
            return Detection(label=cat, confidence=conf, bbox=(x, 0.3, x + 0.3, 0.9), category=cat)

        sm = BoxSmoother(min_hits=2, max_misses=3)
        self.assertEqual(sm.update([det("flammable", 0.8)]), [])  # needs 2 sightings
        out = sm.update([det("flammable", 0.8, 0.32)])
        self.assertEqual(len(out), 1)
        self.assertAlmostEqual(out[0].bbox[0], 0.31, places=3)  # EMA, no jump
        # One frame flips to "unknown" with a weaker score: the label does not flip.
        self.assertEqual(sm.update([det("unknown", 0.5)])[0].category, "flammable")
        # Missing for 3 frames: still drawn; the 4th miss drops it.
        for _ in range(3):
            self.assertEqual(len(sm.update([])), 1)
        self.assertEqual(sm.update([]), [])

    def test_open_vocab_prompt_classes_map_by_explicit_category_prefix(self) -> None:
        from backend.vision.taxonomy import classify_label, missing_patrol_classes, unmapped_model_classes

        names = {0: "flammable|cardboard box", 1: "non_flammable|metal chair", 2: "person|person"}
        # Only the two patrol classes are shown, never the prompt text.
        self.assertEqual(classify_label(names[0]), ("flammable", "Flammable"))
        self.assertEqual(classify_label(names[1]), ("non_flammable", "Non-Flammable"))
        self.assertEqual(classify_label(names[2])[0], "person")
        self.assertEqual(unmapped_model_classes(names), [])
        self.assertEqual(missing_patrol_classes(names), [])
        # Only the exact category prefixes count; anything else is still unmapped.
        self.assertEqual(unmapped_model_classes({0: "burnable|box"}), ["burnable|box"])


class TestLivePeopleCadence(unittest.TestCase):
    """The live overlay boxes people with a separate model at most once per second."""

    def test_people_model_runs_at_most_every_period_and_is_cached(self) -> None:
        import threading
        from unittest import mock

        import numpy as np

        from backend.vision import yolo_detector as yd

        calls = {"people": 0}
        person = Detection(label="person", confidence=0.8, bbox=(0.1, 0.1, 0.3, 0.9), category="person")
        box = Detection(label="Flammable", confidence=0.7, bbox=(0.5, 0.5, 0.8, 0.9), category="flammable")

        class FakePeople:
            def detect(self, frame, conf, classes=None):
                calls["people"] += 1
                self.classes = classes
                return [person]

        det = yd.UltralyticsYoloDetector.__new__(yd.UltralyticsYoloDetector)
        det.imgsz, det.device, det.default_conf = 320, None, 0.4
        det._people_lock = threading.Lock()
        det._people_ort, det._people_model = FakePeople(), None
        det._people_cache = (0.0, [])
        det._detect_main = lambda frame, conf, kwargs: [box]
        frame = np.zeros((48, 64, 3), dtype=np.uint8)
        clock = [100.0]
        with mock.patch.object(yd.time, "monotonic", side_effect=lambda: clock[0]):
            first = det.detect_fast(frame)
            clock[0] += 0.3
            second = det.detect_fast(frame)
            clock[0] += yd.PEOPLE_LIVE_PERIOD_SEC
            det.detect_fast(frame)
        self.assertEqual(calls["people"], 2)  # t=0 and t=1.3, not t=0.3
        self.assertEqual(det._people_ort.classes, [0])  # COCO person only
        for out in (first, second):
            self.assertEqual(sorted(d.category for d in out), ["flammable", "person"])


class TestDangerLevel(unittest.TestCase):
    """One danger-level rule set for photos, spots and the whole building."""

    def test_levels_follow_the_alert_thresholds(self) -> None:
        from backend.vision.danger_level import item_level, photo_level, summarize_items

        self.assertEqual(item_level(1.5), 1)
        self.assertEqual(item_level(2.5), 2)
        self.assertEqual(item_level(6.5), 3)
        self.assertEqual(item_level(0.5, obstruction=True), 3)
        self.assertEqual(item_level(0.5, sound_alert=True), 4)
        self.assertEqual(summarize_items([])["key"], "clear")

        items = [
            {"spot_id": "A", "hazard_score": 7.1, "sound_alert": False, "flags": [], "review_status": "pending"},
            {"spot_id": "B", "hazard_score": 3.0, "sound_alert": True, "flags": [], "review_status": "pending"},
            {"spot_id": "C", "hazard_score": 9.9, "sound_alert": True, "flags": [], "review_status": "mark_wrong"},
        ]
        out = summarize_items(items)
        self.assertEqual((out["level"], out["grade"]), (4, "I"))  # B's alarm; C was marked wrong
        self.assertEqual(out["spots"], {"A": 3, "B": 4})
        self.assertIn("B", out["reason_zh"])
        # A single photo is one observation: at most level II.
        self.assertEqual(photo_level(9.0, True)["level"], 3)
        self.assertEqual(photo_level(0.0, False)["key"], "clear")


class TestPersistenceAndHandling(unittest.TestCase):
    """Dwell time separates transient items from dumping; overdue items escalate."""

    def test_transient_lingering_long_term_and_overdue(self) -> None:
        from datetime import datetime, timedelta, timezone

        from backend.vision.danger_level import annotate_item, persistence

        now = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
        iso = lambda minutes: (now - timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")  # noqa: E731
        self.assertEqual(persistence(iso(3), 1, now)["key"], "transient")
        self.assertEqual(persistence(iso(30), 1, now)["key"], "lingering")
        self.assertEqual(persistence(iso(3), 2, now)["key"], "lingering")
        self.assertEqual(persistence(iso(200), 1, now)["key"], "long_term")
        self.assertEqual(persistence(iso(3), 3, now)["key"], "long_term")

        base = {"spot_id": "B", "flags": [], "sound_alert": False, "review_status": "pending", "rounds_present": 1}
        # A big score just put down: watched first (capped at level 2).
        fresh = annotate_item({**base, "hazard_score": 9.0, "first_seen": iso(2)}, now)
        self.assertEqual((fresh["persistence"]["key"], fresh["danger_level"], fresh["overdue"]), ("transient", 2, False))
        # ...but blocking an exit is never "just transient".
        blocked = annotate_item({**base, "hazard_score": 1.0, "flags": ["exit_obstruction"], "first_seen": iso(2)}, now)
        self.assertEqual(blocked["danger_level"], 3)
        # Level II left for more than 4 h: overdue and escalated to level I.
        old = annotate_item({**base, "hazard_score": 9.0, "rounds_present": 2, "first_seen": iso(300)}, now)
        self.assertTrue(old["overdue"])
        self.assertEqual(old["danger_level"], 4)
        # Already handled items are not overdue.
        done = annotate_item({**base, "hazard_score": 9.0, "rounds_present": 2, "first_seen": iso(300),
                              "review_status": "confirm_correct"}, now)
        self.assertFalse(done["overdue"])


class TestExposureAssist(unittest.TestCase):
    """Dim frames step the UVC gain up; bright frames step it back down."""

    def test_steps_follow_scene_brightness(self) -> None:
        import numpy as np

        from backend.hardware.camera_capture import ExposureAssist

        class FakeCap:
            def __init__(self):
                self.props = {}

            def set(self, prop, value):
                self.props[prop] = value
                return True

        ea = ExposureAssist(period=0.0)
        ea.enabled = True
        cap = FakeCap()
        ea.reset(cap)
        dark = np.full((48, 64, 3), 40, np.uint8)
        bright = np.full((48, 64, 3), 220, np.uint8)
        for t in range(3):
            ea.update(cap, dark, float(t + 1))
        self.assertEqual(ea.step, 3)
        ea.update(cap, bright, 10.0)
        self.assertEqual(ea.step, 2)
        self.assertEqual(ea.status()["gain"], ExposureAssist.STEPS[2][0])


class TestPileItemFusion(unittest.TestCase):
    """Team pile model + open-vocabulary item model (backend/vision/fusion.py)."""

    @staticmethod
    def _d(cat, box, conf=0.6, item=""):
        from backend.vision.baseline_diff import Detection

        return Detection(label=cat, confidence=conf, bbox=box, category=cat, item=item)

    def test_pile_takes_material_from_items_inside(self):
        from backend.vision.fusion import fuse_piles_and_items

        pile = self._d("unknown", (0.0, 0.2, 0.4, 1.0), 0.92)
        foam = self._d("flammable", (0.05, 0.8, 0.3, 0.92), 0.46, "foam box")
        plant = self._d("non_flammable", (0.18, 0.23, 0.32, 0.38), 0.46, "potted plant")
        outside = self._d("non_flammable", (0.7, 0.2, 0.8, 0.3), 0.5, "bicycle")
        out = fuse_piles_and_items([foam, plant, outside], [pile])
        self.assertEqual(len(out), 2)  # the pile (absorbing 2 items) + the bicycle
        fused = out[0]
        self.assertEqual(fused.category, "flammable")
        self.assertEqual(fused.bbox, pile.bbox)
        self.assertTrue(fused.item.startswith("pile:foam box"))
        self.assertEqual(out[1].item, "bicycle")

    def test_pile_without_items_needs_a_human(self):
        from backend.vision.fusion import fuse_piles_and_items
        from backend.vision.taxonomy import item_zh

        out = fuse_piles_and_items([], [self._d("unknown", (0.1, 0.1, 0.5, 0.5), 0.9)])
        self.assertEqual(out[0].category, "unknown")
        self.assertEqual(item_zh(out[0].item), "杂物堆（认不出材质）")

    def test_no_piles_keeps_items_untouched(self):
        from backend.vision.fusion import fuse_piles_and_items

        items = [self._d("flammable", (0.1, 0.1, 0.2, 0.2))]
        self.assertEqual(fuse_piles_and_items(items, []), items)


class TestPileFusionConservative(unittest.TestCase):
    def test_cardboard_on_a_metal_shelf_is_flammable(self):
        from backend.vision.baseline_diff import Detection
        from backend.vision.fusion import fuse_piles_and_items

        pile = Detection(label="c", confidence=0.9, bbox=(0.0, 0.0, 1.0, 1.0), category="unknown")
        shelf = Detection(label="n", confidence=0.8, bbox=(0.0, 0.0, 0.9, 0.9), category="non_flammable", item="metal shelf")
        box = Detection(label="f", confidence=0.3, bbox=(0.1, 0.1, 0.2, 0.2), category="flammable", item="cardboard box")
        out = fuse_piles_and_items([shelf, box], [pile])
        self.assertEqual(out[0].category, "flammable")
        self.assertTrue(out[0].item.startswith("pile:cardboard box"))
