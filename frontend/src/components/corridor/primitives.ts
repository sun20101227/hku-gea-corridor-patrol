import { formatHazardScore } from '../../i18n';
import { DEFAULT_ZONE } from '../../lib/constants';
import { clamp } from '../../lib/math';
import type {
  CleanupItem,
  DetectionState,
  PatrolStateV3,
  PriorityLevel,
  SentinelState,
  SimScenario,
} from '../../types/sentinel';

export { clamp, DEFAULT_ZONE, formatHazardScore };

export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }
export type PresetArchKind = 'stairwell' | 'fire_exit' | 'corridor_end' | 'unknown_spot';
export interface DrawnObstacle {
  rect: Rect;
  kind: 'cardboard_boxes' | 'metal_chair' | 'unknown_item' | 'person';
}

export const SEMANTIC_COLORS = {
  flammable: '#FF453A',
  nonFlammable: '#32ADE6',
  unknown: '#FF9F0A',
  abstention: '#5E5CE6',
  clear: '#30D158',
  brand: '#0A84FF',
} as const;

export const FONT_UI =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif';
export const FONT_MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

// Exact OpenCV DICT_4X4_50 inner 4x4 binary matrices for IDs 0, 1, 2 (1 = white, 0 = black)
const ARUCO_4X4: Record<number, readonly (readonly number[])[]> = {
  0: [[1, 0, 1, 1], [0, 1, 0, 1], [0, 0, 1, 1], [0, 0, 1, 0]],
  1: [[0, 0, 0, 0], [1, 1, 1, 1], [1, 0, 0, 1], [1, 0, 1, 0]],
  2: [[0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 0], [1, 1, 0, 1]],
};

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.charCodeAt(0) === 35 ? hex.slice(1) : hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function rectsOverlap(a: Rect, b: Rect, pad = 4): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

export function intersectionArea(a: Rect, b: Rect, pad = 2): number {
  const ox = Math.min(a.x + a.w + pad, b.x + b.w + pad) - Math.max(a.x - pad, b.x - pad);
  const oy = Math.min(a.y + a.h + pad, b.y + b.h + pad) - Math.max(a.y - pad, b.y - pad);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

export function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly Pt[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, Math.max(0, w * 0.5), Math.max(0, h * 0.5));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function fillQuad(
  ctx: CanvasRenderingContext2D,
  pts: readonly [Pt, Pt, Pt, Pt],
  fill: string | CanvasGradient,
  stroke?: string,
  lineWidth = 1
): void {
  tracePoly(ctx, pts);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

export function makeGrad(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stops: ReadonlyArray<readonly [number, string]>
): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [offset, color] of stops) g.addColorStop(offset, color);
  return g;
}

export interface PillTagOptions {
  textColor?: string;
  borderColor?: string;
  align?: 'left' | 'center' | 'right';
  minX?: number;
  maxX?: number;
  mono?: boolean;
  radius?: number;
}

const PILL_PAD_X = 8;
const PILL_HEIGHT = 21;

function resolveTagFont(mono: boolean): string {
  return `600 11px ${mono ? FONT_MONO : FONT_UI}`;
}

/** Measure single-font tag dimensions prior to 2-pass collision placement. */
export function measurePillTag(
  ctx: CanvasRenderingContext2D,
  text: string,
  mono = false
): { w: number; h: number } {
  ctx.save();
  ctx.font = resolveTagFont(mono);
  const w = Math.ceil(ctx.measureText(text).width + PILL_PAD_X * 2);
  ctx.restore();
  return { w, h: PILL_HEIGHT };
}

