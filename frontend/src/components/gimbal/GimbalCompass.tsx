import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, Lock } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { useReducedMotion } from '../../motion';
import type { PresetSpot } from '../../types/sentinel';
import {
  PITCH_MAX,
  PITCH_MIN,
  PITCH_SPAN,
  SERVO_CENTER,
  SERVO_MAX,
  SERVO_MIN,
  clamp,
  clampDragSeam,
  describeAzimuthArc,
  formatSignedDeg,
  getSpotStateVisual,
  padOffsetToTicks,
  projectPoseToPad,
  unwrapAngleDeg,
} from './gimbalMath';

export interface GimbalCompassProps {
  yaw: number;
  pitch: number;
  yawDeg: number;
  pitchDeg: number;
  moving: boolean;
  torqueEnabled: boolean;
  autoPatrolActive?: boolean;
  presets: PresetSpot[];
  activeSpotId: string;
  onMoveGimbal: (yaw?: number, pitch?: number) => void;
}

/* ============================================================================
   Apple Watch Ultra Precision Azimuth-Elevation Dial Geometry (viewBox 292×292)
   Equalized ~14-unit cardinal label halo around R_BEZEL = 104 (zero tick clash).
   ============================================================================ */
const DIAL_SIZE = 292;
const CX = 146;
const CY = 146;
const R_BEZEL = 104;
const R_TICK_OUT = 100;
const R_RING = 84;
const R_TAG = 72;
const R_PAD = 61;
const R_PAD_USABLE = 53;

/* Apple Control Center Vertical Pitch Bar (clear >=3px gap between 22×12 thumb & ticks/labels) */
const P_VIEW_W = 64;
const P_VIEW_H = 196;
const P_TRACK_X = 22;
const P_TOP = 14;
const P_BOTTOM = 182;
const P_MID = (P_TOP + P_BOTTOM) / 2;
const P_HALF = (P_BOTTOM - P_TOP) / 2;
const P_TRACK_LEFT_PCT = ((P_TRACK_X / P_VIEW_W) * 100).toFixed(3);

/* Matching Apple Control Center Horizontal Yaw Bar (-180°..0°..+180°, 12×22 vertical thumb) */
const Y_VIEW_W = 264;
const Y_VIEW_H = 40;
const Y_LEFT = 16;
const Y_RIGHT = 248;
const Y_MID = (Y_LEFT + Y_RIGHT) / 2;
const Y_HALF = (Y_RIGHT - Y_LEFT) / 2;
const Y_TRACK_Y = 12;
const Y_TRACK_TOP_PCT = ((Y_TRACK_Y / Y_VIEW_H) * 100).toFixed(3);

const DRAG_THRESHOLD_PX = 4;
const LATCH_DURATION_MS = 1800;
const LATCH_CONVERGE_TICKS = 25;

interface PoseLatch {
  yaw: number;
  pitch: number;
  untilMs: number;
}

