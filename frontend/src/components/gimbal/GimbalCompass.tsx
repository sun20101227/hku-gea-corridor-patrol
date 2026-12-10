import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Crosshair, Lock, Unlock } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { PresetSpot } from '../../types/sentinel';
import {
  PITCH_SPAN,
  SERVO_CENTER,
  SERVO_MAX,
  SERVO_MIN,
  clamp,
  formatSignedDeg,
  getSpotStateVisual,
  padOffsetToTicks,
  projectPoseToPad,
} from './gimbalMath';

export interface GimbalCompassProps {
  yaw: number;
  pitch: number;
  yawDeg: number;
  pitchDeg: number;
  moving: boolean;
  torqueEnabled: boolean;
  presets: PresetSpot[];
  activeSpotId: string;
  onMoveGimbal: (yaw?: number, pitch?: number) => void;
}

const DIAL_SIZE = 240;
const CX = 120;
const CY = 120;
const R_OUTER = 92;
const R_RING = 77;
const R_PAD = 63;
const R_PAD_USABLE = 52;

const P_VIEW_W = 68;
const P_VIEW_H = 220;
const P_TOP = 28;
const P_BOTTOM = 192;
const P_MID = (P_TOP + P_BOTTOM) / 2;
const P_HALF = (P_BOTTOM - P_TOP) / 2;

