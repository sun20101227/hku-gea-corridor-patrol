#!/usr/bin/env python3
"""Generate printable ArUco (DICT_4X4_50) + ORB-friendly visual landmark markers.

Produces exact 50 mm x 50 mm (5 cm x 5 cm) markers at 300 DPI for the three
monster maker corridor patrol spots (Guide 6 / OpenSpec V3 §5.8):

- ``assets/markers/aruco_0_A_stairwell.png``    (Spot A: Stairwell / 楼梯口, ID 0, x3)
- ``assets/markers/aruco_1_B_fire_exit.png``    (Spot B: Fire Exit / 出口门前, ID 1, x3)
- ``assets/markers/aruco_2_C_corridor_end.png`` (Spot C: Corridor End / 走廊尽头, ID 2, x1)
- ``assets/markers/print_sheet_a4.png``         (300 DPI A4 210x297 mm print sheet)

Each card pairs an exact 50x50 mm ``DICT_4X4_50`` ArUco code inside a crisp
white quiet zone with a distinct, asymmetric, multi-scale geometric landmark so
BOTH ``aruco`` mode and ``orb`` feature-matching mode achieve high-confidence
recognition. After generation, the script verifies all markers with OpenCV
``ArucoDetector`` and ``ORB``.
"""

from __future__ import annotations

import argparse
import math
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

try:
    from PIL import Image, ImageDraw, ImageFont

    PIL_AVAILABLE = True
except ImportError:  # pragma: no cover - ASCII OpenCV fallback
    PIL_AVAILABLE = False

DPI = 300
PX_PER_MM = DPI / 25.4  # ~11.8110236 px/mm

# Exact ISO 216 A4 portrait dimensions at 300 DPI (210 mm x 297 mm)
A4_WIDTH_PX = int(round(210.0 * PX_PER_MM))   # 2480
A4_HEIGHT_PX = int(round(297.0 * PX_PER_MM))  # 3508

# Exact 5.0 cm x 5.0 cm ArUco marker (50 mm x 50 mm -> 591 x 591 px at 300 DPI)
MARKER_MM = 50.0
MARKER_PX = int(round(MARKER_MM * PX_PER_MM))  # 591

# Individual cutout card size: 184 mm x 82 mm (3 cards stack cleanly on A4)
CARD_W_PX = int(round(184.0 * PX_PER_MM))  # 2173
CARD_H_PX = int(round(82.0 * PX_PER_MM))   # 969


@dataclass(frozen=True)
class SpotMarkerSpec:
    spot_id: str
    aruco_id: int
    filename: str
    zh_name: str
    en_name: str
    location_coeff: int
    accent_bgr: tuple[int, int, int]
    accent_soft_bgr: tuple[int, int, int]
    pattern_kind: str


SPOT_SPECS: tuple[SpotMarkerSpec, ...] = (
    SpotMarkerSpec(
        spot_id="A",
        aruco_id=0,
        filename="aruco_0_A_stairwell.png",
        zh_name="楼梯口",
        en_name="Stairwell",
        location_coeff=3,
        accent_bgr=(227, 113, 0),       # Apple Blue #0071E3 (BGR)
        accent_soft_bgr=(252, 240, 230),
        pattern_kind="stairwell",
    ),
    SpotMarkerSpec(
        spot_id="B",
        aruco_id=1,
        filename="aruco_1_B_fire_exit.png",
        zh_name="出口门前",
        en_name="Fire Exit",
        location_coeff=3,
        accent_bgr=(72, 168, 22),       # Apple Emerald #16A848 (BGR)
        accent_soft_bgr=(234, 249, 236),
        pattern_kind="fire_exit",
    ),
    SpotMarkerSpec(
        spot_id="C",
        aruco_id=2,
        filename="aruco_2_C_corridor_end.png",
        zh_name="走廊尽头",
        en_name="Corridor End",
        location_coeff=1,
        accent_bgr=(11, 134, 217),      # Apple Amber #D9860B (BGR)
        accent_soft_bgr=(228, 243, 254),
        pattern_kind="corridor_end",
    ),
)


