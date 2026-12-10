import type { Locale } from '../../i18n';
import type { CleanupItem, DetectionBox, PresetSpot, SentinelState } from '../../types/sentinel';
import {
  DEFAULT_ZONE,
  drawPillTag,
  FONT_UI,
  formatHazardScore,
  getSemanticColor,
  hexToRgba,
  isLiveClear,
  roundedRectPath,
  SEMANTIC_COLORS,
  tracePoly,
  type DrawnObstacle,
  type Pt,
  type Rect,
} from './primitives';
import { traceObstacleSilhouette } from './props';

interface RoiGeom { pts: Pt[]; bounds: Rect }

function resolveRoi(preset: PresetSpot | undefined, override: [number, number, number, number] | null, w: number, h: number): RoiGeom {
  const z = override ?? preset?.zone ?? DEFAULT_ZONE;
  const pts: Pt[] =
    !override && preset?.polygon && preset.polygon.length >= 3
      ? preset.polygon.map(([nx, ny]) => ({ x: nx * w, y: ny * h }))
      : [{ x: z[0] * w, y: z[1] * h }, { x: z[2] * w, y: z[1] * h }, { x: z[2] * w, y: z[3] * h }, { x: z[0] * w, y: z[3] * h }];
  let minX = pts[0].x, maxX = pts[0].x, minY = pts[0].y, maxY = pts[0].y;
  for (let i = 1; i < pts.length; i++) {
    minX = Math.min(minX, pts[i].x); maxX = Math.max(maxX, pts[i].x);
    minY = Math.min(minY, pts[i].y); maxY = Math.max(maxY, pts[i].y);
  }
  return { pts, bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
}

function drawPerspectiveRoi(
  ctx: CanvasRenderingContext2D,
  roi: RoiGeom,
  w: number,
  accent: string,
  spotId: string,
  occRatio: number,
  isDiff: boolean,
  locale: Locale,
  editing: boolean
): void {
  if (editing) return;
  const { pts, bounds } = roi;
  ctx.save();
  tracePoly(ctx, pts);
  ctx.fillStyle = hexToRgba(accent, isDiff ? 0.045 : 0.05); ctx.fill();
  ctx.strokeStyle = hexToRgba(accent, isDiff ? 0.54 : 0.62); ctx.lineWidth = 1.5; ctx.stroke();

  const arm = Math.min(20, bounds.w * 0.085, bounds.h * 0.11);
  ctx.strokeStyle = accent; ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i], prev = pts[(i + pts.length - 1) % pts.length], next = pts[(i + 1) % pts.length];
    const t1 = Math.min(0.28, arm / (Math.hypot(prev.x - cur.x, prev.y - cur.y) || 1));
    const t2 = Math.min(0.28, arm / (Math.hypot(next.x - cur.x, next.y - cur.y) || 1));
    ctx.moveTo(cur.x + (prev.x - cur.x) * t1, cur.y + (prev.y - cur.y) * t1);
    ctx.lineTo(cur.x, cur.y);
    ctx.lineTo(cur.x + (next.x - cur.x) * t2, cur.y + (next.y - cur.y) * t2);
  }
  ctx.stroke();

  const occ = (occRatio * 100).toFixed(1);
  const label = isDiff
    ? locale === 'zh' ? `基准差分 · ${spotId} · Δ ${occ}%` : `Baseline Diff · ${spotId} · Δ ${occ}%`
    : locale === 'zh' ? `安全区 · ${spotId}` : `Safety Zone · ${spotId}`;
  const tr = pts[1] ?? { x: bounds.x + bounds.w, y: bounds.y };
  drawPillTag(ctx, tr.x - 6, Math.max(10, tr.y - 11), label, 'rgba(20,20,22,0.8)', {
    textColor: '#F5F5F7', borderColor: hexToRgba(accent, 0.48), align: 'right', maxX: w - 8,
  });
  ctx.restore();
}

