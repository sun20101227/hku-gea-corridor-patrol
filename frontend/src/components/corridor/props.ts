import type { DetectionBox, SentinelState } from '../../types/sentinel';
import {
  clamp,
  fillQuad,
  lerp,
  makeGrad,
  roundedRectPath,
  tracePoly,
  type DrawnObstacle,
  type Pt,
  type Rect,
} from './primitives';

const SILHOUETTES: Record<'cardboard_boxes' | 'metal_chair' | 'unknown_item', readonly (readonly [number, number])[]> = {
  cardboard_boxes: [[0.04, 0.92], [0.04, 0.44], [0.19, 0.44], [0.19, 0.12], [0.65, 0.12], [0.65, 0.52], [0.92, 0.52], [0.92, 0.92]],
  metal_chair: [[0.23, 0.1], [0.75, 0.1], [0.76, 0.54], [0.86, 0.88], [0.74, 0.92], [0.68, 0.62], [0.26, 0.62], [0.16, 0.92], [0.14, 0.58]],
  unknown_item: [[0.1, 0.89], [0.12, 0.36], [0.46, 0.16], [0.84, 0.27], [0.9, 0.56], [0.87, 0.89]],
};

export function traceObstacleSilhouette(ctx: CanvasRenderingContext2D, obs: DrawnObstacle): void {
  const kind = obs.kind === 'person' ? 'unknown_item' : obs.kind;
  const { x, y, w, h } = obs.rect;
  tracePoly(ctx, SILHOUETTES[kind].map(([nx, ny]) => ({ x: x + w * nx, y: y + h * ny })));
}

function resolveAnchor(dets: DetectionBox[], pred: (d: DetectionBox) => boolean, w: number, h: number, fb: Rect): Rect {
  const m = dets.find(pred);
  if (!m) return fb;
  const rw = (m.bbox[2] - m.bbox[0]) * w, rh = (m.bbox[3] - m.bbox[1]) * h;
  return rw < 28 || rh < 28 ? fb : { x: m.bbox[0] * w, y: m.bbox[1] * h, w: rw, h: rh };
}

