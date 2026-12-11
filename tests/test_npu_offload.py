"""NPU co-processor offload (Orange Pi 5 Plus): remote results + CPU fallback."""
from __future__ import annotations

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

from backend.vision.baseline_diff import Detection
from backend.vision.yolo_detector import _RemoteNpuModel


class _FakeLocal:
    names = {0: "flammable", 1: "non_flammable"}
    imgsz = 416
    fixed_conf = None

    def __init__(self) -> None:
        self.calls = 0

    def detect(self, frame, conf, iou=0.5, classes=None):
        self.calls += 1
        return [Detection(label="non_flammable", confidence=0.5, bbox=[0.0, 0.0, 0.1, 0.1],
                          category="non_flammable", in_zone=False)]


class _Handler(BaseHTTPRequestHandler):
    seen_query = ""

    def do_POST(self):  # noqa: N802
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        _Handler.seen_query = self.path
        body = json.dumps({"dets": [[0.1, 0.2, 0.5, 0.6, 0, 0.91]], "infer_ms": 20.0}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class TestRemoteNpuModel(unittest.TestCase):
    def setUp(self) -> None:
        self.frame = np.zeros((360, 640, 3), dtype=np.uint8)

    def test_remote_results_are_mapped_and_normalised(self) -> None:
        srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            local = _FakeLocal()
            m = _RemoteNpuModel(f"http://127.0.0.1:{srv.server_address[1]}", local, timeout=2.0)
            dets = m.detect(self.frame, conf=0.3, classes=[0, 1])
            self.assertEqual(local.calls, 0)
            self.assertEqual(len(dets), 1)
            self.assertEqual(dets[0].category, "flammable")
            self.assertAlmostEqual(dets[0].confidence, 0.91)
            self.assertTrue(all(0.0 <= v <= 1.0 for v in dets[0].bbox))
            self.assertIn("classes=0,1", _Handler.seen_query)
            self.assertEqual(m.status()["last_backend"], "npu")
        finally:
            srv.shutdown()

    def test_unreachable_npu_falls_back_to_cpu_and_backs_off(self) -> None:
        local = _FakeLocal()
        m = _RemoteNpuModel("http://127.0.0.1:9", local, timeout=0.5, backoff=60.0)
        dets = m.detect(self.frame, conf=0.3)
        self.assertEqual(local.calls, 1)
        self.assertEqual(dets[0].category, "non_flammable")
        self.assertEqual(m.status()["last_backend"], "cpu")
        self.assertIsNotNone(m.status()["last_error"])
        m.detect(self.frame, conf=0.3)  # inside the back-off window: no new remote attempt
        self.assertEqual(local.calls, 2)


if __name__ == "__main__":
    unittest.main()


def _serve(handler_cls):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


class _HealthyNpu(BaseHTTPRequestHandler):
    """npu_server.py look-alike: /health lists one model with 2 classes."""

    nc = 2
    posts = 0
    last_size = None

    def do_GET(self):  # noqa: N802
        body = json.dumps({"ok": True, "key": "m", "nc": self.nc,
                           "models": [{"key": "m", "nc": self.nc}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):  # noqa: N802
        import cv2

        n = int(self.headers.get("Content-Length") or 0)
        img = cv2.imdecode(np.frombuffer(self.rfile.read(n), np.uint8), cv2.IMREAD_COLOR)
        type(self).posts += 1
        type(self).last_size = img.shape[:2]

        body = json.dumps({"dets": [[0.1, 0.2, 0.5, 0.6, 0, 0.9]], "infer_ms": 5.0}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class TestNpuLink(unittest.TestCase):
    def setUp(self) -> None:
        self.frame = np.zeros((360, 640, 3), dtype=np.uint8)

    def test_fails_over_to_the_second_route(self):
        from backend.vision.npu_link import NpuLink

        class A(_HealthyNpu):
            posts = 0

        srv, good = _serve(A)
        try:
            # first route: nothing listens there; second: a healthy NPU
            link = NpuLink(["http://127.0.0.1:9", good], start=False, timeout=0.5)
            link.probe_once()
            self.assertEqual(link.current("m", 2), good)
            local = _FakeLocal()
            m = _RemoteNpuModel(link, local, model_name="m.onnx")
            dets = m.detect(self.frame, conf=0.3)
            self.assertEqual(local.calls, 0)
            self.assertEqual(dets[0].category, "flammable")
            self.assertEqual(m.status()["url"], good)
            # frames are shrunk to the model input before sending (640x360 -> 416x234)
            self.assertEqual(max(A.last_size), 416)
        finally:
            srv.shutdown()

    def test_class_count_mismatch_stays_on_the_cpu(self):
        from backend.vision.npu_link import NpuLink

        class B(_HealthyNpu):
            nc = 45  # the Orange Pi still holds another vocabulary
            posts = 0

        srv, url = _serve(B)
        try:
            link = NpuLink([url], start=False, timeout=0.5)
            link.probe_once()
            local = _FakeLocal()  # 2 classes
            m = _RemoteNpuModel(link, local, model_name="m.onnx")
            m.detect(self.frame, conf=0.3)
            self.assertEqual(local.calls, 1)
            self.assertEqual(B.posts, 0)
        finally:
            srv.shutdown()

    def test_route_marked_failed_is_skipped(self):
        from backend.vision.npu_link import NpuLink

        class C(_HealthyNpu):
            posts = 0

        srv, url = _serve(C)
        try:
            link = NpuLink([url], start=False, timeout=0.5)
            link.probe_once()
            link.mark_failed(url)
            self.assertIsNone(link.current("m", 2))
        finally:
            srv.shutdown()


class TestNpuServerHandler(unittest.TestCase):
    """tools/orangepi/npu_server.py: several models, X-Model / X-Classes checks."""

    def test_multi_model_routing_and_class_check(self):
        import importlib.util
        import urllib.error
        import urllib.request
        from pathlib import Path

        import cv2

        spec = importlib.util.spec_from_file_location(
            "npu_server", Path(__file__).resolve().parents[1] / "tools" / "orangepi" / "npu_server.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class FakePool:
            def __init__(self, key, nc):
                self.key, self.nc, self.imgsz = key, nc, 416
                self.path = Path(key + ".rknn")
                self.models = [object()]

            def detect(self, frame, conf, iou, classes):
                return [[0.1, 0.1, 0.2, 0.2, self.nc - 1, 0.9]], 3.0

        models = {"x": FakePool("x", 45), "blockage": FakePool("blockage", 3)}
        srv = ThreadingHTTPServer(("127.0.0.1", 0), mod.make_handler(models))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        jpg = cv2.imencode(".jpg", np.zeros((20, 20, 3), np.uint8))[1].tobytes()

        def post(key, nc):
            req = urllib.request.Request(base + "/detect", data=jpg, method="POST",
                                         headers={"X-Model": key, "X-Classes": str(nc)})
            try:
                with urllib.request.urlopen(req, timeout=3) as r:
                    return r.status, json.loads(r.read())
            except urllib.error.HTTPError as e:
                return e.code, None

        try:
            self.assertEqual(post("blockage", 3)[1]["dets"][0][4], 2)
            self.assertEqual(post("x", 45)[1]["dets"][0][4], 44)
            self.assertEqual(post("x", 37)[0], 409)  # wrong vocabulary
            self.assertEqual(post("nope", 3)[0], 409)  # model not loaded
            with urllib.request.urlopen(base + "/health", timeout=3) as r:
                h = json.loads(r.read())
            self.assertEqual(sorted(m["key"] for m in h["models"]), ["blockage", "x"])
            self.assertEqual(h["requests"], 2)
        finally:
            srv.shutdown()


class TestComputePreference(unittest.TestCase):
    def test_cpu_pin_and_route_pins(self):
        from backend.vision.npu_link import USB_URL, NpuLink

        link = NpuLink([USB_URL, "http://10.0.0.5:9000"], start=False)
        healthy = {"ok": True, "models": [{"key": "m", "nc": 2}]}
        link._health = {USB_URL: dict(healthy), "http://10.0.0.5:9000": dict(healthy)}
        self.assertEqual(link.current("m", 2), USB_URL)
        link.set_prefer("wifi")
        self.assertEqual(link.current("m", 2), "http://10.0.0.5:9000")
        link.set_prefer("cpu")
        self.assertIsNone(link.current("m", 2))
        with self.assertRaises(ValueError):
            link.set_prefer("gpu")

    def test_choice_survives_restart(self):
        import tempfile
        from pathlib import Path

        from backend.vision.npu_link import NpuLink

        with tempfile.TemporaryDirectory() as d:
            f = str(Path(d) / "prefer.txt")
            a = NpuLink(["http://x:9000"], start=False)
            a.load_prefer(f)
            a.set_prefer("cpu")
            b = NpuLink(["http://x:9000"], start=False)
            b.load_prefer(f)
            self.assertEqual(b.prefer, "cpu")


class TestFeedbackDataset(unittest.TestCase):
    def test_review_writes_yolo_labels(self):
        import json
        import tempfile
        from pathlib import Path

        from backend.core.feedback_dataset import FeedbackDataset

        with tempfile.TemporaryDirectory() as d:
            fd = FeedbackDataset(d)
            frame = np.full((100, 200, 3), 128, np.uint8)
            target = ("flammable", (0.1, 0.1, 0.5, 0.5))
            others = [("flammable", (0.1, 0.1, 0.5, 0.5)), ("non_flammable", (0.6, 0.6, 0.9, 0.9))]
            sid = fd.add_review(frame, "mark_wrong", target, others)
            rows = (Path(d) / "training_feedback" / "labels" / f"{sid}.txt").read_text().split()
            # the wrong box is left out (hard negative); the other box stays
            self.assertEqual(rows[0], "1")
            self.assertEqual(len(rows), 5)
            sid2 = fd.add_review(frame, "confirm_correct", target, others)
            lines = (Path(d) / "training_feedback" / "labels" / f"{sid2}.txt").read_text().strip().splitlines()
            self.assertEqual(sorted(l.split()[0] for l in lines), ["0", "1"])
            self.assertEqual(fd.stats(), {"total": 2, "by_action": {"mark_wrong": 1, "confirm_correct": 1}})
            entry = json.loads((Path(d) / "training_feedback" / "manifest.jsonl").read_text().splitlines()[0])
            self.assertEqual(entry["source"], "patrol")
            self.assertGreater(len(fd.export_zip()), 100)
