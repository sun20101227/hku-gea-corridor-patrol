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
 * Polar-clamped projection of (yaw, pitch) ticks into a circular aim pad.
 * Guarantees the live indicator dot NEVER escapes the circular radius `maxRadius`.
 */
export function projectPoseToPad(
  yaw: number,
  pitch: number,
  cx: number,
  cy: number,
  maxRadius: number
): PadProjection {
  let normX = clamp((yaw - SERVO_CENTER) / SERVO_CENTER, -1, 1);
  let normY = clamp((pitch - SERVO_CENTER) / PITCH_SPAN, -1, 1);
  const mag = Math.hypot(normX, normY);
  let clamped = false;
  if (mag > 1) {
    normX /= mag;
    normY /= mag;
    clamped = true;
  }
  const dx = normX * maxRadius;
  const dy = -normY * maxRadius;
  return {
    x: cx + dx,
    y: cy + dy,
    dx,
    dy,
    clamped,
  };
}

export interface PadTargetTicks {
  x: number;
  y: number;
  yaw: number;
  pitch: number;
}

/**
 * Inverse mapping from SVG offset (dx, dy) relative to pad center back to STS3215 ticks.
 * Clamps pointer coordinates inside the circle `maxRadius`.
 */
export function padOffsetToTicks(
  rawDx: number,
  rawDy: number,
  cx: number,
  cy: number,
  maxRadius: number
): PadTargetTicks {
  let dx = rawDx;
  let dy = rawDy;
  const dist = Math.hypot(dx, dy);
  if (dist > maxRadius && dist > 0) {
    dx = (dx / dist) * maxRadius;
    dy = (dy / dist) * maxRadius;
  }
  const normX = clamp(dx / maxRadius, -1, 1);
  const normY = clamp(-dy / maxRadius, -1, 1);
  return {
    x: cx + dx,
    y: cy + dy,
    yaw: Math.round(clamp(SERVO_CENTER + normX * SERVO_CENTER, SERVO_MIN, SERVO_MAX)),
    pitch: Math.round(clamp(SERVO_CENTER + normY * PITCH_SPAN, SERVO_MIN, SERVO_MAX)),
  };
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
 * Unified STS3215 serial link status used identically on the collapsed header
 * and the expanded gimbal panel (never contradicts across collapsed/expanded views).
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
  tempRatio: number; // 0..1 across 20..80 °C
  tempLevel: HealthSeverity;
  yawLoadPct: number;
  pitchLoadPct: number;
  maxLoadPct: number;
  loadLevel: HealthSeverity;
  detectedIds: number[];
  busLevel: HealthSeverity;
  hasWarning: boolean;
}

/**
 * Evaluates STS3215 electrical/thermal health using worst-case min voltage
 * (`Math.min(yawV, pitchV)`) and max temperature (`Math.max(yawTemp, pitchTemp)`),
 * so single-servo voltage sag or overheating is never masked by averaging.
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
  const tempRatio = clamp((maxTempC - 20) / 60, 0, 1);
  const tempLevel: HealthSeverity =
    maxTempC >= 65 ? 'danger' : maxTempC >= 55 ? 'warn' : 'clear';

  const yawLoadPct = Number.isFinite(gimbal.yaw_load_pct)
    ? clamp(Math.round(gimbal.yaw_load_pct), 0, 100)
    : 0;
  const pitchLoadPct = Number.isFinite(gimbal.pitch_load_pct)
    ? clamp(Math.round(gimbal.pitch_load_pct), 0, 100)
    : 0;
  const maxLoadPct = Math.max(yawLoadPct, pitchLoadPct);
  const loadLevel: HealthSeverity =
    maxLoadPct >= 85
      ? 'danger'
      : maxLoadPct >= 65
        ? 'warn'
        : maxLoadPct >= 15
          ? 'brand'
          : 'clear';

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
    tempRatio,
    tempLevel,
    yawLoadPct,
    pitchLoadPct,
    maxLoadPct,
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
