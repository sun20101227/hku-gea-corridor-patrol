import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AUTH_CHANGED_EVENT,
  AUTH_RESET_EVENT,
  ApiError,
  STATUS_PROBE_TIMEOUT_MS,
  SentinelTelemetrySocket,
  fetchStatus,
  getStreamUrl,
  sentinelApi,
} from '../services/api';
import type { StandaloneSentinelSimulator } from '../services/demoSimulator';
import type {
  ActionResult,
  CalibrationActionResult,
  CaptureReferenceOptions,
  CleanupAction,
  OverlayMode,
  PidConfig,
  RecognitionConfigPatch,
  RecognitionMode,
  ReviewAction,
  SentinelActions,
  SentinelController,
  SentinelState,
  SimScenario,
  SystemMode,
  ThresholdConfig,
} from '../types/sentinel';

const PROBE_BACKOFF_MS = [5000, 8000, 12000, 15000] as const;
// Reconnect to a backend we already talked to: fast first, then every 5 s.
const RECONNECT_BACKOFF_MS = [800, 1500, 3000, 5000] as const;
const OPTIMISTIC_INFLIGHT_TTL_MS = 2200;
const OPTIMISTIC_SETTLED_GRACE_MS = 450;

interface OptimisticEntry<T> {
  value: T;
  token: number;
  settled: boolean;
  expiresAt: number;
}

interface PendingOptimisticOverrides {
  torque?: OptimisticEntry<boolean>;
  patrol?: OptimisticEntry<boolean>;
  mode?: OptimisticEntry<SystemMode>;
  activeSpot?: OptimisticEntry<string>;
  scenario?: OptimisticEntry<SimScenario>;
  recognitionMode?: OptimisticEntry<RecognitionMode>;
  repeatThreshold?: OptimisticEntry<number>;
  patrolRound?: OptimisticEntry<number>;
  cleanupReview?: Record<string, OptimisticEntry<CleanupAction>>;
}

/**
 * Lightweight 0ms initial demo snapshot so first paint is immediate while
 * `/api/status` is probed in the background. On live Raspberry Pi 5 hardware,
 * `demoSimulator.ts` is never dynamically imported or parsed.
 */
function createBootstrapDemoState(): SentinelState {
  const nowIso = new Date().toISOString();
  const now = Date.now();
  const poly: [number, number][] = [
    [0.18, 0.42],
    [0.82, 0.42],
    [0.88, 0.92],
    [0.12, 0.92],
  ];
  return {
    connection: 'standalone_demo',
    detector: {
      kind: 'mock',
      simulated: true,
      model_path: null,
      main_model_loaded: false,
      people_masking: true,
      class_names: ['flammable', 'non_flammable'],
      imgsz: 416,
      fallback_reason: null,
    },
    mode: 'patrol',
    patrol_running: false,
    active_spot_id: 'A',
    state: 'CLEAR',
    priority: 'NONE',
    primary_label: 'CORRIDOR CLEAR',
    occupancy_ratio: 0.004,
    streak: 0,
    fps: 29.8,
    latency_ms: 18.4,
    local_alert_active: false,
    sim_scenario: 'clear',
    gimbal: {
      yaw: 1500,
      pitch: 2100,
      yaw_deg: -48.2,
      pitch_deg: 4.6,
      connected: true,
      simulated: true,
      torque_enabled: true,
      moving: false,
      last_error: null,
      port: 'SIM-BUS',
      detected_ids: [1, 2],
      yaw_voltage_v: 11.9,
      pitch_voltage_v: 11.9,
      yaw_temp_c: 34,
      pitch_temp_c: 36,
      yaw_load_pct: 3.4,
      pitch_load_pct: 7.2,
      host_platform: 'Raspberry Pi 5 · Simulated',
    },
    quality: {
      ok: true,
      brightness: 142.4,
      sharpness: 184.2,
      alignment_ok: true,
      alignment_score: 0.97,
      reason: null,
    },
    detections: [],
    presets: [
      {
        id: 'A',
        name: 'Stairwell / 楼梯口',
        floor: '3F',
        yaw: 1500,
        pitch: 2100,
        zone: [0.18, 0.42, 0.82, 0.92],
        polygon: poly.map((pt) => [...pt] as [number, number]),
        has_reference: true,
        last_state: 'CLEAR',
        last_checked: nowIso,
        occupancy_ratio: 0.004,
        location_coeff: 3.0,
        aruco_id: 0,
        redump_count: 0,
        repeat_dumping: false,
      },
      {
        id: 'B',
        name: 'Fire Exit / 出口门前',
        floor: '3F',
        yaw: 2048,
        pitch: 2048,
        zone: [0.18, 0.42, 0.82, 0.92],
        polygon: poly.map((pt) => [...pt] as [number, number]),
        has_reference: true,
        last_state: 'CLEAR',
        last_checked: nowIso,
        occupancy_ratio: 0.004,
        location_coeff: 3.0,
        aruco_id: 1,
        redump_count: 0,
        repeat_dumping: false,
      },
      {
        id: 'C',
        name: 'Corridor End / 走廊尽头',
        floor: '3F',
        yaw: 2600,
        pitch: 2080,
        zone: [0.18, 0.42, 0.82, 0.92],
        polygon: poly.map((pt) => [...pt] as [number, number]),
        has_reference: true,
        last_state: 'CLEAR',
        last_checked: nowIso,
        occupancy_ratio: 0.003,
        location_coeff: 1.0,
        aruco_id: 2,
        redump_count: 0,
        repeat_dumping: false,
      },
    ],
    incidents: [
      {
        id: 'sim-inc-101',
        timestamp: new Date(now - 5 * 60_000).toISOString(),
        spot_id: 'B',
        spot_name: 'Fire Exit / 出口门前',
        state: 'BLOCKED',
        priority: 'P1_FLAMMABLE',
        label: 'flammable',
        occupancy_ratio: 0.13,
        streak: 1,
        snapshot_url: null,
        review_status: 'pending',
        is_simulated: true,
      },
      {
        id: 'sim-inc-102',
        timestamp: new Date(now - 14 * 60_000).toISOString(),
        spot_id: 'C',
        spot_name: 'Corridor End / 走廊尽头',
        state: 'BLOCKED',
        priority: 'P2_OBSTACLE',
        label: 'non_flammable',
        occupancy_ratio: 0.13,
        streak: 1,
        snapshot_url: null,
        review_status: 'pending',
        is_simulated: true,
      },
    ],
    weekly_hotspots: [
      {
        spot_id: 'A',
        spot_name: 'Stairwell / 楼梯口',
        floor: '3F',
        total_blocks: 14,
        ebike_blocks: 9,
        avg_duration_min: 38,
        daily_counts: [2, 2, 1, 3, 2, 2, 2],
        is_simulated: true,
      },
      {
        spot_id: 'B',
        spot_name: 'Fire Exit / 出口门前',
        floor: '3F',
        total_blocks: 11,
        ebike_blocks: 7,
        avg_duration_min: 31,
        daily_counts: [1, 2, 2, 2, 1, 2, 1],
        is_simulated: true,
      },
      {
        spot_id: 'C',
        spot_name: 'Corridor End / 走廊尽头',
        floor: '3F',
        total_blocks: 6,
        ebike_blocks: 2,
        avg_duration_min: 18,
        daily_counts: [1, 0, 1, 1, 1, 1, 1],
        is_simulated: true,
      },
    ],
    pid: {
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
    },
    thresholds: {
      check_interval_sec: 1.0,
      ebike_conf: 0.4,
      min_brightness: 35.0,
      min_sharpness: 25.0,
      enable_align: true,
    },
    negative_bank_count: 14,
    updated_at: nowIso,
    v3_state: 'CLEAR',
    patrol_round: 1,
    next_spot_id: 'B',
    patrol_schedule: ['A', 'B', 'C'],
    repeat_threshold: 2,
    recognition_mode: 'auto',
    spot_match: {
      method: 'aruco',
      match_count: 4,
      runner_up_count: 0,
      recognized_spot_id: 'A',
      stable: true,
    },
    sound_alert_active: false,
    cleanup_queue: [
      {
        id: 'sim-item-b-flam',
        rank: 1,
        hazard_score: 7.8,
        spot_id: 'B',
        spot_name: 'Fire Exit / 出口门前',
        category: 'flammable',
        label: 'flammable',
        confidence: 0.91,
        occupancy_pct: 13.0,
        flammable_coeff: 2.0,
        location_coeff: 3.0,
        rounds_present: 1,
        round_coeff: 1.0,
        first_seen: new Date(now - 5 * 60_000).toISOString(),
        flags: ['simulated'],
        sound_alert: false,
        review_status: 'pending',
        snapshot_url: null,
        is_simulated: true,
      },
      {
        id: 'sim-item-c-nonflam',
        rank: 2,
        hazard_score: 0.26,
        spot_id: 'C',
        spot_name: 'Corridor End / 走廊尽头',
        category: 'non_flammable',
        label: 'non_flammable',
        confidence: 0.88,
        occupancy_pct: 13.0,
        flammable_coeff: 0.2,
        location_coeff: 1.0,
        rounds_present: 1,
        round_coeff: 1.0,
        first_seen: new Date(now - 14 * 60_000).toISOString(),
        flags: ['simulated'],
        sound_alert: false,
        review_status: 'pending',
        snapshot_url: null,
        is_simulated: true,
      },
    ],
  };
}

