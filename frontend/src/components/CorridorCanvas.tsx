import { memo, useEffect, useRef } from 'react';
import { useLocale } from '../i18n';
import type { OverlayMode, SentinelState, SimScenario } from '../types/sentinel';
import { drawCorridorArchitecture } from './corridor/architecture';
import {
  computeDetectionSignature,
  computeReticleExpand,
  drawDiffHeatmapOverlay,
  drawHudOverlay,
  isDiffAbstained,
  RETICLE_LOCK_MS,
} from './corridor/overlays';
import {
  clamp,
  getActiveTopItem,
  isLiveClear,
  lerp,
  resolveArucoId,
  resolvePresetKind,
  type Rect,
} from './corridor/primitives';
import {
  createIsoGrainTile,
  createOccludedPalmCanvas,
  createVignetteCanvas,
  drawDimLightVeil,
  renderScenarioProps,
} from './corridor/props';

export interface CorridorCanvasProps {
  data: SentinelState;
  overlay: OverlayMode;
  captureFlash?: number;
  /** @deprecated Retired mid-wall trapezoid; kept optional for prop compatibility. */
  zoneOverride?: [number, number, number, number] | null;
  /** @deprecated Kept optional for prop compatibility. */
  editingZone?: boolean;
}

const FLASH_MS = 340;
const EPS = 1e-3;
const readIsDarkTheme = () =>
  typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
const computeDpr = () =>
  Math.min(window.devicePixelRatio || 1, (navigator.hardwareConcurrency || 4) <= 4 ? 1.5 : 2);
const dampTo = (cur: number, target: number, f: number) => {
  const n = lerp(cur, target, f);
  return Math.abs(target - n) <= EPS ? target : n;
};