function softEllipseShadow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  innerAlpha: number
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(rx, ry);
  const g = ctx.createRadialGradient(0, 0, 0.08, 0, 0, 1);
  g.addColorStop(0, `rgba(12, 18, 30, ${innerAlpha})`);
  g.addColorStop(0.55, `rgba(15, 23, 42, ${(innerAlpha * 0.42).toFixed(3)})`);
  g.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCardboardBoxes(ctx: CanvasRenderingContext2D, rect: Rect, vpX: number, isDark: boolean): void {
  const { x, y, w, h } = rect;
  ctx.save();

  // Grounded footprint shadow under base boxes + tight floor contact crease
  softEllipseShadow(ctx, x + w * 0.34, y + h * 0.93, w * 0.35, h * 0.085, isDark ? 0.54 : 0.36);
  softEllipseShadow(ctx, x + w * 0.72, y + h * 0.93, w * 0.25, h * 0.075, isDark ? 0.5 : 0.34);

  const drawBox = (bx: number, by: number, bw: number, bh: number, dy: number, warm: boolean) => {
    const rawDx = (vpX - (bx + bw * 0.5)) * 0.2;
    const dir = rawDx >= 0 ? 1 : -1;
    const dx = dir * clamp(Math.abs(rawDx) + bw * 0.05, bw * 0.07, bw * 0.22);
    const sx = dir > 0 ? bx + bw : bx;

    // 1. Shaded side face (darkest value in top/front/side hierarchy)
    const sideStops: readonly (readonly [number, string])[] = isDark
      ? dir > 0
        ? warm ? [[0, '#724f2c'], [1, '#583b1f']] : [[0, '#664626'], [1, '#4e341b']]
        : warm ? [[0, '#7c5731'], [1, '#614223']] : [[0, '#6f4d2b'], [1, '#563a1f']]
      : dir > 0
        ? warm ? [[0, '#92673a'], [1, '#75502b']] : [[0, '#845c33'], [1, '#684624']]
        : warm ? [[0, '#9e7142'], [1, '#805931']] : [[0, '#8f653a'], [1, '#734f2a']];
    fillQuad(
      ctx,
      [{ x: sx, y: by }, { x: sx + dx, y: by - dy }, { x: sx + dx, y: by + bh - dy }, { x: sx, y: by + bh }],
      makeGrad(ctx, sx, by, sx + dx, by + bh, sideStops),
      isDark ? 'rgba(18, 12, 6, 0.45)' : 'rgba(62, 38, 16, 0.28)'
    );

    // 2. Overhead-lit top face (brightest value)
    const topStops: readonly (readonly [number, string])[] = isDark
      ? warm ? [[0, '#c69b6b'], [1, '#b18454']] : [[0, '#b98e5f'], [1, '#a3784a']]
      : warm ? [[0, '#e7c395'], [1, '#d7ac78']] : [[0, '#dbb382'], [1, '#ca9d68']];
    fillQuad(
      ctx,
      [{ x: bx, y: by }, { x: bx + dx, y: by - dy }, { x: bx + bw + dx, y: by - dy }, { x: bx + bw, y: by }],
      makeGrad(ctx, bx, by - dy, bx, by, topStops),
      isDark ? 'rgba(24, 15, 6, 0.38)' : 'rgba(72, 46, 20, 0.24)'
    );

    // 3. Mid-value front face with vertical light falloff + crisp top ridge catchlight
    const frontStops: readonly (readonly [number, string])[] = isDark
      ? warm ? [[0, '#a67b4d'], [1, '#8b6238']] : [[0, '#996f43'], [1, '#7f5831']]
      : warm ? [[0, '#cc9e69'], [1, '#b1804c']] : [[0, '#be905c'], [1, '#a27241']];
    ctx.fillStyle = makeGrad(ctx, bx, by, bx, by + bh, frontStops);
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = isDark ? 'rgba(255, 236, 206, 0.2)' : 'rgba(255, 245, 226, 0.28)';
    ctx.fillRect(bx + 1, by + 0.5, Math.max(0, bw - 2), 1);
    ctx.strokeStyle = isDark ? 'rgba(24, 14, 6, 0.48)' : 'rgba(66, 42, 18, 0.36)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, by, bw, bh);

    // Translucent packing tape & shipping barcode sticker
    fillQuad(
      ctx,
      [
        { x: bx + bw * 0.43, y: by }, { x: bx + bw * 0.57, y: by },
        { x: bx + bw * 0.57 + dx, y: by - dy }, { x: bx + bw * 0.43 + dx, y: by - dy },
      ],
      isDark ? 'rgba(230, 204, 162, 0.42)' : 'rgba(244, 224, 185, 0.54)'
    );
    ctx.fillStyle = isDark ? 'rgba(230, 204, 162, 0.38)' : 'rgba(244, 224, 185, 0.5)';
    ctx.fillRect(bx + bw * 0.43, by, bw * 0.14, bh * 0.22);
    const lw = bw * 0.25, lh = bh * 0.19;
    ctx.fillStyle = isDark ? '#d8dfe8' : '#f8fafc';
    ctx.fillRect(bx + bw * 0.1, by + bh * 0.16, lw, lh);
    ctx.fillStyle = '#1e293b';
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(bx + bw * 0.12 + i * lw * 0.19, by + bh * 0.21, Math.max(1.2, lw * 0.08), lh * 0.52);
    }
  };

  const lX = x + w * 0.04, lY = y + h * 0.44, lW = w * 0.52, lH = h * 0.48;
  drawBox(lX, lY, lW, lH, h * 0.09, true);

  const rX = x + w * 0.52, rY = y + h * 0.54, rW = w * 0.38, rH = h * 0.38;
  const seamAoW = Math.max(6, w * 0.06);
  ctx.fillStyle = makeGrad(ctx, rX - seamAoW, rY, rX, rY, [
    [0, 'rgba(18, 12, 6, 0)'],
    [1, isDark ? 'rgba(10, 6, 3, 0.48)' : 'rgba(28, 18, 8, 0.32)'],
  ]);
  ctx.fillRect(rX - seamAoW, rY, seamAoW, rH);

  drawBox(rX, rY, rW, rH, h * 0.075, false);

  const tX = x + w * 0.19, tY = y + h * 0.14, tW = w * 0.42, tH = h * 0.32;
  const underAoH = Math.max(6, h * 0.075);
  ctx.fillStyle = makeGrad(ctx, tX, tY + tH - 2, tX, tY + tH + underAoH, [
    [0, isDark ? 'rgba(10, 6, 3, 0.56)' : 'rgba(24, 15, 6, 0.42)'],
    [0.45, isDark ? 'rgba(12, 8, 4, 0.24)' : 'rgba(24, 15, 6, 0.18)'],
    [1, 'rgba(24, 15, 6, 0)'],
  ]);
  ctx.fillRect(tX - 2, tY + tH - 2, tW + w * 0.08, underAoH);

  drawBox(tX, tY, tW, tH, h * 0.075, true);

  ctx.fillStyle = isDark ? 'rgba(4, 6, 12, 0.54)' : 'rgba(15, 23, 42, 0.34)';
  ctx.fillRect(lX, lY + lH - 0.5, lW, 2);
  ctx.fillRect(rX, rY + rH - 0.5, rW, 2);
  ctx.restore();
}