function drawFormulaBadge(ctx: CanvasRenderingContext2D, roi: RoiGeom, w: number, h: number, item: CleanupItem, locale: Locale): void {
  const f = item.flammable_coeff.toFixed(1), occ = item.occupancy_pct.toFixed(1);
  const loc = item.location_coeff.toFixed(1), rc = item.round_coeff.toFixed(1), sc = formatHazardScore(item.hazard_score);
  const txt = locale === 'zh' ? `隐患分 ${f} × ${occ}% × ${loc} × ${rc} ÷ 10 = ${sc} 分` : `Score ${f} × ${occ}% × ${loc} × ${rc} ÷ 10 = ${sc} pts`;
  const accent =
    item.category === 'flammable' || item.flags.includes('exit_obstruction')
      ? SEMANTIC_COLORS.flammable
      : item.category === 'non_flammable'
        ? SEMANTIC_COLORS.nonFlammable
        : SEMANTIC_COLORS.unknown;
  const badgeY = Math.max(10, Math.min(roi.bounds.y + roi.bounds.h - 28, h - 68));
  drawPillTag(ctx, roi.bounds.x + roi.bounds.w - 8, badgeY, txt, 'rgba(20,20,22,0.86)', {
    textColor: '#F5F5F7', borderColor: hexToRgba(accent, 0.62), align: 'right', maxX: w - 8,
  });
}

function drawDiffLegend(ctx: CanvasRenderingContext2D, roi: RoiGeom, w: number, locale: Locale): void {
  const items: readonly (readonly [string, string])[] = locale === 'zh'
    ? [[SEMANTIC_COLORS.flammable, '易燃'], [SEMANTIC_COLORS.unknown, '认不出'], [SEMANTIC_COLORS.nonFlammable, '不易燃']]
    : [[SEMANTIC_COLORS.flammable, 'Flam'], [SEMANTIC_COLORS.unknown, 'Unk'], [SEMANTIC_COLORS.nonFlammable, 'Non-F']];
  ctx.save();
  ctx.font = `600 10.5px ${FONT_UI}`;
  const gap = 9, r = 3.2, widths = items.map(([, t]) => ctx.measureText(t).width);
  const totalW = Math.ceil(18 + widths.reduce((a, b) => a + r * 2 + 4 + b, 0) + gap * (items.length - 1));
  const tl = roi.pts[0] ?? { x: roi.bounds.x, y: roi.bounds.y };
  const x = Math.round(Math.max(8, Math.min(tl.x + 6, w - totalW - 8))), y = Math.round(Math.max(10, tl.y - 11));
  roundedRectPath(ctx, x, y, totalW, 22, 11);
  ctx.fillStyle = 'rgba(20,20,22,0.82)'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; ctx.stroke();

  let cx = x + 9;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  for (let i = 0; i < items.length; i++) {
    ctx.fillStyle = items[i][0]; ctx.beginPath(); ctx.arc(cx + r, y + 11, r, 0, Math.PI * 2); ctx.fill();
    cx += r * 2 + 4; ctx.fillStyle = '#F5F5F7'; ctx.fillText(items[i][1], cx, y + 11.5); cx += widths[i] + gap;
  }
  ctx.restore();
}

