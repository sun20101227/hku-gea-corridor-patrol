import type {
  CalibrationActionResult,
  CaptureReferenceOptions,
  CleanupAction,
  GimbalTelemetry,
  IncidentRecord,
  OverlayMode,
  PhotoAnalysisResult,
  PidConfig,
  RecognitionMode,
  ReviewAction,
  SentinelState,
  SimScenario,
  SystemMode,
  ThresholdConfig,
  WeeklyHotspot,
} from '../types/sentinel';

// Generous: the Pi usually sits behind a phone hotspot whose latency spikes past 0.5 s.
export const STATUS_PROBE_TIMEOUT_MS = 6000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;
const CALIBRATION_TIMEOUT_MS = 12000;

export class ApiError extends Error {
  readonly status: number;
  readonly isNetworkError: boolean;
  readonly code?: string;
  readonly retryAfter?: number;

  constructor(
    message: string,
    status = 0,
    isNetworkError = false,
    code?: string,
    retryAfter?: number
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function isSentinelState(value: unknown): value is SentinelState {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.connection === 'string' &&
    typeof obj.mode === 'string' &&
    typeof obj.active_spot_id === 'string' &&
    typeof obj.state === 'string' &&
    typeof obj.gimbal === 'object' &&
    obj.gimbal !== null &&
    typeof obj.quality === 'object' &&
    obj.quality !== null &&
    Array.isArray(obj.presets) &&
    Array.isArray(obj.detections) &&
    Array.isArray(obj.incidents)
  );
}

function parseRetryAfter(
  payload: Record<string, unknown>,
  res: Response
): number | undefined {
  if (typeof payload.retry_after === 'number' && Number.isFinite(payload.retry_after)) {
    return Math.max(1, Math.ceil(payload.retry_after));
  }
  const headerVal = res.headers.get('retry-after');
  if (headerVal) {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  return undefined;
}

async function requestJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const { method = 'GET', body, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = options;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    const contentType = res.headers.get('content-type') ?? '';
    const isJson = contentType.toLowerCase().includes('application/json');

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      let code: string | undefined;
      let retryAfter: number | undefined;

      if (isJson) {
        try {
          const errPayload = (await res.json()) as Record<string, unknown>;
          if (typeof errPayload.code === 'string' && errPayload.code.length > 0) {
            code = errPayload.code;
          }
          if (typeof errPayload.message === 'string' && errPayload.message.length > 0) {
            detail = errPayload.message;
          } else if (typeof errPayload.detail === 'string' && errPayload.detail.length > 0) {
            detail = errPayload.detail;
          }
          retryAfter = parseRetryAfter(errPayload, res);
        } catch {
          // Ignore invalid JSON error payload
        }
      } else {
        retryAfter = parseRetryAfter({}, res);
      }

      if (!code && res.status === 429) {
        code = 'rate_limited';
      }

      if (res.status === 401) {
        // Control endpoints need the admin login; let AuthContext open the sign-in dialog.
        window.dispatchEvent(
          new CustomEvent(AUTH_REQUIRED_EVENT, {
            detail: { message: detail, code, path },
          })
        );
      }
      throw new ApiError(detail, res.status, false, code, retryAfter);
    }

    if (!isJson) {
      throw new ApiError(
        'Unexpected non-JSON response from API endpoint',
        res.status,
        true,
        'non_json'
      );
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Network request failed';
    throw new ApiError(message, 0, true, 'network_error');
  } finally {
    window.clearTimeout(timer);
  }
}

export const AUTH_REQUIRED_EVENT = 'sentinel:auth-required';
export const AUTH_CHANGED_EVENT = 'sentinel:auth-changed';
export const AUTH_RESET_EVENT = 'sentinel:auth-reset';

export interface AuthInfo {
  auth_enabled: boolean;
  password_set: boolean;
  authenticated: boolean;
  username: string;
}

export function fetchAuthMe(): Promise<AuthInfo> {
  return requestJson<AuthInfo>('/api/auth/me', {
    method: 'GET',
    timeoutMs: STATUS_PROBE_TIMEOUT_MS,
  });
}

const PHOTO_ANALYSIS_TIMEOUT_MS = 60000;

/** Upload one corridor photo for stand-alone analysis (no login, no state change). */
/** Downscale a photo in the browser (EXIF orientation kept) to a JPEG of <= maxSide px. */
async function shrinkForUpload(file: File, maxSide: number): Promise<File> {
  if (typeof createImageBitmap !== 'function' || file.size < 400_000) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1 && file.type === 'image/jpeg') {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // unsupported format in this browser: send as is
  }
}

