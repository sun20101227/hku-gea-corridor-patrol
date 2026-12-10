import type {
  CalibrationActionResult,
  CaptureReferenceOptions,
  CleanupAction,
  CleanupItem,
  DetectionBox,
  DetectionState,
  FlammableCategory,
  GimbalTelemetry,
  IncidentRecord,
  PatrolStateV3,
  PidConfig,
  PresetSpot,
  PriorityLevel,
  QualityMetrics,
  RecognitionConfigPatch,
  RecognitionMode,
  ReviewAction,
  SentinelState,
  SimScenario,
  SpotMatchInfo,
  SystemMode,
  ThresholdConfig,
  WeeklyHotspot,
} from '../types/sentinel';

const SERVO_MIN = 0;
const SERVO_MAX = 4095;
const SERVO_CENTER = 2048;
const FRAME_W = 640;
const FRAME_H = 480;
const TICK_MS = 100; // 10 Hz smooth physics & telemetry loop
const PATROL_DWELL_MS = 6000;
const PATROL_FIRST_HOP_MS = 800;

const FLAMMABLE_COEFF: Record<FlammableCategory, number> = {
  flammable: 2.0,
  non_flammable: 0.2,
  unknown: 1.0,
};

const DEFAULT_POLYGON: [number, number][] = [
  [0.18, 0.42],
  [0.82, 0.42],
  [0.88, 0.92],
  [0.12, 0.92],
];

const LEGACY_SPOT_MAP: Record<string, string> = {
  'F3-A': 'A',
  'F3-B': 'B',
  'F3-C': 'C',
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function ticksToYawDeg(ticks: number): number {
  return round1(((ticks - SERVO_CENTER) / 4096) * 360);
}

function ticksToPitchDeg(ticks: number): number {
  return round1(clamp(((ticks - SERVO_CENTER) / 4096) * 360, -90, 90));
}

function computeRoundCoeff(rounds: number): number {
  if (rounds <= 1) return 1.0;
  if (rounds === 2) return 1.5;
  return 2.0;
}

function computeHazardScore(
  category: FlammableCategory,
  occupancyPct: number,
  locationCoeff: number,
  rounds: number
): number {
  return round2(
    (FLAMMABLE_COEFF[category] * occupancyPct * locationCoeff * computeRoundCoeff(rounds)) / 10.0
  );
}

function todayWeekdayIndex(): number {
  const jsDay = new Date().getDay();
  return (jsDay + 6) % 7;
}

function canonicalScenario(
  scenario: SimScenario
):
  | 'clear'
  | 'metal_chair'
  | 'cardboard_boxes'
  | 'mixed_compare'
  | 'unknown_item'
  | 'occluded'
  | 'dim_light'
  | 'unknown_spot'
  | 'person'
  | 'hard_shadow' {
  if (scenario === 'box' || scenario === 'ebike') {
    return 'cardboard_boxes';
  }
  if (scenario === 'bicycle') {
    return 'metal_chair';
  }
  return scenario;
}

function createInitialPresets(): PresetSpot[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'A',
      name: 'Stairwell / 楼梯口',
      floor: '3F',
      yaw: 1500,
      pitch: 2100,
      zone: [0.18, 0.42, 0.82, 0.92],
      polygon: DEFAULT_POLYGON.map((pt) => [...pt] as [number, number]),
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
      polygon: DEFAULT_POLYGON.map((pt) => [...pt] as [number, number]),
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
      polygon: DEFAULT_POLYGON.map((pt) => [...pt] as [number, number]),
      has_reference: true,
      last_state: 'CLEAR',
      last_checked: nowIso,
      occupancy_ratio: 0.003,
      location_coeff: 1.0,
      aruco_id: 2,
      redump_count: 0,
      repeat_dumping: false,
    },
  ];
}

function createInitialWeeklyHotspots(): WeeklyHotspot[] {
  return [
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
  ];
}

function createInitialCleanupQueue(): CleanupItem[] {
  const now = Date.now();
  return [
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
  ];
}

function createInitialIncidents(): IncidentRecord[] {
  const now = Date.now();
  return [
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
  ];
}

type StateListener = (state: SentinelState) => void;

/**
 * Standalone browser-side Flammable Corridor Patrol V3 simulator (`monster maker`).
 * Boots instantaneously at 0ms when no Python backend is reachable, faithfully
 * modeling Guide 6 spots (A/B/C), ORB/ArUco spot recognition, 2-class flammable
 * vs non-flammable scoring (`2*13*3*1.0/10=7.8 -> 11.7 -> 15.6` vs `0.78 -> 1.56`),
 * uncovered-diff `unknown` (`认不出`), cross-round persistence, sound alerts
 * (`rounds >= 2 && score > 6`), repeat-dumping priority scheduling, and optional
 * dual STS3215 gimbal add-on kinematics.
 */
export class StandaloneSentinelSimulator {
  private listeners = new Set<StateListener>();
  private timer: number | null = null;
  private lastTickTime = Date.now();
  private startedAt = Date.now();

  // Mode & patrol state
  private mode: SystemMode = 'patrol';
  private patrolRunning = false;
  private activeSpotId = 'A';
  private nextPatrolHopAt = 0;

  // V3 Flammable Patrol & Spot Recognition state
  private v3State: PatrolStateV3 = 'CLEAR';
  private patrolRound = 1;
  private repeatThreshold = 2; // Demo default 2 (deploy: 3)
  private recognitionMode: RecognitionMode = 'auto';
  private spotMatch: SpotMatchInfo = {
    method: 'aruco',
    match_count: 4,
    runner_up_count: 0,
    recognized_spot_id: 'A',
    stable: true,
  };
  private patrolSchedule: string[] = ['A', 'B', 'C'];
  private scheduleCursor = 0;
  private nextSpotId = 'B';
  private soundAlertActive = false;
  private cleanupQueue: CleanupItem[] = createInitialCleanupQueue();
  private itemCounter = 300;
  private spotWasOccupied: Record<string, boolean> = { A: false, B: true, C: true };
  private spotClearedAfterOccupied: Record<string, boolean> = { A: false, B: false, C: false };

  // Virtual dual-axis STS3215 servo kinematics & ESP32 bus health
  private currentYaw = 1500;
  private currentPitch = 2100;
  private targetYaw = 1500;
  private targetPitch = 2100;
  private torqueEnabled = true;
  private moving = false;
  private manualSlewActive = false;
  private readonly busPort = 'SIM-BUS';
  private readonly detectedIds: number[] = [1, 2];
  private readonly hostPlatform = 'Raspberry Pi 5 · Simulated';
  private yawVoltageV = 11.9;
  private pitchVoltageV = 11.9;
  private yawTempC = 34.4;
  private pitchTempC = 35.6;
  private yawLoadPct = 3.4;
  private pitchLoadPct = 7.2;