function drawPersonMask(ctx: CanvasRenderingContext2D, r: Rect): void {
  roundedRectPath(ctx, r.x + 4, r.y + 4, r.w - 8, r.h - 8, 10);
  ctx.fillStyle = 'rgba(10,132,255,0.2)'; ctx.fill();
  ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(10,132,255,0.85)'; ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]);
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
  preset: PresetSpot | undefined,
  zoneOverride: [number, number, number, number] | null,
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  timeSec: number,
  locale: Locale,
  editing: boolean,
  reducedMotion: boolean
): void {
  const clear = isLiveClear(data), accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);
  const roi = resolveRoi(preset, zoneOverride, w, h);

  ctx.save();
  if (!editing) { ctx.fillStyle = 'rgba(10,12,18,0.68)'; ctx.fillRect(0, 0, w, h); }
  drawPerspectiveRoi(ctx, roi, w, accent, data.active_spot_id, data.occupancy_ratio, true, locale, editing);

  ctx.save();
  tracePoly(ctx, roi.pts);
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.085)';
  for (let gx = roi.bounds.x + 11; gx < roi.bounds.x + roi.bounds.w; gx += 22) {
    for (let gy = roi.bounds.y + 11; gy < roi.bounds.y + roi.bounds.h; gy += 22) ctx.fillRect(gx, gy, 1.3, 1.3);
  }

  const midX = roi.bounds.x + roi.bounds.w * 0.5, midY = roi.bounds.y + roi.bounds.h * 0.5 - 11;
  const isUnkSpot = data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT';
  const isQualGate =
    data.sim_scenario === 'occluded' || data.sim_scenario === 'dim_light' ||
    data.state === 'UNREADABLE' || data.state === 'MISALIGNED' ||
    data.v3_state === 'UNREADABLE' || data.v3_state === 'MISALIGNED';

  if (isUnkSpot || isQualGate) {
    ctx.fillStyle = 'rgba(94,92,230,0.15)'; ctx.fillRect(roi.bounds.x, roi.bounds.y, roi.bounds.w, roi.bounds.h);
    const msg = isUnkSpot
      ? (locale === 'zh' ? '不认识这个地方 · 差分暂停' : 'Unknown Spot · Diff Suspended')
      : (locale === 'zh' ? '画质门禁触发 · 差分暂停' : 'Quality Gate · Diff Suspended');
    drawPillTag(ctx, midX, midY, msg, 'rgba(75,72,200,0.92)', { borderColor: 'rgba(255,255,255,0.22)', align: 'center', maxX: w - 8 });
  } else if (data.sim_scenario === 'hard_shadow') {
    drawPillTag(ctx, midX, midY, locale === 'zh' ? '阴影已过滤 · 低于告警阈值' : 'Shadow Filtered · Below Threshold', 'rgba(20,20,22,0.86)', {
      textColor: SEMANTIC_COLORS.clear, borderColor: 'rgba(48,209,88,0.45)', align: 'center', maxX: w - 8,
    });
  } else if (clear) {
    // Respect v3_state === 'CLEAR' after Capture Ref: zero stale red/amber/cyan blobs
    for (const obs of obstacles) if (obs.kind === 'person') drawPersonMask(ctx, obs.rect);
    if (obstacles.some((o) => o.kind !== 'person')) {
      drawPillTag(ctx, midX, midY, locale === 'zh' ? '已吸收为基准 · 无新增变化' : 'Absorbed into Baseline · Clear', 'rgba(20,20,22,0.86)', {
        textColor: SEMANTIC_COLORS.clear, borderColor: 'rgba(48,209,88,0.45)', align: 'center', maxX: w - 8,
      });
    }
  } else {
    const breathe = reducedMotion ? 1 : 0.93 + 0.07 * Math.sin(timeSec * 3);
    for (const obs of obstacles) {
      if (obs.kind === 'person') { drawPersonMask(ctx, obs.rect); continue; }
      const heat = obs.kind === 'cardboard_boxes' ? SEMANTIC_COLORS.flammable : obs.kind === 'unknown_item' ? SEMANTIC_COLORS.unknown : SEMANTIC_COLORS.nonFlammable;
      const edge = obs.kind === 'cardboard_boxes' ? 'rgba(255,224,214,0.92)' : obs.kind === 'unknown_item' ? 'rgba(255,240,198,0.92)' : 'rgba(186,230,253,0.92)';
      const { x, y, w: ow, h: oh } = obs.rect, cx = x + ow * 0.5, cy = y + oh * 0.55, r = Math.max(ow, oh) * 0.7;
      const glow = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
      glow.addColorStop(0, hexToRgba(heat, 0.72 * breathe)); glow.addColorStop(0.52, hexToRgba(heat, 0.34 * breathe)); glow.addColorStop(1, hexToRgba(heat, 0));
      ctx.fillStyle = glow; ctx.beginPath(); ctx.ellipse(cx, cy, ow * 0.66, oh * 0.62, 0, 0, Math.PI * 2); ctx.fill();
      traceObstacleSilhouette(ctx, obs);
      ctx.fillStyle = hexToRgba(heat, 0.62 * breathe); ctx.fill();
      ctx.strokeStyle = edge; ctx.lineWidth = 1.6; ctx.stroke();
    }
  }
  ctx.restore();

  if (!editing && roi.bounds.w >= 260 && w >= 420) drawDiffLegend(ctx, roi, w, locale);
  if (!editing && topItem && !clear && w >= 360) drawFormulaBadge(ctx, roi, w, h, topItem, locale);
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
  const sc = typeof det.hazard_score === 'number' ? (locale === 'zh' ? ` · ${formatHazardScore(det.hazard_score)} 分` : ` · ${formatHazardScore(det.hazard_score)} pts`) : '';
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
  preset: PresetSpot | undefined,
  zoneOverride: [number, number, number, number] | null,
  data: SentinelState,
  obstacles: DrawnObstacle[],
  topItem: CleanupItem | null,
  locale: Locale,
  editing: boolean
): void {
  const clear = isLiveClear(data), accent = getSemanticColor(data.state, data.priority, data.v3_state, topItem);
  const roi = resolveRoi(preset, zoneOverride, w, h);
  drawPerspectiveRoi(ctx, roi, w, accent, data.active_spot_id, data.occupancy_ratio, false, locale, editing);

  if (data.sim_scenario === 'unknown_spot' || data.v3_state === 'UNKNOWN_SPOT') {
    drawPillTag(ctx, roi.bounds.x + roi.bounds.w * 0.5, roi.bounds.y + roi.bounds.h * 0.5 - 11,
      locale === 'zh' ? '未匹配 A/B/C 点位 · 拒绝误报' : 'Unmatched A/B/C · Abstaining',
      'rgba(75,72,200,0.92)', { borderColor: 'rgba(255,255,255,0.22)', align: 'center', maxX: w - 8 });
    return;
  }

  if (data.mode === 'track') {
    const cx = w * 0.5, cy = h * 0.5, r = Math.min(w, h) * 0.065;
    ctx.save(); ctx.strokeStyle = 'rgba(10,132,255,0.62)'; ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.moveTo(cx - 26, cy); ctx.lineTo(cx - 8, cy); ctx.moveTo(cx + 8, cy); ctx.lineTo(cx + 26, cy);
    ctx.moveTo(cx, cy - 26); ctx.lineTo(cx, cy - 8); ctx.moveTo(cx, cy + 8); ctx.lineTo(cx, cy + 26);
    ctx.stroke(); ctx.restore();
  }

  for (const det of data.detections) {
    const kind = classifyDet(det);
    if (clear && kind !== 'person') continue;
    const [x1, y1, x2, y2] = det.bbox;
    const bx = x1 * w, by = y1 * h, bw = Math.max(24, (x2 - x1) * w), bh = Math.max(24, (y2 - y1) * h);
    const col =
      kind === 'flammable' || kind === 'no_helmet' ? SEMANTIC_COLORS.flammable
      : kind === 'non_flammable' ? SEMANTIC_COLORS.nonFlammable
      : kind === 'helmet_ok' ? SEMANTIC_COLORS.clear
      : kind === 'person' ? SEMANTIC_COLORS.brand : SEMANTIC_COLORS.unknown;
    ctx.save();
    roundedRectPath(ctx, bx, by, bw, bh, 10);
    ctx.fillStyle = hexToRgba(col, kind === 'flammable' ? 0.11 : 0.07); ctx.fill();
    if (kind === 'unknown' || kind === 'person') ctx.setLineDash([6, 4]);
    ctx.strokeStyle = col; ctx.lineWidth = kind === 'flammable' || kind === 'no_helmet' ? 2.2 : 1.75; ctx.stroke();
    ctx.setLineDash([]);
    const pillY = Math.max(10, Math.min(by > 32 ? by - 26 : by + 6, h - 68));
    const danger = kind === 'flammable' || kind === 'no_helmet';
    drawPillTag(ctx, bx, pillY, formatDetPill(det, kind, locale), danger ? 'rgba(215,0,21,0.94)' : 'rgba(20,20,22,0.88)', {
      borderColor: danger ? 'rgba(255,255,255,0.22)' : hexToRgba(col, 0.72), maxX: w - 8,
    });
    ctx.restore();
  }

  if (!clear && (data.sim_scenario === 'unknown_item' || data.v3_state === 'UNKNOWN_OBJ') && data.detections.length === 0) {
    const unk = obstacles.find((o) => o.kind === 'unknown_item');
    if (unk) {
      const { x, y, w: bw, h: bh } = unk.rect;
      ctx.save();
      roundedRectPath(ctx, x, y, bw, bh, 10);
      ctx.fillStyle = 'rgba(255,159,10,0.1)'; ctx.fill();
      ctx.setLineDash([6, 4]); ctx.strokeStyle = SEMANTIC_COLORS.unknown; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
      drawPillTag(ctx, x, Math.max(10, Math.min(y - 26, h - 68)),
        locale === 'zh' ? '认不出 · 需人看（基准差分 > 5%）' : 'Unknown · Needs Human (Diff > 5%)',
        'rgba(184,93,0,0.94)', { borderColor: 'rgba(255,255,255,0.22)', maxX: w - 8 });
      ctx.restore();
    }
  }

  if (!editing && topItem && !clear && w >= 360) drawFormulaBadge(ctx, roi, w, h, topItem, locale);
}