export async function analyzeImage(
  file: File,
  locationCoeff: number,
  conf?: number
): Promise<PhotoAnalysisResult> {
  // Phone photos are 3-10 MB; over a phone hotspot the upload, not the 0.3 s
  // analysis, is what timed out. The model sees <= 640 px, so send <= 1600 px.
  const upload = await shrinkForUpload(file, 1600);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), PHOTO_ANALYSIS_TIMEOUT_MS);
  const form = new FormData();
  form.append('file', upload, upload.name);
  form.append('location_coeff', String(locationCoeff));
  if (conf !== undefined) form.append('conf', String(conf));
  try {
    const res = await fetch('/api/analyze/image', {
      method: 'POST',
      body: form,
      signal: controller.signal,
      cache: 'no-store',
    });
    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      // non-JSON error body
    }
    if (!res.ok) {
      const detail = typeof payload.detail === 'string' ? payload.detail : `HTTP ${res.status}`;
      throw new ApiError(detail, res.status);
    }
    return payload as unknown as PhotoAnalysisResult;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function postLogin(
  username: string,
  password: string
): Promise<{ ok: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: controller.signal,
      cache: 'no-store',
    });

    let payload: Record<string, unknown> = {};
    try {
      payload = (await res.json()) as Record<string, unknown>;
    } catch {
      // Ignore invalid JSON body
    }

    if (!res.ok) {
      const code =
        typeof payload.code === 'string' && payload.code.length > 0
          ? payload.code
          : res.status === 429
            ? 'rate_limited'
            : res.status === 401
              ? 'bad_credentials'
              : 'error';
      const detail =
        typeof payload.detail === 'string' && payload.detail.length > 0
          ? payload.detail
          : typeof payload.message === 'string' && payload.message.length > 0
            ? payload.message
            : code;
      const retryAfter = parseRetryAfter(payload, res);
      throw new ApiError(detail, res.status, false, code, retryAfter);
    }

    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Network request failed';
    throw new ApiError(message, 0, true, 'network_error');
  } finally {
    window.clearTimeout(timer);
  }
}

export async function postLogout(): Promise<{ ok: boolean }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      let code: string | undefined;
      try {
        const payload = (await res.json()) as Record<string, unknown>;
        if (typeof payload.code === 'string') {
          code = payload.code;
        }
        if (typeof payload.detail === 'string') {
          detail = payload.detail;
        } else if (typeof payload.message === 'string') {
          detail = payload.message;
        }
      } catch {
        // Ignore non-JSON error body
      }
      throw new ApiError(detail, res.status, false, code);
    }

    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
    return { ok: true };
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Network request failed';
    throw new ApiError(message, 0, true, 'network_error');
  } finally {
    window.clearTimeout(timer);
  }
}

// Video comes from the backend's separate stream port when it has one, so open
// streams never take the 6 connections per address that control requests use.
let streamOrigin = '';

/** Ask the backend for its video port (once, before the first render). */
export async function initStreamOrigin(): Promise<void> {
  try {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch('/api/health', { signal: ctrl.signal });
    window.clearTimeout(t);
    const port = (await res.json())?.stream_port;
    if (typeof port === 'number' && port > 0 && String(port) !== window.location.port) {
      streamOrigin = `${window.location.protocol}//${window.location.hostname}:${port}`;
    }
  } catch {
    streamOrigin = '';
  }
}

/** True when the stream comes from another origin (needs crossOrigin on <img>). */
export function streamIsCrossOrigin(): boolean {
  return streamOrigin !== '';
}

