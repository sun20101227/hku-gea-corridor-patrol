import { useEffect, useRef } from 'react';
import { useLocale, type Locale } from '../i18n';
import type {
  CleanupItem,
  DetectionBox,
  DetectionState,
  OverlayMode,
  PatrolStateV3,
  PriorityLevel,
  SentinelState,
  SimScenario,
} from '../types/sentinel';

export interface CorridorCanvasProps {
  data: SentinelState;
  overlay: OverlayMode;
  captureFlash?: number;
  zoneOverride?: [number, number, number, number] | null;
  editingZone?: boolean;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Pt {
  x: number;
  y: number;
}

interface DrawnObstacle {
  rect: Rect;
  kind: 'cardboard_boxes' | 'metal_chair' | 'unknown_item' | 'person';
}

const APPLE_COLORS = {
  green: '#30D158',
  orange: '#FF9F0A',
  red: '#FF453A',
  indigo: '#5E5CE6',
  blue: '#0A84FF',
  teal: '#32ADE6',
};

// Exact OpenCV DICT_4X4_50 inner 4×4 binary matrices for IDs 0, 1, 2 (1 = white, 0 = black)
const ARUCO_4X4_PATTERNS: Record<number, number[][]> = {
  0: [
    [1, 0, 1, 1],
    [0, 1, 0, 1],
    [0, 0, 1, 1],
    [0, 0, 1, 0],
  ],
  1: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [1, 0, 0, 1],
    [1, 0, 1, 0],
  ],
  2: [
    [0, 0, 1, 1],
    [0, 0, 1, 1],
    [0, 0, 1, 0],
    [1, 1, 0, 1],
  ],
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPt(a: Pt, b: Pt, t: number): Pt {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, Math.max(0, w / 2), Math.max(0, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function getActiveTopItem(data: SentinelState): CleanupItem | null {
  const queue = data.cleanup_queue ?? [];
  const activeItems = queue.filter(
    (item) => item.spot_id === data.active_spot_id && item.review_status !== 'mark_cleared'
  );
  if (activeItems.length === 0) return null;
  return activeItems.reduce((best, cur) => (cur.hazard_score > best.hazard_score ? cur : best));
}

function getSemanticColor(
  state: DetectionState,
  priority: PriorityLevel,
  v3State?: PatrolStateV3,
  topItem?: CleanupItem | null
): string {
  if (v3State === 'UNKNOWN_SPOT' || v3State === 'UNREADABLE' || v3State === 'MISALIGNED') {
    return APPLE_COLORS.indigo;
  }
  if (v3State === 'UNKNOWN_OBJ') {
    return APPLE_COLORS.orange;
  }
  if (v3State === 'NO_REF') {
    return APPLE_COLORS.blue;
  }
  if (v3State === 'DETECTED' && topItem) {
    if (topItem.category === 'flammable') return APPLE_COLORS.red;
    if (topItem.category === 'non_flammable') return APPLE_COLORS.teal;
    return APPLE_COLORS.orange;
  }
  if (priority === 'P1_FLAMMABLE') return APPLE_COLORS.red;
  switch (state) {
    case 'CLEAR':
      return APPLE_COLORS.green;
    case 'CHECKING':
    case 'BLOCKED':
      return APPLE_COLORS.orange;
    case 'UNREADABLE':
    case 'MISALIGNED':
      return APPLE_COLORS.indigo;
    case 'NO_REF':
    default:
      return APPLE_COLORS.blue;
  }
}

type PresetArchKind = 'stairwell' | 'fire_exit' | 'corridor_end' | 'unknown_spot';

function resolvePresetKind(spotId: string, scenario: SimScenario): PresetArchKind {
  if (scenario === 'unknown_spot') return 'unknown_spot';
  const id = spotId.toUpperCase();
  if (id === 'A' || id.endsWith('-A') || id.includes('STAIR')) return 'stairwell';
  if (id === 'B' || id.endsWith('-B') || id.includes('EXIT') || id.includes('FIRE')) {
    return 'fire_exit';
  }
  return 'corridor_end';
}

function resolveArucoId(spotId: string, presetArucoId?: number): number {
  if (typeof presetArucoId === 'number' && presetArucoId in ARUCO_4X4_PATTERNS) {
    return presetArucoId;
  }
  const id = spotId.toUpperCase();
  if (id === 'A' || id.endsWith('-A')) return 0;
  if (id === 'B' || id.endsWith('-B')) return 1;
  return 2;
}

function drawPillTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  textColor = '#FFFFFF',
  borderColor?: string,
  align: 'left' | 'center' | 'right' = 'left'
): void {
  ctx.save();
  ctx.font =
    '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 10;
  const pillH = 22;
  const pillW = Math.ceil(metrics.width + padX * 2);
  const drawX =
    align === 'center'
      ? Math.round(x - pillW * 0.5)
      : align === 'right'
        ? Math.round(x - pillW)
        : x;

  drawRoundedRectPath(ctx, drawX, y, pillW, pillH, pillH / 2);
  ctx.fillStyle = bgColor;
  ctx.fill();
  if (borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.fillStyle = textColor;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, drawX + padX, y + pillH / 2 + 0.5);
  ctx.restore();
}

function drawArucoMarkerPlaque(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  arucoId: number,
  highlighted: boolean
): Rect {
  const pattern = ARUCO_4X4_PATTERNS[arucoId] ?? ARUCO_4X4_PATTERNS[0];
  const pad = Math.max(3, Math.round(size * 0.14));
  const outerW = size + pad * 2;
  const outerH = size + pad * 2;

  ctx.save();
  // Clean matte white printed tile backing
  drawRoundedRectPath(ctx, x, y, outerW, outerH, 3);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = highlighted ? APPLE_COLORS.green : 'rgba(15, 23, 42, 0.28)';
  ctx.lineWidth = highlighted ? 2 : 1;
  ctx.stroke();

  // 6×6 grid (1-cell solid black border + 4×4 inner pattern)
  const cell = size / 6;
  const gx = x + pad;
  const gy = y + pad;
  ctx.fillStyle = '#09090b';
  ctx.fillRect(gx, gy, size, size);

  ctx.fillStyle = '#ffffff';
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (pattern[r][c] === 1) {
        ctx.fillRect(gx + (c + 1) * cell, gy + (r + 1) * cell, cell + 0.3, cell + 0.3);
      }
    }
  }
  ctx.restore();
  return { x, y, w: outerW, h: outerH };
}

