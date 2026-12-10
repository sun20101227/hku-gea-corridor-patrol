export const SERVO_MIN = 0;
export const SERVO_MAX = 4095;
export const SERVO_CENTER = 2048;
export const SERVO_STEPS = 4096;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function ticksToDeg(ticks: number, center = SERVO_CENTER): number {
  if (!Number.isFinite(ticks)) return 0;
  return round1(((ticks - center) * 360) / SERVO_STEPS);
}

export function degToTicks(deg: number, center = SERVO_CENTER): number {
  if (!Number.isFinite(deg)) return center;
  return clamp(Math.round(center + (deg * SERVO_STEPS) / 360), SERVO_MIN, SERVO_MAX);
}

export function formatSignedDeg(deg: number): string {
  const safe = Number.isFinite(deg) ? deg : 0;
  const sign = safe > 0.05 ? '+' : safe < -0.05 ? '-' : '';
  return `${sign}${Math.abs(safe).toFixed(1)}°`;
}