  // Workshop PID controller internal state
  private pid: PidConfig = {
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
  private integralX = 0;
  private integralY = 0;
  private prevErrorX = 0;
  private prevErrorY = 0;
  private readonly integralLimit = 100;
  private readonly pidSmoothing = 0.35;
  private trackAnchorYaw = 1500 - 170;
  private trackAnchorPitch = 2100 - 75;

  // Vision & thresholds state
  private thresholds: ThresholdConfig = {
    check_interval_sec: 1.0,
    ebike_conf: 0.4,
    min_brightness: 35.0,
    min_sharpness: 25.0,
    enable_align: true,
  };
  private simScenario: SimScenario = 'clear';
  private absorbedScenario: SimScenario | null = null;
  private state: DetectionState = 'CLEAR';
  private priority: PriorityLevel = 'NONE';
  private primaryLabel = 'CORRIDOR CLEAR';
  private occupancyRatio = 0.004;
  private streak = 0;
  private localAlertActive = false;
  private lastCheckTime = 0;
  private activeIncidentId: string | null = null;
  private incidentCounter = 200;

  // Telemetry & records
  private fps = 29.8;
  private latencyMs = 18.4;
  private quality: QualityMetrics = {
    ok: true,
    brightness: 142.4,
    sharpness: 184.2,
    alignment_ok: true,
    alignment_score: 0.97,
    reason: null,
  };
  private detections: DetectionBox[] = [];
  private presets: PresetSpot[] = createInitialPresets();
  private incidents: IncidentRecord[] = createInitialIncidents();
  private weeklyHotspots: WeeklyHotspot[] = createInitialWeeklyHotspots();
  private negativeBankCount = 14;

  constructor() {
    this.recomputeScheduleAndNextSpot();
    this.recomputeCleanupRanking();
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.lastTickTime = Date.now();
    this.lastCheckTime = Date.now();
    this.timer = window.setInterval(() => {
      this.step();
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): SentinelState {
    const yawInt = Math.round(clamp(this.currentYaw, SERVO_MIN, SERVO_MAX));
    const pitchInt = Math.round(clamp(this.currentPitch, SERVO_MIN, SERVO_MAX));
    const gimbal: GimbalTelemetry = {
      yaw: yawInt,
      pitch: pitchInt,
      yaw_deg: ticksToYawDeg(yawInt),
      pitch_deg: ticksToPitchDeg(pitchInt),
      connected: true,
      simulated: true,
      torque_enabled: this.torqueEnabled,
      moving: this.moving,
      last_error: null,
      port: this.busPort,
      detected_ids: [...this.detectedIds],
      yaw_voltage_v: round1(this.yawVoltageV),
      pitch_voltage_v: round1(this.pitchVoltageV),
      yaw_temp_c: Math.round(this.yawTempC),
      pitch_temp_c: Math.round(this.pitchTempC),
      yaw_load_pct: round1(this.yawLoadPct),
      pitch_load_pct: round1(this.pitchLoadPct),
      host_platform: this.hostPlatform,
    };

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
      mode: this.mode,
      patrol_running: this.patrolRunning,
      active_spot_id: this.activeSpotId,
      state: this.state,
      priority: this.priority,
      primary_label: this.primaryLabel,
      occupancy_ratio: round3(this.occupancyRatio),
      streak: this.streak,
      fps: round1(this.fps),
      latency_ms: round1(this.latencyMs),
      local_alert_active: this.localAlertActive,
      sim_scenario: this.simScenario,
      gimbal,
      quality: { ...this.quality },
      detections: this.detections.map((d) => ({
        ...d,
        bbox: [...d.bbox] as [number, number, number, number],
      })),
      presets: this.presets.map((p) => ({
        ...p,
        zone: [...p.zone] as [number, number, number, number],
        polygon: p.polygon ? p.polygon.map((pt) => [...pt] as [number, number]) : undefined,
      })),
      incidents: this.incidents.map((inc) => ({ ...inc })),
      weekly_hotspots: this.weeklyHotspots.map((w) => ({
        ...w,
        daily_counts: [...w.daily_counts],
      })),
      pid: { ...this.pid },
      thresholds: { ...this.thresholds },
      negative_bank_count: this.negativeBankCount,
      updated_at: new Date().toISOString(),
      // V3 Flammable Patrol fields
      v3_state: this.v3State,
      patrol_round: this.patrolRound,
      next_spot_id: this.nextSpotId,
      patrol_schedule: [...this.patrolSchedule],
      repeat_threshold: this.repeatThreshold,
      recognition_mode: this.recognitionMode,
      spot_match: { ...this.spotMatch },
      sound_alert_active: this.soundAlertActive,
      cleanup_queue: this.cleanupQueue.map((item) => ({
        ...item,
        flags: [...item.flags],
      })),
    };
  }

  // ---- Control Actions ----

  setMode(mode: SystemMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    if (mode !== 'patrol') {
      this.patrolRunning = false;
    }
    this.resetPidState();
    if (mode === 'track') {
      const active = this.getActivePreset();
      this.trackAnchorYaw = clamp(active.yaw - 190, SERVO_MIN + 200, SERVO_MAX - 200);
      this.trackAnchorPitch = clamp(active.pitch - 70, SERVO_MIN + 200, SERVO_MAX - 200);
    } else if (mode === 'patrol') {
      const active = this.getActivePreset();
      this.targetYaw = active.yaw;
      this.targetPitch = active.pitch;
    }
    this.emit();
  }

  togglePatrol(running: boolean): void {
    const nextRunning = running && this.torqueEnabled;
    this.patrolRunning = nextRunning;
    if (nextRunning) {
      this.mode = 'patrol';
      this.manualSlewActive = false;
      this.resetPidState();
      this.nextPatrolHopAt = Date.now() + PATROL_FIRST_HOP_MS;
    }
    this.emit();
  }

  gotoPreset(spotId: string): void {
    const normalizedId = LEGACY_SPOT_MAP[spotId] ?? spotId;
    const preset = this.presets.find((p) => p.id === normalizedId);
    if (!preset) {
      return;
    }
    // Smart Manual Takeover: inspecting a spot pauses auto-patrol cleanly
    this.patrolRunning = false;
    this.manualSlewActive = true;
    this.activeSpotId = preset.id;
    this.targetYaw = preset.yaw;
    this.targetPitch = preset.pitch;
    this.moving =
      Math.abs(this.targetYaw - this.currentYaw) > 2 ||
      Math.abs(this.targetPitch - this.currentPitch) > 2;
    this.streak = 0;
    this.activeIncidentId = null;
    this.absorbedScenario = null;
    if (this.simScenario === 'unknown_spot') {
      this.simScenario = 'clear';
    }
    if (this.mode === 'track') {
      this.trackAnchorYaw = clamp(preset.yaw - 180, SERVO_MIN + 200, SERVO_MAX - 200);
      this.trackAnchorPitch = clamp(preset.pitch - 65, SERVO_MIN + 200, SERVO_MAX - 200);
    }
    this.recomputeScheduleAndNextSpot();
    const now = Date.now();
    this.updateDynamicDetections(now);
    this.runInspection(now, false);
    this.lastCheckTime = now;
    this.emit();
  }

  savePresetPose(spotId: string): void {
    const normalizedId = LEGACY_SPOT_MAP[spotId] ?? spotId;
    const preset = this.presets.find((p) => p.id === normalizedId);
    if (!preset) {
      return;
    }
    preset.yaw = Math.round(clamp(this.currentYaw, SERVO_MIN, SERVO_MAX));
    preset.pitch = Math.round(clamp(this.currentPitch, SERVO_MIN, SERVO_MAX));
    this.emit();
  }

  updateZone(spotId: string, zone: [number, number, number, number]): void {
    const normalizedId = LEGACY_SPOT_MAP[spotId] ?? spotId;
    const preset = this.presets.find((p) => p.id === normalizedId);
    if (!preset) {
      return;
    }
    const x1 = clamp(zone[0], 0.02, 0.92);
    const y1 = clamp(zone[1], 0.02, 0.92);
    const x2 = clamp(zone[2], x1 + 0.05, 0.98);
    const y2 = clamp(zone[3], y1 + 0.05, 0.98);
    preset.zone = [round3(x1), round3(y1), round3(x2), round3(y2)];
    preset.polygon = [
      [round3(x1), round3(y1)],
      [round3(x2), round3(y1)],
      [round3(x2), round3(y2)],
      [round3(x1), round3(y2)],
    ];
    this.emit();
  }

  captureReference(spotId?: string, _opts?: CaptureReferenceOptions): void {
    const targetId = LEGACY_SPOT_MAP[spotId ?? ''] ?? spotId ?? this.activeSpotId;
    const preset = this.presets.find((p) => p.id === targetId);
    if (!preset) {
      return;
    }
    preset.has_reference = true;
    preset.last_checked = new Date().toISOString();

    if (targetId === this.activeSpotId) {
      preset.yaw = Math.round(clamp(this.currentYaw, SERVO_MIN, SERVO_MAX));
      preset.pitch = Math.round(clamp(this.currentPitch, SERVO_MIN, SERVO_MAX));

      const canon = canonicalScenario(this.simScenario);
      if (
        canon === 'cardboard_boxes' ||
        canon === 'metal_chair' ||
        canon === 'mixed_compare' ||
        canon === 'unknown_item'
      ) {
        this.absorbedScenario = this.simScenario;
      } else {
        this.absorbedScenario = null;
      }

      if (canon !== 'occluded' && canon !== 'dim_light' && canon !== 'unknown_spot') {
        this.streak = 0;
        this.activeIncidentId = null;
        this.state = 'CLEAR';
        this.v3State = 'CLEAR';
        this.priority = 'NONE';
        this.primaryLabel = 'BASELINE CAPTURED · CLEAR';
        this.occupancyRatio = 0.003;
        this.localAlertActive = false;
        preset.last_state = 'CLEAR';
        preset.occupancy_ratio = 0.003;
      }
      this.lastCheckTime = Date.now();
    }
    this.emit();
  }

  moveGimbal(yaw?: number, pitch?: number): void {
    if (this.patrolRunning) {
      this.patrolRunning = false;
    }
    this.manualSlewActive = true;
    if (this.mode === 'track') {
      this.mode = 'manual';
      this.resetPidState();
    }
    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      this.targetYaw = clamp(Math.round(yaw), SERVO_MIN, SERVO_MAX);
    }
    if (typeof pitch === 'number' && Number.isFinite(pitch)) {
      this.targetPitch = clamp(Math.round(pitch), SERVO_MIN, SERVO_MAX);
    }
    this.moving =
      Math.abs(this.targetYaw - this.currentYaw) > 2 ||
      Math.abs(this.targetPitch - this.currentPitch) > 2;
    this.emit();
  }

  jogGimbal(deltaYaw: number, deltaPitch: number): void {
    const nextYaw = clamp(Math.round(this.targetYaw + deltaYaw), SERVO_MIN, SERVO_MAX);
    const nextPitch = clamp(Math.round(this.targetPitch + deltaPitch), SERVO_MIN, SERVO_MAX);
    this.moveGimbal(nextYaw, nextPitch);
  }

  centerGimbal(): void {
    this.moveGimbal(SERVO_CENTER, SERVO_CENTER);
  }

  setTorque(enabled: boolean): void {
    this.torqueEnabled = enabled;
    if (!enabled) {
      this.patrolRunning = false;
      this.targetYaw = this.currentYaw;
      this.targetPitch = this.currentPitch;
      this.moving = false;
      this.yawLoadPct = 0;
      this.pitchLoadPct = 0;
    } else {
      const pitchGravityBias = Math.abs(this.currentPitch - SERVO_CENTER) / 1024;
      this.yawLoadPct = 3.4;
      this.pitchLoadPct = round1(6.8 + pitchGravityBias * 5.0);
    }
    this.emit();
  }

  calibrateGimbal(
    axis: 'both' | 'yaw' | 'pitch',
    confirm: string
  ): CalibrationActionResult {
    if (confirm !== 'YES') {
      const message =
        'Calibration cancelled: exact confirmation "YES" is required. No STS3215 EEPROM registers modified.';
      return {
        ok: false,
        message,
        error: { status: 400, code: 'calibration_rejected', message },
      };
    }

    const beforeYaw = Math.round(this.currentYaw);
    const beforePitch = Math.round(this.currentPitch);

    if (axis === 'both' || axis === 'yaw') {
      this.currentYaw = SERVO_CENTER;
      this.targetYaw = SERVO_CENTER;
    }
    if (axis === 'both' || axis === 'pitch') {
      this.currentPitch = SERVO_CENTER;
      this.targetPitch = SERVO_CENTER;
    }

    this.moving = false;
    this.resetPidState();
    this.emit();

    const axisLabel =
      axis === 'both'
        ? `Servo 1 Yaw (${beforeYaw} → 2048) & Servo 2 Pitch (${beforePitch} → 2048)`
        : axis === 'yaw'
          ? `Servo 1 Yaw (${beforeYaw} → 2048)`
          : `Servo 2 Pitch (${beforePitch} → 2048)`;

    return {
      ok: true,
      yaw: Math.round(this.currentYaw),
      pitch: Math.round(this.currentPitch),
      yaw_offset: axis === 'both' || axis === 'yaw' ? beforeYaw - SERVO_CENTER : 0,
      pitch_offset: axis === 'both' || axis === 'pitch' ? beforePitch - SERVO_CENTER : 0,
      message: `Midpoint EEPROM calibration verified (ADDR_TORQUE=40 → 128): ${axisLabel} [Simulated].`,
    };
  }

  updatePid(patch: Partial<PidConfig>): void {
    const prevReverseX = this.pid.reverse_x;
    const prevReverseY = this.pid.reverse_y;
    this.pid = {
      ...this.pid,
      ...patch,
    };
    if (this.pid.reverse_x !== prevReverseX || this.pid.reverse_y !== prevReverseY) {
      this.resetPidState();
    }
    this.emit();
  }

  updateThresholds(patch: Partial<ThresholdConfig>): void {
    this.thresholds = {
      ...this.thresholds,
      ...patch,
      check_interval_sec: clamp(
        patch.check_interval_sec ?? this.thresholds.check_interval_sec,
        0.25,
        10.0
      ),
    };
    this.runInspection(Date.now(), false);
    this.emit();
  }

  reviewIncident(id: string, action: ReviewAction): void {
    const incident = this.incidents.find((item) => item.id === id);
    if (!incident) {
      return;
    }
    const prevStatus = incident.review_status;
    incident.review_status = action;

    if (action === 'false_positive' && prevStatus !== 'false_positive') {
      this.negativeBankCount += 1;
    } else if (action === 'facility_updated') {
      this.captureReference(incident.spot_id);
      return;
    } else if (action === 'confirmed_cleared' && incident.id === this.activeIncidentId) {
      this.localAlertActive = false;
    }

    this.emit();
  }

  setSimScenario(scenario: SimScenario): void {
    // Smart Manual Takeover: injecting a scenario pauses auto-patrol so Guide 6 demos never drift away
    this.patrolRunning = false;
    this.simScenario = scenario;
    this.absorbedScenario = null;
    this.streak = 0;
    this.activeIncidentId = null;

    if (this.mode === 'track') {
      const active = this.getActivePreset();
      this.trackAnchorYaw = clamp(active.yaw - 185, SERVO_MIN + 200, SERVO_MAX - 200);
      this.trackAnchorPitch = clamp(active.pitch - 70, SERVO_MIN + 200, SERVO_MAX - 200);
    }

    const now = Date.now();
    this.updateDynamicDetections(now);
    this.runInspection(now, true);
    this.lastCheckTime = now;
    this.emit();
  }

  // ---- V3 Flammable Patrol Control Actions ----

  advanceRound(): void {
    this.patrolRound += 1;
    const now = Date.now();
    const preset = this.getActivePreset();
    const canon = canonicalScenario(this.simScenario);

    if (
      this.absorbedScenario === null &&
      (canon === 'cardboard_boxes' ||
        canon === 'metal_chair' ||
        canon === 'mixed_compare' ||
        canon === 'unknown_item')
    ) {
      const activeItems = this.cleanupQueue.filter(
        (item) =>
          item.spot_id === preset.id &&
          (item.review_status === 'pending' || item.review_status === 'confirm_correct')
      );

      if (activeItems.length > 0) {
        for (const item of activeItems) {
          item.rounds_present += 1;
          item.round_coeff = computeRoundCoeff(item.rounds_present);
          item.hazard_score = computeHazardScore(
            item.category,
            item.occupancy_pct,
            item.location_coeff,
            item.rounds_present
          );
          const obstructionMinPct = item.location_coeff >= 3.0 ? 15.0 : 30.0;
          const isObstruction =
            item.rounds_present >= 2 && item.occupancy_pct >= obstructionMinPct;
          item.sound_alert =
            (item.rounds_present >= 2 && item.hazard_score > 6.0) || isObstruction;
          if (isObstruction && !item.flags.includes('exit_obstruction')) {
            item.flags.push('exit_obstruction');
          }
          if (preset.repeat_dumping && !item.flags.includes('repeat_dumping')) {
            item.flags.push('repeat_dumping');
          }
        }
        this.streak = Math.max(
          this.streak + 1,
          ...activeItems.map((item) => item.rounds_present)
        );
      } else {
        this.syncActiveSpotCleanupItems(preset, canon, now, true);
      }

      this.recomputeCleanupRanking();
      this.updateDynamicDetections(now);
      this.runInspection(now, false);
    } else {
      this.recomputeScheduleAndNextSpot();
      this.runInspection(now, false);
    }

    this.lastCheckTime = now;
    this.emit();
  }

  reviewCleanupItem(itemId: string, action: CleanupAction): void {
    const item = this.cleanupQueue.find((entry) => entry.id === itemId);
    if (!item) {
      return;
    }

    const prevStatus = item.review_status;
    item.review_status = action;

    if (action === 'mark_wrong') {
      if (prevStatus !== 'mark_wrong') {
        this.negativeBankCount += 1;
      }
      item.sound_alert = false;
    } else if (action === 'new_facility') {
      item.sound_alert = false;
      this.captureReference(item.spot_id);
      this.recomputeCleanupRanking();
      this.emit();
      return;
    } else if (action === 'mark_cleared') {
      item.sound_alert = false;
      const remainingOnSpot = this.cleanupQueue.some(
        (entry) =>
          entry.spot_id === item.spot_id &&
          entry.id !== item.id &&
          (entry.review_status === 'pending' || entry.review_status === 'confirm_correct')
      );
      if (!remainingOnSpot) {
        if (this.spotWasOccupied[item.spot_id]) {
          this.spotClearedAfterOccupied[item.spot_id] = true;
        }
        this.spotWasOccupied[item.spot_id] = false;
        const spot = this.presets.find((p) => p.id === item.spot_id);
        if (spot) {
          spot.last_state = 'CLEAR';
          spot.occupancy_ratio = 0.004;
        }
        if (item.spot_id === this.activeSpotId) {
          this.simScenario = 'clear';
          this.absorbedScenario = null;
          this.streak = 0;
          this.state = 'CLEAR';
          this.v3State = 'CLEAR';
          this.priority = 'NONE';
          this.primaryLabel = 'CORRIDOR CLEAR';
          this.occupancyRatio = 0.004;
          this.localAlertActive = false;
          this.detections = [];
        }
      }
    }

    this.recomputeCleanupRanking();
    this.emit();
  }

  updateRecognitionConfig(patch: RecognitionConfigPatch): void {
    if (patch.mode) {
      this.recognitionMode = patch.mode;
    }
    if (typeof patch.repeat_threshold === 'number' && Number.isFinite(patch.repeat_threshold)) {
      this.repeatThreshold = clamp(Math.round(patch.repeat_threshold), 1, 10);
      for (const preset of this.presets) {
        preset.repeat_dumping = (preset.redump_count ?? 0) >= this.repeatThreshold;
      }
      for (const item of this.cleanupQueue) {
        const spot = this.presets.find((p) => p.id === item.spot_id);
        const isRepeat = Boolean(spot?.repeat_dumping);
        const hasFlag = item.flags.includes('repeat_dumping');
        if (isRepeat && !hasFlag) {
          item.flags.push('repeat_dumping');
        } else if (!isRepeat && hasFlag) {
          item.flags = item.flags.filter((f) => f !== 'repeat_dumping');
        }
      }
      this.recomputeScheduleAndNextSpot();
    }

    const now = Date.now();
    this.runInspection(now, false);
    this.emit();
  }

  // ---- Internal Simulation Loop ----

  private step(): void {
    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }

    const now = Date.now();
    const dt = clamp((now - this.lastTickTime) / 1000, 0.02, 0.25);
    this.lastTickTime = now;

    const wasMoving = this.moving;
    const prevYaw = this.currentYaw;
    const prevPitch = this.currentPitch;
    let didEvent = false;

    // 1. Auto-patrol waypoint scheduler (honors repeat_dumping priority schedule)
    if (this.mode === 'patrol' && this.patrolRunning && now >= this.nextPatrolHopAt) {
      this.advancePatrolPreset(now);
      didEvent = true;
    }

    // 2. Live detections (including animated pedestrian / PID projection)
    this.updateDynamicDetections(now);

    // 3. Official Workshop PID tracker when mode === 'track'
    if (this.mode === 'track' && this.torqueEnabled) {
      this.stepPidTracker(dt);
    }

    // 4. Smooth dual-axis STS3215 servo kinematics & bus health telemetry
    this.stepServoMotion(dt, now);
    if (this.currentYaw !== prevYaw || this.currentPitch !== prevPitch) {
      didEvent = true;
    }

    // 5. Periodic CV baseline-diff + quality inspection
    const checkIntervalMs = clamp(this.thresholds.check_interval_sec, 0.25, 10) * 1000;
    if (now - this.lastCheckTime >= checkIntervalMs) {
      this.runInspection(now, false);
      this.lastCheckTime = now;
      didEvent = true;
    }

    const canon = canonicalScenario(this.simScenario);
    if (!didEvent && !wasMoving && !this.moving && this.mode !== 'track' && canon !== 'person') {
      return;
    }

    // 6. Subtle live FPS & latency telemetry micro-variation
    const elapsedSec = (now - this.startedAt) / 1000;
    this.fps = 29.6 + Math.sin(elapsedSec * 1.7) * 0.4;
    this.latencyMs =
      canon === 'cardboard_boxes' || canon === 'metal_chair' || canon === 'mixed_compare'
        ? 22.8 + Math.cos(elapsedSec * 2.1) * 1.6
        : 16.4 + Math.sin(elapsedSec * 1.9) * 1.2;

    this.emit();
  }