/** Integer-snapped, edge-clamped single-font tag (zero mixed-font baseline wobble). */
export function drawPillTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  opts: PillTagOptions = {}
): Rect {
  const {
    textColor = '#FFFFFF',
    borderColor,
    align = 'left',
    minX = 10,
    maxX,
    mono = false,
    radius = 6,
  } = opts;
  const font = resolveTagFont(mono);

  ctx.save();
  ctx.font = font;
  const pillW = Math.ceil(ctx.measureText(text).width + PILL_PAD_X * 2);
  let rawX = align === 'center' ? x - pillW * 0.5 : align === 'right' ? x - pillW : x;
  if (typeof maxX === 'number') rawX = clamp(rawX, minX, Math.max(minX, maxX - pillW));
  const ix = Math.round(rawX);
  const iy = Math.round(y);

  roundedRectPath(ctx, ix, iy, pillW, PILL_HEIGHT, radius);
  ctx.fillStyle = bgColor;
  ctx.fill();
  if (borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // Subtle top specular meniscus hairline
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(ix + Math.min(radius, 6), iy + 0.5, Math.max(0, pillW - Math.min(radius, 6) * 2), 0.75);

  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, ix + PILL_PAD_X, iy + PILL_HEIGHT * 0.5 + 0.5);
  ctx.restore();
  return { x: ix, y: iy, w: pillW, h: PILL_HEIGHT };
}

export function drawArucoPlaque(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  arucoId: number,
  highlighted: boolean,
  isDark = false
): Rect {
  const pattern = ARUCO_4X4[arucoId] ?? ARUCO_4X4[0];
  const cell = Math.max(3, Math.floor(size / 6));
  const grid = cell * 6;
  const pad = Math.max(3, Math.round(grid * 0.15));
  const outer = grid + pad * 2;
  const px = Math.round(x);
  const py = Math.round(y);

  ctx.save();
  // Subtle recessed wall AO behind printed plaque
  roundedRectPath(ctx, px + 1, py + 1.5, outer, outer, 3);
  ctx.fillStyle = isDark ? 'rgba(4, 6, 12, 0.44)' : 'rgba(15, 23, 42, 0.2)';
  ctx.fill();

  roundedRectPath(ctx, px, py, outer, outer, 3);
  ctx.fillStyle = isDark ? '#dce2ec' : '#f4f6f9';
  ctx.fill();
  ctx.strokeStyle = highlighted
    ? SEMANTIC_COLORS.clear
    : isDark
      ? 'rgba(255, 255, 255, 0.18)'
      : 'rgba(15, 23, 42, 0.28)';
  ctx.lineWidth = highlighted ? 2 : 1;
  ctx.stroke();

  const gx = px + pad;
  const gy = py + pad;
  ctx.fillStyle = '#09090b';
  ctx.fillRect(gx, gy, grid, grid);
  ctx.fillStyle = isDark ? '#e8edf5' : '#ffffff';
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (pattern[r][c] === 1) ctx.fillRect(gx + (c + 1) * cell, gy + (r + 1) * cell, cell, cell);
    }
  }
  ctx.restore();
  return { x: px, y: py, w: outer, h: outer };
}

