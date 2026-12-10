import type {
  CleanupAction,
  GimbalTelemetry,
  IncidentRecord,
  OverlayMode,
  PidConfig,
  RecognitionMode,
  ReviewAction,
  SentinelState,
  SimScenario,
  SystemMode,
  ThresholdConfig,
  WeeklyHotspot,
} from '../types/sentinel';

export const STATUS_PROBE_TIMEOUT_MS = 2500;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const CALIBRATION_TIMEOUT_MS = 12000;

export class ApiError extends Error {
  readonly status: number;
  readonly isNetworkError: boolean;

  constructor(message: string, status = 0, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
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

async function requestJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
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
      if (isJson) {
        try {
          const errPayload = (await res.json()) as Record<string, unknown>;
          if (typeof errPayload.message === 'string') {
            detail = errPayload.message;
          } else if (typeof errPayload.detail === 'string') {
            detail = errPayload.detail;
          }
        } catch {
          // Ignore invalid JSON error payload
        }
      }
      if (res.status === 401) {
        // Control endpoints need the admin login; let the UI open the sign-in dialog.
        window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT, { detail }));
      }
      throw new ApiError(detail, res.status, false);
    }

    if (!isJson) {
      throw new ApiError('Unexpected non-JSON response from API endpoint', res.status, true);
    }

    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : 'Network request failed';
    throw new ApiError(message, 0, true);
  } finally {
    window.clearTimeout(timer);
  }
}

export const AUTH_REQUIRED_EVENT = 'sentinel:auth-required';
export const AUTH_CHANGED_EVENT = 'sentinel:auth-changed';

export interface AuthInfo {
  auth_enabled: boolean;
  password_set: boolean;
  authenticated: boolean;
  username: string;
}

export function fetchAuthMe(): Promise<AuthInfo> {
  return requestJson<AuthInfo>('/api/auth/me');
}

export async function postLogin(username: string, password: string): Promise<{ ok: boolean }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password }),
    cache: 'no-store',
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }
  if (!res.ok) {
    const code = typeof payload.code === 'string' ? payload.code : res.status === 429 ? 'rate_limited' : 'error';
    throw new ApiError(code, res.status, false);
  }
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  return { ok: true };
}

export async function postLogout(): Promise<{ ok: boolean }> {
  await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' });
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  return { ok: true };
}

export function getStreamUrl(overlay: OverlayMode): string {
  return `/api/stream?overlay=${encodeURIComponent(overlay)}`;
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
    throw new ApiError('Invalid SentinelState payload from /api/status', 200, true);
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

export function postUpdateZone(
  spotId: string,
  zone: [number, number, number, number]
): Promise<{ ok: boolean }> {
  return requestJson(`/api/presets/${encodeURIComponent(spotId)}/zone`, {
    method: 'POST',
    body: { zone },
  });
}

export function postCaptureReference(spotId?: string): Promise<{ ok: boolean }> {
  return requestJson('/api/reference/capture', {
    method: 'POST',
    body: spotId ? { spot_id: spotId } : {},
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
): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await requestJson<{ ok?: boolean; message?: string }>('/api/gimbal/calibrate', {
      method: 'POST',
      body: { axis, confirm },
      timeoutMs: CALIBRATION_TIMEOUT_MS,
    });
    return {
      ok: Boolean(res.ok),
      message: res.message ?? (res.ok ? 'Calibration complete.' : 'Calibration rejected.'),
    };
  } catch (err) {
    if (err instanceof ApiError && !err.isNetworkError) {
      return { ok: false, message: err.message };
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

  private readonly maxQuickRetries = 2;
  private readonly baseDelayMs = 1200;
  private readonly maxDelayMs = 8000;
  private readonly staleThresholdMs = 7000;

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
      if (Date.now() - this.lastMessageAt > this.staleThresholdMs) {
        try {
          this.ws.close();
        } catch {
          // Ignore
        }
      }
    }, 3000);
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
  fetchStatus,
  getStreamUrl,
  getTelemetryWsUrl,
  postMode,
  postPatrolToggle,
  postGotoPreset,
  postSavePresetPose,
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
