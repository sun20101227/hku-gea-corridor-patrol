"""Detection server for the Orange Pi 5 Plus NPU (RK3588), used by the Pi 5 backend.

The Pi keeps the camera, gimbal and web UI; it POSTs each frame (JPEG) here and
gets the boxes back. Pre/post-processing mirrors backend/vision/yolo_detector.py
``_OrtYoloModel`` (letterbox 114, class-agnostic NMS), so the Pi's CPU fallback
gives the same kind of answer.

On the Orange Pi (Ubuntu / Orange Pi OS with the RKNPU driver):
    pip install rknn-toolkit-lite2 opencv-python-headless numpy
    python3 npu_server.py --model monster_fireguard_g3_416.rknn --port 9000

    POST /detect?conf=0.25&iou=0.5[&classes=0,1]   body: JPEG
      -> {"dets": [[x1, y1, x2, y2, class_id, score], ...], "infer_ms": 23.1}
    GET  /health -> {"ok": true, "model": "...", "imgsz": 416}

Only standard library + numpy + cv2 + rknnlite, so it runs on a stock image.
"""
from __future__ import annotations

import argparse
import json
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import cv2
import numpy as np

MAX_BODY = 8 * 1024 * 1024


def model_key(name: str) -> str:
    """Same rule as backend.vision.yolo_detector.npu_model_key."""
    stem = Path(name).name
    for suffix in (".onnx", ".rknn"):
        if stem.lower().endswith(suffix):
            stem = stem[: -len(suffix)]
    for tag in ("_int8", "_fp16", "_fp32"):
        if stem.lower().endswith(tag):
            stem = stem[: -len(tag)]
    return stem


class NpuModel:
    def __init__(self, path: Path, imgsz: int, cores: str) -> None:
        from rknnlite.api import RKNNLite  # type: ignore

        self.path = path
        self.key = model_key(path.name)
        self.imgsz = imgsz
        self._rknn = RKNNLite()
        if self._rknn.load_rknn(str(path)) != 0:
            raise RuntimeError(f"load_rknn failed: {path}")
        mask = {"0": RKNNLite.NPU_CORE_0, "1": RKNNLite.NPU_CORE_1, "2": RKNNLite.NPU_CORE_2,
                "all": RKNNLite.NPU_CORE_0_1_2, "auto": RKNNLite.NPU_CORE_AUTO}[cores]
        if self._rknn.init_runtime(core_mask=mask) != 0:
            raise RuntimeError("init_runtime failed (is the RKNPU driver loaded?)")
        self._lock = threading.Lock()

    def detect(self, frame: np.ndarray, conf: float, iou: float, classes: list[int] | None) -> tuple[list, float]:
        h, w = frame.shape[:2]
        size = self.imgsz
        scale = min(size / float(w), size / float(h))
        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        pad_x, pad_y = (size - nw) // 2, (size - nh) // 2
        canvas = np.full((size, size, 3), 114, dtype=np.uint8)
        canvas[pad_y:pad_y + nh, pad_x:pad_x + nw] = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
        rgb = canvas[:, :, ::-1][None]  # NHWC uint8; normalisation is baked into the .rknn
        t0 = time.perf_counter()
        with self._lock:
            out = self._rknn.inference(inputs=[np.ascontiguousarray(rgb)])[0]
        infer_ms = (time.perf_counter() - t0) * 1000.0
        preds = np.asarray(out, dtype=np.float32).reshape(out.shape[-2], out.shape[-1]).T  # (N, 4 + nc)
        if preds.shape[1] <= 4:
            return [], infer_ms
        scores_all = preds[:, 4:]
        if classes:
            keep_cols = [c for c in classes if c < scores_all.shape[1]]
            masked = np.zeros_like(scores_all)
            masked[:, keep_cols] = scores_all[:, keep_cols]
            scores_all = masked
        cls_ids = scores_all.argmax(axis=1)
        scores = scores_all[np.arange(len(cls_ids)), cls_ids]
        keep = scores >= conf
        if not np.any(keep):
            return [], infer_ms
        boxes, scores, cls_ids = preds[keep, :4], scores[keep], cls_ids[keep]
        x1 = (boxes[:, 0] - boxes[:, 2] / 2 - pad_x) / scale
        y1 = (boxes[:, 1] - boxes[:, 3] / 2 - pad_y) / scale
        bw, bh = boxes[:, 2] / scale, boxes[:, 3] / scale
        rects = np.stack([x1, y1, bw, bh], axis=1).tolist()
        idx = cv2.dnn.NMSBoxes(rects, scores.astype(float).tolist(), float(conf), float(iou))
        dets = []
        for i in np.array(idx).reshape(-1):
            dets.append([
                round(max(0.0, float(x1[i]) / w), 5), round(max(0.0, float(y1[i]) / h), 5),
                round(min(1.0, float(x1[i] + bw[i]) / w), 5), round(min(1.0, float(y1[i] + bh[i]) / h), 5),
                int(cls_ids[i]), round(float(scores[i]), 4),
            ])
        return dets, infer_ms