// ---- Shallow Structural Sharing (Eliminates 5-20 Hz Full-Tree Re-Render Churn) ----

function deepPrimitiveEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepPrimitiveEqual(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(b)) {
    return false;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(objB, key)) {
      return false;
    }
    if (!deepPrimitiveEqual(objA[key], objB[key])) {
      return false;
    }
  }
  return true;
}

function reuseObject<T>(prev: T, next: T): T {
  return deepPrimitiveEqual(prev, next) ? prev : next;
}

function reuseArray<T>(prev: T[] | undefined, next: T[] | undefined): T[] | undefined {
  if (!next) {
    return next;
  }
  if (!prev) {
    return next;
  }
  if (prev.length === next.length) {
    let allSame = true;
    const merged: T[] = new Array<T>(next.length);
    for (let i = 0; i < next.length; i += 1) {
      const prevItem = prev[i]!;
      const nextItem = next[i]!;
      if (deepPrimitiveEqual(prevItem, nextItem)) {
        merged[i] = prevItem;
      } else {
        merged[i] = nextItem;
        allSame = false;
      }
    }
    return allSame ? prev : merged;
  }
  return next;
}

function reuseUnchangedSlices(prev: SentinelState, next: SentinelState): SentinelState {
  const detector = reuseObject(prev.detector, next.detector);
  // Small payload (a handful of boxes): a JSON comparison is cheap and exact.
  const live_detection =
    JSON.stringify(prev.live_detection ?? null) === JSON.stringify(next.live_detection ?? null)
      ? prev.live_detection
      : next.live_detection;
  const gimbal = reuseObject(prev.gimbal, next.gimbal);
  const quality = reuseObject(prev.quality, next.quality);
  const spot_match = reuseObject(prev.spot_match, next.spot_match);
  const pid = reuseObject(prev.pid, next.pid);
  const thresholds = reuseObject(prev.thresholds, next.thresholds);
  const detections = reuseArray(prev.detections, next.detections) ?? next.detections;
  const presets = reuseArray(prev.presets, next.presets) ?? next.presets;
  const incidents = reuseArray(prev.incidents, next.incidents) ?? next.incidents;
  const weekly_hotspots =
    reuseArray(prev.weekly_hotspots, next.weekly_hotspots) ?? next.weekly_hotspots;
  const patrol_schedule = reuseArray(prev.patrol_schedule, next.patrol_schedule);
  const cleanup_queue = reuseArray(prev.cleanup_queue, next.cleanup_queue);

  if (
    prev.connection === next.connection &&
    prev.mode === next.mode &&
    prev.patrol_running === next.patrol_running &&
    prev.active_spot_id === next.active_spot_id &&
    prev.state === next.state &&
    prev.priority === next.priority &&
    prev.primary_label === next.primary_label &&
    prev.occupancy_ratio === next.occupancy_ratio &&
    prev.streak === next.streak &&
    prev.fps === next.fps &&
    prev.latency_ms === next.latency_ms &&
    prev.local_alert_active === next.local_alert_active &&
    prev.sim_scenario === next.sim_scenario &&
    prev.negative_bank_count === next.negative_bank_count &&
    prev.updated_at === next.updated_at &&
    prev.v3_state === next.v3_state &&
    prev.patrol_round === next.patrol_round &&
    prev.next_spot_id === next.next_spot_id &&
    prev.repeat_threshold === next.repeat_threshold &&
    prev.recognition_mode === next.recognition_mode &&
    prev.sound_alert_active === next.sound_alert_active &&
    detector === prev.detector &&
    live_detection === prev.live_detection &&
    gimbal === prev.gimbal &&
    quality === prev.quality &&
    spot_match === prev.spot_match &&
    pid === prev.pid &&
    thresholds === prev.thresholds &&
    detections === prev.detections &&
    presets === prev.presets &&
    incidents === prev.incidents &&
    weekly_hotspots === prev.weekly_hotspots &&
    patrol_schedule === prev.patrol_schedule &&
    cleanup_queue === prev.cleanup_queue
  ) {
    return prev;
  }

  return {
    ...next,
    detector,
    live_detection,
    gimbal,
    quality,
    spot_match,
    pid,
    thresholds,
    detections,
    presets,
    incidents,
    weekly_hotspots,
    patrol_schedule,
    cleanup_queue,
  };
}

