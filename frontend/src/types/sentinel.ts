export type SystemMode = 'patrol' | 'track' | 'manual';
export type ConnectionMode = 'live_hardware' | 'backend_sim' | 'standalone_demo';
export type DetectionState =
  | 'CLEAR'
  | 'CHECKING'
  | 'BLOCKED'
  | 'UNREADABLE'
  | 'MISALIGNED'
  | 'NO_REF';
export type PriorityLevel = 'NONE' | 'P1_FLAMMABLE' | 'P2_OBSTACLE' | 'P3_REVIEW';
export type OverlayMode = 'hud' | 'diff' | 'raw';
export type SimScenario =
  | 'clear'
  | 'metal_chair'
  | 'cardboard_boxes'
  | 'mixed_compare'
  | 'unknown_item'
  | 'occluded'
  | 'dim_light'
  | 'unknown_spot'
  | 'box'
  | 'ebike'
  | 'bicycle'
  | 'person'
  | 'hard_shadow';
export type ReviewAction =
  | 'confirmed_cleared'
  | 'false_positive'
  | 'facility_updated';

// V3 Flammable Corridor Patrol Types (monster maker · OpenSpec V3)
export type FlammableCategory = 'flammable' | 'non_flammable' | 'unknown';
export type RecognitionMode = 'auto' | 'orb' | 'aruco';
export type CleanupAction =
  | 'confirm_correct'
  | 'mark_wrong'
  | 'new_facility'
  | 'mark_cleared';
export type PatrolStateV3 =
  | 'CLEAR'
  | 'DETECTED'
  | 'UNKNOWN_OBJ'
  | 'UNREADABLE'
  | 'UNKNOWN_SPOT'
  | 'MISALIGNED'
  | 'NO_REF';

export interface ActionError {
  status: number;
  code?: string;
  message: string;
  retryAfter?: number;
}

export interface ActionResult {
  ok: boolean;
  error?: ActionError;
}

export interface CalibrationActionResult extends ActionResult {
  message: string;
  yaw?: number;
  pitch?: number;
  yaw_offset?: number;
  pitch_offset?: number;
}

export interface CaptureReferenceOptions {
  force?: boolean;
  reason?: string;
}

export interface SpotMatchInfo {
  method: 'aruco' | 'orb' | 'pose' | 'manual' | 'none';
  match_count: number;
  runner_up_count: number;
  recognized_spot_id: string | null;
  stable: boolean;
}

export interface CleanupItem {
  id: string;
  rank: number;
  hazard_score: number;
  spot_id: string;
  spot_name: string;
  category: FlammableCategory;
  label: string;
  confidence: number;
  occupancy_pct: number;
  flammable_coeff: number;
  location_coeff: number;
  rounds_present: number;
  round_coeff: number;
  first_seen: string;
  flags: string[]; // e.g. ['repeat_dumping', 'needs_human', 'exit_obstruction', 'simulated']
  sound_alert: boolean;
  review_status: 'pending' | CleanupAction;
  snapshot_url: string | null;
  is_simulated: boolean;
  /** Last frame with a person at this spot before the item appeared ("possible placer"). */
  person_snapshot_url?: string | null;
  /** Dwell time class: transient (just put down) / lingering / long_term (dumping). */
  persistence?: { key: 'transient' | 'lingering' | 'long_term'; zh: string; en: string; dwell_min: number } | null;
  /** Where the item was last seen: spot, gimbal pose and box in that frame. */
  location?: {
    spot_id: string;
    yaw: number;
    pitch: number;
    yaw_deg: number;
    pitch_deg: number;
    bbox: number[];
    where_zh: string;
    where_en: string;
  };
  last_seen?: string;
  /** Specific object ("paper bag" / "纸袋") when the model names it. */
  item?: string;
  item_zh?: string;
  seen_ago_sec?: number;
  /** Seconds until the automatic recheck (null = recheck off). */
  recheck_in_sec?: number | null;
  /** Danger level 0..4 of this item (after the transient cap and overdue escalation). */
  danger_level?: number;
  /** Handling deadline for its level (ISO), and whether it has passed while pending. */
  deadline?: string | null;
  overdue?: boolean;
}