export function getStreamUrl(overlay: OverlayMode): string {
  return `${streamOrigin}/api/stream?overlay=${encodeURIComponent(overlay)}`;
}

export function getTelemetryWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/telemetry`;
}

export async function fetchStatus(timeoutMs = STATUS_PROBE_TIMEOUT_MS): Promise<SentinelState> {
  const data = await requestJson<unknown>('/api/status', {
    method: 'GET',
    timeoutMs,
  });
  if (!isSentinelState(data)) {
    throw new ApiError('Invalid SentinelState payload from /api/status', 200, true, 'invalid_state');
  }
  return data;
}

export function postMode(mode: SystemMode): Promise<{ ok: boolean; mode: SystemMode }> {
  return requestJson('/api/mode', {
    method: 'POST',
    body: { mode },
  });
}

export function postPatrolToggle(
  running: boolean
): Promise<{ ok: boolean; patrol_running: boolean }> {
  return requestJson('/api/patrol/toggle', {
    method: 'POST',
    body: { running },
  });
}

export function postGotoPreset(
  spotId: string
): Promise<{ ok: boolean; active_spot_id: string }> {
  return requestJson(`/api/presets/${encodeURIComponent(spotId)}/goto`, {
    method: 'POST',
  });
}

export function postSavePresetPose(spotId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/presets/${encodeURIComponent(spotId)}/save-pose`, {
    method: 'POST',
  });
}

/** Add a patrol spot (1..5) at the gimbal's current pose. */
export function postAddPreset(name: string, locationCoeff: number): Promise<{ ok: boolean }> {
  return requestJson('/api/presets', { method: 'POST', body: { name, location_coeff: locationCoeff } });
}

export interface LiveModelInfo {
  file: string;
  key: string;
  label_zh: string;
  label_en: string;
  size_mb: number;
}

export interface DetectionSystemInfo {
  id: 'A' | 'B';
  file: string;
  available: boolean;
  name_zh: string;
  name_en: string;
  desc_zh: string;
  desc_en: string;
}

/** Detection models on the device; `active` is the live one. */
export function getModels(): Promise<{
  active: string;
  models: LiveModelInfo[];
  systems?: DetectionSystemInfo[];
  active_system?: 'A' | 'B' | null;
  npu_url: string | null;
}> {
  return requestJson('/api/models');
}

export type ComputePrefer = 'auto' | 'cpu' | 'usb' | 'wifi';

export interface ComputeState {
  running_on: 'raspberrypi' | 'orangepi';
  via: 'usb' | 'wifi' | null;
  remote_ms: number | null;
  prefer: ComputePrefer;
  orangepi_present: boolean;
  configured: boolean;
  routes: { url: string; via: 'usb' | 'wifi'; ok: boolean; ms: number | null }[];
}

/** Where inference is running right now, and the operator's choice. */
export function getCompute(): Promise<ComputeState> {
  return requestJson('/api/compute');
}

/** Pin inference to the Pi CPU / Orange Pi, or let it choose (admin). */
export function postCompute(prefer: ComputePrefer): Promise<ComputeState> {
  return requestJson('/api/compute', { method: 'POST', body: { prefer } });
}

/** Operator-reviewed samples stored for the next training run. */
export function getFeedbackStats(): Promise<{ total: number; by_action: Record<string, number> }> {
  return requestJson('/api/feedback/stats');
}

export const FEEDBACK_EXPORT_URL = '/api/feedback/export';

/** Save a corrected photo analysis as a training sample (admin). */
export async function postFeedbackPhoto(
  file: Blob,
  items: { category: 'flammable' | 'non_flammable'; bbox: number[] }[]
): Promise<{ ok: boolean; id: string | null; stats: { total: number } }> {
  const form = new FormData();
  form.append('file', file, 'photo.jpg');
  form.append('items', JSON.stringify(items));
  const res = await fetch('/api/feedback/photo', { method: 'POST', body: form, credentials: 'same-origin' });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      /* keep status */
    }
    throw Object.assign(new Error(detail), { status: res.status });
  }
  return res.json();
}