function normalizeBackendState(state: SentinelState): SentinelState {
  const connection =
    state.connection === 'live_hardware' || state.connection === 'backend_sim'
      ? state.connection
      : state.gimbal.simulated
        ? 'backend_sim'
        : 'live_hardware';

  const g = state.gimbal;
  const gimbal = {
    ...g,
    port:
      typeof g.port === 'string' && g.port.length > 0
        ? g.port
        : g.simulated
          ? 'SIM-BUS'
          : '/dev/ttyUSB0',
    detected_ids: Array.isArray(g.detected_ids) ? g.detected_ids : g.connected ? [1, 2] : [],
    yaw_voltage_v:
      typeof g.yaw_voltage_v === 'number' && Number.isFinite(g.yaw_voltage_v)
        ? g.yaw_voltage_v
        : 12.0,
    pitch_voltage_v:
      typeof g.pitch_voltage_v === 'number' && Number.isFinite(g.pitch_voltage_v)
        ? g.pitch_voltage_v
        : 12.0,
    yaw_temp_c:
      typeof g.yaw_temp_c === 'number' && Number.isFinite(g.yaw_temp_c) ? g.yaw_temp_c : 34,
    pitch_temp_c:
      typeof g.pitch_temp_c === 'number' && Number.isFinite(g.pitch_temp_c) ? g.pitch_temp_c : 35,
    yaw_load_pct:
      typeof g.yaw_load_pct === 'number' && Number.isFinite(g.yaw_load_pct) ? g.yaw_load_pct : 0.0,
    pitch_load_pct:
      typeof g.pitch_load_pct === 'number' && Number.isFinite(g.pitch_load_pct)
        ? g.pitch_load_pct
        : 0.0,
    host_platform:
      typeof g.host_platform === 'string' && g.host_platform.length > 0
        ? g.host_platform
        : g.simulated
          ? 'Backend Host (Sim)'
          : 'Raspberry Pi 5',
  };

  return {
    ...state,
    connection,
    gimbal,
    v3_state:
      state.v3_state ??
      (state.state === 'CLEAR'
        ? 'CLEAR'
        : state.state === 'UNREADABLE'
          ? 'UNREADABLE'
          : state.state === 'MISALIGNED'
            ? 'MISALIGNED'
            : state.state === 'NO_REF'
              ? 'NO_REF'
              : 'DETECTED'),
    patrol_round: typeof state.patrol_round === 'number' ? state.patrol_round : 1,
    next_spot_id: state.next_spot_id ?? state.presets[0]?.id ?? 'A',
    patrol_schedule: Array.isArray(state.patrol_schedule)
      ? state.patrol_schedule
      : state.presets.map((p) => p.id),
    repeat_threshold: typeof state.repeat_threshold === 'number' ? state.repeat_threshold : 2,
    recognition_mode: state.recognition_mode ?? 'auto',
    spot_match: state.spot_match ?? {
      method: 'manual',
      match_count: 0,
      runner_up_count: 0,
      recognized_spot_id: state.active_spot_id,
      stable: true,
    },
    sound_alert_active: Boolean(state.sound_alert_active),
    cleanup_queue: Array.isArray(state.cleanup_queue) ? state.cleanup_queue : [],
  };
}