export interface RecognitionConfigPatch {
  mode?: RecognitionMode;
  repeat_threshold?: number;
}

export interface GimbalTelemetry {
  yaw: number;             // 0..4095, center 2048
  pitch: number;           // 0..4095, center 2048
  yaw_deg: number;         // -180..+180
  pitch_deg: number;       // -90..+90
  connected: boolean;
  simulated: boolean;
  torque_enabled: boolean;
  moving: boolean;
  last_error: string | null;
  port: string;
  detected_ids: number[];
  yaw_voltage_v: number;
  pitch_voltage_v: number;
  yaw_temp_c: number;
  pitch_temp_c: number;
  yaw_load_pct: number;
  pitch_load_pct: number;
  host_platform: string;
}

export interface QualityMetrics {
  ok: boolean;
  brightness: number;      // 0..255
  sharpness: number;       // Laplacian variance
  alignment_ok: boolean;
  alignment_score: number; // 0..1
  reason: string | null;
}

export interface DetectionBox {
  label: string;
  confidence: number;
  bbox: [number, number, number, number]; // normalized 0..1 [x1,y1,x2,y2]
  category: 'flammable' | 'non_flammable' | 'ebike' | 'bicycle' | 'person' | 'unknown';
  in_zone: boolean;
  item?: string;
  item_zh?: string;
  occupancy_pct?: number;
  hazard_score?: number;
  rounds_present?: number;
}

export interface PresetSpot {
  id: string;
  name: string;
  floor: string;
  yaw: number;
  pitch: number;
  zone: [number, number, number, number]; // normalized 0..1 [x1,y1,x2,y2]
  has_reference: boolean;
  last_state: DetectionState;
  last_checked: string | null;
  occupancy_ratio: number;
  location_coeff?: number;
  aruco_id?: number;
  redump_count?: number;
  repeat_dumping?: boolean;
  polygon?: [number, number][];
}

export interface IncidentRecord {
  id: string;
  timestamp: string;
  spot_id: string;
  spot_name: string;
  state: DetectionState;
  priority: PriorityLevel;
  label: string;
  occupancy_ratio: number;
  streak: number;
  snapshot_url: string | null;
  review_status: 'pending' | ReviewAction;
  is_simulated: boolean;
}

export interface WeeklyHotspot {
  spot_id: string;
  spot_name: string;
  floor: string;
  total_blocks: number;
  ebike_blocks: number;
  avg_duration_min: number;
  daily_counts: number[]; // length 7 (Mon..Sun)
  is_simulated: boolean;
}

export interface PidConfig {
  kp_x: number;
  ki_x: number;
  kd_x: number;
  kp_y: number;
  ki_y: number;
  kd_y: number;
  deadzone: number;
  max_output: number;
  reverse_x: boolean;
  reverse_y: boolean;
}

export interface ThresholdConfig {
  check_interval_sec: number;
  ebike_conf: number;
  min_brightness: number;
  min_sharpness: number;
  enable_align: boolean;
}

/** Which object detector the backend is actually running (Gate 3: honest provenance). */
export interface DetectorStatus {
  kind: 'ultralytics' | 'mock' | string;
  simulated: boolean;
  model_path?: string | null;
  main_model_loaded?: boolean;
  people_model_path?: string | null;
  people_masking?: boolean;
  class_names?: string[];
  imgsz?: number;
  /** Threshold fixed by the model file (open-vocabulary export); the slider does not apply. */
  model_conf?: number | null;
  /** Set when a real camera is connected but the YOLO model could not be loaded. */
  fallback_reason?: string | null;
  /** Orange Pi NPU co-processor: which route answered the last frame. */
  npu?: {
    active: boolean;
    last_backend: 'npu' | 'cpu' | 'none' | string;
    via?: 'usb' | 'wifi' | null;
    remote_ms?: number | null;
    adb?: string;
    routes?: { url: string; via: 'usb' | 'wifi'; ok: boolean; ms?: number | null; models: string[] }[];
  } | null;
  fuse_model_path?: string | null;
  fuse_backend?: string | null;
}

