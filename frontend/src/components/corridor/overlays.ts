import type { Locale } from '../../i18n';
import type { CleanupItem, DetectionBox, SentinelState } from '../../types/sentinel';
import {
  clamp,
  drawPillTag,
  FONT_UI,
  formatHazardScore,
  getSemanticColor,
  hexToRgba,
  intersectionArea,
  isLiveClear,
  lerp,
  measurePillTag,
  rectsOverlap,
  roundedRectPath,
  SEMANTIC_COLORS,
  tracePoly,
  type DrawnObstacle,
  type Pt,
  type Rect,
} from './primitives';
import { traceObstacleSilhouette } from './props';

interface FloorGeom {
  pts: [Pt, Pt, Pt, Pt];
  bounds: Rect;
}

/** Perspective floor-only safety boundary strictly below floorFarY (never slices walls/handrail/ArUco). */
function computeFloorZone(w: number, h: number, vpX: number, floorFarY: number): FloorGeom {
  const yTop = clamp(floorFarY + h * 0.02, h * 0.52, h * 0.72);
  const yBot = h * 0.94;
  const span = Math.max(1, h - floorFarY);
  const tTop = clamp((yTop - floorFarY) / span, 0, 1);
  const tBot = clamp((yBot - floorFarY) / span, 0, 1);
  const bx1 = vpX - w * 0.19;
  const bx2 = vpX + w * 0.19;

  const laneX = (t: number, frac: number) => lerp(lerp(bx1, 0, t), lerp(bx2, w, t), frac);
  const pts: [Pt, Pt, Pt, Pt] = [
    { x: laneX(tTop, 0.085), y: yTop },
    { x: laneX(tTop, 0.915), y: yTop },
    { x: laneX(tBot, 0.915), y: yBot },
    { x: laneX(tBot, 0.085), y: yBot },
  ];
  const minX = Math.min(pts[0].x, pts[3].x);
  const maxX = Math.max(pts[1].x, pts[2].x);
  return { pts, bounds: { x: minX, y: yTop, w: maxX - minX, h: yBot - yTop } };
}

/** Full-frame perimeter optical reticle ticks (matching backend yolo_detector.py). */
function drawFullFrameReticle(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  accent: string,
  isDiff: boolean
): void {
  const pad = 10;
  const x1 = pad + 0.5;
  const y1 = pad + 0.5;
  const x2 = w - pad - 0.5;
  const y2 = h - pad - 0.5;
  const bl = Math.min(18, (x2 - x1) * 0.06, (y2 - y1) * 0.06);

  ctx.save();
  // Restrained 1px optical aperture frame
  ctx.strokeStyle = hexToRgba(accent, isDiff ? 0.24 : 0.22);
  ctx.lineWidth = 1;
  ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

  // Mid-edge precision calibration ticks
  const mx = Math.round(w * 0.5) + 0.5;
  const my = Math.round(h * 0.5) + 0.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.beginPath();
  ctx.moveTo(mx, y1); ctx.lineTo(mx, y1 + 5);
  ctx.moveTo(mx, y2); ctx.lineTo(mx, y2 - 5);
  ctx.moveTo(x1, my); ctx.lineTo(x1 + 5, my);
  ctx.moveTo(x2, my); ctx.lineTo(x2 - 5, my);
  ctx.stroke();

  // Crisp 2px semantic corner L-brackets
  ctx.strokeStyle = hexToRgba(accent, 0.88);
  ctx.lineWidth = 2;
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(x1, y1 + bl); ctx.lineTo(x1, y1); ctx.lineTo(x1 + bl, y1);
  ctx.moveTo(x2 - bl, y1); ctx.lineTo(x2, y1); ctx.lineTo(x2, y1 + bl);
  ctx.moveTo(x1, y2 - bl); ctx.lineTo(x1, y2); ctx.lineTo(x1 + bl, y2);
  ctx.moveTo(x2 - bl, y2); ctx.lineTo(x2, y2); ctx.lineTo(x2, y2 - bl);
  ctx.stroke();
  ctx.restore();
}

