import type { Locale } from '../../i18n';
import {
  SERVO_CENTER,
  SERVO_MAX,
  SERVO_MIN,
  clamp,
  formatSignedDeg,
  ticksToDeg,
} from '../../lib/math';
import type {
  DetectionState,
  GimbalTelemetry,
  PatrolStateV3,
  PidConfig,
} from '../../types/sentinel';

export { SERVO_CENTER, SERVO_MAX, SERVO_MIN, clamp, formatSignedDeg, ticksToDeg };

export const PITCH_SPAN = 1024; // ±1024 ticks = ±90°
export const PITCH_MIN = SERVO_CENTER - PITCH_SPAN; // 1024 (-90°)
export const PITCH_MAX = SERVO_CENTER + PITCH_SPAN; // 3072 (+90°)
export const JOG_STEP = 80;
export const SOFT_LIMIT_MARGIN = 160;

export const DEFAULT_PID: PidConfig = {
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

export const PID_BOUNDS = {
  kp: { min: 0, max: 1.0, step: 0.01 },
  ki: { min: 0, max: 0.1, step: 0.002 },
  kd: { min: 0, max: 0.3, step: 0.005 },
  deadzone: { min: 5, max: 120, step: 1 },
  max_output: { min: 100, max: 1000, step: 25 },
} as const;

export interface PadProjection {
  x: number;
  y: number;
  dx: number;
  dy: number;
  clamped: boolean;
}

/**
 * Zero-deviation Polar Azimuth-Elevation projection of (yaw, pitch) ticks into the circular aim pad.
 * - Angle θ matches outer 360° azimuth dial EXACTLY (0° = 12 o'clock, +90° = 3 o'clock, ±180° = 6 o'clock, -90° = 9 o'clock).
 * - Radius r encodes Pitch elevation: +90° zenith -> r = 0 (center), 0° horizon -> r = 0.5 * maxRadius, -90° nadir -> r = maxRadius.
 * Guarantees 0.00° directional deviation between the inner aiming loupe and the outer azimuth pointer.
 */
export function projectPoseToPad(
  yaw: number,
  pitch: number,
  cx: number,
  cy: number,
  maxRadius: number
): PadProjection {
  const yawDeg = clamp(((yaw - SERVO_CENTER) / SERVO_CENTER) * 180, -180, 180);
  const rawPitchDeg = ((pitch - SERVO_CENTER) / PITCH_SPAN) * 90;
  const pitchDeg = clamp(rawPitchDeg, -90, 90);
  const rad = ((yawDeg - 90) * Math.PI) / 180;
  const r = clamp((90 - pitchDeg) / 180, 0, 1) * maxRadius;
  const dx = r * Math.cos(rad);
  const dy = r * Math.sin(rad);
  return {
    x: cx + dx,
    y: cy + dy,
    dx,
    dy,
    clamped: Math.abs(rawPitchDeg) > 90,
  };
}

export interface PadTargetTicks {
  x: number;
  y: number;
  yaw: number;
  pitch: number;
  yawDeg: number;
  pitchDeg: number;
}

/**
 * Prevents accidental 359° physical servo whip when dragging continuously across the
 * 6 o'clock ±180° single-turn stop seam (ticks 4095 <-> 0).
 */
export function clampDragSeam(prevYawDeg: number, nextYawDeg: number): number {
  if (Math.abs(nextYawDeg - prevYawDeg) > 180) {
    return prevYawDeg >= 0 ? 180 : -180;
  }
  return nextYawDeg;
}

/**
 * Inverse Polar Azimuth-Elevation mapping from SVG offset (rawDx, rawDy) relative to pad center
 * back to STS3215 (yaw, pitch) ticks.
 * Preserves `fallbackYawDeg` near the zenith pole (`r < 2.5`) so dragging near center NEVER
 * teleports yaw by up to 180°.
 */
export function padOffsetToTicks(
  rawDx: number,
  rawDy: number,
  cx: number,
  cy: number,
  maxRadius: number,
  fallbackYawDeg = 0
): PadTargetTicks {
  const rawDist = Math.hypot(rawDx, rawDy);
  const r = Math.min(rawDist, maxRadius);
  const scale = rawDist > 0 ? r / rawDist : 0;
  const dx = rawDx * scale;
  const dy = rawDy * scale;
  const pitchDeg = clamp(90 - (r / maxRadius) * 180, -90, 90);
  const yawDeg =
    r < 2.5
      ? clamp(fallbackYawDeg, -180, 180)
      : clamp((Math.atan2(dx, -dy) * 180) / Math.PI, -180, 180);
  return {
    x: cx + dx,
    y: cy + dy,
    yaw: Math.round(clamp(SERVO_CENTER + (yawDeg / 180) * SERVO_CENTER, SERVO_MIN, SERVO_MAX)),
    pitch: Math.round(clamp(SERVO_CENTER + (pitchDeg / 90) * PITCH_SPAN, PITCH_MIN, PITCH_MAX)),
    yawDeg,
    pitchDeg,
  };
}

/**
 * Unwraps a target angle in degrees relative to the previous cumulative angle so
 * rotating across the ±180° seam always glides along the shortest arc (never a 356° spin).
 */
export function unwrapAngleDeg(prevUnwrapped: number, targetWrapped: number): number {
  const delta = ((((targetWrapped - prevUnwrapped) % 360) + 540) % 360) - 180;
  return prevUnwrapped + delta;
}

/**
 * Builds an SVG arc path along radius `r` from 12 o'clock (0°) to `deg` (-180..+180)
 * for the precision azimuth excursion vernier.
 */
export function describeAzimuthArc(
  cx: number,
  cy: number,
  r: number,
  deg: number
): string | null {
  const clamped = clamp(deg, -179.5, 179.5);
  if (Math.abs(clamped) < 0.8) return null;
  const startX = cx;
  const startY = cy - r;
  const rad = ((clamped - 90) * Math.PI) / 180;
  const endX = cx + r * Math.cos(rad);
  const endY = cy + r * Math.sin(rad);
  const largeArc = Math.abs(clamped) > 180 ? 1 : 0;
  const sweep = clamped >= 0 ? 1 : 0;
  return `M ${startX.toFixed(2)} ${startY.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${endX.toFixed(2)} ${endY.toFixed(2)}`;
}

/**
 * Resolves the SINGLE upcoming step index in an interleaved patrol schedule
 * (e.g. B → A → B → C), preventing duplicate spot IDs from both highlighting at once.
 */
export function findNextScheduleIndex(
  schedule: ReadonlyArray<string>,
  activeSpotId: string,
  nextSpotId: string
): number {
  if (!nextSpotId || schedule.length === 0) return -1;
  if (activeSpotId) {
    for (let i = 0; i < schedule.length; i += 1) {
      if (schedule[i] === activeSpotId) {
        const nextIdx = (i + 1) % schedule.length;
        if (schedule[nextIdx] === nextSpotId) {
          return nextIdx;
        }
      }
    }
  }
  return schedule.indexOf(nextSpotId);
}

export interface SerialStatusVisual {
  kind: 'online' | 'sim' | 'offline';
  label: string;
  solid: string;
  text: string;
  tint: string;
  border: string;
}

/**
 * Unified STS3215 serial link status used consistently across the gimbal header.
 */
export function getSerialStatus(
  gimbal: GimbalTelemetry,
  t: (zh: string, en: string) => string
): SerialStatusVisual {
  if (gimbal.simulated) {
    return {
      kind: 'sim',
      label: t('仿真总线', 'Sim Bus'),
      solid: 'var(--sem-review-solid)',
      text: 'var(--sem-review-text)',
      tint: 'var(--sem-review-tint)',
      border: 'var(--sem-review-border)',
    };
  }
  if (gimbal.connected) {
    return {
      kind: 'online',
      label: t('实体云台已连', 'Serial Online'),
      solid: 'var(--sem-clear-solid)',
      text: 'var(--sem-clear-text)',
      tint: 'var(--sem-clear-tint)',
      border: 'var(--sem-clear-border)',
    };
  }
  return {
    kind: 'offline',
    label: t('串口离线', 'Serial Offline'),
    solid: 'var(--sem-danger-solid)',
    text: 'var(--sem-danger-text)',
    tint: 'var(--sem-danger-tint)',
    border: 'var(--sem-danger-border)',
  };
}

export type HealthSeverity = 'clear' | 'brand' | 'warn' | 'danger';

export function tempSeverity(tempC: number): HealthSeverity {
  return tempC >= 65 ? 'danger' : tempC >= 55 ? 'warn' : 'clear';
}

export function loadSeverity(loadPct: number): HealthSeverity {
  return loadPct >= 85
    ? 'danger'
    : loadPct >= 65
      ? 'warn'
      : loadPct >= 15
        ? 'brand'
        : 'clear';
}

export interface ServoHealthSummary {
  yawV: number;
  pitchV: number;
  minVoltageV: number;
  maxVoltageV: number;
  voltageRatio: number; // 0..1 across 6..14 V
  voltageLevel: HealthSeverity;
  yawTempC: number;
  pitchTempC: number;
  maxTempC: number;
  yawTempRatio: number; // 0..1 across 20..80 °C
  pitchTempRatio: number; // 0..1 across 20..80 °C
  tempRatio: number; // 0..1 across 20..80 °C
  yawTempLevel: HealthSeverity;
  pitchTempLevel: HealthSeverity;
  tempLevel: HealthSeverity;
  yawLoadPct: number;
  pitchLoadPct: number;
  maxLoadPct: number;
  yawLoadLevel: HealthSeverity;
  pitchLoadLevel: HealthSeverity;
  loadLevel: HealthSeverity;
  detectedIds: number[];
  busLevel: HealthSeverity;
  hasWarning: boolean;
}

/**
 * Evaluates STS3215 electrical/thermal health using worst-case min voltage
 * (`Math.min(yawV, pitchV)`), max temperature, AND independent per-axis
 * temperature and load severities so an idle axis never inherits a sibling fault.
 */
export function evaluateServoHealth(gimbal: GimbalTelemetry): ServoHealthSummary {
  const yawV = Number.isFinite(gimbal.yaw_voltage_v) ? gimbal.yaw_voltage_v : 12.0;
  const pitchV = Number.isFinite(gimbal.pitch_voltage_v) ? gimbal.pitch_voltage_v : 12.0;
  const minVoltageV = Math.min(yawV, pitchV);
  const maxVoltageV = Math.max(yawV, pitchV);
  const voltageRatio = clamp((minVoltageV - 6.0) / 8.0, 0, 1);
  const voltageLevel: HealthSeverity =
    minVoltageV < 8.5 || maxVoltageV > 13.5
      ? 'danger'
      : minVoltageV < 9.5 || maxVoltageV > 13.0
        ? 'warn'
        : 'clear';

  const yawTempC = Number.isFinite(gimbal.yaw_temp_c) ? Math.round(gimbal.yaw_temp_c) : 34;
  const pitchTempC = Number.isFinite(gimbal.pitch_temp_c) ? Math.round(gimbal.pitch_temp_c) : 35;
  const maxTempC = Math.max(yawTempC, pitchTempC);
  const yawTempRatio = clamp((yawTempC - 20) / 60, 0, 1);
  const pitchTempRatio = clamp((pitchTempC - 20) / 60, 0, 1);
  const tempRatio = clamp((maxTempC - 20) / 60, 0, 1);
  const yawTempLevel = tempSeverity(yawTempC);
  const pitchTempLevel = tempSeverity(pitchTempC);
  const tempLevel = tempSeverity(maxTempC);

  const yawLoadPct = Number.isFinite(gimbal.yaw_load_pct)
    ? clamp(Math.round(gimbal.yaw_load_pct), 0, 100)
    : 0;
  const pitchLoadPct = Number.isFinite(gimbal.pitch_load_pct)
    ? clamp(Math.round(gimbal.pitch_load_pct), 0, 100)
    : 0;
  const maxLoadPct = Math.max(yawLoadPct, pitchLoadPct);
  const yawLoadLevel = loadSeverity(yawLoadPct);
  const pitchLoadLevel = loadSeverity(pitchLoadPct);
  const loadLevel = loadSeverity(maxLoadPct);

  const detectedIds = Array.isArray(gimbal.detected_ids)
    ? gimbal.detected_ids
    : gimbal.connected || gimbal.simulated
      ? [1, 2]
      : [];
  const busLevel: HealthSeverity =
    detectedIds.length >= 2 ? 'clear' : detectedIds.length === 1 ? 'warn' : 'danger';

  const hasWarning =
    !gimbal.torque_enabled ||
    (!gimbal.connected && !gimbal.simulated) ||
    voltageLevel !== 'clear' ||
    tempLevel !== 'clear' ||
    Boolean(gimbal.last_error);

  return {
    yawV,
    pitchV,
    minVoltageV,
    maxVoltageV,
    voltageRatio,
    voltageLevel,
    yawTempC,
    pitchTempC,
    maxTempC,
    yawTempRatio,
    pitchTempRatio,
    tempRatio,
    yawTempLevel,
    pitchTempLevel,
    tempLevel,
    yawLoadPct,
    pitchLoadPct,
    maxLoadPct,
    yawLoadLevel,
    pitchLoadLevel,
    loadLevel,
    detectedIds,
    busLevel,
    hasWarning,
  };
}

export function severitySolidVar(level: HealthSeverity): string {
  switch (level) {
    case 'danger':
      return 'var(--sem-danger-solid)';
    case 'warn':
      return 'var(--sem-warn-solid)';
    case 'brand':
      return 'var(--sem-brand-solid)';
    case 'clear':
    default:
      return 'var(--sem-clear-solid)';
  }
}

export function severityTextVar(level: HealthSeverity): string {
  switch (level) {
    case 'danger':
      return 'var(--sem-danger-text)';
    case 'warn':
      return 'var(--sem-warn-text)';
    case 'brand':
      return 'var(--sem-brand-text)';
    case 'clear':
    default:
      return 'var(--sem-clear-text)';
  }
}

export function formatSerialPort(
  port: string | undefined,
  simulated: boolean,
  locale: Locale
): string {
  const raw = (port ?? '').trim();
  if (!raw || raw.toUpperCase() === 'SIM-BUS' || (simulated && raw.toLowerCase().includes('sim'))) {
    return locale === 'zh' ? '仿真总线' : 'Sim Bus';
  }
  return raw;
}

/**
 * Compact Apple-HIG serial bridge chip label (e.g. `/dev/serial/by-id/usb-Silicon_Labs_CP2102...`
 * -> `CP2102 · USB`, `/dev/ttyUSB0` -> `ttyUSB0`). Keep full raw path in `title` tooltip.
 */
export function formatSerialPortCompact(
  port: string | undefined,
  simulated: boolean,
  locale: Locale
): string {
  const raw = (port ?? '').trim();
  if (!raw || raw.toUpperCase() === 'SIM-BUS' || (simulated && raw.toLowerCase().includes('sim'))) {
    return locale === 'zh' ? '仿真总线' : 'Sim Bus';
  }
  const lower = raw.toLowerCase();
  const cpMatch = raw.match(/cp210\d/i);
  if (cpMatch) return `${cpMatch[0].toUpperCase()} · USB`;
  if (lower.includes('silicon_labs') || lower.includes('cp210')) return 'CP2102 · USB';
  const chMatch = raw.match(/ch(?:34\d|9102)/i);
  if (chMatch) return `${chMatch[0].toUpperCase()} · USB`;
  if (lower.includes('wch') || lower.includes('1a86')) return 'CH340 · USB';
  if (lower.includes('ftdi') || lower.includes('ft232')) return 'FTDI · USB';
  if (lower.includes('espressif') || lower.includes('esp32') || lower.includes('usb_jtag')) {
    return 'ESP32 · USB';
  }
  if (lower.includes('pl2303') || lower.includes('prolific')) return 'PL2303 · USB';

  const stripped = raw.replace(/^\/dev\//i, '');
  const base = stripped.includes('/') ? stripped.slice(stripped.lastIndexOf('/') + 1) : stripped;
  return base.length > 18 ? `${base.slice(0, 15)}…` : base;
}

export function formatTickOffset(tick: number, locale: Locale): string {
  const delta = Math.round(tick) - SERVO_CENTER;
  if (Math.abs(delta) <= 3) {
    return locale === 'zh' ? '居中' : 'Center';
  }
  return `${delta > 0 ? '+' : ''}${delta}`;
}

export function getDefaultLocationCoeff(spotId: string): number {
  const upper = spotId.toUpperCase();
  if (upper === 'C' || upper.endsWith('-C')) return 1;
  return 3;
}

export function getDefaultArucoId(spotId: string, index: number): number {
  const upper = spotId.toUpperCase();
  if (upper === 'A' || upper.endsWith('-A')) return 0;
  if (upper === 'B' || upper.endsWith('-B')) return 1;
  if (upper === 'C' || upper.endsWith('-C')) return 2;
  return index;
}

export interface SpotStateVisual {
  label: string;
  dotColor: string;
  pillBg: string;
  pillText: string;
  pillBorder: string;
  pulse: boolean;
}

export function getSpotStateVisual(
  state: DetectionState,
  t: (zh: string, en: string) => string,
  v3Override?: PatrolStateV3
): SpotStateVisual {
  if (v3Override === 'UNKNOWN_OBJ') {
    return {
      label: t('认不出', 'Unknown'),
      dotColor: 'var(--sem-warn-solid)',
      pillBg: 'var(--sem-warn-tint)',
      pillText: 'var(--sem-warn-text)',
      pillBorder: 'var(--sem-warn-border)',
      pulse: true,
    };
  }
  if (v3Override === 'UNKNOWN_SPOT') {
    return {
      label: t('不认识这个地方', 'Unknown Spot'),
      dotColor: 'var(--sem-review-solid)',
      pillBg: 'var(--sem-review-tint)',
      pillText: 'var(--sem-review-text)',
      pillBorder: 'var(--sem-review-border)',
      pulse: false,
    };
  }

  switch (state) {
    case 'CLEAR':
      return {
        label: t('畅通', 'Clear'),
        dotColor: 'var(--sem-clear-solid)',
        pillBg: 'var(--sem-clear-tint)',
        pillText: 'var(--sem-clear-text)',
        pillBorder: 'var(--sem-clear-border)',
        pulse: false,
      };
    case 'BLOCKED':
      return {
        label: t('有东西', 'Detected'),
        dotColor: 'var(--sem-danger-solid)',
        pillBg: 'var(--sem-danger-tint)',
        pillText: 'var(--sem-danger-text)',
        pillBorder: 'var(--sem-danger-border)',
        pulse: true,
      };
    case 'CHECKING':
      return {
        label: t('复核中', 'Checking'),
        dotColor: 'var(--sem-warn-solid)',
        pillBg: 'var(--sem-warn-tint)',
        pillText: 'var(--sem-warn-text)',
        pillBorder: 'var(--sem-warn-border)',
        pulse: true,
      };
    case 'UNREADABLE':
      return {
        label: t('看不清', 'Unreadable'),
        dotColor: 'var(--sem-review-solid)',
        pillBg: 'var(--sem-review-tint)',
        pillText: 'var(--sem-review-text)',
        pillBorder: 'var(--sem-review-border)',
        pulse: false,
      };
    case 'MISALIGNED':
      return {
        label: t('对不准', 'Misaligned'),
        dotColor: 'var(--sem-review-solid)',
        pillBg: 'var(--sem-review-tint)',
        pillText: 'var(--sem-review-text)',
        pillBorder: 'var(--sem-review-border)',
        pulse: false,
      };
    case 'NO_REF':
    default:
      return {
        label: t('未采基准图', 'No Baseline'),
        dotColor: 'var(--text-muted)',
        pillBg: 'var(--surface-control)',
        pillText: 'var(--text-secondary)',
        pillBorder: 'var(--border-subtle)',
        pulse: false,
      };
  }
}