  private advancePatrolPreset(now: number): void {
    this.manualSlewActive = false;
    this.recomputeScheduleAndNextSpot(false);
    const nextCursor = (this.scheduleCursor + 1) % this.patrolSchedule.length;
    const nextId = this.patrolSchedule[nextCursor] ?? this.nextSpotId;
    const nextPreset = this.presets.find((p) => p.id === nextId) ?? this.presets[0];
    if (!nextPreset) {
      return;
    }
    this.scheduleCursor = nextCursor;
    this.activeSpotId = nextPreset.id;
    this.targetYaw = nextPreset.yaw;
    this.targetPitch = nextPreset.pitch;
    this.streak = 0;
    this.activeIncidentId = null;
    this.absorbedScenario = null;
    this.nextSpotId =
      this.patrolSchedule[(this.scheduleCursor + 1) % this.patrolSchedule.length] ??
      this.patrolSchedule[0] ??
      'A';
    const dwellMs = nextPreset.repeat_dumping ? PATROL_DWELL_MS * 2.0 : PATROL_DWELL_MS;
    this.nextPatrolHopAt = now + dwellMs;
  }

  private stepServoMotion(dt: number, now: number): void {
    // Manual clicks/drags & preset jumps settle briskly (~260–400ms) so live compass
    // glide and convergence latches never wait on sluggish patrol slew rates.
    const isManualSlew = this.manualSlewActive || this.mode === 'manual';
    const maxRate = isManualSlew ? 8400 : this.mode === 'track' ? 2800 : 1850;
    const gain = isManualSlew ? 14.5 : this.mode === 'track' ? 9.5 : 7.5;
    const snapThreshold = isManualSlew ? 4.0 : 1.2;
    const maxStep = maxRate * dt;
    const factor = 1 - Math.exp(-gain * dt);

    const prevYaw = this.currentYaw;
    const prevPitch = this.currentPitch;
    const dy = this.targetYaw - this.currentYaw;
    const dp = this.targetPitch - this.currentPitch;

    if (Math.abs(dy) <= snapThreshold) {
      this.currentYaw = this.targetYaw;
    } else {
      const eased = dy * factor;
      const stepY =
        Math.abs(eased) > maxStep
          ? Math.sign(dy) * maxStep
          : Math.abs(eased) < 1.5
            ? Math.sign(dy) * Math.min(Math.abs(dy), 2.0)
            : eased;
      this.currentYaw = clamp(this.currentYaw + stepY, SERVO_MIN, SERVO_MAX);
    }

    if (Math.abs(dp) <= snapThreshold) {
      this.currentPitch = this.targetPitch;
    } else {
      const eased = dp * factor;
      const stepP =
        Math.abs(eased) > maxStep
          ? Math.sign(dp) * maxStep
          : Math.abs(eased) < 1.5
            ? Math.sign(dp) * Math.min(Math.abs(dp), 2.0)
            : eased;
      this.currentPitch = clamp(this.currentPitch + stepP, SERVO_MIN, SERVO_MAX);
    }

    this.moving =
      Math.abs(this.targetYaw - this.currentYaw) > 2 ||
      Math.abs(this.targetPitch - this.currentPitch) > 2;
    if (!this.moving) {
      this.manualSlewActive = false;
    }

    const elapsedSec = (now - this.startedAt) / 1000;
    const yawVel = Math.abs(this.currentYaw - prevYaw) / Math.max(dt, 0.02);
    const pitchVel = Math.abs(this.currentPitch - prevPitch) / Math.max(dt, 0.02);
    const loadRateRef = 1850;

    if (!this.torqueEnabled) {
      this.yawLoadPct = this.yawLoadPct * 0.65;
      this.pitchLoadPct = this.pitchLoadPct * 0.65;
      if (this.yawLoadPct < 0.2) this.yawLoadPct = 0;
      if (this.pitchLoadPct < 0.2) this.pitchLoadPct = 0;
      this.yawVoltageV = clamp(12.0 + Math.sin(elapsedSec * 0.5) * 0.04, 11.9, 12.1);
      this.pitchVoltageV = clamp(12.0 + Math.cos(elapsedSec * 0.45) * 0.04, 11.9, 12.1);
      this.yawTempC += (33.4 - this.yawTempC) * Math.min(1, dt * 0.15);
      this.pitchTempC += (34.2 - this.pitchTempC) * Math.min(1, dt * 0.15);
      return;
    }

    const pitchGravityBias = Math.abs(this.currentPitch - SERVO_CENTER) / 1024;
    const targetYawLoad = clamp(
      3.2 + Math.min(1.4, yawVel / loadRateRef) * 34.0 + Math.sin(elapsedSec * 2.3) * 0.4,
      0,
      95
    );
    const targetPitchLoad = clamp(
      6.8 +
        pitchGravityBias * 5.2 +
        Math.min(1.4, pitchVel / loadRateRef) * 38.0 +
        Math.cos(elapsedSec * 1.9) * 0.5,
      0,
      95
    );
    this.yawLoadPct += (targetYawLoad - this.yawLoadPct) * Math.min(1, dt * 6.0);
    this.pitchLoadPct += (targetPitchLoad - this.pitchLoadPct) * Math.min(1, dt * 6.0);

    const loadFactor = (this.yawLoadPct + this.pitchLoadPct) / 200;
    const sag = loadFactor * 0.35;
    this.yawVoltageV = clamp(11.95 - sag + Math.sin(elapsedSec * 0.8) * 0.04, 11.4, 12.1);
    this.pitchVoltageV = clamp(11.93 - sag + Math.cos(elapsedSec * 0.7) * 0.04, 11.4, 12.1);

    const targetYawTemp = 34.4 + (this.yawLoadPct / 100) * 3.8;
    const targetPitchTemp = 35.5 + (this.pitchLoadPct / 100) * 4.2;
    this.yawTempC += (targetYawTemp - this.yawTempC) * Math.min(1, dt * 0.2);
    this.pitchTempC += (targetPitchTemp - this.pitchTempC) * Math.min(1, dt * 0.2);
  }