/** Subtle floor-only perspective safety boundary strictly below corridor horizon. */
function drawFloorSafetyBoundary(
  ctx: CanvasRenderingContext2D,
  floor: FloorGeom,
  accent: string,
  isDiff: boolean
): void {
  const { pts } = floor;
  ctx.save();
  tracePoly(ctx, pts);
  ctx.fillStyle = hexToRgba(accent, isDiff ? 0.04 : 0.032);
  ctx.fill();
  ctx.setLineDash([6, 5]);
  ctx.strokeStyle = hexToRgba(accent, isDiff ? 0.44 : 0.42);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);

  // Short perspective-aligned floor corner ticks
  const arm = 11;
  ctx.strokeStyle = hexToRgba(accent, 0.78);
  ctx.lineWidth = 1.75;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const cur = pts[i], prev = pts[(i + 3) % 4], next = pts[(i + 1) % 4];
    const t1 = Math.min(0.22, arm / (Math.hypot(prev.x - cur.x, prev.y - cur.y) || 1));
    const t2 = Math.min(0.22, arm / (Math.hypot(next.x - cur.x, next.y - cur.y) || 1));
    ctx.moveTo(cur.x + (prev.x - cur.x) * t1, cur.y + (prev.y - cur.y) * t1);
    ctx.lineTo(cur.x, cur.y);
    ctx.lineTo(cur.x + (next.x - cur.x) * t2, cur.y + (next.y - cur.y) * t2);
  }
  ctx.stroke();
  ctx.restore();
}

export const RETICLE_LOCK_MS = 280;
const RETICLE_SPRING_END = Math.exp(-3.8) * Math.cos(Math.PI * 1.55);

/** Deterministic, jitter-immune detection-set signature for triggering 280ms lock-in once. */
export function computeDetectionSignature(data: SentinelState): string {
  const clear = isLiveClear(data);
  const parts: string[] = [];
  for (const det of data.detections) {
    const kind = classifyDet(det);
    if (clear && kind !== 'person') continue;
    parts.push(`${kind}:${det.label}`);
  }
  parts.sort();
  if (
    !clear &&
    (data.sim_scenario === 'unknown_item' || data.v3_state === 'UNKNOWN_OBJ') &&
    data.detections.length === 0
  ) {
    parts.push('unknown_item');
  }
  return `${data.active_spot_id}|${parts.length > 0 ? parts.join(',') : 'none'}`;
}

/** Analytical damped spring easing from +9px outward to 0px with subtle elastic bounce over 280ms. */
export function computeReticleExpand(elapsedMs: number): number {
  if (elapsedMs <= 0) return 9;
  if (elapsedMs >= RETICLE_LOCK_MS) return 0;
  const u = elapsedMs / RETICLE_LOCK_MS;
  const raw = Math.exp(-3.8 * u) * Math.cos(Math.PI * 1.55 * u) - RETICLE_SPRING_END * u;
  return 9 * raw;
}

/** Crisp 1px perimeter hairline + 2px 10px optical corner reticles (with spring lock-in expand). */
function drawOpticalDetectionBox(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  col: string,
  fillAlpha: number,
  dashed: boolean,
  reticleExpand = 0,
  canvasW = 10000,
  canvasH = 10000
): void {
  const x1 = Math.round(bx) + 0.5;
  const y1 = Math.round(by) + 0.5;
  const rw = Math.max(24, Math.round(bw));
  const rh = Math.max(24, Math.round(bh));
  const x2 = x1 + rw;
  const y2 = y1 + rh;
  const tick = Math.min(10, Math.floor(rw * 0.25), Math.floor(rh * 0.25));
  const lockFrac = clamp(1 - Math.abs(reticleExpand) / 9, 0, 1);

  ctx.save();
  ctx.fillStyle = hexToRgba(col, fillAlpha * (0.45 + 0.55 * lockFrac));
  ctx.fillRect(x1, y1, rw, rh);

  // 1px perimeter hairline
  if (dashed) ctx.setLineDash([5, 4]);
  ctx.strokeStyle = hexToRgba(col, 0.38 + 0.4 * lockFrac);
  ctx.lineWidth = 1;
  ctx.strokeRect(x1, y1, rw, rh);
  ctx.setLineDash([]);

  // 2px 10px optical corner reticles (spring-eased outward by reticleExpand on lock-in)
  if (tick >= 4) {
    const rx1 = clamp(x1 - reticleExpand, 3, canvasW - 3);
    const ry1 = clamp(y1 - reticleExpand, 3, canvasH - 3);
    const rx2 = clamp(x2 + reticleExpand, 3, canvasW - 3);
    const ry2 = clamp(y2 + reticleExpand, 3, canvasH - 3);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(rx1, ry1 + tick); ctx.lineTo(rx1, ry1); ctx.lineTo(rx1 + tick, ry1);
    ctx.moveTo(rx2 - tick, ry1); ctx.lineTo(rx2, ry1); ctx.lineTo(rx2, ry1 + tick);
    ctx.moveTo(rx1, ry2 - tick); ctx.lineTo(rx1, ry2); ctx.lineTo(rx1 + tick, ry2);
    ctx.moveTo(rx2 - tick, ry2); ctx.lineTo(rx2, ry2); ctx.lineTo(rx2, ry2 - tick);
    ctx.stroke();
  }
  ctx.restore();
}