function drawCorridorArchitecture(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vpX: number,
  vpY: number,
  presetKind: PresetArchKind,
  arucoId: number,
  arucoHighlight: boolean,
  dimFactor: number,
  timeSec: number,
  locale: Locale
): { backWall: Rect; floorNearY: number; floorFarY: number; arucoRect: Rect | null } {
  const bw = w * 0.36;
  const bh = h * 0.43;
  const bx1 = vpX - bw * 0.5;
  const bx2 = vpX + bw * 0.5;
  const by1 = vpY - bh * 0.48;
  const by2 = vpY + bh * 0.52;

  const tl: Pt = { x: 0, y: 0 };
  const tr: Pt = { x: w, y: 0 };
  const bl: Pt = { x: 0, y: h };
  const br: Pt = { x: w, y: h };

  const btl: Pt = { x: bx1, y: by1 };
  const btr: Pt = { x: bx2, y: by1 };
  const bbl: Pt = { x: bx1, y: by2 };
  const bbr: Pt = { x: bx2, y: by2 };

  const isUnknownSpot = presetKind === 'unknown_spot';

  // 1. Ceiling plane
  const ceilGrad = ctx.createLinearGradient(0, 0, 0, by1);
  if (isUnknownSpot) {
    ceilGrad.addColorStop(0, '#dcd8cf');
    ceilGrad.addColorStop(1, '#c3beb4');
  } else {
    ceilGrad.addColorStop(0, '#eef1f5');
    ceilGrad.addColorStop(0.65, '#dce2ea');
    ceilGrad.addColorStop(1, '#c4ccd7');
  }
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(btr.x, btr.y);
  ctx.lineTo(btl.x, btl.y);
  ctx.closePath();
  ctx.fillStyle = ceilGrad;
  ctx.fill();

  // 2. Floor plane (polished architectural terrazzo)
  const floorGrad = ctx.createLinearGradient(0, by2, 0, h);
  if (isUnknownSpot) {
    floorGrad.addColorStop(0, '#a6a095');
    floorGrad.addColorStop(1, '#bfb8ac');
  } else {
    floorGrad.addColorStop(0, '#a6afb9');
    floorGrad.addColorStop(0.35, '#bec6cf');
    floorGrad.addColorStop(0.75, '#cfd5dd');
    floorGrad.addColorStop(1, '#bcc3cd');
  }
  ctx.beginPath();
  ctx.moveTo(bbl.x, bbl.y);
  ctx.lineTo(bbr.x, bbr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fillStyle = floorGrad;
  ctx.fill();

  // Floor reflections, tile seams, and architectural safety-lane edge lines
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(bbl.x, bbl.y);
  ctx.lineTo(bbr.x, bbr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.clip();

  if (!isUnknownSpot) {
    const sheenGrad = ctx.createLinearGradient(vpX - w * 0.18, by2, vpX + w * 0.18, by2);
    sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sheenGrad.addColorStop(0.5, `rgba(255, 255, 255, ${0.26 * (1 - dimFactor * 0.85)})`);
    sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sheenGrad;
    ctx.fillRect(0, by2, w, h - by2);
  }

  ctx.strokeStyle = 'rgba(71, 85, 105, 0.15)';
  ctx.lineWidth = 1;
  const tileDepths = [0.08, 0.19, 0.33, 0.5, 0.7, 0.9];
  for (const d of tileDepths) {
    const fl = lerpPt(bbl, bl, d);
    const fr = lerpPt(bbr, br, d);
    ctx.beginPath();
    ctx.moveTo(fl.x, fl.y);
    ctx.lineTo(fr.x, fr.y);
    ctx.stroke();
  }
  for (let i = 1; i <= 5; i++) {
    const t = i / 6;
    const farPt = lerpPt(bbl, bbr, t);
    const nearPt = lerpPt(bl, br, t);
    ctx.beginPath();
    ctx.moveTo(farPt.x, farPt.y);
    ctx.lineTo(nearPt.x, nearPt.y);
    ctx.stroke();
  }

  if (!isUnknownSpot) {
    const drawEdgeStripe = (fracFar: number, fracNear: number) => {
      const p1 = lerpPt(bbl, bbr, fracFar);
      const p2 = lerpPt(bl, br, fracNear);
      const p3 = lerpPt(bl, br, fracNear + 0.015);
      const p4 = lerpPt(bbl, bbr, fracFar + 0.012);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(217, 164, 38, 0.56)';
      ctx.fill();
    };
    drawEdgeStripe(0.085, 0.085);
    drawEdgeStripe(0.903, 0.9);
  }
  ctx.restore();

  // 3. Left wall
  const leftGrad = ctx.createLinearGradient(0, 0, bx1, 0);
  if (isUnknownSpot) {
    leftGrad.addColorStop(0, '#d5d0c7');
    leftGrad.addColorStop(1, '#b6b0a5');
  } else {
    leftGrad.addColorStop(0, '#dfe4eb');
    leftGrad.addColorStop(0.6, '#cfd6df');
    leftGrad.addColorStop(1, '#b4bdc9');
  }
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(btl.x, btl.y);
  ctx.lineTo(bbl.x, bbl.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fillStyle = leftGrad;
  ctx.fill();

  // 4. Right wall
  const rightGrad = ctx.createLinearGradient(w, 0, bx2, 0);
  if (isUnknownSpot) {
    rightGrad.addColorStop(0, '#cfc9bf');
    rightGrad.addColorStop(1, '#afa99e');
  } else {
    rightGrad.addColorStop(0, '#d8dee6');
    rightGrad.addColorStop(0.6, '#c7cfd9');
    rightGrad.addColorStop(1, '#aeb7c4');
  }
  ctx.beginPath();
  ctx.moveTo(btr.x, btr.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bbr.x, bbr.y);
  ctx.closePath();
  ctx.fillStyle = rightGrad;
  ctx.fill();

  // Wall panel seams & baseboards
  const panelDepths = [0.16, 0.36, 0.6, 0.84];
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.13)';
  ctx.lineWidth = 1;
  for (const d of panelDepths) {
    const lt = lerpPt(btl, tl, d);
    const lb = lerpPt(bbl, bl, d);
    ctx.beginPath();
    ctx.moveTo(lt.x, lt.y);
    ctx.lineTo(lb.x, lb.y);
    ctx.stroke();

    const rt = lerpPt(btr, tr, d);
    const rb = lerpPt(bbr, br, d);
    ctx.beginPath();
    ctx.moveTo(rt.x, rt.y);
    ctx.lineTo(rb.x, rb.y);
    ctx.stroke();
  }

  // Skirting baseboards
  const skirtLeftFar = lerpPt(bbl, btl, 0.06);
  const skirtLeftNear = lerpPt(bl, tl, 0.055);
  ctx.beginPath();
  ctx.moveTo(bbl.x, bbl.y);
  ctx.lineTo(skirtLeftFar.x, skirtLeftFar.y);
  ctx.lineTo(skirtLeftNear.x, skirtLeftNear.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.fillStyle = isUnknownSpot ? '#6b6760' : '#475569';
  ctx.fill();

  const skirtRightFar = lerpPt(bbr, btr, 0.06);
  const skirtRightNear = lerpPt(br, tr, 0.055);
  ctx.beginPath();
  ctx.moveTo(bbr.x, bbr.y);
  ctx.lineTo(skirtRightFar.x, skirtRightFar.y);
  ctx.lineTo(skirtRightNear.x, skirtRightNear.y);
  ctx.lineTo(br.x, br.y);
  ctx.closePath();
  ctx.fillStyle = isUnknownSpot ? '#615d56' : '#3f4d61';
  ctx.fill();

  // Ceiling recessed linear LED troffers
  const lightSegs: Array<[number, number]> = [
    [0.1, 0.24],
    [0.36, 0.54],
    [0.68, 0.9],
  ];
  const ledPower = 1 - dimFactor * 0.88;
  for (let idx = 0; idx < lightSegs.length; idx++) {
    const [d0, d1] = lightSegs[idx];
    const isEmergencyStrip = idx === 1;
    const stripAlpha = dimFactor > 0.5 ? (isEmergencyStrip ? 0.32 : 0.06) : 0.94;

    const l0 = lerpPt(lerpPt(btl, btr, 0.38), lerpPt(tl, tr, 0.39), d0);
    const r0 = lerpPt(lerpPt(btl, btr, 0.62), lerpPt(tl, tr, 0.61), d0);
    const l1 = lerpPt(lerpPt(btl, btr, 0.38), lerpPt(tl, tr, 0.39), d1);
    const r1 = lerpPt(lerpPt(btl, btr, 0.62), lerpPt(tl, tr, 0.61), d1);

    ctx.beginPath();
    ctx.moveTo(l0.x, l0.y);
    ctx.lineTo(r0.x, r0.y);
    ctx.lineTo(r1.x, r1.y);
    ctx.lineTo(l1.x, l1.y);
    ctx.closePath();
    ctx.fillStyle = `rgba(255, 253, 248, ${stripAlpha})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (ledPower > 0.15 || isEmergencyStrip) {
      const cx = (l0.x + r0.x + l1.x + r1.x) * 0.25;
      const cy = (l0.y + r0.y + l1.y + r1.y) * 0.25;
      const rad = Math.max(24, (r1.x - l1.x) * 1.15);
      const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
      glow.addColorStop(0, `rgba(255, 254, 245, ${dimFactor > 0.5 ? 0.12 : 0.24})`);
      glow.addColorStop(1, 'rgba(255, 254, 245, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5. Back wall base surface
  const backGrad = ctx.createLinearGradient(bx1, by1, bx1, by2);
  if (isUnknownSpot) {
    backGrad.addColorStop(0, '#c7c2b8');
    backGrad.addColorStop(1, '#b4afa4');
  } else {
    backGrad.addColorStop(0, '#c0c8d4');
    backGrad.addColorStop(1, '#aeb8c6');
  }
  ctx.fillStyle = backGrad;
  ctx.fillRect(bx1, by1, bw, bh);
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.24)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx1, by1, bw, bh);

  let arucoRect: Rect | null = null;
  const markerSize = Math.max(22, Math.min(34, Math.round(bw * 0.13)));

  // 6. Preset-specific architectural landmarks + Guide 6 ArUco 0/1/2 markers
  if (presetKind === 'stairwell') {
    // Spot A: Concrete Stairwell + Yellow Safety Handrail + Blue Landmark + ArUco #0
    const openW = bw * 0.66;
    const openH = bh * 0.8;
    const openX = vpX - openW * 0.5;
    const openY = by2 - openH;

    ctx.fillStyle = '#7c8796';
    ctx.fillRect(openX - 5, openY - 5, openW + 10, openH + 5);

    const stairBg = ctx.createLinearGradient(openX, openY, openX, by2);
    stairBg.addColorStop(0, '#96a0ae');
    stairBg.addColorStop(0.55, '#808b99');
    stairBg.addColorStop(1, '#687382');
    ctx.fillStyle = stairBg;
    ctx.fillRect(openX, openY, openW, openH);

    const steps = 7;
    for (let i = 0; i < steps; i++) {
      const frac = i / steps;
      const stepBottomY = by2 - frac * openH * 0.68;
      const stepH = (openH * 0.68) / steps;
      const inset = frac * openW * 0.14;
      const sx = openX + inset;
      const sw = openW - inset * 1.15;

      ctx.fillStyle = i % 2 === 0 ? '#bac2cd' : '#b2bbc7';
      ctx.fillRect(sx, stepBottomY - stepH, sw, stepH * 0.34);
      ctx.fillStyle = '#737f8e';
      ctx.fillRect(sx, stepBottomY - stepH * 0.66, sw, stepH * 0.66);
      ctx.fillStyle = '#334155';
      ctx.fillRect(sx, stepBottomY - stepH * 0.72, sw, 1.5);
    }

    // Blue/white architectural stairwell spot badge ("A · 3F")
    const badgeW = bw * 0.3;
    const badgeH = Math.max(15, bh * 0.11);
    drawRoundedRectPath(ctx, vpX - badgeW * 0.5, openY - badgeH - 7, badgeW, badgeH, 4);
    ctx.fillStyle = '#0071E3';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.max(8, Math.round(badgeH * 0.56))}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(locale === 'zh' ? 'A 楼梯口' : 'A · STAIRWELL', vpX, openY - badgeH * 0.5 - 7);
    ctx.textAlign = 'start';

    // Safety-yellow handrail
    const railStart: Pt = { x: openX + openW * 0.96, y: by2 - openH * 0.22 };
    const railEnd: Pt = { x: openX + openW * 0.72, y: openY + openH * 0.25 };
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.30)';
    ctx.lineWidth = Math.max(4, bw * 0.028);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(railStart.x + 2, railStart.y + 4);
    ctx.lineTo(railEnd.x + 2, railEnd.y + 4);
    ctx.stroke();

    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = Math.max(4, bw * 0.026);
    ctx.beginPath();
    ctx.moveTo(railStart.x, railStart.y);
    ctx.lineTo(railEnd.x, railEnd.y);
    ctx.stroke();

    const corrRailFar = lerpPt(bbr, btr, 0.44);
    const corrRailNear = lerpPt(br, tr, 0.44);
    ctx.strokeStyle = '#eab308';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(corrRailFar.x, corrRailFar.y);
    ctx.lineTo(corrRailNear.x, corrRailNear.y);
    ctx.stroke();

    ctx.fillStyle = '#eab308';
    ctx.fillRect(openX, by2 - 3, openW, 3);

    // Wall-mounted ArUco #0 on left portal pier
    arucoRect = drawArucoMarkerPlaque(
      ctx,
      bx1 + Math.max(4, (openX - bx1 - markerSize) * 0.25),
      by1 + bh * 0.36,
      markerSize,
      arucoId,
      arucoHighlight
    );
  } else if (presetKind === 'fire_exit') {
    // Spot B: Fire Exit Door + Panic Push-Bar + Green EXIT Sign + ArUco #1
    const doorW = bw * 0.48;
    const doorH = bh * 0.74;
    const doorX = vpX - doorW * 0.5;
    const doorY = by2 - doorH;

    ctx.fillStyle = '#2c3d48';
    ctx.fillRect(doorX - 5, doorY - 5, doorW + 10, doorH + 5);

    const doorGrad = ctx.createLinearGradient(doorX, doorY, doorX + doorW, doorY + doorH);
    doorGrad.addColorStop(0, '#44636f');
    doorGrad.addColorStop(0.55, '#37535e');
    doorGrad.addColorStop(1, '#2b434d');
    ctx.fillStyle = doorGrad;
    ctx.fillRect(doorX, doorY, doorW, doorH);

    // Reinforced vision glass slit
    const winW = doorW * 0.18;
    const winH = doorH * 0.34;
    const winX = doorX + doorW * 0.68;
    const winY = doorY + doorH * 0.14;
    ctx.fillStyle = '#8fb3be';
    ctx.fillRect(winX, winY, winW, winH);
    ctx.strokeStyle = '#1e2f38';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(winX, winY, winW, winH);

    // Horizontal brushed stainless push-bar
    const barY = doorY + doorH * 0.54;
    const barX = doorX + doorW * 0.1;
    const barW = doorW * 0.8;
    const barH = Math.max(5, doorH * 0.045);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
    ctx.fillRect(barX, barY + barH, barW, 2.5);
    const barGrad = ctx.createLinearGradient(0, barY, 0, barY + barH);
    barGrad.addColorStop(0, '#f1f5f9');
    barGrad.addColorStop(0.5, '#cbd5e1');
    barGrad.addColorStop(1, '#94a3b8');
    ctx.fillStyle = barGrad;
    ctx.fillRect(barX, barY, barW, barH);

    // Illuminated Emerald-Green Fire Exit Sign above door
    const signW = bw * 0.38;
    const signH = Math.max(16, bh * 0.12);
    const signX = vpX - signW * 0.5;
    const signY = doorY - 5 - signH - Math.max(5, bh * 0.035);

    const exitHalo = ctx.createRadialGradient(
      vpX,
      signY + signH * 0.5,
      signH * 0.25,
      vpX,
      signY + signH * 0.5,
      signW * 1.15
    );
    exitHalo.addColorStop(0, 'rgba(48, 209, 88, 0.42)');
    exitHalo.addColorStop(0.55, 'rgba(48, 209, 88, 0.14)');
    exitHalo.addColorStop(1, 'rgba(48, 209, 88, 0)');
    ctx.fillStyle = exitHalo;
    ctx.beginPath();
    ctx.arc(vpX, signY + signH * 0.5, signW * 1.15, 0, Math.PI * 2);
    ctx.fill();

    drawRoundedRectPath(ctx, signX, signY, signW, signH, 3);
    ctx.fillStyle = '#15803d';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    drawRoundedRectPath(ctx, signX + 2, signY + 2, signW - 4, signH - 4, 2);
    ctx.fillStyle = '#22c55e';
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.max(8, Math.round(signH * 0.52))}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(locale === 'zh' ? 'B 安全出口' : 'B · FIRE EXIT', vpX, signY + signH * 0.53);
    ctx.textAlign = 'start';

    // Red fire hose cabinet on left side wall
    const cabTL = lerpPt(lerpPt(btl, bbl, 0.26), lerpPt(tl, bl, 0.26), 0.44);
    const cabTR = lerpPt(lerpPt(btl, bbl, 0.26), lerpPt(tl, bl, 0.26), 0.22);
    const cabBR = lerpPt(lerpPt(btl, bbl, 0.72), lerpPt(tl, bl, 0.72), 0.22);
    const cabBL = lerpPt(lerpPt(btl, bbl, 0.72), lerpPt(tl, bl, 0.72), 0.44);
    ctx.beginPath();
    ctx.moveTo(cabTL.x, cabTL.y);
    ctx.lineTo(cabTR.x, cabTR.y);
    ctx.lineTo(cabBR.x, cabBR.y);
    ctx.lineTo(cabBL.x, cabBL.y);
    ctx.closePath();
    ctx.fillStyle = '#b91c1c';
    ctx.fill();

    // Wall-mounted ArUco #1 on right jamb
    arucoRect = drawArucoMarkerPlaque(
      ctx,
      doorX + doorW + 10,
      doorY + doorH * 0.28,
      markerSize,
      arucoId,
      arucoHighlight
    );
  } else if (presetKind === 'corridor_end') {
    // Spot C: Corridor End Utility/Lift Portal + Amber Sign + ArUco #2
    const doorW = bw * 0.52;
    const doorH = bh * 0.74;
    const doorX = vpX - doorW * 0.5;
    const doorY = by2 - doorH;

    const framePad = Math.max(5, bw * 0.032);
    ctx.fillStyle = '#334155';
    ctx.fillRect(doorX - framePad, doorY - framePad, doorW + framePad * 2, doorH + framePad);

    const steelGrad = ctx.createLinearGradient(doorX, doorY, doorX + doorW, doorY + doorH * 0.2);
    steelGrad.addColorStop(0, '#94a3b8');
    steelGrad.addColorStop(0.24, '#cbd5e1');
    steelGrad.addColorStop(0.5, '#e2e8f0');
    steelGrad.addColorStop(0.76, '#b8c4d4');
    steelGrad.addColorStop(1, '#8d9cb0');
    ctx.fillStyle = steelGrad;
    ctx.fillRect(doorX, doorY, doorW, doorH);

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(vpX, doorY);
    ctx.lineTo(vpX, by2);
    ctx.stroke();

    // Amber architectural spot indicator ("C 走廊尽头")
    const indW = bw * 0.36;
    const indH = Math.max(15, bh * 0.11);
    const indX = vpX - indW * 0.5;
    const indY = doorY - framePad - indH - Math.max(4, bh * 0.03);
    drawRoundedRectPath(ctx, indX, indY, indW, indH, 4);
    ctx.fillStyle = '#1f2937';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 159, 10, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const pulse = 0.75 + 0.25 * Math.sin(timeSec * 2.2);
    ctx.fillStyle = `rgba(251, 191, 36, ${pulse})`;
    ctx.font = `700 ${Math.max(8, Math.round(indH * 0.54))}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(locale === 'zh' ? 'C 走廊尽头' : 'C · CORRIDOR END', vpX, indY + indH * 0.53);
    ctx.textAlign = 'start';

    // Wall-mounted ArUco #2 on left jamb
    arucoRect = drawArucoMarkerPlaque(
      ctx,
      bx1 + Math.max(5, (doorX - framePad - bx1 - markerSize) * 0.25),
      doorY + doorH * 0.28,
      markerSize,
      arucoId,
      arucoHighlight
    );
  } else {
    // Unknown unregistered hallway: plain smooth closed wall with NO markers or landmarks
    ctx.strokeStyle = 'rgba(100, 96, 88, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(vpX, by1 + bh * 0.08);
    ctx.lineTo(vpX, by2);
    ctx.stroke();
  }

  return {
    backWall: { x: bx1, y: by1, w: bw, h: bh },
    floorNearY: h,
    floorFarY: by2,
    arucoRect,
  };
}

function resolveAnchorRect(
  detections: DetectionBox[],
  predicate: (d: DetectionBox) => boolean,
  w: number,
  h: number,
  fallback: Rect
): Rect {
  const match = detections.find(predicate);
  if (!match) return fallback;
  const [x1, y1, x2, y2] = match.bbox;
  const rw = (x2 - x1) * w;
  const rh = (y2 - y1) * h;
  if (rw < 30 || rh < 30) return fallback;
  return { x: x1 * w, y: y1 * h, w: rw, h: rh };
}

function drawCardboardBoxes(ctx: CanvasRenderingContext2D, rect: Rect): void {
  const { x, y, w, h } = rect;
  ctx.save();

  // Floor contact shadow
  const shGrad = ctx.createRadialGradient(
    x + w * 0.5,
    y + h * 0.94,
    w * 0.08,
    x + w * 0.5,
    y + h * 0.94,
    w * 0.58
  );
  shGrad.addColorStop(0, 'rgba(15, 23, 42, 0.42)');
  shGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = shGrad;
  ctx.beginPath();
  ctx.ellipse(x + w * 0.5, y + h * 0.94, w * 0.56, h * 0.12, 0, 0, Math.PI * 2);
  ctx.fill();

  const drawSingleBox = (
    bx: number,
    by: number,
    bw: number,
    bh: number,
    depthX: number,
    depthY: number,
    tint: number
  ) => {
    const frontColor = tint > 0 ? '#c99863' : '#bc8c58';
    const topColor = tint > 0 ? '#deb382' : '#d2a470';
    const sideColor = tint > 0 ? '#9c7041' : '#8f6539';

    ctx.beginPath();
    ctx.moveTo(bx + bw, by);
    ctx.lineTo(bx + bw + depthX, by - depthY);
    ctx.lineTo(bx + bw + depthX, by + bh - depthY);
    ctx.lineTo(bx + bw, by + bh);
    ctx.closePath();
    ctx.fillStyle = sideColor;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + depthX, by - depthY);
    ctx.lineTo(bx + bw + depthX, by - depthY);
    ctx.lineTo(bx + bw, by);
    ctx.closePath();
    ctx.fillStyle = topColor;
    ctx.fill();

    ctx.fillStyle = frontColor;
    ctx.fillRect(bx, by, bw, bh);

    ctx.strokeStyle = 'rgba(72, 46, 20, 0.38)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, bw, bh);

    // Translucent packing tape
    ctx.fillStyle = 'rgba(244, 224, 185, 0.58)';
    ctx.beginPath();
    ctx.moveTo(bx + bw * 0.42, by);
    ctx.lineTo(bx + bw * 0.58, by);
    ctx.lineTo(bx + bw * 0.58 + depthX, by - depthY);
    ctx.lineTo(bx + bw * 0.42 + depthX, by - depthY);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(bx + bw * 0.43, by, bw * 0.14, bh * 0.24);

    // Shipping barcode sticker
    const lblW = bw * 0.26;
    const lblH = bh * 0.2;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(bx + bw * 0.1, by + bh * 0.16, lblW, lblH);
    ctx.fillStyle = '#334155';
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(
        bx + bw * 0.12 + i * (lblW * 0.19),
        by + bh * 0.21,
        Math.max(1.2, lblW * 0.08),
        lblH * 0.52
      );
    }

    // Handling up-arrow stencil
    const ax = bx + bw * 0.78;
    const ay = by + bh * 0.72;
    ctx.strokeStyle = 'rgba(72, 46, 20, 0.52)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(ax, ay + 6);
    ctx.lineTo(ax, ay);
    ctx.moveTo(ax - 3, ay + 3);
    ctx.lineTo(ax, ay);
    ctx.lineTo(ax + 3, ay + 3);
    ctx.stroke();
  };

  drawSingleBox(x + w * 0.04, y + h * 0.44, w * 0.52, h * 0.48, w * 0.11, h * 0.1, 1);
  drawSingleBox(x + w * 0.52, y + h * 0.54, w * 0.36, h * 0.38, w * 0.09, h * 0.08, 0);
  drawSingleBox(x + w * 0.18, y + h * 0.14, w * 0.42, h * 0.32, w * 0.09, h * 0.08, 1);

  ctx.restore();
}

function drawMetalFoldingChair(ctx: CanvasRenderingContext2D, rect: Rect): void {
  const { x, y, w, h } = rect;
  ctx.save();

  // Crisp metallic contact shadow on floor
  ctx.fillStyle = 'rgba(15, 23, 42, 0.32)';
  ctx.beginPath();
  ctx.ellipse(x + w * 0.5, y + h * 0.94, w * 0.42, h * 0.085, 0, 0, Math.PI * 2);
  ctx.fill();

  const tubeW = Math.max(3.5, w * 0.036);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Rear diagonal metallic tubular frame (X-legs)
  const topLeft: Pt = { x: x + w * 0.24, y: y + h * 0.1 };
  const topRight: Pt = { x: x + w * 0.74, y: y + h * 0.1 };
  const footFrontLeft: Pt = { x: x + w * 0.18, y: y + h * 0.92 };
  const footFrontRight: Pt = { x: x + w * 0.68, y: y + h * 0.92 };
  const footBackLeft: Pt = { x: x + w * 0.34, y: y + h * 0.88 };
  const footBackRight: Pt = { x: x + w * 0.84, y: y + h * 0.88 };
  const seatBackLeft: Pt = { x: x + w * 0.26, y: y + h * 0.52 };
  const seatBackRight: Pt = { x: x + w * 0.74, y: y + h * 0.52 };
  const seatFrontLeft: Pt = { x: x + w * 0.14, y: y + h * 0.6 };
  const seatFrontRight: Pt = { x: x + w * 0.76, y: y + h * 0.6 };

  // Back crossing support legs
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = tubeW * 0.92;
  ctx.beginPath();
  ctx.moveTo(seatFrontLeft.x + w * 0.06, seatFrontLeft.y);
  ctx.lineTo(footBackLeft.x, footBackLeft.y);
  ctx.moveTo(seatFrontRight.x - w * 0.04, seatFrontRight.y);
  ctx.lineTo(footBackRight.x, footBackRight.y);
  // Lower crossbar
  ctx.moveTo(lerp(footFrontLeft.x, topLeft.x, 0.2), lerp(footFrontLeft.y, topLeft.y, 0.2));
  ctx.lineTo(lerp(footFrontRight.x, topRight.x, 0.2), lerp(footFrontRight.y, topRight.y, 0.2));
  ctx.stroke();

  // Main chrome-silver upright rails (backrest to front legs)
  const steelStroke = ctx.createLinearGradient(x, y, x + w, y + h);
  steelStroke.addColorStop(0, '#e2e8f0');
  steelStroke.addColorStop(0.5, '#94a3b8');
  steelStroke.addColorStop(1, '#cbd5e1');
  ctx.strokeStyle = steelStroke;
  ctx.lineWidth = tubeW;
  ctx.beginPath();
  ctx.moveTo(footFrontLeft.x, footFrontLeft.y);
  ctx.lineTo(topLeft.x, topLeft.y);
  ctx.quadraticCurveTo(x + w * 0.49, y + h * 0.06, topRight.x, topRight.y);
  ctx.lineTo(footFrontRight.x, footFrontRight.y);
  ctx.stroke();

  // Brushed aluminum slatted backrest panel
  const backGrad = ctx.createLinearGradient(topLeft.x, topLeft.y, topRight.x, topLeft.y + h * 0.24);
  backGrad.addColorStop(0, '#e2e8f0');
  backGrad.addColorStop(0.45, '#cbd5e1');
  backGrad.addColorStop(0.65, '#f8fafc');
  backGrad.addColorStop(1, '#94a3b8');
  drawRoundedRectPath(
    ctx,
    topLeft.x + w * 0.03,
    topLeft.y + h * 0.05,
    topRight.x - topLeft.x - w * 0.06,
    h * 0.24,
    6
  );
  ctx.fillStyle = backGrad;
  ctx.fill();
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Horizontal brushed steel ribs on backrest
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.35)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 2; i++) {
    const ry = topLeft.y + h * (0.05 + i * 0.08);
    ctx.beginPath();
    ctx.moveTo(topLeft.x + w * 0.07, ry);
    ctx.lineTo(topRight.x - w * 0.07, ry);
    ctx.stroke();
  }

  // Brushed steel seat pan (perspective trapezoid)
  ctx.beginPath();
  ctx.moveTo(seatBackLeft.x, seatBackLeft.y);
  ctx.lineTo(seatBackRight.x, seatBackRight.y);
  ctx.lineTo(seatFrontRight.x, seatFrontRight.y);
  ctx.lineTo(seatFrontLeft.x, seatFrontLeft.y);
  ctx.closePath();
  const seatGrad = ctx.createLinearGradient(
    seatBackLeft.x,
    seatBackLeft.y,
    seatFrontRight.x,
    seatFrontRight.y
  );
  seatGrad.addColorStop(0, '#cbd5e1');
  seatGrad.addColorStop(0.5, '#f1f5f9');
  seatGrad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = seatGrad;
  ctx.fill();
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Rubber anti-slip foot caps
  ctx.fillStyle = '#18181b';
  for (const pt of [footFrontLeft, footFrontRight, footBackLeft, footBackRight]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, Math.max(2.6, tubeW * 0.55), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawUnknownItem(ctx: CanvasRenderingContext2D, rect: Rect): void {
  const { x, y, w, h } = rect;
  ctx.save();

  // Floor contact shadow
  ctx.fillStyle = 'rgba(15, 23, 42, 0.38)';
  ctx.beginPath();
  ctx.ellipse(x + w * 0.5, y + h * 0.93, w * 0.46, h * 0.1, 0, 0, Math.PI * 2);
  ctx.fill();

  // Irregular wrapped / tarped unfamiliar sculptural object (untrained open-set item)
  ctx.beginPath();
  ctx.moveTo(x + w * 0.12, y + h * 0.88);
  ctx.lineTo(x + w * 0.08, y + h * 0.42);
  ctx.quadraticCurveTo(x + w * 0.24, y + h * 0.14, x + w * 0.52, y + h * 0.16);
  ctx.quadraticCurveTo(x + w * 0.84, y + h * 0.2, x + w * 0.92, y + h * 0.52);
  ctx.lineTo(x + w * 0.88, y + h * 0.88);
  ctx.closePath();

  const tarpGrad = ctx.createLinearGradient(x, y, x + w, y + h);
  tarpGrad.addColorStop(0, '#a855f7');
  tarpGrad.addColorStop(0.5, '#7e22ce');
  tarpGrad.addColorStop(1, '#581c87');
  ctx.fillStyle = tarpGrad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(233, 213, 255, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Diagonal cinch straps across wrapped mystery bundle
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x + w * 0.14, y + h * 0.56);
  ctx.lineTo(x + w * 0.86, y + h * 0.48);
  ctx.moveTo(x + w * 0.46, y + h * 0.18);
  ctx.lineTo(x + w * 0.52, y + h * 0.86);
  ctx.stroke();

  // Subtle "?" stencil cue in center
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = `700 ${Math.max(16, Math.round(h * 0.24))}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('?', x + w * 0.5, y + h * 0.54);
  ctx.textAlign = 'start';

  ctx.restore();
}

function drawWalkingPerson(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  timeSec: number,
  facingRight: boolean
): void {
  const cx = rect.x + rect.w * 0.5;
  const topY = rect.y;
  const h = rect.h;
  const dir = facingRight ? 1 : -1;
  const stride = Math.sin(timeSec * 4.6);
  const bob = Math.abs(Math.cos(timeSec * 4.6)) * h * 0.02;

  ctx.save();
  ctx.translate(cx, topY + bob);
  ctx.scale(dir, 1);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
  ctx.beginPath();
  ctx.ellipse(0, h * 0.96 - bob, h * 0.17, h * 0.042, 0, 0, Math.PI * 2);
  ctx.fill();

  const headR = h * 0.088;
  const headY = headR + h * 0.03;
  const shoulderY = headY + headR + h * 0.045;
  const hipY = h * 0.54;

  ctx.strokeStyle = '#334155';
  ctx.lineWidth = Math.max(5, h * 0.055);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-h * 0.01, shoulderY + h * 0.02);
  ctx.lineTo(-stride * h * 0.12, hipY + h * 0.02);
  ctx.stroke();

  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = Math.max(6, h * 0.07);
  ctx.beginPath();
  ctx.moveTo(-h * 0.01, hipY);
  ctx.lineTo(-stride * h * 0.11, h * 0.76);
  ctx.lineTo(-stride * h * 0.16, h * 0.94 - bob);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-h * 0.075, shoulderY);
  ctx.quadraticCurveTo(0, shoulderY - h * 0.03, h * 0.08, shoulderY + h * 0.01);
  ctx.lineTo(h * 0.065, hipY + h * 0.04);
  ctx.lineTo(-h * 0.07, hipY + h * 0.04);
  ctx.closePath();
  ctx.fillStyle = '#1e293b';
  ctx.fill();

  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = Math.max(6.5, h * 0.072);
  ctx.beginPath();
  ctx.moveTo(h * 0.01, hipY);
  ctx.lineTo(stride * h * 0.13, h * 0.76);
  ctx.lineTo(stride * h * 0.17, h * 0.94 - bob);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(h * 0.01, headY, headR, 0, Math.PI * 2);
  ctx.fillStyle = '#1e293b';
  ctx.fill();

  ctx.restore();
}

function drawHardShadowSlice(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  floorFarY: number
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(w * 0.16, floorFarY);
  ctx.lineTo(w * 0.56, floorFarY);
  ctx.lineTo(w * 0.92, h);
  ctx.lineTo(w * 0.38, h);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 248, 220, 0.28)';
  ctx.fill();

  ctx.fillStyle = 'rgba(15, 24, 44, 0.42)';
  ctx.beginPath();
  ctx.moveTo(0, floorFarY * 0.62);
  ctx.lineTo(w * 0.28, floorFarY);
  ctx.lineTo(w * 0.54, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawOccludedPalm(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save();
  ctx.fillStyle = 'rgba(18, 16, 18, 0.26)';
  ctx.fillRect(0, 0, w, h);

  const bokehs: Array<[number, number, number, string]> = [
    [w * 0.88, h * 0.14, w * 0.08, 'rgba(255, 244, 214, 0.22)'],
    [w * 0.78, h * 0.09, w * 0.055, 'rgba(226, 232, 240, 0.18)'],
    [w * 0.93, h * 0.28, w * 0.05, 'rgba(241, 245, 249, 0.16)'],
  ];
  for (const [bx, by, br, col] of bokehs) {
    const g = ctx.createRadialGradient(bx, by, 1, bx, by, br);
    g.addColorStop(0, col);
    g.addColorStop(0.7, col);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }

  const drawBlurredHandShape = (blurPx: number, fillStyle: string, offsetX = 0, offsetY = 0) => {
    ctx.save();
    if ('filter' in ctx) {
      ctx.filter = `blur(${blurPx}px)`;
    }
    ctx.fillStyle = fillStyle;
    ctx.translate(offsetX, offsetY);
    ctx.beginPath();
    ctx.ellipse(w * 0.38, h * 0.66, w * 0.52, h * 0.56, -0.22, 0, Math.PI * 2);
    ctx.fill();

    const fingers: Array<[number, number, number, number, number]> = [
      [w * 0.16, h * 0.18, w * 0.16, h * 0.34, -0.18],
      [w * 0.36, h * 0.13, w * 0.15, h * 0.36, -0.05],
      [w * 0.55, h * 0.18, w * 0.14, h * 0.35, 0.14],
      [w * 0.71, h * 0.34, w * 0.13, h * 0.31, 0.38],
      [w * 0.8, h * 0.62, w * 0.16, h * 0.22, 0.72],
    ];
    for (const [fx, fy, rx, ry, rot] of fingers) {
      ctx.beginPath();
      ctx.ellipse(fx, fy, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  drawBlurredHandShape(26, 'rgba(92, 46, 36, 0.55)', 6, -4);
  drawBlurredHandShape(18, 'rgba(14, 13, 16, 0.92)', 0, 0);
  drawBlurredHandShape(10, 'rgba(9, 9, 12, 0.96)', -12, 16);
  ctx.restore();
}

function drawDimLightVeil(ctx: CanvasRenderingContext2D, w: number, h: number, timeSec: number): void {
  ctx.save();
  ctx.fillStyle = 'rgba(6, 9, 16, 0.76)';
  ctx.fillRect(0, 0, w, h);

  const seed = Math.floor(timeSec * 12);
  ctx.fillStyle = 'rgba(203, 213, 225, 0.06)';
  for (let i = 0; i < 110; i++) {
    const px = ((i * 197 + seed * 53) % 997) / 997;
    const py = ((i * 313 + seed * 89) % 991) / 991;
    ctx.fillRect(px * w, py * h, 1.5, 1.5);
  }
  ctx.restore();
}

function drawOrbKeypoints(ctx: CanvasRenderingContext2D, backWall: Rect): void {
  const { x, y, w, h } = backWall;
  const pts: Pt[] = [
    { x: x + w * 0.12, y: y + h * 0.18 },
    { x: x + w * 0.86, y: y + h * 0.22 },
    { x: x + w * 0.22, y: y + h * 0.52 },
    { x: x + w * 0.78, y: y + h * 0.48 },
    { x: x + w * 0.48, y: y + h * 0.14 },
    { x: x + w * 0.32, y: y + h * 0.78 },
    { x: x + w * 0.68, y: y + h * 0.76 },
  ];
  ctx.save();
  ctx.strokeStyle = 'rgba(48, 209, 88, 0.72)';
  ctx.lineWidth = 1.2;
  for (const pt of pts) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(48, 209, 88, 0.85)';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMinimalRoiFrame(
  ctx: CanvasRenderingContext2D,
  zone: [number, number, number, number],
  w: number,
  h: number,
  accentColor: string,
  spotId: string,
  occupancyRatio: number,
  isDiffMode: boolean,
  locale: Locale,
  editingZone = false
): Rect {
  const rx = zone[0] * w;
  const ry = zone[1] * h;
  const rw = (zone[2] - zone[0]) * w;
  const rh = (zone[3] - zone[1]) * h;
  const radius = 14;

  if (editingZone) {
    return { x: rx, y: ry, w: rw, h: rh };
  }

  ctx.save();
  drawRoundedRectPath(ctx, rx, ry, rw, rh, radius);
  ctx.fillStyle = hexToRgba(accentColor, isDiffMode ? 0.04 : 0.045);
  ctx.fill();
  ctx.strokeStyle = hexToRgba(accentColor, isDiffMode ? 0.52 : 0.62);
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const arm = Math.min(20, rw * 0.1, rh * 0.12);
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';

  // Four Apple Camera focus-style rounded corner accents
  ctx.beginPath();
  ctx.moveTo(rx, ry + radius + arm * 0.6);
  ctx.lineTo(rx, ry + radius);
  ctx.quadraticCurveTo(rx, ry, rx + radius, ry);
  ctx.lineTo(rx + radius + arm * 0.6, ry);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(rx + rw - radius - arm * 0.6, ry);
  ctx.lineTo(rx + rw - radius, ry);
  ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + radius);
  ctx.lineTo(rx + rw, ry + radius + arm * 0.6);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(rx, ry + rh - radius - arm * 0.6);
  ctx.lineTo(rx, ry + rh - radius);
  ctx.quadraticCurveTo(rx, ry + rh, rx + radius, ry + rh);
  ctx.lineTo(rx + radius + arm * 0.6, ry + rh);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(rx + rw - radius - arm * 0.6, ry + rh);
  ctx.lineTo(rx + rw - radius, ry + rh);
  ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw, ry + rh - radius);
  ctx.lineTo(rx + rw, ry + rh - radius - arm * 0.6);
  ctx.stroke();

  const occPct = (occupancyRatio * 100).toFixed(1);
  const label = isDiffMode
    ? locale === 'zh'
      ? `基线差分 · ${spotId} · Δ ${occPct}%`
      : `Baseline Diff · ${spotId} · Δ ${occPct}%`
    : locale === 'zh'
      ? `畅通安全区 · ${spotId}`
      : `Safety Zone · ${spotId}`;
  drawPillTag(
    ctx,
    rx + rw - 10,
    Math.max(10, ry - 11),
    label,
    'rgba(20, 20, 22, 0.78)',
    '#F5F5F7',
    hexToRgba(accentColor, 0.45),
    'right'
  );

  ctx.restore();
  return { x: rx, y: ry, w: rw, h: rh };
}

function drawFormulaBadge(
  ctx: CanvasRenderingContext2D,
  roiRect: Rect,
  topItem: CleanupItem,
  locale: Locale
): void {
  const fCoeff = Number.isInteger(topItem.flammable_coeff)
    ? String(topItem.flammable_coeff)
    : topItem.flammable_coeff.toFixed(1);
  const occ = Math.round(topItem.occupancy_pct);
  const loc = Number.isInteger(topItem.location_coeff)
    ? String(topItem.location_coeff)
    : topItem.location_coeff.toFixed(1);
  const rCoeff = topItem.round_coeff.toFixed(1);
  const score = topItem.hazard_score.toFixed(1);
  const text =
    locale === 'zh'
      ? `隐患分 ${fCoeff}×${occ}%×${loc}×${rCoeff}÷10 = ${score}`
      : `Score ${fCoeff}×${occ}%×${loc}×${rCoeff}÷10 = ${score}`;

  const accent =
    topItem.category === 'flammable'
      ? APPLE_COLORS.red
      : topItem.category === 'non_flammable'
        ? APPLE_COLORS.teal
        : APPLE_COLORS.orange;

  drawPillTag(
    ctx,
    roiRect.x + roiRect.w - 10,
    roiRect.y + roiRect.h - 30,
    text,
    'rgba(20, 20, 22, 0.84)',
    '#F5F5F7',
    hexToRgba(accent, 0.6),
    'right'
  );
}

function drawDiffHeatmapOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  zone: [number, number, number, number],
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  timeSec: number,
  locale: Locale,
  editingZone: boolean
): void {
  const accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);

  ctx.save();
  ctx.fillStyle = 'rgba(10, 12, 18, 0.72)';
  ctx.fillRect(0, 0, w, h);

  const roiRect = drawMinimalRoiFrame(
    ctx,
    zone,
    w,
    h,
    accent,
    data.active_spot_id,
    data.occupancy_ratio,
    true,
    locale,
    editingZone
  );

  ctx.save();
  drawRoundedRectPath(ctx, roiRect.x, roiRect.y, roiRect.w, roiRect.h, 14);
  ctx.clip();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
  const step = 22;
  for (let gx = roiRect.x + step * 0.5; gx < roiRect.x + roiRect.w; gx += step) {
    for (let gy = roiRect.y + step * 0.5; gy < roiRect.y + roiRect.h; gy += step) {
      ctx.fillRect(gx, gy, 1.3, 1.3);
    }
  }

  if (data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT') {
    ctx.fillStyle = 'rgba(94, 92, 230, 0.16)';
    ctx.fillRect(roiRect.x, roiRect.y, roiRect.w, roiRect.h);
    drawPillTag(
      ctx,
      roiRect.x + roiRect.w * 0.5,
      roiRect.y + roiRect.h * 0.5 - 11,
      locale === 'zh' ? '不认识这个地方 · 差分暂停' : 'Unknown Spot · Diff Suspended',
      'rgba(94, 92, 230, 0.90)',
      '#FFFFFF',
      'rgba(255, 255, 255, 0.22)',
      'center'
    );
  } else if (
    data.sim_scenario === 'occluded' ||
    data.sim_scenario === 'dim_light' ||
    data.state === 'UNREADABLE' ||
    data.state === 'MISALIGNED' ||
    data.v3_state === 'UNREADABLE' ||
    data.v3_state === 'MISALIGNED'
  ) {
    ctx.fillStyle = 'rgba(94, 92, 230, 0.14)';
    ctx.fillRect(roiRect.x, roiRect.y, roiRect.w, roiRect.h);
    drawPillTag(
      ctx,
      roiRect.x + roiRect.w * 0.5,
      roiRect.y + roiRect.h * 0.5 - 11,
      locale === 'zh' ? '画质门禁触发 · 差分暂停' : 'Quality Gate · Diff Suspended',
      'rgba(94, 92, 230, 0.90)',
      '#FFFFFF',
      'rgba(255, 255, 255, 0.22)',
      'center'
    );
  } else if (data.sim_scenario === 'hard_shadow') {
    drawPillTag(
      ctx,
      roiRect.x + roiRect.w * 0.5,
      roiRect.y + roiRect.h * 0.5 - 11,
      locale === 'zh' ? '阴影已过滤 · 低于告警阈值' : 'Shadow Filtered · Below Threshold',
      'rgba(20, 20, 22, 0.84)',
      '#30D158',
      'rgba(48, 209, 88, 0.45)',
      'center'
    );
  } else {
    const breathe = 0.92 + 0.08 * Math.sin(timeSec * 3.0);
    for (const obs of obstacles) {
      const { x, y, w: ow, h: oh } = obs.rect;
      const cx = x + ow * 0.5;
      const cy = y + oh * 0.55;

      if (obs.kind === 'person') {
        drawRoundedRectPath(ctx, x + 4, y + 4, ow - 8, oh - 8, 12);
        ctx.fillStyle = 'rgba(10, 132, 255, 0.20)';
        ctx.fill();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = 'rgba(10, 132, 255, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }

      const outerR = Math.max(ow, oh) * 0.72;
      const outerGlow = ctx.createRadialGradient(cx, cy, outerR * 0.08, cx, cy, outerR);
      if (obs.kind === 'metal_chair') {
        outerGlow.addColorStop(0, `rgba(50, 173, 230, ${0.65 * breathe})`);
        outerGlow.addColorStop(0.55, `rgba(10, 132, 255, ${0.35 * breathe})`);
        outerGlow.addColorStop(1, 'rgba(10, 132, 255, 0)');
      } else {
        outerGlow.addColorStop(0, `rgba(255, 59, 48, ${0.78 * breathe})`);
        outerGlow.addColorStop(0.42, `rgba(255, 149, 0, ${0.56 * breathe})`);
        outerGlow.addColorStop(1, 'rgba(255, 149, 0, 0)');
      }
      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.ellipse(cx, cy, ow * 0.66, oh * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();

      drawRoundedRectPath(ctx, x + ow * 0.06, y + oh * 0.14, ow * 0.88, oh * 0.76, 10);
      ctx.fillStyle =
        obs.kind === 'metal_chair' ? 'rgba(50, 173, 230, 0.58)' : 'rgba(255, 95, 40, 0.72)';
      ctx.fill();
      ctx.strokeStyle =
        obs.kind === 'metal_chair' ? 'rgba(186, 230, 253, 0.9)' : 'rgba(255, 240, 180, 0.92)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  ctx.restore();

  if (!editingZone && roiRect.w >= 290) {
    const legW = 94;
    const legH = 22;
    const legX = roiRect.x + 10;
    const legY = Math.max(10, roiRect.y - 11);
    drawRoundedRectPath(ctx, legX, legY, legW, legH, 11);
    ctx.fillStyle = 'rgba(20, 20, 22, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const barGrad = ctx.createLinearGradient(legX + 10, 0, legX + legW - 10, 0);
    barGrad.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
    barGrad.addColorStop(0.5, '#FF9F0A');
    barGrad.addColorStop(1, '#FF453A');
    drawRoundedRectPath(ctx, legX + 10, legY + 8, legW - 20, 6, 3);
    ctx.fillStyle = barGrad;
    ctx.fill();
  }

  if (!editingZone && topItem && roiRect.w >= 260) {
    drawFormulaBadge(ctx, roiRect, topItem, locale);
  }

  ctx.restore();
}

function classifyDetCategory(
  det: DetectionBox
): 'flammable' | 'non_flammable' | 'unknown' | 'no_helmet' | 'helmet_ok' | 'person' {
  const upper = det.label.toUpperCase();
  if (upper.includes('NO HELMET') || upper.includes('NO_HELMET') || upper === 'HEAD') {
    return 'no_helmet';
  }
  if (upper.includes('HELMET')) return 'helmet_ok';
  if (det.category === 'flammable' || det.category === 'ebike') return 'flammable';
  if (det.category === 'non_flammable' || det.category === 'bicycle') return 'non_flammable';
  if (det.category === 'person') return 'person';
  return 'unknown';
}

function formatDetectionPill(det: DetectionBox, locale: Locale): string {
  const kind = classifyDetCategory(det);
  const confPct = Math.round(det.confidence * 100);
  const scoreStr =
    typeof det.hazard_score === 'number'
      ? locale === 'zh'
        ? ` · ${det.hazard_score.toFixed(1)}分`
        : ` · ${det.hazard_score.toFixed(1)}`
      : '';

  if (kind === 'flammable') {
    return locale === 'zh'
      ? `0 易燃物 ${confPct}%${scoreStr}`
      : `0 Flammable ${confPct}%${scoreStr}`;
  }
  if (kind === 'non_flammable') {
    return locale === 'zh'
      ? `1 不易燃物 ${confPct}%${scoreStr}`
      : `1 Non-Flammable ${confPct}%${scoreStr}`;
  }
  if (kind === 'no_helmet') {
    return locale === 'zh' ? `未戴头盔 ${confPct}%` : `No Helmet ${confPct}%`;
  }
  if (kind === 'helmet_ok') {
    return locale === 'zh' ? `已戴头盔 ${confPct}%` : `Helmet Detected ${confPct}%`;
  }
  if (kind === 'person') {
    return locale === 'zh' ? `行人 ${confPct}%` : `Person ${confPct}%`;
  }
  return locale === 'zh' ? `认不出 · 需人看${scoreStr}` : `Unknown · Review${scoreStr}`;
}

function drawHudOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  zone: [number, number, number, number],
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  backWall: Rect,
  arucoRect: Rect | null,
  arucoId: number,
  locale: Locale,
  editingZone: boolean
): void {
  const accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);

  // 1. Visual spot-recognition feedback on wall (ArUco box or ORB keypoints)
  const matchMethod = data.spot_match?.method;
  if (matchMethod === 'aruco' && arucoRect && data.spot_match?.recognized_spot_id) {
    drawPillTag(
      ctx,
      arucoRect.x,
      Math.max(8, arucoRect.y - 24),
      `ArUco #${arucoId}`,
      'rgba(20, 20, 22, 0.80)',
      '#30D158',
      'rgba(48, 209, 88, 0.55)'
    );
  } else if (matchMethod === 'orb' && data.spot_match?.recognized_spot_id) {
    drawOrbKeypoints(ctx, backWall);
  }

  // 2. Minimal Apple rounded-rect ROI frame
  const roiRect = drawMinimalRoiFrame(
    ctx,
    zone,
    w,
    h,
    accent,
    data.active_spot_id,
    data.occupancy_ratio,
    false,
    locale,
    editingZone
  );

  // Unknown Spot abstention pill
  if (data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT') {
    drawPillTag(
      ctx,
      roiRect.x + roiRect.w * 0.5,
      roiRect.y + roiRect.h * 0.5 - 11,
      locale === 'zh' ? '未匹配 A/B/C 点位 · 拒绝误报' : 'Unmatched A/B/C · Abstaining',
      'rgba(94, 92, 230, 0.92)',
      '#FFFFFF',
      'rgba(255, 255, 255, 0.22)',
      'center'
    );
    return;
  }

  // 3. Subtle optical center crosshair in PID Track mode
  if (data.mode === 'track') {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const deadR = Math.min(w, h) * 0.065;

    ctx.save();
    ctx.strokeStyle = 'rgba(10, 132, 255, 0.62)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, deadR, 0, Math.PI * 2);
    ctx.stroke();

    const gap = 8;
    const len = 18;
    ctx.beginPath();
    ctx.moveTo(cx - gap - len, cy);
    ctx.lineTo(cx - gap, cy);
    ctx.moveTo(cx + gap, cy);
    ctx.lineTo(cx + gap + len, cy);
    ctx.moveTo(cx, cy - gap - len);
    ctx.lineTo(cx, cy - gap);
    ctx.moveTo(cx, cy + gap);
    ctx.lineTo(cx, cy + gap + len);
    ctx.stroke();
    ctx.restore();
  }

  // 4. Crisp 2-class YOLO bounding boxes with rounded pill labels
  for (const det of data.detections) {
    const [x1, y1, x2, y2] = det.bbox;
    const bx = x1 * w;
    const by = y1 * h;
    const bw = Math.max(24, (x2 - x1) * w);
    const bh = Math.max(24, (y2 - y1) * h);

    const kind = classifyDetCategory(det);
    const boxColor =
      kind === 'flammable' || kind === 'no_helmet'
        ? APPLE_COLORS.red
        : kind === 'non_flammable'
          ? APPLE_COLORS.teal
          : kind === 'helmet_ok'
            ? APPLE_COLORS.green
            : kind === 'person'
              ? APPLE_COLORS.blue
              : APPLE_COLORS.orange;

    ctx.save();
    drawRoundedRectPath(ctx, bx, by, bw, bh, 10);
    ctx.fillStyle = hexToRgba(boxColor, kind === 'flammable' ? 0.11 : 0.07);
    ctx.fill();

    if (kind === 'unknown' || kind === 'person') {
      ctx.setLineDash([6, 4]);
    }
    ctx.strokeStyle = boxColor;
    ctx.lineWidth = kind === 'flammable' || kind === 'no_helmet' ? 2.2 : 1.75;
    ctx.stroke();
    ctx.setLineDash([]);

    const pillText = formatDetectionPill(det, locale);
    const pillY = by > 30 ? by - 26 : by + 6;
    drawPillTag(
      ctx,
      bx,
      pillY,
      pillText,
      kind === 'flammable' || kind === 'no_helmet'
        ? 'rgba(255, 59, 48, 0.94)'
        : 'rgba(20, 20, 22, 0.86)',
      '#FFFFFF',
      kind === 'flammable' || kind === 'no_helmet'
        ? 'rgba(255, 255, 255, 0.22)'
        : hexToRgba(boxColor, 0.72)
    );
    ctx.restore();
  }

  // 5. Open-set baseline contour callout when `unknown_item` has zero YOLO boxes
  if (
    (data.sim_scenario === 'unknown_item' || data.v3_state === 'UNKNOWN_OBJ') &&
    data.detections.length === 0
  ) {
    const unk = obstacles.find((o) => o.kind === 'unknown_item');
    if (unk) {
      const { x, y, w: bw, h: bh } = unk.rect;
      ctx.save();
      drawRoundedRectPath(ctx, x, y, bw, bh, 10);
      ctx.fillStyle = 'rgba(255, 159, 10, 0.10)';
      ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = APPLE_COLORS.orange;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
      drawPillTag(
        ctx,
        x,
        Math.max(10, y - 26),
        locale === 'zh' ? '认不出 · 需人看 (基线差分 >5%)' : 'Unknown · Needs Review (Diff >5%)',
        'rgba(255, 149, 0, 0.94)',
        '#FFFFFF'
      );
      ctx.restore();
    }
  }

  // 6. Live Hazard Score Formula Pill perched inside bottom-right of ROI
  if (!editingZone && topItem && roiRect.w >= 260) {
    drawFormulaBadge(ctx, roiRect, topItem, locale);
  }
}