/** Muted brushed anodized architectural wall plaque with subtle wall AO & specular edge. */
export function drawWallSign(
  ctx: CanvasRenderingContext2D,
  cx: number,
  y: number,
  w: number,
  h: number,
  label: string,
  bgTop: string,
  bgBottom: string,
  textColor: string,
  opts: { borderColor?: string; haloColor?: string; radius?: number; isDark?: boolean } = {}
): Rect {
  const ix = Math.round(cx - w * 0.5);
  const iy = Math.round(y);
  const iw = Math.round(w);
  const ih = Math.round(h);
  const r = opts.radius ?? 3;
  const isDark = Boolean(opts.isDark);

  ctx.save();
  if (opts.haloColor) {
    const rad = iw * (isDark ? 1.15 : 0.95);
    const halo = ctx.createRadialGradient(cx, iy + ih * 0.5, ih * 0.25, cx, iy + ih * 0.5, rad);
    halo.addColorStop(0, hexToRgba(opts.haloColor, isDark ? 0.24 : 0.16));
    halo.addColorStop(0.55, hexToRgba(opts.haloColor, isDark ? 0.08 : 0.04));
    halo.addColorStop(1, hexToRgba(opts.haloColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, iy + ih * 0.5, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft wall-contact AO beneath plaque
  roundedRectPath(ctx, ix - 0.5, iy + 2, iw + 1, ih + 1, r + 1);
  ctx.fillStyle = isDark ? 'rgba(4, 6, 12, 0.48)' : 'rgba(15, 23, 42, 0.26)';
  ctx.fill();

  // Brushed anodized body gradient
  roundedRectPath(ctx, ix, iy, iw, ih, r);
  ctx.fillStyle = makeGrad(ctx, ix, iy, ix, iy + ih, [
    [0, bgTop],
    [0.52, bgBottom],
    [1, bgBottom],
  ]);
  ctx.fill();

  // Subtle horizontal brushed-anodized sheen strip + top rim highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(ix + 1, iy + 1, Math.max(0, iw - 2), Math.max(1, ih * 0.36));
  ctx.strokeStyle = opts.borderColor ?? 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Tiny anodized mounting pins on wide plaques
  if (iw >= 54) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    for (const px of [ix + 4.5, ix + iw - 4.5]) {
      ctx.beginPath();
      ctx.arc(px, iy + ih * 0.5, 1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.fillStyle = textColor;
  ctx.font = `600 ${Math.max(8, Math.round(ih * 0.52))}px ${FONT_UI}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, iy + ih * 0.52, Math.max(16, iw - 12));
  ctx.restore();
  return { x: ix, y: iy, w: iw, h: ih };
}

export const isLiveClear = (data: SentinelState) =>
  data.v3_state === 'CLEAR' || (!data.v3_state && data.state === 'CLEAR');

export function getActiveTopItem(data: SentinelState): CleanupItem | null {
  if (isLiveClear(data)) return null;
  let best: CleanupItem | null = null;
  for (const item of data.cleanup_queue ?? []) {
    if (
      item.spot_id === data.active_spot_id &&
      item.review_status !== 'mark_cleared' &&
      item.review_status !== 'mark_wrong' &&
      item.review_status !== 'new_facility' &&
      (!best || item.hazard_score > best.hazard_score)
    ) {
      best = item;
    }
  }
  return best;
}

export function getSemanticColor(
  state: DetectionState,
  priority: PriorityLevel,
  v3State?: PatrolStateV3,
  topItem?: CleanupItem | null
): string {
  if (v3State === 'CLEAR') return SEMANTIC_COLORS.clear;
  if (v3State === 'UNKNOWN_SPOT' || v3State === 'UNREADABLE' || v3State === 'MISALIGNED') {
    return SEMANTIC_COLORS.abstention;
  }
  if (v3State === 'UNKNOWN_OBJ') return SEMANTIC_COLORS.unknown;
  if (v3State === 'NO_REF') return SEMANTIC_COLORS.brand;
  if (v3State === 'DETECTED' && topItem) {
    if (topItem.category === 'flammable' || topItem.flags.includes('exit_obstruction')) {
      return SEMANTIC_COLORS.flammable;
    }
    return topItem.category === 'non_flammable'
      ? SEMANTIC_COLORS.nonFlammable
      : SEMANTIC_COLORS.unknown;
  }
  if (priority === 'P1_FLAMMABLE') return SEMANTIC_COLORS.flammable;
  if (state === 'CLEAR') return SEMANTIC_COLORS.clear;
  if (state === 'CHECKING' || state === 'BLOCKED') return SEMANTIC_COLORS.unknown;
  return state === 'UNREADABLE' || state === 'MISALIGNED'
    ? SEMANTIC_COLORS.abstention
    : SEMANTIC_COLORS.brand;
}

export function resolvePresetKind(spotId: string, scenario: SimScenario): PresetArchKind {
  if (scenario === 'unknown_spot') return 'unknown_spot';
  const id = spotId.toUpperCase();
  if (id === 'A' || id.endsWith('-A') || id.includes('STAIR')) return 'stairwell';
  if (id === 'B' || id.endsWith('-B') || id.includes('EXIT') || id.includes('FIRE')) return 'fire_exit';
  return 'corridor_end';
}

export function resolveArucoId(spotId: string, presetArucoId?: number): number {
  if (typeof presetArucoId === 'number' && presetArucoId in ARUCO_4X4) return presetArucoId;
  const id = spotId.toUpperCase();
  return id === 'A' || id.endsWith('-A') ? 0 : id === 'B' || id.endsWith('-B') ? 1 : 2;
}
