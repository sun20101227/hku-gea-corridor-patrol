"""Low-light / colour-cast correction applied to the detector input only.

Dim, yellow-lit corridors (sodium or warm LED lighting) wash out colour and
contrast, and the detector then misses boxes and bags. Before inference:

* **Grey-world white balance** when the frame has a strong cast (blue channel
  well below red/green = yellow light). Channel gains are capped (0.7..1.6) so
  a genuinely colourful scene is never pushed far.
* **CLAHE on the L channel** (Lab) when the frame is dark, plus a gamma lift
  when it is very dark.

Only the detector sees the enhanced image: the quality gate ("看不清" /
UNREADABLE) still judges the raw camera frame, and the overlay/stream show the
real picture. The frame size never changes, so box coordinates are unaffected.
"""
from __future__ import annotations

import os

import cv2
import numpy as np

DARK_LUMA = 95.0  # mean luma below this counts as dark
VERY_DARK_LUMA = 60.0
CAST_RATIO = 0.80  # mean(B) / mean(R, G) below this = yellow cast

_ENABLED = os.environ.get("SENTINEL_LOWLIGHT_ENHANCE", "1").strip().lower() not in ("0", "false", "no", "off")
_CLAHE = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))


def frame_stats(frame_bgr: np.ndarray) -> tuple[float, float]:
    """(mean luma, blue / mean(red, green) ratio) on a 64x48 thumbnail."""
    small = cv2.resize(frame_bgr, (64, 48), interpolation=cv2.INTER_AREA).astype(np.float32)
    b, g, r = small[..., 0].mean(), small[..., 1].mean(), small[..., 2].mean()
    luma = 0.114 * b + 0.587 * g + 0.299 * r
    cast = b / max(1.0, (r + g) / 2.0)
    return float(luma), float(cast)


def enhance_for_detection(frame_bgr: np.ndarray) -> np.ndarray:
    """Return a corrected copy when the frame is dark or yellow-cast, else the frame itself."""
    if not _ENABLED or frame_bgr is None or frame_bgr.ndim != 3 or frame_bgr.size == 0:
        return frame_bgr
    luma, cast = frame_stats(frame_bgr)
    dark = luma < DARK_LUMA
    yellow = cast < CAST_RATIO
    if not dark and not yellow:
        return frame_bgr

    out = frame_bgr
    if yellow:
        means = out.reshape(-1, 3).mean(axis=0).astype(np.float32)
        gray = float(means.mean())
        gains = np.clip(gray / np.maximum(means, 1.0), 0.7, 1.6)
        out = cv2.convertScaleAbs(out.astype(np.float32) * gains.reshape(1, 1, 3))
    if dark:
        lab = cv2.cvtColor(out, cv2.COLOR_BGR2LAB)
        lab[..., 0] = _CLAHE.apply(lab[..., 0])
        out = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
        if luma < VERY_DARK_LUMA:
            table = (np.linspace(0.0, 1.0, 256) ** 0.6 * 255.0).astype(np.uint8)
            out = cv2.LUT(out, table)
    return out
