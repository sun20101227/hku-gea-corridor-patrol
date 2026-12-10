"""Unit and headless integration tests for Raspberry Pi 5 field benchmark & shell scripts.

Covers:
  - ``scripts/test_spot_recognition.py`` (Guide 4 15-shot A/B/C + 3-shot unknown,
    headless-first CLI & ``cv2.error`` fallback, pure ``--mode aruco`` with empty refs,
    optional STS3215 gimbal auto-pan with viewpoint offsets, and ``--self-test``)
  - ``scripts/run_30min_test.py`` (5-stage 30-min benchmark, false-alarm rules,
    P0-3 shifted-camera coordinate-frame alignment, per-round pacing without frame-rate
    escalation, distinct smoke-test H1 header, and ``--smoke-test``)
  - ``scripts/setup_pi.sh`` & ``scripts/run_sentinel.sh`` (LF endings, repo ``.venv``
    unification, zero Orange Pi / ``opi5_runner`` remnants).
"""

from __future__ import annotations

import io
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
UTF8_ENV = {**os.environ, "PYTHONIOENCODING": "utf-8"}
SCRIPTS_DIR = PROJECT_ROOT / "scripts"
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from backend.core.storage import DEFAULT_POLYGON  # noqa: E402
from backend.hardware import camera_capture  # noqa: E402
from backend.hardware.camera_capture import BaseCamera, USBCameraStream  # noqa: E402
from backend.hardware.sts3215_driver import MockGimbalDriver  # noqa: E402
from backend.vision.baseline_diff import BaselineDiffAnalyzer, Detection  # noqa: E402
from backend.vision.hazard_scoring import CrossRoundTracker  # noqa: E402
from backend.vision.spot_matcher import SpotMatcher, SpotRef  # noqa: E402
import run_30min_test  # noqa: E402
import test_spot_recognition  # noqa: E402


class _InstantMockGimbal(MockGimbalDriver):
    """MockGimbalDriver subclass that settles instantaneously for fast headless tests."""

    def __init__(self) -> None:
        super().__init__()
        self.moves: list[tuple[int | None, int | None]] = []

    def move_to(self, yaw: int | None = None, pitch: int | None = None, speed: int = 1200, acc: int = 100) -> bool:
        self.moves.append((yaw, pitch))
        ok = super().move_to(yaw=yaw, pitch=pitch, speed=speed, acc=acc)
        with self._lock:
            if yaw is not None:
                self._yaw_pos = self._yaw_target
                self._yaw_duration = 0.0
            if pitch is not None:
                self._pitch_pos = self._pitch_target
                self._pitch_duration = 0.0
        return ok


class _PoseSyncedFakeCamera(BaseCamera):
    """Minimal mock camera returning matching spot frames based on gimbal yaw."""

    def __init__(self, refs: dict[str, SpotRef], gimbal: MockGimbalDriver) -> None:
        super().__init__(640, 480)
        self._refs = refs
        self._gimbal = gimbal
        self._shot = 0

    @property
    def is_simulated(self) -> bool:
        return True

    def start(self) -> bool:
        return True

    def stop(self) -> None:
        return None

    def get_fps(self) -> float:
        return 30.0

    def read(self) -> tuple[bool, np.ndarray | None]:
        yaw = self._gimbal.get_pose().yaw
        self._shot += 1
        if abs(yaw - 1500) <= 120:
            return True, test_spot_recognition._perturb_frame(self._refs["A"].ref_bgr, self._shot)
        if abs(yaw - 2048) <= 120:
            return True, test_spot_recognition._perturb_frame(self._refs["B"].ref_bgr, self._shot)
        if abs(yaw - 2600) <= 120:
            return True, test_spot_recognition._perturb_frame(self._refs["C"].ref_bgr, self._shot)
        return True, test_spot_recognition._make_unknown_frame(200 + self._shot)