class ModelPool:
    """One model copy per NPU core; concurrent requests run on different cores.

    On the RK3588 a big model in 3-core mode is barely faster than on one core,
    so three copies give ~3x the throughput when the Pi keeps 3 frames in flight.
    """

    def __init__(self, path: Path, imgsz: int, cores: str) -> None:
        masks = ["0", "1", "2"] if cores == "pool" else [cores]
        self.models = [NpuModel(path, imgsz, m) for m in masks]
        self.path, self.key, self.imgsz = path, self.models[0].key, imgsz
        self._free: "queue.Queue[NpuModel]" = queue.Queue()
        for m in self.models:
            self._free.put(m)

    def detect(self, frame: np.ndarray, conf: float, iou: float, classes: list[int] | None) -> tuple[list, float]:
        m = self._free.get()
        try:
            return m.detect(frame, conf, iou, classes)
        finally:
            self._free.put(m)


def make_handler(model: "ModelPool"):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: dict) -> None:
            data = json.dumps(body).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            if urlparse(self.path).path == "/health":
                self._send(200, {"ok": True, "model": model.path.name, "key": model.key, "imgsz": model.imgsz,
                                 "workers": len(model.models)})
            else:
                self._send(404, {"ok": False})

        def do_POST(self) -> None:  # noqa: N802
            url = urlparse(self.path)
            if url.path != "/detect":
                self._send(404, {"ok": False})
                return
            want = (self.headers.get("X-Model") or "").strip()
            if want and want != model.key:
                # The Pi switched models: refuse rather than answer with the wrong class list.
                self._send(409, {"ok": False, "detail": f"serving {model.key}, not {want}"})
                return
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > MAX_BODY:
                self._send(413, {"ok": False, "detail": "bad body size"})
                return
            frame = cv2.imdecode(np.frombuffer(self.rfile.read(n), np.uint8), cv2.IMREAD_COLOR)
            if frame is None:
                self._send(400, {"ok": False, "detail": "not an image"})
                return
            q = parse_qs(url.query)
            conf = float(q.get("conf", ["0.25"])[0])
            iou = float(q.get("iou", ["0.5"])[0])
            classes = [int(c) for c in q.get("classes", [""])[0].split(",") if c.strip()] or None
            dets, ms = model.detect(frame, conf, iou, classes)
            self._send(200, {"dets": dets, "infer_ms": round(ms, 1)})

        def log_message(self, *args) -> None:  # keep the console quiet at 10+ req/s
            pass

    return Handler


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--imgsz", type=int, default=416)
    ap.add_argument("--host", default="::", help="'::' listens on IPv4 and IPv6 (link-local works without config)")
    ap.add_argument("--port", type=int, default=9000)
    ap.add_argument("--cores", choices=["pool", "0", "1", "2", "all", "auto"], default="pool",
                    help="pool = one model copy per NPU core (best throughput)")
    args = ap.parse_args()
    model = ModelPool(args.model, args.imgsz, args.cores)
    ThreadingHTTPServer.address_family = __import__("socket").AF_INET6 if ":" in args.host else __import__("socket").AF_INET
    srv = ThreadingHTTPServer((args.host, args.port), make_handler(model))
    print(f"NPU server: {args.model.name} @ {args.imgsz}px on [{args.host}]:{args.port}", flush=True)
    srv.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