function reconcileWithOptimistic(
  base: SentinelState,
  overrides: PendingOptimisticOverrides,
  now: number
): SentinelState {
  let next = base;
  let gimbalPatched = false;
  let nextGimbal = base.gimbal;

  const ensureGimbal = () => {
    if (!gimbalPatched) {
      nextGimbal = { ...base.gimbal };
      gimbalPatched = true;
    }
    return nextGimbal;
  };

  if (overrides.torque) {
    if (
      now > overrides.torque.expiresAt ||
      (overrides.torque.settled && base.gimbal.torque_enabled === overrides.torque.value)
    ) {
      delete overrides.torque;
    } else {
      const g = ensureGimbal();
      g.torque_enabled = overrides.torque.value;
      if (!overrides.torque.value) {
        g.moving = false;
        g.yaw_load_pct = 0;
        g.pitch_load_pct = 0;
      }
    }
  }

  if (overrides.patrol) {
    if (
      now > overrides.patrol.expiresAt ||
      (overrides.patrol.settled && base.patrol_running === overrides.patrol.value)
    ) {
      delete overrides.patrol;
    } else if (next.patrol_running !== overrides.patrol.value) {
      next = { ...next, patrol_running: overrides.patrol.value };
    }
  }

  if (overrides.mode) {
    if (
      now > overrides.mode.expiresAt ||
      (overrides.mode.settled && base.mode === overrides.mode.value)
    ) {
      delete overrides.mode;
    } else if (next.mode !== overrides.mode.value) {
      next = { ...next, mode: overrides.mode.value };
    }
  }

  if (overrides.activeSpot) {
    if (
      now > overrides.activeSpot.expiresAt ||
      (overrides.activeSpot.settled && base.active_spot_id === overrides.activeSpot.value)
    ) {
      delete overrides.activeSpot;
    } else if (next.active_spot_id !== overrides.activeSpot.value) {
      next = { ...next, active_spot_id: overrides.activeSpot.value };
    }
  }

  if (overrides.scenario) {
    if (
      now > overrides.scenario.expiresAt ||
      (overrides.scenario.settled && base.sim_scenario === overrides.scenario.value)
    ) {
      delete overrides.scenario;
    } else if (next.sim_scenario !== overrides.scenario.value) {
      next = { ...next, sim_scenario: overrides.scenario.value };
    }
  }

  if (overrides.recognitionMode) {
    if (
      now > overrides.recognitionMode.expiresAt ||
      (overrides.recognitionMode.settled &&
        base.recognition_mode === overrides.recognitionMode.value)
    ) {
      delete overrides.recognitionMode;
    } else if (next.recognition_mode !== overrides.recognitionMode.value) {
      next = { ...next, recognition_mode: overrides.recognitionMode.value };
    }
  }

  if (overrides.repeatThreshold) {
    if (
      now > overrides.repeatThreshold.expiresAt ||
      (overrides.repeatThreshold.settled &&
        base.repeat_threshold === overrides.repeatThreshold.value)
    ) {
      delete overrides.repeatThreshold;
    } else if (next.repeat_threshold !== overrides.repeatThreshold.value) {
      const thresh = overrides.repeatThreshold.value;
      next = {
        ...next,
        repeat_threshold: thresh,
        presets: next.presets.map((p) => ({
          ...p,
          repeat_dumping: (p.redump_count ?? 0) >= thresh,
        })),
      };
    }
  }

  if (overrides.patrolRound) {
    if (
      now > overrides.patrolRound.expiresAt ||
      (overrides.patrolRound.settled && (base.patrol_round ?? 1) >= overrides.patrolRound.value)
    ) {
      delete overrides.patrolRound;
    } else if ((next.patrol_round ?? 1) < overrides.patrolRound.value) {
      next = { ...next, patrol_round: overrides.patrolRound.value };
    }
  }

  if (overrides.cleanupReview && next.cleanup_queue && next.cleanup_queue.length > 0) {
    let queueChanged = false;
    const nextQueue = next.cleanup_queue.map((item) => {
      const entry = overrides.cleanupReview?.[item.id];
      if (!entry) {
        return item;
      }
      if (now > entry.expiresAt || (entry.settled && item.review_status === entry.value)) {
        delete overrides.cleanupReview?.[item.id];
        return item;
      }
      queueChanged = true;
      return {
        ...item,
        review_status: entry.value,
        sound_alert: entry.value === 'confirm_correct' ? item.sound_alert : false,
      };
    });

    if (Object.keys(overrides.cleanupReview).length === 0) {
      delete overrides.cleanupReview;
    }

    if (queueChanged) {
      const soundActive = nextQueue.some(
        (item) =>
          (item.review_status === 'pending' || item.review_status === 'confirm_correct') &&
          item.sound_alert
      );
      next = {
        ...next,
        cleanup_queue: nextQueue,
        sound_alert_active: soundActive,
      };
    }
  }

  if (gimbalPatched) {
    next = { ...next, gimbal: nextGimbal };
  }

  return next;
}