def _find_font(bold: bool = False) -> str | None:
    """Locate a crisp CJK-capable system font (Windows / Linux / macOS)."""
    candidates = (
        [
            "C:/Windows/Fonts/msyhbd.ttc",
            "C:/Windows/Fonts/simhei.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
            "/System/Library/Fonts/PingFang.ttc",
        ]
        if bold
        else [
            "C:/Windows/Fonts/msyh.ttc",
            "C:/Windows/Fonts/simhei.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
            "/System/Library/Fonts/PingFang.ttc",
        ]
    )
    for path in candidates:
        if Path(path).is_file():
            return path
    return None


def _draw_text(
    canvas_bgr: np.ndarray,
    text: str,
    xy: tuple[int, int],
    size_px: int,
    color_bgr: tuple[int, int, int],
    bold: bool = False,
    anchor: str = "lt",
) -> None:
    """Render anti-aliased bilingual text with Pillow (fallback to OpenCV ASCII)."""
    if PIL_AVAILABLE:
        font_path = _find_font(bold=bold)
        try:
            font = (
                ImageFont.truetype(font_path, size_px)
                if font_path
                else ImageFont.load_default()
            )
        except OSError:
            font = ImageFont.load_default()

        rgb = cv2.cvtColor(canvas_bgr, cv2.COLOR_BGR2RGB)
        img = Image.fromarray(rgb)
        draw = ImageDraw.Draw(img)
        color_rgb = (color_bgr[2], color_bgr[1], color_bgr[0])
        draw.text(xy, text, fill=color_rgb, font=font, anchor=anchor)
        canvas_bgr[:, :] = cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
        return

    ascii_text = text.encode("ascii", errors="ignore").decode("ascii").strip() or "SPOT"
    scale = max(0.45, size_px / 32.0)
    thickness = 2 if bold else 1
    cv2.putText(
        canvas_bgr,
        ascii_text,
        (xy[0], xy[1] + size_px),
        cv2.FONT_HERSHEY_SIMPLEX,
        scale,
        color_bgr,
        thickness,
        cv2.LINE_AA,
    )


def _draw_dashed_rect(
    img: np.ndarray,
    pt1: tuple[int, int],
    pt2: tuple[int, int],
    color: tuple[int, int, int],
    thickness: int = 2,
    dash_len: int = 18,
    gap_len: int = 12,
) -> None:
    """Draw clean scissor-cut dashed border around a printable marker card."""
    x1, y1 = pt1
    x2, y2 = pt2
    step = dash_len + gap_len
    for x in range(x1, x2, step):
        cv2.line(img, (x, y1), (min(x + dash_len, x2), y1), color, thickness, cv2.LINE_AA)
        cv2.line(img, (x, y2), (min(x + dash_len, x2), y2), color, thickness, cv2.LINE_AA)
    for y in range(y1, y2, step):
        cv2.line(img, (x1, y), (x1, min(y + dash_len, y2)), color, thickness, cv2.LINE_AA)
        cv2.line(img, (x2, y), (x2, min(y + dash_len, y2)), color, thickness, cv2.LINE_AA)


def _draw_crop_marks(
    img: np.ndarray,
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    length: int = 26,
    offset: int = 10,
    color: tuple[int, int, int] = (90, 90, 96),
) -> None:
    """Draw precision print crop marks outside the 4 corners of a cutout card."""
    corners = [
        (x1, y1, -1, -1),
        (x2, y1, 1, -1),
        (x1, y2, -1, 1),
        (x2, y2, 1, 1),
    ]
    for cx, cy, dx, dy in corners:
        cv2.line(
            img,
            (cx + dx * offset, cy),
            (cx + dx * (offset + length), cy),
            color,
            2,
            cv2.LINE_AA,
        )
        cv2.line(
            img,
            (cx, cy + dy * offset),
            (cx, cy + dy * (offset + length)),
            color,
            2,
            cv2.LINE_AA,
        )


