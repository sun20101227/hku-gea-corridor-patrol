export type ZoneTuple = [number, number, number, number];

export const DEFAULT_ZONE: ZoneTuple = [0.18, 0.42, 0.82, 0.92];
export const MIN_ZONE_SPAN = 0.16;

export interface SliderBounds {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/**
 * Exact backend Pydantic schema bounds (`backend/server/schemas.py`).
 * Prevents HTTP 422 errors when adjusting threshold sliders in UI.
 */
export const THRESHOLD_BOUNDS = {
  ebike_conf: { min: 0.05, max: 0.8, step: 0.05 },
  min_brightness: { min: 0, max: 80, step: 5 },
  min_sharpness: { min: 0, max: 200, step: 5 },
  check_interval_sec: { min: 0.5, max: 10, step: 0.5 },
} as const satisfies Record<string, SliderBounds>;

export const SOUND_ALERT_MIN_ROUNDS = 2;
export const SOUND_ALERT_MIN_SCORE = 6.0;
export const EXIT_OBSTRUCTION_THRESHOLD_PCT = 15.0;
export const OTHER_OBSTRUCTION_THRESHOLD_PCT = 30.0;
