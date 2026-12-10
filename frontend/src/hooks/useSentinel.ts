import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  STATUS_PROBE_TIMEOUT_MS,
  SentinelTelemetrySocket,
  fetchStatus,
  getStreamUrl,
  sentinelApi,
} from '../services/api';
import { StandaloneSentinelSimulator } from '../services/demoSimulator';
import type {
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
    v3_state: state.v3_state ?? (state.state === 'CLEAR' ? 'CLEAR' : state.state === 'UNREADABLE' ? 'UNREADABLE' : state.state === 'MISALIGNED' ? 'MISALIGNED' : state.state === 'NO_REF' ? 'NO_REF' : 'DETECTED'),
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
  const simulatorRef = useRef<StandaloneSentinelSimulator | null>(null);
  if (simulatorRef.current === null) {
    simulatorRef.current = new StandaloneSentinelSimulator();
  }

  const [data, setData] = useState<SentinelState>(() => simulatorRef.current!.getSnapshot());
  const [overlay, setOverlay] = useState<OverlayMode>('hud');

  const latestDataRef = useRef<SentinelState>(data);
  latestDataRef.current = data;

  const backendConnectedRef = useRef(false);
  const socketRef = useRef<SentinelTelemetrySocket | null>(null);
  const probeTimerRef = useRef<number | null>(null);
  const probeAttemptRef = useRef(0);
  const probingRef = useRef(false);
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

  const applyBackendSnapshot = useCallback((remoteState: SentinelState) => {
    const normalized = normalizeBackendState(remoteState);
    const reconciled = reconcileWithOptimistic(normalized, optimisticRef.current, Date.now());
    latestDataRef.current = reconciled;
    setData(reconciled);
  }, []);

  const commitOptimisticNow = useCallback(() => {
    const now = Date.now();
    latestDataRef.current = reconcileWithOptimistic(
      latestDataRef.current,
      optimisticRef.current,
      now
    );
    setData((prev) => reconcileWithOptimistic(prev, optimisticRef.current, now));
  }, []);

  const clearProbeTimer = useCallback(() => {
    if (probeTimerRef.current !== null) {
      window.clearTimeout(probeTimerRef.current);
      probeTimerRef.current = null;
    }
  }, []);

  const enterStandaloneDemo = useCallback(() => {
    backendConnectedRef.current = false;
    clearOptimisticOverrides();
    if (socketRef.current) {
      socketRef.current.stop();
      socketRef.current = null;
    }
    const sim = simulatorRef.current;
    if (sim && !disposedRef.current) {
      sim.start();
      const snap = sim.getSnapshot();
      latestDataRef.current = snap;
      setData(snap);
    }
  }, [clearOptimisticOverrides]);

  const scheduleNextProbeRef = useRef<() => void>(() => {});

  const enterBackendMode = useCallback(
    (initialState: SentinelState) => {
      if (disposedRef.current) {
        return;
      }
      clearProbeTimer();
      clearOptimisticOverrides();
      probeAttemptRef.current = 0;
      backendConnectedRef.current = true;
      simulatorRef.current?.stop();
      applyBackendSnapshot(initialState);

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
          enterStandaloneDemo();
          scheduleNextProbeRef.current();
        },
      });

      socketRef.current = ws;
      ws.start();
    },
    [applyBackendSnapshot, clearOptimisticOverrides, clearProbeTimer, enterStandaloneDemo]
  );

  const probeBackend = useCallback(async () => {
    if (disposedRef.current || backendConnectedRef.current || probingRef.current) {
      return;
    }
    probingRef.current = true;
    try {
      const remoteState = await fetchStatus(STATUS_PROBE_TIMEOUT_MS);
      if (!disposedRef.current) {
        enterBackendMode(remoteState);
      }
    } catch {
      if (!disposedRef.current && !backendConnectedRef.current) {
        probeAttemptRef.current += 1;
        scheduleNextProbeRef.current();
      }
    } finally {
      probingRef.current = false;
    }
  }, [enterBackendMode]);

  useEffect(() => {
    scheduleNextProbeRef.current = () => {
      if (disposedRef.current || backendConnectedRef.current) {
        return;
      }
      clearProbeTimer();
      const idx = Math.min(probeAttemptRef.current, PROBE_BACKOFF_MS.length - 1);
      const delay = PROBE_BACKOFF_MS[idx];
      probeTimerRef.current = window.setTimeout(() => {
        probeTimerRef.current = null;
        void probeBackend();
      }, delay);
    };
  }, [clearProbeTimer, probeBackend]);

  useEffect(() => {
    disposedRef.current = false;
    const sim = simulatorRef.current!;

    const unsubscribe = sim.subscribe((nextSimState) => {
      if (!disposedRef.current && !backendConnectedRef.current) {
        latestDataRef.current = nextSimState;
        setData(nextSimState);
      }
    });

    // Boot instantaneously in standalone_demo (0ms, no blank loading state)
    sim.start();
    const initialSnap = sim.getSnapshot();
    latestDataRef.current = initialSnap;
    setData(initialSnap);

    // Probe live Python/Raspberry Pi 5 backend silently in background
    void probeBackend();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !backendConnectedRef.current) {
        probeAttemptRef.current = 0;
        clearProbeTimer();
        void probeBackend();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposedRef.current = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      clearProbeTimer();
      clearOptimisticOverrides();
      unsubscribe();
      sim.stop();
      if (socketRef.current) {
        socketRef.current.stop();
        socketRef.current = null;
      }
      backendConnectedRef.current = false;
    };
  }, [clearOptimisticOverrides, clearProbeTimer, probeBackend]);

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
    ): Promise<void> => {
      const sim = simulatorRef.current!;
      if (!backendConnectedRef.current) {
        simFallback(sim);
        return;
      }

      options?.onOptimistic?.();

      try {
        const result = await backendCall();
        if (!disposedRef.current && backendConnectedRef.current) {
          options?.onSuccess?.(result);
        }
        await refreshIfSocketIdle();
      } catch (err) {
        if (err instanceof ApiError && err.isNetworkError) {
          enterStandaloneDemo();
          simFallback(sim);
          scheduleNextProbeRef.current();
          return;
        }
        if (!disposedRef.current && backendConnectedRef.current) {
          options?.onRevert?.();
          try {
            const truth = await fetchStatus(STATUS_PROBE_TIMEOUT_MS);
            if (!disposedRef.current && backendConnectedRef.current) {
              applyBackendSnapshot(truth);
            }
          } catch {
            // Ignore secondary refresh error
          }
        }
      }
    },
    [applyBackendSnapshot, enterStandaloneDemo, refreshIfSocketIdle]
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

      updateZone: (spotId: string, zone: [number, number, number, number]) =>
        runAction(
          () => sentinelApi.postUpdateZone(spotId, zone),
          (sim) => sim.updateZone(spotId, zone)
        ),

      captureReference: (spotId?: string) =>
        runAction(
          () => sentinelApi.postCaptureReference(spotId),
          (sim) => sim.captureReference(spotId)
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
      ): Promise<{ ok: boolean; message: string }> => {
        const sim = simulatorRef.current!;
        if (!backendConnectedRef.current) {
          return sim.calibrateGimbal(axis, confirm);
        }
        try {
          return await sentinelApi.postGimbalCalibrate(axis, confirm);
        } catch (err) {
          if (err instanceof ApiError && err.isNetworkError) {
            enterStandaloneDemo();
            scheduleNextProbeRef.current();
            return sim.calibrateGimbal(axis, confirm);
          }
          const message = err instanceof Error ? err.message : 'Calibration request failed.';
          return { ok: false, message };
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
    [commitOptimisticNow, enterStandaloneDemo, nextToken, runAction]
  );

  const streamUrl = data.connection === 'standalone_demo' ? null : getStreamUrl(overlay);

  return {
    data,
    overlay,
    setOverlay,
    streamUrl,
    actions,
  };
}