export function useSentinel(): SentinelController {
  const [data, setData] = useState<SentinelState>(() => createBootstrapDemoState());
  const [overlay, setOverlay] = useState<OverlayMode>('hud');

  const latestDataRef = useRef<SentinelState>(data);
  latestDataRef.current = data;

  const simulatorRef = useRef<StandaloneSentinelSimulator | null>(null);
  const simLoadingRef = useRef<Promise<StandaloneSentinelSimulator> | null>(null);
  const simUnsubRef = useRef<(() => void) | null>(null);

  const backendConnectedRef = useRef(false);
  // Once the real backend has answered, a dropped link (tab in the background,
  // Wi-Fi hiccup, server restart) only reconnects: it never swaps in the
  // browser demo simulator or drops the admin login.
  const backendSeenRef = useRef(false);
  const [linkLost, setLinkLost] = useState(false);
  const lastRawBackendRef = useRef<SentinelState | null>(null);
  const socketRef = useRef<SentinelTelemetrySocket | null>(null);
  const probeTimerRef = useRef<number | null>(null);
  const probeAttemptRef = useRef(0);
  const probingRef = useRef(false);
  const probeStartedAtRef = useRef(0);
  const disposedRef = useRef(false);
  const optimisticRef = useRef<PendingOptimisticOverrides>({});
  const tokenSeqRef = useRef(0);

  const nextToken = useCallback(() => {
    tokenSeqRef.current += 1;
    return tokenSeqRef.current;
  }, []);

  const clearOptimisticOverrides = useCallback(() => {
    optimisticRef.current = {};
  }, []);

  const commitStateWithSharing = useCallback((candidate: SentinelState) => {
    const shared = reuseUnchangedSlices(latestDataRef.current, candidate);
    if (shared === latestDataRef.current) {
      return;
    }
    latestDataRef.current = shared;
    setData(shared);
  }, []);

  const applyBackendSnapshot = useCallback(
    (remoteState: SentinelState) => {
      const normalized = normalizeBackendState(remoteState);
      lastRawBackendRef.current = normalized;
      const reconciled = reconcileWithOptimistic(normalized, optimisticRef.current, Date.now());
      commitStateWithSharing(reconciled);
    },
    [commitStateWithSharing]
  );

  const commitOptimisticNow = useCallback(() => {
    const now = Date.now();
    const base = lastRawBackendRef.current ?? latestDataRef.current;
    const reconciled = reconcileWithOptimistic(base, optimisticRef.current, now);
    commitStateWithSharing(reconciled);
  }, [commitStateWithSharing]);

  const clearProbeTimer = useCallback(() => {
    if (probeTimerRef.current !== null) {
      window.clearTimeout(probeTimerRef.current);
      probeTimerRef.current = null;
    }
  }, []);

  const ensureSimulator = useCallback(async (): Promise<StandaloneSentinelSimulator> => {
    if (simulatorRef.current) {
      return simulatorRef.current;
    }
    if (simLoadingRef.current) {
      return simLoadingRef.current;
    }

    const loader = import('../services/demoSimulator').then((mod) => {
      const sim = new mod.StandaloneSentinelSimulator();
      simulatorRef.current = sim;
      simUnsubRef.current?.();
      simUnsubRef.current = sim.subscribe((nextSimState) => {
        if (!disposedRef.current && !backendConnectedRef.current) {
          commitStateWithSharing(nextSimState);
        }
      });
      return sim;
    });

    simLoadingRef.current = loader;
    try {
      return await loader;
    } finally {
      simLoadingRef.current = null;
    }
  }, [commitStateWithSharing]);

  const enterStandaloneDemo = useCallback(() => {
    backendConnectedRef.current = false;
    lastRawBackendRef.current = null;
    clearOptimisticOverrides();
    if (socketRef.current) {
      socketRef.current.stop();
      socketRef.current = null;
    }
    // Reset any backend auth lock/modal immediately on failover to standalone_demo
    window.dispatchEvent(new CustomEvent(AUTH_RESET_EVENT));
    void ensureSimulator().then((sim) => {
      if (!disposedRef.current && !backendConnectedRef.current) {
        sim.start();
        commitStateWithSharing(sim.getSnapshot());
      }
    });
  }, [clearOptimisticOverrides, commitStateWithSharing, ensureSimulator]);

  const scheduleNextProbeRef = useRef<() => void>(() => {});
  const probeBackendRef = useRef<() => Promise<void>>(async () => {});

  const handleBackendLost = useCallback(() => {
    if (!backendSeenRef.current) {
      enterStandaloneDemo();
      return;
    }
    backendConnectedRef.current = false;
    if (socketRef.current) {
      socketRef.current.stop();
      socketRef.current = null;
    }
    setLinkLost(true);
  }, [enterStandaloneDemo]);

  const enterBackendMode = useCallback(
    (initialState: SentinelState) => {
      if (disposedRef.current) {
        return;
      }
      clearProbeTimer();
      clearOptimisticOverrides();
      probeAttemptRef.current = 0;
      backendConnectedRef.current = true;
      backendSeenRef.current = true;
      setLinkLost(false);
      simulatorRef.current?.stop();
      applyBackendSnapshot(initialState);

      // Notify AuthProvider so it fetches `/api/auth/me` immediately upon backend discovery
      window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));

      if (socketRef.current) {
        socketRef.current.stop();
      }

      const ws = new SentinelTelemetrySocket({
        onState: (nextState) => {
          if (disposedRef.current) {
            return;
          }
          backendConnectedRef.current = true;
          applyBackendSnapshot(nextState);
        },
        onDisconnect: () => {
          if (disposedRef.current) {
            return;
          }
          handleBackendLost();
          scheduleNextProbeRef.current();
        },
      });

      socketRef.current = ws;
      ws.start();
    },
    [applyBackendSnapshot, clearOptimisticOverrides, clearProbeTimer, handleBackendLost]
  );

  const probeBackend = useCallback(async () => {
    // A probe frozen by background-tab timer throttling must not block new ones.
    const stuck = probingRef.current && Date.now() - probeStartedAtRef.current > 10000;
    if (disposedRef.current || backendConnectedRef.current || (probingRef.current && !stuck)) {
      return;
    }
    probingRef.current = true;
    probeStartedAtRef.current = Date.now();
    try {
      const remoteState = await fetchStatus(STATUS_PROBE_TIMEOUT_MS);
      if (!disposedRef.current) {
        enterBackendMode(remoteState);
      }
    } catch {
      if (!disposedRef.current && !backendConnectedRef.current) {
        // Backend never seen: lazily spin up the standalone browser demo. Backend
        // seen before: keep the last real state on screen and keep reconnecting.
        handleBackendLost();
        probeAttemptRef.current += 1;
        scheduleNextProbeRef.current();
      }
    } finally {
      probingRef.current = false;
    }
  }, [enterBackendMode, handleBackendLost]);

  useEffect(() => {
    probeBackendRef.current = probeBackend;
    scheduleNextProbeRef.current = () => {
      if (disposedRef.current || backendConnectedRef.current) {
        return;
      }
      clearProbeTimer();
      const backoff = backendSeenRef.current ? RECONNECT_BACKOFF_MS : PROBE_BACKOFF_MS;
      const idx = Math.min(probeAttemptRef.current, backoff.length - 1);
      const delay = backoff[idx]!;
      probeTimerRef.current = window.setTimeout(() => {
        probeTimerRef.current = null;
        void probeBackend();
      }, delay);
    };
  }, [clearProbeTimer, probeBackend]);

  useEffect(() => {
    disposedRef.current = false;

    // Probe live Python/Raspberry Pi 5 backend immediately in background;
    // falls back to lazily-loaded standalone simulator if unreachable.
    void probeBackend();

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') return;
      // A throttled background tab can come back with a dead socket that never
      // reported a disconnect: treat it as lost and reconnect right away.
      // Reconnect it quietly: the banner shows only if the backend really cannot be reached.
      if (backendConnectedRef.current && socketRef.current && !socketRef.current.isConnected()) {
        socketRef.current.stop();
        socketRef.current = null;
        backendConnectedRef.current = false;
      }
      if (!backendConnectedRef.current) {
        probeAttemptRef.current = 0;
        clearProbeTimer();
        void probeBackend();
      }
    };
    // A window behind other apps, a frozen tab or a Wi-Fi blip never fires
    // visibilitychange: also re-check the link on focus / pageshow / online.
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);
    window.addEventListener('pageshow', handleVisibility);
    window.addEventListener('online', handleVisibility);

    return () => {
      disposedRef.current = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
      window.removeEventListener('online', handleVisibility);
      clearProbeTimer();
      clearOptimisticOverrides();
      simUnsubRef.current?.();
      simUnsubRef.current = null;
      simulatorRef.current?.stop();
      if (socketRef.current) {
        socketRef.current.stop();
        socketRef.current = null;
      }
      backendConnectedRef.current = false;
    };
  }, [clearOptimisticOverrides, clearProbeTimer, probeBackend]);

  // Safety net: while the link is lost and the page is in front, keep probing
  // every 3 s no matter what the backoff timers (throttled in background) did.
  useEffect(() => {
    if (!linkLost) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'hidden' && !backendConnectedRef.current) {
        void probeBackendRef.current();
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [linkLost]);

  const refreshIfSocketIdle = useCallback(async () => {
    if (!socketRef.current?.isConnected() && !disposedRef.current && backendConnectedRef.current) {
      try {
        const refreshed = await fetchStatus(STATUS_PROBE_TIMEOUT_MS);
        if (!disposedRef.current && backendConnectedRef.current) {
          applyBackendSnapshot(refreshed);
        }
      } catch {
        // Ignore transient refresh failure; socket reconnect handles failover
      }
    }
  }, [applyBackendSnapshot]);

  const runAction = useCallback(
    async <T,>(
      backendCall: () => Promise<T>,
      simFallback: (sim: StandaloneSentinelSimulator) => void,
      options?: {
        onOptimistic?: () => void;
        onSuccess?: (result: T) => void;
        onRevert?: () => void;
      }
    ): Promise<ActionResult> => {
      // The browser demo only exists for a page that never reached a real backend.
      // Once the robot has been seen, commands always go to it: a background tab
      // that comes back with a dead socket must not silently drive the simulator.
      if (!backendConnectedRef.current && !backendSeenRef.current) {
        const sim = await ensureSimulator();
        if (!disposedRef.current && !backendConnectedRef.current) {
          sim.start();
          simFallback(sim);
        }
        return { ok: true };
      }
      if (!backendConnectedRef.current) {
        // Socket dropped while hidden: start reconnecting now, but still send the
        // command over REST, which usually works straight away.
        probeAttemptRef.current = 0;
        void probeBackendRef.current();
      }

      options?.onOptimistic?.();

      const callWithRetry = async (): Promise<T> => {
        try {
          return await backendCall();
        } catch (first) {
          // The first request after a long background often hits a dead
          // keep-alive connection: retry once before reporting a failure.
          if (first instanceof ApiError && first.isNetworkError) {
            await new Promise((r) => window.setTimeout(r, 400));
            return await backendCall();
          }
          throw first;
        }
      };

      try {
        const result = await callWithRetry();
        if (!disposedRef.current && backendConnectedRef.current) {
          options?.onSuccess?.(result);
        }
        await refreshIfSocketIdle();
        return { ok: true };
      } catch (err) {
        if (err instanceof ApiError && err.isNetworkError) {
          // Never fall back to the demo: keep the real state, reconnect, report it.
          options?.onRevert?.();
          commitOptimisticNow();
          handleBackendLost();
          probeAttemptRef.current = 0;
          void probeBackendRef.current();
          return {
            ok: false,
            error: {
              status: 0,
              code: 'link_lost',
              message: '与树莓派的连接断开，正在重连，请稍后再试 / Lost the link to the robot, reconnecting - try again in a moment',
            },
          };
        }

        // Honest error handling: revert optimistic state immediately & return structured ActionResult!
        if (!disposedRef.current && backendConnectedRef.current) {
          options?.onRevert?.();
          commitOptimisticNow();
          // Skip redundant /api/status fetch on 401/403 (state didn't mutate & avoids 401 storms)
          const status = err instanceof ApiError ? err.status : 0;
          if (status !== 401 && status !== 403 && !socketRef.current?.isConnected()) {
            try {
              const truth = await fetchStatus(STATUS_PROBE_TIMEOUT_MS);
              if (!disposedRef.current && backendConnectedRef.current) {
                applyBackendSnapshot(truth);
              }
            } catch {
              // Ignore secondary refresh failure
            }
          }
        }

        if (err instanceof ApiError) {
          return {
            ok: false,
            error: {
              status: err.status,
              code: err.code,
              message: err.message,
              retryAfter: err.retryAfter,
            },
          };
        }

        return {
          ok: false,
          error: {
            status: 0,
            code: 'unknown_error',
            message: err instanceof Error ? err.message : 'Action failed',
          },
        };
      }
    },
    [
      applyBackendSnapshot,
      commitOptimisticNow,
      ensureSimulator,
      handleBackendLost,
      refreshIfSocketIdle,
    ]
  );

  const actions = useMemo<SentinelActions>(
    () => ({
      setMode: (mode: SystemMode) => {
        const token = nextToken();
        return runAction(
          () => sentinelApi.postMode(mode),
          (sim) => sim.setMode(mode),
          {
            onOptimistic: () => {
              optimisticRef.current.mode = {
                value: mode,
                token,
                settled: false,
                expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
              };
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              if (optimisticRef.current.mode?.token === token) {
                optimisticRef.current.mode = {
                  value: res.mode,
                  token,
                  settled: true,
                  expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                };
                commitOptimisticNow();
              }
            },
            onRevert: () => {
              if (optimisticRef.current.mode?.token === token) {
                delete optimisticRef.current.mode;
              }
            },
          }
        );
      },

      togglePatrol: (running: boolean) => {
        const token = nextToken();
        const effectiveRunning = running && latestDataRef.current.gimbal.torque_enabled;
        return runAction(
          () => sentinelApi.postPatrolToggle(running),
          (sim) => sim.togglePatrol(running),
          {
            onOptimistic: () => {
              optimisticRef.current.patrol = {
                value: effectiveRunning,
                token,
                settled: false,
                expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
              };
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              if (optimisticRef.current.patrol?.token === token) {
                optimisticRef.current.patrol = {
                  value: Boolean(res.patrol_running),
                  token,
                  settled: true,
                  expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                };
                commitOptimisticNow();
              }
            },
            onRevert: () => {
              if (optimisticRef.current.patrol?.token === token) {
                delete optimisticRef.current.patrol;
              }
            },
          }
        );
      },

      gotoPreset: (spotId: string) => {
        const token = nextToken();
        return runAction(
          () => sentinelApi.postGotoPreset(spotId),
          (sim) => sim.gotoPreset(spotId),
          {
            onOptimistic: () => {
              const expiresAt = Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS;
              optimisticRef.current.activeSpot = {
                value: spotId,
                token,
                settled: false,
                expiresAt,
              };
              optimisticRef.current.patrol = {
                value: false,
                token,
                settled: false,
                expiresAt,
              };
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              const settledUntil = Date.now() + OPTIMISTIC_SETTLED_GRACE_MS;
              if (optimisticRef.current.activeSpot?.token === token) {
                optimisticRef.current.activeSpot = {
                  value: res.active_spot_id ?? spotId,
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              if (optimisticRef.current.patrol?.token === token) {
                optimisticRef.current.patrol = {
                  value: false,
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              commitOptimisticNow();
            },
            onRevert: () => {
              if (optimisticRef.current.activeSpot?.token === token) {
                delete optimisticRef.current.activeSpot;
              }
              if (optimisticRef.current.patrol?.token === token) {
                delete optimisticRef.current.patrol;
              }
            },
          }
        );
      },

      savePresetPose: (spotId: string) =>
        runAction(
          () => sentinelApi.postSavePresetPose(spotId),
          (sim) => sim.savePresetPose(spotId)
        ),

      // Adding / removing spots only exists on the real backend (the browser demo keeps A/B/C).
      addSpot: (name: string, locationCoeff: number) =>
        runAction(
          () => sentinelApi.postAddPreset(name, locationCoeff),
          () => undefined
        ),

      deleteSpot: (spotId: string) =>
        runAction(
          () => sentinelApi.deletePreset(spotId),
          () => undefined
        ),

      updateZone: (spotId: string, zone: [number, number, number, number]) =>
        runAction(
          () => sentinelApi.postUpdateZone(spotId, zone),
          (sim) => sim.updateZone(spotId, zone)
        ),

      captureReference: (spotId?: string, opts?: CaptureReferenceOptions) =>
        runAction(
          () => sentinelApi.postCaptureReference(spotId, opts),
          (sim) => sim.captureReference(spotId, opts)
        ),

      moveGimbal: (yaw?: number, pitch?: number) => {
        const token = nextToken();
        const shouldPausePatrol = latestDataRef.current.patrol_running;
        return runAction(
          () => sentinelApi.postGimbalMove(yaw, pitch),
          (sim) => sim.moveGimbal(yaw, pitch),
          shouldPausePatrol
            ? {
                onOptimistic: () => {
                  optimisticRef.current.patrol = {
                    value: false,
                    token,
                    settled: false,
                    expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
                  };
                  commitOptimisticNow();
                },
                onSuccess: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    optimisticRef.current.patrol = {
                      value: false,
                      token,
                      settled: true,
                      expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                    };
                  }
                },
                onRevert: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    delete optimisticRef.current.patrol;
                  }
                },
              }
            : undefined
        );
      },

      jogGimbal: (deltaYaw: number, deltaPitch: number) => {
        const token = nextToken();
        const shouldPausePatrol = latestDataRef.current.patrol_running;
        return runAction(
          () => sentinelApi.postGimbalJog(deltaYaw, deltaPitch),
          (sim) => sim.jogGimbal(deltaYaw, deltaPitch),
          shouldPausePatrol
            ? {
                onOptimistic: () => {
                  optimisticRef.current.patrol = {
                    value: false,
                    token,
                    settled: false,
                    expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
                  };
                  commitOptimisticNow();
                },
                onSuccess: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    optimisticRef.current.patrol = {
                      value: false,
                      token,
                      settled: true,
                      expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                    };
                  }
                },
                onRevert: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    delete optimisticRef.current.patrol;
                  }
                },
              }
            : undefined
        );
      },

      centerGimbal: () => {
        const token = nextToken();
        const shouldPausePatrol = latestDataRef.current.patrol_running;
        return runAction(
          () => sentinelApi.postGimbalCenter(),
          (sim) => sim.centerGimbal(),
          shouldPausePatrol
            ? {
                onOptimistic: () => {
                  optimisticRef.current.patrol = {
                    value: false,
                    token,
                    settled: false,
                    expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
                  };
                  commitOptimisticNow();
                },
                onSuccess: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    optimisticRef.current.patrol = {
                      value: false,
                      token,
                      settled: true,
                      expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                    };
                  }
                },
                onRevert: () => {
                  if (optimisticRef.current.patrol?.token === token) {
                    delete optimisticRef.current.patrol;
                  }
                },
              }
            : undefined
        );
      },

      setTorque: (enabled: boolean) => {
        const token = nextToken();
        return runAction(
          () => sentinelApi.postGimbalTorque(enabled),
          (sim) => sim.setTorque(enabled),
          {
            onOptimistic: () => {
              const expiresAt = Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS;
              optimisticRef.current.torque = {
                value: enabled,
                token,
                settled: false,
                expiresAt,
              };
              if (!enabled) {
                optimisticRef.current.patrol = {
                  value: false,
                  token,
                  settled: false,
                  expiresAt,
                };
              }
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              const settledUntil = Date.now() + OPTIMISTIC_SETTLED_GRACE_MS;
              const confirmedTorque =
                typeof res.torque_enabled === 'boolean' ? res.torque_enabled : enabled;
              if (optimisticRef.current.torque?.token === token) {
                optimisticRef.current.torque = {
                  value: confirmedTorque,
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              if (optimisticRef.current.patrol?.token === token) {
                optimisticRef.current.patrol = {
                  value: false,
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              commitOptimisticNow();
            },
            onRevert: () => {
              if (optimisticRef.current.torque?.token === token) {
                delete optimisticRef.current.torque;
              }
              if (optimisticRef.current.patrol?.token === token) {
                delete optimisticRef.current.patrol;
              }
            },
          }
        );
      },

      calibrateGimbal: async (
        axis: 'both' | 'yaw' | 'pitch',
        confirm: string
      ): Promise<CalibrationActionResult> => {
        if (!backendConnectedRef.current) {
          const sim = await ensureSimulator();
          if (!disposedRef.current && !backendConnectedRef.current) {
            sim.start();
          }
          return sim.calibrateGimbal(axis, confirm);
        }
        try {
          return await sentinelApi.postGimbalCalibrate(axis, confirm);
        } catch (err) {
          if (err instanceof ApiError && err.isNetworkError) {
            enterStandaloneDemo();
            scheduleNextProbeRef.current();
            const sim = await ensureSimulator();
            if (!disposedRef.current && !backendConnectedRef.current) {
              sim.start();
            }
            return sim.calibrateGimbal(axis, confirm);
          }
          const message = err instanceof Error ? err.message : 'Calibration request failed.';
          return {
            ok: false,
            message,
            error:
              err instanceof ApiError
                ? {
                    status: err.status,
                    code: err.code,
                    message: err.message,
                    retryAfter: err.retryAfter,
                  }
                : { status: 0, code: 'calibration_rejected', message },
          };
        }
      },

      updatePid: (patch: Partial<PidConfig>) =>
        runAction(
          () => sentinelApi.postUpdatePid(patch),
          (sim) => sim.updatePid(patch)
        ),

      updateThresholds: (patch: Partial<ThresholdConfig>) =>
        runAction(
          () => sentinelApi.postUpdateThresholds(patch),
          (sim) => sim.updateThresholds(patch)
        ),

      reviewIncident: (id: string, action: ReviewAction) =>
        runAction(
          () => sentinelApi.postReviewIncident(id, action),
          (sim) => sim.reviewIncident(id, action)
        ),

      setSimScenario: (scenario: SimScenario) => {
        const token = nextToken();
        return runAction(
          () => sentinelApi.postSimScenario(scenario),
          (sim) => sim.setSimScenario(scenario),
          {
            onOptimistic: () => {
              optimisticRef.current.scenario = {
                value: scenario,
                token,
                settled: false,
                expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
              };
              commitOptimisticNow();
            },
            onSuccess: () => {
              if (optimisticRef.current.scenario?.token === token) {
                optimisticRef.current.scenario = {
                  value: scenario,
                  token,
                  settled: true,
                  expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                };
                commitOptimisticNow();
              }
            },
            onRevert: () => {
              if (optimisticRef.current.scenario?.token === token) {
                delete optimisticRef.current.scenario;
              }
            },
          }
        );
      },

      // ---- V3 Flammable Corridor Patrol Actions ----

      advanceRound: () => {
        const token = nextToken();
        const nextRound = (latestDataRef.current.patrol_round ?? 1) + 1;
        return runAction(
          () => sentinelApi.postAdvanceRound(),
          (sim) => sim.advanceRound(),
          {
            onOptimistic: () => {
              optimisticRef.current.patrolRound = {
                value: nextRound,
                token,
                settled: false,
                expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
              };
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              if (optimisticRef.current.patrolRound?.token === token) {
                optimisticRef.current.patrolRound = {
                  value: typeof res.patrol_round === 'number' ? res.patrol_round : nextRound,
                  token,
                  settled: true,
                  expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                };
                commitOptimisticNow();
              }
            },
            onRevert: () => {
              if (optimisticRef.current.patrolRound?.token === token) {
                delete optimisticRef.current.patrolRound;
              }
            },
          }
        );
      },

      reviewCleanupItem: (itemId: string, action: CleanupAction) => {
        const token = nextToken();
        return runAction(
          () => sentinelApi.postCleanupAction(itemId, action),
          (sim) => sim.reviewCleanupItem(itemId, action),
          {
            onOptimistic: () => {
              if (!optimisticRef.current.cleanupReview) {
                optimisticRef.current.cleanupReview = {};
              }
              optimisticRef.current.cleanupReview[itemId] = {
                value: action,
                token,
                settled: false,
                expiresAt: Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS,
              };
              commitOptimisticNow();
            },
            onSuccess: () => {
              const entry = optimisticRef.current.cleanupReview?.[itemId];
              if (entry && entry.token === token) {
                optimisticRef.current.cleanupReview![itemId] = {
                  value: action,
                  token,
                  settled: true,
                  expiresAt: Date.now() + OPTIMISTIC_SETTLED_GRACE_MS,
                };
                commitOptimisticNow();
              }
            },
            onRevert: () => {
              const entry = optimisticRef.current.cleanupReview?.[itemId];
              if (entry && entry.token === token) {
                delete optimisticRef.current.cleanupReview![itemId];
              }
            },
          }
        );
      },

      updateRecognitionConfig: (patch: RecognitionConfigPatch) => {
        const token = nextToken();
        const effectiveMode: RecognitionMode =
          patch.mode ?? latestDataRef.current.recognition_mode ?? 'auto';
        return runAction(
          () =>
            sentinelApi.postRecognitionConfig({
              mode: effectiveMode,
              repeat_threshold: patch.repeat_threshold,
            }),
          (sim) => sim.updateRecognitionConfig(patch),
          {
            onOptimistic: () => {
              const expiresAt = Date.now() + OPTIMISTIC_INFLIGHT_TTL_MS;
              if (patch.mode) {
                optimisticRef.current.recognitionMode = {
                  value: patch.mode,
                  token,
                  settled: false,
                  expiresAt,
                };
              }
              if (typeof patch.repeat_threshold === 'number') {
                optimisticRef.current.repeatThreshold = {
                  value: Math.round(patch.repeat_threshold),
                  token,
                  settled: false,
                  expiresAt,
                };
              }
              commitOptimisticNow();
            },
            onSuccess: (res) => {
              const settledUntil = Date.now() + OPTIMISTIC_SETTLED_GRACE_MS;
              if (optimisticRef.current.recognitionMode?.token === token) {
                optimisticRef.current.recognitionMode = {
                  value: res.recognition_mode ?? effectiveMode,
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              if (optimisticRef.current.repeatThreshold?.token === token) {
                optimisticRef.current.repeatThreshold = {
                  value:
                    typeof res.repeat_threshold === 'number'
                      ? res.repeat_threshold
                      : Math.round(patch.repeat_threshold ?? 2),
                  token,
                  settled: true,
                  expiresAt: settledUntil,
                };
              }
              commitOptimisticNow();
            },
            onRevert: () => {
              if (optimisticRef.current.recognitionMode?.token === token) {
                delete optimisticRef.current.recognitionMode;
              }
              if (optimisticRef.current.repeatThreshold?.token === token) {
                delete optimisticRef.current.repeatThreshold;
              }
            },
          }
        );
      },
    }),
    [commitOptimisticNow, ensureSimulator, enterStandaloneDemo, nextToken, runAction]
  );

  const streamUrl = data.connection === 'standalone_demo' ? null : getStreamUrl(overlay);

  return {
    data,
    overlay,
    setOverlay,
    streamUrl,
    actions,
    linkLost,
  };
}