interface PendingTag {
  bbox: Rect;
  text: string;
  bg: string;
  border: string;
  w: number;
  h: number;
}

/**
 * 2-pass pill collision solver:
 * Pass 1 measures all tags & orders left-to-right;
 * Pass 2 tests optical anchors against ArUco/sign landmarks and sibling tags,
 * flipping inside bbox top-left or nudging cleanly so zero pills ever overlap.
 */
function placeAndDrawTags(
  ctx: CanvasRenderingContext2D,
  pending: PendingTag[],
  landmarks: readonly Rect[],
  w: number,
  h: number
): void {
  const occupied: Rect[] = [...landmarks];
  const ordered = [...pending].sort((a, b) => a.bbox.x - b.bbox.x || a.bbox.y - b.bbox.y);
  const margin = 12;

  for (const tag of ordered) {
    const { bbox, w: tw, h: th } = tag;
    const maxX = Math.max(margin, w - tw - margin);
    const maxY = Math.max(margin, h - th - margin);
    const cx = (raw: number) => Math.round(clamp(raw, margin, maxX));
    const cy = (raw: number) => Math.round(clamp(raw, margin, maxY));

    const aboveY = bbox.y - th - 5;
    const insideTopY = bbox.y + 5;
    const insideBotY = bbox.y + bbox.h - th - 5;
    const candidates: Rect[] = [];

    if (aboveY >= margin) {
      candidates.push({ x: cx(bbox.x), y: cy(aboveY), w: tw, h: th });
      candidates.push({ x: cx(bbox.x + bbox.w - tw), y: cy(aboveY), w: tw, h: th });
    }
    // Flip inside bbox top-left / top-right / bottom-left
    candidates.push({ x: cx(bbox.x + 5), y: cy(insideTopY), w: tw, h: th });
    candidates.push({ x: cx(bbox.x + bbox.w - tw - 5), y: cy(insideTopY), w: tw, h: th });
    candidates.push({ x: cx(bbox.x + 5), y: cy(insideBotY), w: tw, h: th });
    // Nudged vertical tiers as final fallback
    candidates.push({ x: cx(bbox.x), y: cy(aboveY - th - 4), w: tw, h: th });
    candidates.push({ x: cx(bbox.x + 5), y: cy(insideTopY + th + 4), w: tw, h: th });

    let chosen = candidates[0];
    let foundClean = false;
    for (const cand of candidates) {
      if (!occupied.some((o) => rectsOverlap(cand, o, 4))) {
        chosen = cand;
        foundClean = true;
        break;
      }
    }

    if (!foundClean) {
      let bestScore = Number.POSITIVE_INFINITY;
      for (const cand of candidates) {
        let overlap = 0;
        for (const o of occupied) overlap += intersectionArea(cand, o, 3);
        if (overlap < bestScore) {
          bestScore = overlap;
          chosen = cand;
        }
      }
    }

    const drawn = drawPillTag(ctx, chosen.x, chosen.y, tag.text, tag.bg, {
      borderColor: tag.border,
      minX: margin,
      maxX: w - margin,
      radius: 6,
    });
    occupied.push(drawn);
  }
}

function drawDiffLegend(ctx: CanvasRenderingContext2D, w: number, locale: Locale): Rect {
  const items: readonly (readonly [string, string])[] =
    locale === 'zh'
      ? [[SEMANTIC_COLORS.flammable, '易燃'], [SEMANTIC_COLORS.unknown, '认不出'], [SEMANTIC_COLORS.nonFlammable, '不易燃']]
      : [[SEMANTIC_COLORS.flammable, 'Flam'], [SEMANTIC_COLORS.unknown, 'Unk'], [SEMANTIC_COLORS.nonFlammable, 'Non-F']];
  ctx.save();
  ctx.font = `600 10.5px ${FONT_UI}`;
  const gap = 9, r = 3.2, widths = items.map(([, t]) => ctx.measureText(t).width);
  const totalW = Math.ceil(18 + widths.reduce((a, b) => a + r * 2 + 4 + b, 0) + gap * (items.length - 1));
  const x = Math.round(Math.min(18, Math.max(10, w - totalW - 10)));
  const y = 18;

  roundedRectPath(ctx, x, y, totalW, 21, 6);
  ctx.fillStyle = 'rgba(18, 18, 22, 0.84)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();

  let cx = x + 9;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (let i = 0; i < items.length; i++) {
    ctx.fillStyle = items[i][0];
    ctx.beginPath();
    ctx.arc(cx + r, y + 10.5, r, 0, Math.PI * 2);
    ctx.fill();
    cx += r * 2 + 4;
    ctx.fillStyle = '#F5F5F7';
    ctx.fillText(items[i][1], cx, y + 11);
    cx += widths[i] + gap;
  }
  ctx.restore();
  return { x, y, w: totalW, h: 21 };
}