def _draw_landmark_panel(
    canvas: np.ndarray,
    rect: tuple[int, int, int, int],
    spec: SpotMarkerSpec,
) -> None:
    """Draw a high-contrast asymmetric visual landmark engineered for ORB uniqueness."""
    x1, y1, x2, y2 = rect
    w = x2 - x1
    h = y2 - y1
    accent = spec.accent_bgr
    soft = spec.accent_soft_bgr
    ink = (29, 29, 31)
    white = (255, 255, 255)

    # Background + crisp frame
    cv2.rectangle(canvas, (x1, y1), (x2, y2), soft, -1)
    cv2.rectangle(canvas, (x1, y1), (x2, y2), accent, 4)

    # Unique asymmetric corner registration marks (prevents rotational/cross-spot ambiguity)
    if spec.pattern_kind == "stairwell":
        # Spot A: Ascending 6-step staircase silhouette + handrail + stepped triangle mosaic
        num_steps = 6
        step_w = int(w * 0.56 / num_steps)
        step_h = int(h * 0.68 / num_steps)
        base_x = x1 + int(w * 0.07)
        base_y = y2 - int(h * 0.14)
        poly_pts = [(base_x, base_y)]
        for i in range(num_steps):
            sx = base_x + i * step_w
            sy = base_y - (i + 1) * step_h
            poly_pts.append((sx, sy))
            poly_pts.append((sx + step_w, sy))
            # Accent treads & risers with high-contrast micro-notches for ORB corners
            cv2.rectangle(canvas, (sx + 6, sy + 6), (sx + step_w - 6, sy + 18), white, -1)
        poly_pts.append((base_x + num_steps * step_w, base_y))
        cv2.fillPoly(canvas, [np.array(poly_pts, dtype=np.int32)], accent)
        cv2.polylines(canvas, [np.array(poly_pts, dtype=np.int32)], True, ink, 4, cv2.LINE_AA)

        # Diagonal handrail with 4 vertical balusters (distinct slanted ORB features)
        rail_p1 = (base_x + 12, base_y - step_h - 46)
        rail_p2 = (base_x + num_steps * step_w - 10, base_y - num_steps * step_h - 46)
        cv2.line(canvas, rail_p1, rail_p2, ink, 10, cv2.LINE_AA)
        for frac in (0.15, 0.42, 0.68, 0.92):
            bx = int(rail_p1[0] + (rail_p2[0] - rail_p1[0]) * frac)
            by = int(rail_p1[1] + (rail_p2[1] - rail_p1[1]) * frac)
            cv2.line(canvas, (bx, by), (bx, by + 48), ink, 6, cv2.LINE_AA)
            cv2.circle(canvas, (bx, by), 10, accent, -1, cv2.LINE_AA)

        # Right-side asymmetric triangular constellation + step-count ticks
        rx = x1 + int(w * 0.72)
        for row in range(4):
            for col in range(3):
                if (row + col) % 2 == 0 or (row == 1 and col == 2):
                    tx = rx + col * 72
                    ty = y1 + 52 + row * 82
                    tri = np.array(
                        [[tx, ty - 24], [tx + 24, ty + 20], [tx - 24, ty + 20]], dtype=np.int32
                    )
                    fill = ink if (row + col) % 3 == 0 else accent
                    cv2.fillPoly(canvas, [tri], fill)
                    cv2.circle(canvas, (tx, ty + 4), 5, white, -1, cv2.LINE_AA)

        # Top-left directional arrow emblem
        cv2.arrowedLine(
            canvas,
            (x1 + 42, y1 + 98),
            (x1 + 136, y1 + 42),
            ink,
            8,
            cv2.LINE_AA,
            tipLength=0.35,
        )

    elif spec.pattern_kind == "fire_exit":
        # Spot B: Illuminated Fire Exit doorway + triple rightward chevrons + diamond checker rail
        door_x1 = x1 + int(w * 0.08)
        door_y1 = y1 + int(h * 0.14)
        door_x2 = x1 + int(w * 0.34)
        door_y2 = y2 - int(h * 0.14)
        cv2.rectangle(canvas, (door_x1, door_y1), (door_x2, door_y2), accent, -1)
        cv2.rectangle(canvas, (door_x1, door_y1), (door_x2, door_y2), ink, 5)
        # Inner panic push-bar + upper window panes (crisp high-contrast corners)
        cv2.rectangle(
            canvas,
            (door_x1 + 26, door_y1 + 26),
            (door_x2 - 26, door_y1 + int((door_y2 - door_y1) * 0.42)),
            white,
            -1,
        )
        cv2.line(
            canvas,
            ((door_x1 + door_x2) // 2, door_y1 + 26),
            ((door_x1 + door_x2) // 2, door_y1 + int((door_y2 - door_y1) * 0.42)),
            ink,
            4,
        )
        bar_y = door_y1 + int((door_y2 - door_y1) * 0.64)
        cv2.rectangle(canvas, (door_x1 + 18, bar_y - 14), (door_x2 - 18, bar_y + 14), white, -1)
        cv2.rectangle(canvas, (door_x1 + 18, bar_y - 14), (door_x2 - 18, bar_y + 14), ink, 3)

        # Triple directional exit chevrons in center
        cx0 = x1 + int(w * 0.43)
        cy_mid = (y1 + y2) // 2
        for k in range(3):
            ox = cx0 + k * 84
            chev = np.array(
                [
                    [ox, cy_mid - 92],
                    [ox + 42, cy_mid - 92],
                    [ox + 92, cy_mid],
                    [ox + 42, cy_mid + 92],
                    [ox, cy_mid + 92],
                    [ox + 50, cy_mid],
                ],
                dtype=np.int32,
            )
            cv2.fillPoly(canvas, [chev], ink if k == 1 else accent)
            cv2.polylines(canvas, [chev], True, ink, 3, cv2.LINE_AA)

        # Right-side asymmetric diamond-and-plus matrix (rich ORB keypoints)
        rx = x1 + int(w * 0.77)
        for row in range(4):
            for col in range(3):
                dx = rx + col * 68
                dy = y1 + 52 + row * 82
                if (row * 3 + col) % 2 == 0:
                    dia = np.array(
                        [[dx, dy - 22], [dx + 22, dy], [dx, dy + 22], [dx - 22, dy]], dtype=np.int32
                    )
                    cv2.fillPoly(canvas, [dia], accent if row % 2 == 0 else ink)
                    cv2.circle(canvas, (dx, dy), 6, white, -1, cv2.LINE_AA)
                else:
                    cv2.line(canvas, (dx - 16, dy), (dx + 16, dy), ink, 6, cv2.LINE_AA)
                    cv2.line(canvas, (dx, dy - 16), (dx, dy + 16), ink, 6, cv2.LINE_AA)

    else:
        # Spot C: Converging corridor perspective tunnel + hazard barrier stripes + concentric octagons
        cx_van = x1 + int(w * 0.34)
        cy_van = (y1 + y2) // 2
        # Perspective radial rays & nested perspective frames
        for scale in (0.92, 0.66, 0.42):
            hw = int(w * 0.28 * scale)
            hh = int(h * 0.42 * scale)
            cv2.rectangle(
                canvas,
                (cx_van - hw, cy_van - hh),
                (cx_van + hw, cy_van + hh),
                ink if scale > 0.7 else accent,
                5,
            )
        for corner_x, corner_y in (
            (cx_van - int(w * 0.26), cy_van - int(h * 0.39)),
            (cx_van + int(w * 0.26), cy_van - int(h * 0.39)),
            (cx_van - int(w * 0.26), cy_van + int(h * 0.39)),
            (cx_van + int(w * 0.26), cy_van + int(h * 0.39)),
        ):
            cv2.line(canvas, (cx_van, cy_van), (corner_x, corner_y), accent, 4, cv2.LINE_AA)

        # Center bold end-wall octagon emblem
        oct_pts = []
        for idx in range(8):
            ang = math.radians(idx * 45 + 22.5)
            oct_pts.append(
                [int(cx_van + 56 * math.cos(ang)), int(cy_van + 56 * math.sin(ang))]
            )
        cv2.fillPoly(canvas, [np.array(oct_pts, dtype=np.int32)], accent)
        cv2.polylines(canvas, [np.array(oct_pts, dtype=np.int32)], True, ink, 4, cv2.LINE_AA)
        cv2.circle(canvas, (cx_van, cy_van), 22, white, -1, cv2.LINE_AA)
        cv2.circle(canvas, (cx_van, cy_van), 10, ink, -1, cv2.LINE_AA)

        # Right-side diagonal caution stripes + asymmetric hexagonal dots
        sx1 = x1 + int(w * 0.67)
        sx2 = x2 - 28
        sy1 = y1 + 32
        sy2 = y2 - 32
        cv2.rectangle(canvas, (sx1, sy1), (sx2, sy2), white, -1)
        cv2.rectangle(canvas, (sx1, sy1), (sx2, sy2), ink, 4)
        for k in range(5):
            y_bar = sy1 + 26 + k * 64
            bar_w = (sx2 - sx1) - 36
            left_x = sx1 + 18 + (k % 2) * 28
            right_x = min(sx2 - 18, left_x + int(bar_w * 0.72))
            cv2.rectangle(
                canvas,
                (left_x, y_bar),
                (right_x, y_bar + 30),
                accent if k % 2 == 0 else ink,
                -1,
            )
            dot_x = sx2 - 34 if (k % 2 == 0) else sx1 + 32
            cv2.circle(canvas, (dot_x, y_bar + 15), 11, ink if k % 2 == 0 else accent, -1, cv2.LINE_AA)


def render_spot_card(spec: SpotMarkerSpec, aruco_dict: cv2.aruco.Dictionary) -> np.ndarray:
    """Render one 184 mm x 82 mm cutout card containing an exact 50x50 mm ArUco marker."""
    card = np.full((CARD_H_PX, CARD_W_PX, 3), 255, dtype=np.uint8)
    ink = (29, 29, 31)
    muted = (110, 110, 115)

    # Outer dashed scissor cutting guide
    _draw_dashed_rect(card, (6, 6), (CARD_W_PX - 7, CARD_H_PX - 7), (140, 140, 146), thickness=3)

    # Left bay: pure white quiet zone around exact 50x50 mm (591x591 px) ArUco marker
    # Quiet zone >= 14 mm on left/right/top and >= 11 mm below before micro-caption
    marker_x = int(round(16.0 * PX_PER_MM))  # 189 px (~16 mm left quiet zone)
    marker_y = int(round(13.0 * PX_PER_MM))  # 154 px (~13 mm top quiet zone)
    marker_gray = cv2.aruco.generateImageMarker(aruco_dict, spec.aruco_id, MARKER_PX)
    marker_bgr = cv2.cvtColor(marker_gray, cv2.COLOR_GRAY2BGR)
    card[marker_y : marker_y + MARKER_PX, marker_x : marker_x + MARKER_PX] = marker_bgr

    # Subtle alignment ticks far outside quiet zone + physical dimension label
    _draw_text(
        card,
        f"ArUco DICT_4X4_50 · ID {spec.aruco_id} · 50 × 50 mm",
        (marker_x + MARKER_PX // 2, marker_y + MARKER_PX + 72),
        size_px=34,
        color_bgr=muted,
        bold=False,
        anchor="mm",
    )

    # Vertical hairline divider separating marker quiet zone from visual landmark side
    divider_x = marker_x + MARKER_PX + int(round(14.0 * PX_PER_MM))  # >=14 mm right quiet zone
    cv2.line(card, (divider_x, 42), (divider_x, CARD_H_PX - 42), (222, 222, 228), 3)

    # Right half: Apple-style Spot Header + Visual Landmark Panel + Placement Guide
    rx1 = divider_x + 48
    rx2 = CARD_W_PX - 56

    # Top accent pill with Spot ID
    pill_w, pill_h = 112, 112
    cv2.rectangle(card, (rx1, 48), (rx1 + pill_w, 48 + pill_h), spec.accent_bgr, -1)
    _draw_text(
        card,
        spec.spot_id,
        (rx1 + pill_w // 2, 48 + pill_h // 2 + 2),
        size_px=72,
        color_bgr=(255, 255, 255),
        bold=True,
        anchor="mm",
    )

    # Bilingual Spot Title + Location Weight badge
    _draw_text(
        card,
        f"点位 {spec.spot_id} · {spec.zh_name} / {spec.en_name}",
        (rx1 + pill_w + 32, 62),
        size_px=54,
        color_bgr=ink,
        bold=True,
        anchor="lt",
    )
    _draw_text(
        card,
        f"位置系数 ×{spec.location_coeff}  |  Location Weight ×{spec.location_coeff}  |  ID #{spec.aruco_id}",
        (rx1 + pill_w + 32, 130),
        size_px=34,
        color_bgr=spec.accent_bgr,
        bold=True,
        anchor="lt",
    )

    # High-texture ORB visual landmark panel
    panel_rect = (rx1, 200, rx2, CARD_H_PX - 122)
    _draw_landmark_panel(card, panel_rect, spec)

    # Placement footer
    _draw_text(
        card,
        "monster maker · 楼道易燃物巡检  |  贴于地面通道外缘或墙脚，勿遮挡白色留白边",
        (rx1, CARD_H_PX - 76),
        size_px=30,
        color_bgr=muted,
        bold=False,
        anchor="lt",
    )
    return card


def render_a4_sheet(cards: list[np.ndarray]) -> np.ndarray:
    """Compose all 3 spot cards onto one 300 DPI A4 sheet with a 50 mm scale bar."""
    sheet = np.full((A4_HEIGHT_PX, A4_WIDTH_PX, 3), 255, dtype=np.uint8)
    ink = (29, 29, 31)
    muted = (110, 110, 115)

    margin_x = (A4_WIDTH_PX - CARD_W_PX) // 2

    # Header bar (clean two-line left block leaving generous clearance for right 50 mm ruler)
    _draw_text(
        sheet,
        "monster maker · 楼道易燃物巡检",
        (margin_x, 66),
        size_px=50,
        color_bgr=ink,
        bold=True,
        anchor="lt",
    )
    _draw_text(
        sheet,
        "Corridor Flammable Patrol · A4 100% 实寸打印版 (关闭“缩放到纸张大小”)",
        (margin_x, 140),
        size_px=30,
        color_bgr=muted,
        bold=False,
        anchor="lt",
    )

    # Physical 50 mm calibration ruler on top-right so team can verify 1:1 print scale
    ruler_x2 = A4_WIDTH_PX - margin_x
    ruler_x1 = ruler_x2 - MARKER_PX
    ruler_y = 140
    cv2.line(sheet, (ruler_x1, ruler_y), (ruler_x2, ruler_y), ink, 4)
    for cm in range(6):
        tx = int(round(ruler_x1 + cm * 10.0 * PX_PER_MM))
        tick_h = 26 if cm in (0, 5) else 16
        cv2.line(sheet, (tx, ruler_y - tick_h), (tx, ruler_y + 4), ink, 3)
        _draw_text(
            sheet,
            f"{cm}",
            (tx, ruler_y - tick_h - 14),
            size_px=24,
            color_bgr=ink,
            bold=(cm in (0, 5)),
            anchor="mb",
        )
    _draw_text(
        sheet,
        "实寸校验标尺 50 mm (5.0 cm)",
        ((ruler_x1 + ruler_x2) // 2, ruler_y + 26),
        size_px=24,
        color_bgr=muted,
        bold=False,
        anchor="mt",
    )

    # Hairline under header
    cv2.line(sheet, (margin_x, 224), (A4_WIDTH_PX - margin_x, 224), (220, 220, 226), 3)

    # Place 3 cards stacked cleanly with crop marks
    top_y = 264
    gap_y = 76
    for idx, card in enumerate(cards):
        cy = top_y + idx * (CARD_H_PX + gap_y)
        sheet[cy : cy + CARD_H_PX, margin_x : margin_x + CARD_W_PX] = card
        _draw_crop_marks(
            sheet, margin_x, cy, margin_x + CARD_W_PX, cy + CARD_H_PX, length=20, offset=8
        )

    # Bottom footer
    _draw_text(
        sheet,
        "HKU GEA AI Workshop · A=楼梯口 (ID 0, ×3) · B=出口门前 (ID 1, ×3) · C=走廊尽头 (ID 2, ×1) · 300 DPI A4",
        (A4_WIDTH_PX // 2, A4_HEIGHT_PX - 76),
        size_px=28,
        color_bgr=muted,
        bold=False,
        anchor="mm",
    )
    return sheet


def _save_png_300dpi(path: Path, bgr: np.ndarray) -> None:
    """Save BGR image as PNG with embedded 300 DPI physical print metadata."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if PIL_AVAILABLE:
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        Image.fromarray(rgb).save(path, format="PNG", dpi=(DPI, DPI), optimize=True)
    else:
        cv2.imwrite(str(path), bgr)


def verify_generated_markers(out_dir: Path) -> None:
    """Verify ArUco DICT_4X4_50 detection and ORB keypoint distinctiveness on all outputs."""
    aruco_dict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    detector = cv2.aruco.ArucoDetector(aruco_dict, cv2.aruco.DetectorParameters())
    orb = cv2.ORB_create(nfeatures=500)

    descriptors: dict[str, np.ndarray] = {}
    for spec in SPOT_SPECS:
        img_path = out_dir / spec.filename
        img = cv2.imread(str(img_path))
        if img is None:
            raise RuntimeError(f"Failed to read generated marker {img_path}")
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        _, ids, _ = detector.detectMarkers(gray)
        found = sorted(int(v) for v in ids.flatten()) if ids is not None else []
        if found != [spec.aruco_id]:
            raise RuntimeError(
                f"ArUco verification failed on {img_path.name}: expected [{spec.aruco_id}], got {found}"
            )
        # Measure ORB keypoints on the visual landmark half (right half)
        h, w = gray.shape[:2]
        kps, des = orb.detectAndCompute(gray[:, w // 2 :], None)
        if des is None or len(kps) < 80:
            raise RuntimeError(
                f"ORB landmark verification failed on {img_path.name}: only {len(kps)} keypoints"
            )
        descriptors[spec.spot_id] = des
        print(
            f"[OK] {img_path.name}: {w}x{h}px @ {DPI}DPI | ArUco ID={found} | ORB landmark keypoints={len(kps)}"
        )

    # Cross-spot ORB uniqueness check (self vs runner-up)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING)
    for sid, des_q in descriptors.items():
        cross_scores: dict[str, int] = {}
        for other_id, des_t in descriptors.items():
            if other_id == sid:
                continue
            raw_matches = bf.knnMatch(des_q, des_t, k=2)
            good = [m for m, n in raw_matches if len((m, n)) == 2 and m.distance < 0.75 * n.distance]
            cross_scores[other_id] = len(good)
        print(f"[OK] ORB cross-spot leakage for Spot {sid}: {cross_scores} (low = distinct!)")

    # Verify full A4 print sheet detects all 3 markers [0, 1, 2] simultaneously
    sheet_path = out_dir / "print_sheet_a4.png"
    sheet = cv2.imread(str(sheet_path))
    if sheet is None:
        raise RuntimeError(f"Failed to read {sheet_path}")
    _, sheet_ids, _ = detector.detectMarkers(cv2.cvtColor(sheet, cv2.COLOR_BGR2GRAY))
    found_sheet = sorted(int(v) for v in sheet_ids.flatten()) if sheet_ids is not None else []
    if found_sheet != [0, 1, 2]:
        raise RuntimeError(
            f"A4 sheet ArUco verification failed: expected [0, 1, 2], got {found_sheet}"
        )
    sh, sw = sheet.shape[:2]
    print(
        f"[OK] {sheet_path.name}: {sw}x{sh}px (A4 210x297 mm @ {DPI}DPI) | ArUco IDs={found_sheet}"
    )


def generate_all(out_dir: Path) -> None:
    aruco_dict = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    cards: list[np.ndarray] = []
    for spec in SPOT_SPECS:
        card = render_spot_card(spec, aruco_dict)
        _save_png_300dpi(out_dir / spec.filename, card)
        cards.append(card)
    sheet = render_a4_sheet(cards)
    _save_png_300dpi(out_dir / "print_sheet_a4.png", sheet)
    verify_generated_markers(out_dir)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    default_out = Path(__file__).resolve().parent.parent / "assets" / "markers"
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=default_out,
        help="Output directory for individual marker PNGs and A4 print sheet.",
    )
    args = parser.parse_args()
    generate_all(args.out_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
