import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDashed,
  Compass,
  Cpu,
  Crosshair,
  Gauge,
  Move,
  Navigation,
  Pause,
  Play,
  QrCode,
  Repeat,
  RotateCcw,
  Route,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  StepForward,
  Thermometer,
  Zap,
} from 'lucide-react';
import { useLocale } from '../i18n';
import type {
  DetectionState,
  PatrolStateV3,
  PidConfig,
  PresetSpot,
  RecognitionConfigPatch,
  RecognitionMode,
  SentinelState,
  SystemMode,
  ThresholdConfig,
} from '../types/sentinel';

export interface GimbalHudProps {
  data: SentinelState;
  onSetMode: (m: SystemMode) => void;
  onTogglePatrol: (r: boolean) => void;
  onGotoPreset: (id: string) => void;
  onSavePose: (id: string) => void;
  onMoveGimbal: (yaw?: number, pitch?: number) => void;
  onJogGimbal: (dy: number, dp: number) => void;
  onCenterGimbal: () => void;
  onOpenCalibration: () => void;
  onUpdatePid: (p: Partial<PidConfig>) => void;
  onUpdateThresholds: (t: Partial<ThresholdConfig>) => void;
  onSetTorque?: (enabled: boolean) => Promise<void> | void;
  onUpdateRecognitionConfig?: (patch: RecognitionConfigPatch) => Promise<void> | void;
  onAdvanceRound?: () => Promise<void> | void;
}

const TICK_MIN = 0;
const TICK_MAX = 4095;
const TICK_CENTER = 2048;
const PITCH_SPAN = 1024; // ±1024 ticks = ±90°
const JOG_STEP = 80;

const DEFAULT_PID: PidConfig = {
  kp_x: 0.22,
  ki_x: 0.0,
  kd_x: 0.04,
  kp_y: 0.22,
  ki_y: 0.0,
  kd_y: 0.04,
  deadzone: 30,
  max_output: 500,
  reverse_x: true,
  reverse_y: true,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatSignedDeg(deg: number): string {
  const safe = Number.isFinite(deg) ? deg : 0;
  const sign = safe > 0.05 ? '+' : safe < -0.05 ? '-' : '';
  return `${sign}${Math.abs(safe).toFixed(1)}°`;
}

function formatOffset(tick: number, midLabel: string): string {
  const delta = Math.round(tick) - TICK_CENTER;
  if (Math.abs(delta) <= 3) return midLabel;
  return `${delta > 0 ? '+' : ''}${delta}`;
}

function formatHostPlatform(raw: string | undefined, locale: 'zh' | 'en'): string {
  const base = raw?.trim();
  if (!base) return '';
  if (locale === 'en') return base;
  return base
    .replace(/Windows Dev \(Sim\)/gi, 'Windows 开发仿真')
    .replace(/macOS Dev \(Sim\)/gi, 'macOS 开发仿真')
    .replace(/Simulated/gi, '仿真')
    .replace(/\(Sim\)/gi, '（仿真）');
}

function getDefaultLocationCoeff(spotId: string): number {
  const upper = spotId.toUpperCase();
  if (upper === 'C' || upper.endsWith('-C')) return 1;
  return 3;
}

function getDefaultArucoId(spotId: string, index: number): number {
  const upper = spotId.toUpperCase();
  if (upper === 'A' || upper.endsWith('-A')) return 0;
  if (upper === 'B' || upper.endsWith('-B')) return 1;
  if (upper === 'C' || upper.endsWith('-C')) return 2;
  return index;
}

function getSpotStateVisual(
  state: DetectionState,
  t: (zh: string, en: string) => string,
  v3Override?: PatrolStateV3
): {
  label: string;
  dotColor: string;
  pillBg: string;
  pillText: string;
  pulse: boolean;
} {
  if (v3Override === 'UNKNOWN_OBJ') {
    return {
      label: t('认不出', 'UNKNOWN'),
      dotColor: 'var(--accent-warn)',
      pillBg: 'color-mix(in srgb, var(--accent-warn) 14%, transparent)',
      pillText: 'var(--accent-warn)',
      pulse: true,
    };
  }
  if (v3Override === 'UNKNOWN_SPOT') {
    return {
      label: t('未知点位', 'UNKNOWN SPOT'),
      dotColor: 'var(--accent-review)',
      pillBg: 'color-mix(in srgb, var(--accent-review) 14%, transparent)',
      pillText: 'var(--accent-review)',
      pulse: false,
    };
  }

  switch (state) {
    case 'CLEAR':
      return {
        label: t('畅通', 'CLEAR'),
        dotColor: 'var(--accent-clear)',
        pillBg: 'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
        pillText: 'var(--accent-clear)',
        pulse: false,
      };
    case 'BLOCKED':
      return {
        label: t('有东西', 'DETECTED'),
        dotColor: 'var(--accent-danger)',
        pillBg: 'color-mix(in srgb, var(--accent-danger) 14%, transparent)',
        pillText: 'var(--accent-danger)',
        pulse: true,
      };
    case 'CHECKING':
      return {
        label: t('复核中', 'CHECKING'),
        dotColor: 'var(--accent-warn)',
        pillBg: 'color-mix(in srgb, var(--accent-warn) 14%, transparent)',
        pillText: 'var(--accent-warn)',
        pulse: true,
      };
    case 'UNREADABLE':
      return {
        label: t('看不清', 'UNREADABLE'),
        dotColor: 'var(--accent-review)',
        pillBg: 'color-mix(in srgb, var(--accent-review) 14%, transparent)',
        pillText: 'var(--accent-review)',
        pulse: false,
      };
    case 'MISALIGNED':
      return {
        label: t('对不准', 'MISALIGNED'),
        dotColor: 'var(--accent-review)',
        pillBg: 'color-mix(in srgb, var(--accent-review) 14%, transparent)',
        pillText: 'var(--accent-review)',
        pulse: false,
      };
    case 'NO_REF':
    default:
      return {
        label: t('无基准', 'NO REF'),
        dotColor: 'var(--text-muted)',
        pillBg: 'var(--bg-control)',
        pillText: 'var(--text-muted)',
        pulse: false,
      };
  }
}

/** Build an SVG arc path from 12 o'clock (0° compass) to targetDeg (-180..+180). */
function describeCompassArc(
  cx: number,
  cy: number,
  radius: number,
  targetDeg: number
): string | null {
  const clampedDeg = clamp(targetDeg, -179.6, 179.6);
  if (Math.abs(clampedDeg) < 0.6) return null;

  const startRad = -Math.PI / 2;
  const endRad = ((clampedDeg - 90) * Math.PI) / 180;
  const x1 = cx + radius * Math.cos(startRad);
  const y1 = cy + radius * Math.sin(startRad);
  const x2 = cx + radius * Math.cos(endRad);
  const y2 = cy + radius * Math.sin(endRad);

  const sweepFlag = clampedDeg >= 0 ? 1 : 0;
  const largeArcFlag = Math.abs(clampedDeg) > 180 ? 1 : 0;

  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${largeArcFlag} ${sweepFlag} ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/* ============================================================================
   Hairline Range Slider
   ============================================================================ */
interface AppleSliderProps {
  label: string;
  sublabel?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  formatValue: (v: number) => string;
  onChange: (value: number) => void;
}

function AppleSlider({
  label,
  sublabel,
  value,
  min,
  max,
  step,
  formatValue,
  onChange,
}: AppleSliderProps) {
  const [draft, setDraft] = useState<number>(value);
  const isDraggingRef = useRef(false);
  const lastEmitRef = useRef(0);

  useEffect(() => {
    if (!isDraggingRef.current) {
      setDraft(value);
    }
  }, [value]);

  const pct = clamp(((draft - min) / (max - min)) * 100, 0, 100);

  const handleInput = (next: number) => {
    setDraft(next);
    const now = performance.now();
    if (now - lastEmitRef.current >= 70) {
      lastEmitRef.current = now;
      onChange(next);
    }
  };

  const handleCommit = (next: number) => {
    isDraggingRef.current = false;
    setDraft(next);
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <span className="text-[12.5px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
            {label}
          </span>
          {sublabel && (
            <span className="telemetry-num ml-1.5 text-[11px] text-[var(--text-muted)]">
              {sublabel}
            </span>
          )}
        </div>
        <span className="telemetry-num shrink-0 rounded-md bg-[var(--bg-inset)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)]">
          {formatValue(draft)}
        </span>
      </div>

      <div className="group relative flex h-5 items-center">
        <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
          <div
            className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-75"
            style={{
              width: `${pct}%`,
              backgroundColor: 'var(--accent-brand)',
            }}
          />
        </div>

        <div
          className="pointer-events-none absolute top-1/2 h-[15px] w-[15px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-transform duration-150 group-hover:scale-110"
          style={{
            left: `${pct}%`,
            boxShadow:
              '0 1px 3px rgba(0, 0, 0, 0.26), 0 0 0 0.5px rgba(0, 0, 0, 0.08)',
          }}
        />

        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={draft}
          aria-label={label}
          onPointerDown={() => {
            isDraggingRef.current = true;
          }}
          onChange={(e) => handleInput(parseFloat(e.target.value))}
          onPointerUp={(e) =>
            handleCommit(parseFloat((e.target as HTMLInputElement).value))
          }
          onBlur={(e) => handleCommit(parseFloat(e.target.value))}
          onKeyUp={(e) =>
            handleCommit(parseFloat((e.target as HTMLInputElement).value))
          }
          className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>
    </div>
  );
}

/* ============================================================================
   Capsule Toggle Switch
   ============================================================================ */
interface AppleSwitchProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function AppleSwitch({ label, description, checked, onChange }: AppleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] bg-[var(--bg-inset)] px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--bg-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
    >
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
          {label}
        </div>
        {description && (
          <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
            {description}
          </div>
        )}
      </div>
      <span
        className="relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200"
        style={{
          backgroundColor: checked
            ? 'var(--accent-clear)'
            : 'var(--bg-segmented)',
        }}
      >
        <span
          className="h-[18px] w-[18px] rounded-full bg-white transition-transform duration-200"
          style={{
            transform: checked ? 'translateX(16px)' : 'translateX(0px)',
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.24)',
          }}
        />
      </span>
    </button>
  );
}

