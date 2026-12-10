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
const NUM_RUN_RE = /([0-9]+(?:[.,][0-9]+)?%?)/g;

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.charCodeAt(0) === 35 ? hex.slice(1) : hex, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly Pt[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

export function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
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
}

export function drawPillTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  opts: PillTagOptions = {}
): Rect {
  const { textColor = '#FFFFFF', borderColor, align = 'left', minX = 8, maxX, mono = false } = opts;
  const uiFont = `600 11px ${FONT_UI}`, monoFont = `600 11px ${FONT_MONO}`;
  const parts = mono ? [text] : text.split(NUM_RUN_RE).filter(Boolean);
  const fontFor = (s: string) => (mono || (s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57) ? monoFont : uiFont);

  ctx.save();
  let textW = 0;
  for (const seg of parts) {
    ctx.font = fontFor(seg);
    textW += ctx.measureText(seg).width;
  }

  const padX = 9, pillH = 22, pillW = Math.ceil(textW + padX * 2);
  let rawX = align === 'center' ? x - pillW * 0.5 : align === 'right' ? x - pillW : x;
  if (typeof maxX === 'number') rawX = clamp(rawX, minX, Math.max(minX, maxX - pillW));
  const ix = Math.round(rawX), iy = Math.round(y);

  roundedRectPath(ctx, ix, iy, pillW, pillH, pillH * 0.5);
  ctx.fillStyle = bgColor;
  ctx.fill();
  if (borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let cx = ix + padX;
  for (const seg of parts) {
    ctx.font = fontFor(seg);
    ctx.fillText(seg, cx, iy + pillH * 0.5 + 0.5);
    cx += ctx.measureText(seg).width;
  }
  ctx.restore();
  return { x: ix, y: iy, w: pillW, h: pillH };
}

export function drawArucoPlaque(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  arucoId: number,
  highlighted: boolean
): Rect {
  const pattern = ARUCO_4X4[arucoId] ?? ARUCO_4X4[0];
  const cell = Math.max(3, Math.floor(size / 6));
  const grid = cell * 6, pad = Math.max(3, Math.round(grid * 0.15)), outer = grid + pad * 2;
  const px = Math.round(x), py = Math.round(y);

  ctx.save();
  roundedRectPath(ctx, px, py, outer, outer, 3);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = highlighted ? SEMANTIC_COLORS.clear : 'rgba(15, 23, 42, 0.28)';
  ctx.lineWidth = highlighted ? 2 : 1;
  ctx.stroke();

  const gx = px + pad, gy = py + pad;
  ctx.fillStyle = '#09090b';
  ctx.fillRect(gx, gy, grid, grid);
  ctx.fillStyle = '#ffffff';
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (pattern[r][c] === 1) ctx.fillRect(gx + (c + 1) * cell, gy + (r + 1) * cell, cell, cell);
    }
  }
  ctx.restore();
  return { x: px, y: py, w: outer, h: outer };
}

export function drawWallSign(
  ctx: CanvasRenderingContext2D,
  cx: number,
  y: number,
  w: number,
  h: number,
  label: string,
  bg: string,
  textColor: string,
  opts: { borderColor?: string; innerFill?: string; haloColor?: string; radius?: number } = {}
): void {
  const ix = Math.round(cx - w * 0.5), iy = Math.round(y), iw = Math.round(w), ih = Math.round(h);
  const r = opts.radius ?? 4;
  ctx.save();
  if (opts.haloColor) {
    const rad = iw * 1.1;
    const halo = ctx.createRadialGradient(cx, iy + ih * 0.5, ih * 0.2, cx, iy + ih * 0.5, rad);
    halo.addColorStop(0, hexToRgba(opts.haloColor, 0.36));
    halo.addColorStop(0.55, hexToRgba(opts.haloColor, 0.1));
    halo.addColorStop(1, hexToRgba(opts.haloColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, iy + ih * 0.5, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  roundedRectPath(ctx, ix, iy, iw, ih, r);
  ctx.fillStyle = bg;
  ctx.fill();
  if (opts.borderColor) {
    ctx.strokeStyle = opts.borderColor;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  if (opts.innerFill && iw > 6 && ih > 6) {
    roundedRectPath(ctx, ix + 2, iy + 2, iw - 4, ih - 4, Math.max(1, r - 1));
    ctx.fillStyle = opts.innerFill;
    ctx.fill();
  }
  ctx.fillStyle = textColor;
  ctx.font = `700 ${Math.max(8, Math.round(ih * 0.54))}px ${FONT_UI}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, cx, iy + ih * 0.53, Math.max(16, iw - 8));
  ctx.restore();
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
  if (v3State === 'UNKNOWN_SPOT' || v3State === 'UNREADABLE' || v3State === 'MISALIGNED') return SEMANTIC_COLORS.abstention;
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
  return state === 'UNREADABLE' || state === 'MISALIGNED' ? SEMANTIC_COLORS.abstention : SEMANTIC_COLORS.brand;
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