  private stepPidTracker(dt: number): void {
    const target =
      this.detections.find((d) => d.category === 'flammable') ??
      this.detections.find((d) => d.category === 'person') ??
      this.detections.find((d) => d.category === 'non_flammable') ??
      this.detections[0];

    if (!target) {
      this.resetPidState();
      return;
    }

    const cx = ((target.bbox[0] + target.bbox[2]) / 2) * FRAME_W;
    const cy = ((target.bbox[1] + target.bbox[3]) / 2) * FRAME_H;
    const errorX = cx - FRAME_W / 2;
    const errorY = cy - FRAME_H / 2;

    let outX = 0;
    if (Math.abs(errorX) > this.pid.deadzone) {
      const pX = this.pid.kp_x * errorX;
      this.integralX = clamp(this.integralX + errorX * dt, -this.integralLimit, this.integralLimit);
      const iX = this.pid.ki_x * this.integralX;
      const dX = this.pid.kd_x * ((errorX - this.prevErrorX) / Math.max(dt, 0.02));
      outX = clamp(pX + iX + dX, -this.pid.max_output, this.pid.max_output);
    } else {
      this.integralX = 0;
    }

    let outY = 0;
    if (Math.abs(errorY) > this.pid.deadzone) {
      const pY = this.pid.kp_y * errorY;
      this.integralY = clamp(this.integralY + errorY * dt, -this.integralLimit, this.integralLimit);
      const iY = this.pid.ki_y * this.integralY;
      const dY = this.pid.kd_y * ((errorY - this.prevErrorY) / Math.max(dt, 0.02));
      outY = clamp(pY + iY + dY, -this.pid.max_output, this.pid.max_output);
    } else {
      this.integralY = 0;
    }

    this.prevErrorX = errorX;
    this.prevErrorY = errorY;

    if (this.pid.reverse_x) {
      outX = -outX;
    }
    if (this.pid.reverse_y) {
      outY = -outY;
    }

    if (Math.abs(outX) >= 0.5) {
      const rawYaw = clamp(this.currentYaw + outX, SERVO_MIN, SERVO_MAX);
      this.targetYaw = Math.round(
        this.currentYaw * (1 - this.pidSmoothing) + rawYaw * this.pidSmoothing
      );
    }
    if (Math.abs(outY) >= 0.5) {
      const rawPitch = clamp(this.currentPitch + outY, SERVO_MIN, SERVO_MAX);
      this.targetPitch = Math.round(
        this.currentPitch * (1 - this.pidSmoothing) + rawPitch * this.pidSmoothing
      );
    }
  }