/**
 * Live full-frame detection overlay (display only). The backend runs the patrol
 * model back-to-back on the newest frame and already draws these boxes into the
 * HUD MJPEG stream; scoring still needs a matched spot.
 */
export interface LiveDetectionStatus {
  enabled: boolean;
  fps: number;
  infer_ms: number;
  /** Frame unchanged and gimbal still: the last result is reused, the model is idle. */
  static?: boolean;
  detections: DetectionBox[];
}

/** POST /api/analyze/image — stand-alone photo analysis (independent of live patrol). */
export type PhotoCategory = 'flammable' | 'non_flammable' | 'unknown';

export interface PhotoAnalysisItem {
  label: string;
  /** Specific object from the open-vocabulary model ("paper bag" / "纸袋"); empty otherwise. */
  item?: string;
  item_zh?: string;
  category: PhotoCategory;
  confidence: number;
  bbox: [number, number, number, number]; // normalized 0..1
  occupancy_pct: number;
  flammable_coeff: number;
  location_coeff: number;
  round_coeff: number;
  hazard_score: number;
  high_score: boolean;
  obstruction: boolean;
  needs_human: boolean;
}

export interface PhotoAnalysisResult {
  ok: true;
  filename: string | null;
  width: number;
  height: number;
  location_coeff: number;
  infer_ms: number;
  is_simulated: boolean;
  people_excluded: number;
  formula: string;
  annotated_jpeg_base64: string | null;
  summary: {
    item_count: number;
    counts: Record<PhotoCategory, number>;
    max_hazard_score: number;
    total_hazard_score: number;
    occupied_pct: number;
    high_score: boolean;
    obstruction: boolean;
    needs_human: boolean;
    obstruction_threshold_pct: number;
    level: 'high' | 'medium' | 'low' | 'clear';
    danger?: DangerLevel;
  };
  items: PhotoAnalysisItem[];
}

/** 危险等级: 0 安全 / 1 Ⅳ低 / 2 Ⅲ一般 / 3 Ⅱ较大 / 4 Ⅰ重大. */
export interface DangerLevel {
  level: 0 | 1 | 2 | 3 | 4;
  key: 'clear' | 'low' | 'medium' | 'high' | 'critical';
  grade: '-' | 'IV' | 'III' | 'II' | 'I';
  zh: string;
  en: string;
  action_zh: string;
  action_en: string;
  reason_zh: string;
  reason_en: string;
  /** Per-spot level (only on the live patrol summary). */
  spots?: Record<string, number>;
}

export interface AreaScanStop {
  yaw: number;
  pitch: number;
  yaw_deg: number;
  pitch_deg: number;
  flammable: number;
  non_flammable: number;
  flammable_pct: number;
  non_flammable_pct: number;
  score: number;
}

export interface RecheckStatus {
  after_sec: number;
  active: boolean;
  spot_id: string | null;
  last: { spot_id: string; result: 'removed' | 'still_there' | 'partly_removed' | 'failed'; at: string } | null;
  webhook_set: boolean;
  webhook_host: string | null;
  webhook_error: string | null;
}

export interface OperatorMessage {
  id: number;
  at: string;
  kind: 'still_there' | 'removed' | 'recheck_failed' | 'test' | string;
  text_zh: string;
  text_en: string;
  spot_id?: string;
}

export interface AreaScanStatus {
  stopping?: boolean;
  running: boolean;
  done: number;
  total: number;
  stops: AreaScanStop[];
  added: { id: string; name: string; yaw_deg: number; pitch_deg: number; score: number; flammable_pct: number }[];
  skipped_full: number;
  message: string | null;
  finished_at: string | null;
  /** "Scan and replace": old spots removed when the sweep found hot directions. */
  replace?: boolean;
  removed?: string[];
}