function drawPersonMask(ctx: CanvasRenderingContext2D, r: Rect): void {
  drawOpticalDetectionBox(ctx, r.x + 3, r.y + 3, r.w - 6, r.h - 6, SEMANTIC_COLORS.brand, 0.14, true);
}

export function isDiffAbstained(data: SentinelState): boolean {
  return (
    data.sim_scenario === 'unknown_spot' || data.sim_scenario === 'occluded' || data.sim_scenario === 'dim_light' ||
    data.sim_scenario === 'hard_shadow' || data.v3_state === 'UNKNOWN_SPOT' || data.v3_state === 'UNREADABLE' ||
    data.v3_state === 'MISALIGNED' || data.state === 'UNREADABLE' || data.state === 'MISALIGNED'
  );
}

export function drawDiffHeatmapOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vpX: number,
  floorFarY: number,
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  timeSec: number,
  locale: Locale,
  editing: boolean,
  reducedMotion: boolean
): void {
  const clear = isLiveClear(data);
  const accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);
  const floor = computeFloorZone(w, h, vpX, floorFarY);

  ctx.save();
  if (!editing) {
    ctx.fillStyle = 'rgba(10, 12, 18, 0.66)';
    ctx.fillRect(0, 0, w, h);
    drawFullFrameReticle(ctx, w, h, accent, true);
    drawFloorSafetyBoundary(ctx, floor, accent, true);
  }

  // Subtle dot grid strictly inside floor-only safety boundary
  ctx.save();
  tracePoly(ctx, floor.pts);
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
  for (let gx = floor.bounds.x + 11; gx < floor.bounds.x + floor.bounds.w; gx += 22) {
    for (let gy = floor.bounds.y + 11; gy < floor.bounds.y + floor.bounds.h; gy += 22) {
      ctx.fillRect(gx, gy, 1.3, 1.3);
    }
  }
  ctx.restore();

  const midX = w * 0.5;
  const midY = floor.bounds.y + floor.bounds.h * 0.45 - 10;
  const isUnkSpot = data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT';
  const isQualGate =
    data.sim_scenario === 'occluded' || data.sim_scenario === 'dim_light' ||
    data.state === 'UNREADABLE' || data.state === 'MISALIGNED' ||
    data.v3_state === 'UNREADABLE' || data.v3_state === 'MISALIGNED';

  if (isUnkSpot || isQualGate) {
    ctx.fillStyle = 'rgba(94, 92, 230, 0.14)';
    ctx.fillRect(10, 10, w - 20, h - 20);
    const msg = isUnkSpot
      ? (locale === 'zh' ? '不认识这个地方 · 差分暂停' : 'Unknown Spot · Diff Suspended')
      : (locale === 'zh' ? '画质门禁触发 · 差分暂停' : 'Quality Gate · Diff Suspended');
    drawPillTag(ctx, midX, midY, msg, 'rgba(75, 72, 200, 0.92)', {
      borderColor: 'rgba(255,255,255,0.22)',
      align: 'center',
      maxX: w - 12,
      radius: 10,
    });
  } else if (data.sim_scenario === 'hard_shadow') {
    drawPillTag(ctx, midX, midY, locale === 'zh' ? '阴影已过滤 · 低于告警阈值' : 'Shadow Filtered · Below Threshold', 'rgba(18,18,22,0.88)', {
      textColor: SEMANTIC_COLORS.clear,
      borderColor: 'rgba(48,209,88,0.45)',
      align: 'center',
      maxX: w - 12,
      radius: 10,
    });
  } else if (clear) {
    // Respect v3_state === 'CLEAR' after Capture Ref: zero stale red/amber/cyan blobs
    for (const obs of obstacles) if (obs.kind === 'person') drawPersonMask(ctx, obs.rect);
    if (obstacles.some((o) => o.kind !== 'person')) {
      drawPillTag(ctx, midX, midY, locale === 'zh' ? '已吸收为基准 · 无新增变化' : 'Absorbed into Baseline · Clear', 'rgba(18,18,22,0.88)', {
        textColor: SEMANTIC_COLORS.clear,
        borderColor: 'rgba(48,209,88,0.45)',
        align: 'center',
        maxX: w - 12,
        radius: 10,
      });
    }
  } else {
    const breathe = reducedMotion ? 1 : 0.93 + 0.07 * Math.sin(timeSec * 3);
    for (const obs of obstacles) {
      if (obs.kind === 'person') { drawPersonMask(ctx, obs.rect); continue; }
      const heat = obs.kind === 'cardboard_boxes' ? SEMANTIC_COLORS.flammable : obs.kind === 'unknown_item' ? SEMANTIC_COLORS.unknown : SEMANTIC_COLORS.nonFlammable;
      const edge = obs.kind === 'cardboard_boxes' ? 'rgba(255,224,214,0.92)' : obs.kind === 'unknown_item' ? 'rgba(255,240,198,0.92)' : 'rgba(186,230,253,0.92)';
      const { x, y, w: ow, h: oh } = obs.rect;
      const cx = x + ow * 0.5, cy = y + oh * 0.55, r = Math.max(ow, oh) * 0.7;
      const glow = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
      glow.addColorStop(0, hexToRgba(heat, 0.72 * breathe));
      glow.addColorStop(0.52, hexToRgba(heat, 0.34 * breathe));
      glow.addColorStop(1, hexToRgba(heat, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(cx, cy, ow * 0.66, oh * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();
      traceObstacleSilhouette(ctx, obs);
      ctx.fillStyle = hexToRgba(heat, 0.62 * breathe);
      ctx.fill();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  if (!editing) {
    if (w >= 420) drawDiffLegend(ctx, w, locale);
    const occ = (data.occupancy_ratio * 100).toFixed(1);
    const deltaLabel =
      locale === 'zh'
        ? `基准差分 · ${data.active_spot_id} · Δ ${occ}%`
        : `Baseline Diff · ${data.active_spot_id} · Δ ${occ}%`;
    drawPillTag(ctx, w - 18, 18, deltaLabel, 'rgba(18, 18, 22, 0.84)', {
      textColor: '#F5F5F7',
      borderColor: hexToRgba(accent, 0.48),
      align: 'right',
      maxX: w - 12,
      radius: 6,
    });
  }
  ctx.restore();
}

function classifyDet(det: DetectionBox): 'flammable' | 'non_flammable' | 'unknown' | 'no_helmet' | 'helmet_ok' | 'person' {
  const u = det.label.toUpperCase();
  if (u.includes('NO HELMET') || u.includes('NO_HELMET') || u === 'HEAD') return 'no_helmet';
  if (u.includes('HELMET')) return 'helmet_ok';
  if (det.category === 'flammable' || det.category === 'ebike') return 'flammable';
  if (det.category === 'non_flammable' || det.category === 'bicycle') return 'non_flammable';
  return det.category === 'person' ? 'person' : 'unknown';
}

function formatDetPill(det: DetectionBox, kind: ReturnType<typeof classifyDet>, locale: Locale): string {
  const c = Math.round(det.confidence * 100);
  const sc =
    typeof det.hazard_score === 'number'
      ? locale === 'zh'
        ? ` · ${formatHazardScore(det.hazard_score)} 分`
        : ` · ${formatHazardScore(det.hazard_score)} pts`
      : '';
  if (kind === 'flammable') return locale === 'zh' ? `0 易燃物 ${c}%${sc}` : `0 Flammable ${c}%${sc}`;
  if (kind === 'non_flammable') return locale === 'zh' ? `1 不易燃物 ${c}%${sc}` : `1 Non-Flammable ${c}%${sc}`;
  if (kind === 'no_helmet') return locale === 'zh' ? `未戴头盔 ${c}%` : `No Helmet ${c}%`;
  if (kind === 'helmet_ok') return locale === 'zh' ? `已戴头盔 ${c}%` : `Helmet ${c}%`;
  if (kind === 'person') return locale === 'zh' ? `行人 ${c}%` : `Person ${c}%`;
  return locale === 'zh' ? `认不出 · 需人看${sc}` : `Unknown · Needs Human${sc}`;
}

export function drawHudOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vpX: number,
  floorFarY: number,
  landmarks: readonly Rect[],
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  locale: Locale,
  editing: boolean,
  reticleExpand = 0
): void {
  const clear = isLiveClear(data);
  const accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);
  const floor = computeFloorZone(w, h, vpX, floorFarY);

  if (!editing) {
    drawFullFrameReticle(ctx, w, h, accent, false);
    drawFloorSafetyBoundary(ctx, floor, accent, false);
  }

  if (data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT') {
    drawPillTag(
      ctx,
      w * 0.5,
      floor.bounds.y + floor.bounds.h * 0.42 - 10,
      locale === 'zh' ? '未匹配 A/B/C 点位 · 拒绝误报' : 'Unmatched A/B/C · Abstaining',
      'rgba(75, 72, 200, 0.92)',
      { borderColor: 'rgba(255,255,255,0.22)', align: 'center', maxX: w - 12, radius: 10 }
    );
    return;
  }

  if (data.mode === 'track') {
    const cx = w * 0.5, cy = h * 0.5, r = Math.min(w, h) * 0.065;
    ctx.save();
    ctx.strokeStyle = 'rgba(10, 132, 255, 0.62)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.moveTo(cx - 26, cy); ctx.lineTo(cx - 8, cy);
    ctx.moveTo(cx + 8, cy); ctx.lineTo(cx + 26, cy);
    ctx.moveTo(cx, cy - 26); ctx.lineTo(cx, cy - 8);
    ctx.moveTo(cx, cy + 8); ctx.lineTo(cx, cy + 26);
    ctx.stroke();
    ctx.restore();
  }

  // Pass 1: Draw crisp 1px hairline + 2px 10px corner reticle boxes & collect single-font tags
  const pendingTags: PendingTag[] = [];
  for (const det of data.detections) {
    const kind = classifyDet(det);
    if (clear && kind !== 'person') continue;
    const [x1, y1, x2, y2] = det.bbox;
    const bx = x1 * w, by = y1 * h;
    const bw = Math.max(24, (x2 - x1) * w), bh = Math.max(24, (y2 - y1) * h);
    const col =
      kind === 'flammable' || kind === 'no_helmet' ? SEMANTIC_COLORS.flammable
      : kind === 'non_flammable' ? SEMANTIC_COLORS.nonFlammable
      : kind === 'helmet_ok' ? SEMANTIC_COLORS.clear
      : kind === 'person' ? SEMANTIC_COLORS.brand
      : SEMANTIC_COLORS.unknown;

    drawOpticalDetectionBox(
      ctx,
      bx,
      by,
      bw,
      bh,
      col,
      kind === 'flammable' ? 0.08 : 0.05,
      kind === 'unknown' || kind === 'person',
      reticleExpand,
      w,
      h
    );

    const text = formatDetPill(det, kind, locale);
    const { w: tw, h: th } = measurePillTag(ctx, text);
    const danger = kind === 'flammable' || kind === 'no_helmet';
    pendingTags.push({
      bbox: { x: bx, y: by, w: bw, h: bh },
      text,
      bg: danger ? 'rgba(215, 0, 21, 0.92)' : 'rgba(18, 18, 22, 0.88)',
      border: danger ? 'rgba(255, 255, 255, 0.22)' : hexToRgba(col, 0.68),
      w: tw,
      h: th,
    });
  }

  // Open-set unknown_item contour callout (respects v3_state === 'CLEAR')
  if (!clear && (data.sim_scenario === 'unknown_item' || data.v3_state === 'UNKNOWN_OBJ') && data.detections.length === 0) {
    const unk = obstacles.find((o) => o.kind === 'unknown_item');
    if (unk) {
      const { x, y, w: bw, h: bh } = unk.rect;
      drawOpticalDetectionBox(ctx, x, y, bw, bh, SEMANTIC_COLORS.unknown, 0.075, true, reticleExpand, w, h);
      const text =
        locale === 'zh'
          ? '认不出 · 需人看（基准差分 > 5%）'
          : 'Unknown · Needs Human (Diff > 5%)';
      const { w: tw, h: th } = measurePillTag(ctx, text);
      pendingTags.push({
        bbox: { x, y, w: bw, h: bh },
        text,
        bg: 'rgba(184, 93, 0, 0.92)',
        border: 'rgba(255, 255, 255, 0.22)',
        w: tw,
        h: th,
      });
    }
  }

  // Pass 2: Resolve tag placement against ArUco/sign landmarks and sibling tags
  if (pendingTags.length > 0) {
    placeAndDrawTags(ctx, pendingTags, landmarks, w, h);
  }
}