  private resetPidState(): void {
    this.integralX = 0;
    this.integralY = 0;
    this.prevErrorX = 0;
    this.prevErrorY = 0;
  }

  private updateDynamicDetections(now: number): void {
    const t = (now - this.startedAt) / 1000;
    const preset = this.getActivePreset();
    const zone = preset.zone;
    const jitter = Math.sin(t * 5.3) * 0.008;
    const locCoeff = preset.location_coeff ?? 3.0;
    const canon = canonicalScenario(this.simScenario);

    const yawParallax = clamp((this.currentYaw - preset.yaw) / 1100, -0.22, 0.22);
    const pitchParallax = clamp((this.currentPitch - preset.pitch) / 900, -0.18, 0.18);

    const makeBox = (
      cx: number,
      cy: number,
      w: number,
      h: number
    ): [number, number, number, number] => {
      const halfW = w / 2;
      const halfH = h / 2;
      const x1 = clamp(cx - halfW, 0.02, 0.94);
      const y1 = clamp(cy - halfH, 0.04, 0.94);
      const x2 = clamp(cx + halfW, x1 + 0.04, 0.98);
      const y2 = clamp(cy + halfH, y1 + 0.04, 0.98);
      return [round3(x1), round3(y1), round3(x2), round3(y2)];
    };

    const overlapsZone = (bbox: [number, number, number, number]): boolean => {
      const ix1 = Math.max(bbox[0], zone[0]);
      const iy1 = Math.max(bbox[1], zone[1]);
      const ix2 = Math.min(bbox[2], zone[2]);
      const iy2 = Math.min(bbox[3], zone[3]);
      return ix2 > ix1 && iy2 > iy1;
    };

    const activeQueueByCategory = (cat: FlammableCategory): CleanupItem | undefined =>
      this.cleanupQueue.find(
        (item) =>
          item.spot_id === preset.id &&
          item.category === cat &&
          (item.review_status === 'pending' || item.review_status === 'confirm_correct')
      );

    if (canon === 'cardboard_boxes') {
      const cx =
        this.mode === 'track'
          ? clamp(0.5 + (this.currentYaw - this.trackAnchorYaw) / 900, 0.16, 0.84)
          : clamp(0.5 + yawParallax, 0.18, 0.82);
      const cy =
        this.mode === 'track'
          ? clamp(0.56 + (this.currentPitch - this.trackAnchorPitch) / 720, 0.25, 0.82)
          : clamp(0.69 + pitchParallax, 0.28, 0.84);
      const bbox = makeBox(cx, cy, 0.3, 0.34);
      const tracked = activeQueueByCategory('flammable');
      const rounds = tracked?.rounds_present ?? 1;
      const occPct = tracked?.occupancy_pct ?? 13.0;
      const score = tracked?.hazard_score ?? computeHazardScore('flammable', occPct, locCoeff, rounds);
      this.detections = [
        {
          label: 'flammable',
          confidence: round3(clamp(0.93 + jitter, 0.86, 0.97)),
          bbox,
          category: 'flammable',
          in_zone: overlapsZone(bbox),
          occupancy_pct: occPct,
          hazard_score: score,
          rounds_present: rounds,
        },
      ];
      return;
    }

    if (canon === 'metal_chair') {
      const cx =
        this.mode === 'track'
          ? clamp(0.5 + (this.currentYaw - this.trackAnchorYaw) / 900, 0.16, 0.84)
          : clamp(0.5 + yawParallax, 0.18, 0.82);
      const cy =
        this.mode === 'track'
          ? clamp(0.56 + (this.currentPitch - this.trackAnchorPitch) / 720, 0.25, 0.82)
          : clamp(0.69 + pitchParallax, 0.28, 0.84);
      const bbox = makeBox(cx, cy, 0.3, 0.34);
      const tracked = activeQueueByCategory('non_flammable');
      const rounds = tracked?.rounds_present ?? 1;
      const occPct = tracked?.occupancy_pct ?? 13.0;
      const score =
        tracked?.hazard_score ?? computeHazardScore('non_flammable', occPct, locCoeff, rounds);
      this.detections = [
        {
          label: 'non_flammable',
          confidence: round3(clamp(0.9 + jitter, 0.83, 0.95)),
          bbox,
          category: 'non_flammable',
          in_zone: overlapsZone(bbox),
          occupancy_pct: occPct,
          hazard_score: score,
          rounds_present: rounds,
        },
      ];
      return;
    }

    if (canon === 'mixed_compare') {
      const leftBbox = makeBox(clamp(0.35 + yawParallax, 0.16, 0.6), clamp(0.69 + pitchParallax, 0.3, 0.84), 0.26, 0.34);
      const rightBbox = makeBox(clamp(0.66 + yawParallax, 0.4, 0.84), clamp(0.69 + pitchParallax, 0.3, 0.84), 0.26, 0.34);
      const flamItem = activeQueueByCategory('flammable');
      const nonFlamItem = activeQueueByCategory('non_flammable');
      const flamRounds = flamItem?.rounds_present ?? 1;
      const nonFlamRounds = nonFlamItem?.rounds_present ?? 1;
      const flamOcc = flamItem?.occupancy_pct ?? 13.0;
      const nonFlamOcc = nonFlamItem?.occupancy_pct ?? 13.0;
      this.detections = [
        {
          label: 'flammable',
          confidence: round3(clamp(0.93 + jitter, 0.86, 0.97)),
          bbox: leftBbox,
          category: 'flammable',
          in_zone: overlapsZone(leftBbox),
          occupancy_pct: flamOcc,
          hazard_score:
            flamItem?.hazard_score ?? computeHazardScore('flammable', flamOcc, locCoeff, flamRounds),
          rounds_present: flamRounds,
        },
        {
          label: 'non_flammable',
          confidence: round3(clamp(0.9 - jitter, 0.83, 0.95)),
          bbox: rightBbox,
          category: 'non_flammable',
          in_zone: overlapsZone(rightBbox),
          occupancy_pct: nonFlamOcc,
          hazard_score:
            nonFlamItem?.hazard_score ??
            computeHazardScore('non_flammable', nonFlamOcc, locCoeff, nonFlamRounds),
          rounds_present: nonFlamRounds,
        },
      ];
      return;
    }

    if (canon === 'unknown_item') {
      // Untrained/unrecognized object: zero YOLO detections -> caught by baseline diff as `认不出`
      this.detections = [];
      return;
    }

    if (canon === 'person') {
      const worldYaw = preset.yaw + Math.sin(t * 0.72) * 290;
      const worldPitch = preset.pitch + Math.sin(t * 1.44) * 32;
      const cx =
        this.mode === 'track'
          ? clamp(0.5 + (this.currentYaw - worldYaw) / 900, 0.12, 0.88)
          : clamp(0.5 + Math.sin(t * 0.72) * 0.24 + yawParallax, 0.12, 0.88);
      const cy =
        this.mode === 'track'
          ? clamp(0.54 + (this.currentPitch - worldPitch) / 720, 0.24, 0.78)
          : clamp(0.65 + Math.abs(Math.sin(t * 2.8)) * 0.015 + pitchParallax, 0.24, 0.78);
      const bbox = makeBox(cx, cy, 0.17, 0.46);
      this.detections = [
        {
          label: 'person',
          confidence: round3(clamp(0.91 + jitter, 0.85, 0.96)),
          bbox,
          category: 'person',
          in_zone: overlapsZone(bbox),
        },
      ];
      return;
    }

    this.detections = [];
  }

