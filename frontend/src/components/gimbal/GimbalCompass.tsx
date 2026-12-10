import React, { useCallback, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, Lock } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { useReducedMotion } from '../../motion';
import type { PresetSpot } from '../../types/sentinel';
import {
  PITCH_SPAN,
  SERVO_CENTER,
  SERVO_MAX,
  SERVO_MIN,
  clamp,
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
   Braun / Apple Watch Ultra Precision Dial Geometry (viewBox 260×260)
   Generous edge padding; strict separation between bezel, ring, tags, and pad.
   ============================================================================ */
const DIAL_SIZE = 260;
const CX = 130;
const CY = 130;
const R_BEZEL = 104;
const R_TICK_OUT = 100;
const R_RING = 83;
const R_TAG = 71;
const R_PAD = 61;
const R_PAD_USABLE = 50;

/* Slim vertical pitch inclinometer geometry (50px wide, centered track) */
const P_VIEW_W = 52;
const P_VIEW_H = 192;
const P_TRACK_X = 18;
const P_TOP = 14;
const P_BOTTOM = 178;
const P_MID = (P_TOP + P_BOTTOM) / 2;
const P_HALF = (P_BOTTOM - P_TOP) / 2;

export function GimbalCompass({
  yaw,
  pitch,
  yawDeg,
  pitchDeg,
  moving,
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
  const draggingPadRef = useRef(false);
  const draggingPitchRef = useRef(false);
  const lastEmitRef = useRef(0);

  const [hoverAim, setHoverAim] = useState<{
    x: number;
    y: number;
    yaw: number;
    pitch: number;
  } | null>(null);

  const canCommand = torqueEnabled && !isWriteLocked;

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
          ? 9
          : tier === 'major'
            ? 7
            : tier === 'medium'
              ? 5
              : 3.2;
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

  const effectiveYawDeg = Number.isFinite(yawDeg)
    ? clamp(yawDeg, -180, 180)
    : ((yaw - SERVO_CENTER) / SERVO_CENTER) * 180;
  const effectivePitchDeg = Number.isFinite(pitchDeg)
    ? clamp(pitchDeg, -90, 90)
    : ((pitch - SERVO_CENTER) / PITCH_SPAN) * 90;

  // Seam-safe cumulative azimuth pointer angle (shortest arc across ±180° seam; StrictMode-idempotent)
  const prevWrappedYawRef = useRef<number>(effectiveYawDeg);
  const unwrappedYawRef = useRef<number>(effectiveYawDeg);
  if (prevWrappedYawRef.current !== effectiveYawDeg) {
    unwrappedYawRef.current = unwrapAngleDeg(
      unwrappedYawRef.current,
      effectiveYawDeg
    );
    prevWrappedYawRef.current = effectiveYawDeg;
  }
  const continuousYawDeg = unwrappedYawRef.current;

  // Swept degree vernier arc from 0° to current yaw along R_RING
  const vernierArcPath = describeAzimuthArc(CX, CY, R_RING, effectiveYawDeg);

  // Polar-clamped 2D reticle projection (NEVER escapes R_PAD_USABLE)
  const livePad = projectPoseToPad(yaw, pitch, CX, CY, R_PAD_USABLE);

  // Pitch vertical fill ratios (GPU scaleY from P_MID)
  const pitchNorm = clamp((pitch - SERVO_CENTER) / PITCH_SPAN, -1, 1);
  const pitchOffsetPx = -pitchNorm * P_HALF;

  // Corridor ±45° bracket Y bounds on pitch inclinometer
  const corridorTopY = P_MID - 0.5 * P_HALF;
  const corridorBotY = P_MID + 0.5 * P_HALF;

  // Plot preset waypoints ONCE cleanly on the outer azimuth ring (R_RING)
  // with gentle angular repulsion on R_TAG so labels never collide over the inner aim pad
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

    // 2-pass repulsion in degrees so nearby spot labels stay crisp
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

  const computePadTarget = useCallback((clientX: number, clientY: number) => {
    const svg = dialSvgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const svgX = ((clientX - rect.left) / rect.width) * DIAL_SIZE;
    const svgY = ((clientY - rect.top) / rect.height) * DIAL_SIZE;
    return padOffsetToTicks(svgX - CX, svgY - CY, CX, CY, R_PAD_USABLE);
  }, []);

  const handlePadPointerDown = (e: React.PointerEvent<SVGCircleElement>) => {
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    const target = computePadTarget(e.clientX, e.clientY);
    if (!target) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingPadRef.current = true;
    setHoverAim(target);
    emitGimbalThrottled(target.yaw, target.pitch, true);
  };

  const handlePadPointerMove = (e: React.PointerEvent<SVGCircleElement>) => {
    const target = computePadTarget(e.clientX, e.clientY);
    if (!target) return;
    if (canCommand) {
      setHoverAim(target);
    }
    if (draggingPadRef.current && canCommand) {
      emitGimbalThrottled(target.yaw, target.pitch, false);
    }
  };

  const handlePadPointerUp = (e: React.PointerEvent<SVGCircleElement>) => {
    if (!draggingPadRef.current) return;
    const target = computePadTarget(e.clientX, e.clientY);
    draggingPadRef.current = false;
    if (target && canCommand) {
      emitGimbalThrottled(target.yaw, target.pitch, true);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePadPointerCancel = (e: React.PointerEvent<SVGCircleElement>) => {
    draggingPadRef.current = false;
    setHoverAim(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const computePitchTarget = useCallback((clientY: number) => {
    const svg = pitchSvgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.height) return null;
    const svgY = ((clientY - rect.top) / rect.height) * P_VIEW_H;
    const normY = clamp((P_MID - svgY) / P_HALF, -1, 1);
    return Math.round(clamp(SERVO_CENTER + normY * PITCH_SPAN, SERVO_MIN, SERVO_MAX));
  }, []);

  const handlePitchPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingPitchRef.current = true;
    emitGimbalThrottled(undefined, nextPitch, true);
  };

  const handlePitchPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingPitchRef.current || !canCommand) return;
    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch !== null) {
      emitGimbalThrottled(undefined, nextPitch, false);
    }
  };

  const handlePitchPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingPitchRef.current) return;
    const nextPitch = computePitchTarget(e.clientY);
    draggingPitchRef.current = false;
    if (nextPitch !== null && canCommand) {
      emitGimbalThrottled(undefined, nextPitch, true);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePitchPointerCancel = (e: React.PointerEvent<SVGSVGElement>) => {
    draggingPitchRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handlePitchKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    let nextPitch: number | null = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      nextPitch = clamp(Math.round(pitch) + 40, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      nextPitch = clamp(Math.round(pitch) - 40, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'PageUp') {
      nextPitch = clamp(Math.round(pitch) + 160, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'PageDown') {
      nextPitch = clamp(Math.round(pitch) - 160, SERVO_MIN, SERVO_MAX);
    } else if (e.key === 'Home') {
      nextPitch = SERVO_CENTER;
    } else if (e.key === 'End') {
      nextPitch = SERVO_CENTER - PITCH_SPAN;
    } else {
      return;
    }

    e.preventDefault();
    if (!torqueEnabled) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    emitGimbalThrottled(undefined, nextPitch, true);
  };

  const accentStroke = torqueEnabled
    ? 'var(--sem-brand-solid)'
    : 'var(--sem-warn-solid)';
  const bezelGradId = `gimbal-bezel-${uid}`;
  const padGradId = `gimbal-pad-${uid}`;
  const radarGradId = `gimbal-radar-${uid}`;
  const showRadarSweep = Boolean(autoPatrolActive && torqueEnabled && !reducedMotion);
  const radarR = R_PAD - 1;
  const radarTrailRad = (54 * Math.PI) / 180;
  const radarTrailX = (CX - radarR * Math.sin(radarTrailRad)).toFixed(2);
  const radarTrailY = (CY - radarR * Math.cos(radarTrailRad)).toFixed(2);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center justify-center gap-3.5 sm:gap-5">
        {/* Braun / Apple Watch Ultra Precision Azimuth Compass (viewBox 260×260) */}
        <div className="relative select-none">
          <svg
            ref={dialSvgRef}
            viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
            className="h-[224px] w-[224px] sm:h-[238px] sm:w-[238px]"
            role="img"
            aria-label={t(
              `双轴云台罗盘：偏航 ${Math.round(yaw)} 刻（${formatSignedDeg(effectiveYawDeg)}），俯仰 ${Math.round(pitch)} 刻（${formatSignedDeg(effectivePitchDeg)}）`,
              `Dual-axis gimbal compass: yaw ${Math.round(yaw)} ticks (${formatSignedDeg(effectiveYawDeg)}), pitch ${Math.round(pitch)} ticks (${formatSignedDeg(effectivePitchDeg)})`
            )}
          >
            <defs>
              {/* Adaptive Light brushed aluminum / Dark anodized graphite dial sheen */}
              <radialGradient id={bezelGradId} cx="35%" cy="25%" r="75%">
                <stop offset="0%" stopColor="var(--surface-card)" stopOpacity="0.96" />
                <stop offset="62%" stopColor="var(--surface-sunken)" stopOpacity="0.88" />
                <stop offset="100%" stopColor="var(--surface-control)" stopOpacity="0.95" />
              </radialGradient>
              <radialGradient id={padGradId} cx="50%" cy="32%" r="70%">
                <stop offset="0%" stopColor="var(--surface-card)" stopOpacity="0.95" />
                <stop offset="100%" stopColor="var(--surface-sunken)" stopOpacity="0.98" />
              </radialGradient>
              <linearGradient id={radarGradId} x1="100%" y1="0%" x2="8%" y2="82%">
                <stop offset="0%" stopColor="var(--sem-brand-solid)" stopOpacity="0.95" />
                <stop offset="100%" stopColor="var(--sem-brand-solid)" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Machined Outer Bezel Disc + Specular Hairline */}
            <circle
              cx={CX}
              cy={CY}
              r={R_BEZEL}
              fill={`url(#${bezelGradId})`}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <circle
              cx={CX}
              cy={CY}
              r={R_BEZEL - 1}
              fill="none"
              stroke="var(--border-specular)"
              strokeWidth="0.75"
              opacity="0.75"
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
                      ? 1.5
                      : tick.tier === 'major'
                        ? 1.2
                        : tick.tier === 'medium'
                          ? 0.9
                          : 0.6
                }
                strokeLinecap="round"
                opacity={
                  tick.tier === 'zero' || tick.tier === 'cardinal'
                    ? 0.95
                    : tick.tier === 'major'
                      ? 0.78
                      : tick.tier === 'medium'
                        ? 0.6
                        : 0.45
                }
              />
            ))}

            {/* 0° Inverted Triangle Detent at 12 o'clock */}
            <path
              d={`M ${CX} ${CY - R_BEZEL - 1} L ${CX - 4} ${CY - R_BEZEL - 6.8} L ${CX + 4} ${CY - R_BEZEL - 6.8} Z`}
              fill={accentStroke}
            />

            {/* Unified Degree Bezel Labels (>= 10.5px, generous SVG margin) */}
            <text
              x={CX}
              y="14"
              textAnchor="middle"
              className="num-mono text-[10.5px] font-semibold"
              fill={torqueEnabled ? 'var(--sem-brand-text)' : 'var(--sem-warn-text)'}
            >
              0°
            </text>
            <text
              x="252"
              y={CY + 3.8}
              textAnchor="end"
              className="num-mono fill-[var(--text-secondary)] text-[10.5px] font-medium"
            >
              +90°
            </text>
            <text
              x="8"
              y={CY + 3.8}
              textAnchor="start"
              className="num-mono fill-[var(--text-secondary)] text-[10.5px] font-medium"
            >
              -90°
            </text>
            <text
              x={CX}
              y="254"
              textAnchor="middle"
              className="num-mono fill-[var(--text-secondary)] text-[10.5px] font-medium"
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
              strokeWidth="3"
            />

            {/* Swept Precision Degree Vernier Arc from 0° to live yaw */}
            {vernierArcPath && (
              <path
                d={vernierArcPath}
                fill="none"
                stroke={accentStroke}
                strokeWidth="2.8"
                strokeLinecap="round"
                opacity="0.45"
              />
            )}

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

            {/* Seam-Safe Continuous Azimuth Watch-Hand Pointer (420ms elastic spring micro-overshoot) */}
            <g
              style={{
                transform: `rotate(${continuousYawDeg.toFixed(2)}deg)`,
                transformOrigin: `${CX}px ${CY}px`,
                transformBox: 'view-box',
                transition: 'transform 420ms var(--spring-bouncy)',
              }}
            >
              {/* Tapered precision pointer from azimuth ring toward chapter scale */}
              <polygon
                points={`${CX},${CY - R_TICK_OUT + 1} ${CX - 3},${CY - R_RING + 3} ${CX},${CY - R_RING + 6.5} ${CX + 3},${CY - R_RING + 3}`}
                fill={accentStroke}
              />
              {moving && torqueEnabled && (
                <circle
                  cx={CX}
                  cy={CY - R_RING}
                  r="6"
                  fill={accentStroke}
                  className="animate-sentinel-beacon"
                  style={{ transformOrigin: `${CX}px ${CY - R_RING}px` }}
                />
              )}
              <circle
                cx={CX}
                cy={CY - R_RING}
                r="4.2"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="1.8"
              />
            </g>

            {/* Recessed Inner Interactive Aim Pad (softened dashed rim in Freewheel, zero amber flood) */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill={`url(#${padGradId})`}
              stroke={
                torqueEnabled ? 'var(--border-subtle)' : 'var(--sem-warn-solid)'
              }
              strokeWidth={torqueEnabled ? '1' : '1.5'}
              strokeDasharray={torqueEnabled ? undefined : '4 3'}
            />

            {/* Ultra-Subtle Compositor Radar Sweep (mounted ONLY when auto-patrol is active & !reducedMotion) */}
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

            {/* Concentric ±45° Guide Ring & Fine Optical Crosshair */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD_USABLE * 0.5}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="0.9"
              strokeDasharray="2.5 3"
            />
            <line
              x1={CX - R_PAD + 7}
              y1={CY}
              x2={CX + R_PAD - 7}
              y2={CY}
              stroke="var(--border-subtle)"
              strokeWidth="0.9"
            />
            <line
              x1={CX}
              y1={CY - R_PAD + 7}
              x2={CX}
              y2={CY + R_PAD - 7}
              stroke="var(--border-subtle)"
              strokeWidth="0.9"
            />
            <circle
              cx={CX}
              cy={CY}
              r="2"
              fill="none"
              stroke="var(--text-dim)"
              strokeWidth="0.9"
            />

            {/* Subtle Center-Bottom Instrument Stamp (keeps ticks cleanly separated from degree bezel) */}
            <text
              x={CX}
              y={CY + R_PAD - 10}
              textAnchor="middle"
              className="num-mono fill-[var(--text-dim)] text-[9.5px] font-medium tracking-[0.06em]"
            >
              MID 2048
            </text>

            {/* Hover Preview Crosshair */}
            {hoverAim && canCommand && (
              <g className="pointer-events-none">
                <line
                  x1={hoverAim.x - 8}
                  y1={hoverAim.y}
                  x2={hoverAim.x + 8}
                  y2={hoverAim.y}
                  stroke="var(--sem-brand-solid)"
                  strokeOpacity="0.6"
                  strokeWidth="1"
                />
                <line
                  x1={hoverAim.x}
                  y1={hoverAim.y - 8}
                  x2={hoverAim.x}
                  y2={hoverAim.y + 8}
                  stroke="var(--sem-brand-solid)"
                  strokeOpacity="0.6"
                  strokeWidth="1"
                />
                <circle
                  cx={hoverAim.x}
                  cy={hoverAim.y}
                  r="4.5"
                  fill="none"
                  stroke="var(--sem-brand-solid)"
                  strokeOpacity="0.75"
                  strokeWidth="1.1"
                />
              </g>
            )}

            {/* Smooth GPU-Translated Polar-Clamped Live Reticle Dot */}
            <g
              className="pointer-events-none"
              style={{
                transform: `translate3d(${livePad.dx.toFixed(2)}px, ${livePad.dy.toFixed(2)}px, 0)`,
                transition: 'transform 380ms var(--spring-bouncy)',
              }}
            >
              {moving && torqueEnabled && (
                <circle
                  cx={CX}
                  cy={CY}
                  r="7"
                  fill={accentStroke}
                  className="animate-sentinel-beacon"
                  style={{ transformOrigin: `${CX}px ${CY}px` }}
                />
              )}
              <circle
                cx={CX}
                cy={CY}
                r="5"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="1.8"
              />
            </g>

            {/* Interactive Hit Surface for Click / Drag Aiming */}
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
              onPointerDown={handlePadPointerDown}
              onPointerMove={handlePadPointerMove}
              onPointerUp={handlePadPointerUp}
              onPointerCancel={handlePadPointerCancel}
              onPointerLeave={() => {
                if (!draggingPadRef.current) setHoverAim(null);
              }}
            />
          </svg>
        </div>

        {/* Slim Calibrated Vertical Pitch Inclinometer (48–52px column, centered PITCH header) */}
        <div className="flex w-[52px] flex-col items-center gap-1 select-none">
          <span className="type-micro text-center text-[var(--text-muted)]">
            {t('俯仰', 'PITCH')}
          </span>

          <svg
            ref={pitchSvgRef}
            viewBox={`0 0 ${P_VIEW_W} ${P_VIEW_H}`}
            tabIndex={0}
            role="slider"
            aria-label={t('俯仰角度调节', 'Pitch elevation control')}
            aria-valuemin={SERVO_CENTER - PITCH_SPAN}
            aria-valuemax={SERVO_CENTER + PITCH_SPAN}
            aria-valuenow={Math.round(pitch)}
            aria-valuetext={`${Math.round(pitch)} (${formatSignedDeg(effectivePitchDeg)})`}
            aria-disabled={!torqueEnabled}
            className={`squircle-xs h-[188px] w-[52px] touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] sm:h-[196px] ${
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
            {/* ±45° Corridor Operating Zone Bracket */}
            <path
              d={`M 9 ${corridorTopY} L 5 ${corridorTopY} L 5 ${corridorBotY} L 9 ${corridorBotY}`}
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="1"
              strokeLinecap="round"
            />

            {/* Graduated Elevation Ticks (+90°, ±45°, 0°, -90°) */}
            {pitchTicks.map((tick) => (
              <g key={tick.deg}>
                <line
                  x1={tick.major ? 8 : 11}
                  y1={tick.y}
                  x2={14.5}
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
                    x="27"
                    y={tick.y + 3.2}
                    className="num-mono fill-[var(--text-secondary)] text-[9.5px]"
                  >
                    +90°
                  </text>
                )}
                {tick.deg === 0 && (
                  <text
                    x="27"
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
                    x="27"
                    y={tick.y + 3.2}
                    className="num-mono fill-[var(--text-secondary)] text-[9.5px]"
                  >
                    -90°
                  </text>
                )}
              </g>
            ))}

            {/* Slim Machined Vertical Channel */}
            <rect
              x={P_TRACK_X - 2}
              y={P_TOP}
              width="4"
              height={P_BOTTOM - P_TOP}
              rx="2"
              fill="var(--bg-segmented)"
            />

            {/* Positive (Up) Pitch Vernier Fill — GPU scaleY() */}
            <rect
              x={P_TRACK_X - 2}
              y={P_TOP}
              width="4"
              height={P_HALF}
              rx="2"
              fill={accentStroke}
              style={{
                transformOrigin: `${P_TRACK_X}px ${P_MID}px`,
                transform: `scaleY(${pitchNorm > 0 ? pitchNorm : 0})`,
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />

            {/* Negative (Down) Pitch Vernier Fill — GPU scaleY() */}
            <rect
              x={P_TRACK_X - 2}
              y={P_MID}
              width="4"
              height={P_HALF}
              rx="2"
              fill={accentStroke}
              style={{
                transformOrigin: `${P_TRACK_X}px ${P_MID}px`,
                transform: `scaleY(${pitchNorm < 0 ? Math.abs(pitchNorm) : 0})`,
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />

            {/* 0° Center Hairline */}
            <line
              x1={P_TRACK_X - 4}
              y1={P_MID}
              x2={P_TRACK_X + 4}
              y2={P_MID}
              stroke="var(--surface-card)"
              strokeWidth="1.2"
            />

            {/* Machined Notched Thumb — GPU translate3d() */}
            <g
              style={{
                transform: `translate3d(0, ${pitchOffsetPx.toFixed(2)}px, 0)`,
                transition: 'transform 380ms var(--spring-bouncy)',
              }}
            >
              <rect
                x={P_TRACK_X - 7}
                y={P_MID - 3.5}
                width="14"
                height="7"
                rx="2.5"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="1.4"
              />
              <line
                x1={P_TRACK_X - 3.5}
                y1={P_MID}
                x2={P_TRACK_X + 3.5}
                y2={P_MID}
                stroke="var(--surface-card)"
                strokeWidth="1"
                strokeLinecap="round"
              />
            </g>
          </svg>

          <span className="num-mono text-[11px] font-semibold text-[var(--text-primary)]">
            {formatSignedDeg(effectivePitchDeg)}
          </span>
        </div>
      </div>

      {/* Calm Single-Line Compass Footer (zero duplicate Freewheel banner) */}
      <div className="flex min-h-[22px] items-center justify-center text-[11px]">
        {isWriteLocked && torqueEnabled ? (
          <button
            type="button"
            onClick={promptAuth}
            className="apple-press squircle-xs inline-flex cursor-pointer items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 py-0.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Lock className="h-3 w-3 shrink-0" />
            <span>
              {t('只读预览 · 登录管理员后可点击瞄准', 'Read-only · Sign in to aim')}
            </span>
          </button>
        ) : hoverAim && canCommand ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-2.5 py-0.5 text-[var(--sem-brand-text)]">
            <Crosshair className="h-3 w-3 shrink-0" />
            <span>
              {t('瞄准 偏航', 'Aim Yaw')}{' '}
              <span className="num-mono font-semibold">{hoverAim.yaw}</span>
              {' · '}
              {t('俯仰', 'Pitch')}{' '}
              <span className="num-mono font-semibold">{hoverAim.pitch}</span>
            </span>
          </span>
        ) : (
          <span className="text-[var(--text-muted)]">
            {t(
              '点击或拖动表盘瞄准 · 俯仰条支持方向键',
              'Click or drag dial to aim · Arrow keys adjust pitch'
            )}
          </span>
        )}
      </div>
    </div>
  );
}