export function CorridorCanvas({
  data,
  overlay,
  captureFlash = 0,
  zoneOverride = null,
  editingZone = false,
}: CorridorCanvasProps) {
  const { locale, t } = useLocale();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const latestRef = useRef({
    data,
    overlay,
    locale,
    zoneOverride,
    editingZone,
    captureFlash,
    flashStartMs: 0,
    prevFlashCount: captureFlash,
  });

  latestRef.current.data = data;
  latestRef.current.overlay = overlay;
  latestRef.current.locale = locale;
  latestRef.current.zoneOverride = zoneOverride;
  latestRef.current.editingZone = editingZone;
  if (captureFlash !== latestRef.current.prevFlashCount) {
    latestRef.current.prevFlashCount = captureFlash;
    latestRef.current.flashStartMs = performance.now();
  }

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let logicalW = container.clientWidth || 800;
    let logicalH = container.clientHeight || 600;
    let dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const resize = () => {
      logicalW = Math.max(320, container.clientWidth);
      logicalH = Math.max(200, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(logicalW * dpr);
      canvas.height = Math.round(logicalH * dpr);
      canvas.style.width = `${logicalW}px`;
      canvas.style.height = `${logicalH}px`;
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let smoothYaw = latestRef.current.data.gimbal.yaw;
    let smoothPitch = latestRef.current.data.gimbal.pitch;
    let smoothDim = latestRef.current.data.sim_scenario === 'dim_light' ? 1 : 0;
    let smoothPersonX = 0.5;
    let prevPersonX = 0.5;
    let rafId = 0;

    const renderFrame = (nowMs: number) => {
      const {
        data: state,
        overlay: mode,
        locale: curLocale,
        zoneOverride: curZoneOverride,
        editingZone: curEditingZone,
        flashStartMs,
      } = latestRef.current;
      const timeSec = nowMs * 0.001;

      const activePreset =
        state.presets.find((p) => p.id === state.active_spot_id) ?? state.presets[0];
      const zone: [number, number, number, number] =
        curZoneOverride ?? activePreset?.zone ?? [0.18, 0.38, 0.82, 0.94];
      const topItem = getActiveTopItem(state);

      smoothYaw = lerp(smoothYaw, state.gimbal.yaw, 0.14);
      smoothPitch = lerp(smoothPitch, state.gimbal.pitch, 0.14);
      const targetDim = state.sim_scenario === 'dim_light' ? 1 : 0;
      smoothDim = lerp(smoothDim, targetDim, 0.12);

      const presetYaw = activePreset?.yaw ?? 2048;
      const presetPitch = activePreset?.pitch ?? 2048;
      const relYaw = clamp((smoothYaw - presetYaw) / 420, -0.85, 0.85);
      const relPitch = clamp((smoothPitch - presetPitch) / 360, -0.75, 0.75);
      const globalYawBias = clamp((smoothYaw - 2048) / 1800, -0.35, 0.35);

      const w = logicalW;
      const h = logicalH;

      const vibX = state.gimbal.moving ? Math.sin(timeSec * 36) * 0.7 : 0;
      const vibY = state.gimbal.moving ? Math.cos(timeSec * 42) * 0.5 : 0;

      const scenario: SimScenario = state.sim_scenario;
      const unknownShift = scenario === 'unknown_spot' ? w * 0.08 : 0;
      const vpX = w * (0.5 + relYaw * 0.14 + globalYawBias * 0.05) + vibX + unknownShift;
      const vpY = h * (0.37 + relPitch * 0.11) + vibY;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // 1. Architectural corridor shell + A/B/C landmark + ArUco 0/1/2
      const presetKind = resolvePresetKind(state.active_spot_id, scenario);
      const arucoId = resolveArucoId(state.active_spot_id, activePreset?.aruco_id);
      const arucoHighlighted =
        mode === 'hud' &&
        state.spot_match?.method === 'aruco' &&
        Boolean(state.spot_match.recognized_spot_id);

      const { backWall, floorFarY, arucoRect } = drawCorridorArchitecture(
        ctx,
        w,
        h,
        vpX,
        vpY,
        presetKind,
        arucoId,
        arucoHighlighted,
        smoothDim,
        timeSec,
        curLocale
      );

      // 2. Render Guide 6 scenario props (+ legacy aliases)
      const obstacles: DrawnObstacle[] = [];
      const parallaxShiftX = relYaw * w * 0.04;

      if (scenario === 'hard_shadow') {
        drawHardShadowSlice(ctx, w, h, floorFarY);
      }

      if (scenario === 'cardboard_boxes' || scenario === 'box' || scenario === 'ebike') {
        const fallback: Rect = {
          x: w * 0.34 + parallaxShiftX,
          y: h * 0.5,
          w: w * 0.31,
          h: h * 0.36,
        };
        const rect = resolveAnchorRect(
          state.detections,
          (d) => d.category === 'flammable' || d.category === 'ebike',
          w,
          h,
          fallback
        );
        drawCardboardBoxes(ctx, rect);
        obstacles.push({ rect, kind: 'cardboard_boxes' });
      } else if (scenario === 'metal_chair' || scenario === 'bicycle') {
        const fallback: Rect = {
          x: w * 0.35 + parallaxShiftX,
          y: h * 0.49,
          w: w * 0.3,
          h: h * 0.37,
        };
        const rect = resolveAnchorRect(
          state.detections,
          (d) => d.category === 'non_flammable' || d.category === 'bicycle',
          w,
          h,
          fallback
        );
        drawMetalFoldingChair(ctx, rect);
        obstacles.push({ rect, kind: 'metal_chair' });
      } else if (scenario === 'mixed_compare') {
        // Guide 6 side-by-side same-size comparison: Cardboard Boxes (left) vs Metal Chair (right)
        const leftFallback: Rect = {
          x: w * 0.21 + parallaxShiftX,
          y: h * 0.51,
          w: w * 0.26,
          h: h * 0.34,
        };
        const rightFallback: Rect = {
          x: w * 0.53 + parallaxShiftX,
          y: h * 0.51,
          w: w * 0.26,
          h: h * 0.34,
        };
        const boxRect = resolveAnchorRect(
          state.detections,
          (d) => d.category === 'flammable',
          w,
          h,
          leftFallback
        );
        const chairRect = resolveAnchorRect(
          state.detections,
          (d) => d.category === 'non_flammable',
          w,
          h,
          rightFallback
        );
        drawCardboardBoxes(ctx, boxRect);
        drawMetalFoldingChair(ctx, chairRect);
        obstacles.push({ rect: boxRect, kind: 'cardboard_boxes' });
        obstacles.push({ rect: chairRect, kind: 'metal_chair' });
      } else if (scenario === 'unknown_item') {
        const unkRect: Rect = {
          x: w * 0.34 + parallaxShiftX,
          y: h * 0.5,
          w: w * 0.31,
          h: h * 0.36,
        };
        drawUnknownItem(ctx, unkRect);
        obstacles.push({ rect: unkRect, kind: 'unknown_item' });
      } else if (scenario === 'person') {
        const personDet = state.detections.find((d) => d.category === 'person');
        let targetNormX = 0.5 + Math.sin(timeSec * 0.85) * 0.21;
        let personH = h * 0.46;
        let personW = h * 0.22;
        let personTop = h * 0.42;

        if (personDet) {
          const [px1, py1, px2, py2] = personDet.bbox;
          targetNormX = (px1 + px2) * 0.5;
          personW = Math.max(h * 0.16, (px2 - px1) * w);
          personH = Math.max(h * 0.32, (py2 - py1) * h);
          personTop = py1 * h;
        }

        prevPersonX = smoothPersonX;
        smoothPersonX = lerp(smoothPersonX, targetNormX, 0.12);
        const facingRight =
          Math.abs(smoothPersonX - prevPersonX) > 0.0002
            ? smoothPersonX >= prevPersonX
            : Math.cos(timeSec * 0.85) >= 0;

        const rect: Rect = {
          x: smoothPersonX * w - personW * 0.5,
          y: personTop,
          w: personW,
          h: personH,
        };
        drawWalkingPerson(ctx, rect, timeSec, facingRight);
        obstacles.push({ rect, kind: 'person' });
      }

      // 3. Environmental degradation layers
      if (smoothDim > 0.02) {
        ctx.save();
        ctx.globalAlpha = smoothDim;
        drawDimLightVeil(ctx, w, h, timeSec);
        ctx.restore();
      }
      if (scenario === 'occluded') {
        drawOccludedPalm(ctx, w, h);
      }

      // Natural subtle lens vignette
      const vig = ctx.createRadialGradient(
        w * 0.5,
        h * 0.5,
        Math.min(w, h) * 0.36,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.74
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);

      // 4. Overlay layer ('diff' heatmap | 'hud' minimal precision frame | 'raw' clean)
      if (mode === 'diff') {
        drawDiffHeatmapOverlay(
          ctx,
          w,
          h,
          zone,
          state,
          obstacles,
          topItem,
          timeSec,
          curLocale,
          curEditingZone
        );
      } else if (mode === 'hud') {
        drawHudOverlay(
          ctx,
          w,
          h,
          zone,
          state,
          obstacles,
          topItem,
          backWall,
          arucoRect,
          arucoId,
          curLocale,
          curEditingZone
        );
      }

      // 5. Crisp Apple camera shutter flash on Capture Baseline
      if (flashStartMs > 0) {
        const elapsed = nowMs - flashStartMs;
        const duration = 340;
        if (elapsed >= 0 && elapsed < duration) {
          const progress = elapsed / duration;
          const alpha = (1 - progress) * (1 - progress) * 0.45;
          ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
          ctx.fillRect(0, 0, w, h);
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#141416]">
      <canvas
        ref={canvasRef}
        aria-label={t('楼道易燃物巡检实时预览画布', 'Corridor flammable patrol live preview canvas')}
        className="block h-full w-full"
      />
    </div>
  );
}

export default CorridorCanvas;