  private runInspection(now: number, isScenarioTransition: boolean): void {
    const preset = this.getActivePreset();
    const t = (now - this.startedAt) / 1000;
    const microNoise = Math.sin(t * 3.1) * 1.8;
    const canon = canonicalScenario(this.simScenario);

    // 1. Quality evaluation (brightness, sharpness, alignment)
    let brightness = 142.0 + microNoise;
    let sharpness = 184.0 + microNoise * 2.1;
    let alignScore = this.moving ? 0.81 : 0.97;
    let reason: string | null = null;

    if (canon === 'occluded') {
      brightness = 15.8 + Math.abs(microNoise * 0.5);
      sharpness = 5.4 + Math.abs(microNoise * 0.4);
      alignScore = 0.11;
    } else if (canon === 'dim_light') {
      brightness = 21.4 + microNoise * 0.5;
      sharpness = 46.5 + microNoise;
      alignScore = 0.34;
    } else if (canon === 'unknown_spot') {
      brightness = 138.0 + microNoise;
      sharpness = 176.0 + microNoise;
      alignScore = 0.18;
    } else if (canon === 'hard_shadow') {
      brightness = 118.2 + microNoise;
      sharpness = 175.6 + microNoise * 1.6;
      alignScore = this.moving ? 0.8 : 0.95;
    } else if (
      canon === 'cardboard_boxes' ||
      canon === 'metal_chair' ||
      canon === 'mixed_compare' ||
      canon === 'unknown_item'
    ) {
      brightness = 136.4 + microNoise;
      sharpness = 180.2 + microNoise * 1.4;
      alignScore = this.moving ? 0.8 : 0.95;
    }

    const yawDrift = Math.abs(this.currentYaw - preset.yaw);
    const pitchDrift = Math.abs(this.currentPitch - preset.pitch);
    const severeManualDrift =
      this.mode === 'manual' &&
      this.thresholds.enable_align &&
      !this.moving &&
      (yawDrift > 750 || pitchDrift > 520);

    if (severeManualDrift) {
      alignScore = 0.24;
    } else if (this.mode === 'manual' && (yawDrift > 120 || pitchDrift > 120)) {
      alignScore = Math.max(0.76, alignScore - (yawDrift + pitchDrift) / 3600);
    }

    const tooDark = brightness < this.thresholds.min_brightness;
    const tooBlurry = sharpness < this.thresholds.min_sharpness;
    const qualityOk = !tooDark && !tooBlurry;
    const alignmentOk =
      qualityOk && canon !== 'unknown_spot' && !severeManualDrift && alignScore >= 0.45;

    if (tooBlurry && tooDark) {
      reason = 'lens_occluded_too_blurry';
    } else if (tooDark) {
      reason = 'too_dark';
    } else if (tooBlurry) {
      reason = 'too_blurry';
    } else if (canon === 'unknown_spot') {
      reason = 'unknown_spot';
    } else if (severeManualDrift) {
      reason = 'alignment_failed';
    }

    this.quality = {
      ok: qualityOk,
      brightness: round1(brightness),
      sharpness: round1(sharpness),
      alignment_ok: alignmentOk,
      alignment_score: round3(alignScore),
      reason,
    };

    // 2. Spot Recognition (ArUco 0/1/2 vs ORB feature match)
    if (!qualityOk) {
      this.spotMatch = {
        method: 'none',
        match_count: 0,
        runner_up_count: 0,
        recognized_spot_id: null,
        stable: true,
      };
    } else if (canon === 'unknown_spot') {
      this.spotMatch = {
        method: 'none',
        match_count: 8,
        runner_up_count: 7,
        recognized_spot_id: null,
        stable: true,
      };
    } else if (severeManualDrift) {
      this.spotMatch = {
        method: 'orb',
        match_count: 14,
        runner_up_count: 11,
        recognized_spot_id: null,
        stable: true,
      };
    } else if (this.recognitionMode === 'orb') {
      const orbPts = Math.round(64 + Math.sin(t * 1.4) * 4);
      this.spotMatch = {
        method: 'orb',
        match_count: orbPts,
        runner_up_count: 14,
        recognized_spot_id: preset.id,
        stable: !this.moving,
      };
    } else {
      // 'auto' prefers ArUco DICT_4X4_50 (IDs 0/1/2), 'aruco' uses ArUco directly
      this.spotMatch = {
        method: 'aruco',
        match_count: 4,
        runner_up_count: 0,
        recognized_spot_id: preset.id,
        stable: !this.moving,
      };
    }

    // 3. Fail-safe state machine (NO_REF -> UNREADABLE -> UNKNOWN_SPOT -> MISALIGNED -> CLEAR/DETECTED/UNKNOWN_OBJ)
    if (!preset.has_reference) {
      this.state = 'NO_REF';
      this.v3State = 'NO_REF';
      this.priority = 'NONE';
      this.primaryLabel = 'NO BASELINE REF';
      this.occupancyRatio = 0;
      this.streak = 0;
      this.localAlertActive = false;
      this.updatePresetSummary(preset, now);
      return;
    }

    if (!qualityOk) {
      this.streak += 1;
      this.state = 'UNREADABLE';
      this.v3State = 'UNREADABLE';
      this.priority = 'P3_REVIEW';
      this.primaryLabel =
        canon === 'occluded' ? 'LENS OCCLUDED · UNREADABLE' : 'LOW LIGHT · UNREADABLE';
      this.occupancyRatio = 0;
      this.localAlertActive = false;
      this.updatePresetSummary(preset, now);
      return;
    }

    if (canon === 'unknown_spot') {
      this.streak = 0;
      this.state = 'MISALIGNED';
      this.v3State = 'UNKNOWN_SPOT';
      this.priority = 'P3_REVIEW';
      this.primaryLabel = 'UNKNOWN SPOT';
      this.occupancyRatio = 0;
      this.localAlertActive = false;
      return;
    }

    if (severeManualDrift) {
      this.streak = 0;
      this.state = 'MISALIGNED';
      this.v3State = 'MISALIGNED';
      this.priority = 'P3_REVIEW';
      this.primaryLabel = 'MISALIGNED · RE-ALIGN';
      this.occupancyRatio = 0;
      this.localAlertActive = false;
      this.updatePresetSummary(preset, now);
      return;
    }

    if (this.absorbedScenario !== null && this.absorbedScenario === this.simScenario) {
      this.streak = 0;
      this.activeIncidentId = null;
      this.state = 'CLEAR';
      this.v3State = 'CLEAR';
      this.priority = 'NONE';
      this.primaryLabel = 'BASELINE UPDATED · CLEAR';
      this.occupancyRatio = 0.004;
      this.localAlertActive = false;
      this.updatePresetSummary(preset, now);
      return;
    }

    // 4. Active clutter scenarios (`cardboard_boxes`, `metal_chair`, `mixed_compare`, `unknown_item`)
    if (
      canon === 'cardboard_boxes' ||
      canon === 'metal_chair' ||
      canon === 'mixed_compare' ||
      canon === 'unknown_item'
    ) {
      if (isScenarioTransition) {
        this.syncActiveSpotCleanupItems(preset, canon, now, true);
      }

      const spotItems = this.cleanupQueue.filter(
        (item) =>
          item.spot_id === preset.id &&
          (item.review_status === 'pending' || item.review_status === 'confirm_correct')
      );

      const topItem = spotItems[0];
      const totalOccPct =
        canon === 'mixed_compare'
          ? 26.0
          : canon === 'unknown_item'
            ? 11.0
            : 13.0;
      this.occupancyRatio = round3(totalOccPct / 100);
      this.streak = Math.max(1, topItem?.rounds_present ?? 1);

      if (canon === 'unknown_item') {
        this.v3State = 'UNKNOWN_OBJ';
        this.state = 'BLOCKED';
        this.priority = 'P3_REVIEW';
        this.primaryLabel = `UNKNOWN OBJ · ${topItem ? topItem.hazard_score.toFixed(1) : '3.3'}`;
        this.localAlertActive = Boolean(topItem?.sound_alert);
      } else {
        this.v3State = 'DETECTED';
        this.state = 'BLOCKED';
        const topScore = topItem?.hazard_score ?? 0;
        const isHighRisk = topScore > 6.0 || topItem?.category === 'flammable';
        this.priority = isHighRisk ? 'P1_FLAMMABLE' : 'P2_OBSTACLE';
        this.primaryLabel =
          canon === 'mixed_compare'
            ? `FLAMMABLE ${topScore.toFixed(1)} vs NON-FLAMMABLE`
            : topItem?.category === 'flammable'
              ? `FLAMMABLE · ${topScore.toFixed(1)}`
              : `NON-FLAMMABLE · ${topScore.toFixed(2)}`;
        this.localAlertActive = Boolean(topItem?.sound_alert);
      }

      this.recomputeCleanupRanking();
      this.updateDynamicDetections(now);
      this.updatePresetSummary(preset, now);
      return;
    }

    // 5. CLEAR scenarios: `clear`, `hard_shadow`, `person`
    if (isScenarioTransition && this.spotWasOccupied[preset.id]) {
      this.spotClearedAfterOccupied[preset.id] = true;
      this.spotWasOccupied[preset.id] = false;
      // Clear pending items on active spot when scenario explicitly returns to clear
      for (const item of this.cleanupQueue) {
        if (
          item.spot_id === preset.id &&
          (item.review_status === 'pending' || item.review_status === 'confirm_correct')
        ) {
          item.review_status = 'mark_cleared';
          item.sound_alert = false;
        }
      }
      this.recomputeCleanupRanking();
    }

    this.streak = 0;
    this.activeIncidentId = null;
    this.state = 'CLEAR';
    this.v3State = 'CLEAR';
    this.priority = 'NONE';
    this.localAlertActive = false;

    if (canon === 'hard_shadow') {
      this.occupancyRatio = 0.014 + Math.abs(Math.sin(t * 2.1)) * 0.003;
      this.primaryLabel = 'CLEAR (SHADOW SUPPRESSED)';
    } else if (canon === 'person') {
      this.occupancyRatio = 0.011 + Math.abs(Math.cos(t * 2.5)) * 0.004;
      this.primaryLabel = 'CLEAR (PEDESTRIAN MASKED)';
    } else {
      this.occupancyRatio = 0.004 + Math.abs(Math.sin(t * 1.8)) * 0.002;
      this.primaryLabel = 'CORRIDOR CLEAR';
    }

    this.updatePresetSummary(preset, now);
  }