/** Switch between System A (team-trained) and System B (open-source) (admin). */
export function postSelectSystem(system: 'A' | 'B'): Promise<{ ok: boolean; active: string; active_system: 'A' | 'B' }> {
  return requestJson('/api/system/select', { method: 'POST', body: { system }, timeoutMs: 90_000 });
}

/** Hot-swap the live detection model (admin). Loading a big model takes a while. */
export function postSelectModel(file: string): Promise<{ ok: boolean; active: string }> {
  return requestJson('/api/models/select', { method: 'POST', body: { file }, timeoutMs: 90_000 });
}

/** Auto-recheck interval (0 = off) and optional group-bot webhook (admin). */
export function postRecheckConfig(cfg: { after_sec?: number; webhook_url?: string }): Promise<{ ok: boolean }> {
  return requestJson('/api/recheck', { method: 'POST', body: cfg });
}

export function postTestNotification(): Promise<{ ok: boolean }> {
  return requestJson('/api/notify/test', { method: 'POST' });
}

/** 360° scan: sweep the gimbal and auto-add spots where flammables pile up (admin). */
export function postStartScan(yawStepDeg = 30, replace = false): Promise<{ ok: boolean; total: number }> {
  return requestJson('/api/scan/start', {
    method: 'POST',
    body: { yaw_step_deg: yawStepDeg, add_spots: true, replace },
  });
}

export function postStopScan(): Promise<{ ok: boolean }> {
  return requestJson('/api/scan/stop', { method: 'POST' });
}