function drawMetalChair(ctx: CanvasRenderingContext2D, rect: Rect, isDark: boolean): void {
  const { x, y, w, h } = rect, tubeW = Math.max(3.4, w * 0.036);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const topL: Pt = { x: x + w * 0.24, y: y + h * 0.1 }, topR: Pt = { x: x + w * 0.74, y: y + h * 0.1 };
  const fFL: Pt = { x: x + w * 0.16, y: y + h * 0.92 }, fFR: Pt = { x: x + w * 0.76, y: y + h * 0.92 };
  const fBL: Pt = { x: x + w * 0.34, y: y + h * 0.87 }, fBR: Pt = { x: x + w * 0.86, y: y + h * 0.87 };
  const sBL: Pt = { x: x + w * 0.23, y: y + h * 0.51 }, sBR: Pt = { x: x + w * 0.73, y: y + h * 0.51 };
  const sFL: Pt = { x: x + w * 0.18, y: y + h * 0.6 }, sFR: Pt = { x: x + w * 0.75, y: y + h * 0.6 };

  // Soft under-seat diffused shadow (replaces floating single oval)
  softEllipseShadow(ctx, x + w * 0.51, y + h * 0.89, w * 0.32, h * 0.065, isDark ? 0.3 : 0.15);

  // 4 grounded leg-contact shadow points directly beneath each rubber foot
  const capR = Math.max(2.5, tubeW * 0.54);
  for (const pt of [fFL, fFR, fBL, fBR]) {
    softEllipseShadow(ctx, pt.x + 1, pt.y + 1.5, capR * 4.2, capR * 1.6, isDark ? 0.44 : 0.25);
    ctx.fillStyle = isDark ? 'rgba(4, 6, 12, 0.7)' : 'rgba(9, 13, 22, 0.5)';
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y + 1, capR * 1.85, capR * 0.75, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = isDark ? '#5b687c' : '#64748b';
  ctx.lineWidth = tubeW * 0.9;
  ctx.beginPath();
  ctx.moveTo(sFL.x + w * 0.03, sFL.y); ctx.lineTo(fBL.x, fBL.y);
  ctx.moveTo(sFR.x - w * 0.02, sFR.y); ctx.lineTo(fBR.x, fBR.y);
  ctx.moveTo(lerp(fFL.x, topL.x, 0.2), lerp(fFL.y, topL.y, 0.2));
  ctx.lineTo(lerp(fFR.x, topR.x, 0.2), lerp(fFR.y, topR.y, 0.2));
  ctx.stroke();

  ctx.strokeStyle = makeGrad(
    ctx,
    x,
    y,
    x + w,
    y + h,
    isDark
      ? [[0, '#cbd5e1'], [0.5, '#7c8aa0'], [1, '#aebacc']]
      : [[0, '#e2e8f0'], [0.5, '#94a3b8'], [1, '#cbd5e1']]
  );
  ctx.lineWidth = tubeW;
  ctx.beginPath();
  ctx.moveTo(fFL.x, fFL.y);
  ctx.lineTo(topL.x, topL.y);
  ctx.quadraticCurveTo(x + w * 0.49, y + h * 0.06, topR.x, topR.y);
  ctx.lineTo(fFR.x, fFR.y);
  ctx.stroke();

  roundedRectPath(ctx, topL.x + w * 0.03, topL.y + h * 0.05, topR.x - topL.x - w * 0.06, h * 0.23, 5);
  ctx.fillStyle = makeGrad(
    ctx,
    topL.x,
    topL.y,
    topR.x,
    topL.y + h * 0.23,
    isDark
      ? [[0, '#b8c4d4'], [0.45, '#94a3b8'], [0.65, '#d5dee9'], [1, '#6f7e94']]
      : [[0, '#e2e8f0'], [0.45, '#cbd5e1'], [0.65, '#f8fafc'], [1, '#94a3b8']]
  );
  ctx.fill();
  ctx.strokeStyle = isDark ? '#475569' : '#64748b';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  fillQuad(
    ctx,
    [sBL, sBR, sFR, sFL],
    makeGrad(
      ctx,
      sBL.x,
      sBL.y,
      sFR.x,
      sFR.y,
      isDark
        ? [[0, '#9aa8bc'], [0.5, '#cfd8e4'], [1, '#6d7c92']]
        : [[0, '#cbd5e1'], [0.5, '#f1f5f9'], [1, '#94a3b8']]
    ),
    isDark ? '#334155' : '#475569',
    1.3
  );

  ctx.fillStyle = '#111318';
  for (const pt of [fFL, fFR, fBL, fBR]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, capR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawUnknownCrate(ctx: CanvasRenderingContext2D, rect: Rect, isDark: boolean): void {
  const { x, y, w, h } = rect;
  ctx.save();
  softEllipseShadow(ctx, x + w * 0.49, y + h * 0.91, w * 0.44, h * 0.085, isDark ? 0.56 : 0.36);
  // Neutral architectural tarped crate (zero purple blob, zero giant "?")
  traceObstacleSilhouette(ctx, { rect, kind: 'unknown_item' });
  ctx.fillStyle = makeGrad(
    ctx,
    x,
    y,
    x + w,
    y + h,
    isDark
      ? [[0, '#736f67'], [0.48, '#55524b'], [1, '#3b3934']]
      : [[0, '#858077'], [0.48, '#66625a'], [1, '#494640']]
  );
  ctx.fill();
  ctx.strokeStyle = isDark ? 'rgba(226, 222, 214, 0.26)' : 'rgba(226, 222, 214, 0.34)';
  ctx.lineWidth = 1.3;
  ctx.stroke();
  fillQuad(
    ctx,
    [
      { x: x + w * 0.16, y: y + h * 0.34 }, { x: x + w * 0.48, y: y + h * 0.18 },
      { x: x + w * 0.8, y: y + h * 0.28 }, { x: x + w * 0.56, y: y + h * 0.44 },
    ],
    isDark ? 'rgba(255, 240, 214, 0.1)' : 'rgba(255, 252, 245, 0.12)'
  );
  ctx.strokeStyle = isDark ? 'rgba(18, 20, 24, 0.78)' : 'rgba(30, 32, 36, 0.65)';
  ctx.lineWidth = Math.max(3, w * 0.032);
  ctx.beginPath();
  ctx.moveTo(x + w * 0.12, y + h * 0.58); ctx.lineTo(x + w * 0.88, y + h * 0.51);
  ctx.moveTo(x + w * 0.47, y + h * 0.19); ctx.lineTo(x + w * 0.52, y + h * 0.88);
  ctx.stroke();
  roundedRectPath(ctx, x + w * 0.44, y + h * 0.49, w * 0.12, h * 0.08, 2);
  ctx.fillStyle = '#94a3b8';
  ctx.fill();
  ctx.restore();
}

function drawWalkingPerson(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  timeSec: number,
  facingRight: boolean,
  isDark: boolean,
  reducedMotion: boolean
): void {
  const h = rect.h;
  const stride = reducedMotion ? 0.16 : Math.sin(timeSec * 4.6);
  const bob = reducedMotion ? 0 : Math.abs(Math.cos(timeSec * 4.6)) * h * 0.02;
  const headR = h * 0.088, headY = headR + h * 0.03, shY = headY + headR + h * 0.045, hipY = h * 0.54;
  ctx.save();
  ctx.translate(rect.x + rect.w * 0.5, rect.y + bob);
  ctx.scale(facingRight ? 1 : -1, 1);
  ctx.lineCap = 'round';
  softEllipseShadow(ctx, 0, h * 0.96 - bob, h * 0.17, h * 0.042, isDark ? 0.52 : 0.34);
  ctx.strokeStyle = isDark ? '#475569' : '#334155'; ctx.lineWidth = Math.max(5, h * 0.055);
  ctx.beginPath(); ctx.moveTo(-h * 0.01, shY + h * 0.02); ctx.lineTo(-stride * h * 0.12, hipY + h * 0.02); ctx.stroke();
  ctx.strokeStyle = isDark ? '#334155' : '#1e293b'; ctx.lineWidth = Math.max(6, h * 0.07);
  ctx.beginPath(); ctx.moveTo(-h * 0.01, hipY); ctx.lineTo(-stride * h * 0.11, h * 0.76); ctx.lineTo(-stride * h * 0.16, h * 0.94 - bob); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-h * 0.075, shY); ctx.quadraticCurveTo(0, shY - h * 0.03, h * 0.08, shY + h * 0.01);
  ctx.lineTo(h * 0.065, hipY + h * 0.04); ctx.lineTo(-h * 0.07, hipY + h * 0.04); ctx.closePath();
  ctx.fillStyle = isDark ? '#3b485c' : '#1e293b'; ctx.fill();
  ctx.strokeStyle = isDark ? '#283344' : '#0f172a'; ctx.lineWidth = Math.max(6.5, h * 0.072);
  ctx.beginPath(); ctx.moveTo(h * 0.01, hipY); ctx.lineTo(stride * h * 0.13, h * 0.76); ctx.lineTo(stride * h * 0.17, h * 0.94 - bob); ctx.stroke();
  ctx.beginPath(); ctx.arc(h * 0.01, headY, headR, 0, Math.PI * 2); ctx.fillStyle = isDark ? '#3b485c' : '#1e293b'; ctx.fill();
  ctx.restore();
}

export function renderScenarioProps(
  ctx: CanvasRenderingContext2D,
  state: SentinelState,
  w: number,
  h: number,
  vpX: number,
  floorFarY: number,
  relYaw: number,
  relPitch: number,
  timeSec: number,
  damp: number,
  personState: { smoothX: number },
  isDark = false,
  reducedMotion = false
): DrawnObstacle[] {
  const obstacles: DrawnObstacle[] = [];
  const px = relYaw * w * 0.04, py = relPitch * h * 0.035, sc = state.sim_scenario;

  if (sc === 'hard_shadow') {
    fillQuad(
      ctx,
      [{ x: w * 0.16, y: floorFarY }, { x: w * 0.56, y: floorFarY }, { x: w * 0.92, y: h }, { x: w * 0.38, y: h }],
      isDark ? 'rgba(255,232,190,0.12)' : 'rgba(255,248,220,0.28)'
    );
    fillQuad(
      ctx,
      [{ x: 0, y: floorFarY * 0.62 }, { x: w * 0.28, y: floorFarY }, { x: w * 0.54, y: h }, { x: 0, y: h }],
      isDark ? 'rgba(4,8,16,0.52)' : 'rgba(15,24,44,0.42)'
    );
  } else if (sc === 'cardboard_boxes' || sc === 'box' || sc === 'ebike') {
    const rect = resolveAnchor(state.detections, (d) => d.category === 'flammable' || d.category === 'ebike', w, h, { x: w * 0.34 + px, y: h * 0.5 + py, w: w * 0.31, h: h * 0.36 });
    drawCardboardBoxes(ctx, rect, vpX, isDark); obstacles.push({ rect, kind: 'cardboard_boxes' });
  } else if (sc === 'metal_chair' || sc === 'bicycle') {
    const rect = resolveAnchor(state.detections, (d) => d.category === 'non_flammable' || d.category === 'bicycle', w, h, { x: w * 0.35 + px, y: h * 0.49 + py, w: w * 0.3, h: h * 0.37 });
    drawMetalChair(ctx, rect, isDark); obstacles.push({ rect, kind: 'metal_chair' });
  } else if (sc === 'mixed_compare') {
    const bRect = resolveAnchor(state.detections, (d) => d.category === 'flammable', w, h, { x: w * 0.21 + px, y: h * 0.51 + py, w: w * 0.26, h: h * 0.34 });
    const cRect = resolveAnchor(state.detections, (d) => d.category === 'non_flammable', w, h, { x: w * 0.53 + px, y: h * 0.51 + py, w: w * 0.26, h: h * 0.34 });
    drawCardboardBoxes(ctx, bRect, vpX, isDark); drawMetalChair(ctx, cRect, isDark);
    obstacles.push({ rect: bRect, kind: 'cardboard_boxes' }, { rect: cRect, kind: 'metal_chair' });
  } else if (sc === 'unknown_item') {
    const rect: Rect = { x: w * 0.34 + px, y: h * 0.5 + py, w: w * 0.31, h: h * 0.36 };
    drawUnknownCrate(ctx, rect, isDark); obstacles.push({ rect, kind: 'unknown_item' });
  } else if (sc === 'person') {
    const det = state.detections.find((d) => d.category === 'person');
    const targetX = det
      ? (det.bbox[0] + det.bbox[2]) * 0.5
      : reducedMotion
        ? 0.5
        : 0.5 + Math.sin(timeSec * 0.85) * 0.21;
    const pw = det ? Math.max(h * 0.16, (det.bbox[2] - det.bbox[0]) * w) : h * 0.22;
    const ph = det ? Math.max(h * 0.32, (det.bbox[3] - det.bbox[1]) * h) : h * 0.46;
    const prevX = personState.smoothX;
    personState.smoothX = reducedMotion ? targetX : lerp(personState.smoothX, targetX, damp);
    const right = reducedMotion
      ? true
      : Math.abs(personState.smoothX - prevX) > 2e-4
        ? personState.smoothX >= prevX
        : Math.cos(timeSec * 0.85) >= 0;
    const rect: Rect = { x: personState.smoothX * w - pw * 0.5, y: det ? det.bbox[1] * h : h * 0.42, w: pw, h: ph };
    drawWalkingPerson(ctx, rect, timeSec, right, isDark, reducedMotion); obstacles.push({ rect, kind: 'person' });
  }
  return obstacles;
}

function featheredEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number, cy: number, rx: number, ry: number, rot: number, c0: string, c1: string, c2: string
): void {
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(rot); ctx.scale(rx, ry);
  const g = ctx.createRadialGradient(0, 0, 0.32, 0, 0, 1);
  g.addColorStop(0, c0); g.addColorStop(0.68, c1); g.addColorStop(1, c2);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Offscreen radial-gradient occluded palm cache (zero Gaussian blur passes). */
export function createOccludedPalmCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.fillStyle = 'rgba(18,16,18,0.28)'; ctx.fillRect(0, 0, w, h);
  for (const [bx, by, br, col] of [
    [w * 0.88, h * 0.14, w * 0.085, 'rgba(255,244,214,0.22)'],
    [w * 0.78, h * 0.09, w * 0.055, 'rgba(226,232,240,0.18)'],
    [w * 0.93, h * 0.28, w * 0.05, 'rgba(241,245,249,0.16)'],
  ] as const) {
    const g = ctx.createRadialGradient(bx, by, 1, bx, by, br);
    g.addColorStop(0, col); g.addColorStop(0.65, col); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
  }
  const shapes: readonly (readonly [number, number, number, number, number])[] = [
    [w * 0.38, h * 0.66, w * 0.56, h * 0.6, -0.22], [w * 0.16, h * 0.18, w * 0.18, h * 0.38, -0.18],
    [w * 0.36, h * 0.13, w * 0.17, h * 0.4, -0.05], [w * 0.55, h * 0.18, w * 0.16, h * 0.39, 0.14],
    [w * 0.71, h * 0.34, w * 0.15, h * 0.35, 0.38], [w * 0.8, h * 0.62, w * 0.18, h * 0.25, 0.72],
  ];
  for (const [cx, cy, rx, ry, rot] of shapes) featheredEllipse(ctx, cx + 8, cy - 5, rx * 1.12, ry * 1.12, rot, 'rgba(92,46,36,0.44)', 'rgba(92,46,36,0.18)', 'rgba(92,46,36,0)');
  for (const [cx, cy, rx, ry, rot] of shapes) featheredEllipse(ctx, cx - 4, cy + 6, rx, ry, rot, 'rgba(10,10,13,0.96)', 'rgba(14,13,16,0.78)', 'rgba(14,13,16,0)');
  return c;
}

export function createIsoGrainTile(): HTMLCanvasElement {
  const size = 128, c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const img = ctx.createImageData(size, size), d = img.data;
  let s = 1337;
  for (let i = 0; i < d.length; i += 4) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const v = 160 + ((s >>> 24) & 95);
    d[i] = v; d[i + 1] = v + 4; d[i + 2] = Math.min(255, v + 12); d[i + 3] = ((s >>> 16) & 31) < 11 ? 26 : 0;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function drawDimLightVeil(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  timeSec: number,
  tile: HTMLCanvasElement,
  animate: boolean,
  isDark = false
): void {
  ctx.save();
  ctx.fillStyle = isDark ? 'rgba(4,6,12,0.68)' : 'rgba(6,9,16,0.76)';
  ctx.fillRect(0, 0, w, h);
  const pat = ctx.createPattern(tile, 'repeat');
  if (pat) {
    const seed = animate ? Math.floor(timeSec * 12) : 0;
    const ox = (seed * 37) % 128, oy = (seed * 61) % 128;
    ctx.translate(-ox, -oy); ctx.fillStyle = pat; ctx.fillRect(ox, oy, w + 128, h + 128);
  }
  ctx.restore();
}

/** Whisper-subtle Leica wide-angle optical lens corner vignette (0% -> 18% edge darkening). */
export function createVignetteCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const g = ctx.createRadialGradient(
    w * 0.5,
    h * 0.5,
    Math.min(w, h) * 0.34,
    w * 0.5,
    h * 0.5,
    Math.hypot(w, h) * 0.54
  );
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.025)');
  g.addColorStop(0.82, 'rgba(0,0,0,0.095)');
  g.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  return c;
}
