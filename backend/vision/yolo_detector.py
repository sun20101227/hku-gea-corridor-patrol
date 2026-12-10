"""YOLO object detector abstractions and projector-grade HUD/diff renderer.

Implements Section 2.4 of the HKU GEA Corridor Sentinel architecture contract:
- ``BaseYoloDetector``: unified detector interface returning normalized ``0..1`` boxes.
- ``UltralyticsYoloDetector``: loads custom ``best.pt`` (e-bike / bicycle) plus
  optional ``yolo11n.pt`` (person) with thread-safe ``imgsz=640`` inference and
  IoU deduplication.
- ``MockYoloDetector``: reads ``camera.get_ground_truth_boxes()`` when running on
  ``SyntheticCorridorCamera`` with realistic confidence jitter so simulated boxes
  align pixel-for-pixel with rendered objects.
- ``create_detector``: automatic hardware/model resolution with graceful fallback.
- ``render_overlay``: renders ``"raw"``, ``"diff"`` (glowing amber/crimson diff
  heatmap), and ``"hud"`` (Apple-inspired minimal frosted projector banner,
  corner-bracket ROI, and color-coded detection pills readable from 10 m away).
"""

from __future__ import annotations

import json
import logging
import os
import platform
import random
import threading
import time
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from pathlib import Path
from typing import TYPE_CHECKING, Any, Sequence

import cv2
import numpy as np

from .enhance import enhance_for_detection
from concurrent.futures import ThreadPoolExecutor

# Runs the fusion pile model next to the item model (one job per in-flight frame).
_FUSE_POOL = ThreadPoolExecutor(max_workers=3, thread_name_prefix="sentinel-fuse")

from .baseline_diff import AnalysisResult, Detection, bbox_to_pixels, normalize_bbox
from .taxonomy import classify_label, item_name, missing_patrol_classes, unmapped_model_classes

if TYPE_CHECKING:
    from .npu_link import NpuLink
    from backend.hardware.camera_capture import BaseCamera

logger = logging.getLogger(__name__)


def default_yolo_imgsz(machine: str | None = None) -> int:
    """Return optimal default YOLO ``imgsz``: ``416`` on ARM/Raspberry Pi 5, ``640`` on x86."""
    arch = (machine if machine is not None else platform.machine()).strip().lower()
    if any(tok in arch for tok in ("arm", "aarch64")):
        return 416
    return 640


def resolve_yolo_imgsz(imgsz: int | None = None, machine: str | None = None) -> int:
    """Resolve explicit ``imgsz`` or fall back to platform-appropriate default."""
    if imgsz is None or int(imgsz) <= 0:
        return default_yolo_imgsz(machine)
    return max(128, min(1280, int(imgsz)))

# Apple HIG inspired semantic palette (OpenCV BGR tuples)
_COL_GREEN = (89, 199, 52)       # #34C759 — CLEAR
_COL_ORANGE = (0, 149, 255)      # #FF9500 — CHECKING / P2_OBSTACLE / bicycle
_COL_RED = (48, 59, 255)         # #FF3B30 — P1_FLAMMABLE / high-priority alert
_COL_INDIGO = (214, 86, 88)      # #5856D6 — UNREADABLE / MISALIGNED
_COL_BLUE = (227, 113, 0)        # #0071E3 — NO_REF / brand accent
_COL_SKY = (255, 132, 10)        # #0A84FF — person bounding box
_COL_GLASS = (30, 28, 28)        # #1C1C1E — dark frosted charcoal bar
_COL_TEXT = (247, 245, 245)      # #F5F5F7 — crisp off-white primary text
_COL_MUTED = (176, 174, 170)     # muted secondary readout
_COL_HAIRLINE = (78, 76, 74)     # subtle 1px specular border


def _classify_label(raw_label: str) -> tuple[str, str]:
    """Map a YOLO / simulator class name to canonical ``(category, label)``.

    Delegates to the explicit dictionary in :mod:`backend.vision.taxonomy`
    (no substring matching); unlisted names return ``("unknown", name)``.
    """
    return classify_label(raw_label)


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


_HELMET_LABELS: frozenset[str] = frozenset({"NO HELMET", "HELMET DETECTED"})


def _dedup_group(det: Detection) -> str:
    """Partition helmet-classifier labels from generic COCO ``Person`` detections.

    Prevents higher-confidence generic ``Person`` boxes from suppressing
    official HKU workshop ``NO HELMET`` / ``HELMET DETECTED`` outputs on
    close-up overlap, while still deduplicating contradictory helmet vs
    no-helmet predictions on the same head.
    """
    if det.label.strip().upper() in _HELMET_LABELS:
        return "helmet_head"
    return det.category


def _deduplicate_detections(
    detections: list[Detection], iou_thresh: float = 0.60
) -> list[Detection]:
    ordered = sorted(detections, key=lambda d: d.confidence, reverse=True)
    kept: list[Detection] = []
    for cand in ordered:
        cand_group = _dedup_group(cand)
        if any(
            _dedup_group(k) == cand_group and _box_iou(k.bbox, cand.bbox) >= iou_thresh
            for k in kept
        ):
            continue
        kept.append(cand)
    return kept


def _resolve_existing_weight(raw_path: str | None) -> Path | None:
    """Resolve an existing local weight file without triggering offline downloads."""
    if not raw_path:
        return None
    candidate = Path(raw_path).expanduser()
    project_root = Path(__file__).resolve().parents[2]
    for rel in (candidate, project_root / candidate, project_root / "models" / candidate):
        if rel.is_file() or _is_ncnn_model_dir(rel):
            return rel.resolve()
    return None


def _is_ncnn_model_dir(path: Path) -> bool:
    """Ultralytics NCNN exports are directories (``best_ncnn_model/``) holding ``model.ncnn.param``."""
    try:
        return path.is_dir() and (path / "model.ncnn.param").is_file()
    except OSError:
        return False


def _fixed_export_imgsz(path: Path) -> int | None:
    """Input size baked into a static ONNX export (Ultralytics ``imgsz`` metadata), else None.

    Running a fixed 320x320 export at the Pi default ``imgsz=416`` fails, so the
    model's own size wins for ``.onnx`` files.
    """
    if path.suffix.lower() != ".onnx":
        return None
    try:
        import ast

        import onnxruntime as ort  # type: ignore

        sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        shape = sess.get_inputs()[0].shape
        if len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int):
            return int(max(shape[2], shape[3]))
        meta = sess.get_modelmeta().custom_metadata_map.get("imgsz")
        if meta:
            val = ast.literal_eval(meta)
            return int(max(val)) if isinstance(val, (list, tuple)) else int(val)
    except Exception as exc:  # pragma: no cover - onnxruntime missing / unreadable file
        logger.debug("Could not read ONNX input size from %s: %s", path, exc)
    return None


# People are boxed on the live overlay at ~1 Hz (the 2-class patrol model runs every frame).
PEOPLE_LIVE_PERIOD_SEC = 1.0


