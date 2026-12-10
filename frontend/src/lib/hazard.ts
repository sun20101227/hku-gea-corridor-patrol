import type { FlammableCategory, PresetSpot } from '../types/sentinel';
import { round2 } from './math';

export const FLAMMABLE_COEFF: Readonly<Record<FlammableCategory, number>> = {
  flammable: 2.0,
  non_flammable: 0.2,
  unknown: 1.0,
};

export const LOCATION_COEFF_DEFAULTS: Readonly<Record<string, number>> = {
  A: 3.0,
  B: 3.0,
  C: 1.0,
};

/**
 * §5.3 Round multiplier: Round 1 -> 1.0, Round 2 -> 1.5, Round >= 3 -> 2.0 (cap 2.0).
 */
export function computeRoundCoeff(rounds: number): number {
  const safeRounds = Number.isFinite(rounds) ? Math.floor(rounds) : 1;
  if (safeRounds >= 3) return 2.0;
  if (safeRounds === 2) return 1.5;
  return 1.0;
}

/**
 * §5.3 Fire Hazard Score formula:
 * hazard_score = round(flammable_coeff * occupancy_pct * location_coeff * round_coeff / 10.0, 2)
 */
export function computeHazardScore(
  category: FlammableCategory,
  occupancyPct: number,
  locationCoeff: number,
  rounds: number
): number {
  const flam = FLAMMABLE_COEFF[category] ?? FLAMMABLE_COEFF.unknown;
  const occ = Number.isFinite(occupancyPct) ? Math.max(0, occupancyPct) : 0;
  const loc = Number.isFinite(locationCoeff) ? Math.max(0, locationCoeff) : 2.0;
  const roundCoeff = computeRoundCoeff(rounds);
  return round2((flam * occ * loc * roundCoeff) / 10.0);
}

export function shouldTriggerSoundAlert(
  roundsPresent: number,
  hazardScore: number,
  obstruction = false
): boolean {
  const safeRounds = Number.isFinite(roundsPresent) ? Math.floor(roundsPresent) : 0;
  if (safeRounds < 2) return false;
  return hazardScore > 6.0 || Boolean(obstruction);
}

export type ScheduleSpotInput = Pick<
  PresetSpot,
  'id' | 'repeat_dumping' | 'redump_count' | 'location_coeff'
>;

/**
 * Interleaved repeat-dumping schedule matching backend `patrol_engine.py`:
 * repeat-dumping spots appear first and twice per cycle, NEVER twice in a row
 * (e.g. `B, A, B, C` when B is flagged repeat_dumping).
 */
export function buildInterleavedSchedule(presets: ReadonlyArray<ScheduleSpotInput>): string[] {
  if (!presets || presets.length === 0) {
    return ['A', 'B', 'C'];
  }

  const repeatSpots = presets
    .filter((p) => Boolean(p.repeat_dumping))
    .sort((a, b) => {
      const redumpDiff = (b.redump_count ?? 0) - (a.redump_count ?? 0);
      if (redumpDiff !== 0) return redumpDiff;
      const locDiff = (b.location_coeff ?? 2.0) - (a.location_coeff ?? 2.0);
      if (locDiff !== 0) return locDiff;
      return a.id.localeCompare(b.id);
    });

  const normalSpots = presets
    .filter((p) => !p.repeat_dumping)
    .sort((a, b) => {
      const locDiff = (b.location_coeff ?? 2.0) - (a.location_coeff ?? 2.0);
      if (locDiff !== 0) return locDiff;
      return a.id.localeCompare(b.id);
    });

  const rids = repeatSpots.map((p) => p.id);
  const nids = normalSpots.map((p) => p.id);
  const half = Math.floor((nids.length + 1) / 2);

  let schedule =
    rids.length > 0 && nids.length > 0
      ? [...rids, ...nids.slice(0, half), ...rids, ...nids.slice(half)]
      : [...rids, ...nids];

  if (schedule.length > 1) {
    const hasAdjacentDup = schedule.some((id, idx) => id === schedule[(idx + 1) % schedule.length]);
    if (hasAdjacentDup) {
      schedule = [...rids, ...nids];
    }
  }

  return schedule.length > 0 ? schedule : [presets[0].id];
}