class _SequenceFakeCamera(BaseCamera):
    """Simple camera yielding frames from a preset list in order."""

    def __init__(self, frames: list[np.ndarray]) -> None:
        super().__init__(640, 480)
        self._frames = frames
        self._idx = 0

    @property
    def is_simulated(self) -> bool:
        return True

    def start(self) -> bool:
        return True

    def stop(self) -> None:
        return None

    def get_fps(self) -> float:
        return 30.0

    def read(self) -> tuple[bool, np.ndarray | None]:
        fr = self._frames[min(self._idx, len(self._frames) - 1)]
        self._idx += 1
        return True, fr.copy()


class TestFieldScriptsHygiene(unittest.TestCase):
    """Verify <=180 line budgets, LF shell endings, repo .venv default, and zero Orange Pi."""

    def test_line_budgets_shell_lf_and_no_orange_pi(self) -> None:
        self.assertFalse((PROJECT_ROOT / "opi5_runner").exists(), "opi5_runner must not exist")
        self.assertFalse((PROJECT_ROOT / "tests" / "test_opi5_runner.py").exists())
        stale_pyc = list((PROJECT_ROOT / "tests" / "__pycache__").glob("*opi5*")) if (PROJECT_ROOT / "tests" / "__pycache__").is_dir() else []
        self.assertEqual(stale_pyc, [], f"Stale opi5 bytecode found: {stale_pyc}")

        forbidden = ("orange pi", "香橙派", "rk3588", "opi5_runner", "opi5_data")
        for fname in ("test_spot_recognition.py", "run_30min_test.py", "setup_pi.sh", "run_sentinel.sh"):
            path = SCRIPTS_DIR / fname
            raw = path.read_bytes()
            text = raw.decode("utf-8")
            if fname.endswith(".py"):
                lines = text.splitlines()
                self.assertLessEqual(len(lines), 180, f"{fname} has {len(lines)} lines (limit 180)")
            else:
                self.assertNotIn(b"\r", raw, f"{fname} must use Unix LF only")
            low = text.lower()
            for tok in forbidden:
                self.assertNotIn(tok, low, f"Forbidden token '{tok}' found in {fname}")

        setup_text = (SCRIPTS_DIR / "setup_pi.sh").read_text(encoding="utf-8")
        self.assertIn('VENV_DIR="${SENTINEL_VENV:-${PROJECT_ROOT}/.venv}"', setup_text)
        self.assertIn('ln -s "${GIMBAL_VENV}" "${VENV_DIR}"', setup_text)
        self.assertIn("--no-cache-dir", setup_text)
        self.assertIn('("cv2", "opencv-python-headless>=4.10.0")', setup_text)
        self.assertIn("test_spot_recognition.py", setup_text)
        self.assertIn("run_30min_test.py", setup_text)


