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