export function GimbalCompass({
  yaw,
  pitch,
  yawDeg,
  pitchDeg,
  moving,
  torqueEnabled,
  presets,
  activeSpotId,
  onMoveGimbal,
}: GimbalCompassProps) {
  const { t } = useLocale();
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

  // 72 precision radial ticks around outer bezel
  const ticks = useMemo(() => {
    const list: Array<{
      deg: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      major: boolean;
      cardinal: boolean;
    }> = [];
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = ((deg - 90) * Math.PI) / 180;
      const cardinal = deg % 90 === 0;
      const major = deg % 30 === 0;
      const inner = cardinal ? R_OUTER - 7.5 : major ? R_OUTER - 5 : R_OUTER - 3;
      list.push({
        deg,
        x1: CX + inner * Math.cos(rad),
        y1: CY + inner * Math.sin(rad),
        x2: CX + R_OUTER * Math.cos(rad),
        y2: CY + R_OUTER * Math.sin(rad),
        major,
        cardinal,
      });
    }
    return list;
  }, []);

  const pitchTicks = useMemo(() => {
    const list: Array<{ deg: number; y: number; major: boolean }> = [];
    for (let deg = -90; deg <= 90; deg += 15) {
      const y = P_MID - (deg / 90) * P_HALF;
      list.push({ deg, y, major: deg % 45 === 0 });
    }
    return list;
  }, []);

  const effectiveYawDeg = Number.isFinite(yawDeg)
    ? clamp(yawDeg, -180, 180)
    : ((yaw - SERVO_CENTER) / SERVO_CENTER) * 180;
  const effectivePitchDeg = Number.isFinite(pitchDeg)
    ? clamp(pitchDeg, -90, 90)
    : ((pitch - SERVO_CENTER) / PITCH_SPAN) * 90;

  // Polar-clamped 2D reticle projection (NEVER escapes R_PAD_USABLE)
  const livePad = projectPoseToPad(yaw, pitch, CX, CY, R_PAD_USABLE);

  // Pitch vertical fill ratios (GPU scaleY from P_MID)
  const pitchNorm = clamp((pitch - SERVO_CENTER) / PITCH_SPAN, -1, 1);
  const pitchOffsetPx = -pitchNorm * P_HALF;

  // Preset markers attached directly near their polar-clamped (px, py) dots
  const presetMarkers = useMemo(() => {
    const projected = presets.map((preset) => {
      const p = projectPoseToPad(preset.yaw, preset.pitch, CX, CY, R_PAD_USABLE - 4);
      const deg = ((preset.yaw - SERVO_CENTER) / SERVO_CENTER) * 180;
      return { preset, p, deg };
    });

    return projected.map(({ preset, p, deg }) => {
      // Attach pill directly to its own dot (~14px offset) without overlapping neighbors:
      // left-side presets offset up-left, right-side up-right, center presets below dot.
      let offX = 0;
      let offY = 15;
      if (p.dx < -5) {
        offX = -11;
        offY = -13;
      } else if (p.dx > 5) {
        offX = 11;
        offY = -13;
      } else if (p.dy > 20) {
        offY = -14;
      }

      const lx = clamp(p.x + offX, CX - R_PAD + 14, CX + R_PAD - 14);
      const ly = clamp(p.y + offY, CY - R_PAD + 10, CY + R_PAD - 10);
      const pillW = Math.max(20, preset.id.length * 7 + 10);

      return { preset, p, deg, lx, ly, pillW };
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

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center justify-center gap-3 sm:gap-4">
        {/* 220x220 Animated Precision Compass Dial */}
        <div className="relative select-none">
          <svg
            ref={dialSvgRef}
            viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
            className="h-[212px] w-[212px] sm:h-[224px] sm:w-[224px]"
            role="img"
            aria-label={t(
              `双轴云台罗盘：偏航 ${Math.round(yaw)} 刻（${formatSignedDeg(effectiveYawDeg)}），俯仰 ${Math.round(pitch)} 刻（${formatSignedDeg(effectivePitchDeg)}）`,
              `Dual-axis gimbal compass: yaw ${Math.round(yaw)} ticks (${formatSignedDeg(effectiveYawDeg)}), pitch ${Math.round(pitch)} ticks (${formatSignedDeg(effectivePitchDeg)})`
            )}
          >
            {/* Outer bezel hairline */}
            <circle
              cx={CX}
              cy={CY}
              r={R_OUTER + 3}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />

            {/* 72 radial bezel ticks */}
            {ticks.map((tick) => (
              <line
                key={tick.deg}
                x1={tick.x1}
                y1={tick.y1}
                x2={tick.x2}
                y2={tick.y2}
                stroke={
                  tick.deg === 0
                    ? accentStroke
                    : tick.cardinal
                      ? 'var(--text-secondary)'
                      : tick.major
                        ? 'var(--text-muted)'
                        : 'var(--border-strong)'
                }
                strokeWidth={
                  tick.deg === 0 ? 1.8 : tick.cardinal ? 1.3 : tick.major ? 1 : 0.7
                }
                strokeLinecap="round"
                opacity={tick.cardinal ? 0.92 : tick.major ? 0.68 : 0.5}
              />
            ))}

            {/* 2048 Top Center Detent Triangle */}
            <path
              d={`M ${CX} ${CY - R_OUTER - 1} L ${CX - 3.8} ${CY - R_OUTER - 6.5} L ${CX + 3.8} ${CY - R_OUTER - 6.5} Z`}
              fill={accentStroke}
            />

            {/* Crisp >= 9.5px Cardinal Labels (zero edge clipping) */}
            <text
              x={CX}
              y="14"
              textAnchor="middle"
              className="telemetry-num text-[9.5px] font-semibold"
              fill={torqueEnabled ? 'var(--sem-brand-text)' : 'var(--sem-warn-text)'}
            >
              2048
            </text>
            <text
              x="236"
              y={CY + 3.5}
              textAnchor="end"
              className="telemetry-num fill-[var(--text-secondary)] text-[9.5px] font-medium"
            >
              +90°
            </text>
            <text
              x="4"
              y={CY + 3.5}
              textAnchor="start"
              className="telemetry-num fill-[var(--text-secondary)] text-[9.5px] font-medium"
            >
              -90°
            </text>
            <text
              x={CX}
              y="234"
              textAnchor="middle"
              className="telemetry-num fill-[var(--text-secondary)] text-[9.5px] font-medium"
            >
              ±180°
            </text>

            {/* Yaw Ring Base Track */}
            <circle
              cx={CX}
              cy={CY}
              r={R_RING}
              fill="none"
              stroke="var(--bg-segmented)"
              strokeWidth="3.5"
            />

            {/* Preset Waypoint Markers on Yaw Ring */}
            {presetMarkers.map(({ preset, deg }) => {
              const rad = ((deg - 90) * Math.PI) / 180;
              const rx = CX + R_RING * Math.cos(rad);
              const ry = CY + R_RING * Math.sin(rad);
              const isActive = preset.id === activeSpotId;
              const st = getSpotStateVisual(preset.last_state, t);
              return (
                <circle
                  key={`ring-${preset.id}`}
                  cx={rx}
                  cy={ry}
                  r={isActive ? 3.8 : 2.8}
                  fill={isActive ? 'var(--sem-brand-solid)' : st.dotColor}
                  stroke="var(--surface-card)"
                  strokeWidth="1.3"
                />
              );
            })}

            {/* Smooth CSS-Rotated Yaw Needle & On-Ring Indicator (zero chord cutting) */}
            <g
              style={{
                transform: `rotate(${effectiveYawDeg.toFixed(2)}deg)`,
                transformOrigin: `${CX}px ${CY}px`,
                transition: 'transform 220ms var(--ease-settle)',
              }}
            >
              {/* Precision pointer tick between bezel & yaw ring */}
              <line
                x1={CX}
                y1={CY - R_RING - 6}
                x2={CX}
                y2={CY - R_PAD - 3}
                stroke={accentStroke}
                strokeWidth="2"
                strokeLinecap="round"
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
                r="5"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="2"
              />
            </g>

            {/* Inner Recessed Interactive Click-to-Aim Pad */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill={torqueEnabled ? 'var(--surface-sunken)' : 'var(--sem-warn-tint)'}
              stroke={
                torqueEnabled ? 'var(--border-subtle)' : 'var(--sem-warn-solid)'
              }
              strokeWidth={torqueEnabled ? '1' : '1.5'}
              strokeDasharray={torqueEnabled ? undefined : '4 3'}
            />

            {/* Concentric ±45° Guide Ring & Center 2048 Crosshair */}
            <circle
              cx={CX}
              cy={CY}
              r={R_PAD_USABLE * 0.5}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="1"
              strokeDasharray="2.5 3"
            />
            <line
              x1={CX - R_PAD + 6}
              y1={CY}
              x2={CX + R_PAD - 6}
              y2={CY}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <line
              x1={CX}
              y1={CY - R_PAD + 6}
              x2={CX}
              y2={CY + R_PAD - 6}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            <circle
              cx={CX}
              cy={CY}
              r="2.2"
              fill="none"
              stroke="var(--text-muted)"
              strokeWidth="1"
            />

            {/* Attached Preset Waypoint Dots & Crisp >= 9.5px Pills */}
            {presetMarkers.map(({ preset, p, lx, ly, pillW }) => {
              const isActive = preset.id === activeSpotId;
              const st = getSpotStateVisual(preset.last_state, t);
              return (
                <g key={`pad-${preset.id}`} className="pointer-events-none">
                  <line
                    x1={p.x}
                    y1={p.y}
                    x2={lx}
                    y2={ly}
                    stroke={
                      isActive ? 'var(--sem-brand-border)' : 'var(--border-strong)'
                    }
                    strokeWidth="0.9"
                  />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isActive ? 3.8 : 2.8}
                    fill={st.dotColor}
                    stroke="var(--surface-card)"
                    strokeWidth="1.2"
                  />
                  <rect
                    x={lx - pillW / 2}
                    y={ly - 7}
                    width={pillW}
                    height="14"
                    rx="7"
                    fill="var(--surface-card)"
                    stroke={
                      isActive ? 'var(--sem-brand-solid)' : 'var(--border-strong)'
                    }
                    strokeWidth={isActive ? '1.1' : '0.8'}
                  />
                  <text
                    x={lx}
                    y={ly + 3.2}
                    textAnchor="middle"
                    className="telemetry-num text-[9.5px] font-semibold"
                    fill={
                      isActive ? 'var(--sem-brand-text)' : 'var(--text-primary)'
                    }
                  >
                    {preset.id}
                  </text>
                </g>
              );
            })}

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
                transition: 'transform 200ms var(--ease-settle)',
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
                r="5.5"
                fill={accentStroke}
                stroke="var(--surface-card)"
                strokeWidth="2"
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

        {/* Keyboard-Accessible Vertical Pitch Elevation Bar */}
        <div className="flex flex-col items-center select-none">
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
            className={`h-[208px] w-[66px] touch-none rounded-[var(--radius-sm)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] sm:h-[218px] ${
              !torqueEnabled
                ? 'cursor-not-allowed opacity-75'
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
            <text
              x="28"
              y="14"
              textAnchor="middle"
              className="fill-[var(--text-secondary)] text-[9.5px] font-semibold tracking-[0.04em]"
            >
              {t('俯仰', 'PITCH')}
            </text>

            {/* Elevation Scale Ticks (+90°, 0°, -90°) */}
            {pitchTicks.map((tick) => (
              <g key={tick.deg}>
                <line
                  x1={tick.major ? 10 : 14}
                  y1={tick.y}
                  x2={21}
                  y2={tick.y}
                  stroke={
                    tick.deg === 0
                      ? accentStroke
                      : tick.major
                        ? 'var(--text-secondary)'
                        : 'var(--border-strong)'
                  }
                  strokeWidth={tick.deg === 0 ? 1.6 : tick.major ? 1.1 : 0.75}
                  strokeLinecap="round"
                />
                {tick.deg === 90 && (
                  <text
                    x="37"
                    y={tick.y + 3.2}
                    className="telemetry-num fill-[var(--text-secondary)] text-[9.5px]"
                  >
                    +90°
                  </text>
                )}
                {tick.deg === 0 && (
                  <text
                    x="37"
                    y={tick.y + 3.2}
                    className="telemetry-num text-[9.5px] font-semibold"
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
                    className="telemetry-num fill-[var(--text-secondary)] text-[9.5px]"
                  >
                    -90°
                  </text>
                )}
              </g>
            ))}

            {/* Vertical Track */}
            <rect
              x="25"
              y={P_TOP}
              width="6"
              height={P_BOTTOM - P_TOP}
              rx="3"
              fill="var(--bg-segmented)"
            />

            {/* Positive (Up) Pitch Fill — GPU scaleY() */}
            <rect
              x="25"
              y={P_TOP}
              width="6"
              height={P_HALF}
              rx="3"
              fill={accentStroke}
              style={{
                transformOrigin: `28px ${P_MID}px`,
                transform: `scaleY(${pitchNorm > 0 ? pitchNorm : 0})`,
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />

            {/* Negative (Down) Pitch Fill — GPU scaleY() */}
            <rect
              x="25"
              y={P_MID}
              width="6"
              height={P_HALF}
              rx="3"
              fill={accentStroke}
              style={{
                transformOrigin: `28px ${P_MID}px`,
                transform: `scaleY(${pitchNorm < 0 ? Math.abs(pitchNorm) : 0})`,
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />

            {/* 2048 Center Reference Line */}
            <line
              x1="23"
              y1={P_MID}
              x2="33"
              y2={P_MID}
              stroke="var(--surface-card)"
              strokeWidth="1.4"
            />

            {/* GPU-Translated Pitch Thumb Indicator */}
            <circle
              cx="28"
              cy={P_MID}
              r="5.2"
              fill={accentStroke}
              stroke="var(--surface-card)"
              strokeWidth="2"
              style={{
                transform: `translate3d(0, ${pitchOffsetPx.toFixed(2)}px, 0)`,
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />

            <text
              x="28"
              y="212"
              textAnchor="middle"
              className="telemetry-num fill-[var(--text-primary)] text-[10px] font-semibold"
            >
              {formatSignedDeg(effectivePitchDeg)}
            </text>
          </svg>
        </div>
      </div>

      {/* Live Interactive / Freewheel / Auth Status Footer */}
      <div className="telemetry-num flex min-h-[22px] items-center justify-center text-[11px]">
        {!torqueEnabled ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-2.5 py-0.5 font-sans font-medium text-[var(--sem-warn-text)]">
            <Unlock className="h-3 w-3 shrink-0" />
            <span>
              {t('自由释放模式 · 点击瞄准已锁定', 'Freewheel mode · Click-to-aim locked')}
            </span>
          </span>
        ) : isWriteLocked ? (
          <button
            type="button"
            onClick={promptAuth}
            className="motion-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 py-0.5 font-sans font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Lock className="h-3 w-3 shrink-0" />
            <span>
              {t('只读预览 · 登录管理员后可点击瞄准', 'Read-only · Sign in to aim')}
            </span>
          </button>
        ) : hoverAim ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-2.5 py-0.5 text-[var(--sem-brand-text)]">
            <Crosshair className="h-3 w-3 shrink-0" />
            <span>
              {t(
                `瞄准 偏航 ${hoverAim.yaw} · 俯仰 ${hoverAim.pitch}`,
                `Aim Yaw ${hoverAim.yaw} · Pitch ${hoverAim.pitch}`
              )}
            </span>
          </span>
        ) : (
          <span className="font-sans text-[var(--text-muted)]">
            {t(
              '点击或拖动表盘瞄准 · 俯仰条支持方向键',
              'Click or drag dial to aim · Pitch bar supports arrow keys'
            )}
          </span>
        )}
      </div>
    </div>
  );
}