class TestSpotRecognitionScript(unittest.TestCase):
    """Verify Guide 4 15-shot A/B/C + 3-shot unknown, headless safety, empty-ref ArUco & gimbal."""

    def _build_marker_refs(self) -> dict[str, SpotRef]:
        mdir = PROJECT_ROOT / "assets" / "markers"
        return {
            sid: SpotRef(sid, test_spot_recognition._compose_scene(sid, mdir / fname), list(DEFAULT_POLYGON), test_spot_recognition.SPOT_ARUCO[sid])
            for sid, fname in test_spot_recognition.MARKER_FILES.items()
        }

    def test_recommendation_formatting(self) -> None:
        high = test_spot_recognition.format_recommendation(15, 3, "auto")
        self.assertIn("15 次认对 15 次；未知点位 3 次正确拒识 3 次", high)
        self.assertIn(">=14/15", high)
        low = test_spot_recognition.format_recommendation(12, 3, "orb")
        self.assertIn("--mode aruco", low)

    def test_self_test_all_modes_on_real_marker_assets(self) -> None:
        for mode in ("auto", "aruco", "orb"):
            res = test_spot_recognition.run_self_test(mode=mode)
            self.assertEqual(res["known_ok"], 15, f"mode={mode}: {res['details']}")
            self.assertEqual(res["unknown_ok"], 3, f"mode={mode}: {res['details']}")

    def test_aruco_mode_works_with_empty_refs_and_headless_cv2_error_fallback(self) -> None:
        marker_refs = self._build_marker_refs()
        seq_frames = [test_spot_recognition._perturb_frame(marker_refs[s].ref_bgr, i) for s in ("A", "B", "C") for i in range(5)]
        seq_frames += [test_spot_recognition._make_unknown_frame(300 + u) for u in range(3)]
        # Prepend 1 live preview frame read before cv2.imshow raises cv2.error & falls back to CLI
        cam = _SequenceFakeCamera([seq_frames[0], *seq_frames])
        with (
            mock.patch.object(cv2, "imshow", side_effect=cv2.error("headless build")),
            mock.patch.object(cv2, "waitKey", side_effect=cv2.error("headless build")),
            mock.patch.object(cv2, "destroyAllWindows", side_effect=cv2.error("headless build")),
        ):
            out = test_spot_recognition.run_live_benchmark(
                cam,
                refs={},  # Empty refs must still succeed in pure --mode aruco!
                poses=test_spot_recognition.DEFAULT_POSES,
                mode="aruco",
                gimbal=None,
                settle_sec=0.0,
                interactive=True,
                gui=True,  # Explicitly tests graceful fallback when cv2.imshow raises cv2.error
                input_fn=lambda _prompt: "",
            )
        self.assertEqual(out["known_ok"], 15)
        self.assertEqual(out["unknown_ok"], 3)

    def test_gimbal_auto_pan_live_benchmark_with_viewpoint_offsets(self) -> None:
        refs = self._build_marker_refs()
        gimbal = _InstantMockGimbal()
        gimbal.connect()
        try:
            cam = _PoseSyncedFakeCamera(refs, gimbal)
            out = test_spot_recognition.run_live_benchmark(
                cam, refs, test_spot_recognition.DEFAULT_POSES, mode="auto", gimbal=gimbal, settle_sec=0.0, interactive=False,
            )
            self.assertEqual(len(gimbal.moves), 18)
            self.assertGreater(len(set(gimbal.moves[:5])), 1, "Spot A 5 shots should apply small pan/tilt offsets")
            self.assertEqual(out["known_ok"], 15)
            self.assertEqual(out["unknown_ok"], 3)
        finally:
            gimbal.close()

    def test_cli_self_test_subprocess(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "test_spot_recognition.py"), "--self-test", "--mode", "auto"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", env=UTF8_ENV, check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr + proc.stdout)
        self.assertIn("15 次认对 15 次；未知点位 3 次正确拒识 3 次", proc.stdout)