export interface SentinelState {
  connection: ConnectionMode;
  /** Set when the real camera has no real gimbal: motion is refused (reason, English). */
  gimbal_unavailable?: string | null;
  detector?: DetectorStatus;
  live_detection?: LiveDetectionStatus;
  /** 360° area scan progress / result. */
  area_scan?: AreaScanStatus;
  recheck?: RecheckStatus;
  /** Newest first: recheck results and other operator messages. */
  notifications?: OperatorMessage[];
  mode: SystemMode;
  patrol_running: boolean;
  active_spot_id: string;
  state: DetectionState;
  priority: PriorityLevel;
  primary_label: string;
  occupancy_ratio: number;
  streak: number;
  fps: number;
  latency_ms: number;
  local_alert_active: boolean;
  sim_scenario: SimScenario;
  gimbal: GimbalTelemetry;
  quality: QualityMetrics;
  detections: DetectionBox[];
  presets: PresetSpot[];
  incidents: IncidentRecord[];
  weekly_hotspots: WeeklyHotspot[];
  pid: PidConfig;
  thresholds: ThresholdConfig;
  negative_bank_count: number;
  updated_at: string;
  // V3 Flammable Corridor Patrol Fields
  v3_state?: PatrolStateV3;
  patrol_round?: number;
  next_spot_id?: string;
  patrol_schedule?: string[];
  repeat_threshold?: number;
  recognition_mode?: RecognitionMode;
  spot_match?: SpotMatchInfo;
  sound_alert_active?: boolean;
  cleanup_queue?: CleanupItem[];
  /** Overall danger level from the open cleanup items (backend/vision/danger_level.py). */
  danger_level?: DangerLevel | null;
}

export interface SentinelActions {
  setMode: (mode: SystemMode) => Promise<ActionResult>;
  togglePatrol: (running: boolean) => Promise<ActionResult>;
  gotoPreset: (spotId: string) => Promise<ActionResult>;
  savePresetPose: (spotId: string) => Promise<ActionResult>;
  /** Add a spot at the current gimbal pose (1..5 spots). */
  addSpot: (name: string, locationCoeff: number) => Promise<ActionResult>;
  /** Remove a spot (at least one stays). */
  deleteSpot: (spotId: string) => Promise<ActionResult>;
  updateZone: (spotId: string, zone: [number, number, number, number]) => Promise<ActionResult>;
  captureReference: (
    spotId?: string,
    opts?: CaptureReferenceOptions
  ) => Promise<ActionResult>;
  moveGimbal: (yaw?: number, pitch?: number) => Promise<ActionResult>;
  jogGimbal: (deltaYaw: number, deltaPitch: number) => Promise<ActionResult>;
  centerGimbal: () => Promise<ActionResult>;
  setTorque: (enabled: boolean) => Promise<ActionResult>;
  calibrateGimbal: (
    axis: 'both' | 'yaw' | 'pitch',
    confirm: string
  ) => Promise<CalibrationActionResult>;
  updatePid: (patch: Partial<PidConfig>) => Promise<ActionResult>;
  updateThresholds: (patch: Partial<ThresholdConfig>) => Promise<ActionResult>;
  reviewIncident: (id: string, action: ReviewAction) => Promise<ActionResult>;
  setSimScenario: (scenario: SimScenario) => Promise<ActionResult>;
  // V3 Flammable Corridor Patrol Actions
  advanceRound: () => Promise<ActionResult>;
  reviewCleanupItem: (itemId: string, action: CleanupAction) => Promise<ActionResult>;
  updateRecognitionConfig: (patch: RecognitionConfigPatch) => Promise<ActionResult>;
}

export interface SentinelController {
  data: SentinelState;
  overlay: OverlayMode;
  setOverlay: (m: OverlayMode) => void;
  streamUrl: string | null;
  actions: SentinelActions;
  /** The real backend answered before but the link is down right now (reconnecting). */
  linkLost: boolean;
}
