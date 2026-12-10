import type { Locale } from '../../i18n';
import {
  drawArucoPlaque,
  drawWallSign,
  fillQuad,
  lerpPt,
  makeGrad,
  SEMANTIC_COLORS,
  tracePoly,
  type PresetArchKind,
  type Pt,
  type Rect,
} from './primitives';

export interface ArchLayout {
  floorFarY: number;
  backWall: Rect;
  arucoRect: Rect | null;
  signRect: Rect | null;
}

const TILE_DEPTHS = [0.08, 0.19, 0.33, 0.5, 0.7, 0.9];
const PANEL_DEPTHS = [0.16, 0.36, 0.6, 0.84];
const LED_SEGS: readonly (readonly [number, number])[] = [[0.1, 0.24], [0.36, 0.54], [0.68, 0.9]];

export function drawCorridorArchitecture(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vpX: number,
  vpY: number,
  presetKind: PresetArchKind,
  arucoId: number,
  arucoHighlight: boolean,
  dimFactor: number,
  locale: Locale,
  isDark = false
): ArchLayout {
  const bw = w * 0.38, bh = h * 0.4;
  const bx1 = vpX - bw * 0.5, bx2 = vpX + bw * 0.5;
  const by1 = vpY - bh * 0.45, by2 = vpY + bh * 0.55;
  const tl: Pt = { x: 0, y: 0 }, tr: Pt = { x: w, y: 0 }, bl: Pt = { x: 0, y: h }, br: Pt = { x: w, y: h };
  const btl: Pt = { x: bx1, y: by1 }, btr: Pt = { x: bx2, y: by1 }, bbl: Pt = { x: bx1, y: by2 }, bbr: Pt = { x: bx2, y: by2 };
  const isUnk = presetKind === 'unknown_spot';
  const ledPower = 1 - dimFactor * 0.88;

  // Theme-adaptive architectural palette (Daylight Studio vs Evening Charcoal Concrete)
  const ceilStops: readonly (readonly [number, string])[] = isDark
    ? isUnk
      ? [[0, '#22201d'], [1, '#181614']]
      : [[0, '#242934'], [0.6, '#1e222b'], [1, '#171a22']]
    : isUnk
      ? [[0, '#dcd8cf'], [1, '#c3beb4']]
      : [[0, '#eef1f5'], [0.65, '#dce2ea'], [1, '#c4ccd7']];

  const floorStops: readonly (readonly [number, string])[] = isDark
    ? isUnk
      ? [[0, '#181614'], [1, '#211e1b']]
      : [[0, '#151820'], [0.35, '#181b23'], [0.75, '#1e222c'], [1, '#191d26']]
    : isUnk
      ? [[0, '#a6a095'], [1, '#bfb8ac']]
      : [[0, '#a4adb8'], [0.35, '#bbc3cd'], [0.75, '#cad1da'], [1, '#b8c0ca']];

  const leftStops: readonly (readonly [number, string])[] = isDark
    ? isUnk
      ? [[0, '#282522'], [1, '#1b1917']]
      : [[0, '#2a303d'], [0.6, '#232833'], [1, '#1c202a']]
    : isUnk
      ? [[0, '#d5d0c7'], [1, '#b6b0a5']]
      : [[0, '#dce2e9'], [0.6, '#ccd3dc'], [1, '#b1bac6']];

  const rightStops: readonly (readonly [number, string])[] = isDark
    ? isUnk
      ? [[0, '#25221f'], [1, '#191715']]
      : [[0, '#272c38'], [0.6, '#202530'], [1, '#1a1e28']]
    : isUnk
      ? [[0, '#cfc9bf'], [1, '#afa99e']]
      : [[0, '#d5dce4'], [0.6, '#c4ccd6'], [1, '#abb4c1']];

  const backStops: readonly (readonly [number, string])[] = isDark
    ? isUnk
      ? [[0, '#22201d'], [1, '#1a1816']]
      : [[0, '#242936'], [1, '#1c202b']]
    : isUnk
      ? [[0, '#c7c2b8'], [1, '#b4afa4']]
      : [[0, '#c0c8d4'], [1, '#aeb8c6']];

  // 1. Ceiling & polished terrazzo floor
  fillQuad(ctx, [tl, tr, btr, btl], makeGrad(ctx, 0, 0, 0, by1, ceilStops));
  fillQuad(ctx, [bbl, bbr, br, bl], makeGrad(ctx, 0, by2, 0, h, floorStops));

  // Dampened terrazzo specular reflections, tile seams, and safety-lane edge stripes
  ctx.save();
  tracePoly(ctx, [bbl, bbr, br, bl]);
  ctx.clip();
  if (!isUnk && ledPower > 0.08) {
    // 3 dampened floor specular pools matching overhead recessed troffers
    for (let i = 0; i < LED_SEGS.length; i++) {
      const [d0, d1] = LED_SEGS[i];
      const dMid = (d0 + d1) * 0.5;
      const isEmerg = i === 1;
      const baseAlpha = isDark ? (isEmerg ? 0.095 : 0.08) : 0.14;
      const poolAlpha = (dimFactor > 0.5 ? (isEmerg ? 0.045 : 0.008) : baseAlpha) * (0.75 + dMid * 0.35);
      const fl = lerpPt(bbl, bl, dMid), fr = lerpPt(bbr, br, dMid);
      const cx = (fl.x + fr.x) * 0.5, cy = (fl.y + fr.y) * 0.5;
      const rx = (fr.x - fl.x) * 0.25, ry = Math.max(12, (h - by2) * (0.1 + dMid * 0.12));
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const refG = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1);
      refG.addColorStop(
        0,
        isDark
          ? `rgba(255, 232, 198, ${poolAlpha.toFixed(3)})`
          : `rgba(255, 251, 242, ${poolAlpha.toFixed(3)})`
      );
      refG.addColorStop(
        0.6,
        isDark
          ? `rgba(226, 232, 240, ${(poolAlpha * 0.28).toFixed(3)})`
          : `rgba(248, 250, 252, ${(poolAlpha * 0.32).toFixed(3)})`
      );
      refG.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = refG;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.09)' : 'rgba(71, 85, 105, 0.13)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const d of TILE_DEPTHS) {
    const fl = lerpPt(bbl, bl, d), fr = lerpPt(bbr, br, d);
    ctx.moveTo(fl.x, fl.y); ctx.lineTo(fr.x, fr.y);
  }
  for (let i = 1; i <= 5; i++) {
    const f = lerpPt(bbl, bbr, i / 6), n = lerpPt(bl, br, i / 6);
    ctx.moveTo(f.x, f.y); ctx.lineTo(n.x, n.y);
  }
  ctx.stroke();
  if (!isUnk) {
    const stripeCol = isDark ? 'rgba(217, 164, 38, 0.34)' : 'rgba(217, 164, 38, 0.48)';
    for (const [f0, n0] of [[0.085, 0.085], [0.903, 0.9]] as const) {
      fillQuad(
        ctx,
        [lerpPt(bbl, bbr, f0), lerpPt(bl, br, n0), lerpPt(bl, br, n0 + 0.015), lerpPt(bbl, bbr, f0 + 0.012)],
        stripeCol
      );
    }
  }
  ctx.restore();

  // 2. Left & right walls + scalloped warm-neutral ceiling troffer wall-wash cones
  fillQuad(ctx, [tl, btl, bbl, bl], makeGrad(ctx, 0, 0, bx1, 0, leftStops));
  fillQuad(ctx, [btr, tr, br, bbr], makeGrad(ctx, w, 0, bx2, 0, rightStops));

  drawWallWashCones(ctx, [tl, btl, bbl, bl], btl, tl, bbl, bl, dimFactor, ledPower, isDark);
  drawWallWashCones(ctx, [btr, tr, br, bbr], btr, tr, bbr, br, dimFactor, ledPower, isDark);

  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(51, 65, 85, 0.13)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const d of PANEL_DEPTHS) {
    const lt = lerpPt(btl, tl, d), lb = lerpPt(bbl, bl, d), rt = lerpPt(btr, tr, d), rb = lerpPt(bbr, br, d);
    ctx.moveTo(lt.x, lt.y); ctx.lineTo(lb.x, lb.y);
    ctx.moveTo(rt.x, rt.y); ctx.lineTo(rb.x, rb.y);
  }
  ctx.stroke();

  fillQuad(
    ctx,
    [bbl, lerpPt(bbl, btl, 0.06), lerpPt(bl, tl, 0.055), bl],
    isDark ? (isUnk ? '#141311' : '#11151d') : isUnk ? '#6b6760' : '#475569'
  );
  fillQuad(
    ctx,
    [bbr, lerpPt(bbr, btr, 0.06), lerpPt(br, tr, 0.055), br],
    isDark ? (isUnk ? '#12110f' : '#0f131a') : isUnk ? '#615d56' : '#3f4d61'
  );

  // Ceiling recessed linear LED troffers (warm-soft evening luminaires in Dark Mode)
  for (let i = 0; i < LED_SEGS.length; i++) {
    const [d0, d1] = LED_SEGS[i], isEmerg = i === 1;
    const baseStrip = isDark ? 0.72 : 0.94;
    const alpha = dimFactor > 0.5 ? (isEmerg ? 0.28 : 0.05) : baseStrip;
    const l0 = lerpPt(lerpPt(btl, btr, 0.38), lerpPt(tl, tr, 0.39), d0);
    const r0 = lerpPt(lerpPt(btl, btr, 0.62), lerpPt(tl, tr, 0.61), d0);
    const l1 = lerpPt(lerpPt(btl, btr, 0.38), lerpPt(tl, tr, 0.39), d1);
    const r1 = lerpPt(lerpPt(btl, btr, 0.62), lerpPt(tl, tr, 0.61), d1);
    const ledRgb = isDark ? '255,238,210' : '255,252,246';
    fillQuad(
      ctx,
      [l0, r0, r1, l1],
      `rgba(${ledRgb},${alpha})`,
      isDark ? 'rgba(148,163,184,0.22)' : 'rgba(148,163,184,0.34)'
    );
    if (ledPower > 0.15 || isEmerg) {
      const cx = (l0.x + r0.x + l1.x + r1.x) * 0.25, cy = (l0.y + r0.y + l1.y + r1.y) * 0.25;
      const rad = Math.max(24, (r1.x - l1.x) * (isDark ? 1.45 : 1.15));
      const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
      const glowA = dimFactor > 0.5 ? (isDark ? 0.08 : 0.11) : isDark ? 0.2 : 0.22;
      glow.addColorStop(0, `rgba(${ledRgb},${glowA})`);
      glow.addColorStop(1, `rgba(${ledRgb},0)`);
      ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 3. Back wall + soft 4-edge corner ambient occlusion
  ctx.fillStyle = makeGrad(ctx, bx1, by1, bx1, by2, backStops);
  ctx.fillRect(bx1, by1, bw, bh);
  const aoW = Math.max(10, bw * 0.085), aoH = Math.max(10, bh * 0.12);
  const aoScale = isDark ? 1.75 : 1;
  const aoRgb = isDark ? '4,6,12' : '15,23,42';
  for (const [x0, y0, x1, y1, rx, ry, rw, rh, a] of [
    [bx1, by1, bx1, by1 + aoH, bx1, by1, bw, aoH, 0.16],
    [bx1, by2, bx1, by2 - aoH, bx1, by2 - aoH, bw, aoH, 0.18],
    [bx1, by1, bx1 + aoW, by1, bx1, by1, aoW, bh, 0.15],
    [bx2, by1, bx2 - aoW, by1, bx2 - aoW, by1, aoW, bh, 0.15],
  ] as const) {
    ctx.fillStyle = makeGrad(ctx, x0, y0, x1, y1, [
      [0, `rgba(${aoRgb},${Math.min(0.45, a * aoScale).toFixed(3)})`],
      [1, `rgba(${aoRgb},0)`],
    ]);
    ctx.fillRect(rx, ry, rw, rh);
  }
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(51, 65, 85, 0.24)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx1, by1, bw, bh);

  // 4. Preset landmark (A stairwell, B fire exit, C static corridor end, or unknown)
  const backWall: Rect = { x: bx1, y: by1, w: bw, h: bh };
  const { arucoRect, signRect } = drawLandmark(
    ctx,
    backWall,
    { btl, btr, bbl, bbr, tl, tr, bl, br },
    vpX,
    presetKind,
    arucoId,
    arucoHighlight,
    locale,
    isDark
  );
  return { floorFarY: by2, backWall, arucoRect, signRect };
}

