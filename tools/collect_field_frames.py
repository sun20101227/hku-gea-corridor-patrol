"""Collect raw (overlay-free) corridor frames from a running patrol server.

Reads ``/api/stream?overlay=raw`` and saves one frame every ``--every`` seconds,
skipping near-duplicates (64-bit dHash distance < ``--min-change``), so the
gimbal's sweep over the real corridor becomes unlabelled training data.

    python tools/collect_field_frames.py --url http://localhost:8000 --out field_frames --minutes 12
"""
from __future__ import annotations

import argparse
import time
import urllib.request
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np


def _dhash(img: np.ndarray) -> int:
    g = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (9, 8), interpolation=cv2.INTER_AREA)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    return int("".join("1" if b else "0" for b in bits), 2)


def _frames(url: str):
    """Yield decoded frames from a multipart MJPEG stream."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"{url.rstrip('/')}/api/stream?overlay=raw", timeout=15) as resp:
        buf = b""
        while True:
            chunk = resp.read(65536)
            if not chunk:
                return
            buf += chunk
            start = buf.find(b"\xff\xd8")
            end = buf.find(b"\xff\xd9", start + 2)
            while start != -1 and end != -1:
                jpg, buf = buf[start:end + 2], buf[end + 2:]
                img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if img is not None:
                    yield img
                start = buf.find(b"\xff\xd8")
                end = buf.find(b"\xff\xd9", start + 2)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://localhost:8000")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--minutes", type=float, default=10.0)
    ap.add_argument("--every", type=float, default=3.0)
    ap.add_argument("--min-change", type=int, default=6, help="min dHash bit distance to keep a frame")
    args = ap.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + args.minutes * 60.0
    last_save, last_hash, saved, skipped = 0.0, None, 0, 0
    while time.monotonic() < deadline:
        try:
            for img in _frames(args.url):
                now = time.monotonic()
                if now >= deadline:
                    break
                if now - last_save < args.every:
                    continue
                last_save = now
                h = _dhash(img)
                if last_hash is not None and bin(h ^ last_hash).count("1") < args.min_change:
                    skipped += 1
                    continue
                last_hash = h
                name = f"field_{datetime.now():%Y%m%d_%H%M%S}_{saved:04d}.jpg"
                cv2.imwrite(str(args.out / name), img, [cv2.IMWRITE_JPEG_QUALITY, 95])
                saved += 1
        except Exception as exc:  # stream dropped: reconnect
            print("stream error, retrying:", exc)
            time.sleep(2.0)
    print(f"saved {saved} frames, skipped {skipped} near-duplicates -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