  private syncActiveSpotCleanupItems(
    preset: PresetSpot,
    canon: 'cardboard_boxes' | 'metal_chair' | 'mixed_compare' | 'unknown_item',
    now: number,
    checkRedump: boolean
  ): void {
    // Repeat-dumping transition: occupied -> clear -> occupied again increments redump_count!
    if (checkRedump && !this.spotWasOccupied[preset.id] && this.spotClearedAfterOccupied[preset.id]) {
      preset.redump_count = (preset.redump_count ?? 0) + 1;
      preset.repeat_dumping = preset.redump_count >= this.repeatThreshold;
      this.spotClearedAfterOccupied[preset.id] = false;
      this.recomputeScheduleAndNextSpot();
    }
    this.spotWasOccupied[preset.id] = true;

    // Remove previous active items on this spot before inserting this scenario's items
    this.cleanupQueue = this.cleanupQueue.filter(
      (item) =>
        !(
          item.spot_id === preset.id &&
          (item.review_status === 'pending' || item.review_status === 'confirm_correct')
        )
    );

    const locCoeff = preset.location_coeff ?? 3.0;
    const nowIso = new Date(now).toISOString();
    const baseFlags = (): string[] => {
      const f = ['simulated'];
      if (preset.repeat_dumping) {
        f.push('repeat_dumping');
      }
      return f;
    };

    const addItem = (
      category: FlammableCategory,
      label: string,
      confidence: number,
      occupancyPct: number,
      needsHuman: boolean
    ) => {
      this.itemCounter += 1;
      const rounds = 1;
      const roundCoeff = computeRoundCoeff(rounds);
      const score = computeHazardScore(category, occupancyPct, locCoeff, rounds);
      const flags = baseFlags();
      if (needsHuman) {
        flags.push('needs_human');
      }
      const item: CleanupItem = {
        id: `sim-item-${preset.id.toLowerCase()}-${this.itemCounter}`,
        rank: 1,
        hazard_score: score,
        spot_id: preset.id,
        spot_name: preset.name,
        category,
        label,
        confidence,
        occupancy_pct: occupancyPct,
        flammable_coeff: FLAMMABLE_COEFF[category],
        location_coeff: locCoeff,
        rounds_present: rounds,
        round_coeff: roundCoeff,
        first_seen: nowIso,
        flags,
        sound_alert: rounds >= 2 && score > 6.0,
        review_status: 'pending',
        snapshot_url: null,
        is_simulated: true,
      };
      this.cleanupQueue.unshift(item);

      this.recordLiveIncident(
        preset,
        'BLOCKED',
        category === 'unknown' ? 'P3_REVIEW' : score > 6.0 ? 'P1_FLAMMABLE' : 'P2_OBSTACLE',
        label,
        occupancyPct / 100
      );
    };

    if (canon === 'cardboard_boxes') {
      addItem('flammable', 'flammable', 0.93, 13.0, false);
    } else if (canon === 'metal_chair') {
      addItem('non_flammable', 'non_flammable', 0.9, 13.0, false);
    } else if (canon === 'mixed_compare') {
      addItem('flammable', 'flammable', 0.93, 13.0, false);
      addItem('non_flammable', 'non_flammable', 0.9, 13.0, false);
    } else if (canon === 'unknown_item') {
      addItem('unknown', 'unknown', 0.0, 11.0, true);
    }

    this.recomputeCleanupRanking();
  }