class _OrtYoloModel:
    """Lean ONNX Runtime runner for Ultralytics YOLOv8/11 detect exports.

    Ultralytics' ONNX path costs ~160 ms/frame on a loaded Pi 5; calling
    onnxruntime directly with 2 intra-op threads is ~74 ms for the same 320px
    model (measured 2026-12-10). Output layout: ``[1, 4 + nc, N]`` (cx, cy, w, h
    in input pixels, then per-class scores).
    """

    def __init__(self, path: Path, threads: int = 2) -> None:
        import ast

        import onnxruntime as ort  # type: ignore

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, int(threads))
        opts.inter_op_num_threads = 1
        # No busy-waiting between ops: +10 % latency but -27 % CPU on the Pi 5
        # (2026-12-11), which the camera, stream encoder and analysis need.
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self._session = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
        inp = self._session.get_inputs()[0]
        self._input_name = inp.name
        shape = inp.shape
        self.imgsz = int(shape[2]) if len(shape) == 4 and isinstance(shape[2], int) else 640
        meta = self._session.get_modelmeta().custom_metadata_map
        try:
            names = ast.literal_eval(meta.get("names", "{}"))
        except (ValueError, SyntaxError):
            names = {}
        self.names: dict[int, str] = {int(k): str(v) for k, v in dict(names).items()}
        # Open-vocabulary exports carry their own threshold: zero-shot scores sit
        # around 0.15-0.45, so the 2-class model's 0.40 slider would hide everything.
        try:
            self.fixed_conf: float | None = float(meta["patrol_conf"]) if "patrol_conf" in meta else None
        except ValueError:
            self.fixed_conf = None

    def detect(
        self, frame_bgr: np.ndarray, conf: float, iou: float = 0.5, classes: list[int] | None = None
    ) -> list[Detection]:
        fixed = getattr(self, "fixed_conf", None)
        if fixed is not None:
            conf = fixed
        h, w = frame_bgr.shape[:2]
        size = self.imgsz
        scale = min(size / float(w), size / float(h))
        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        pad_x, pad_y = (size - nw) // 2, (size - nh) // 2
        canvas = np.full((size, size, 3), 114, dtype=np.uint8)
        canvas[pad_y:pad_y + nh, pad_x:pad_x + nw] = cv2.resize(frame_bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)
        blob = canvas[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0

        out = self._session.run(None, {self._input_name: blob})[0]
        preds = out[0].T  # (N, 4 + nc)
        if preds.shape[1] <= 4:
            return []
        scores_all = preds[:, 4:]
        if classes:
            # Keep only the requested classes (e.g. COCO person = 0).
            keep_cols = [c for c in classes if c < scores_all.shape[1]]
            masked = np.zeros_like(scores_all)
            masked[:, keep_cols] = scores_all[:, keep_cols]
            scores_all = masked
        cls_ids = scores_all.argmax(axis=1)
        scores = scores_all[np.arange(len(cls_ids)), cls_ids]
        keep = scores >= conf
        if not np.any(keep):
            return []
        boxes, scores, cls_ids = preds[keep, :4], scores[keep], cls_ids[keep]
        x1 = (boxes[:, 0] - boxes[:, 2] / 2 - pad_x) / scale
        y1 = (boxes[:, 1] - boxes[:, 3] / 2 - pad_y) / scale
        bw, bh = boxes[:, 2] / scale, boxes[:, 3] / scale
        # Class-agnostic NMS: one box per object. Class-aware NMS kept a "clutter"
        # and a "flammable" box on the same bag, which flickered between frames.
        rects = np.stack([x1, y1, bw, bh], axis=1).tolist()
        idx = cv2.dnn.NMSBoxes(rects, scores.astype(float).tolist(), float(conf), float(iou))
        detections: list[Detection] = []
        for i in np.array(idx).reshape(-1):
            cid = int(cls_ids[i])
            raw_name = self.names.get(cid, str(cid))
            category, label = _classify_label(raw_name)
            norm = [float(x1[i]) / w, float(y1[i]) / h, float(x1[i] + bw[i]) / w, float(y1[i] + bh[i]) / h]
            detections.append(
                Detection(
                    item=item_name(raw_name),
                    label=label,
                    confidence=round(float(scores[i]), 4),
                    bbox=normalize_bbox(norm, w, h),  # already 0..1: only clamps
                    category=category,
                    in_zone=False,
                )
            )
        return detections


def npu_model_key(name: str) -> str:
    """'yolo_world_x_416_fp16.rknn' and 'yolo_world_x_416.onnx' -> 'yolo_world_x_416'."""
    stem = Path(str(name)).name
    for suffix in (".onnx", ".rknn"):
        if stem.lower().endswith(suffix):
            stem = stem[: -len(suffix)]
    for tag in ("_int8", "_fp16", "_fp32"):
        if stem.lower().endswith(tag):
            stem = stem[: -len(tag)]
    return stem


class _RemoteNpuModel:
    """Offload the main model to an NPU co-processor (Orange Pi 5 Plus, RK3588).

    Same interface as ``_OrtYoloModel``. Each frame is JPEG-encoded and POSTed to
    ``tools/orangepi/npu_server.py``, which runs the RKNN conversion of the same
    model and returns ``[x1, y1, x2, y2, class_id, score]`` rows (normalised).
    Class names, input size and the fixed threshold come from the local ONNX
    file, which also serves as the CPU fallback: on any error or timeout the
    frame is run locally and the remote side is skipped for ``backoff`` seconds.
    """

    def __init__(self, url: "str | NpuLink", local: "_OrtYoloModel", timeout: float = 3.0, backoff: float = 10.0,
                 model_name: str = "") -> None:
        from .npu_link import NpuLink

        # A NpuLink chooses among USB / Wi-Fi routes; a plain URL is one fixed route.
        self.link: NpuLink | None = url if isinstance(url, NpuLink) else None
        self.url = None if self.link is not None else str(url).rstrip("/")
        self.model_key = npu_model_key(model_name)
        self._local_lock = threading.Lock()
        self.local = local
        self.names = local.names
        # Number of classes the local model has: the NPU must have the same, or
        # its class ids would mislabel every box (old vs new vocabulary).
        self.nc: int | None = len(local.names) if getattr(local, "names", None) else None
        self.imgsz = local.imgsz
        self.fixed_conf = getattr(local, "fixed_conf", None)
        self.timeout = float(timeout)
        self.backoff = float(backoff)
        self._skip_until = 0.0
        self.last_backend = "none"
        self.last_url: str | None = None
        self.last_remote_ms: float | None = None
        self.last_error: str | None = None

    def status(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "url": self.last_url or self.url,
            "active": self.last_backend == "npu",
            "last_backend": self.last_backend,
            "via": ("usb" if (self.last_url or "").startswith("http://127.0.0.1") else "wifi") if self.last_url else None,
            "remote_ms": self.last_remote_ms,
            "last_error": self.last_error,
            "model_key": self.model_key,
        }
        if self.link is not None:
            out.update(self.link.status())
        return out

    def _route(self) -> str | None:
        if self.link is not None:
            return self.link.current(self.model_key or None, self.nc)
        return self.url if time.monotonic() >= self._skip_until else None

    def detect(
        self, frame_bgr: np.ndarray, conf: float, iou: float = 0.5, classes: list[int] | None = None
    ) -> list[Detection]:
        for _attempt in range(2):  # current route, then the other one (USB <-> Wi-Fi)
            url = self._route()
            if url is None:
                break
            try:
                return self._remote(url, frame_bgr, conf, iou, classes)
            except Exception as exc:  # noqa: BLE001 - any failure: next route, then the CPU
                if self.link is not None:
                    self.link.mark_failed(url)
                else:
                    self._skip_until = time.monotonic() + self.backoff
                if self.last_error != str(exc):
                    logger.warning("NPU co-processor %s unavailable (%s).", url, exc)
                self.last_error = str(exc)
        self.last_backend = "cpu"
        with self._local_lock:  # one CPU inference at a time on the Pi
            return self.local.detect(frame_bgr, conf, iou, classes)

    def _remote(self, url: str, frame_bgr: np.ndarray, conf: float, iou: float,
                classes: list[int] | None) -> list[Detection]:
        fixed = self.fixed_conf
        if fixed is not None:
            conf = fixed
        # The NPU letterboxes to imgsz anyway: send at that size (a 640x360 frame
        # shrinks ~2.4x, a photo tile 10x+), boxes come back normalised.
        h0, w0 = frame_bgr.shape[:2]
        side = max(h0, w0)
        if self.imgsz and side > self.imgsz * 1.1:
            sc = float(self.imgsz) / side
            frame_bgr = cv2.resize(frame_bgr, (max(1, round(w0 * sc)), max(1, round(h0 * sc))),
                                   interpolation=cv2.INTER_AREA)
        ok, enc = cv2.imencode(".jpg", frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if not ok:
            raise RuntimeError("JPEG encode failed")
        query = f"?conf={conf:.4f}&iou={iou:.3f}" + (f"&classes={','.join(map(str, classes))}" if classes else "")
        headers = {"Content-Type": "image/jpeg", "X-Model": self.model_key}
        if self.nc:
            headers["X-Classes"] = str(self.nc)
        req = urllib.request.Request(url + "/detect" + query, data=enc.tobytes(), headers=headers, method="POST")
        t0 = time.perf_counter()
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:  # noqa: S310 - operator-configured URL
            payload = json.loads(resp.read().decode("utf-8"))
        self.last_remote_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        self.last_url = url
        h, w = h0, w0
        out: list[Detection] = []
        for x1, y1, x2, y2, cid, score in payload.get("dets", []):
            raw_name = self.names.get(int(cid), str(int(cid)))
            category, label = _classify_label(raw_name)
            out.append(Detection(label=label, confidence=round(float(score), 4), item=item_name(raw_name),
                                 bbox=normalize_bbox([float(x1), float(y1), float(x2), float(y2)], w, h),
                                 category=category, in_zone=False))
        self.last_backend = "npu"
        self.last_error = None
        return out


def _ascii_safe(text: str) -> str:
    """Strip non-ASCII characters (e.g. bilingual CJK suffix) for cv2 Hershey fonts."""
    if not text:
        return ""
    # Prefer the English half when formatted as "Elevator Lobby / 电梯前室"
    parts = [p.strip() for p in text.split("/")]
    ascii_parts = []
    for part in parts:
        cleaned = "".join(ch for ch in part if 32 <= ord(ch) < 127).strip()
        if cleaned:
            ascii_parts.append(cleaned)
    return " / ".join(ascii_parts)


# =============================================================================
# Detector Abstractions
# =============================================================================


class BaseYoloDetector(ABC):
    """Abstract interface for real and simulated YOLO object detectors."""

    @property
    @abstractmethod
    def is_simulated(self) -> bool:
        """Return ``True`` when using simulated ground-truth boxes."""

    @abstractmethod
    def detect(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        """Run object detection and return ``Detection`` items with normalized ``0..1`` boxes."""


class UltralyticsYoloDetector(BaseYoloDetector):
    """Production Ultralytics YOLO detector for custom e-bike/helmet + COCO person weights."""

    def __init__(
        self,
        ebike_model_path: str = "best.pt",
        people_model_path: str | None = "yolo11n.pt",
        imgsz: int | None = None,
        default_conf: float = 0.40,
        device: str | None = None,
        yolo_imgsz: int | None = None,
    ) -> None:
        try:
            from ultralytics import YOLO  # type: ignore[import-untyped]
        except ImportError as exc:
            raise ImportError(
                "ultralytics is not installed; falling back to simulated detector."
            ) from exc

        requested_imgsz = imgsz if imgsz is not None else yolo_imgsz
        self.imgsz = resolve_yolo_imgsz(requested_imgsz)
        self.default_conf = float(default_conf)
        self.device = device
        self._lock = threading.Lock()  # main (patrol) model
        self._people_lock = threading.Lock()

        ebike_file = _resolve_existing_weight(ebike_model_path)
        people_file = _resolve_existing_weight(people_model_path)

        if ebike_file is None and people_file is None:
            raise FileNotFoundError(
                f"Neither e-bike weights ({ebike_model_path!r}) nor people weights "
                f"({people_model_path!r}) exist locally."
            )

        fixed = _fixed_export_imgsz(ebike_file) if ebike_file is not None else None
        if fixed is not None and fixed != self.imgsz:
            logger.info("Model %s was exported with a fixed %dpx input; using imgsz=%d (not %d).",
                        ebike_file, fixed, fixed, self.imgsz)
            self.imgsz = fixed
        # .onnx main model: run it through onnxruntime directly (2x faster on Pi 5).
        self._ort_model: _OrtYoloModel | _RemoteNpuModel | None = None
        if ebike_file is not None and ebike_file.suffix.lower() == ".onnx":
            try:
                self._ort_model = _OrtYoloModel(ebike_file)
                self.imgsz = self._ort_model.imgsz
                from .npu_link import shared_link

                link = shared_link()
                if link is not None:
                    self._ort_model = _RemoteNpuModel(
                        link, self._ort_model, timeout=float(os.environ.get("SENTINEL_NPU_TIMEOUT", "3")),
                        model_name=ebike_file.name)
                    logger.info("Main model offloaded to the NPU co-processor (routes %s; CPU fallback: %s).",
                                link.candidates(), ebike_file)
            except Exception as exc:
                logger.warning("onnxruntime fast path unavailable (%s); using Ultralytics.", exc)
        self._ebike_model: Any = (
            YOLO(str(ebike_file), task="detect")
            if ebike_file is not None and self._ort_model is None
            else None
        )
        main_names = self._ort_model.names if self._ort_model is not None else (
            getattr(self._ebike_model, "names", None) if self._ebike_model is not None else None
        )
        main_has_person = any(
            classify_label(v)[0] == "person"
            for v in (main_names.values() if isinstance(main_names, dict) else (main_names or []))
        )
        # A main model that already detects people (open-vocabulary export) makes the
        # separate COCO people model redundant: skipping it saves ~330 ms on a Pi 5.
        # A people model exported to ONNX runs through onnxruntime too (~4x faster
        # on a Pi 5 than the Ultralytics .pt path).
        self._people_ort: _OrtYoloModel | None = None
        if people_file is not None and not main_has_person and people_file.suffix.lower() == ".onnx":
            try:
                self._people_ort = _OrtYoloModel(people_file)
            except Exception as exc:
                logger.warning("People ONNX model unusable (%s); trying Ultralytics.", exc)
        self._people_model: Any = (
            YOLO(str(people_file))
            if people_file is not None and not main_has_person and self._people_ort is None
            else None
        )
        self._people_cache: tuple[float, list[Detection]] = (0.0, [])
        self._main_has_person = main_has_person
        if main_has_person:
            people_file = None
        for mdl in (self._ebike_model, self._people_model):
            if mdl is not None:
                try:
                    mdl.fuse()
                except Exception:
                    pass
        self._ebike_model_path = str(ebike_file) if ebike_file is not None else None
        self._people_model_path = str(people_file) if people_file is not None else None

        # Fusion (backend/vision/fusion.py): the team's clutter-pile model finds whole
        # piles, the open-vocabulary main model says what they are made of. Only for
        # an open-vocabulary main model ("flammable|foam box" class names).
        self._fuse_model: _OrtYoloModel | _RemoteNpuModel | None = None
        self._fuse_model_path: str | None = None
        fuse_env = os.environ.get("SENTINEL_FUSE_MODEL", "").strip()
        main_open_vocab = any("|" in str(v) for v in (main_names.values() if isinstance(main_names, dict) else (main_names or [])))
        if fuse_env and main_open_vocab:
            fuse_file = _resolve_existing_weight(fuse_env)
            if fuse_file is not None and fuse_file.suffix.lower() == ".onnx" and fuse_file != ebike_file:
                try:
                    fuse_local = _OrtYoloModel(fuse_file)
                    from .npu_link import shared_link

                    link = shared_link()
                    # On the NPU when the Orange Pi serves it too, else on the Pi CPU.
                    self._fuse_model = (
                        _RemoteNpuModel(link, fuse_local, timeout=float(os.environ.get("SENTINEL_NPU_TIMEOUT", "3")),
                                        model_name=fuse_file.name)
                        if link is not None else fuse_local
                    )
                    self._fuse_model_path = str(fuse_file)
                    logger.info("Fusion: pile model %s + item model %s.", fuse_file, ebike_file)
                except Exception as exc:
                    logger.warning("Fusion pile model %s unusable: %s", fuse_file, exc)

        if self._ort_model is not None:
            names: Any = self._ort_model.names
        else:
            names = getattr(self._ebike_model, "names", None) if self._ebike_model is not None else None
        self.class_names: list[str] = (
            [str(v) for v in names.values()] if isinstance(names, dict)
            else [str(v) for v in names] if isinstance(names, (list, tuple)) else []
        )
        unmapped = unmapped_model_classes(names) if names is not None else []
        missing = missing_patrol_classes(names) if self._has_main_model else []
        if missing:
            raise ValueError(
                f"Model {self._ebike_model_path} has classes {self.class_names} but cannot output "
                f"{missing}. This is not the 2-class patrol model (e.g. it is the workshop helmet "
                "model). Train/copy the flammable / non_flammable best.pt (docs/DATASET_GUIDE.md)."
            )
        if unmapped:
            raise ValueError(
                f"Model {self._ebike_model_path} has class names the backend does not recognise: "
                f"{unmapped}. Every detection of these classes would silently become 'unknown'. "
                "Rename the classes to 'flammable' (id 0) and 'non_flammable' (id 1) and retrain, "
                "or add them explicitly to backend/vision/taxonomy.py."
            )

        logger.info(
            "UltralyticsYoloDetector initialized (ebike=%s, people=%s, imgsz=%d)",
            self._ebike_model_path,
            self._people_model_path,
            self.imgsz,
        )

    @property
    def _has_main_model(self) -> bool:
        return self._ort_model is not None or self._ebike_model is not None

    @property
    def yolo_imgsz(self) -> int:
        return self.imgsz

    @property
    def is_simulated(self) -> bool:
        return False

    def status(self) -> dict[str, Any]:
        return {
            "kind": "ultralytics",
            "runtime": "onnxruntime" if self._ort_model is not None else "ultralytics",
            "simulated": False,
            "model_path": self._ebike_model_path,
            "main_model_loaded": self._has_main_model,
            "people_model_path": self._people_model_path,
            "fuse_model_path": self._fuse_model_path,
            "fuse_backend": (self._fuse_model.last_backend if isinstance(self._fuse_model, _RemoteNpuModel)
                             else ("cpu" if self._fuse_model is not None else None)),
            "people_masking": self._has_people_model or self._main_has_person,
            "class_names": list(self.class_names),
            "imgsz": self.imgsz,
            "model_conf": getattr(self._ort_model, "fixed_conf", None),
            "npu": self._ort_model.status() if isinstance(self._ort_model, _RemoteNpuModel) else None,
            "fallback_reason": None,
        }

    def detect(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        if frame_bgr is None or frame_bgr.size == 0:
            return []

        h, w = frame_bgr.shape[:2]
        eff_conf = max(0.05, min(0.99, float(conf if conf is not None else self.default_conf)))
        detections: list[Detection] = []

        predict_kwargs: dict[str, Any] = {
            "imgsz": self.imgsz,
            "conf": eff_conf,
            "verbose": False,
        }
        if self.device:
            predict_kwargs["device"] = self.device

        detections.extend(self._detect_main(frame_bgr, eff_conf, predict_kwargs))

        detections.extend(self._detect_people(frame_bgr, eff_conf, predict_kwargs))
        return _deduplicate_detections(detections)

    @property
    def _has_people_model(self) -> bool:
        return self._people_ort is not None or self._people_model is not None

    def _detect_people(self, frame_bgr: np.ndarray, conf: float, predict_kwargs: dict[str, Any]) -> list[Detection]:
        if not self._has_people_model:
            return []
        h, w = frame_bgr.shape[:2]
        people_conf = max(0.35, conf)
        with self._people_lock:
            if self._people_ort is not None:
                dets = self._people_ort.detect(frame_bgr, people_conf, classes=[0])
            else:
                people_kwargs = dict(predict_kwargs)
                people_kwargs["conf"] = people_conf
                # Restrict COCO model to person only when dedicated custom model is loaded
                people_kwargs["classes"] = [0] if self._has_main_model else [0, 1, 3]
                dets = self._extract_results(self._people_model.predict(frame_bgr, **people_kwargs), w, h)
        self._people_cache = (time.monotonic(), dets)
        return dets

    @property
    def cheap_extra_passes(self) -> bool:
        """True when 4 more inferences per photo are affordable: the NPU answers, or
        the model is small enough for the Pi CPU (YOLO-World-X on the CPU is ~4 s each)."""
        m = self._ort_model
        if isinstance(m, _RemoteNpuModel):
            return bool(m.status().get("active"))
        try:
            return Path(str(self._ebike_model_path)).stat().st_size < 60_000_000
        except OSError:
            return True

    def detect_objects(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        """Patrol model only (no people model): used on photo-analysis tiles."""
        if frame_bgr is None or frame_bgr.size == 0:
            return []
        eff_conf = max(0.05, min(0.99, float(conf if conf is not None else self.default_conf)))
        kwargs: dict[str, Any] = {"imgsz": self.imgsz, "conf": eff_conf, "verbose": False}
        if self.device:
            kwargs["device"] = self.device
        return self._detect_main(frame_bgr, eff_conf, kwargs)

    def detect_fast(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        """Patrol model on every call, people model at most every
        ``PEOPLE_LIVE_PERIOD_SEC`` (cached in between): for the live overlay."""
        if frame_bgr is None or frame_bgr.size == 0:
            return []
        eff_conf = max(0.05, min(0.99, float(conf if conf is not None else self.default_conf)))
        kwargs: dict[str, Any] = {"imgsz": self.imgsz, "conf": eff_conf, "verbose": False}
        if self.device:
            kwargs["device"] = self.device
        dets = self._detect_main(frame_bgr, eff_conf, kwargs)
        if self._has_people_model:
            seen_at, cached = self._people_cache
            if time.monotonic() - seen_at >= PEOPLE_LIVE_PERIOD_SEC:
                cached = self._detect_people(frame_bgr, eff_conf, kwargs)
            dets = dets + list(cached)
        return _deduplicate_detections(dets)

    def _detect_main(self, frame_bgr: np.ndarray, conf: float, predict_kwargs: dict[str, Any]) -> list[Detection]:
        h, w = frame_bgr.shape[:2]
        # Dim / yellow-lit corridors: correct the detector input only (same size,
        # so the boxes map 1:1 back onto the real frame).
        frame_bgr = enhance_for_detection(frame_bgr)
        fuse = self._fuse_model
        if fuse is not None:
            from .fusion import fuse_piles_and_items

            # Pile model on the Pi CPU while the item model runs (often on the NPU).
            pile_job = _FUSE_POOL.submit(fuse.detect, frame_bgr, conf)
            items = self._detect_main_raw(frame_bgr, conf, predict_kwargs)
            try:
                piles = pile_job.result(timeout=10)
            except Exception as exc:
                logger.warning("Fusion pile model failed: %s", exc)
                return items
            return fuse_piles_and_items(items, piles)
        return self._detect_main_raw(frame_bgr, conf, predict_kwargs)

    def _detect_main_raw(self, frame_bgr: np.ndarray, conf: float, predict_kwargs: dict[str, Any]) -> list[Detection]:
        h, w = frame_bgr.shape[:2]
        remote = self._ort_model
        if isinstance(remote, _RemoteNpuModel):
            # HTTP to the NPU: no shared state, so several frames may be in flight
            # (the Orange Pi runs one model copy per NPU core).
            return remote.detect(frame_bgr, conf)
        with self._lock:
            if self._ort_model is not None:
                return self._ort_model.detect(frame_bgr, conf)
            if self._ebike_model is not None:
                return self._extract_results(self._ebike_model.predict(frame_bgr, **predict_kwargs), w, h)
        return []

    @staticmethod
    def _extract_results(results: Any, width: int, height: int) -> list[Detection]:
        extracted: list[Detection] = []
        if not results:
            return extracted

        for res in results:
            names = getattr(res, "names", {}) or {}
            boxes = getattr(res, "boxes", None)
            if boxes is None or len(boxes) == 0:
                continue

            xyxy_arr = boxes.xyxy.cpu().numpy()
            conf_arr = boxes.conf.cpu().numpy()
            cls_arr = boxes.cls.cpu().numpy().astype(int)

            # Support raw 2-class numeric exports ({0: "0", 1: "1"}) per §2 strict class order
            raw_vals = (
                [str(v).strip() for v in names.values()]
                if isinstance(names, dict)
                else [str(v).strip() for v in names]
            )
            numeric_two_class = len(raw_vals) == 2 and set(raw_vals) == {"0", "1"}

            for xyxy, score, cls_id in zip(xyxy_arr, conf_arr, cls_arr):
                raw_name = (
                    names.get(int(cls_id), str(int(cls_id)))
                    if isinstance(names, dict)
                    else str(names[int(cls_id)])
                )
                if numeric_two_class and int(cls_id) in (0, 1):
                    category, label = (
                        ("flammable", "Flammable")
                        if int(cls_id) == 0
                        else ("non_flammable", "Non-Flammable")
                    )
                else:
                    category, label = _classify_label(raw_name)
                nb = normalize_bbox(xyxy.tolist(), width, height)
                extracted.append(
                    Detection(
                        label=label,
                        confidence=round(float(score), 4),
                        bbox=nb,
                        category=category,
                        in_zone=False,
                    )
                )
        return extracted


class MockYoloDetector(BaseYoloDetector):
    """Ground-truth synchronized simulated detector for SyntheticCorridorCamera."""

    _DEFAULT_BASE_CONF: dict[str, float] = {
        "flammable": 0.91,
        "non_flammable": 0.89,
        "ebike": 0.92,
        "bicycle": 0.87,
        "person": 0.94,
        "unknown": 0.78,
    }
    _EMPTY_DETECTION_SCENARIOS: frozenset[str] = frozenset(
        {"clear", "unknown_item", "occluded", "dim_light", "unknown_spot", "hard_shadow"}
    )

    def __init__(
        self,
        camera: BaseCamera | None = None,
        seed: int | None = None,
        imgsz: int | None = None,
        yolo_imgsz: int | None = None,
    ) -> None:
        self._camera = camera
        self._rng = random.Random(seed)
        requested_imgsz = imgsz if imgsz is not None else yolo_imgsz
        self.imgsz = resolve_yolo_imgsz(requested_imgsz)
        # Why the real detector is not running (None when simulation was requested on purpose).
        self.fallback_reason: str | None = None

    @property
    def yolo_imgsz(self) -> int:
        return self.imgsz

    @property
    def is_simulated(self) -> bool:
        return True

    def status(self) -> dict[str, Any]:
        cam_sim = bool(getattr(self._camera, "is_simulated", True)) if self._camera is not None else True
        return {
            "kind": "mock",
            "simulated": True,
            "model_path": None,
            "main_model_loaded": False,
            "people_model_path": None,
            # Simulator boxes already carry "person"; on a real camera nobody is masked.
            "people_masking": cam_sim,
            "class_names": [],
            "imgsz": self.imgsz,
            "fallback_reason": self.fallback_reason,
        }

    def set_camera(self, camera: BaseCamera | None) -> None:
        """Attach or swap the camera providing ground-truth boxes."""
        self._camera = camera

    def detect(self, frame_bgr: np.ndarray, conf: float = 0.40) -> list[Detection]:
        if frame_bgr is None or frame_bgr.size == 0 or self._camera is None:
            return []
        if not hasattr(self._camera, "get_ground_truth_boxes"):
            return []

        h, w = frame_bgr.shape[:2]
        eff_conf = max(0.0, min(1.0, float(conf)))

        # Guarantee Guide 6 unknown_item / clear / occluded / unknown_spot return []
        # so baseline diff catches unknown_item explicitly as "认不出"
        get_scenario = getattr(self._camera, "get_sim_scenario", None)
        if callable(get_scenario):
            try:
                active_scenario = str(get_scenario() or "").strip().lower()
                if active_scenario in self._EMPTY_DETECTION_SCENARIOS:
                    return []
            except Exception:
                pass

        try:
            gt_boxes = self._camera.get_ground_truth_boxes() or []
        except Exception as exc:  # pragma: no cover - defensive runtime shield
            logger.debug("MockYoloDetector ground-truth read failed: %s", exc)
            return []

        detections: list[Detection] = []
        for item in gt_boxes:
            if not isinstance(item, dict):
                continue

            raw_bbox = item.get("bbox") or item.get("box") or item.get("xyxy")
            if raw_bbox is None or len(raw_bbox) < 4:
                continue

            raw_cat = (
                item.get("category")
                or item.get("class")
                or item.get("cls")
                or item.get("type")
                or item.get("label")
                or "unknown"
            )
            category, canonical_label = _classify_label(str(raw_cat))
            raw_label = item.get("label")
            if raw_label:
                label_cat, label_canon = _classify_label(str(raw_label))
                display_label = label_canon if label_cat != "unknown" else str(raw_label)
                if category == "unknown" and label_cat != "unknown":
                    category = label_cat
            else:
                display_label = canonical_label

            raw_conf = item.get("confidence", item.get("conf", item.get("score")))
            base_score = (
                float(raw_conf)
                if raw_conf is not None
                else self._DEFAULT_BASE_CONF.get(category, 0.82)
            )
            jitter = self._rng.uniform(-0.022, 0.022)
            score = max(0.50, min(0.99, base_score + jitter))

            if score < eff_conf:
                continue

            nb = normalize_bbox(raw_bbox, w, h)
            if (nb[2] - nb[0]) <= 1e-4 or (nb[3] - nb[1]) <= 1e-4:
                continue

            detections.append(
                Detection(
                    label=display_label,
                    confidence=round(score, 4),
                    bbox=nb,
                    category=category,
                    in_zone=False,
                )
            )

        return sorted(detections, key=lambda d: d.confidence, reverse=True)


def create_detector(
    ebike_model_path: str = "best.pt",
    people_model_path: str = "yolo11n.pt",
    camera: BaseCamera | None = None,
    force_sim: bool = False,
    imgsz: int | None = None,
    yolo_imgsz: int | None = None,
    strict: bool = False,
) -> BaseYoloDetector:
    """Create production ``UltralyticsYoloDetector`` or fall back to ``MockYoloDetector``.

    ``MockYoloDetector`` is used on purpose when ``force_sim=True`` or the camera
    is simulated. Otherwise a missing ``ultralytics`` install, missing ``best.pt``
    or unrecognised class names is an error when ``strict=True`` (real camera
    without ``--allow-no-model``); with ``strict=False`` it falls back to the mock
    detector and records ``fallback_reason`` so the UI can show it.
    Defaults ``imgsz`` to ``416`` on ARM/Raspberry Pi 5 and ``640`` on x86.
    """
    eff_imgsz = resolve_yolo_imgsz(imgsz if imgsz is not None else yolo_imgsz)

    if force_sim or (camera is not None and getattr(camera, "is_simulated", False)):
        logger.info("Using MockYoloDetector (simulated mode, imgsz=%d).", eff_imgsz)
        return MockYoloDetector(camera=camera, imgsz=eff_imgsz)

    try:
        detector = UltralyticsYoloDetector(
            ebike_model_path=ebike_model_path,
            people_model_path=people_model_path,
            imgsz=eff_imgsz,
        )
        if detector.status()["main_model_loaded"] is False:
            raise FileNotFoundError(
                f"Main model {ebike_model_path!r} not found (only the people model loaded); "
                "flammable / non_flammable objects would never be detected."
            )
        return detector
    except Exception as exc:
        reason = f"{type(exc).__name__}: {exc}"
        if strict:
            raise RuntimeError(
                "Real camera detected but the YOLO model could not be loaded "
                f"({reason}). Fix the model (see docs/DATASET_GUIDE.md) or start with "
                "--allow-no-model to run with the detector disabled."
            ) from exc
        logger.error("YOLO detector DISABLED, using empty mock detector: %s", reason)
        mock = MockYoloDetector(camera=camera, imgsz=eff_imgsz)
        mock.fallback_reason = reason
        return mock


def detector_status(detector: Any) -> dict[str, Any]:
    """Uniform JSON-safe description of the active detector for ``/api/status``."""
    fn = getattr(detector, "status", None)
    if callable(fn):
        try:
            return dict(fn())
        except Exception as exc:  # pragma: no cover - defensive
            return {"kind": "error", "simulated": True, "fallback_reason": str(exc)}
    return {
        "kind": type(detector).__name__,
        "simulated": bool(getattr(detector, "is_simulated", True)),
        "main_model_loaded": not bool(getattr(detector, "is_simulated", True)),
        "people_masking": False,
        "fallback_reason": None,
    }


# =============================================================================
# Projector-Grade HUD & Diff Heatmap Overlay Renderer
# =============================================================================


def _state_palette(result: AnalysisResult | None) -> tuple[tuple[int, int, int], str, str]:
    """Return ``(accent_bgr, badge_text, headline_text)`` for current result."""
    if result is None:
        return (_COL_BLUE, "STANDBY", "INITIALIZING")

    state = result.state.upper()
    priority = result.priority.upper()
    primary = _ascii_safe(result.primary_label) or state

    if state == "BLOCKED":
        if priority == "P1_FLAMMABLE":
            return (_COL_RED, "P1 E-BIKE", f"BLOCKED - {primary.upper()}")
        return (_COL_ORANGE, "P2 OBSTACLE", f"BLOCKED - {primary.upper()}")
    if state == "CHECKING":
        return (_COL_ORANGE, "CHECKING", f"VERIFYING - {primary.upper()}")
    if state == "CLEAR":
        if primary.lower().startswith("person"):
            return (_COL_GREEN, "CLEAR", "PERSON PASSING")
        return (_COL_GREEN, "CLEAR", "CORRIDOR CLEAR")
    if state == "UNREADABLE":
        return (_COL_INDIGO, "UNREADABLE", primary.upper())
    if state == "MISALIGNED":
        return (_COL_INDIGO, "MISALIGNED", "CAMERA SHIFTED")
    if state == "NO_REF":
        return (_COL_BLUE, "NO REF", "CAPTURE BASELINE")
    return (_COL_BLUE, state, primary.upper())


def _category_color(category: str) -> tuple[int, int, int]:
    if category in ("flammable", "ebike"):
        return _COL_RED
    if category == "non_flammable":
        return _COL_BLUE
    if category == "bicycle":
        return _COL_ORANGE
    if category == "person":
        return _COL_SKY
    return _COL_INDIGO


def _draw_filled_rounded_rect(
    canvas: np.ndarray,
    pt1: tuple[int, int],
    pt2: tuple[int, int],
    color: tuple[int, int, int],
    radius: int = 8,
    alpha: float = 1.0,
) -> None:
    x1, y1 = pt1
    x2, y2 = pt2
    if x2 <= x1 or y2 <= y1:
        return
    if alpha < 0.999:
        # Blend only the pill's own rectangle (a full-frame copy + addWeighted per
        # label was ~9% of the Pi's CPU at 30 FPS).
        h, w = canvas.shape[:2]
        rx1, ry1, rx2, ry2 = max(0, x1), max(0, y1), min(w, x2 + 1), min(h, y2 + 1)
        if rx2 <= rx1 or ry2 <= ry1:
            return
        roi = canvas[ry1:ry2, rx1:rx2]
        layer = roi.copy()
        _draw_filled_rounded_rect(layer, (x1 - rx1, y1 - ry1), (x2 - rx1, y2 - ry1), color, radius, 1.0)
        cv2.addWeighted(layer, alpha, roi, 1.0 - alpha, 0.0, dst=roi)
        return
    r = max(0, min(radius, (x2 - x1) // 2, (y2 - y1) // 2))

    target = canvas
    if r == 0:
        cv2.rectangle(target, (x1, y1), (x2, y2), color, thickness=cv2.FILLED)
    else:
        cv2.rectangle(target, (x1 + r, y1), (x2 - r, y2), color, thickness=cv2.FILLED)
        cv2.rectangle(target, (x1, y1 + r), (x2, y2 - r), color, thickness=cv2.FILLED)
        for cx, cy in (
            (x1 + r, y1 + r),
            (x2 - r, y1 + r),
            (x1 + r, y2 - r),
            (x2 - r, y2 - r),
        ):
            cv2.circle(target, (cx, cy), r, color, thickness=cv2.FILLED, lineType=cv2.LINE_AA)


def _draw_corner_brackets(
    canvas: np.ndarray,
    rect: tuple[int, int, int, int],
    color: tuple[int, int, int],
    bracket_len: int = 22,
    thickness: int = 3,
    tint_alpha: float = 0.06,
) -> None:
    x1, y1, x2, y2 = rect
    if x2 <= x1 + 4 or y2 <= y1 + 4:
        return

    # Soft translucent zone tint: blend a constant colour into the zone in place
    # (no full-frame copy).
    if tint_alpha > 0.0:
        h, w = canvas.shape[:2]
        roi = canvas[max(0, y1):min(h, y2 + 1), max(0, x1):min(w, x2 + 1)]
        if roi.size:
            solid = np.empty_like(roi)
            solid[:] = color
            cv2.addWeighted(solid, tint_alpha, roi, 1.0 - tint_alpha, 0.0, dst=roi)

    # Subtle crisp dashed hairline perimeter
    dash = 10
    gap = 7
    hair = tuple(int(c * 0.72) for c in color)
    for x in range(x1, x2, dash + gap):
        cv2.line(canvas, (x, y1), (min(x + dash, x2), y1), hair, 1, cv2.LINE_AA)
        cv2.line(canvas, (x, y2), (min(x + dash, x2), y2), hair, 1, cv2.LINE_AA)
    for y in range(y1, y2, dash + gap):
        cv2.line(canvas, (x1, y), (x1, min(y + dash, y2)), hair, 1, cv2.LINE_AA)
        cv2.line(canvas, (x2, y), (x2, min(y + dash, y2)), hair, 1, cv2.LINE_AA)

    # Bold aerospace/Apple-clean corner brackets
    bl = min(bracket_len, (x2 - x1) // 3, (y2 - y1) // 3)
    corners = (
        ((x1, y1), (x1 + bl, y1), (x1, y1 + bl)),
        ((x2, y1), (x2 - bl, y1), (x2, y1 + bl)),
        ((x1, y2), (x1 + bl, y2), (x1, y2 - bl)),
        ((x2, y2), (x2 - bl, y2), (x2, y2 - bl)),
    )
    for origin, horiz, vert in corners:
        cv2.line(canvas, origin, horiz, color, thickness, cv2.LINE_AA)
        cv2.line(canvas, origin, vert, color, thickness, cv2.LINE_AA)


def _draw_top_banner(
    canvas: np.ndarray,
    result: AnalysisResult | None,
    spot_name: str,
    mode_tag: str | None = None,
) -> None:
    h, w = canvas.shape[:2]
    accent, badge_text, headline = _state_palette(result)
    banner_h = max(40, min(58, int(round(h * 0.095))))

    # Dark frosted glass top bar
    overlay = canvas.copy()
    cv2.rectangle(overlay, (0, 0), (w, banner_h), _COL_GLASS, thickness=cv2.FILLED)
    cv2.addWeighted(overlay, 0.84, canvas, 0.16, 0.0, dst=canvas)

    # Left vertical state accent strip + hairline bottom divider
    cv2.rectangle(canvas, (0, 0), (5, banner_h), accent, thickness=cv2.FILLED)
    cv2.line(canvas, (0, banner_h), (w, banner_h), _COL_HAIRLINE, 1, cv2.LINE_AA)

    font = cv2.FONT_HERSHEY_SIMPLEX
    scale_badge = max(0.48, min(0.70, w / 1180.0))
    scale_head = max(0.52, min(0.74, w / 1080.0))
    scale_meta = max(0.42, min(0.58, w / 1380.0))

    # Left solid state pill
    (bw, bh), _ = cv2.getTextSize(badge_text, font, scale_badge, 2)
    pill_x1 = 14
    pill_y1 = max(6, (banner_h - (bh + 12)) // 2)
    pill_x2 = pill_x1 + bw + 18
    pill_y2 = pill_y1 + bh + 12
    _draw_filled_rounded_rect(canvas, (pill_x1, pill_y1), (pill_x2, pill_y2), accent, radius=7)
    cv2.putText(
        canvas,
        badge_text,
        (pill_x1 + 9, pill_y2 - 6),
        font,
        scale_badge,
        (255, 255, 255),
        2,
        cv2.LINE_AA,
    )

    # Primary headline next to badge
    head_x = pill_x2 + 12
    head_y = (banner_h + bh) // 2 + 1
    cv2.putText(
        canvas,
        headline,
        (head_x, head_y),
        font,
        scale_head,
        _COL_TEXT,
        2,
        cv2.LINE_AA,
    )

    # Right-aligned concise telemetry (spot + mode + occupancy), gracefully compacting if narrow
    safe_spot = _ascii_safe(spot_name)
    tail_parts: list[str] = []
    if mode_tag:
        tail_parts.append(mode_tag)
    if result is not None:
        tail_parts.append(f"OCC {result.occupancy_ratio * 100.0:.1f}%")

    candidates: list[str] = []
    if safe_spot and tail_parts:
        candidates.append("  |  ".join([safe_spot, *tail_parts]))
    if tail_parts:
        candidates.append("  |  ".join(tail_parts))
    elif safe_spot:
        candidates.append(safe_spot)

    (hw, _), _ = cv2.getTextSize(headline, font, scale_head, 2)
    min_right_x = head_x + hw + 14
    for right_text in candidates:
        (rw, rh), _ = cv2.getTextSize(right_text, font, scale_meta, 1)
        if min_right_x < w - rw - 12:
            cv2.putText(
                canvas,
                right_text,
                (w - rw - 14, (banner_h + rh) // 2 + 1),
                font,
                scale_meta,
                _COL_MUTED,
                1,
                cv2.LINE_AA,
            )
            break


def _draw_bottom_telemetry(canvas: np.ndarray, result: AnalysisResult | None) -> None:
    if result is None:
        return
    h, w = canvas.shape[:2]
    q = result.quality
    align_str = f"{q.alignment_score * 100.0:.0f}%" if q.alignment_ok else "FAIL"
    info = (
        f"BRI {q.brightness:.0f}   SHP {q.sharpness:.0f}   "
        f"ALIGN {align_str}   {result.latency_ms:.1f}ms"
    )
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = max(0.38, min(0.48, w / 1500.0))
    (tw, th), _ = cv2.getTextSize(info, font, scale, 1)
    pad_x, pad_y = 10, 6
    x1 = 12
    y2 = h - 10
    y1 = y2 - th - pad_y * 2
    x2 = min(w - 12, x1 + tw + pad_x * 2)
    _draw_filled_rounded_rect(canvas, (x1, y1), (x2, y2), _COL_GLASS, radius=6, alpha=0.72)
    cv2.putText(
        canvas,
        info,
        (x1 + pad_x, y2 - pad_y),
        font,
        scale,
        _COL_MUTED,
        1,
        cv2.LINE_AA,
    )


def _draw_detection_boxes(
    canvas: np.ndarray, detections: Sequence[Detection], banner_h: int
) -> None:
    h, w = canvas.shape[:2]
    font = cv2.FONT_HERSHEY_SIMPLEX
    scale = max(0.44, min(0.56, w / 1300.0))

    for det in detections:
        x1, y1, x2, y2 = bbox_to_pixels(det.bbox, w, h)
        if x2 <= x1 + 2 or y2 <= y1 + 2:
            continue

        # Color-code official workshop helmet classes cleanly alongside corridor classes
        upper_label = _ascii_safe(det.label).upper()
        if upper_label == "NO HELMET":
            col = _COL_RED
        elif upper_label == "HELMET DETECTED":
            col = _COL_GREEN
        else:
            col = _category_color(det.category)
        if det.in_zone:
            roi = canvas[y1:y2 + 1, x1:x2 + 1]
            if roi.size:
                solid = np.empty_like(roi)
                solid[:] = col
                cv2.addWeighted(solid, 0.12, roi, 0.88, 0.0, dst=roi)

        thickness = 2 if det.in_zone else 1
        cv2.rectangle(canvas, (x1, y1), (x2, y2), col, thickness, cv2.LINE_AA)

        # Crisp reinforced corner ticks
        tick = min(10, (x2 - x1) // 4, (y2 - y1) // 4)
        if tick >= 4:
            for (ox, oy), (hx, hy), (vx, vy) in (
                ((x1, y1), (x1 + tick, y1), (x1, y1 + tick)),
                ((x2, y1), (x2 - tick, y1), (x2, y1 + tick)),
                ((x1, y2), (x1 + tick, y2), (x1, y2 - tick)),
                ((x2, y2), (x2 - tick, y2), (x2, y2 - tick)),
            ):
                cv2.line(canvas, (ox, oy), (hx, hy), col, thickness + 1, cv2.LINE_AA)
                cv2.line(canvas, (ox, oy), (vx, vy), col, thickness + 1, cv2.LINE_AA)

        # High-contrast label tag
        label_txt = f"{upper_label or det.category.upper()} {det.confidence * 100.0:.0f}%"
        if det.category == "person" and det.in_zone and upper_label not in (
            "NO HELMET",
            "HELMET DETECTED",
        ):
            label_txt += " [MASKED]"

        (tw, th), _ = cv2.getTextSize(label_txt, font, scale, 1)
        tag_h = th + 10
        tag_w = tw + 12
        ty1 = y1 - tag_h - 2
        if ty1 < banner_h + 4:
            ty1 = min(h - tag_h - 4, y1 + 4)
        tx1 = max(2, min(w - tag_w - 2, x1))
        _draw_filled_rounded_rect(
            canvas, (tx1, ty1), (tx1 + tag_w, ty1 + tag_h), col, radius=5, alpha=0.92
        )
        cv2.putText(
            canvas,
            label_txt,
            (tx1 + 6, ty1 + tag_h - 5),
            font,
            scale,
            (255, 255, 255),
            1,
            cv2.LINE_AA,
        )


def render_overlay(
    frame_bgr: np.ndarray,
    result: AnalysisResult | None,
    zone: tuple[float, float, float, float] | Sequence[float],
    mode: str = "hud",
    spot_name: str = "",
    show_banner: bool = False,
) -> np.ndarray:
    """Render ``"raw"``, ``"diff"``, or ``"hud"`` visual overlay onto ``frame_bgr``.

    Defaults to ``show_banner=False`` so web UI MJPEG streams render crisp ROI
    corner brackets and YOLO boxes/pills without duplicating chrome behind the
    React Dynamic Island or micro-telemetry strip. Pass ``show_banner=True`` for
    standalone/headless projector display with top status bar and bottom metrics.
    """
    if frame_bgr is None or frame_bgr.size == 0:
        return np.zeros((480, 640, 3), dtype=np.uint8)

    overlay_mode = str(mode or "hud").strip().lower()
    if overlay_mode == "raw":
        return frame_bgr.copy()

    h, w = frame_bgr.shape[:2]
    zone_px = bbox_to_pixels(zone, w, h)
    accent, _, _ = _state_palette(result)
    banner_h = max(40, min(58, int(round(h * 0.095)))) if show_banner else 0

    if overlay_mode == "diff":
        # Darkened backdrop so amber/crimson diff heatmap glows clearly
        canvas = np.clip(frame_bgr.astype(np.float32) * 0.40, 0, 255).astype(np.uint8)

        if result is not None and result.diff_mask is not None:
            mask = result.diff_mask
            if mask.shape[:2] != (h, w):
                mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)

            # Soft amber outer glow + vivid crimson/orange core
            glow = cv2.GaussianBlur(mask, (17, 17), 0).astype(np.float32) / 255.0
            core = (mask > 0).astype(np.float32)

            heat = np.zeros((h, w, 3), dtype=np.float32)
            # Amber halo (BGR: 10, 155, 255)
            heat[:, :, 0] += glow * 15.0
            heat[:, :, 1] += glow * 155.0
            heat[:, :, 2] += glow * 255.0

            # Vivid core (crimson for P1_FLAMMABLE, bright amber-coral otherwise)
            core_col = (52.0, 58.0, 255.0) if result.priority == "P1_FLAMMABLE" else (24.0, 140.0, 255.0)
            for c_idx in range(3):
                heat[:, :, c_idx] = heat[:, :, c_idx] * (1.0 - 0.65 * core) + core * core_col[c_idx]

            blend_w = np.clip(np.maximum(glow * 0.65, core * 0.78), 0.0, 0.85)[:, :, None]
            canvas_f = canvas.astype(np.float32) * (1.0 - blend_w) + heat * blend_w
            canvas = np.clip(canvas_f, 0, 255).astype(np.uint8)

            contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(canvas, contours, -1, (140, 215, 255), 2, cv2.LINE_AA)

        _draw_corner_brackets(canvas, zone_px, accent, bracket_len=20, thickness=2, tint_alpha=0.04)
        if result is not None and result.detections:
            _draw_detection_boxes(canvas, result.detections, banner_h)
        if show_banner:
            _draw_top_banner(canvas, result, spot_name, mode_tag="DIFF")
            _draw_bottom_telemetry(canvas, result)
        return canvas

    # Default: "hud" mode
    canvas = frame_bgr.copy()

    # Subtle diff contour wash inside ROI when occupied so box obstacles read clearly
    if (
        result is not None
        and result.diff_mask is not None
        and result.state in ("BLOCKED", "CHECKING")
    ):
        mask = result.diff_mask
        if mask.shape[:2] != (h, w):
            mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)
        roi_mask = np.zeros((h, w), dtype=np.uint8)
        roi_mask[zone_px[1]:zone_px[3], zone_px[0]:zone_px[2]] = 255
        roi_diff = cv2.bitwise_and(mask, roi_mask)
        if np.any(roi_diff):
            tint = canvas.copy()
            tint[roi_diff > 0] = accent
            cv2.addWeighted(tint, 0.22, canvas, 0.78, 0.0, dst=canvas)
            contours, _ = cv2.findContours(roi_diff, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(canvas, contours, -1, accent, 2, cv2.LINE_AA)

    roi_tint = 0.10 if (result is not None and result.state in ("BLOCKED", "CHECKING")) else 0.04
    _draw_corner_brackets(canvas, zone_px, accent, bracket_len=24, thickness=3, tint_alpha=roi_tint)

    if show_banner and zone_px[2] - zone_px[0] > 90 and zone_px[3] - zone_px[1] > 40:
        cv2.putText(
            canvas,
            "ROI ZONE",
            (zone_px[0] + 8, zone_px[3] - 8),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.40,
            accent,
            1,
            cv2.LINE_AA,
        )

    if result is not None and result.detections:
        _draw_detection_boxes(canvas, result.detections, banner_h)

    if show_banner:
        _draw_top_banner(canvas, result, spot_name)
        _draw_bottom_telemetry(canvas, result)
    return canvas


__all__ = [
    "BaseYoloDetector",
    "MockYoloDetector",
    "UltralyticsYoloDetector",
    "create_detector",
    "detector_status",
    "default_yolo_imgsz",
    "render_overlay",
    "resolve_yolo_imgsz",
]