/* ============================================================================
   Precision 2-Axis Gimbal Compass Dial & Vertical Pitch Elevation Bar
   ============================================================================ */
interface GimbalCompassInstrumentProps {
  yaw: number;
  pitch: number;
  yawDeg: number;
  pitchDeg: number;
  moving: boolean;
  presets: PresetSpot[];
  activeSpotId: string;
  onMoveGimbal: (yaw?: number, pitch?: number) => void;
}

function GimbalCompassInstrument({
  yaw,
  pitch,
  yawDeg,
  pitchDeg,
  moving,
  presets,
  activeSpotId,
  onMoveGimbal,
}: GimbalCompassInstrumentProps) {
  const { t } = useLocale();
  const dialSvgRef = useRef<SVGSVGElement | null>(null);
  const pitchSvgRef = useRef<SVGSVGElement | null>(null);
  const [hoverAim, setHoverAim] = useState<{
    x: number;
    y: number;
    yaw: number;
    pitch: number;
  } | null>(null);
  const draggingPadRef = useRef(false);
  const draggingPitchRef = useRef(false);
  const lastMoveEmitRef = useRef(0);

  // Zero-overlap concentric compass geometry (240x240)
  const DIAL_SIZE = 240;
  const CX = 120;
  const CY = 120;
  const R_OUTER = 96;
  const R_ARC = 79;
  const R_PAD = 65;
  const R_PAD_USABLE = 54;

  // Pitch bar geometry (60x216)
  const P_TOP = 24;
  const P_BOTTOM = 190;
  const P_MID = (P_TOP + P_BOTTOM) / 2;
  const P_HALF = (P_BOTTOM - P_TOP) / 2;

  const ticks = useMemo(() => {
    const items: Array<{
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
      const inner = cardinal ? R_OUTER - 7.5 : major ? R_OUTER - 5.2 : R_OUTER - 3.2;
      items.push({
        deg,
        x1: CX + inner * Math.cos(rad),
        y1: CY + inner * Math.sin(rad),
        x2: CX + R_OUTER * Math.cos(rad),
        y2: CY + R_OUTER * Math.sin(rad),
        major,
        cardinal,
      });
    }
    return items;
  }, []);

  const pitchScaleTicks = useMemo(() => {
    const items: Array<{ deg: number; y: number; major: boolean }> = [];
    for (let deg = -90; deg <= 90; deg += 15) {
      const y = P_MID - (deg / 90) * P_HALF;
      items.push({ deg, y, major: deg % 45 === 0 });
    }
    return items;
  }, [P_HALF, P_MID]);

  const effectiveYawDeg = Number.isFinite(yawDeg)
    ? yawDeg
    : ((yaw - TICK_CENTER) / TICK_CENTER) * 180;
  const effectivePitchDeg = Number.isFinite(pitchDeg)
    ? pitchDeg
    : ((pitch - TICK_CENTER) / PITCH_SPAN) * 90;

  // Precompute radially-staggered compass label positions along each preset's yaw ray
  const presetCompassLayout = useMemo(() => {
    const raw = presets.map((preset) => {
      const deg = ((preset.yaw - TICK_CENTER) / TICK_CENTER) * 180;
      return { preset, deg };
    });
    const sorted = [...raw].sort((a, b) => a.deg - b.deg);
    const radiusById = new Map<string, number>();
    let prevDeg: number | null = null;
    let prevTier = 0;
    for (const item of sorted) {
      let tier = 0;
      if (prevDeg !== null && Math.abs(item.deg - prevDeg) < 24) {
        tier = prevTier === 0 ? 1 : 0;
      }
      radiusById.set(item.preset.id, tier === 0 ? 52.5 : 41);
      prevDeg = item.deg;
      prevTier = tier;
    }
    return raw.map(({ preset, deg }) => {
      const rad = ((deg - 90) * Math.PI) / 180;
      const rLabel = radiusById.get(preset.id) ?? 52.5;
      return {
        preset,
        deg,
        ringX: CX + R_ARC * Math.cos(rad),
        ringY: CY + R_ARC * Math.sin(rad),
        labelX: CX + rLabel * Math.cos(rad),
        labelY: CY + rLabel * Math.sin(rad),
      };
    });
  }, [presets]);

  // Live indicator coordinates
  const arcPath = describeCompassArc(CX, CY, R_ARC, effectiveYawDeg);
  const yawRad = ((effectiveYawDeg - 90) * Math.PI) / 180;
  const yawDotX = CX + R_ARC * Math.cos(yawRad);
  const yawDotY = CY + R_ARC * Math.sin(yawRad);

  const liveNormX = clamp((yaw - TICK_CENTER) / TICK_CENTER, -1, 1);
  const liveNormY = clamp((pitch - TICK_CENTER) / PITCH_SPAN, -1, 1);
  const livePadX = CX + liveNormX * R_PAD_USABLE;
  const livePadY = CY - liveNormY * R_PAD_USABLE;

  const pitchFillY = P_MID - liveNormY * P_HALF;
  const pitchBarTop = Math.min(P_MID, pitchFillY);
  const pitchBarHeight = Math.max(2, Math.abs(pitchFillY - P_MID));

  const computePadTarget = useCallback(
    (clientX: number, clientY: number) => {
      const svg = dialSvgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;

      const svgX = ((clientX - rect.left) / rect.width) * DIAL_SIZE;
      const svgY = ((clientY - rect.top) / rect.height) * DIAL_SIZE;
      let dx = svgX - CX;
      let dy = svgY - CY;

      const dist = Math.hypot(dx, dy);
      if (dist > R_PAD_USABLE) {
        dx = (dx / dist) * R_PAD_USABLE;
        dy = (dy / dist) * R_PAD_USABLE;
      }

      const normX = clamp(dx / R_PAD_USABLE, -1, 1);
      const normY = clamp(-dy / R_PAD_USABLE, -1, 1);

      return {
        x: CX + dx,
        y: CY + dy,
        yaw: Math.round(clamp(TICK_CENTER + normX * TICK_CENTER, TICK_MIN, TICK_MAX)),
        pitch: Math.round(clamp(TICK_CENTER + normY * PITCH_SPAN, TICK_MIN, TICK_MAX)),
      };
    },
    []
  );

  const emitGimbalThrottled = useCallback(
    (targetYaw?: number, targetPitch?: number, immediate = false) => {
      const now = performance.now();
      if (immediate || now - lastMoveEmitRef.current >= 90) {
        lastMoveEmitRef.current = now;
        onMoveGimbal(targetYaw, targetPitch);
      }
    },
    [onMoveGimbal]
  );

  const handlePadPointerDown = (e: React.PointerEvent<SVGCircleElement>) => {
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
    setHoverAim(target);
    if (draggingPadRef.current) {
      emitGimbalThrottled(target.yaw, target.pitch, false);
    }
  };

  const handlePadPointerUp = (e: React.PointerEvent<SVGCircleElement>) => {
    if (!draggingPadRef.current) return;
    const target = computePadTarget(e.clientX, e.clientY);
    draggingPadRef.current = false;
    if (target) {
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

  const computePitchTarget = useCallback(
    (clientY: number) => {
      const svg = pitchSvgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      if (!rect.height) return null;
      const svgY = ((clientY - rect.top) / rect.height) * 216;
      const normY = clamp((P_MID - svgY) / P_HALF, -1, 1);
      return Math.round(clamp(TICK_CENTER + normY * PITCH_SPAN, TICK_MIN, TICK_MAX));
    },
    [P_HALF, P_MID]
  );

  const handlePitchPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingPitchRef.current = true;
    emitGimbalThrottled(undefined, nextPitch, true);
  };

  const handlePitchPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingPitchRef.current) return;
    const nextPitch = computePitchTarget(e.clientY);
    if (nextPitch !== null) {
      emitGimbalThrottled(undefined, nextPitch, false);
    }
  };

  const handlePitchPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingPitchRef.current) return;
    const nextPitch = computePitchTarget(e.clientY);
    draggingPitchRef.current = false;
    if (nextPitch !== null) {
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

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center justify-center gap-3 sm:gap-4">
        <div className="relative select-none">
          <svg
            ref={dialSvgRef}
            viewBox="0 0 240 240"
            className="h-[196px] w-[196px] sm:h-[212px] sm:w-[212px]"
            role="img"
            aria-label={t(
              `双轴云台罗盘：偏航 ${Math.round(yaw)} 刻 (${formatSignedDeg(effectiveYawDeg)})，俯仰 ${Math.round(pitch)} 刻 (${formatSignedDeg(effectivePitchDeg)})`,
              `Dual-axis gimbal compass: yaw ${Math.round(yaw)} ticks (${formatSignedDeg(effectiveYawDeg)}), pitch ${Math.round(pitch)} ticks (${formatSignedDeg(effectivePitchDeg)})`
            )}
          >
            <circle
              cx={CX}
              cy={CY}
              r={R_OUTER + 3.5}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />

            {ticks.map((tick) => (
              <line
                key={tick.deg}
                x1={tick.x1}
                y1={tick.y1}
                x2={tick.x2}
                y2={tick.y2}
                stroke={
                  tick.deg === 0
                    ? 'var(--accent-brand)'
                    : tick.cardinal
                      ? 'var(--text-secondary)'
                      : tick.major
                        ? 'var(--text-muted)'
                        : 'var(--border-strong)'
                }
                strokeWidth={
                  tick.deg === 0 ? 1.8 : tick.cardinal ? 1.25 : tick.major ? 0.95 : 0.65
                }
                strokeLinecap="round"
                opacity={tick.cardinal ? 0.92 : tick.major ? 0.68 : 0.52}
              />
            ))}

            <path
              d={`M ${CX} ${CY - R_OUTER - 1} L ${CX - 3.6} ${CY - R_OUTER - 6.5} L ${CX + 3.6} ${CY - R_OUTER - 6.5} Z`}
              fill="var(--accent-brand)"
            />

            <text
              x={CX}
              y="12"
              textAnchor="middle"
              className="telemetry-num fill-[var(--accent-brand)] text-[8px] font-semibold"
            >
              2048
            </text>
            <text
              x="237"
              y={CY + 2.8}
              textAnchor="end"
              className="telemetry-num fill-[var(--text-muted)] text-[7.5px] font-medium"
            >
              +90°
            </text>
            <text
              x="3"
              y={CY + 2.8}
              textAnchor="start"
              className="telemetry-num fill-[var(--text-muted)] text-[7.5px] font-medium"
            >
              -90°
            </text>
            <text
              x={CX}
              y="233"
              textAnchor="middle"
              className="telemetry-num fill-[var(--text-muted)] text-[7.5px] font-medium"
            >
              ±180°
            </text>

            <circle
              cx={CX}
              cy={CY}
              r={R_ARC}
              fill="none"
              stroke="var(--bg-segmented)"
              strokeWidth="3.2"
            />

            {arcPath && (
              <path
                d={arcPath}
                fill="none"
                stroke="var(--accent-brand)"
                strokeWidth="3.4"
                strokeLinecap="round"
                className="transition-all duration-150"
              />
            )}

            {presetCompassLayout.map(({ preset, ringX, ringY }) => {
              const isActive = preset.id === activeSpotId;
              const st = getSpotStateVisual(preset.last_state, t);
              return (
                <circle
                  key={`ring-${preset.id}`}
                  cx={ringX}
                  cy={ringY}
                  r={isActive ? 3.5 : 2.5}
                  fill={isActive ? 'var(--accent-brand)' : st.dotColor}
                  stroke="var(--bg-elevated)"
                  strokeWidth="1.2"
                />
              );
            })}

            <circle
              cx={yawDotX}
              cy={yawDotY}
              r="4.6"
              fill="var(--accent-brand)"
              stroke="var(--bg-elevated)"
              strokeWidth="2"
              className="transition-all duration-150"
            />

            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill="var(--bg-inset)"
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />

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
              x1={CX - R_PAD + 6}
              y1={CY}
              x2={CX + R_PAD - 6}
              y2={CY}
              stroke="var(--border-subtle)"
              strokeWidth="0.9"
            />
            <line
              x1={CX}
              y1={CY - R_PAD + 6}
              x2={CX}
              y2={CY + R_PAD - 6}
              stroke="var(--border-subtle)"
              strokeWidth="0.9"
            />
            <circle
              cx={CX}
              cy={CY}
              r="2"
              fill="none"
              stroke="var(--text-dim)"
              strokeWidth="1"
            />

            {presetCompassLayout.map(({ preset, labelX, labelY }) => {
              const isActive = preset.id === activeSpotId;
              const pNormX = clamp((preset.yaw - TICK_CENTER) / TICK_CENTER, -1, 1);
              const pNormY = clamp((preset.pitch - TICK_CENTER) / PITCH_SPAN, -1, 1);
              const px = CX + pNormX * R_PAD_USABLE;
              const py = CY - pNormY * R_PAD_USABLE;
              const st = getSpotStateVisual(preset.last_state, t);
              const pillW = Math.max(18, preset.id.length * 6 + 10);
              return (
                <g key={`pad-${preset.id}`} className="pointer-events-none">
                  <circle
                    cx={px}
                    cy={py}
                    r={isActive ? 3.4 : 2.3}
                    fill={st.dotColor}
                    fillOpacity={isActive ? 0.92 : 0.48}
                    stroke="var(--bg-elevated)"
                    strokeWidth={isActive ? 1.2 : 0.8}
                  />
                  <rect
                    x={labelX - pillW / 2}
                    y={labelY - 5.5}
                    width={pillW}
                    height="11"
                    rx="5.5"
                    fill="var(--bg-elevated)"
                    fillOpacity={isActive ? 0.95 : 0.82}
                    stroke={isActive ? 'var(--accent-brand)' : 'var(--border-subtle)'}
                    strokeWidth={isActive ? 0.9 : 0.7}
                  />
                  <text
                    x={labelX}
                    y={labelY + 2.3}
                    textAnchor="middle"
                    className="telemetry-num text-[6.5px] font-semibold"
                    fill={isActive ? 'var(--accent-brand)' : 'var(--text-secondary)'}
                  >
                    {preset.id}
                  </text>
                </g>
              );
            })}

            <line
              x1={CX}
              y1={CY}
              x2={livePadX}
              y2={livePadY}
              stroke="var(--accent-brand)"
              strokeOpacity="0.32"
              strokeWidth="1.2"
              strokeLinecap="round"
            />

            {hoverAim && (
              <g className="pointer-events-none">
                <line
                  x1={hoverAim.x - 8}
                  y1={hoverAim.y}
                  x2={hoverAim.x + 8}
                  y2={hoverAim.y}
                  stroke="var(--accent-brand)"
                  strokeOpacity="0.55"
                  strokeWidth="1"
                />
                <line
                  x1={hoverAim.x}
                  y1={hoverAim.y - 8}
                  x2={hoverAim.x}
                  y2={hoverAim.y + 8}
                  stroke="var(--accent-brand)"
                  strokeOpacity="0.55"
                  strokeWidth="1"
                />
                <circle
                  cx={hoverAim.x}
                  cy={hoverAim.y}
                  r="4.5"
                  fill="none"
                  stroke="var(--accent-brand)"
                  strokeOpacity="0.7"
                  strokeWidth="1.1"
                />
              </g>
            )}

            <g className="pointer-events-none">
              {moving && (
                <circle
                  cx={livePadX}
                  cy={livePadY}
                  r="11"
                  fill="var(--accent-brand)"
                  fillOpacity="0.16"
                />
              )}
              <circle
                cx={livePadX}
                cy={livePadY}
                r="5.5"
                fill="var(--accent-brand)"
                stroke="var(--bg-elevated)"
                strokeWidth="2"
              />
            </g>

            <circle
              cx={CX}
              cy={CY}
              r={R_PAD}
              fill="transparent"
              className="cursor-crosshair touch-none"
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

        {/* Vertical Pitch Elevation Bar */}
        <div className="flex flex-col items-center select-none">
          <svg
            ref={pitchSvgRef}
            viewBox="0 0 60 216"
            className="h-[188px] w-[56px] cursor-ns-resize touch-none sm:h-[198px]"
            role="slider"
            aria-label={t('俯仰角度调节', 'Pitch elevation control')}
            aria-valuemin={1024}
            aria-valuemax={3072}
            aria-valuenow={Math.round(pitch)}
            onPointerDown={handlePitchPointerDown}
            onPointerMove={handlePitchPointerMove}
            onPointerUp={handlePitchPointerUp}
            onPointerCancel={handlePitchPointerCancel}
          >
            <text
              x="30"
              y="12"
              textAnchor="middle"
              className="fill-[var(--text-muted)] text-[8px] font-semibold tracking-[0.06em]"
            >
              {t('俯仰', 'PITCH')}
            </text>

            {pitchScaleTicks.map((tick) => (
              <g key={tick.deg}>
                <line
                  x1={tick.major ? 14 : 18}
                  y1={tick.y}
                  x2={23}
                  y2={tick.y}
                  stroke={
                    tick.deg === 0
                      ? 'var(--accent-brand)'
                      : tick.major
                        ? 'var(--text-secondary)'
                        : 'var(--border-strong)'
                  }
                  strokeWidth={tick.deg === 0 ? 1.5 : tick.major ? 1 : 0.75}
                  strokeLinecap="round"
                />
                {tick.deg === 90 && (
                  <text
                    x="41"
                    y={tick.y + 2.5}
                    className="telemetry-num fill-[var(--text-dim)] text-[7px]"
                  >
                    +90
                  </text>
                )}
                {tick.deg === 0 && (
                  <text
                    x="41"
                    y={tick.y + 2.5}
                    className="telemetry-num fill-[var(--accent-brand)] text-[7px] font-semibold"
                  >
                    0°
                  </text>
                )}
                {tick.deg === -90 && (
                  <text
                    x="41"
                    y={tick.y + 2.5}
                    className="telemetry-num fill-[var(--text-dim)] text-[7px]"
                  >
                    -90
                  </text>
                )}
              </g>
            ))}

            <rect
              x="27"
              y={P_TOP}
              width="6"
              height={P_BOTTOM - P_TOP}
              rx="3"
              fill="var(--bg-segmented)"
            />

            <rect
              x="27"
              y={pitchBarTop}
              width="6"
              height={pitchBarHeight}
              rx="3"
              fill="var(--accent-brand)"
            />

            <line
              x1="25"
              y1={P_MID}
              x2="35"
              y2={P_MID}
              stroke="var(--bg-elevated)"
              strokeWidth="1.2"
            />

            <circle
              cx="30"
              cy={pitchFillY}
              r="5.2"
              fill="var(--accent-brand)"
              stroke="var(--bg-elevated)"
              strokeWidth="2"
            />

            <text
              x="30"
              y="210"
              textAnchor="middle"
              className="telemetry-num fill-[var(--text-secondary)] text-[8.5px] font-medium"
            >
              {formatSignedDeg(effectivePitchDeg)}
            </text>
          </svg>
        </div>
      </div>

      <div className="telemetry-num flex h-5 items-center justify-center text-[11px] text-[var(--text-muted)]">
        {hoverAim ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-inset)] px-2.5 py-0.5 text-[var(--accent-brand)]">
            <Crosshair className="h-3 w-3" />
            {t('瞄准', 'Aim')} Y {hoverAim.yaw} · P {hoverAim.pitch}
          </span>
        ) : (
          <span>
            {t('点击或拖动表盘瞄准 · 中位 2048', 'Click or drag dial to aim · Detent 2048')}
          </span>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
   Main GimbalHud Component (V3 Spot Recognition & Patrol Deck + Gimbal Add-on)
   ============================================================================ */
export function GimbalHud({
  data,
  onSetMode,
  onTogglePatrol,
  onGotoPreset,
  onSavePose,
  onMoveGimbal,
  onJogGimbal,
  onCenterGimbal,
  onOpenCalibration,
  onUpdatePid,
  onUpdateThresholds,
  onSetTorque,
  onUpdateRecognitionConfig,
  onAdvanceRound,
}: GimbalHudProps) {
  const { locale, t, spotLabel } = useLocale();
  // Collapsible STS3215 gimbal panel (1-click expand when operating Pan-Tilt servos)
  const [gimbalAddonOpen, setGimbalAddonOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'pid' | 'thresholds'>('pid');
  const [savedSpotId, setSavedSpotId] = useState<string | null>(null);
  const [torqueBusy, setTorqueBusy] = useState(false);
  const torqueBusyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleSavePose = (spotId: string) => {
    onSavePose(spotId);
    setSavedSpotId(spotId);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      setSavedSpotId((prev) => (prev === spotId ? null : prev));
    }, 1600);
  };

  const handleToggleTorque = async () => {
    if (!onSetTorque || torqueBusyRef.current) return;
    const nextEnabled = !data.gimbal.torque_enabled;
    torqueBusyRef.current = true;
    setTorqueBusy(true);
    try {
      await onSetTorque(nextEnabled);
    } finally {
      torqueBusyRef.current = false;
      setTorqueBusy(false);
    }
  };

  const openDrawerTab = (tab: 'pid' | 'thresholds') => {
    if (drawerOpen && drawerTab === tab) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  };

  const { gimbal, pid, thresholds, presets } = data;
  const calibratedCount = presets.filter((p) => p.has_reference).length;

  // V3 Spot Recognition & Repeat-Dumping State
  const recognitionMode: RecognitionMode = data.recognition_mode ?? 'auto';
  const repeatThreshold = data.repeat_threshold ?? 2;
  const patrolRound = data.patrol_round ?? 1;
  const nextSpotId = data.next_spot_id ?? '';
  const patrolSchedule = data.patrol_schedule ?? [];
  const spotMatch = data.spot_match;
  const cleanupQueue = data.cleanup_queue ?? [];

  // Map top pending hazard score per spot for card summary chips
  const topHazardBySpot = useMemo(() => {
    const map = new Map<string, { score: number; rounds: number; sound: boolean }>();
    for (const item of cleanupQueue) {
      if (item.review_status === 'mark_cleared') continue;
      const existing = map.get(item.spot_id);
      if (!existing || item.hazard_score > existing.score) {
        map.set(item.spot_id, {
          score: item.hazard_score,
          rounds: item.rounds_present,
          sound: item.sound_alert,
        });
      }
    }
    return map;
  }, [cleanupQueue]);

  // Active spot match pill summary
  const activePreset = presets.find((p) => p.id === data.active_spot_id) ?? presets[0];
  const nextSpotObj = presets.find((p) => p.id === nextSpotId) ?? null;

  const spotMatchBadge = useMemo(() => {
    if (data.v3_state === 'UNKNOWN_SPOT') {
      return {
        label: t('不认识这个地方', 'Unknown Spot'),
        color: 'var(--accent-review)',
        bg: 'color-mix(in srgb, var(--accent-review) 14%, transparent)',
      };
    }
    if (data.v3_state === 'MISALIGNED') {
      return {
        label: t('对不准 · 需重摆', 'Misaligned'),
        color: 'var(--accent-review)',
        bg: 'color-mix(in srgb, var(--accent-review) 14%, transparent)',
      };
    }
    if (spotMatch) {
      if (spotMatch.method === 'aruco') {
        const arucoNum =
          activePreset?.aruco_id ??
          getDefaultArucoId(spotMatch.recognized_spot_id ?? data.active_spot_id, 0);
        return {
          label: `ArUco #${arucoNum} · ${t('已认出', 'Matched')}`,
          color: 'var(--accent-clear)',
          bg: 'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
        };
      }
      if (spotMatch.method === 'orb') {
        return {
          label: `ORB ${spotMatch.match_count} ${t('特征点', 'pts')}`,
          color: 'var(--accent-clear)',
          bg: 'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
        };
      }
      if (spotMatch.method === 'manual') {
        return {
          label: t('手动选点', 'Manual Spot'),
          color: 'var(--accent-brand)',
          bg: 'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
        };
      }
    }
    return {
      label: t('认地点就绪', 'Matcher Ready'),
      color: 'var(--accent-brand)',
      bg: 'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
    };
  }, [activePreset?.aruco_id, data.active_spot_id, data.v3_state, spotMatch, t]);

  // Extended ESP32 & STS3215 telemetry with safe defaults
  const serialPort = gimbal.port || (gimbal.simulated ? 'SIM-BUS' : '/dev/ttyUSB0');
  const detectedIds = Array.isArray(gimbal.detected_ids)
    ? gimbal.detected_ids
    : gimbal.connected || gimbal.simulated
      ? [1, 2]
      : [];
  const yawV = Number.isFinite(gimbal.yaw_voltage_v) ? gimbal.yaw_voltage_v : 12.0;
  const pitchV = Number.isFinite(gimbal.pitch_voltage_v) ? gimbal.pitch_voltage_v : 12.0;
  const busVoltage = (yawV + pitchV) / 2;
  const yawTemp = Number.isFinite(gimbal.yaw_temp_c) ? Math.round(gimbal.yaw_temp_c) : 34;
  const pitchTemp = Number.isFinite(gimbal.pitch_temp_c)
    ? Math.round(gimbal.pitch_temp_c)
    : 35;
  const yawLoad = Number.isFinite(gimbal.yaw_load_pct)
    ? Math.round(gimbal.yaw_load_pct)
    : 0;
  const pitchLoad = Number.isFinite(gimbal.pitch_load_pct)
    ? Math.round(gimbal.pitch_load_pct)
    : 0;
  const hostPlatform = formatHostPlatform(gimbal.host_platform, locale);

  const voltageWarn = busVoltage < 9.0 || busVoltage > 13.2;
  const maxTemp = Math.max(yawTemp, pitchTemp);
  const tempColor =
    maxTemp >= 65
      ? 'var(--accent-danger)'
      : maxTemp >= 55
        ? 'var(--accent-warn)'
        : 'var(--text-primary)';
  const maxLoad = Math.max(yawLoad, pitchLoad);
  const loadColor =
    maxLoad >= 75
      ? 'var(--accent-warn)'
      : maxLoad >= 20
        ? 'var(--accent-brand)'
        : 'var(--text-primary)';

  const busDotColor =
    detectedIds.length >= 2
      ? 'var(--accent-clear)'
      : detectedIds.length === 1
        ? 'var(--accent-warn)'
        : 'var(--accent-danger)';

  const serialStatus = gimbal.simulated
    ? {
        label: t('模拟总线', 'Sim Bus'),
        color: 'var(--accent-brand)',
        bg: 'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
      }
    : gimbal.connected
      ? {
          label: t('串口已连', 'Serial Online'),
          color: 'var(--accent-clear)',
          bg: 'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
        }
      : {
          label: t('串口离线', 'Serial Offline'),
          color: 'var(--accent-danger)',
          bg: 'color-mix(in srgb, var(--accent-danger) 13%, transparent)',
        };

  const recognitionOptions: Array<{
    id: RecognitionMode;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'auto',
      label: t('自动', 'Auto'),
      shortLabel: t('自动', 'Auto'),
      icon: <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
    {
      id: 'aruco',
      label: 'ArUco 0-1-2',
      shortLabel: 'ArUco',
      icon: <QrCode className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
    {
      id: 'orb',
      label: t('ORB 特征匹配', 'ORB Match'),
      shortLabel: 'ORB',
      icon: <ScanSearch className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
  ];

  const modeOptions: Array<{
    id: SystemMode;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'patrol',
      label: t('多点巡检', 'Multi-Spot Patrol'),
      shortLabel: t('巡检', 'Patrol'),
      icon: <Route className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
    {
      id: 'track',
      label: t('工作坊 PID 追踪', 'Workshop PID Track'),
      shortLabel: t('PID 追踪', 'PID Track'),
      icon: <Crosshair className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
    {
      id: 'manual',
      label: t('手动瞄准', 'Manual Aim'),
      shortLabel: t('手动', 'Manual'),
      icon: <Move className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />,
    },
  ];

  const midLabel = t('中位', 'MID');

  return (
    <section
      aria-label={t('多点位巡查与认地点控制台', 'Spot Recognition & Patrol Deck')}
      className="glass-panel flex flex-col rounded-[22px] p-4 sm:p-5"
    >
      {/* ====================================================================
          Primary Header: Spot Recognition Mode & Repeat-Dumping Threshold
         ==================================================================== */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              {t('多点位巡查与认地点', 'Spot Recognition & Patrol')}
            </h2>
            <span className="telemetry-num rounded-full bg-[var(--bg-inset)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              {t(`第 ${patrolRound} 轮`, `Round ${patrolRound}`)}
            </span>
          </div>

          {/* Live Spot Match Status & Next-Stop Guidance */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="telemetry-num inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium"
              style={{
                backgroundColor: spotMatchBadge.bg,
                color: spotMatchBadge.color,
              }}
              title={
                spotMatch
                  ? t(
                      `认地点方式：${spotMatch.method}，匹配数 ${spotMatch.match_count}（次高 ${spotMatch.runner_up_count}）`,
                      `Match method: ${spotMatch.method}, matches ${spotMatch.match_count} (runner-up ${spotMatch.runner_up_count})`
                    )
                  : undefined
              }
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: spotMatchBadge.color }}
              />
              {spotMatchBadge.label}
            </span>

            {spotMatch && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-inset)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${spotMatch.stable ? '' : 'animate-sentinel-pulse'}`}
                  style={{
                    backgroundColor: spotMatch.stable
                      ? 'var(--accent-clear)'
                      : 'var(--accent-warn)',
                  }}
                />
                {spotMatch.stable
                  ? t('画面静止', 'Frame Stable')
                  : t('等待稳定…', 'Settling…')}
              </span>
            )}

            {nextSpotObj && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
                  color: 'var(--accent-brand)',
                }}
              >
                <ArrowRight className="h-3 w-3 shrink-0" />
                <span>
                  {t('下一站', 'Next')}: {nextSpotObj.id}{' '}
                  {spotLabel(nextSpotObj.name)}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Controls: Recognition Mode Segmented + Repeat-Dumping Threshold Switch */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label={t('认地点方式', 'Spot recognition mode')}
            className="apple-segmented inline-flex items-center gap-0.5"
          >
            {recognitionOptions.map((opt) => {
              const active = recognitionMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() =>
                    void onUpdateRecognitionConfig?.({ mode: opt.id })
                  }
                  className={`inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] ${
                    active
                      ? 'apple-segmented-thumb text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.icon}
                  <span className="hidden sm:inline">{opt.label}</span>
                  <span className="sm:hidden">{opt.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label={t('反复堆放门槛', 'Repeat-dumping threshold')}
            title={t(
              '反复堆放判定门槛：演示用清了又堆 2 次，真实楼栋部署用 7 天 3 次',
              'Repeat-dumping trigger: 2 clear-and-redumps for stage demo, 3 in 7 days for building deployment'
            )}
            className="apple-segmented inline-flex items-center gap-0.5"
          >
            <button
              type="button"
              aria-pressed={repeatThreshold === 2}
              onClick={() =>
                void onUpdateRecognitionConfig?.({ repeat_threshold: 2 })
              }
              className={`h-8 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition-all duration-150 ${
                repeatThreshold === 2
                  ? 'apple-segmented-thumb text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('演示 2 次', 'Demo 2×')}
            </button>
            <button
              type="button"
              aria-pressed={repeatThreshold >= 3}
              onClick={() =>
                void onUpdateRecognitionConfig?.({ repeat_threshold: 3 })
              }
              className={`h-8 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition-all duration-150 ${
                repeatThreshold >= 3
                  ? 'apple-segmented-thumb text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('部署 3 次', 'Deploy 3×')}
            </button>
          </div>
        </div>
      </div>

      {/* ====================================================================
          Patrol Spot Cards: A 楼梯口 (×3) | B 出口门前 (×3) | C 走廊尽头 (×1)
         ==================================================================== */}
      <div className="pt-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {t('楼道巡查点位', 'Corridor Checkpoints')}
            </h3>
            <span className="telemetry-num text-[11px] text-[var(--text-muted)]">
              {calibratedCount}/{presets.length} {t('已存基准', 'Baselines')}
            </span>
          </div>

          {/* Patrol Schedule Order & Quick Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {patrolSchedule.length > 0 && (
              <div
                className="telemetry-num hidden items-center gap-1 rounded-full bg-[var(--bg-inset)] px-2.5 py-1 text-[10.5px] text-[var(--text-secondary)] md:inline-flex"
                title={t(
                  '本轮巡查顺序（反复堆放点位自动排最前且一轮看两次）',
                  'Round patrol sequence (repeat-dumping spots move first & get 2 visits)'
                )}
              >
                <span className="font-sans text-[var(--text-muted)]">
                  {t('本轮顺序', 'Route')}:
                </span>
                {patrolSchedule.map((sid, idx) => (
                  <React.Fragment key={`${sid}-${idx}`}>
                    {idx > 0 && (
                      <span className="text-[var(--text-dim)]">→</span>
                    )}
                    <span
                      className={
                        sid === nextSpotId
                          ? 'font-bold text-[var(--accent-brand)]'
                          : 'font-medium text-[var(--text-primary)]'
                      }
                    >
                      {sid}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            )}

            {onAdvanceRound && (
              <button
                type="button"
                onClick={() => void onAdvanceRound()}
                className="inline-flex h-7 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-[0.97]"
              >
                <StepForward className="h-3 w-3 text-[var(--accent-brand)]" />
                <span>{t('+1 巡查轮', '+1 Round')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onTogglePatrol(!data.patrol_running)}
              aria-pressed={data.patrol_running}
              className="inline-flex h-7 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-3 text-[11px] font-semibold transition-all duration-150 active:scale-[0.97]"
              style={
                data.patrol_running
                  ? {
                      backgroundColor:
                        'color-mix(in srgb, var(--accent-clear) 15%, transparent)',
                      color: 'var(--accent-clear)',
                      border:
                        '1px solid color-mix(in srgb, var(--accent-clear) 30%, transparent)',
                    }
                  : {
                      backgroundColor: 'var(--accent-brand)',
                      color: '#ffffff',
                    }
              }
            >
              {data.patrol_running ? (
                <>
                  <Pause className="h-3 w-3 fill-current" />
                  <span>{t('暂停轮巡', 'Pause Patrol')}</span>
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 fill-current" />
                  <span>{t('自动轮巡', 'Auto-Patrol')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {presets.map((preset, idx) => {
            const isActive = preset.id === data.active_spot_id;
            const isNextSpot = Boolean(nextSpotId && nextSpotId === preset.id);
            const locCoeff =
              preset.location_coeff ?? getDefaultLocationCoeff(preset.id);
            const arucoId = preset.aruco_id ?? getDefaultArucoId(preset.id, idx);
            const redumpCount = preset.redump_count ?? 0;
            const repeatDumping = Boolean(preset.repeat_dumping);
            const visitsInSchedule = patrolSchedule.filter(
              (id) => id === preset.id
            ).length;
            const topHazard = topHazardBySpot.get(preset.id);
            const visual = getSpotStateVisual(
              preset.last_state,
              t,
              isActive ? data.v3_state : undefined
            );
            const displaySpotName = spotLabel(preset.name);
            const justSaved = savedSpotId === preset.id;

            return (
              <div
                key={preset.id}
                onClick={() => onGotoPreset(preset.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onGotoPreset(preset.id);
                  }
                }}
                className="group relative flex cursor-pointer flex-col justify-between gap-2.5 rounded-[16px] p-3.5 transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
                style={{
                  backgroundColor: isActive
                    ? 'color-mix(in srgb, var(--accent-brand) 8%, transparent)'
                    : isNextSpot
                      ? 'color-mix(in srgb, var(--accent-warn) 6%, transparent)'
                      : 'var(--bg-inset)',
                  border: isActive
                    ? '1.5px solid color-mix(in srgb, var(--accent-brand) 52%, transparent)'
                    : isNextSpot
                      ? '1.5px solid color-mix(in srgb, var(--accent-warn) 46%, transparent)'
                      : '1px solid var(--border-subtle)',
                  boxShadow: isActive || isNextSpot ? 'var(--shadow-thumb)' : 'none',
                }}
              >
                {/* Top row: Spot ID + Location Coeff (×3/×1) + ArUco ID + State Pill */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="telemetry-num whitespace-nowrap text-[14px] font-bold text-[var(--text-primary)]">
                      {preset.id}
                    </span>
                    <span
                      className="telemetry-num rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                      title={t(
                        `位置系数 ×${locCoeff}`,
                        `Location hazard multiplier ×${locCoeff}`
                      )}
                      style={
                        locCoeff >= 3
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--accent-warn) 14%, transparent)',
                              color: 'var(--accent-warn)',
                            }
                          : {
                              backgroundColor: 'var(--bg-control)',
                              color: 'var(--text-secondary)',
                            }
                      }
                    >
                      ×{locCoeff}
                    </span>
                    <span
                      className="telemetry-num rounded-full bg-[var(--bg-control)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]"
                      title={t(
                        `ArUco DICT_4X4_50 编号 #${arucoId}`,
                        `ArUco DICT_4X4_50 Marker #${arucoId}`
                      )}
                    >
                      #{arucoId}
                    </span>
                  </div>

                  <span
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-[0.02em]"
                    style={{
                      backgroundColor: visual.pillBg,
                      color: visual.pillText,
                    }}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${visual.pulse ? 'animate-sentinel-pulse' : ''}`}
                      style={{ backgroundColor: visual.dotColor }}
                    />
                    {visual.label}
                  </span>
                </div>

                {/* Spot Name + Optional Active Hazard Score */}
                <div className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
                      title={displaySpotName}
                    >
                      {displaySpotName}
                    </span>
                    {topHazard && (
                      <span
                        className="telemetry-num shrink-0 text-[12px] font-bold"
                        style={{
                          color:
                            topHazard.score > 6
                              ? 'var(--accent-danger)'
                              : 'var(--accent-warn)',
                        }}
                      >
                        {topHazard.score.toFixed(1)}
                        <span className="ml-0.5 text-[10px] font-medium">
                          {t('分', 'pts')}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Repeat-Dumping Counter & Baseline Status */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span
                      className="telemetry-num inline-flex items-center gap-1 font-medium"
                      style={{
                        color: repeatDumping
                          ? 'var(--accent-danger)'
                          : redumpCount > 0
                            ? 'var(--accent-warn)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      <Repeat className="h-3 w-3 shrink-0" />
                      <span>
                        {t('清了又堆', 'Redumps')} {redumpCount}/{repeatThreshold}
                      </span>
                    </span>

                    <span
                      className="inline-flex items-center gap-1 text-[10.5px] font-medium"
                      style={{
                        color: preset.has_reference
                          ? 'var(--accent-clear)'
                          : 'var(--accent-warn)',
                      }}
                    >
                      {preset.has_reference ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span>{t('已存基准', 'Baseline')}</span>
                        </>
                      ) : (
                        <>
                          <CircleDashed className="h-3 w-3 shrink-0" />
                          <span>{t('未设基准', 'No Ref')}</span>
                        </>
                      )}
                    </span>
                  </div>

                  {/* Highlighted Repeat-Dumping & Next-Stop Badges */}
                  {(repeatDumping || isNextSpot) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {repeatDumping && (
                        <span
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor:
                              'color-mix(in srgb, var(--accent-danger) 14%, transparent)',
                            color: 'var(--accent-danger)',
                          }}
                        >
                          <Repeat className="h-2.5 w-2.5 shrink-0" />
                          <span>
                            {t('反复堆放', 'Repeat Dumping')}
                            {visitsInSchedule >= 2
                              ? ` · ${t('一轮两次', '2×/round')}`
                              : ''}
                          </span>
                        </span>
                      )}

                      {isNextSpot && (
                        <span
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold text-white"
                          style={{
                            backgroundColor: repeatDumping
                              ? 'var(--accent-warn)'
                              : 'var(--accent-brand)',
                          }}
                        >
                          <ArrowRight className="h-2.5 w-2.5 shrink-0" />
                          <span>{t('下一站', 'Next Stop')}</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom Controls: 1-Click Go To + Subtle Save Pose (when gimbal active) */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onGotoPreset(preset.id);
                    }}
                    className="inline-flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium transition-all duration-150 active:scale-[0.97]"
                    style={
                      isActive
                        ? {
                            backgroundColor: 'var(--accent-brand)',
                            color: '#ffffff',
                          }
                        : {
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-subtle)',
                          }
                    }
                  >
                    <Navigation className="h-3 w-3" strokeWidth={2} />
                    <span>
                      {isActive ? t('当前点位', 'Active') : t('前往检查', 'Inspect')}
                    </span>
                  </button>

                  {gimbalAddonOpen && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSavePose(preset.id);
                      }}
                      title={t(
                        `将当前云台位姿 (${Math.round(gimbal.yaw)}, ${Math.round(gimbal.pitch)}) 保存到 ${preset.id}`,
                        `Save current gimbal pose (${Math.round(gimbal.yaw)}, ${Math.round(gimbal.pitch)}) to ${preset.id}`
                      )}
                      aria-label={t(
                        `保存当前位姿到 ${preset.id}`,
                        `Save current pose to ${preset.id}`
                      )}
                      className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-95"
                      style={{
                        color: justSaved
                          ? 'var(--accent-clear)'
                          : 'var(--text-secondary)',
                      }}
                    >
                      {justSaved ? (
                        <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                      ) : (
                        <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.9} />
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ====================================================================
          Collapsible Hardware Section: STS3215 Dual-Axis Gimbal (ESP32 + Pi 5)
         ==================================================================== */}
      <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
        <button
          type="button"
          onClick={() => setGimbalAddonOpen((prev) => !prev)}
          aria-expanded={gimbalAddonOpen}
          className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-[14px] bg-[var(--bg-inset)] px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--bg-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Compass
              className="h-4 w-4 shrink-0"
              style={{ color: 'var(--accent-brand)' }}
              strokeWidth={2}
            />
            <span className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              {t('双轴云台控制', 'Dual-Axis Gimbal')}
            </span>
            <span className="text-[11.5px] text-[var(--text-secondary)]">
              2× STS3215 · ESP32 · Raspberry Pi 5
            </span>
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
              style={{
                backgroundColor: serialStatus.bg,
                color: serialStatus.color,
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: serialStatus.color }}
              />
              {gimbal.connected && !gimbal.simulated
                ? t('实体云台已连', 'Hardware Online')
                : t('手动/固定机位模式', 'Manual / Fixed Camera')}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {!gimbalAddonOpen && (
              <span className="telemetry-num hidden text-[11px] text-[var(--text-muted)] sm:inline">
                Y {Math.round(gimbal.yaw)} · P {Math.round(gimbal.pitch)} ·{' '}
                {busVoltage.toFixed(1)}V
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-thumb)]">
              <span>
                {gimbalAddonOpen ? t('收起', 'Collapse') : t('展开', 'Expand')}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-200 ${
                  gimbalAddonOpen ? 'rotate-180' : ''
                }`}
              />
            </span>
          </div>
        </button>

        {gimbalAddonOpen && (
          <div className="animate-sentinel-fade-up mt-3.5 flex flex-col gap-3.5">
            {/* Gimbal Operating Mode Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium"
                  style={{
                    backgroundColor: serialStatus.bg,
                    color: serialStatus.color,
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: serialStatus.color }}
                  />
                  {serialStatus.label}
                </span>

                {gimbal.moving && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
                      color: 'var(--accent-brand)',
                    }}
                  >
                    <span
                      className="animate-sentinel-pulse h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--accent-brand)' }}
                    />
                    {t('运动中', 'Moving')}
                  </span>
                )}

                {gimbal.last_error && (
                  <span
                    className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-full px-2.5 py-0.5 font-medium"
                    style={{
                      backgroundColor:
                        'color-mix(in srgb, var(--accent-danger) 13%, transparent)',
                      color: 'var(--accent-danger)',
                    }}
                    title={gimbal.last_error}
                  >
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span className="truncate">{gimbal.last_error}</span>
                  </span>
                )}
              </div>

              <div
                role="tablist"
                aria-label={t('云台运行模式', 'Gimbal operating mode')}
                className="apple-segmented inline-flex items-center gap-0.5"
              >
                {modeOptions.map((opt) => {
                  const active = data.mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSetMode(opt.id)}
                      className={`inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] ${
                        active
                          ? 'apple-segmented-thumb text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.icon}
                      <span className="hidden sm:inline">{opt.label}</span>
                      <span className="sm:hidden">{opt.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* ESP32 & STS3215 Hardware Health Strip */}
            <div
              aria-label={t(
                'ESP32 与 STS3215 硬件健康遥测',
                'ESP32 & STS3215 Hardware Health'
              )}
              className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span
                  className="telemetry-num inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 font-semibold text-[var(--text-primary)] shadow-[var(--shadow-thumb)]"
                  title={t(
                    `ESP32 串行总线已识别舵机 ID：${detectedIds.length ? detectedIds.join(' ') : '无'}`,
                    `ESP32 OLED Bus Scan — Detected: ${detectedIds.length ? detectedIds.join(' ') : 'none'}`
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: busDotColor }}
                  />
                  <span>
                    {t('已识别', 'Detected')}:{' '}
                    {detectedIds.length > 0 ? detectedIds.join(' ') : '—'}
                  </span>
                </span>

                <span
                  className="telemetry-num inline-flex items-center gap-1 rounded-full bg-[var(--bg-control)] px-2.5 py-1 font-medium text-[var(--text-secondary)]"
                  title={t('ESP32 串口设备路径', 'ESP32 serial device path')}
                >
                  <Cpu className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <span>{serialPort}</span>
                </span>

                {hostPlatform && (
                  <span
                    className="hidden max-w-[200px] truncate rounded-full bg-[var(--bg-control)] px-2.5 py-1 font-medium text-[var(--text-muted)] xl:inline-flex"
                    title={hostPlatform}
                  >
                    {hostPlatform}
                  </span>
                )}
              </div>

              <div className="telemetry-num flex flex-wrap items-center gap-3 text-[11.5px]">
                <span
                  className="inline-flex items-center gap-1.5"
                  title={t(
                    `舵机 1：${yawV.toFixed(1)}V · 舵机 2：${pitchV.toFixed(1)}V`,
                    `Servo 1: ${yawV.toFixed(1)}V · Servo 2: ${pitchV.toFixed(1)}V`
                  )}
                >
                  <Zap
                    className="h-3.5 w-3.5 shrink-0"
                    style={{
                      color: voltageWarn
                        ? 'var(--accent-warn)'
                        : 'var(--accent-clear)',
                    }}
                    strokeWidth={2}
                  />
                  <span className="font-sans text-[10.5px] text-[var(--text-muted)]">
                    {t('母线', 'Bus')}
                  </span>
                  <span
                    className="font-semibold"
                    style={{
                      color: voltageWarn
                        ? 'var(--accent-warn)'
                        : 'var(--text-primary)',
                    }}
                  >
                    {busVoltage.toFixed(1)}V
                  </span>
                </span>

                <span className="h-3 w-px bg-[var(--border-strong)]" aria-hidden="true" />

                <span
                  className="inline-flex items-center gap-1.5"
                  title={t(
                    `偏航舵机 ${yawTemp}°C / 俯仰舵机 ${pitchTemp}°C`,
                    `Yaw servo ${yawTemp}°C / Pitch servo ${pitchTemp}°C`
                  )}
                >
                  <Thermometer
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    strokeWidth={2}
                  />
                  <span className="font-sans text-[10.5px] text-[var(--text-muted)]">
                    {t('温度', 'Temp')}
                  </span>
                  <span className="font-semibold" style={{ color: tempColor }}>
                    {yawTemp}°C / {pitchTemp}°C
                  </span>
                </span>

                <span className="h-3 w-px bg-[var(--border-strong)]" aria-hidden="true" />

                <span
                  className="inline-flex items-center gap-1.5"
                  title={t(
                    `偏航负载 ${yawLoad}% / 俯仰负载 ${pitchLoad}%`,
                    `Yaw load ${yawLoad}% / Pitch load ${pitchLoad}%`
                  )}
                >
                  <Gauge
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    strokeWidth={2}
                  />
                  <span className="font-sans text-[10.5px] text-[var(--text-muted)]">
                    {t('负载', 'Load')}
                  </span>
                  <span className="font-semibold" style={{ color: loadColor }}>
                    {yawLoad}% / {pitchLoad}%
                  </span>
                </span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={gimbal.torque_enabled}
                aria-busy={torqueBusy}
                disabled={!onSetTorque || torqueBusy}
                onClick={() => void handleToggleTorque()}
                title={t(
                  '切换 STS3215 舵机力矩锁定或自由释放模式',
                  'Toggle STS3215 holding torque ON or Freewheel mode'
                )}
                className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] py-1 pr-1.5 pl-3 text-[11.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: gimbal.torque_enabled
                      ? 'var(--accent-clear)'
                      : 'var(--accent-warn)',
                  }}
                />
                <span>
                  {gimbal.torque_enabled
                    ? t('力矩锁定', 'Torque ON')
                    : t('自由释放', 'Freewheel')}
                </span>
                <span
                  className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200"
                  style={{
                    backgroundColor: gimbal.torque_enabled
                      ? 'var(--accent-clear)'
                      : 'var(--bg-segmented)',
                  }}
                >
                  <span
                    className="h-[14px] w-[14px] rounded-full bg-white transition-transform duration-200"
                    style={{
                      transform: gimbal.torque_enabled
                        ? 'translateX(14px)'
                        : 'translateX(0px)',
                      boxShadow: '0 1px 2px rgba(0, 0, 0, 0.25)',
                    }}
                  />
                </span>
              </button>
            </div>

            {/* Precision 2-Axis Compass Dial + Servo Readouts + Tactile Jog */}
            <div className="grid grid-cols-1 items-center gap-4 py-1 md:grid-cols-12">
              <div className="flex justify-center md:col-span-6 lg:col-span-7">
                <GimbalCompassInstrument
                  yaw={gimbal.yaw}
                  pitch={gimbal.pitch}
                  yawDeg={gimbal.yaw_deg}
                  pitchDeg={gimbal.pitch_deg}
                  moving={gimbal.moving}
                  presets={presets}
                  activeSpotId={data.active_spot_id}
                  onMoveGimbal={onMoveGimbal}
                />
              </div>

              <div className="flex flex-col gap-3 md:col-span-6 lg:col-span-5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
                    <div className="flex items-center justify-between text-[10.5px] font-medium text-[var(--text-muted)]">
                      <span>{t('舵机 1 · 偏航', 'SERVO 1 · YAW')}</span>
                      <span className="telemetry-num">ID 1</span>
                    </div>
                    <div className="telemetry-num mt-0.5 flex items-baseline gap-1.5">
                      <span className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                        {Math.round(gimbal.yaw)}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        / 4095
                      </span>
                    </div>
                    <div className="telemetry-num mt-0.5 flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-[var(--accent-brand)]">
                        {formatSignedDeg(gimbal.yaw_deg)}
                      </span>
                      <span
                        className="text-[10.5px]"
                        style={{
                          color:
                            Math.abs(gimbal.yaw - TICK_CENTER) <= 3
                              ? 'var(--accent-clear)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {formatOffset(gimbal.yaw, midLabel)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2.5">
                    <div className="flex items-center justify-between text-[10.5px] font-medium text-[var(--text-muted)]">
                      <span>{t('舵机 2 · 俯仰', 'SERVO 2 · PITCH')}</span>
                      <span className="telemetry-num">ID 2</span>
                    </div>
                    <div className="telemetry-num mt-0.5 flex items-baseline gap-1.5">
                      <span className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                        {Math.round(gimbal.pitch)}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        / 4095
                      </span>
                    </div>
                    <div className="telemetry-num mt-0.5 flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-[var(--accent-brand)]">
                        {formatSignedDeg(gimbal.pitch_deg)}
                      </span>
                      <span
                        className="text-[10.5px]"
                        style={{
                          color:
                            Math.abs(gimbal.pitch - TICK_CENTER) <= 3
                              ? 'var(--accent-clear)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {formatOffset(gimbal.pitch, midLabel)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3.5 rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3">
                  <div className="flex flex-col items-center gap-1">
                    <div className="grid grid-cols-3 gap-1">
                      <div />
                      <button
                        type="button"
                        onClick={() => onJogGimbal(0, JOG_STEP)}
                        title={t(`向上俯仰 (+${JOG_STEP} 刻)`, `Tilt Up (+${JOG_STEP} ticks)`)}
                        aria-label={t(`向上微调 ${JOG_STEP} 刻`, `Tilt up ${JOG_STEP} ticks`)}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      >
                        <ChevronUp className="h-4 w-4" strokeWidth={2.2} />
                      </button>
                      <div />

                      <button
                        type="button"
                        onClick={() => onJogGimbal(-JOG_STEP, 0)}
                        title={t(`向左偏航 (-${JOG_STEP} 刻)`, `Pan Left (-${JOG_STEP} ticks)`)}
                        aria-label={t(`向左微调 ${JOG_STEP} 刻`, `Pan left ${JOG_STEP} ticks`)}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      >
                        <ChevronLeft className="h-4 w-4" strokeWidth={2.2} />
                      </button>

                      <button
                        type="button"
                        onClick={onCenterGimbal}
                        title={t('双轴回中至 2048', 'Center both axes to 2048')}
                        aria-label={t('云台回中至 2048', 'Center gimbal to 2048')}
                        className="telemetry-num flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] bg-[var(--bg-control)] text-[9.5px] font-semibold text-[var(--accent-brand)] transition-all duration-150 hover:bg-[var(--bg-control-hover)] active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      >
                        2048
                      </button>

                      <button
                        type="button"
                        onClick={() => onJogGimbal(JOG_STEP, 0)}
                        title={t(`向右偏航 (+${JOG_STEP} 刻)`, `Pan Right (+${JOG_STEP} ticks)`)}
                        aria-label={t(`向右微调 ${JOG_STEP} 刻`, `Pan right ${JOG_STEP} ticks`)}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      >
                        <ChevronRight className="h-4 w-4" strokeWidth={2.2} />
                      </button>

                      <div />
                      <button
                        type="button"
                        onClick={() => onJogGimbal(0, -JOG_STEP)}
                        title={t(`向下俯仰 (-${JOG_STEP} 刻)`, `Tilt Down (-${JOG_STEP} ticks)`)}
                        aria-label={t(`向下微调 ${JOG_STEP} 刻`, `Tilt down ${JOG_STEP} ticks`)}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      >
                        <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
                      </button>
                      <div />
                    </div>
                    <span className="telemetry-num mt-0.5 text-[10px] text-[var(--text-muted)]">
                      {t(`步进 ±${JOG_STEP} 刻`, `Step ±${JOG_STEP} ticks`)}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <button
                      type="button"
                      onClick={onCenterGimbal}
                      className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all duration-150 hover:border-[var(--border-strong)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      <span>{t('回中 2048', 'Center 2048')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={onOpenCalibration}
                      className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition-all duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
                      style={{
                        backgroundColor:
                          'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
                        color: 'var(--accent-brand)',
                      }}
                    >
                      <Compass className="h-3.5 w-3.5 shrink-0" />
                      <span>{t('校准中位', 'Calibrate Midpoint')}</span>
                    </button>

                    <p className="text-center text-[10px] leading-tight text-[var(--text-muted)]">
                      {t('EEPROM 归零 · ID 1 & 2', 'EEPROM zeroing · ID 1 & 2')}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Engineering Drawer (PID Gains & Vision Thresholds) */}
            <div className="border-t border-[var(--border-subtle)] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setDrawerOpen((prev) => !prev)}
                  aria-expanded={drawerOpen}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full py-1 pr-2 text-left text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent-brand)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{t('工程参数调优', 'Engineering Drawer')}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-200 ${
                      drawerOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                <div className="flex items-center gap-2">
                  {!drawerOpen && (
                    <span className="telemetry-num hidden text-[11px] text-[var(--text-muted)] xl:inline">
                      Kp {pid.kp_x.toFixed(2)} · {t('死区', 'DZ')} {pid.deadzone}px ·{' '}
                      {t('置信度', 'Conf')} {thresholds.ebike_conf.toFixed(2)} ·{' '}
                      {t('对齐', 'Align')}{' '}
                      {thresholds.enable_align ? t('开', 'ON') : t('关', 'OFF')}
                    </span>
                  )}

                  <div className="apple-segmented inline-flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => openDrawerTab('pid')}
                      className={`h-7 cursor-pointer whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium transition-all duration-150 ${
                        drawerOpen && drawerTab === 'pid'
                          ? 'apple-segmented-thumb text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {t('PID 增益', 'PID Gains')}
                    </button>
                    <button
                      type="button"
                      onClick={() => openDrawerTab('thresholds')}
                      className={`h-7 cursor-pointer whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium transition-all duration-150 ${
                        drawerOpen && drawerTab === 'thresholds'
                          ? 'apple-segmented-thumb text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {t('视觉阈值', 'Vision Thresholds')}
                    </button>
                  </div>
                </div>
              </div>

              {drawerOpen && (
                <div className="animate-sentinel-fade-up mt-3 rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-4">
                  {drawerTab === 'pid' ? (
                    <div className="flex flex-col gap-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11.5px] text-[var(--text-secondary)]">
                          <span className="font-medium text-[var(--text-primary)]">
                            {t('闭环 PID 增益', 'Closed-Loop PID Gains')}
                          </span>{' '}
                          · {t('同步官方', 'matches official')}{' '}
                          <code className="telemetry-num">yolotracker.py</code>
                        </div>
                        <button
                          type="button"
                          onClick={() => onUpdatePid(DEFAULT_PID)}
                          className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full bg-[var(--bg-control)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          {t('恢复默认', 'Reset Defaults')}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-3">
                        <AppleSlider
                          label={t('偏航比例 Kp', 'Kp Yaw')}
                          sublabel="kp_x"
                          value={pid.kp_x}
                          min={0}
                          max={1}
                          step={0.01}
                          formatValue={(v) => v.toFixed(2)}
                          onChange={(v) => onUpdatePid({ kp_x: v })}
                        />
                        <AppleSlider
                          label={t('偏航积分 Ki', 'Ki Yaw')}
                          sublabel="ki_x"
                          value={pid.ki_x}
                          min={0}
                          max={0.1}
                          step={0.002}
                          formatValue={(v) => v.toFixed(3)}
                          onChange={(v) => onUpdatePid({ ki_x: v })}
                        />
                        <AppleSlider
                          label={t('偏航微分 Kd', 'Kd Yaw')}
                          sublabel="kd_x"
                          value={pid.kd_x}
                          min={0}
                          max={0.3}
                          step={0.005}
                          formatValue={(v) => v.toFixed(3)}
                          onChange={(v) => onUpdatePid({ kd_x: v })}
                        />
                        <AppleSlider
                          label={t('俯仰比例 Kp', 'Kp Pitch')}
                          sublabel="kp_y"
                          value={pid.kp_y}
                          min={0}
                          max={1}
                          step={0.01}
                          formatValue={(v) => v.toFixed(2)}
                          onChange={(v) => onUpdatePid({ kp_y: v })}
                        />
                        <AppleSlider
                          label={t('俯仰微分 Kd', 'Kd Pitch')}
                          sublabel="kd_y"
                          value={pid.kd_y}
                          min={0}
                          max={0.3}
                          step={0.005}
                          formatValue={(v) => v.toFixed(3)}
                          onChange={(v) => onUpdatePid({ kd_y: v })}
                        />
                        <AppleSlider
                          label={t('中心死区', 'Deadzone')}
                          sublabel="deadzone"
                          value={pid.deadzone}
                          min={5}
                          max={120}
                          step={1}
                          formatValue={(v) => `${Math.round(v)} px`}
                          onChange={(v) => onUpdatePid({ deadzone: Math.round(v) })}
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <AppleSwitch
                          label={t(
                            '水平反向 (reverse_x)',
                            'Reverse Horizontal (reverse_x)'
                          )}
                          description={t(
                            '反转舵机 1 偏航轴 PID 控制极性',
                            'Inverts Servo 1 Yaw PID output polarity'
                          )}
                          checked={pid.reverse_x}
                          onChange={(checked) => onUpdatePid({ reverse_x: checked })}
                        />
                        <AppleSwitch
                          label={t(
                            '垂直反向 (reverse_y)',
                            'Reverse Vertical (reverse_y)'
                          )}
                          description={t(
                            '反转舵机 2 俯仰轴 PID 控制极性',
                            'Inverts Servo 2 Pitch PID output polarity'
                          )}
                          checked={pid.reverse_y}
                          onChange={(checked) => onUpdatePid({ reverse_y: checked })}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-4">
                      <div className="text-[11.5px] text-[var(--text-secondary)]">
                        <span className="font-medium text-[var(--text-primary)]">
                          {t('基准差分与画质门控', 'Baseline Diff & Quality Gates')}
                        </span>{' '}
                        · {t('实时楼道巡检判别阈值', 'real-time corridor inspection thresholds')}
                      </div>

                      <div className="grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2">
                        <AppleSlider
                          label={t('巡检间隔', 'Check Interval')}
                          sublabel="check_interval_sec"
                          value={thresholds.check_interval_sec}
                          min={0.3}
                          max={5.0}
                          step={0.1}
                          formatValue={(v) => `${v.toFixed(1)} s`}
                          onChange={(v) =>
                            onUpdateThresholds({
                              check_interval_sec: Number(v.toFixed(1)),
                            })
                          }
                        />
                        <AppleSlider
                          label={t('两类检测置信度', 'Detection Confidence')}
                          sublabel="conf"
                          value={thresholds.ebike_conf}
                          min={0.15}
                          max={0.9}
                          step={0.01}
                          formatValue={(v) => `${v.toFixed(2)} (${Math.round(v * 100)}%)`}
                          onChange={(v) =>
                            onUpdateThresholds({ ebike_conf: Number(v.toFixed(2)) })
                          }
                        />
                        <AppleSlider
                          label={t('最低亮度阈值', 'Min Brightness')}
                          sublabel="min_brightness"
                          value={thresholds.min_brightness}
                          min={5}
                          max={120}
                          step={1}
                          formatValue={(v) => `${Math.round(v)} / 255`}
                          onChange={(v) =>
                            onUpdateThresholds({ min_brightness: Math.round(v) })
                          }
                        />
                        <AppleSlider
                          label={t('最低清晰度', 'Min Sharpness')}
                          sublabel="min_sharpness"
                          value={thresholds.min_sharpness}
                          min={5}
                          max={150}
                          step={1}
                          formatValue={(v) => `${Math.round(v)}`}
                          onChange={(v) =>
                            onUpdateThresholds({ min_sharpness: Math.round(v) })
                          }
                        />
                      </div>

                      <AppleSwitch
                        label={t(
                          'ORB 帧对齐防抖 (enable_align)',
                          'ORB Frame Alignment (enable_align)'
                        )}
                        description={t(
                          '差分前通过 ORB + RANSAC 仿射配准补偿视角微小偏差',
                          'Compensates micro-shift via ORB + RANSAC affine warp before baseline subtraction'
                        )}
                        checked={thresholds.enable_align}
                        onChange={(checked) =>
                          onUpdateThresholds({ enable_align: checked })
                        }
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default GimbalHud;