  private recomputeCleanupRanking(): void {
    const isActive = (item: CleanupItem): boolean =>
      item.review_status === 'pending' || item.review_status === 'confirm_correct';

    this.cleanupQueue.sort((a, b) => {
      const activeDiff = Number(isActive(b)) - Number(isActive(a));
      if (activeDiff !== 0) {
        return activeDiff;
      }
      if (b.hazard_score !== a.hazard_score) {
        return b.hazard_score - a.hazard_score;
      }
      return b.rounds_present - a.rounds_present;
    });

    this.cleanupQueue = this.cleanupQueue.slice(0, 24);
    this.cleanupQueue.forEach((item, index) => {
      item.rank = index + 1;
    });

    this.soundAlertActive = this.cleanupQueue.some(
      (item) => isActive(item) && item.sound_alert
    );
  }

  private recomputeScheduleAndNextSpot(resetCursor = true): void {
    const repeated = [...this.presets.filter((p) => Boolean(p.repeat_dumping))].sort((a, b) => {
      const redumpDiff = (b.redump_count ?? 0) - (a.redump_count ?? 0);
      if (redumpDiff !== 0) return redumpDiff;
      const locDiff = (b.location_coeff ?? 1) - (a.location_coeff ?? 1);
      if (locDiff !== 0) return locDiff;
      return a.id.localeCompare(b.id);
    });
    const regular = [...this.presets.filter((p) => !p.repeat_dumping)].sort((a, b) => {
      const locDiff = (b.location_coeff ?? 1) - (a.location_coeff ?? 1);
      if (locDiff !== 0) return locDiff;
      return a.id.localeCompare(b.id);
    });

    // Interleaved repeat-dumping schedule matching patrol_engine.py (e.g. B -> A -> B -> C),
    // visiting repeat-dumping spots twice per cycle but NEVER twice in a row.
    const rids = repeated.map((p) => p.id);
    const nids = regular.map((p) => p.id);
    const half = Math.floor((nids.length + 1) / 2);
    let schedule =
      rids.length > 0 && nids.length > 0
        ? [...rids, ...nids.slice(0, half), ...rids, ...nids.slice(half)]
        : [...rids, ...nids];

    if (
      schedule.length > 1 &&
      schedule.some((id, idx) => id === schedule[(idx + 1) % schedule.length])
    ) {
      schedule = [...rids, ...nids];
    }

    this.patrolSchedule = schedule.length > 0 ? schedule : ['A', 'B', 'C'];

    if (resetCursor || this.scheduleCursor >= this.patrolSchedule.length) {
      const idx = this.patrolSchedule.indexOf(this.activeSpotId);
      this.scheduleCursor = idx >= 0 ? idx : 0;
    }

    this.nextSpotId =
      this.patrolSchedule[(this.scheduleCursor + 1) % this.patrolSchedule.length] ??
      this.patrolSchedule[0] ??
      'A';
  }

  private updatePresetSummary(preset: PresetSpot, now: number): void {
    preset.last_state = this.state;
    preset.last_checked = new Date(now).toISOString();
    preset.occupancy_ratio = round3(this.occupancyRatio);
  }

  private recordLiveIncident(
    preset: PresetSpot,
    state: DetectionState,
    priority: PriorityLevel,
    label: string,
    occupancyRatio: number
  ): void {
    this.incidentCounter += 1;
    const id = `sim-inc-${this.incidentCounter}`;
    this.activeIncidentId = id;

    const record: IncidentRecord = {
      id,
      timestamp: new Date().toISOString(),
      spot_id: preset.id,
      spot_name: preset.name,
      state,
      priority,
      label,
      occupancy_ratio: round3(occupancyRatio),
      streak: Math.max(1, this.streak),
      snapshot_url: null,
      review_status: 'pending',
      is_simulated: true,
    };

    this.incidents = [record, ...this.incidents].slice(0, 30);

    if (state === 'BLOCKED') {
      const hotspot = this.weeklyHotspots.find((h) => h.spot_id === preset.id);
      if (hotspot) {
        hotspot.total_blocks += 1;
        if (label === 'flammable') {
          hotspot.ebike_blocks += 1;
        }
        const dayIdx = todayWeekdayIndex();
        if (dayIdx >= 0 && dayIdx < hotspot.daily_counts.length) {
          hotspot.daily_counts[dayIdx] += 1;
        }
      }
    }
  }

  private getActivePreset(): PresetSpot {
    return this.presets.find((p) => p.id === this.activeSpotId) ?? this.presets[0]!;
  }

  private emit(): void {
    if (this.listeners.size === 0) {
      return;
    }
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