/** Scalloped warm-neutral ceiling troffer wall-wash cones clipped to each side wall. */
function drawWallWashCones(
  ctx: CanvasRenderingContext2D,
  wallQuad: readonly [Pt, Pt, Pt, Pt],
  farTop: Pt,
  nearTop: Pt,
  farBot: Pt,
  nearBot: Pt,
  dimFactor: number,
  ledPower: number,
  isDark: boolean
): void {
  if (ledPower <= 0.08 && dimFactor > 0.8) return;
  ctx.save();
  tracePoly(ctx, wallQuad);
  ctx.clip();
  for (let i = 0; i < LED_SEGS.length; i++) {
    const [d0, d1] = LED_SEGS[i];
    const dMid = (d0 + d1) * 0.5;
    const isEmerg = i === 1;
    const peak = dimFactor > 0.5 ? (isEmerg ? 0.045 : 0.008) : isDark ? 0.145 : 0.135;
    const pTop = lerpPt(farTop, nearTop, dMid);
    const pBot = lerpPt(farBot, nearBot, dMid);
    const p0 = lerpPt(farTop, nearTop, d0);
    const p1 = lerpPt(farTop, nearTop, d1);
    const wallH = Math.max(40, pBot.y - pTop.y);
    const rx = Math.max(24, Math.hypot(p1.x - p0.x, p1.y - p0.y) * 1.2);
    const ry = wallH * (isDark ? 0.68 : 0.62);
    const coneRgb = isDark ? '255, 232, 198' : '255, 250, 238';

    ctx.save();
    ctx.translate(pTop.x, pTop.y + wallH * 0.14);
    ctx.scale(rx, ry);
    const cone = ctx.createRadialGradient(0, -0.25, 0.04, 0, 0.1, 1);
    cone.addColorStop(0, `rgba(${coneRgb}, ${peak.toFixed(3)})`);
    cone.addColorStop(0.52, `rgba(${coneRgb}, ${(peak * 0.34).toFixed(3)})`);
    cone.addColorStop(1, `rgba(${coneRgb}, 0)`);
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.arc(0, 0.1, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function placePierMarker(
  ctx: CanvasRenderingContext2D,
  pierX: number,
  pierW: number,
  y: number,
  id: number,
  hi: boolean,
  isDark: boolean
): Rect {
  const size = Math.max(18, Math.min(28, Math.floor(pierW - 12)));
  const grid = Math.max(3, Math.floor(size / 6)) * 6;
  const outer = grid + Math.max(3, Math.round(grid * 0.15)) * 2;
  return drawArucoPlaque(ctx, pierX + Math.max(2, (pierW - outer) * 0.5), y, size, id, hi, isDark);
}

function drawHandrailWithBrackets(
  ctx: CanvasRenderingContext2D,
  a: Pt,
  b: Pt,
  railW: number,
  color: string,
  bracketTs: readonly number[],
  dropY: number,
  isDark: boolean
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = isDark ? 'rgba(4, 6, 12, 0.42)' : 'rgba(15, 23, 42, 0.22)';
  ctx.lineWidth = railW * 1.15;
  ctx.beginPath();
  ctx.moveTo(a.x + 2, a.y + dropY + 2);
  ctx.lineTo(b.x + 2, b.y + dropY + 2);
  ctx.stroke();

  for (const t of bracketTs) {
    const p = lerpPt(a, b, t);
    ctx.strokeStyle = isDark ? '#475569' : '#334155';
    ctx.lineWidth = Math.max(1.8, railW * 0.55);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + 1.5, p.y + dropY);
    ctx.stroke();
    ctx.fillStyle = isDark ? '#0f172a' : '#1e293b';
    ctx.beginPath();
    ctx.arc(p.x + 1.5, p.y + dropY, Math.max(1.8, railW * 0.58), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = railW;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.strokeStyle = isDark ? 'rgba(254, 240, 138, 0.36)' : 'rgba(254, 249, 195, 0.5)';
  ctx.lineWidth = Math.max(1, railW * 0.26);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y - railW * 0.22);
  ctx.lineTo(b.x, b.y - railW * 0.22);
  ctx.stroke();
  ctx.restore();
}

function drawLandmark(
  ctx: CanvasRenderingContext2D,
  back: Rect,
  c: { btl: Pt; btr: Pt; bbl: Pt; bbr: Pt; tl: Pt; tr: Pt; bl: Pt; br: Pt },
  vpX: number,
  kind: PresetArchKind,
  arucoId: number,
  hi: boolean,
  locale: Locale,
  isDark: boolean
): { arucoRect: Rect | null; signRect: Rect | null } {
  const { x: bx1, y: by1, w: bw, h: bh } = back;
  const by2 = by1 + bh, signH = Math.max(15, bh * 0.115);

  if (kind === 'stairwell') {
    const ow = bw * 0.56, oh = bh * 0.66, ox = vpX - ow * 0.5, oy = by2 - oh;
    ctx.fillStyle = isDark ? '#181c24' : '#7c8796';
    ctx.fillRect(ox - 4, oy - 4, ow + 8, oh + 4);
    ctx.fillStyle = makeGrad(
      ctx,
      ox,
      oy,
      ox,
      by2,
      isDark
        ? [[0, '#2c3342'], [0.55, '#222835'], [1, '#181c26']]
        : [[0, '#96a0ae'], [0.55, '#808b99'], [1, '#687382']]
    );
    ctx.fillRect(ox, oy, ow, oh);
    for (let i = 0; i < 7; i++) {
      const f = i / 7, sh = (oh * 0.68) / 7, sy = by2 - f * oh * 0.68, ins = f * ow * 0.14;
      const sx = ox + ins, sw = ow - ins * 1.15;
      ctx.fillStyle = isDark
        ? i % 2 === 0 ? '#3a4252' : '#343c4b'
        : i % 2 === 0 ? '#bac2cd' : '#b2bbc7';
      ctx.fillRect(sx, sy - sh, sw, sh * 0.34);
      ctx.fillStyle = isDark ? '#232936' : '#737f8e';
      ctx.fillRect(sx, sy - sh * 0.66, sw, sh * 0.66);
      ctx.fillStyle = isDark ? '#11151d' : '#334155';
      ctx.fillRect(sx, sy - sh * 0.72, sw, 1.4);
    }

    const signRect = drawWallSign(
      ctx,
      vpX,
      oy - signH - 8,
      bw * 0.38,
      signH,
      locale === 'zh' ? 'A 楼梯口' : 'A · STAIRWELL',
      '#244673',
      '#1E3A5F',
      '#F8FAFC',
      { borderColor: 'rgba(226, 232, 240, 0.26)', isDark }
    );

    drawHandrailWithBrackets(
      ctx,
      { x: ox + ow * 0.94, y: by2 - oh * 0.22 },
      { x: ox + ow * 0.7, y: oy + oh * 0.25 },
      Math.max(3.4, bw * 0.024),
      isDark ? '#d9a41a' : '#facc15',
      [0.24, 0.76],
      4.5,
      isDark
    );
    drawHandrailWithBrackets(
      ctx,
      lerpPt(c.bbr, c.btr, 0.44),
      lerpPt(c.br, c.tr, 0.44),
      3.6,
      isDark ? '#c69316' : '#eab308',
      [0.18, 0.52, 0.84],
      6,
      isDark
    );
    ctx.fillStyle = isDark ? '#b58414' : '#eab308';
    ctx.fillRect(ox, by2 - 3, ow, 3);
    const arucoRect = placePierMarker(ctx, bx1, ox - 4 - bx1, oy + oh * 0.24, arucoId, hi, isDark);
    return { arucoRect, signRect };
  }

  if (kind === 'fire_exit') {
    const dw = bw * 0.44, dh = bh * 0.64, dx = vpX - dw * 0.5, dy = by2 - dh;
    ctx.fillStyle = isDark ? '#141c24' : '#2c3d48';
    ctx.fillRect(dx - 4, dy - 4, dw + 8, dh + 4);
    ctx.fillStyle = makeGrad(
      ctx,
      dx,
      dy,
      dx + dw,
      dy + dh,
      isDark
        ? [[0, '#2e444f'], [0.55, '#233640'], [1, '#1a2931']]
        : [[0, '#44636f'], [0.55, '#37535e'], [1, '#2b434d']]
    );
    ctx.fillRect(dx, dy, dw, dh);
    ctx.fillStyle = isDark ? '#4a6b78' : '#8fb3be';
    ctx.fillRect(dx + dw * 0.68, dy + dh * 0.14, dw * 0.18, dh * 0.34);
    ctx.strokeStyle = isDark ? '#101a20' : '#1e2f38';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(dx + dw * 0.68, dy + dh * 0.14, dw * 0.18, dh * 0.34);
    const barY = dy + dh * 0.54, barH = Math.max(4.5, dh * 0.045);
    ctx.fillStyle = 'rgba(0,0,0,0.36)';
    ctx.fillRect(dx + dw * 0.1, barY + barH, dw * 0.8, 2);
    ctx.fillStyle = makeGrad(
      ctx,
      0,
      barY,
      0,
      barY + barH,
      isDark
        ? [[0, '#cbd5e1'], [0.5, '#94a3b8'], [1, '#64748b']]
        : [[0, '#f1f5f9'], [0.5, '#cbd5e1'], [1, '#94a3b8']]
    );
    ctx.fillRect(dx + dw * 0.1, barY, dw * 0.8, barH);

    const signRect = drawWallSign(
      ctx,
      vpX,
      dy - signH - 9,
      bw * 0.4,
      signH,
      locale === 'zh' ? 'B 出口门前' : 'B · FIRE EXIT',
      '#196438',
      '#14532D',
      '#F0FDF4',
      { borderColor: 'rgba(187, 247, 208, 0.3)', haloColor: SEMANTIC_COLORS.clear, radius: 3, isDark }
    );
    fillQuad(
      ctx,
      [
        lerpPt(lerpPt(c.btl, c.bbl, 0.26), lerpPt(c.tl, c.bl, 0.26), 0.44),
        lerpPt(lerpPt(c.btl, c.bbl, 0.26), lerpPt(c.tl, c.bl, 0.26), 0.22),
        lerpPt(lerpPt(c.btl, c.bbl, 0.72), lerpPt(c.tl, c.bl, 0.72), 0.22),
        lerpPt(lerpPt(c.btl, c.bbl, 0.72), lerpPt(c.tl, c.bl, 0.72), 0.44),
      ],
      isDark ? '#7f1d1d' : '#991b1b'
    );
    const arucoRect = placePierMarker(ctx, dx + dw + 4, bx1 + bw - (dx + dw + 4), dy + dh * 0.24, arucoId, hi, isDark);
    return { arucoRect, signRect };
  }

  if (kind === 'corridor_end') {
    const dw = bw * 0.46, dh = bh * 0.64, dx = vpX - dw * 0.5, dy = by2 - dh, pad = Math.max(4, bw * 0.028);
    ctx.fillStyle = isDark ? '#161b24' : '#334155';
    ctx.fillRect(dx - pad, dy - pad, dw + pad * 2, dh + pad);
    ctx.fillStyle = makeGrad(
      ctx,
      dx,
      dy,
      dx + dw,
      dy + dh * 0.2,
      isDark
        ? [[0, '#363f4e'], [0.26, '#4b5668'], [0.5, '#5b677c'], [0.76, '#434d5e'], [1, '#313947']]
        : [[0, '#94a3b8'], [0.24, '#cbd5e1'], [0.5, '#e2e8f0'], [0.76, '#b8c4d4'], [1, '#8d9cb0']]
    );
    ctx.fillRect(dx, dy, dw, dh);
    ctx.strokeStyle = isDark ? '#181e28' : '#334155';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(vpX, dy); ctx.lineTo(vpX, by2); ctx.stroke();

    const signRect = drawWallSign(
      ctx,
      vpX,
      dy - pad - signH - 6,
      bw * 0.4,
      signH,
      locale === 'zh' ? 'C 走廊尽头' : 'C · CORRIDOR END',
      '#323236',
      '#27272A',
      '#F5C451',
      { borderColor: 'rgba(245, 196, 81, 0.36)', isDark }
    );
    const arucoRect = placePierMarker(ctx, bx1, dx - pad - bx1, dy + dh * 0.24, arucoId, hi, isDark);
    return { arucoRect, signRect };
  }

  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 96, 88, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(vpX, by1 + bh * 0.08); ctx.lineTo(vpX, by2); ctx.stroke();
  return { arucoRect: null, signRect: null };
}