export const CorridorCanvas = memo(function CorridorCanvas({
  data,
  overlay,
  captureFlash = 0,
  zoneOverride = null,
  editingZone = false,
}: CorridorCanvasProps) {
  const { locale, t } = useLocale();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wakeRef = useRef<() => void>(() => {});
  const latestRef = useRef({
    data,
    overlay,
    locale,
    zoneOverride,
    editingZone,
    flashStartMs: 0,
    prevFlashCount: captureFlash,
    lockInStartMs: 0,
    prevDetSig: '',
  });

  // React 19-safe state, shutter flash, and 200ms critically-damped reticle lock-in trigger inside useEffect
  useEffect(() => {
    const s = latestRef.current;
    s.data = data;
    s.overlay = overlay;
    s.locale = locale;
    s.zoneOverride = zoneOverride;
    s.editingZone = editingZone;
    if (captureFlash !== s.prevFlashCount) {
      s.prevFlashCount = captureFlash;
      s.flashStartMs = performance.now();
    }
    const detSig = computeDetectionSignature(data);
    if (detSig !== s.prevDetSig) {
      s.prevDetSig = detSig;
      s.lockInStartMs = detSig.endsWith('|none') ? 0 : performance.now();
    }
    wakeRef.current();
  }, [data, overlay, locale, zoneOverride, editingZone, captureFlash]);

  useEffect(() => {
    const container = containerRef.current, canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let logicalW = Math.max(320, container.clientWidth || 800);
    let logicalH = Math.max(200, container.clientHeight || 600);
    let dpr = computeDpr();

    const archCanvas = document.createElement('canvas');
    const archCtx = archCanvas.getContext('2d', { alpha: false });
    let archKey = '';
    let archFloorFarY = logicalH * 0.61;
    let archLandmarks: Rect[] = [];
    let palmCache: { key: string; canvas: HTMLCanvasElement } | null = null;
    let vignetteCache: { key: string; canvas: HTMLCanvasElement } | null = null;
    let grainTile: HTMLCanvasElement | null = null;

    let smoothYaw = latestRef.current.data.gimbal.yaw;
    let smoothPitch = latestRef.current.data.gimbal.pitch;
    let smoothDim = latestRef.current.data.sim_scenario === 'dim_light' ? 1 : 0;
    const personState = { smoothX: 0.5 };

    let rafId = 0, resizeRafId = 0, timerId = 0, lastFrameMs = 0;
    let isVisible = !document.hidden, isIntersecting = true;
    let isDark = readIsDarkTheme();
    const motionMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = Boolean(motionMq?.matches);

    const cancelPending = () => {
      if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
      if (timerId) { window.clearTimeout(timerId); timerId = 0; }
    };

    const scheduleFrame = (delayMs = 0) => {
      if (!isVisible || !isIntersecting) return;
      if (delayMs <= 0) {
        if (timerId) { window.clearTimeout(timerId); timerId = 0; }
        if (!rafId) rafId = window.requestAnimationFrame(renderFrame);
        return;
      }
      if (rafId || timerId) return;
      timerId = window.setTimeout(() => {
        timerId = 0;
        if (isVisible && isIntersecting && !rafId) rafId = window.requestAnimationFrame(renderFrame);
      }, delayMs);
    };

    const syncSize = (): boolean => {
      logicalW = Math.max(320, container.clientWidth || 800);
      logicalH = Math.max(200, container.clientHeight || 600);
      dpr = computeDpr();
      const pw = Math.round(logicalW * dpr), ph = Math.round(logicalH * dpr);
      if (canvas.width === pw && canvas.height === ph) return false;
      canvas.width = pw;
      canvas.height = ph;
      archKey = '';
      palmCache = null;
      vignetteCache = null;
      return true;
    };

    const renderFrame = (nowMs: number) => {
      rafId = 0;
      if (!isVisible || !isIntersecting) { lastFrameMs = 0; return; }
      const {
        data: state,
        overlay: mode,
        locale: curLocale,
        editingZone: curEdit,
        flashStartMs,
        lockInStartMs,
      } = latestRef.current;

      const dt = lastFrameMs > 0 ? clamp((nowMs - lastFrameMs) * 0.001, 0, 0.1) : 1 / 60;
      lastFrameMs = nowMs;
      const damp = 1 - Math.exp(-9 * dt), timeSec = nowMs * 0.001;
      const activePreset = state.presets.find((p) => p.id === state.active_spot_id) ?? state.presets[0];
      const topItem = getActiveTopItem(state), liveClear = isLiveClear(state);

      const targetYaw = state.gimbal.yaw, targetPitch = state.gimbal.pitch;
      const targetDim = state.sim_scenario === 'dim_light' ? 1 : 0;
      if (reducedMotion) {
        smoothYaw = targetYaw;
        smoothPitch = targetPitch;
        smoothDim = targetDim;
      } else {
        smoothYaw = dampTo(smoothYaw, targetYaw, damp);
        smoothPitch = dampTo(smoothPitch, targetPitch, damp);
        smoothDim = dampTo(smoothDim, targetDim, damp);
      }

      const relYaw = clamp((smoothYaw - (activePreset?.yaw ?? 2048)) / 420, -0.85, 0.85);
      const relPitch = clamp((smoothPitch - (activePreset?.pitch ?? 2048)) / 360, -0.75, 0.75);
      const w = logicalW, h = logicalH, scenario: SimScenario = state.sim_scenario;
      const vpX =
        w * (0.5 + relYaw * 0.14 + clamp((smoothYaw - 2048) / 1800, -0.35, 0.35) * 0.05) +
        (scenario === 'unknown_spot' ? w * 0.08 : 0);
      const vpY = h * (0.39 + relPitch * 0.1);

      const presetKind = resolvePresetKind(state.active_spot_id, scenario);
      const arucoId = resolveArucoId(state.active_spot_id, activePreset?.aruco_id);
      const arucoHi =
        mode === 'hud' &&
        state.spot_match?.method === 'aruco' &&
        Boolean(state.spot_match.recognized_spot_id);

      // 1. Offscreen cached perspective corridor architecture + landmark bounds (keyed on theme)
      const nextKey = `${canvas.width}x${canvas.height}|${isDark ? 'd' : 'l'}|${Math.round(vpX * 2)}|${Math.round(vpY * 2)}|${Math.round(smoothDim * 20)}|${presetKind}|${arucoId}|${arucoHi ? 1 : 0}|${curLocale}`;
      if (archCtx && nextKey !== archKey) {
        if (archCanvas.width !== canvas.width || archCanvas.height !== canvas.height) {
          archCanvas.width = canvas.width;
          archCanvas.height = canvas.height;
        }
        archCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const layout = drawCorridorArchitecture(
          archCtx, w, h, vpX, vpY, presetKind, arucoId, arucoHi, smoothDim, curLocale, isDark
        );
        archFloorFarY = layout.floorFarY;
        archLandmarks = [];
        if (layout.arucoRect) archLandmarks.push(layout.arucoRect);
        if (layout.signRect) archLandmarks.push(layout.signRect);
        archKey = nextKey;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (archCtx && archKey) ctx.drawImage(archCanvas, 0, 0, w, h);
      else { ctx.fillStyle = isDark ? '#09090b' : '#141416'; ctx.fillRect(0, 0, w, h); }

      // 2. Guide 6 props + cached degradation & Leica optical corner vignette
      const obstacles = renderScenarioProps(ctx, state, w, h, vpX, archFloorFarY, relYaw, relPitch, timeSec, damp, personState, isDark, reducedMotion);
      if (smoothDim > 0.02) {
        if (!grainTile) grainTile = createIsoGrainTile();
        ctx.save(); ctx.globalAlpha = smoothDim;
        drawDimLightVeil(ctx, w, h, timeSec, grainTile, !reducedMotion, isDark);
        ctx.restore();
      }
      const sizeKey = `${w}x${h}`;
      if (scenario === 'occluded') {
        if (!palmCache || palmCache.key !== sizeKey) palmCache = { key: sizeKey, canvas: createOccludedPalmCanvas(w, h) };
        ctx.drawImage(palmCache.canvas, 0, 0, w, h);
      }
      if (!vignetteCache || vignetteCache.key !== sizeKey) vignetteCache = { key: sizeKey, canvas: createVignetteCanvas(w, h) };
      ctx.drawImage(vignetteCache.canvas, 0, 0, w, h);

      // 3. Critically-damped detection reticle lock-in (200ms +6px -> 0px cubic ease-out, zero overshoot)
      let reticleExpand = 0;
      let lockInActive = false;
      if (lockInStartMs > 0) {
        if (reducedMotion || mode !== 'hud') {
          latestRef.current.lockInStartMs = 0;
        } else {
          const lockElapsed = Math.max(0, nowMs - lockInStartMs);
          if (lockElapsed < RETICLE_LOCK_MS) {
            reticleExpand = computeReticleExpand(lockElapsed);
            lockInActive = true;
          } else {
            latestRef.current.lockInStartMs = 0;
          }
        }
      }

      // 4. Optical perimeter reticle + floor-only safety boundary + 2-pass collision-free tags
      if (mode === 'diff') {
        drawDiffHeatmapOverlay(ctx, w, h, vpX, archFloorFarY, state, obstacles, topItem, timeSec, curLocale, curEdit, reducedMotion);
      } else if (mode === 'hud') {
        drawHudOverlay(ctx, w, h, vpX, archFloorFarY, archLandmarks, state, obstacles, topItem, curLocale, curEdit, reticleExpand);
      }

      let flashActive = false;
      if (flashStartMs > 0) {
        if (reducedMotion) {
          latestRef.current.flashStartMs = 0;
        } else {
          const elapsed = Math.max(0, nowMs - flashStartMs);
          if (elapsed < FLASH_MS) {
            const p = elapsed / FLASH_MS;
            ctx.fillStyle = `rgba(255,255,255,${(1 - p) * (1 - p) * 0.45})`;
            ctx.fillRect(0, 0, w, h);
            flashActive = true;
          } else {
            latestRef.current.flashStartMs = 0;
          }
        }
      }

      // 5. Demand-driven rAF scheduler (settles to 0 fps / 0% CPU on static scenes & reduced motion)
      const settling =
        !reducedMotion &&
        (Math.abs(smoothYaw - targetYaw) > EPS ||
          Math.abs(smoothPitch - targetPitch) > EPS ||
          Math.abs(smoothDim - targetDim) > EPS);
      const activeMotion = !reducedMotion && (state.gimbal.moving || scenario === 'person');
      if (settling || flashActive || lockInActive || activeMotion) scheduleFrame(0);
      else if (mode === 'diff' && !liveClear && !reducedMotion && !isDiffAbstained(state) && obstacles.some((o) => o.kind !== 'person')) scheduleFrame(42);
      else if ((scenario === 'dim_light' || smoothDim > 0.02) && !reducedMotion) scheduleFrame(84);
      else lastFrameMs = 0;
    };

    const setActive = (vis: boolean, inter: boolean) => {
      isVisible = vis; isIntersecting = inter; lastFrameMs = 0;
      if (vis && inter) scheduleFrame(0); else cancelPending();
    };
    wakeRef.current = () => { if (isVisible && isIntersecting) scheduleFrame(0); };
    syncSize(); scheduleFrame(0);

    const ro = new ResizeObserver(() => {
      if (resizeRafId) return;
      resizeRafId = window.requestAnimationFrame(() => { resizeRafId = 0; if (syncSize()) scheduleFrame(0); });
    });
    ro.observe(container);
    const onVis = () => setActive(!document.hidden, isIntersecting);
    document.addEventListener('visibilitychange', onVis);
    const io = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((e) => setActive(isVisible, e[0]?.isIntersecting ?? true), { threshold: 0.01 })
      : null;
    io?.observe(container);
    const onMotion = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        latestRef.current.lockInStartMs = 0;
        latestRef.current.flashStartMs = 0;
        cancelPending();
      }
      lastFrameMs = 0;
      scheduleFrame(0);
    };
    if (motionMq) {
      if (typeof motionMq.addEventListener === 'function') motionMq.addEventListener('change', onMotion);
      else motionMq.addListener?.(onMotion);
    }
    const themeMo =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            const nextDark = readIsDarkTheme();
            if (nextDark !== isDark) {
              isDark = nextDark;
              archKey = '';
              scheduleFrame(0);
            }
          })
        : null;
    themeMo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      wakeRef.current = () => {};
      cancelPending();
      if (resizeRafId) window.cancelAnimationFrame(resizeRafId);
      ro.disconnect(); io?.disconnect(); themeMo?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      if (motionMq) {
        if (typeof motionMq.removeEventListener === 'function') motionMq.removeEventListener('change', onMotion);
        else motionMq.removeListener?.(onMotion);
      }
      for (const c of [archCanvas, palmCache?.canvas, vignetteCache?.canvas, grainTile]) {
        if (c) { c.width = 0; c.height = 0; }
      }
    };
  }, []);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#09090b]">
      <canvas
        ref={canvasRef}
        aria-label={t('楼道易燃物巡检实时预览画布', 'Corridor flammable patrol live preview canvas')}
        className="block h-full w-full"
      />
    </div>
  );
});

export default CorridorCanvas;