/** Remove a patrol spot (at least one stays). */
export function deletePreset(spotId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/presets/${encodeURIComponent(spotId)}`, { method: 'DELETE' });
}

export function postUpdateZone(
  spotId: string,
  zone: [number, number, number, number]
): Promise<{ ok: boolean }> {
  return requestJson(`/api/presets/${encodeURIComponent(spotId)}/zone`, {
    method: 'POST',
    body: { zone },
  });
}

export function postCaptureReference(
  spotId?: string,
  opts?: CaptureReferenceOptions
): Promise<{ ok: boolean; spot_id?: string; message?: string }> {
  const body: { spot_id?: string; force?: boolean; reason?: string } = {};
  if (spotId) {
    body.spot_id = spotId;
  }
  if (opts?.force) {
    body.force = true;
  }
  if (typeof opts?.reason === 'string' && opts.reason.trim().length > 0) {
    body.reason = opts.reason.trim();
  }
  return requestJson('/api/reference/capture', {
    method: 'POST',
    body,
  });
}

export function postGimbalMove(yaw?: number, pitch?: number): Promise<{ ok: boolean }> {
  const payload: { yaw?: number; pitch?: number } = {};
  if (typeof yaw === 'number' && Number.isFinite(yaw)) {
    payload.yaw = Math.round(yaw);
  }
  if (typeof pitch === 'number' && Number.isFinite(pitch)) {
    payload.pitch = Math.round(pitch);
  }
  return requestJson('/api/gimbal/move', {
    method: 'POST',
    body: payload,
  });
}

export function postGimbalJog(
  deltaYaw: number,
  deltaPitch: number
): Promise<{ ok: boolean }> {
  return requestJson('/api/gimbal/jog', {
    method: 'POST',
    body: {
      delta_yaw: Math.round(deltaYaw),
      delta_pitch: Math.round(deltaPitch),
    },
  });
}

export function postGimbalCenter(): Promise<{ ok: boolean }> {
  return requestJson('/api/gimbal/center', {
    method: 'POST',
  });
}

export function postGimbalTorque(
  enabled: boolean
): Promise<{ ok: boolean; torque_enabled: boolean; gimbal?: GimbalTelemetry }> {
  return requestJson('/api/gimbal/torque', {
    method: 'POST',
    body: { enabled },
  });
}

export async function postGimbalCalibrate(
  axis: 'both' | 'yaw' | 'pitch',
  confirm: string
): Promise<CalibrationActionResult> {
  try {
    const res = await requestJson<{
      ok?: boolean;
      message?: string;
      code?: string;
      yaw?: number;
      pitch?: number;
      yaw_offset?: number;
      pitch_offset?: number;
    }>('/api/gimbal/calibrate', {
      method: 'POST',
      body: { axis, confirm },
      timeoutMs: CALIBRATION_TIMEOUT_MS,
    });
    const ok = Boolean(res.ok);
    const message = res.message ?? (ok ? 'Calibration complete.' : 'Calibration rejected.');
    return ok
      ? {
          ok: true,
          message,
          yaw: res.yaw,
          pitch: res.pitch,
          yaw_offset: res.yaw_offset,
          pitch_offset: res.pitch_offset,
        }
      : {
          ok: false,
          message,
          yaw: res.yaw,
          pitch: res.pitch,
          yaw_offset: res.yaw_offset,
          pitch_offset: res.pitch_offset,
          error: { status: 400, code: res.code ?? 'calibration_rejected', message },
        };
  } catch (err) {
    if (err instanceof ApiError && !err.isNetworkError) {
      return {
        ok: false,
        message: err.message,
        error: {
          status: err.status,
          code: err.code,
          message: err.message,
          retryAfter: err.retryAfter,
        },
      };
    }
    throw err;
  }
}

export function postUpdatePid(patch: Partial<PidConfig>): Promise<{ ok: boolean }> {
  return requestJson('/api/config/pid', {
    method: 'POST',
    body: patch,
  });
}

export function postUpdateThresholds(
  patch: Partial<ThresholdConfig>
): Promise<{ ok: boolean }> {
  return requestJson('/api/config/thresholds', {
    method: 'POST',
    body: patch,
  });
}

export function fetchIncidents(): Promise<IncidentRecord[]> {
  return requestJson('/api/incidents', { method: 'GET' });
}

export function postReviewIncident(
  incidentId: string,
  action: ReviewAction
): Promise<{ ok: boolean }> {
  return requestJson(`/api/incidents/${encodeURIComponent(incidentId)}/review`, {
    method: 'POST',
    body: { action },
  });
}

export function fetchWeeklyAnalytics(): Promise<WeeklyHotspot[]> {
  return requestJson('/api/analytics/weekly', { method: 'GET' });
}

export function postSimScenario(scenario: SimScenario): Promise<{ ok: boolean }> {
  return requestJson('/api/sim/scenario', {
    method: 'POST',
    body: { scenario },
  });
}

// ---- V3 Flammable Corridor Patrol Endpoints ----

export function postAdvanceRound(): Promise<{
  ok: boolean;
  patrol_round?: number;
  next_spot_id?: string;
  sound_alert_active?: boolean;
}> {
  return requestJson('/api/patrol/advance-round', {
    method: 'POST',
  });
}

export function postCleanupAction(
  itemId: string,
  action: CleanupAction
): Promise<{ ok: boolean; item_id?: string; action?: CleanupAction }> {
  return requestJson(`/api/cleanup/${encodeURIComponent(itemId)}/action`, {
    method: 'POST',
    body: { action },
  });
}

export function postRecognitionConfig(payload: {
  mode: RecognitionMode;
  repeat_threshold?: number;
}): Promise<{
  ok: boolean;
  recognition_mode?: RecognitionMode;
  repeat_threshold?: number;
}> {
  const body: { mode: RecognitionMode; repeat_threshold?: number } = {
    mode: payload.mode,
  };
  if (typeof payload.repeat_threshold === 'number' && Number.isFinite(payload.repeat_threshold)) {
    body.repeat_threshold = Math.round(payload.repeat_threshold);
  }
  return requestJson('/api/config/recognition', {
    method: 'POST',
    body,
  });
}

export interface TelemetrySocketHandlers {
  onState: (state: SentinelState) => void;
  onOpen?: () => void;
  onDisconnect?: () => void;
}

/**
 * Auto-reconnecting WebSocket client for `/ws/telemetry`.
 * Fails silently without noisy console logs when backend is unreachable.
 */
export class SentinelTelemetrySocket {
  private ws: WebSocket | null = null;
  private readonly handlers: TelemetrySocketHandlers;
  private reconnectTimer: number | null = null;
  private staleCheckTimer: number | null = null;
  private stopped = true;
  private attempt = 0;
  private hasEverOpened = false;
  private lastMessageAt = 0;

  // Reconnect quietly a few times (~7 s) before the UI is told the link is lost,
  // so a hotspot hiccup never flashes "disconnected".
  private readonly maxQuickRetries = 3;
  private readonly baseDelayMs = 1000;
  private readonly maxDelayMs = 8000;
  private readonly staleThresholdMs = 12000;
  private readonly pingEveryMs = 4000;
  private lastPingAt = 0;

  constructor(handlers: TelemetrySocketHandlers) {
    this.handlers = handlers;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.attempt = 0;
    this.hasEverOpened = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        if (
          socket.readyState === WebSocket.OPEN ||
          socket.readyState === WebSocket.CONNECTING
        ) {
          socket.close(1000, 'Client disconnect');
        }
      } catch {
        // Ignore close errors
      }
    }
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.staleCheckTimer !== null) {
      window.clearInterval(this.staleCheckTimer);
      this.staleCheckTimer = null;
    }
  }

  private connect(): void {
    if (this.stopped || typeof WebSocket === 'undefined') {
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(getTelemetryWsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.stopped || this.ws !== socket) {
        socket.close();
        return;
      }
      this.attempt = 0;
      this.hasEverOpened = true;
      this.lastMessageAt = Date.now();
      this.startStaleMonitor();
      this.handlers.onOpen?.();
    };

    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (this.stopped || this.ws !== socket) {
        return;
      }
      this.lastMessageAt = Date.now();
      if (typeof event.data !== 'string') {
        return;
      }
      try {
        const parsed: unknown = JSON.parse(event.data);
        if (isSentinelState(parsed)) {
          this.handlers.onState(parsed);
        }
      } catch {
        // Silently ignore malformed frames
      }
    };

    socket.onerror = () => {
      // Errors are always followed by onclose; suppress noisy logging
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.staleCheckTimer !== null) {
        window.clearInterval(this.staleCheckTimer);
        this.staleCheckTimer = null;
      }
      if (this.stopped) {
        return;
      }
      this.scheduleReconnect();
    };
  }

  private startStaleMonitor(): void {
    if (this.staleCheckTimer !== null) {
      window.clearInterval(this.staleCheckTimer);
    }
    this.staleCheckTimer = window.setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const now = Date.now();
      // Keep-alive: the server answers "pong", which also proves the path is alive.
      if (now - this.lastPingAt >= this.pingEveryMs) {
        this.lastPingAt = now;
        try {
          this.ws.send('ping');
        } catch {
          // Ignore; onclose will follow
        }
      }
      if (now - this.lastMessageAt > this.staleThresholdMs) {
        try {
          this.ws.close();
        } catch {
          // Ignore
        }
      }
    }, 2000);
  }

  private scheduleReconnect(): void {
    this.attempt += 1;

    // Notify caller after brief reconnect window so UI can fail over to standalone simulator cleanly
    if (this.attempt > this.maxQuickRetries || !this.hasEverOpened) {
      this.stopped = true;
      this.clearTimers();
      this.handlers.onDisconnect?.();
      return;
    }

    const delay = Math.min(this.baseDelayMs * Math.pow(2, this.attempt - 1), this.maxDelayMs);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

export const sentinelApi = {
  fetchAuthMe,
  postLogin,
  postLogout,
  fetchStatus,
  getStreamUrl,
  getTelemetryWsUrl,
  postMode,
  postPatrolToggle,
  postGotoPreset,
  postSavePresetPose,
  postAddPreset,
  deletePreset,
  getModels,
  postSelectModel,
  postSelectSystem,
  postStartScan,
  postStopScan,
  postUpdateZone,
  postCaptureReference,
  postGimbalMove,
  postGimbalJog,
  postGimbalCenter,
  postGimbalTorque,
  postGimbalCalibrate,
  postUpdatePid,
  postUpdateThresholds,
  fetchIncidents,
  postReviewIncident,
  fetchWeeklyAnalytics,
  postSimScenario,
  postAdvanceRound,
  postCleanupAction,
  postRecognitionConfig,
};