class TestRun30MinBenchmarkScript(unittest.TestCase):
    """Verify 5-stage benchmark, P0-2 round pacing, P0-3 coordinate alignment, and Markdown export."""

    def test_false_alarm_rules(self) -> None:
        self.assertTrue(run_30min_test.is_false_alarm("empty", {"state": "DETECTED"}))
        self.assertFalse(run_30min_test.is_false_alarm("empty", {"state": "CLEAR"}))
        self.assertTrue(run_30min_test.is_false_alarm("lighting", {"state": "UNKNOWN_OBJ"}))
        self.assertFalse(run_30min_test.is_false_alarm("lighting", {"state": "UNREADABLE"}))
        self.assertTrue(run_30min_test.is_false_alarm("passerby", {"state": "DETECTED", "sound_alert": True}))
        self.assertFalse(run_30min_test.is_false_alarm("passerby", {"state": "UNKNOWN_OBJ", "sound_alert": False}))

    def test_no_frame_rate_round_inflation_when_advance_round_false(self) -> None:
        adict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
        mk = cv2.aruco.generateImageMarker(adict, 0, 64) if hasattr(cv2.aruco, "generateImageMarker") else cv2.aruco.drawMarker(adict, 0, 64)
        ref = np.full((480, 640, 3), (186, 190, 194), dtype=np.uint8)
        for x in range(40, 640, 60):
            cv2.line(ref, (x, 180), (x, 480), (142, 146, 150), 2)
        cv2.rectangle(ref, (36, 26), (120, 110), (255, 255, 255), -1)
        ref[36:100, 46:110] = cv2.cvtColor(mk, cv2.COLOR_GRAY2BGR)
        box_img = ref.copy()
        cv2.rectangle(box_img, (256, 286), (384, 396), (68, 118, 174), -1)

        refs = {"A": SpotRef("A", ref, list(DEFAULT_POLYGON), 0)}
        matcher, analyzer, tracker, stub = SpotMatcher(), BaselineDiffAnalyzer(enable_align=False), CrossRoundTracker(), run_30min_test._StubDetector()
        stub.boxes = [Detection("Flammable", 0.94, (0.40, 0.595, 0.60, 0.825), "flammable")]

        first = run_30min_test.evaluate_sample(box_img, refs, matcher, analyzer, tracker, stub, mode="aruco", advance_round=True)
        self.assertEqual(first["items"][0].rounds_present, 1)
        self.assertFalse(first["sound_alert"])

        # 10 consecutive intra-round frames MUST stay at Round 1 (no frame-rate escalation!)
        for _ in range(10):
            intra = run_30min_test.evaluate_sample(box_img, refs, matcher, analyzer, tracker, stub, mode="aruco", advance_round=False)
            self.assertEqual(intra["items"][0].rounds_present, 1)
            self.assertFalse(intra["sound_alert"])

        # Explicit next round advances cleanly to Round 2 and triggers sound_alert
        r2 = run_30min_test.evaluate_sample(box_img, refs, matcher, analyzer, tracker, stub, mode="aruco", advance_round=True)
        self.assertEqual(r2["items"][0].rounds_present, 2)
        self.assertTrue(r2["sound_alert"])

    def test_p0_3_shifted_camera_70px_aligned_polygon_no_false_clear(self) -> None:
        """Reproduces P0-3: +70px camera shift with edge box (0.14..0.28) must NOT drop to CLEAR."""
        rng = np.random.default_rng(42)
        ref = np.full((480, 640, 3), (185, 190, 195), dtype=np.uint8)
        for i in range(45):
            x, y = int(rng.integers(30, 590)), int(rng.integers(25, 190))
            cv2.rectangle(ref, (x, y), (x + 28, y + 22), (int(rng.integers(50, 140)), int(rng.integers(60, 150)), int(rng.integers(70, 160))), -1)
        for x in range(40, 620, 48):
            cv2.line(ref, (x, 200), (x, 470), (140, 145, 150), 2)

        # Draw flammable box at left edge of safety polygon in REF space: (0.14, 0.50, 0.28, 0.80)
        scene = ref.copy()
        cv2.rectangle(scene, (int(0.14 * 640), int(0.50 * 480)), (int(0.28 * 640), int(0.80 * 480)), (55, 110, 178), -1)
        # Shift live camera right by +70px (~11% width, inside 15% align tolerance)
        M = np.float32([[1, 0, 70], [0, 1, 0]])
        shifted_live = cv2.warpAffine(scene, M, (640, 480), borderMode=cv2.BORDER_REPLICATE)

        refs = {"A": SpotRef("A", ref, list(DEFAULT_POLYGON), 0)}
        matcher, analyzer, tracker, stub = SpotMatcher(), BaselineDiffAnalyzer(enable_align=True), CrossRoundTracker(), run_30min_test._StubDetector()
        # BaselineDiffAnalyzer runs detector on warped_bgr (ref space!), so detection bbox is in ref space
        stub.boxes = [Detection("Flammable", 0.93, (0.14, 0.50, 0.28, 0.80), "flammable")]

        res = run_30min_test.evaluate_sample(shifted_live, refs, matcher, analyzer, tracker, stub, mode="orb", advance_round=True)
        self.assertEqual(res["state"], "DETECTED", f"Shifted-camera edge box was wrongly dropped: {res}")
        self.assertGreaterEqual(res["items"][0].occupancy_pct, 8.0)

    def test_smoke_test_5_stages_headless_safety_and_distinct_header(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(cv2, "imshow", side_effect=cv2.error("headless build")),
                mock.patch.object(cv2, "waitKey", side_effect=cv2.error("headless build")),
                mock.patch.object(cv2, "destroyAllWindows", side_effect=cv2.error("headless build")),
            ):
                rows, md_path = run_30min_test.run_smoke_test(Path(tmp))
            self.assertEqual([r["key"] for r in rows], ["empty", "lighting", "passerby", "chair_vs_box", "edge_cases"])
            for r in rows:
                self.assertEqual(r["false_alarms"], 0, f"Unexpected false alarm in {r}")
                self.assertEqual(run_30min_test.stage_verdict(r), (True, "PASS"), f"Smoke stage must PASS: {r}")
            by_key = {r["key"]: r for r in rows}
            self.assertIn("DETECTED", by_key["chair_vs_box"]["states"])
            self.assertIn("UNREADABLE", by_key["edge_cases"]["states"])
            self.assertIn("UNKNOWN_OBJ", by_key["edge_cases"]["states"])
            self.assertIn("UNKNOWN_SPOT", by_key["edge_cases"]["states"])
            self.assertIn("CLEAR", by_key["edge_cases"]["states"])

            md = md_path.read_text(encoding="utf-8")
            self.assertIn("非现场实测 · 请勿粘贴至 Slide 10", md)
            self.assertIn("不代表真实模型准确率", md)
            self.assertNotIn("FAIL", md)

    def test_cli_smoke_test_subprocess(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proc = subprocess.run(
                [sys.executable, str(SCRIPTS_DIR / "run_30min_test.py"), "--smoke-test", "--out-dir", tmp],
                capture_output=True, text=True, encoding="utf-8", errors="replace", env=UTF8_ENV, check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr + proc.stdout)
            self.assertIn("| empty |", proc.stdout)
            self.assertTrue((Path(tmp) / "test_30min_report.md").is_file())

    def test_cli_smoke_test_on_legacy_cp1252_console_no_unicode_error(self) -> None:
        """Default Windows console (no PYTHONIOENCODING, PYTHONUTF8=0) must not raise UnicodeEncodeError."""
        env = {k: v for k, v in os.environ.items() if k != "PYTHONIOENCODING"}
        env["PYTHONUTF8"] = "0"
        with tempfile.TemporaryDirectory() as tmp:
            proc = subprocess.run(
                [sys.executable, str(SCRIPTS_DIR / "run_30min_test.py"), "--smoke-test", "--out-dir", tmp],
                capture_output=True, env=env, check=False,
            )
        err = proc.stderr.decode("utf-8", errors="replace")
        self.assertNotIn("UnicodeEncodeError", err)
        self.assertEqual(proc.returncode, 0, msg=err)
        self.assertIn("非现场实测", proc.stdout.decode("utf-8"))

    def test_main_reconfigures_cp1252_stdout_to_utf8_in_process(self) -> None:
        raw = io.BytesIO()
        cp1252_out = io.TextIOWrapper(raw, encoding="cp1252", errors="strict", write_through=True)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(sys, "stdout", cp1252_out):
            rc = run_30min_test.main(["--smoke-test", "--out-dir", tmp])
            cp1252_out.flush()
        self.assertEqual(rc, 0)
        self.assertIn("| chair_vs_box |", raw.getvalue().decode("utf-8"))


class TestRun30MinStageVerdicts(unittest.TestCase):
    """Gate 3 regression: a blind system (all CLEAR, max score 0.00) must never render PASS."""

    CLEAR = {"state": "CLEAR", "items": [], "top_score": 0.0, "sound_alert": False}

    @staticmethod
    def _row(key: str, results: list[dict]) -> dict:
        win, title = next((w, t) for k, w, t, _d, _e in run_30min_test.STAGES if k == key)
        row = run_30min_test.new_row(key, win, title)
        for res in results:
            run_30min_test.accumulate(row, res)
        return row

    @staticmethod
    def _det(category: str, score: float, state: str = "DETECTED", needs_human: bool = False) -> dict:
        item = {"category": category, "hazard_score": score, "needs_human": needs_human}
        return {"state": state, "items": [item], "top_score": score, "sound_alert": False}

    def _assert_fail(self, row: dict, fragment: str) -> None:
        ok, why = run_30min_test.stage_verdict(row)
        self.assertFalse(ok, f"{row['key']} should FAIL: {row}")
        self.assertIn(fragment, why)

    def test_all_clear_chair_vs_box_and_edge_cases_render_fail(self) -> None:
        rows = [self._row(k, [self.CLEAR] * 6) for k, *_ in run_30min_test.STAGES]
        by_key = {r["key"]: r for r in rows}
        self._assert_fail(by_key["chair_vs_box"], "全程无检出")
        self._assert_fail(by_key["edge_cases"], "UNREADABLE")
        md = run_30min_test.render_markdown_table(rows)
        lines = {ln.split("|")[1].strip(): ln for ln in md.splitlines() if ln.startswith("| ") and not ln.startswith("| 阶段")}
        for key in ("chair_vs_box", "edge_cases"):
            self.assertIn("FAIL", lines[key])
            self.assertFalse(lines[key].rstrip().endswith("| PASS |"), lines[key])
        self.assertIn("| PASS |", lines["empty"])  # an empty corridor seen as CLEAR is a genuine pass

    def test_chair_vs_box_requires_flammable_outscoring_non_flammable(self) -> None:
        self._assert_fail(self._row("chair_vs_box", [self._det("non_flammable", 3.0), self._det("flammable", 1.0)]), "≤")
        self._assert_fail(self._row("chair_vs_box", [self._det("non_flammable", 1.0)]), "未检出易燃物")
        self._assert_fail(self._row("chair_vs_box", [self._det("flammable", 5.0)]), "未检出不易燃物")
        self._assert_fail(self._row("chair_vs_box", [self._det("unknown", 4.0, "UNKNOWN_OBJ")]), "未检出易燃物")
        ok_row = self._row("chair_vs_box", [self.CLEAR, self._det("non_flammable", 0.4), self._det("flammable", 4.0)])
        self.assertEqual(run_30min_test.stage_verdict(ok_row), (True, "PASS"))

    def test_edge_cases_require_unreadable_unknown_and_clear(self) -> None:
        unreadable = {**self.CLEAR, "state": "UNREADABLE"}
        self._assert_fail(self._row("edge_cases", [unreadable, self.CLEAR]), "UNKNOWN_OBJ")
        self._assert_fail(self._row("edge_cases", [self._det("unknown", 2.0, "UNKNOWN_OBJ"), self.CLEAR]), "UNREADABLE")
        self._assert_fail(self._row("edge_cases", [unreadable, self._det("unknown", 2.0, "UNKNOWN_OBJ")]), "CLEAR")
        good = self._row("edge_cases", [unreadable, self._det("unknown", 2.0, "UNKNOWN_OBJ"), self.CLEAR])
        self.assertEqual(run_30min_test.stage_verdict(good), (True, "PASS"))
        via_needs_human = self._row("edge_cases", [unreadable, self._det("flammable", 1.2, needs_human=True), self.CLEAR])
        self.assertTrue(run_30min_test.stage_verdict(via_needs_human)[0])

    def test_baseline_lighting_passerby_and_empty_stage_rules(self) -> None:
        blind = {**self.CLEAR, "state": "UNKNOWN_SPOT"}
        self._assert_fail(self._row("empty", [blind] * 4), "CLEAR")
        self._assert_fail(self._row("empty", [self.CLEAR, self._det("flammable", 2.0)]), "误报")
        self._assert_fail(self._row("lighting", [blind, {**self.CLEAR, "state": "MISALIGNED"}]), "CLEAR/UNREADABLE")
        self.assertTrue(run_30min_test.stage_verdict(self._row("lighting", [{**self.CLEAR, "state": "UNREADABLE"}]))[0])
        self._assert_fail(self._row("passerby", [{**self._det("unknown", 7.0, "UNKNOWN_OBJ"), "sound_alert": True}]), "误报")
        self._assert_fail(self._row("passerby", []), "无采样帧")


class TestUSBCameraHotReplugRecovery(unittest.TestCase):
    """Verify Pi 5 dynamic /dev/v4l/by-id + /dev/video0..15 discovery & hot-replug recovery."""

    def test_candidate_indices_discovers_re_enumerated_linux_nodes_and_skips_isp(self) -> None:
        cam = USBCameraStream(index=0, auto_probe=True)
        by_id_links = [
            "/dev/v4l/by-id/usb-Generic_SIGMA_W420-video-index0",
            "/dev/v4l/by-id/platform-rpi-isp-node",
        ]
        realpath_map = {
            by_id_links[0]: "/dev/video4",
            by_id_links[1]: "/dev/video19",  # Pi 5 ISP node >= 19 must be skipped
        }
        existing_nodes = {"/dev/video2", "/dev/video4", "/dev/video15", "/dev/video19"}
        with (
            mock.patch.object(camera_capture.sys, "platform", "linux"),
            mock.patch.object(camera_capture.glob, "glob", return_value=by_id_links),
            mock.patch.object(camera_capture.os.path, "realpath", side_effect=lambda p: realpath_map.get(p, p)),
            mock.patch.object(camera_capture.os.path, "exists", side_effect=lambda p: p in existing_nodes),
        ):
            indices = cam._candidate_indices()
        self.assertEqual(indices, [0, 4, 2, 15])
        self.assertNotIn(19, indices)

    def test_capture_loop_auto_recovers_after_mid_stream_disconnect_to_new_index(self) -> None:
        state = {"phase": "cam0_ok"}
        green_frame = np.full((480, 640, 3), (20, 210, 40), dtype=np.uint8)
        blue_frame = np.full((480, 640, 3), (220, 60, 20), dtype=np.uint8)

        class _FakeCap:
            def __init__(self, idx: int) -> None:
                self.idx = idx
                self.opened = (idx == 0 and state["phase"] == "cam0_ok") or (idx == 2 and state["phase"] == "cam2_ok")

            def isOpened(self) -> bool:
                return self.opened

            def set(self, _prop: int, _val: float) -> bool:
                return True

            def get(self, _prop: int) -> float:
                return 0.0

            def grab(self) -> bool:
                if self.idx == 0:
                    return state["phase"] == "cam0_ok"
                if self.idx == 2:
                    return state["phase"] == "cam2_ok"
                return False

            def retrieve(self) -> tuple[bool, np.ndarray | None]:
                if self.idx == 0 and state["phase"] == "cam0_ok":
                    return True, green_frame.copy()
                if self.idx == 2 and state["phase"] == "cam2_ok":
                    return True, blue_frame.copy()
                return False, None

            def release(self) -> None:
                self.opened = False

        cam = USBCameraStream(index=0, reconnect_interval=0.2, stale_timeout_sec=0.5, auto_probe=True)
        with (
            mock.patch.object(camera_capture.cv2, "VideoCapture", side_effect=lambda idx, *_a, **_kw: _FakeCap(int(idx))),
            mock.patch.object(cam, "_candidate_indices", side_effect=lambda: [cam.active_index, 0, 2]),
        ):
            try:
                self.assertTrue(cam.start())
                self.assertEqual(cam.active_index, 0)
                ok, fr = cam.read()
                self.assertTrue(ok and fr is not None and int(fr[0, 0, 1]) == 210)

                # Simulate USB camera unplug: cam0 dies, no replacement plugged in yet
                state["phase"] = "unplugged"
                deadline = time.monotonic() + 2.0
                while cam.is_connected and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertFalse(cam.is_connected, "USBCameraStream should mark disconnected after 5 failed grabs")
                ok_lost, fr_lost = cam.read()
                self.assertFalse(ok_lost)
                self.assertIsNone(fr_lost)

                # Simulate USB camera replugged & Linux re-enumerating to /dev/video2
                state["phase"] = "cam2_ok"
                deadline = time.monotonic() + 2.5
                while (not cam.is_connected or cam.active_index != 2) and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(cam.is_connected, "USBCameraStream did not auto-recover after replug")
                self.assertEqual(cam.active_index, 2)
                ok2, fr2 = cam.read()
                self.assertTrue(ok2 and fr2 is not None and int(fr2[0, 0, 0]) == 220)
            finally:
                cam.stop()


if __name__ == "__main__":
    unittest.main()