function GimbalCompassInner({
  yaw,
  pitch,
  yawDeg,
  pitchDeg,
  torqueEnabled,
  autoPatrolActive = false,
  presets,
  activeSpotId,
  onMoveGimbal,
}: GimbalCompassProps) {
  const uid = useId().replace(/:/g, '');
  const { t } = useLocale();
  const reducedMotion = useReducedMotion();
  const { isWriteLocked, openSignIn } = useAuth();

  const dialSvgRef = useRef<SVGSVGElement | null>(null);
  const pitchSvgRef = useRef<SVGSVGElement | null>(null);
  const yawSvgRef = useRef<SVGSVGElement | null>(null);
  const hoverGroupRef = useRef<SVGGElement | null>(null);
  const hoverBadgeRef = useRef<HTMLSpanElement | null>(null);
  const yawTitleRef = useRef<HTMLSpanElement | null>(null);
  const hoverYawRef = useRef<HTMLSpanElement | null>(null);
  const hoverPitchRef = useRef<HTMLSpanElement | null>(null);

  const loupeCarrierRef = useRef<HTMLDivElement | null>(null);
  const needleGroupRef = useRef<SVGGElement | null>(null);
  const vernierPathRef = useRef<SVGPathElement | null>(null);

  const pitchPosFillRef = useRef<SVGRectElement | null>(null);
  const pitchNegFillRef = useRef<SVGRectElement | null>(null);
  const pitchThumbCarrierRef = useRef<HTMLDivElement | null>(null);
  const pitchDegTextRef = useRef<HTMLSpanElement | null>(null);

  const yawPosFillRef = useRef<SVGRectElement | null>(null);
  const yawNegFillRef = useRef<SVGRectElement | null>(null);
  const yawThumbCarrierRef = useRef<HTMLDivElement | null>(null);
  const yawDegTextRef = useRef<HTMLSpanElement | null>(null);

  // Cached bounding rects eliminate forced layout reflow on 60–120Hz pointermove
  const padRectRef = useRef<DOMRect | null>(null);
  const pitchRectRef = useRef<DOMRect | null>(null);
  const yawRectRef = useRef<DOMRect | null>(null);
  const hoverVisibleRef = useRef(false);

  // rAF coalescing for pointermove DOM writes
  const moveRafRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<(() => void) | null>(null);

  // Click-vs-drag separation (4px threshold) + zero-snapback 1800ms convergence latch
  const pointerDownAxisRef = useRef<'none' | 'pad' | 'pitch' | 'yaw'>('none');
  const downClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const hasDraggedRef = useRef(false);
  const lastDragYawDegRef = useRef<number | null>(null);
  const latchRef = useRef<PoseLatch | null>(null);
  const latchTimerRef = useRef<number | null>(null);
  const prevActiveSpotRef = useRef<string>(activeSpotId);
  const lastEmitRef = useRef(0);

  // `isDragging` ONLY flips true once movement >= 4px (keeps clicks gliding smoothly at 240ms!)
  const [isDragging, setIsDragging] = useState(false);
  const [, setLatchTick] = useState(0);

  const canCommand = torqueEnabled && !isWriteLocked;

  useEffect(() => {
    return () => {
      if (moveRafRef.current !== null) {
        window.cancelAnimationFrame(moveRafRef.current);
      }
      if (latchTimerRef.current !== null) {
        window.clearTimeout(latchTimerRef.current);
      }
    };
  }, []);

  // Clear latch immediately if an external spot jump changes `activeSpotId` while idle
  if (prevActiveSpotRef.current !== activeSpotId) {
    prevActiveSpotRef.current = activeSpotId;
    if (pointerDownAxisRef.current === 'none') {
      latchRef.current = null;
      if (latchTimerRef.current !== null) {
        window.clearTimeout(latchTimerRef.current);
        latchTimerRef.current = null;
      }
    }
  }

  const promptAuth = useCallback(() => {
    openSignIn(
      t('请登录管理员账号以控制云台转向', 'Sign in as admin to aim the gimbal')
    );
  }, [openSignIn, t]);

  // 72-tick graduated chapter ring: 5° hairline, 15° medium, 30° major, 90° cardinal
  const chapterTicks = useMemo(() => {
    const list: Array<{
      deg: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      tier: 'zero' | 'cardinal' | 'major' | 'medium' | 'minor';
    }> = [];
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = ((deg - 90) * Math.PI) / 180;
      const tier =
        deg === 0
          ? 'zero'
          : deg % 90 === 0
            ? 'cardinal'
            : deg % 30 === 0
              ? 'major'
              : deg % 15 === 0
                ? 'medium'
                : 'minor';
      const len =
        tier === 'zero' || tier === 'cardinal'
          ? 8.5
          : tier === 'major'
            ? 6.5
            : tier === 'medium'
              ? 4.8
              : 3;
      const inner = R_TICK_OUT - len;
      list.push({
        deg,
        x1: CX + inner * Math.cos(rad),
        y1: CY + inner * Math.sin(rad),
        x2: CX + R_TICK_OUT * Math.cos(rad),
        y2: CY + R_TICK_OUT * Math.sin(rad),
        tier,
      });
    }
    return list;
  }, []);

  const pitchTicks = useMemo(() => {
    const list: Array<{ deg: number; y: number; major: boolean; corridor: boolean }> = [];
    for (let deg = -90; deg <= 90; deg += 15) {
      const y = P_MID - (deg / 90) * P_HALF;
      list.push({
        deg,
        y,
        major: deg % 45 === 0,
        corridor: Math.abs(deg) === 45,
      });
    }
    return list;
  }, []);

  const yawScaleTicks = useMemo(() => {
    const list: Array<{ deg: number; x: number; major: boolean; label?: string }> = [];
    for (let deg = -180; deg <= 180; deg += 30) {
      const x = Y_MID + (deg / 180) * Y_HALF;
      const major = deg % 90 === 0;
      const label =
        deg === -180
          ? '-180°'
          : deg === -90
            ? '-90°'
            : deg === 0
              ? '0°'
              : deg === 90
                ? '+90°'
                : deg === 180
                  ? '+180°'
                  : undefined;
      list.push({ deg, x, major, label });
    }
    return list;
  }, []);

  // Reconcile 1800ms convergence latch against incoming hardware telemetry (0 snap-back!)
  const activeLatch = latchRef.current;
  let displayYaw = yaw;
  let displayPitch = pitch;
  if (activeLatch && !hasDraggedRef.current && pointerDownAxisRef.current === 'none') {
    const expired = performance.now() >= activeLatch.untilMs;
    const converged =
      Math.abs(yaw - activeLatch.yaw) <= LATCH_CONVERGE_TICKS &&
      Math.abs(pitch - activeLatch.pitch) <= LATCH_CONVERGE_TICKS;
    if (expired || converged) {
      latchRef.current = null;
    } else {
      displayYaw = activeLatch.yaw;
      displayPitch = activeLatch.pitch;
    }
  } else if (activeLatch) {
    displayYaw = activeLatch.yaw;
    displayPitch = activeLatch.pitch;
  }

  // Single canonical angles derived from display ticks -> 0.0000° drift across needle, loupe, & bars
  const canonicalYawDeg = Number.isFinite(displayYaw)
    ? clamp(((displayYaw - SERVO_CENTER) / SERVO_CENTER) * 180, -180, 180)
    : Number.isFinite(yawDeg)
      ? clamp(yawDeg, -180, 180)
      : 0;
  const rawPitchDeg = Number.isFinite(displayPitch)
    ? ((displayPitch - SERVO_CENTER) / PITCH_SPAN) * 90
    : Number.isFinite(pitchDeg)
      ? pitchDeg
      : 0;
  const canonicalPitchDeg = clamp(rawPitchDeg, -90, 90);
  const canonicalYawRef = useRef(canonicalYawDeg);
  canonicalYawRef.current = canonicalYawDeg;

  // Seam-safe cumulative azimuth pointer angle (shortest arc across ±180° seam; StrictMode-idempotent)
  const prevWrappedYawRef = useRef<number>(canonicalYawDeg);
  const unwrappedYawRef = useRef<number>(canonicalYawDeg);
  if (!hasDraggedRef.current && prevWrappedYawRef.current !== canonicalYawDeg) {
    unwrappedYawRef.current = unwrapAngleDeg(
      unwrappedYawRef.current,
      canonicalYawDeg
    );
    prevWrappedYawRef.current = canonicalYawDeg;
  }
  const continuousYawDeg = unwrappedYawRef.current;

  // Swept degree vernier arc from 0° to live yaw along R_RING
  const vernierArcPath = describeAzimuthArc(CX, CY, R_RING, canonicalYawDeg);

  // Zero-deviation Polar Azimuth-Elevation projection (angle === canonicalYawDeg, radius === canonicalPitchDeg)
  const livePad = projectPoseToPad(displayYaw, displayPitch, CX, CY, R_PAD_USABLE);
  const loupeXPct = ((livePad.x / DIAL_SIZE) * 100).toFixed(3);
  const loupeYPct = ((livePad.y / DIAL_SIZE) * 100).toFixed(3);

  // Vertical Pitch Bar ratios (GPU scaleY from P_MID)
  const pitchNorm = clamp((displayPitch - SERVO_CENTER) / PITCH_SPAN, -1, 1);
  const pitchOffsetPx = -pitchNorm * P_HALF;
  const pitchThumbYPct = (((P_MID + pitchOffsetPx) / P_VIEW_H) * 100).toFixed(3);

  // Horizontal Yaw Bar ratios (GPU scaleX from Y_MID)
  const yawNorm = clamp((displayYaw - SERVO_CENTER) / SERVO_CENTER, -1, 1);
  const yawOffsetPx = yawNorm * Y_HALF;
  const yawThumbXPct = (((Y_MID + yawOffsetPx) / Y_VIEW_W) * 100).toFixed(3);

  // Corridor ±45° bracket Y bounds on pitch inclinometer
  const corridorTopY = P_MID - 0.5 * P_HALF;
  const corridorBotY = P_MID + 0.5 * P_HALF;

  // Plot preset waypoints ONCE cleanly on the outer azimuth ring (R_RING)
  const ringWaypoints = useMemo(() => {
    const items = presets
      .map((preset) => {
        const deg = clamp(
          ((preset.yaw - SERVO_CENTER) / SERVO_CENTER) * 180,
          -179,
          179
        );
        return { preset, deg, labelDeg: deg };
      })
      .sort((a, b) => a.deg - b.deg);

    const minSepDeg = 18;
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 1; i < items.length; i += 1) {
        const gap = items[i].labelDeg - items[i - 1].labelDeg;
        if (gap < minSepDeg) {
          const push = (minSepDeg - gap) / 2;
          items[i - 1].labelDeg = clamp(items[i - 1].labelDeg - push, -172, 172);
          items[i].labelDeg = clamp(items[i].labelDeg + push, -172, 172);
        }
      }
    }

    return items.map(({ preset, deg, labelDeg }) => {
      const dotRad = ((deg - 90) * Math.PI) / 180;
      const tagRad = ((labelDeg - 90) * Math.PI) / 180;
      return {
        preset,
        rx: CX + R_RING * Math.cos(dotRad),
        ry: CY + R_RING * Math.sin(dotRad),
        tx: CX + R_TAG * Math.cos(tagRad),
        ty: CY + R_TAG * Math.sin(tagRad),
      };
    });
  }, [presets]);

  // Schedule a single rAF-coalesced DOM update for 60–120Hz pointermove
  const scheduleDomWrite = useCallback((fn: () => void) => {
    pendingMoveRef.current = fn;
    if (moveRafRef.current !== null) return;
    moveRafRef.current = window.requestAnimationFrame(() => {
      moveRafRef.current = null;
      const job = pendingMoveRef.current;
      pendingMoveRef.current = null;
      job?.();
    });
  }, []);

  // Guarded hover DOM mutator (writes `style.display` ONLY on show/hide transitions -> 0 forced reflow!)
  const updateHoverDom = useCallback(
    (target: { x: number; y: number; yaw: number; pitch: number } | null) => {
      const hg = hoverGroupRef.current;
      const hb = hoverBadgeRef.current;
      const yt = yawTitleRef.current;

      if (!target) {
        if (hoverVisibleRef.current) {
          hoverVisibleRef.current = false;
          if (hg) hg.setAttribute('opacity', '0');
          if (hb) hb.style.display = 'none';
          if (yt) yt.style.display = 'inline-flex';
        }
        return;
      }

      if (hg) {
        hg.setAttribute(
          'transform',
          `translate(${(target.x - CX).toFixed(2)}, ${(target.y - CY).toFixed(2)})`
        );
        if (!hoverVisibleRef.current) {
          hg.setAttribute('opacity', '1');
        }
      }
      if (hoverYawRef.current) hoverYawRef.current.textContent = String(target.yaw);
      if (hoverPitchRef.current) hoverPitchRef.current.textContent = String(target.pitch);
      if (!hoverVisibleRef.current) {
        hoverVisibleRef.current = true;
        if (hb) hb.style.display = 'inline-flex';
        if (yt) yt.style.display = 'none';
      }
    },
    []
  );

  // Called ONLY once drag crosses 4px threshold (NEVER on pointerdown so clicks glide smoothly!)
  const disableDragTransitionsDom = useCallback(() => {
    if (loupeCarrierRef.current) loupeCarrierRef.current.style.transition = 'none';
    if (needleGroupRef.current) needleGroupRef.current.style.transition = 'none';
    if (pitchPosFillRef.current) pitchPosFillRef.current.style.transition = 'none';
    if (pitchNegFillRef.current) pitchNegFillRef.current.style.transition = 'none';
    if (pitchThumbCarrierRef.current) pitchThumbCarrierRef.current.style.transition = 'none';
    if (yawPosFillRef.current) yawPosFillRef.current.style.transition = 'none';
    if (yawNegFillRef.current) yawNegFillRef.current.style.transition = 'none';
    if (yawThumbCarrierRef.current) yawThumbCarrierRef.current.style.transition = 'none';
  }, []);

  // Imperatively sync ALL vertical pitch bar visuals
  const syncPitchDom = useCallback((nextPitch: number) => {
    const norm = clamp((nextPitch - SERVO_CENTER) / PITCH_SPAN, -1, 1);
    const offsetPx = -norm * P_HALF;
    const thumbYPct = (((P_MID + offsetPx) / P_VIEW_H) * 100).toFixed(3);
    if (pitchPosFillRef.current) {
      pitchPosFillRef.current.style.transform = `scaleY(${norm > 0 ? norm.toFixed(4) : 0})`;
    }
    if (pitchNegFillRef.current) {
      pitchNegFillRef.current.style.transform = `scaleY(${norm < 0 ? Math.abs(norm).toFixed(4) : 0})`;
    }
    if (pitchThumbCarrierRef.current) {
      pitchThumbCarrierRef.current.style.transform = `translate3d(0, ${thumbYPct}%, 0)`;
    }
    if (pitchDegTextRef.current) {
      pitchDegTextRef.current.textContent = formatSignedDeg(norm * 90);
    }
  }, []);

  // Imperatively sync ALL horizontal yaw bar visuals
  const syncYawBarDom = useCallback((nextYaw: number) => {
    const norm = clamp((nextYaw - SERVO_CENTER) / SERVO_CENTER, -1, 1);
    const offsetPx = norm * Y_HALF;
    const thumbXPct = (((Y_MID + offsetPx) / Y_VIEW_W) * 100).toFixed(3);
    if (yawPosFillRef.current) {
      yawPosFillRef.current.style.transform = `scaleX(${norm > 0 ? norm.toFixed(4) : 0})`;
    }
    if (yawNegFillRef.current) {
      yawNegFillRef.current.style.transform = `scaleX(${norm < 0 ? Math.abs(norm).toFixed(4) : 0})`;
    }
    if (yawThumbCarrierRef.current) {
      yawThumbCarrierRef.current.style.transform = `translate3d(${thumbXPct}%, 0, 0)`;
    }
    if (yawDegTextRef.current) {
      yawDegTextRef.current.textContent = formatSignedDeg(norm * 180);
    }
  }, []);

  // Imperatively sync ALL dial + pitch + yaw visuals during 120fps drag
  const syncFullPoseDom = useCallback(
    (nextYaw: number, nextPitch: number, nextYawDeg?: number) => {
      const resolvedYawDeg =
        nextYawDeg ?? clamp(((nextYaw - SERVO_CENTER) / SERVO_CENTER) * 180, -180, 180);
      const projected = projectPoseToPad(nextYaw, nextPitch, CX, CY, R_PAD_USABLE);
      const xPct = ((projected.x / DIAL_SIZE) * 100).toFixed(3);
      const yPct = ((projected.y / DIAL_SIZE) * 100).toFixed(3);
      if (loupeCarrierRef.current) {
        loupeCarrierRef.current.style.transform = `translate3d(${xPct}%, ${yPct}%, 0)`;
      }
      unwrappedYawRef.current = unwrapAngleDeg(unwrappedYawRef.current, resolvedYawDeg);
      prevWrappedYawRef.current = resolvedYawDeg;
      if (needleGroupRef.current) {
        needleGroupRef.current.style.transform = `rotate(${unwrappedYawRef.current.toFixed(2)}deg)`;
      }
      if (vernierPathRef.current) {
        const arcD = describeAzimuthArc(CX, CY, R_RING, resolvedYawDeg);
        if (arcD) {
          vernierPathRef.current.setAttribute('d', arcD);
          vernierPathRef.current.setAttribute('opacity', '0.45');
        } else {
          vernierPathRef.current.setAttribute('opacity', '0');
        }
      }
      syncPitchDom(nextPitch);
      syncYawBarDom(nextYaw);
    },
    [syncPitchDom, syncYawBarDom]
  );

  // Pin target pose for up to 1800ms (or until telemetry converges within <=25 ticks)
  const pinOptimisticTarget = useCallback(
    (nextYaw: number, nextPitch: number, triggerRender: boolean) => {
      latchRef.current = {
        yaw: nextYaw,
        pitch: nextPitch,
        untilMs: performance.now() + LATCH_DURATION_MS,
      };
      if (latchTimerRef.current !== null) {
        window.clearTimeout(latchTimerRef.current);
      }
      latchTimerRef.current = window.setTimeout(() => {
        latchRef.current = null;
        latchTimerRef.current = null;
        setLatchTick((n) => n + 1);
      }, LATCH_DURATION_MS + 25);
      if (triggerRender) {
        setLatchTick((n) => n + 1);
      }
    },
    []
  );

  const emitGimbalThrottled = useCallback(
    (targetYaw?: number, targetPitch?: number, immediate = false) => {
      const now = performance.now();
      if (immediate || now - lastEmitRef.current >= 90) {
        lastEmitRef.current = now;
        onMoveGimbal(targetYaw, targetPitch);
      }
    },
    [onMoveGimbal]
  );

  const computePadTarget = useCallback(
    (clientX: number, clientY: number, applySeamClamp: boolean) => {
      const rect = padRectRef.current ?? dialSvgRef.current?.getBoundingClientRect() ?? null;
      if (!rect || !rect.width || !rect.height) return null;
      const svgX = ((clientX - rect.left) / rect.width) * DIAL_SIZE;
      const svgY = ((clientY - rect.top) / rect.height) * DIAL_SIZE;
      const fallbackYaw = lastDragYawDegRef.current ?? canonicalYawRef.current;
      const raw = padOffsetToTicks(svgX - CX, svgY - CY, CX, CY, R_PAD_USABLE, fallbackYaw);

      if (applySeamClamp && lastDragYawDegRef.current !== null) {
        const clampedYawDeg = clampDragSeam(lastDragYawDegRef.current, raw.yawDeg);
        if (clampedYawDeg !== raw.yawDeg) {
          const clampedYaw = Math.round(
            clamp(SERVO_CENTER + (clampedYawDeg / 180) * SERVO_CENTER, SERVO_MIN, SERVO_MAX)
          );
          const projected = projectPoseToPad(clampedYaw, raw.pitch, CX, CY, R_PAD_USABLE);
          return {
            x: projected.x,
            y: projected.y,
            yaw: clampedYaw,
            pitch: raw.pitch,
            yawDeg: clampedYawDeg,
            pitchDeg: raw.pitchDeg,
          };
        }
      }
      return raw;
    },
    []
  );

  /* ============================================================================
     1) Circular Aim Pad Handlers (Click = 240ms smooth glide; >=4px = 0ms drag)
     ============================================================================ */
  const handlePadPointerEnter = () => {
    if (dialSvgRef.current) {
      padRectRef.current = dialSvgRef.current.getBoundingClientRect();
    }
  };

  const handlePadPointerDown = (e: React.PointerEvent<SVGCircleElement>) => {
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    if (dialSvgRef.current) {
      padRectRef.current = dialSvgRef.current.getBoundingClientRect();
    }
    lastDragYawDegRef.current = canonicalYawRef.current;
    const target = computePadTarget(e.clientX, e.clientY, false);
    if (!target) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownAxisRef.current = 'pad';
    downClientRef.current = { x: e.clientX, y: e.clientY };
    hasDraggedRef.current = false;
    lastDragYawDegRef.current = target.yawDeg;

    // Click-first: DO NOT disable transitions on pointerdown -> glides smoothly in 240ms!
    pinOptimisticTarget(target.yaw, target.pitch, true);
    updateHoverDom(target);
    emitGimbalThrottled(target.yaw, target.pitch, true);
  };

  const handlePadPointerMove = (e: React.PointerEvent<SVGCircleElement>) => {
    if (!canCommand) return;
    const isPadDown = pointerDownAxisRef.current === 'pad';

    if (isPadDown && !hasDraggedRef.current) {
      const dist = Math.hypot(
        e.clientX - downClientRef.current.x,
        e.clientY - downClientRef.current.y
      );
      if (dist >= DRAG_THRESHOLD_PX) {
        hasDraggedRef.current = true;
        disableDragTransitionsDom();
        setIsDragging(true);
      }
    }

    const isActivelyDragging = isPadDown && hasDraggedRef.current;
    const target = computePadTarget(e.clientX, e.clientY, isActivelyDragging);
    if (!target) return;

    if (isActivelyDragging) {
      lastDragYawDegRef.current = target.yawDeg;
      latchRef.current = {
        yaw: target.yaw,
        pitch: target.pitch,
        untilMs: Number.POSITIVE_INFINITY,
      };
      emitGimbalThrottled(target.yaw, target.pitch, false);
    }

    scheduleDomWrite(() => {
      updateHoverDom(target);
      if (pointerDownAxisRef.current === 'pad' && hasDraggedRef.current) {
        syncFullPoseDom(target.yaw, target.pitch, target.yawDeg);
      }
    });
  };

  const handlePadPointerUp = (e: React.PointerEvent<SVGCircleElement>) => {
    if (pointerDownAxisRef.current !== 'pad') return;
    const wasDrag = hasDraggedRef.current;
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;

    if (wasDrag && canCommand) {
      const finalTarget = computePadTarget(e.clientX, e.clientY, true);
      const finalYaw = finalTarget?.yaw ?? latchRef.current?.yaw ?? displayYaw;
      const finalPitch = finalTarget?.pitch ?? latchRef.current?.pitch ?? displayPitch;
      pinOptimisticTarget(finalYaw, finalPitch, true);
      emitGimbalThrottled(finalYaw, finalPitch, true);
    }

    lastDragYawDegRef.current = null;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePadPointerCancel = (e: React.PointerEvent<SVGCircleElement>) => {
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;
    lastDragYawDegRef.current = null;
    padRectRef.current = null;
    if (moveRafRef.current !== null) {
      window.cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = null;
    }
    setIsDragging(false);
    updateHoverDom(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePadPointerLeave = () => {
    if (pointerDownAxisRef.current !== 'pad') {
      padRectRef.current = null;
      if (moveRafRef.current !== null) {
        window.cancelAnimationFrame(moveRafRef.current);
        moveRafRef.current = null;
      }
      updateHoverDom(null);
    }
  };

  /* ============================================================================
     2) Vertical Pitch Bar Handlers (Click = 240ms glide; >=4px = 0ms drag)
     ============================================================================ */
  const computePitchTarget = useCallback((clientY: number) => {
    const rect = pitchRectRef.current ?? pitchSvgRef.current?.getBoundingClientRect() ?? null;
    if (!rect || !rect.height) return null;
    const svgY = ((clientY - rect.top) / rect.height) * P_VIEW_H;
    const normY = clamp((P_MID - svgY) / P_HALF, -1, 1);
    return Math.round(clamp(SERVO_CENTER + normY * PITCH_SPAN, PITCH_MIN, PITCH_MAX));
  }, []);

  const handlePitchPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    if (pitchSvgRef.current) {
      pitchRectRef.current = pitchSvgRef.current.getBoundingClientRect();
    }
    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch === null) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownAxisRef.current = 'pitch';
    downClientRef.current = { x: e.clientX, y: e.clientY };
    hasDraggedRef.current = false;

    const currentYaw = latchRef.current?.yaw ?? displayYaw;
    pinOptimisticTarget(currentYaw, nextPitch, true);
    emitGimbalThrottled(undefined, nextPitch, true);
  };

  const handlePitchPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointerDownAxisRef.current !== 'pitch' || !canCommand) return;

    if (!hasDraggedRef.current) {
      const dist = Math.hypot(
        e.clientX - downClientRef.current.x,
        e.clientY - downClientRef.current.y
      );
      if (dist < DRAG_THRESHOLD_PX) return;
      hasDraggedRef.current = true;
      disableDragTransitionsDom();
      setIsDragging(true);
    }

    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch === null) return;
    const currentYaw = latchRef.current?.yaw ?? displayYaw;
    latchRef.current = {
      yaw: currentYaw,
      pitch: nextPitch,
      untilMs: Number.POSITIVE_INFINITY,
    };
    emitGimbalThrottled(undefined, nextPitch, false);
    scheduleDomWrite(() => {
      if (pointerDownAxisRef.current !== 'pitch' || !hasDraggedRef.current) return;
      syncFullPoseDom(currentYaw, nextPitch);
    });
  };

  const handlePitchPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointerDownAxisRef.current !== 'pitch') return;
    const wasDrag = hasDraggedRef.current;
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;
    pitchRectRef.current = null;

    if (wasDrag && canCommand) {
      const finalPitch = computePitchTarget(e.clientY) ?? latchRef.current?.pitch ?? displayPitch;
      const currentYaw = latchRef.current?.yaw ?? displayYaw;
      pinOptimisticTarget(currentYaw, finalPitch, true);
      emitGimbalThrottled(undefined, finalPitch, true);
    }

    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePitchPointerCancel = (e: React.PointerEvent<SVGSVGElement>) => {
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;
    pitchRectRef.current = null;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // Strict ARIA slider contract clamped to ±90° soft bounds [1024, 3072] (Home=min, End=max)
  const handlePitchKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    let nextPitch: number | null = null;
    const basePitch = clamp(Math.round(displayPitch), PITCH_MIN, PITCH_MAX);
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      nextPitch = clamp(basePitch + 40, PITCH_MIN, PITCH_MAX);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      nextPitch = clamp(basePitch - 40, PITCH_MIN, PITCH_MAX);
    } else if (e.key === 'PageUp') {
      nextPitch = clamp(basePitch + 160, PITCH_MIN, PITCH_MAX);
    } else if (e.key === 'PageDown') {
      nextPitch = clamp(basePitch - 160, PITCH_MIN, PITCH_MAX);
    } else if (e.key === 'Home') {
      nextPitch = PITCH_MIN;
    } else if (e.key === 'End') {
      nextPitch = PITCH_MAX;
    } else {
      return;
    }

    e.preventDefault();
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    pinOptimisticTarget(displayYaw, nextPitch, true);
    emitGimbalThrottled(undefined, nextPitch, true);
  };

  /* ============================================================================
     3) Horizontal Yaw Bar Handlers (Click = 240ms glide; >=4px = 0ms drag)
     ============================================================================ */
  const computeYawTarget = useCallback((clientX: number) => {
    const rect = yawRectRef.current ?? yawSvgRef.current?.getBoundingClientRect() ?? null;
    if (!rect || !rect.width) return null;
    const svgX = ((clientX - rect.left) / rect.width) * Y_VIEW_W;
    const normX = clamp((svgX - Y_MID) / Y_HALF, -1, 1);
    return Math.round(clamp(SERVO_CENTER + normX * SERVO_CENTER, SERVO_MIN, SERVO_MAX));
  }, []);

  const handleYawPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    if (yawSvgRef.current) {
      yawRectRef.current = yawSvgRef.current.getBoundingClientRect();
    }
    const nextYaw = computeYawTarget(e.clientX);
    if (nextYaw === null) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownAxisRef.current = 'yaw';
    downClientRef.current = { x: e.clientX, y: e.clientY };
    hasDraggedRef.current = false;

    const currentPitch = latchRef.current?.pitch ?? displayPitch;
    pinOptimisticTarget(nextYaw, currentPitch, true);
    emitGimbalThrottled(nextYaw, undefined, true);
  };

  const handleYawPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointerDownAxisRef.current !== 'yaw' || !canCommand) return;

    if (!hasDraggedRef.current) {
      const dist = Math.hypot(
        e.clientX - downClientRef.current.x,
        e.clientY - downClientRef.current.y
      );
      if (dist < DRAG_THRESHOLD_PX) return;
      hasDraggedRef.current = true;
      disableDragTransitionsDom();
      setIsDragging(true);
    }

    const nextYaw = computeYawTarget(e.clientX);
    if (nextYaw === null) return;
    const currentPitch = latchRef.current?.pitch ?? displayPitch;
    latchRef.current = {
      yaw: nextYaw,
      pitch: currentPitch,
      untilMs: Number.POSITIVE_INFINITY,
    };
    emitGimbalThrottled(nextYaw, undefined, false);
    scheduleDomWrite(() => {
      if (pointerDownAxisRef.current !== 'yaw' || !hasDraggedRef.current) return;
      syncFullPoseDom(nextYaw, currentPitch);
    });
  };

  const handleYawPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointerDownAxisRef.current !== 'yaw') return;
    const wasDrag = hasDraggedRef.current;
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;
    yawRectRef.current = null;

    if (wasDrag && canCommand) {
      const finalYaw = computeYawTarget(e.clientX) ?? latchRef.current?.yaw ?? displayYaw;
      const currentPitch = latchRef.current?.pitch ?? displayPitch;
      pinOptimisticTarget(finalYaw, currentPitch, true);
      emitGimbalThrottled(finalYaw, undefined, true);
    }

    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleYawPointerCancel = (e: React.PointerEvent<SVGSVGElement>) => {
    pointerDownAxisRef.current = 'none';
    hasDraggedRef.current = false;
    yawRectRef.current = null;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // Strict ARIA slider keyboard control for Horizontal Yaw Bar (Arrow ±80, Page ±256, Home=0, End=4095)
  const handleYawKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    let nextYaw: number | null = null;
    const baseYaw = clamp(Math.round(displayYaw), SERVO_MIN, SERVO_MAX);
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextYaw = clamp(baseYaw + 80, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextYaw = clamp(baseYaw - 80, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'PageUp') {
      nextYaw = clamp(baseYaw + 256, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'PageDown') {
      nextYaw = clamp(baseYaw - 256, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'Home') {
      nextYaw = SERVO_MIN;
    } else if (e.key === 'End') {
      nextYaw = SERVO_MAX;
    } else {
      return;
    }

    e.preventDefault();
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    pinOptimisticTarget(nextYaw, displayPitch, true);
    emitGimbalThrottled(nextYaw, undefined, true);
  };

  const accentStroke = torqueEnabled
    ? 'var(--sem-brand-solid)'
    : 'var(--sem-warn-solid)';
  const smoothGlide = isDragging ? 'none' : 'transform 240ms var(--ease-settle)';
  const radarGradId = `gimbal-radar-${uid}`;
  const showRadarSweep = Boolean(autoPatrolActive && torqueEnabled && !reducedMotion);
  const radarR = R_PAD - 1;
  const radarTrailRad = (54 * Math.PI) / 180;
  const radarTrailX = (CX - radarR * Math.sin(radarTrailRad)).toFixed(2);
  const radarTrailY = (CY - radarR * Math.cos(radarTrailRad)).toFixed(2);

  return (
    <div className="flex w-full max-w-[330px] flex-col items-center gap-2">
      {/* Top Row: Circular Azimuth Dial + Vertical Pitch Bar */}
      <div className="flex items-center justify-center gap-2.5 sm:gap-3.5">
        {/* Apple Watch Ultra Azimuth-Elevation Dial + Crystal Magnifying Loupe */}
        <div className="relative h-[232px] w-[232px] shrink-0 select-none sm:h-[246px] sm:w-[246px]">
          <svg
            ref={dialSvgRef}
            viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
            className="h-full w-full"
            role="img"
            aria-label={t(
              `双轴云台罗盘：偏航 ${Math.round(displayYaw)} 刻（${formatSignedDeg(canonicalYawDeg)}），俯仰 ${Math.round(displayPitch)} 刻（${formatSignedDeg(canonicalPitchDeg)}）`,
              `Dual-axis gimbal compass: yaw ${Math.round(displayYaw)} ticks (${formatSignedDeg(canonicalYawDeg)}), pitch ${Math.round(displayPitch)} ticks (${formatSignedDeg(canonicalPitchDeg)})`
            )}
          >
            <defs>
              <linearGradient id={radarGradId} x1="100%" y1="0%" x2="8%" y2="82%">
                <stop offset="0%" stopColor="var(--sem-brand-solid)" stopOpacity="0.95" />
                <stop offset="100%" stopColor="var(--sem-brand-solid)" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Pure Luminous Outer Chapter Ring Disc */}
            <circle
              cx={CX}
              cy={CY}
              r={R_BEZEL}
              fill="var(--surface-card)"
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <circle
              cx={CX}
              cy={CY}
              r={R_BEZEL - 1}
              fill="none"
              stroke="var(--border-specular)"
              strokeWidth="0.9"
              opacity="0.85"
            />

            {/* 72-Tick Graduated Chapter Ring (5° / 15° / 30° / 90°) */}
            {chapterTicks.map((tick) => (
              <line
                key={tick.deg}
                x1={tick.x1}
                y1={tick.y1}
                x2={tick.x2}
                y2={tick.y2}
                stroke={
                  tick.tier === 'zero'
                    ? accentStroke
                    : tick.tier === 'cardinal'
                      ? 'var(--text-primary)'
                      : tick.tier === 'major'
                        ? 'var(--text-secondary)'
                        : tick.tier === 'medium'
                          ? 'var(--text-muted)'
                          : 'var(--border-strong)'
                }
                strokeWidth={
                  tick.tier === 'zero'
                    ? 1.8
                    : tick.tier === 'cardinal'
                      ? 1.4
                      : tick.tier === 'major'
                        ? 1.15
                        : tick.tier === 'medium'
                          ? 0.85
                          : 0.6
                }
                strokeLinecap="round"
                opacity={
                  tick.tier === 'zero' || tick.tier === 'cardinal'
                    ? 0.92
                    : tick.tier === 'major'
                      ? 0.72
                      : tick.tier === 'medium'
                        ? 0.55
                        : 0.42
                }
              />
            ))}

            {/* 0° Inverted Triangle Detent at 12 o'clock */}
            <path
              d={`M ${CX} ${CY - R_BEZEL - 1} L ${CX - 4} ${CY - R_BEZEL - 7} L ${CX + 4} ${CY - R_BEZEL - 7} Z`}
              fill={accentStroke}
            />

            {/* Subtle 6 o'clock Physical ±180° Single-Turn Seam Stop Tick */}
            <line
              x1={CX}
              y1={CY + R_BEZEL - 2}
              x2={CX}
              y2={CY + R_BEZEL + 2.5}
              stroke="var(--text-muted)"
              strokeWidth="1.6"
              strokeLinecap="round"
            />

            {/* Equalized Cardinal Degree Labels (~14 units outside R_BEZEL on all 4 sides) */}
            <text
              x={CX}
              y="26"
              textAnchor="middle"
              className="num-mono text-[11px] font-semibold"
              fill={torqueEnabled ? 'var(--sem-brand-text)' : 'var(--sem-warn-text)'}
            >
              0°
            </text>
            <text
              x="264"
              y={CY + 4}
              textAnchor="start"
              className="num-mono fill-[var(--text-secondary)] text-[11px] font-medium"
            >
              +90°
            </text>
            <text
              x="28"
              y={CY + 4}
              textAnchor="end"
              className="num-mono fill-[var(--text-secondary)] text-[11px] font-medium"
            >
              -90°
            </text>
            <text
              x={CX}
              y="270"
              textAnchor="middle"
              className="num-mono fill-[var(--text-secondary)] text-[11px] font-medium"
            >
              ±180°
            </text>

            {/* Outer Azimuth Channel Track */}
            <circle
              cx={CX}
              cy={CY}
              r={R_RING}
              fill="none"
              stroke="var(--bg-segmented)"
              strokeWidth="2.8"
            />

            {/* Swept Precision Degree Vernier Arc from 0° to live yaw */}
            <path
              ref={vernierPathRef}
              d={vernierArcPath ?? ''}
              fill="none"
              stroke={accentStroke}
              strokeWidth="2.6"
              strokeLinecap="round"
              opacity={vernierArcPath ? '0.45' : '0'}
            />

            {/* Preset Waypoints Plotted ONCE Cleanly on Outer Azimuth Ring (R_RING) */}
            {ringWaypoints.map(({ preset, rx, ry, tx, ty }) => {
              const isActive = preset.id === activeSpotId;
              const st = getSpotStateVisual(preset.last_state, t);
              return (
                <g key={`wp-${preset.id}`} className="pointer-events-none">
                  <circle
                    cx={rx}
                    cy={ry}
                    r={isActive ? 3.8 : 2.8}
                    fill={isActive ? 'var(--sem-brand-solid)' : st.dotColor}
                    stroke="var(--surface-card)"
                    strokeWidth="1.4"
                  />
                  <text
                    x={tx}
                    y={ty + 3.2}
                    textAnchor="middle"
                    className="num-mono text-[9.5px] font-bold"
                    fill={
                      isActive ? 'var(--sem-brand-text)' : 'var(--text-secondary)'
                    }
                  >
                    {preset.id}
                  </text>
                </g>
              );
            })}

            {/* Clean Recessed Inner Polar Aim Pad */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill="var(--surface-sunken)"
              fillOpacity="0.46"
              stroke={
                torqueEnabled ? 'var(--border-subtle)' : 'var(--sem-warn-solid)'
              }
              strokeWidth={torqueEnabled ? '1' : '1.5'}
              strokeDasharray={torqueEnabled ? undefined : '4 3'}
            />

            {/* Ultra-Subtle Compositor Radar Sweep (mounted ONLY when auto-patrol active & !reducedMotion) */}
            {showRadarSweep && (
              <g
                aria-hidden="true"
                className="radar-sweep-spin pointer-events-none"
                opacity="0.14"
                style={{
                  transformOrigin: `${CX}px ${CY}px`,
                  transformBox: 'view-box',
                }}
              >
                <path
                  d={`M ${CX} ${CY} L ${CX} ${CY - radarR} A ${radarR} ${radarR} 0 0 0 ${radarTrailX} ${radarTrailY} Z`}
                  fill={`url(#${radarGradId})`}
                />
                <line
                  x1={CX}
                  y1={CY}
                  x2={CX}
                  y2={CY - radarR}
                  stroke="var(--sem-brand-solid)"
                  strokeWidth="1"
                  strokeLinecap="round"
                />
              </g>
            )}

            {/* Polar Pitch Elevation Grid: +45° dashed, 0° Horizon solid crisp ring, -45° dashed */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD_USABLE * 0.25}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="0.8"
              strokeDasharray="2 3"
            />
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD_USABLE * 0.5}
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="1"
            />
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD_USABLE * 0.75}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="0.8"
              strokeDasharray="2 3"
            />

            {/* Orthogonal Polar Crosshairs */}
            <line
              x1={CX - R_PAD + 5}
              y1={CY}
              x2={CX + R_PAD - 5}
              y2={CY}
              stroke="var(--border-subtle)"
              strokeWidth="0.85"
            />
            <line
              x1={CX}
              y1={CY - R_PAD + 5}
              x2={CX}
              y2={CY + R_PAD - 5}
              stroke="var(--border-subtle)"
              strokeWidth="0.85"
            />
            <circle
              cx={CX}
              cy={CY}
              r="2.2"
              fill="var(--surface-card)"
              stroke="var(--border-strong)"
              strokeWidth="1"
            />

            {/* Seam-Safe Continuous Azimuth Pointer + Delicate Radial Sightline (0.00° deviation) */}
            <g
              ref={needleGroupRef}
              className="pointer-events-none"
              style={{
                transform: `rotate(${continuousYawDeg.toFixed(2)}deg)`,
                transformOrigin: `${CX}px ${CY}px`,
                transformBox: 'view-box',
                transition: smoothGlide,
              }}
            >
              <line
                x1={CX}
                y1={CY}
                x2={CX}
                y2={CY - R_RING}
                stroke={accentStroke}
                strokeWidth="1"
                strokeOpacity="0.36"
                strokeDasharray="2 2.5"
              />
              <polygon
                points={`${CX},${CY - R_TICK_OUT + 1} ${CX - 3},${CY - R_RING + 3} ${CX},${CY - R_RING + 6.5} ${CX + 3},${CY - R_RING + 3}`}
                fill={accentStroke}
              />
              <circle
                cx={CX}
                cy={CY - R_RING}
                r="4"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="1.8"
              />
            </g>

            {/* 120fps DOM-Driven Ghost Hover Crosshair (ZERO React re-renders!) */}
            <g
              ref={hoverGroupRef}
              opacity="0"
              className="pointer-events-none"
            >
              <line
                x1={CX - 7}
                y1={CY}
                x2={CX + 7}
                y2={CY}
                stroke="var(--sem-brand-solid)"
                strokeOpacity="0.65"
                strokeWidth="1"
              />
              <line
                x1={CX}
                y1={CY - 7}
                x2={CX}
                y2={CY + 7}
                stroke="var(--sem-brand-solid)"
                strokeOpacity="0.65"
                strokeWidth="1"
              />
              <circle
                cx={CX}
                cy={CY}
                r="4.5"
                fill="none"
                stroke="var(--sem-brand-solid)"
                strokeOpacity="0.75"
                strokeWidth="1"
              />
            </g>

            {/* Interactive Hit Surface for Click-Glide / 120fps Drag Aiming */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill="transparent"
              className={
                !torqueEnabled
                  ? 'cursor-not-allowed touch-none'
                  : isWriteLocked
                    ? 'cursor-pointer touch-none'
                    : 'cursor-crosshair touch-none'
              }
              onPointerEnter={handlePadPointerEnter}
              onPointerDown={handlePadPointerDown}
              onPointerMove={handlePadPointerMove}
              onPointerUp={handlePadPointerUp}
              onPointerCancel={handlePadPointerCancel}
              onPointerLeave={handlePadPointerLeave}
            />
          </svg>

          {/* Crystal Magnifying Loupe Puck (24×24px, covered by reduced-transparency media query) */}
          <div
            ref={loupeCarrierRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              transform: `translate3d(${loupeXPct}%, ${loupeYPct}%, 0)`,
              transition: smoothGlide,
            }}
          >
            <div
              className="gimbal-crystal-loupe relative flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)]"
              style={{
                background: 'color-mix(in srgb, var(--surface-card) 24%, transparent)',
                boxShadow:
                  'inset 0 1px 1.5px rgba(255, 255, 255, 0.88), inset 0 -1px 1px rgba(0, 0, 0, 0.06), 0 1.5px 5px rgba(0, 0, 0, 0.10)',
              }}
            >
              <span
                className="relative h-[5px] w-[5px] rounded-full"
                style={{
                  backgroundColor: accentStroke,
                  boxShadow: '0 0 0 1.5px var(--surface-card)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Vertical Pitch Bar (shifted ticks & labels cleanly outside 22×12 thumb bounds!) */}
        <div className="flex w-[64px] shrink-0 flex-col items-center gap-1 select-none">
          <span className="type-micro text-center text-[var(--text-muted)]">
            {t('俯仰', 'PITCH')}
          </span>

          <div className="relative h-[196px] w-[64px]">
            <svg
              ref={pitchSvgRef}
              viewBox={`0 0 ${P_VIEW_W} ${P_VIEW_H}`}
              tabIndex={0}
              role="slider"
              aria-label={t('俯仰角度调节', 'Pitch elevation control')}
              aria-valuemin={PITCH_MIN}
              aria-valuemax={PITCH_MAX}
              aria-valuenow={clamp(Math.round(displayPitch), PITCH_MIN, PITCH_MAX)}
              aria-valuetext={`${Math.round(displayPitch)} (${formatSignedDeg(canonicalPitchDeg)})`}
              aria-disabled={!torqueEnabled}
              className={`squircle-xs h-full w-full touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] ${
                !torqueEnabled
                  ? 'cursor-not-allowed opacity-70'
                  : isWriteLocked
                    ? 'cursor-pointer'
                    : 'cursor-ns-resize'
              }`}
              onPointerDown={handlePitchPointerDown}
              onPointerMove={handlePitchPointerMove}
              onPointerUp={handlePitchPointerUp}
              onPointerCancel={handlePitchPointerCancel}
              onKeyDown={handlePitchKeyDown}
            >
              {/* ±45° Corridor Operating Zone Bracket (clear of thumb left edge x=11) */}
              <path
                d={`M 5.5 ${corridorTopY} L 2.5 ${corridorTopY} L 2.5 ${corridorBotY} L 5.5 ${corridorBotY}`}
                fill="none"
                stroke="var(--border-strong)"
                strokeWidth="1"
                strokeLinecap="round"
              />

              {/* Graduated Elevation Ticks (+90°, ±45°, 0°, -90° — clear of 22×12 thumb!) */}
              {pitchTicks.map((tick) => (
                <g key={tick.deg}>
                  <line
                    x1={tick.major ? 4.5 : 6}
                    y1={tick.y}
                    x2={8.8}
                    y2={tick.y}
                    stroke={
                      tick.deg === 0
                        ? accentStroke
                        : tick.corridor
                          ? 'var(--text-secondary)'
                          : tick.major
                            ? 'var(--text-muted)'
                            : 'var(--border-strong)'
                    }
                    strokeWidth={tick.deg === 0 ? 1.5 : tick.major ? 1.1 : 0.7}
                    strokeLinecap="round"
                  />
                  {tick.deg === 90 && (
                    <text
                      x="37"
                      y={tick.y + 3.2}
                      className="num-mono fill-[var(--text-secondary)] text-[9.5px]"
                    >
                      +90°
                    </text>
                  )}
                  {tick.deg === 0 && (
                    <text
                      x="37"
                      y={tick.y + 3.2}
                      className="num-mono text-[9.5px] font-semibold"
                      fill={
                        torqueEnabled
                          ? 'var(--sem-brand-text)'
                          : 'var(--sem-warn-text)'
                      }
                    >
                      0°
                    </text>
                  )}
                  {tick.deg === -90 && (
                    <text
                      x="37"
                      y={tick.y + 3.2}
                      className="num-mono fill-[var(--text-secondary)] text-[9.5px]"
                    >
                      -90°
                    </text>
                  )}
                </g>
              ))}

              {/* Recessed 6px Capsule Track */}
              <rect
                x={P_TRACK_X - 3}
                y={P_TOP}
                width="6"
                height={P_BOTTOM - P_TOP}
                rx="3"
                fill="var(--bg-segmented)"
              />

              {/* Positive (Up) Pitch Fill from 0° — GPU scaleY() with view-box origin */}
              <rect
                ref={pitchPosFillRef}
                x={P_TRACK_X - 3}
                y={P_TOP}
                width="6"
                height={P_HALF}
                rx="3"
                fill={accentStroke}
                style={{
                  transformOrigin: `${P_TRACK_X}px ${P_MID}px`,
                  transformBox: 'view-box',
                  transform: `scaleY(${pitchNorm > 0 ? pitchNorm : 0})`,
                  transition: smoothGlide,
                }}
              />

              {/* Negative (Down) Pitch Fill from 0° — GPU scaleY() with view-box origin */}
              <rect
                ref={pitchNegFillRef}
                x={P_TRACK_X - 3}
                y={P_MID}
                width="6"
                height={P_HALF}
                rx="3"
                fill={accentStroke}
                style={{
                  transformOrigin: `${P_TRACK_X}px ${P_MID}px`,
                  transformBox: 'view-box',
                  transform: `scaleY(${pitchNorm < 0 ? Math.abs(pitchNorm) : 0})`,
                  transition: smoothGlide,
                }}
              />

              {/* 0° Center Horizon Hairline */}
              <line
                x1={P_TRACK_X - 4}
                y1={P_MID}
                x2={P_TRACK_X + 4}
                y2={P_MID}
                stroke="var(--surface-card)"
                strokeWidth="1.2"
              />
            </svg>

            {/* Crystal Horizontal Pitch Thumb (22×12px, clean gap from ticks & degree labels) */}
            <div
              ref={pitchThumbCarrierRef}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                transform: `translate3d(0, ${pitchThumbYPct}%, 0)`,
                transition: smoothGlide,
              }}
            >
              <div
                className="gimbal-crystal-loupe absolute top-0 flex h-[12px] w-[22px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)]"
                style={{
                  left: `${P_TRACK_LEFT_PCT}%`,
                  background: 'color-mix(in srgb, var(--surface-card) 86%, transparent)',
                  boxShadow:
                    'inset 0 1px 0.5px rgba(255, 255, 255, 0.88), 0 1px 3.5px rgba(0, 0, 0, 0.11)',
                }}
              >
                <span
                  className="h-[2px] w-2.5 rounded-full"
                  style={{ backgroundColor: accentStroke }}
                />
              </div>
            </div>
          </div>

          <span
            ref={pitchDegTextRef}
            className="num-mono text-[11px] font-semibold"
            style={{
              color: livePad.clamped
                ? 'var(--sem-warn-text)'
                : 'var(--text-primary)',
            }}
            title={
              livePad.clamped
                ? t('俯仰超出 ±90° 软限位范围', 'Pitch exceeds ±90° soft range')
                : undefined
            }
          >
            {formatSignedDeg(canonicalPitchDeg)}
          </span>
        </div>
      </div>

      {/* Bottom Row: Matching Apple Control Center Horizontal Yaw Slider Bar (-180°..0°..+180°) */}
      <div className="flex w-full max-w-[292px] flex-col gap-0.5 select-none">
        <div className="flex min-h-[20px] items-center justify-between gap-2 px-1 text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5">
            {isWriteLocked && torqueEnabled ? (
              <button
                type="button"
                onClick={promptAuth}
                className="apple-press squircle-xs inline-flex cursor-pointer items-center gap-1 border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Lock className="h-2.5 w-2.5 shrink-0" />
                <span>{t('只读 · 登录瞄准', 'Read-only · Sign in')}</span>
              </button>
            ) : (
              <>
                <span
                  ref={yawTitleRef}
                  className="type-micro inline-flex items-center gap-1 text-[var(--text-muted)]"
                >
                  <span>{t('左右 · 偏航', 'YAW')}</span>
                </span>
                <span
                  ref={hoverBadgeRef}
                  style={{ display: 'none' }}
                  className="items-center gap-1 text-[10.5px] text-[var(--sem-brand-text)]"
                >
                  <Crosshair className="h-3 w-3 shrink-0" />
                  <span>
                    <span ref={hoverYawRef} className="num-mono font-semibold">
                      2048
                    </span>
                    <span className="mx-1 text-[var(--text-dim)]">/</span>
                    <span ref={hoverPitchRef} className="num-mono font-semibold">
                      2048
                    </span>
                  </span>
                </span>
              </>
            )}

            {livePad.clamped && (
              <span className="squircle-xs inline-flex items-center border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-text)]">
                {t('俯仰超限', 'Pitch Limit')}
              </span>
            )}
          </div>

          <span
            ref={yawDegTextRef}
            className="num-mono shrink-0 text-[11px] font-semibold text-[var(--text-primary)]"
          >
            {formatSignedDeg(canonicalYawDeg)}
          </span>
        </div>

        <div className="relative h-[40px] w-full">
          <svg
            ref={yawSvgRef}
            viewBox={`0 0 ${Y_VIEW_W} ${Y_VIEW_H}`}
            tabIndex={0}
            role="slider"
            aria-label={t('偏航角度调节', 'Yaw azimuth control')}
            aria-valuemin={SERVO_MIN}
            aria-valuemax={SERVO_MAX}
            aria-valuenow={clamp(Math.round(displayYaw), SERVO_MIN, SERVO_MAX)}
            aria-valuetext={`${Math.round(displayYaw)} (${formatSignedDeg(canonicalYawDeg)})`}
            aria-disabled={!torqueEnabled}
            className={`squircle-xs h-full w-full touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] ${
              !torqueEnabled
                ? 'cursor-not-allowed opacity-70'
                : isWriteLocked
                  ? 'cursor-pointer'
                  : 'cursor-ew-resize'
            }`}
            onPointerDown={handleYawPointerDown}
            onPointerMove={handleYawPointerMove}
            onPointerUp={handleYawPointerUp}
            onPointerCancel={handleYawPointerCancel}
            onKeyDown={handleYawKeyDown}
          >
            {/* Recessed 6px Horizontal Capsule Track */}
            <rect
              x={Y_LEFT}
              y={Y_TRACK_Y - 3}
              width={Y_RIGHT - Y_LEFT}
              height="6"
              rx="3"
              fill="var(--bg-segmented)"
            />

            {/* Positive (+0°..+180°) Yaw Fill — GPU scaleX() with view-box origin */}
            <rect
              ref={yawPosFillRef}
              x={Y_MID}
              y={Y_TRACK_Y - 3}
              width={Y_HALF}
              height="6"
              rx="3"
              fill={accentStroke}
              style={{
                transformOrigin: `${Y_MID}px ${Y_TRACK_Y}px`,
                transformBox: 'view-box',
                transform: `scaleX(${yawNorm > 0 ? yawNorm : 0})`,
                transition: smoothGlide,
              }}
            />

            {/* Negative (-180°..0°) Yaw Fill — GPU scaleX() with view-box origin */}
            <rect
              ref={yawNegFillRef}
              x={Y_LEFT}
              y={Y_TRACK_Y - 3}
              width={Y_HALF}
              height="6"
              rx="3"
              fill={accentStroke}
              style={{
                transformOrigin: `${Y_MID}px ${Y_TRACK_Y}px`,
                transformBox: 'view-box',
                transform: `scaleX(${yawNorm < 0 ? Math.abs(yawNorm) : 0})`,
                transition: smoothGlide,
              }}
            />

            {/* Center 0° Hairline Detent */}
            <line
              x1={Y_MID}
              y1={Y_TRACK_Y - 4}
              x2={Y_MID}
              y2={Y_TRACK_Y + 4}
              stroke="var(--surface-card)"
              strokeWidth="1.2"
            />

            {/* Bottom Graduated Scale Ticks & Labels (clear below 12×22 vertical thumb!) */}
            {yawScaleTicks.map((tick) => (
              <g key={tick.deg}>
                <line
                  x1={tick.x}
                  y1={24.5}
                  x2={tick.x}
                  y2={tick.major ? 28.5 : 27}
                  stroke={
                    tick.deg === 0
                      ? accentStroke
                      : tick.major
                        ? 'var(--text-muted)'
                        : 'var(--border-strong)'
                  }
                  strokeWidth={tick.deg === 0 ? 1.4 : tick.major ? 1.05 : 0.7}
                  strokeLinecap="round"
                />
                {tick.label && (
                  <text
                    x={tick.x}
                    y="38.5"
                    textAnchor={
                      tick.deg === -180
                        ? 'start'
                        : tick.deg === 180
                          ? 'end'
                          : 'middle'
                    }
                    className="num-mono text-[9.5px]"
                    fontWeight={tick.deg === 0 ? 600 : 500}
                    fill={
                      tick.deg === 0
                        ? torqueEnabled
                          ? 'var(--sem-brand-text)'
                          : 'var(--sem-warn-text)'
                        : 'var(--text-secondary)'
                    }
                  >
                    {tick.label}
                  </text>
                )}
              </g>
            ))}
          </svg>

          {/* Crystal Vertical Yaw Thumb (12×22px, clear of bottom tick labels) */}
          <div
            ref={yawThumbCarrierRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              transform: `translate3d(${yawThumbXPct}%, 0, 0)`,
              transition: smoothGlide,
            }}
          >
            <div
              className="gimbal-crystal-loupe absolute left-0 flex h-[22px] w-[12px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[var(--border-strong)]"
              style={{
                top: `${Y_TRACK_TOP_PCT}%`,
                background: 'color-mix(in srgb, var(--surface-card) 86%, transparent)',
                boxShadow:
                  'inset 0 1px 0.5px rgba(255, 255, 255, 0.88), 0 1px 3.5px rgba(0, 0, 0, 0.11)',
              }}
            >
              <span
                className="h-2.5 w-[2px] rounded-full"
                style={{ backgroundColor: accentStroke }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export const GimbalCompass = React.memo(GimbalCompassInner);
export default GimbalCompass;
