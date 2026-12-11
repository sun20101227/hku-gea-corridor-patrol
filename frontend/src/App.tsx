import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { JOG_STEP } from './components/gimbal/gimbalMath';
import { flushSync } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  BellOff,
  BookmarkCheck,
  Camera,
  CheckCircle2,
  ChevronDown,
  FastForward,
  Globe,
  Layers,
  Pause,
  Play,
  Power,
  Presentation,
  Scan,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useAuth } from './contexts/AuthContext';
import {
  formatClock,
  formatHostPlatform,
  formatSpotLabel,
  localizeBackendError,
  useLocale,
} from './i18n';
import { useSentinel } from './hooks/useSentinel';
import { getScenarioSpec, SCENARIO_BY_HOTKEY } from './lib/scenarios';
import { isAnyModalOpen, useReducedMotion } from './motion';
import { TopBar } from './components/TopBar';
import { DetectorBanner } from './components/DetectorBanner';
import { VisionViewport } from './components/VisionViewport';
import { GimbalHud } from './components/GimbalHud';
import { GimbalAimSidebar } from './components/gimbal/GimbalAimSidebar';
import { OpsAnalytics } from './components/OpsAnalytics';
import { Collapsible, KitGlass } from './components/ui';
import type {
  ActionResult,
  CleanupAction,
  PidConfig,
  RecognitionConfigPatch,
  ReviewAction,
  SentinelState,
  SimScenario,
  SystemMode,
  ThresholdConfig,
} from './types/sentinel';

const CalibrationModal = lazy(() => import('./components/CalibrationModal'));

type ThemeMode = 'dark' | 'light';
type AmbientState = 'clear' | 'p1' | 'warn' | 'review';
type ToastTone = 'info' | 'success' | 'warn' | 'error';
type ToastKind =
  | 'capture'
  | 'torque'
  | 'pose'
  | 'zone'
  | 'patrol_on'
  | 'patrol_off'
  | 'scenario'
  | 'locale'
  | 'stage'
  | 'round'
  | 'cleanup'
  | 'recognition'
  | 'chime_on'
  | 'chime_off'
  | 'warn'
  | 'error';

interface ToastDescriptor {
  id: number;
  kind: ToastKind;
  tone: ToastTone;
  zh: string;
  en: string;
  exiting: boolean;
}

const MAX_TOASTS = 3;
const TOAST_EXIT_MS = 170;

function applyThemeToDom(next: ThemeMode): void {
  const root = document.documentElement;
  root.dataset.theme = next;
  root.classList.toggle('dark', next === 'dark');
  try {
    localStorage.setItem('sentinel-theme', next);
  } catch {
    // Ignore storage errors
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', next === 'dark' ? '#0b1018' : '#e6edf6');
  }
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('sentinel-theme');
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
  } catch {
    // Ignore storage access failures in restricted contexts
  }
  return 'light';
}

function getInitialSoundMuted(): boolean {
  try {
    return localStorage.getItem('sentinel-sound-muted') === 'true';
  } catch {
    return false;
  }
}

function resolveAmbientState(data: SentinelState): AmbientState {
  const activeItems = (data.cleanup_queue ?? []).filter(
    (item) => item.review_status === 'pending' || item.review_status === 'confirm_correct'
  );
  const hasActiveP1Hazard = activeItems.some(
    (item) =>
      (item.category === 'flammable' && item.hazard_score > 6.0) ||
      item.flags.includes('exit_obstruction')
  );
  if (
    data.sound_alert_active ||
    hasActiveP1Hazard ||
    (data.priority === 'P1_FLAMMABLE' && data.v3_state !== 'CLEAR')
  ) {
    return 'p1';
  }

  const v3 = data.v3_state;
  if (
    v3 === 'UNREADABLE' ||
    v3 === 'UNKNOWN_SPOT' ||
    v3 === 'MISALIGNED' ||
    v3 === 'UNKNOWN_OBJ' ||
    data.state === 'UNREADABLE' ||
    data.state === 'MISALIGNED' ||
    data.priority === 'P3_REVIEW'
  ) {
    return 'review';
  }

  if (
    v3 === 'DETECTED' ||
    v3 === 'NO_REF' ||
    data.state === 'CHECKING' ||
    data.state === 'BLOCKED' ||
    data.state === 'NO_REF' ||
    data.priority === 'P2_OBSTACLE'
  ) {
    return 'warn';
  }

  return 'clear';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [role="textbox"], [role="combobox"]'));
}

function isInteractiveOrEditableTarget(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="radio"], [role="slider"], [role="checkbox"], [role="menuitem"], [role="listbox"]'
    )
  );
}

function isAuthError(res: ActionResult): boolean {
  const status = res.error?.status;
  const code = (res.error?.code ?? '').toLowerCase();
  return status === 401 || code === 'auth_required' || code === 'unauthorized';
}

/**
 * Plays a crisp two-tone local alert chime via Web Audio API
 * (100% offline, zero external media files).
 */
function playAlarmSiren(ctxRef: { current: AudioContext | null }): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      ctxRef.current = new AudioCtx();
    }
    const ctx = ctxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    // Fire-alarm style siren, ~3 s: three rising/falling "wails" (sawtooth through a
    // low-pass for a horn-like body, plus a square an octave up for bite), then two
    // sharp high beeps. Loud enough to notice across a corridor, short enough not to annoy.
    const now = ctx.currentTime + 0.02;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.linearRampToValueAtTime(0.32, now + 0.05);
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 3200;
    tone.Q.value = 0.7;
    tone.connect(out);
    out.connect(ctx.destination);

    const WAILS = 3;
    const WAIL_SEC = 0.75;
    const lo = 620;
    const hi = 1320;
    const body = ctx.createOscillator();
    body.type = 'sawtooth';
    const bite = ctx.createOscillator();
    bite.type = 'square';
    const biteGain = ctx.createGain();
    biteGain.gain.value = 0.18;
    body.connect(tone);
    bite.connect(biteGain).connect(tone);
    for (let i = 0; i < WAILS; i += 1) {
      const t0 = now + i * WAIL_SEC;
      body.frequency.setValueAtTime(lo, t0);
      body.frequency.linearRampToValueAtTime(hi, t0 + WAIL_SEC * 0.55);
      body.frequency.linearRampToValueAtTime(lo, t0 + WAIL_SEC);
      bite.frequency.setValueAtTime(lo * 2, t0);
      bite.frequency.linearRampToValueAtTime(hi * 2, t0 + WAIL_SEC * 0.55);
      bite.frequency.linearRampToValueAtTime(lo * 2, t0 + WAIL_SEC);
    }
    const sirenEnd = now + WAILS * WAIL_SEC;
    body.start(now);
    bite.start(now);
    body.stop(sirenEnd);
    bite.stop(sirenEnd);

    // Two attention beeps after the siren.
    for (const [offset, freq] of [
      [0.08, 1760],
      [0.3, 1760],
    ] as const) {
      const t0 = sirenEnd + offset;
      const beep = ctx.createOscillator();
      beep.type = 'square';
      beep.frequency.setValueAtTime(freq, t0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.5, t0 + 0.01);
      g.gain.setValueAtTime(0.5, t0 + 0.13);
      g.gain.linearRampToValueAtTime(0.0001, t0 + 0.16);
      beep.connect(g).connect(tone);
      beep.start(t0);
      beep.stop(t0 + 0.18);
    }
    out.gain.setValueAtTime(0.32, sirenEnd + 0.5);
    out.gain.linearRampToValueAtTime(0.0001, sirenEnd + 0.6);
  } catch {
    // Gracefully ignore audio errors in restricted / headless browsers
  }
}

function getToneBg(tone: ToastTone): string {
  switch (tone) {
    case 'success':
      return 'var(--sem-clear-solid)';
    case 'warn':
      return 'var(--sem-warn-solid)';
    case 'error':
      return 'var(--sem-danger-solid)';
    default:
      return 'var(--action-primary-bg)';
  }
}

function getToneFg(tone: ToastTone): string {
  return tone === 'info' ? 'var(--action-primary-fg)' : '#ffffff';
}

function ToastBadge({ kind, tone }: { kind: ToastKind; tone: ToastTone }) {
  const icon = (() => {
    switch (kind) {
      case 'capture':
        return <Camera className="h-3 w-3" strokeWidth={2.2} />;
      case 'torque':
        return <Power className="h-3 w-3" strokeWidth={2.2} />;
      case 'pose':
        return <BookmarkCheck className="h-3 w-3" strokeWidth={2.2} />;
      case 'zone':
        return <Scan className="h-3 w-3" strokeWidth={2.2} />;
      case 'patrol_on':
        return <Play className="h-2.5 w-2.5 fill-current" />;
      case 'patrol_off':
        return <Pause className="h-2.5 w-2.5 fill-current" />;
      case 'scenario':
        return <Layers className="h-3 w-3" strokeWidth={2.2} />;
      case 'locale':
        return <Globe className="h-3 w-3" strokeWidth={2.2} />;
      case 'stage':
        return <Presentation className="h-3 w-3" strokeWidth={2.2} />;
      case 'round':
        return <FastForward className="h-3 w-3" strokeWidth={2.2} />;
      case 'cleanup':
        return <CheckCircle2 className="h-3 w-3" strokeWidth={2.2} />;
      case 'recognition':
        return <SlidersHorizontal className="h-3 w-3" strokeWidth={2.2} />;
      case 'chime_on':
        return <Bell className="h-3 w-3" strokeWidth={2.2} />;
      case 'chime_off':
        return <BellOff className="h-3 w-3" strokeWidth={2.2} />;
      case 'warn':
        return <AlertTriangle className="h-3 w-3" strokeWidth={2.2} />;
      case 'error':
        return <AlertCircle className="h-3 w-3" strokeWidth={2.2} />;
    }
  })();

  return (
    <span
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
      style={{
        backgroundColor: getToneBg(tone),
        color: getToneFg(tone),
      }}
      aria-hidden="true"
    >
      {icon}
    </span>
  );
}

const LINK_BANNER_DELAY_MS = 3000;

export function App() {
  const { locale, toggleLocale, t, spotLabel } = useLocale();
  const { data, overlay, setOverlay, streamUrl, actions, linkLost } = useSentinel();
  // The banner waits a moment: a link that comes back within LINK_BANNER_DELAY_MS
  // (a tab back from the background, a hotspot hiccup) never flashes "disconnected".
  const [linkBanner, setLinkBanner] = useState(false);
  useEffect(() => {
    if (!linkLost) {
      setLinkBanner(false);
      return;
    }
    const id = window.setTimeout(() => setLinkBanner(true), LINK_BANNER_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [linkLost]);
  const { isWriteLocked, modalOpen: authModalOpen, openSignIn } = useAuth();
  const reducedMotion = useReducedMotion();

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [projectorMode, setProjectorMode] = useState(false);
  const [stageControlsOpen, setStageControlsOpen] = useState(false);
  const [gimbalAimOpen, setGimbalAimOpen] = useState(false);
  const [aimTransitioned, setAimTransitioned] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [calibrationMounted, setCalibrationMounted] = useState(false);
  const [soundMuted, setSoundMuted] = useState<boolean>(getInitialSoundMuted);
  const [toasts, setToasts] = useState<ToastDescriptor[]>([]);

  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const toastExitTimersRef = useRef<Map<number, number>>(new Map());
  const asideRef = useRef<HTMLElement | null>(null);
  const themeSwitchTokenRef = useRef(0);
  const ownsThemeSwitchRef = useRef(false);
  const stageMorphTokenRef = useRef(0);
  const ownsStageMorphRef = useRef(false);
  const asideMorphTokenRef = useRef(0);
  const ownsAsideMorphRef = useRef(false);
  const toastSeqRef = useRef(0);
  const lastToastDedupRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const audioCtxRef = useRef<AudioContext | null>(null);
  const prevSoundAlertRef = useRef<boolean>(false);
  const prevAlertRoundRef = useRef<number>(0);

  // Latest-state ref keeps callbacks & global keydown handler completely stable across 5-20Hz ticks
  const latestRef = useRef({
    data,
    locale,
    theme,
    projectorMode,
    gimbalAimOpen,
    calibrationOpen,
    authModalOpen,
    isWriteLocked,
    reducedMotion,
  });

  useEffect(() => {
    latestRef.current = {
      data,
      locale,
      theme,
      projectorMode,
      gimbalAimOpen,
      calibrationOpen,
      authModalOpen,
      isWriteLocked,
      reducedMotion,
    };
  }, [
    data,
    locale,
    theme,
    projectorMode,
    gimbalAimOpen,
    calibrationOpen,
    authModalOpen,
    isWriteLocked,
    reducedMotion,
  ]);

  const ambientState = useMemo(() => resolveAmbientState(data), [data]);

  const activeSpot = useMemo(
    () => data.presets.find((p) => p.id === data.active_spot_id) ?? null,
    [data.presets, data.active_spot_id]
  );

  const hasDetectorBanner = Boolean(
    data.gimbal_unavailable ||
      (data.detector &&
        data.connection !== 'standalone_demo' &&
        (data.detector.fallback_reason ||
          (data.detector.kind === 'ultralytics' && data.detector.people_masking === false)))
  );

  // Sync document title to active locale (Section 2 monster maker brand)
  useEffect(() => {
    document.title =
      locale === 'zh'
        ? 'Burn List · 楼道易燃物巡检 · monster maker'
        : 'Burn List · Corridor Flammable Patrol · monster maker';
  }, [locale]);

  // Sync theme to <html data-theme="..." class="dark?"> & <meta name="theme-color">
  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  // Persist chime mute preference
  useEffect(() => {
    try {
      localStorage.setItem('sentinel-sound-muted', soundMuted ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  }, [soundMuted]);

  // Unlock AudioContext cleanly on first user gesture
  useEffect(() => {
    const unlock = () => {
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  // Clean up pending toast timers & any active theme-switch attribute on unmount
  useEffect(() => {
    const timers = toastTimersRef.current;
    const exitTimers = toastExitTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
      exitTimers.forEach((timerId) => window.clearTimeout(timerId));
      exitTimers.clear();
      if (ownsThemeSwitchRef.current) {
        ownsThemeSwitchRef.current = false;
        delete document.documentElement.dataset.themeSwitch;
      }
      if (ownsStageMorphRef.current) {
        ownsStageMorphRef.current = false;
        if (document.documentElement.dataset.pageMorph === 'stage') {
          delete document.documentElement.dataset.pageMorph;
        }
      }
      if (ownsAsideMorphRef.current) {
        ownsAsideMorphRef.current = false;
        if (document.documentElement.dataset.pageMorph === 'aside') {
          delete document.documentElement.dataset.pageMorph;
        }
      }
    };
  }, []);

  const dismissToast = useCallback((id: number) => {
    const liveTimer = toastTimersRef.current.get(id);
    if (liveTimer !== undefined) {
      window.clearTimeout(liveTimer);
      toastTimersRef.current.delete(id);
    }

    // Honor prefers-reduced-motion: 0ms unmount so no ghost pointer-events layer blocks clicks
    if (latestRef.current.reducedMotion) {
      const existingExit = toastExitTimersRef.current.get(id);
      if (existingExit !== undefined) {
        window.clearTimeout(existingExit);
        toastExitTimersRef.current.delete(id);
      }
      setToasts((prev) => prev.filter((item) => item.id !== id));
      return;
    }

    setToasts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, exiting: true } : item))
    );

    if (toastExitTimersRef.current.has(id)) return;
    const exitTimer = window.setTimeout(() => {
      toastExitTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, TOAST_EXIT_MS);
    toastExitTimersRef.current.set(id, exitTimer);
  }, []);

  const pauseToast = useCallback((id: number) => {
    const liveTimer = toastTimersRef.current.get(id);
    if (liveTimer !== undefined) {
      window.clearTimeout(liveTimer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const resumeToast = useCallback(
    (id: number, tone: ToastTone) => {
      if (toastTimersRef.current.has(id) || toastExitTimersRef.current.has(id)) return;
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        dismissToast(id);
      }, tone === 'error' || tone === 'warn' ? 2400 : 1600);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  const pushToast = useCallback(
    (entry: { kind: ToastKind; tone: ToastTone; zh: string; en: string }) => {
      const now = Date.now();
      const dedupKey = `${entry.tone}:${entry.en}`;
      if (
        (entry.tone === 'error' || entry.tone === 'warn') &&
        lastToastDedupRef.current.key === dedupKey &&
        now - lastToastDedupRef.current.at < 1500
      ) {
        return;
      }
      lastToastDedupRef.current = { key: dedupKey, at: now };

      toastSeqRef.current += 1;
      const id = toastSeqRef.current;
      const durationMs = entry.tone === 'error' || entry.tone === 'warn' ? 4200 : 2800;

      setToasts((prev) => {
        const next: ToastDescriptor[] = [...prev, { id, ...entry, exiting: false }];
        if (next.length > MAX_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_TOASTS);
          evicted.forEach((old) => {
            const tId = toastTimersRef.current.get(old.id);
            if (tId !== undefined) {
              window.clearTimeout(tId);
              toastTimersRef.current.delete(old.id);
            }
            const eId = toastExitTimersRef.current.get(old.id);
            if (eId !== undefined) {
              window.clearTimeout(eId);
              toastExitTimersRef.current.delete(old.id);
            }
          });
          return next.slice(next.length - MAX_TOASTS);
        }
        return next;
      });

      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        dismissToast(id);
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  const reportActionFailure = useCallback(
    (res: ActionResult) => {
      if (res.ok || isAuthError(res)) {
        // On 401, AuthContext opens AdminAuth cleanly without toast spam
        return;
      }
      const status = res.error?.status ?? 0;
      const tone: ToastTone =
        status === 403 || status === 409 || status === 422 ? 'warn' : 'error';
      pushToast({
        kind: tone === 'warn' ? 'warn' : 'error',
        tone,
        zh: localizeBackendError(res.error, 'zh'),
        en: localizeBackendError(res.error, 'en'),
      });
    },
    [pushToast]
  );

  // Trigger local two-tone chime when sound_alert_active rises or escalates on a new round
  useEffect(() => {
    const active = Boolean(data.sound_alert_active);
    const currentRound = data.patrol_round ?? 1;
    const risingEdge = active && !prevSoundAlertRef.current;
    const roundEscalation = active && currentRound > prevAlertRoundRef.current;

    if ((risingEdge || roundEscalation) && !soundMuted) {
      playAlarmSiren(audioCtxRef);
      prevAlertRoundRef.current = currentRound;
    } else if (!active) {
      prevAlertRoundRef.current = 0;
    }

    prevSoundAlertRef.current = active;
  }, [data.sound_alert_active, data.patrol_round, soundMuted]);

  // Two-phase data-theme-switch="prep" -> "swap" circular View-Transition reveal from toggle origin
  const handleToggleTheme = useCallback((event?: MouseEvent<HTMLButtonElement>) => {
    const next: ThemeMode = latestRef.current.theme === 'light' ? 'dark' : 'light';
    const root = document.documentElement;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => {
        ready: Promise<void>;
        finished: Promise<void>;
      };
    };

    if (latestRef.current.reducedMotion || typeof doc.startViewTransition !== 'function') {
      applyThemeToDom(next);
      setTheme(next);
      return;
    }

    const rect = event?.currentTarget?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
    const y = rect ? rect.top + rect.height / 2 : 26;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    if (ownsStageMorphRef.current) {
      stageMorphTokenRef.current += 1;
      ownsStageMorphRef.current = false;
      if (root.dataset.pageMorph === 'stage') {
        delete root.dataset.pageMorph;
      }
    }
    if (ownsAsideMorphRef.current) {
      asideMorphTokenRef.current += 1;
      ownsAsideMorphRef.current = false;
      if (root.dataset.pageMorph === 'aside') {
        delete root.dataset.pageMorph;
      }
    }

    const token = ++themeSwitchTokenRef.current;
    ownsThemeSwitchRef.current = true;
    root.dataset.themeSwitch = 'prep';

    try {
      const vt = doc.startViewTransition(() => {
        root.dataset.themeSwitch = 'swap';
        applyThemeToDom(next);
        flushSync(() => {
          setTheme(next);
        });
      });

      vt.ready
        .then(() => {
          if (themeSwitchTokenRef.current !== token) return;
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${endRadius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: 560,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)',
            }
          );
        })
        .catch(() => {
          // Transition skipped or superseded
        });

      vt.finished
        .finally(() => {
          if (themeSwitchTokenRef.current === token) {
            ownsThemeSwitchRef.current = false;
            delete root.dataset.themeSwitch;
          }
        })
        .catch(() => {
          // Already cleaned up
        });
    } catch {
      if (themeSwitchTokenRef.current === token) {
        ownsThemeSwitchRef.current = false;
        delete root.dataset.themeSwitch;
      }
      applyThemeToDom(next);
      setTheme(next);
    }
  }, []);

  const handleToggleSoundMuted = useCallback(() => {
    setSoundMuted((prev) => {
      const nextMuted = !prev;
      pushToast(
        nextMuted
          ? {
              kind: 'chime_off',
              tone: 'info',
              zh: '当场响铃提醒已静音',
              en: 'Alert chime muted',
            }
          : {
              kind: 'chime_on',
              tone: 'warn',
              zh: '当场响铃提醒已开启（连续 ≥2 轮且分 > 6 触发）',
              en: 'Alert chime enabled (≥2 rounds & score > 6)',
            }
      );
      return nextMuted;
    });
  }, [pushToast]);

  const commitProjectorMode = useCallback((next: boolean) => {
    if (next === latestRef.current.projectorMode) return;
    latestRef.current.projectorMode = next;

    const applyFallback = () => {
      startTransition(() => {
        setProjectorMode(next);
        if (next) {
          setStageControlsOpen(false);
        }
      });
    };

    const root = document.documentElement;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => {
        finished: Promise<void>;
      };
    };

    const otherTransitionActive =
      Boolean(root.dataset.themeSwitch) ||
      (Boolean(root.dataset.pageMorph) && !ownsStageMorphRef.current);

    if (
      latestRef.current.reducedMotion ||
      typeof doc.startViewTransition !== 'function' ||
      otherTransitionActive
    ) {
      applyFallback();
      return;
    }

    const token = ++stageMorphTokenRef.current;
    ownsStageMorphRef.current = true;
    root.dataset.pageMorph = 'stage';

    try {
      const vt = doc.startViewTransition(() => {
        flushSync(() => {
          setProjectorMode(next);
          if (next) {
            setStageControlsOpen(false);
          }
        });
      });

      vt.finished
        .finally(() => {
          if (stageMorphTokenRef.current === token) {
            ownsStageMorphRef.current = false;
            if (root.dataset.pageMorph === 'stage') {
              delete root.dataset.pageMorph;
            }
          }
        })
        .catch(() => {
          // Transition skipped or superseded
        });
    } catch {
      if (stageMorphTokenRef.current === token) {
        ownsStageMorphRef.current = false;
        if (root.dataset.pageMorph === 'stage') {
          delete root.dataset.pageMorph;
        }
      }
      applyFallback();
    }
  }, []);

  const handleToggleProjector = useCallback(() => {
    commitProjectorMode(!latestRef.current.projectorMode);
  }, [commitProjectorMode]);

  const commitGimbalAim = useCallback((next: boolean) => {
    if (next === latestRef.current.gimbalAimOpen) return;
    latestRef.current.gimbalAimOpen = next;

    const scrollForAim = () => {
      if (!next || typeof window === 'undefined') return;
      const behavior: ScrollBehavior = latestRef.current.reducedMotion ? 'auto' : 'smooth';
      if (window.innerWidth >= 1024) {
        if (window.scrollY > 120) {
          window.scrollTo({ top: 0, behavior });
        }
      } else {
        window.requestAnimationFrame(() => {
          asideRef.current?.scrollIntoView({ behavior, block: 'nearest' });
        });
      }
    };

    const root = document.documentElement;
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => {
        finished: Promise<void>;
      };
    };

    const otherTransitionActive =
      Boolean(root.dataset.themeSwitch) ||
      (Boolean(root.dataset.pageMorph) && !ownsAsideMorphRef.current);

    if (
      latestRef.current.reducedMotion ||
      typeof doc.startViewTransition !== 'function' ||
      otherTransitionActive
    ) {
      setAimTransitioned(true);
      setGimbalAimOpen(next);
      scrollForAim();
      return;
    }

    const token = ++asideMorphTokenRef.current;
    ownsAsideMorphRef.current = true;
    root.dataset.pageMorph = 'aside';

    try {
      const vt = doc.startViewTransition(() => {
        flushSync(() => {
          setAimTransitioned(false);
          setGimbalAimOpen(next);
        });
      });

      vt.finished
        .finally(() => {
          if (asideMorphTokenRef.current === token) {
            ownsAsideMorphRef.current = false;
            if (root.dataset.pageMorph === 'aside') {
              delete root.dataset.pageMorph;
            }
          }
          scrollForAim();
        })
        .catch(() => {
          // Transition skipped or superseded
        });
    } catch {
      if (asideMorphTokenRef.current === token) {
        ownsAsideMorphRef.current = false;
        if (root.dataset.pageMorph === 'aside') {
          delete root.dataset.pageMorph;
        }
      }
      setAimTransitioned(true);
      setGimbalAimOpen(next);
      scrollForAim();
    }
  }, []);

  const handleToggleGimbalAim = useCallback(() => {
    commitGimbalAim(!latestRef.current.gimbalAimOpen);
  }, [commitGimbalAim]);

  const handleCloseGimbalAim = useCallback(() => {
    commitGimbalAim(false);
  }, [commitGimbalAim]);

  const handleOpenCalibration = useCallback(() => {
    setCalibrationMounted(true);
    setCalibrationOpen(true);
  }, []);

  const handleCloseCalibration = useCallback(() => {
    setCalibrationOpen(false);
  }, []);

  const handleCaptureReference = useCallback(async (): Promise<ActionResult> => {
    const snap = latestRef.current;
    if (snap.isWriteLocked) {
      openSignIn(
        snap.locale === 'zh'
          ? '请先登录管理员账号以采集空楼道基准图'
          : 'Sign in as admin to capture a corridor baseline',
        () => void handleCaptureReference()
      );
      return {
        ok: false,
        error: { status: 401, code: 'auth_required', message: 'Admin sign-in required' },
      };
    }

    const res = await actions.captureReference();
    if (!res.ok) {
      reportActionFailure(res);
      return res;
    }

    const curData = latestRef.current.data;
    const spot = curData.presets.find((p) => p.id === curData.active_spot_id);
    const zhSpot = spot ? `${spot.id} · ${formatSpotLabel(spot.name, 'zh')}` : curData.active_spot_id;
    const enSpot = spot ? `${spot.id} · ${formatSpotLabel(spot.name, 'en')}` : curData.active_spot_id;

    pushToast({
      kind: 'capture',
      tone: 'success',
      zh: `已采集空楼道基准图 · ${zhSpot}`,
      en: `Baseline captured · ${enSpot}`,
    });
    return res;
  }, [actions, openSignIn, pushToast, reportActionFailure]);

  const handleAdvanceRound = useCallback(async (): Promise<ActionResult> => {
    const snap = latestRef.current;
    if (snap.isWriteLocked) {
      openSignIn(
        snap.locale === 'zh'
          ? '请先登录管理员账号以推进巡查轮次'
          : 'Sign in as admin to advance the patrol round',
        () => void handleAdvanceRound()
      );
      return {
        ok: false,
        error: { status: 401, code: 'auth_required', message: 'Admin sign-in required' },
      };
    }

    const nextRound = (snap.data.patrol_round ?? 1) + 1;
    const res = await actions.advanceRound();
    if (!res.ok) {
      reportActionFailure(res);
      return res;
    }

    pushToast({
      kind: 'round',
      tone: 'warn',
      zh: `已推进至第 ${nextRound} 轮巡查`,
      en: `Advanced to patrol Round ${nextRound}`,
    });
    return res;
  }, [actions, openSignIn, pushToast, reportActionFailure]);

  const handleCleanupAction = useCallback(
    async (itemId: string, action: CleanupAction): Promise<ActionResult> => {
      const res = await actions.reviewCleanupItem(itemId, action);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      const labelMap: Record<CleanupAction, { zh: string; en: string }> = {
        confirm_correct: { zh: '已核实识别正确', en: 'Verified accurate' },
        mark_wrong: { zh: '已记录认错并归档', en: 'Marked incorrect & archived' },
        new_facility: {
          zh: '已标记新设施并更新基准图',
          en: 'Marked new facility · Baseline updated',
        },
        mark_cleared: { zh: '已标记清理完成', en: 'Marked cleared' },
      };
      const entry = labelMap[action];
      pushToast({ kind: 'cleanup', tone: 'success', zh: entry.zh, en: entry.en });
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleUpdateRecognitionConfig = useCallback(
    async (patch: RecognitionConfigPatch): Promise<ActionResult> => {
      const res = await actions.updateRecognitionConfig(patch);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      if (patch.mode) {
        const modeMap = {
          aruco: { zh: 'ArUco 0-1-2', en: 'ArUco 0-1-2' },
          orb: { zh: 'ORB 特征匹配', en: 'ORB Keypoints' },
          auto: { zh: '自动（ArUco / ORB）', en: 'Auto (ArUco / ORB)' },
        }[patch.mode];
        pushToast({
          kind: 'recognition',
          tone: 'info',
          zh: `认地点模式 · ${modeMap.zh}`,
          en: `Spot recognition · ${modeMap.en}`,
        });
      } else if (typeof patch.repeat_threshold === 'number') {
        pushToast({
          kind: 'recognition',
          tone: 'info',
          zh: `反复堆放门槛已设为 ${patch.repeat_threshold} 次`,
          en: `Repeat-dumping threshold set to ${patch.repeat_threshold}×`,
        });
      }
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleSetTorque = useCallback(
    async (enabled: boolean): Promise<ActionResult> => {
      const res = await actions.setTorque(enabled);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      pushToast({
        kind: 'torque',
        tone: enabled ? 'success' : 'warn',
        zh: enabled ? 'STS3215 舵机扭矩已开启' : 'STS3215 扭矩已释放（可手调）',
        en: enabled ? 'STS3215 torque engaged' : 'STS3215 torque released (freewheel)',
      });
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleSavePose = useCallback(
    async (spotId: string): Promise<ActionResult> => {
      const res = await actions.savePresetPose(spotId);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      const target = latestRef.current.data.presets.find((p) => p.id === spotId);
      const zhLabel = target ? `${target.id} · ${formatSpotLabel(target.name, 'zh')}` : spotId;
      const enLabel = target ? `${target.id} · ${formatSpotLabel(target.name, 'en')}` : spotId;

      pushToast({
        kind: 'pose',
        tone: 'success',
        zh: `已记录云台点位 · ${zhLabel}`,
        en: `Preset pose saved · ${enLabel}`,
      });
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleAddSpot = useCallback(
    async (name: string, locationCoeff: number): Promise<ActionResult> => {
      const res = await actions.addSpot(name, locationCoeff);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }
      pushToast({ kind: 'pose', tone: 'success', zh: '已在当前云台位置添加点位', en: 'Spot added at the current gimbal pose' });
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleDeleteSpot = useCallback(
    async (spotId: string): Promise<ActionResult> => {
      const res = await actions.deleteSpot(spotId);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }
      pushToast({ kind: 'pose', tone: 'success', zh: `已删除点位 ${spotId}`, en: `Spot ${spotId} removed` });
      return res;
    },
    [actions, pushToast, reportActionFailure]
  );

  const handleTogglePatrol = useCallback(
    async (running: boolean): Promise<ActionResult> => {
      const snap = latestRef.current;
      if (snap.isWriteLocked) {
        openSignIn(
          snap.locale === 'zh'
            ? '请先登录管理员账号以启停自动巡查'
            : 'Sign in as admin to start or pause auto-patrol',
          () => void handleTogglePatrol(running)
        );
        return {
          ok: false,
          error: { status: 401, code: 'auth_required', message: 'Admin sign-in required' },
        };
      }

      // Sequential mode switch avoids firing two concurrent 401/control POSTs
      if (running && snap.data.mode !== 'patrol') {
        const modeRes = await actions.setMode('patrol');
        if (!modeRes.ok) {
          reportActionFailure(modeRes);
          return modeRes;
        }
      }

      const res = await actions.togglePatrol(running);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      pushToast({
        kind: running ? 'patrol_on' : 'patrol_off',
        tone: running ? 'success' : 'info',
        zh: running ? '多点位自动巡查已启动' : '自动巡查已暂停',
        en: running ? 'Auto-patrol started' : 'Auto-patrol paused',
      });
      return res;
    },
    [actions, openSignIn, pushToast, reportActionFailure]
  );

  const handleSelectScenario = useCallback(
    async (scenario: SimScenario): Promise<ActionResult> => {
      const snap = latestRef.current;
      if (snap.isWriteLocked && snap.data.connection !== 'standalone_demo') {
        openSignIn(
          snap.locale === 'zh'
            ? '请先登录管理员账号以切换仿真场景'
            : 'Sign in as admin to switch simulation scenarios',
          () => void handleSelectScenario(scenario)
        );
        return {
          ok: false,
          error: { status: 401, code: 'auth_required', message: 'Admin sign-in required' },
        };
      }

      const res = await actions.setSimScenario(scenario);
      if (!res.ok) {
        reportActionFailure(res);
        return res;
      }

      const spec = getScenarioSpec(scenario);
      pushToast({
        kind: 'scenario',
        tone: 'info',
        zh: `已切换仿真场景 · ${spec.zhLabel}`,
        en: `Sim scenario · ${spec.enLabel}`,
      });
      return res;
    },
    [actions, openSignIn, pushToast, reportActionFailure]
  );

  const handleGotoPreset = useCallback(
    async (spotId: string): Promise<ActionResult> => {
      const res = await actions.gotoPreset(spotId);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleSetMode = useCallback(
    async (mode: SystemMode): Promise<ActionResult> => {
      const res = await actions.setMode(mode);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleMoveGimbal = useCallback(
    async (yaw?: number, pitch?: number): Promise<ActionResult> => {
      const res = await actions.moveGimbal(yaw, pitch);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleJogGimbal = useCallback(
    async (dy: number, dp: number): Promise<ActionResult> => {
      const res = await actions.jogGimbal(dy, dp);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleCenterGimbal = useCallback(async (): Promise<ActionResult> => {
    const res = await actions.centerGimbal();
    if (!res.ok) {
      reportActionFailure(res);
    }
    return res;
  }, [actions, reportActionFailure]);

  const handleUpdatePid = useCallback(
    async (patch: Partial<PidConfig>): Promise<ActionResult> => {
      const res = await actions.updatePid(patch);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleUpdateThresholds = useCallback(
    async (patch: Partial<ThresholdConfig>): Promise<ActionResult> => {
      const res = await actions.updateThresholds(patch);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  const handleReviewIncident = useCallback(
    async (id: string, action: ReviewAction): Promise<ActionResult> => {
      const res = await actions.reviewIncident(id, action);
      if (!res.ok) {
        reportActionFailure(res);
      }
      return res;
    },
    [actions, reportActionFailure]
  );

  // Keyboard gimbal jog: WASD / arrow keys (Shift = 3x step). Held keys repeat, but a
  // new step is only sent once the previous one answered (and at most every 120 ms).
  const jogInFlightRef = useRef(false);
  const lastJogAtRef = useRef(0);
  const keyboardJog = useCallback(
    (dy: number, dp: number) => {
      const snap = latestRef.current;
      if (snap.isWriteLocked) {
        openSignIn(
          snap.locale === 'zh' ? '请先登录管理员账号再用键盘控制云台' : 'Sign in as admin to steer the gimbal with the keyboard'
        );
        return;
      }
      const now = performance.now();
      if (jogInFlightRef.current || now - lastJogAtRef.current < 120) return;
      jogInFlightRef.current = true;
      lastJogAtRef.current = now;
      void handleJogGimbal(dy, dp).finally(() => {
        jogInFlightRef.current = false;
      });
    },
    [handleJogGimbal, openSignIn]
  );

  // Global keyboard shortcuts (mounted ONCE; reads latestRef so 5-20Hz telemetry never rebinds):
  // Space -> patrol toggle (never hijacks focused controls), N -> +1 round (sim), R -> capture baseline,
  // G -> toggle side-by-side Live Gimbal Aim Studio, M -> mute chime, P -> stage mode, L -> language,
  // 1-8 -> sim scenarios, Escape -> close Live Gimbal Aim / exit stage
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const snap = latestRef.current;
      const modalActive =
        isAnyModalOpen() || snap.calibrationOpen || snap.authModalOpen;

      if (event.key === 'Escape') {
        // Let active modals handle Escape without bleeding into Aim Studio or Stage Mode
        if (modalActive) return;
        if (snap.gimbalAimOpen) {
          handleCloseGimbalAim();
          return;
        }
        if (snap.projectorMode) {
          commitProjectorMode(false);
          pushToast({
            kind: 'stage',
            tone: 'info',
            zh: '已返回标准控制台',
            en: 'Returned to standard console',
          });
        }
        return;
      }

      // Suppress all shortcuts while any modal is open or typing in an input
      if (modalActive || isEditableTarget(event.target)) return;

      if (event.code === 'Space' || event.key === ' ') {
        // WCAG 2.1.1: never hijack Space on focused buttons, switches, tabs, radios, sliders, or links
        if (isInteractiveOrEditableTarget(event.target)) return;
        event.preventDefault();
        void handleTogglePatrol(!snap.data.patrol_running);
        return;
      }

      const key = event.key.toLowerCase();

      // WASD / arrows steer the gimbal (not while a slider, select, radio or tab has focus:
      // arrows belong to that control there).
      const JOG_KEYS: Record<string, [number, number]> = {
        arrowleft: [-1, 0], a: [-1, 0],
        arrowright: [1, 0], d: [1, 0],
        arrowup: [0, 1], w: [0, 1],
        arrowdown: [0, -1], s: [0, -1],
      };
      const jog = JOG_KEYS[key];
      if (jog) {
        const el = event.target as HTMLElement | null;
        const role = el?.getAttribute?.('role') ?? '';
        const ownsArrows =
          el instanceof HTMLSelectElement ||
          (el instanceof HTMLInputElement && el.type === 'range') ||
          ['slider', 'radio', 'tab', 'listbox', 'option', 'menuitem', 'spinbutton'].includes(role);
        if (!(key.startsWith('arrow') && ownsArrows)) {
          event.preventDefault();
          const step = JOG_STEP * (event.shiftKey ? 3 : 1);
          keyboardJog(jog[0] * step, jog[1] * step);
          return;
        }
      }

      if (key === 'g') {
        event.preventDefault();
        handleToggleGimbalAim();
        return;
      }

      if (key === 'r') {
        event.preventDefault();
        void handleCaptureReference();
        return;
      }

      // Manual round advance is a demo aid; on real hardware rounds only advance on a real revisit.
      if (key === 'n' && snap.data.connection !== 'live_hardware') {
        event.preventDefault();
        void handleAdvanceRound();
        return;
      }

      if (key === 'm') {
        event.preventDefault();
        handleToggleSoundMuted();
        return;
      }

      if (key === 'p') {
        event.preventDefault();
        handleToggleProjector();
        return;
      }

      if (key === 'l') {
        event.preventDefault();
        const nextLocale = snap.locale === 'zh' ? 'en' : 'zh';
        toggleLocale();
        pushToast({
          kind: 'locale',
          tone: 'info',
          zh: nextLocale === 'zh' ? '已切换至简体中文' : '已切换至英文界面',
          en: nextLocale === 'zh' ? 'Switched to Simplified Chinese' : 'Switched to English',
        });
        return;
      }

      if (key >= '1' && key <= '8') {
        const spec = SCENARIO_BY_HOTKEY[key];
        if (spec && snap.data.connection !== 'live_hardware') {
          event.preventDefault();
          void handleSelectScenario(spec.id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    commitProjectorMode,
    handleAdvanceRound,
    handleCaptureReference,
    handleCloseGimbalAim,
    handleSelectScenario,
    handleToggleGimbalAim,
    handleTogglePatrol,
    handleToggleProjector,
    handleToggleSoundMuted,
    keyboardJog,
    pushToast,
    toggleLocale,
  ]);

  const hostLabel = formatHostPlatform(data.gimbal.host_platform, locale);
  // The model actually loaded (file name), not a hard-coded architecture name.
  const modelPath = data.detector?.model_path ?? '';
  const modelLabel = data.detector?.simulated
    ? t('模拟检测器', 'Simulated detector')
    : modelPath
      ? (modelPath.split(/[\\/]/).pop() ?? modelPath)
      : t('未加载模型', 'No model loaded');
  // Live counts in the current frame (updates with the live detection thread).
  const liveBoxes = data.live_detection?.detections ?? data.detections ?? [];
  const liveFlammable = liveBoxes.filter((d) => d.category === 'flammable').length;
  const liveNonFlammable = liveBoxes.filter((d) => d.category === 'non_flammable').length;
  const activeSpotText = activeSpot
    ? `${activeSpot.id} · ${spotLabel(activeSpot.name)}`
    : data.active_spot_id;

  const stageGimbalOpen = !projectorMode || stageControlsOpen;

  return (
    <div
      className="sentinel-ambient-bg flex min-h-screen flex-col text-[var(--text-primary)]"
      data-sentinel-state={ambientState}
      data-projector={projectorMode ? 'true' : 'false'}
    >
      {/* Flagship 52px Apple Liquid Glass Toolbar */}
      <TopBar
        data={data}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        projectorMode={projectorMode}
        onToggleProjector={handleToggleProjector}
        soundMuted={soundMuted}
        onToggleSoundMuted={handleToggleSoundMuted}
        onPlayAlarm={() => playAlarmSiren(audioCtxRef)}
      />

      {/* Zero Pillar-Box Aspect-Coupled Persistent Bento Grid (never unmounts panels on P) */}
      <main
        className={`relative z-10 mx-auto w-full flex-1 px-3 sm:px-5 lg:px-6 ${
          projectorMode ? 'max-w-[1560px] py-3' : 'max-w-[1440px] py-3.5'
        }`}
      >
        {/* Smoothly Collapsible Provenance & Link-Lost Strips (zero 48px layout jolt) */}
        <Collapsible open={hasDetectorBanner}>
          <div className="pb-3">
            <DetectorBanner data={data} projectorMode={projectorMode} />
          </div>
        </Collapsible>

        <Collapsible open={linkBanner}>
          <div className="pb-3">
            <div
              role="status"
              className="squircle-control relative flex min-h-[36px] items-center gap-2.5 overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-card)] py-2 pl-4 pr-3.5 text-[12px] font-medium text-[var(--text-primary)]"
              style={{ boxShadow: 'var(--elev-1)' }}
            >
              <span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 w-[2.5px]"
                style={{ backgroundColor: 'var(--sem-warn-solid)' }}
              />
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: 'var(--sem-warn-solid)' }}
                aria-hidden="true"
              />
              <span className="leading-snug text-[var(--text-secondary)]">
                {t(
                  '与树莓派的连接断开，正在自动重连…（下面是断开前的最后状态，登录不受影响）',
                  'Lost the link to the Pi, reconnecting… (showing the last state; you stay signed in)'
                )}
              </span>
            </div>
          </div>
        </Collapsible>

        <div
          className={`grid grid-cols-1 gap-4 lg:items-start xl:gap-5 ${
            projectorMode
              ? data.connection === 'live_hardware'
                ? 'lg:grid-cols-[minmax(560px,min(68%,calc((100svh-204px)*4/3)))_minmax(380px,1fr)]'
                : 'lg:grid-cols-[minmax(540px,min(64%,calc((100svh-276px)*4/3)))_minmax(380px,1fr)]'
              : 'lg:grid-cols-[minmax(500px,min(58%,calc((100svh-306px)*4/3)))_minmax(390px,1fr)]'
          }`}
        >
          {/* Row 1, Col 1: Hero Corridor Vision Stage (clean single-frame optical housing) */}
          <section
            aria-label={t('通道视觉主画布', 'Corridor Vision Stage')}
            className="sentinel-stage-hero min-w-0 lg:col-start-1 lg:row-start-1"
          >
            <VisionViewport
              data={data}
              linkLost={linkLost}
              streamUrl={streamUrl}
              overlay={overlay}
              onOverlayChange={setOverlay}
              projectorMode={projectorMode}
              onCaptureRef={handleCaptureReference}
              onSelectScenario={handleSelectScenario}
              onGotoPreset={handleGotoPreset}
              onAdvanceRound={handleAdvanceRound}
              gimbalAimOpen={gimbalAimOpen}
              onToggleGimbalAim={handleToggleGimbalAim}
            />
          </section>

          {/* Col 2: Sticky Right Column — Cleanup Priority Table (permanently mounted) <-> Live Gimbal Aim Studio (G) */}
          <aside
            ref={asideRef}
            aria-label={
              gimbalAimOpen
                ? t('云台同屏瞄准控制台', 'Live Gimbal Aim Studio')
                : t(
                    '全楼统一清理顺序表与历史分析',
                    'Unified Cleanup Priority Table and History'
                  )
            }
            className={`sentinel-stage-aside flex min-w-0 flex-col lg:sticky lg:top-[64px] lg:col-start-2 lg:row-start-1 ${
              projectorMode ? '' : 'lg:row-span-2'
            }`}
          >
            {gimbalAimOpen && (
              <div
                key="gimbal-aim"
                className={aimTransitioned ? 'tab-slide-right' : undefined}
              >
                <GimbalAimSidebar
                  data={data}
                  onMoveGimbal={handleMoveGimbal}
                  onJogGimbal={handleJogGimbal}
                  onGotoPreset={handleGotoPreset}
                  onSetTorque={handleSetTorque}
                  onSavePose={handleSavePose}
                  onOpenCalibration={handleOpenCalibration}
                  onClose={handleCloseGimbalAim}
                />
              </div>
            )}
            <div
              key="ops-analytics"
              className={
                gimbalAimOpen
                  ? 'hidden'
                  : aimTransitioned
                    ? 'tab-slide-left'
                    : undefined
              }
              aria-hidden={gimbalAimOpen || undefined}
            >
              <OpsAnalytics
                data={data}
                onReviewIncident={handleReviewIncident}
                onGotoSpot={handleGotoPreset}
                onCleanupAction={handleCleanupAction}
              />
            </div>
          </aside>

          {/* Row 2: Spot Recognition & STS3215 Gimbal Controls (permanently mounted collapsible-grid for smooth P fold) */}
          <section
            aria-label={t(
              '多点位巡查与认地点控制台',
              'Spot Recognition and Patrol Controls'
            )}
            className={`min-w-0 lg:col-start-1 lg:row-start-2 ${
              projectorMode ? 'lg:col-span-2' : ''
            }`}
          >
            <Collapsible open={projectorMode}>
              <div className="mb-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => setStageControlsOpen((prev) => !prev)}
                  aria-expanded={stageControlsOpen}
                  data-glass="regular"
                  data-glass-host=""
                  className="relative inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
                >
                  <KitGlass kind="control" />
                  <span className="relative z-10 inline-flex items-center gap-1.5 px-3.5">
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {stageControlsOpen
                        ? t('收起点位与云台控制', 'Hide Spot & Gimbal Controls')
                        : t('展开点位与云台控制', 'Show Spot & Gimbal Controls')}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
                        stageControlsOpen ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </span>
                </button>
              </div>
            </Collapsible>

            <div
              key="gimbal-hud-persistent-shell"
              className={
                stageGimbalOpen
                  ? `-mx-1 px-1 pb-2 ${projectorMode ? 'animate-sentinel-fade-up' : ''}`
                  : 'hidden'
              }
              aria-hidden={!stageGimbalOpen ? true : undefined}
              inert={!stageGimbalOpen}
            >
              <GimbalHud
                  data={data}
                  onSetMode={handleSetMode}
                  onTogglePatrol={handleTogglePatrol}
                  onGotoPreset={handleGotoPreset}
                  onSavePose={handleSavePose}
                  onAddSpot={handleAddSpot}
                  onDeleteSpot={handleDeleteSpot}
                  onMoveGimbal={handleMoveGimbal}
                  onJogGimbal={handleJogGimbal}
                  onCenterGimbal={handleCenterGimbal}
                  onOpenCalibration={handleOpenCalibration}
                  onUpdatePid={handleUpdatePid}
                  onUpdateThresholds={handleUpdateThresholds}
                  onSetTorque={handleSetTorque}
                  onUpdateRecognitionConfig={handleUpdateRecognitionConfig}
                  gimbalAimOpen={gimbalAimOpen}
                  onToggleSideAim={handleToggleGimbalAim}
                />
            </div>
          </section>
        </div>
      </main>

      {/* Clean localized footer (hidden in Stage Mode) */}
      {!projectorMode && (
        <footer className="relative z-10 mt-auto border-t border-[var(--border-subtle)]">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-3 py-2.5 text-[11.5px] text-[var(--text-secondary)] sm:px-5 lg:px-6">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="font-medium text-[var(--text-primary)]">
                {t('硬件基线', 'Hardware Baseline')}
              </span>
              <span className="text-[var(--text-muted)]">
                {t(
                  `${hostLabel} · ESP32 · 2× STS3215 · USB 摄像头 · ${modelLabel} · 当前画面：易燃物 ${liveFlammable} 个、不易燃物 ${liveNonFlammable} 个`,
                  `${hostLabel} · ESP32 · 2× STS3215 · USB Camera · ${modelLabel} · In view: ${liveFlammable} flammable, ${liveNonFlammable} non-flammable`
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
              <span className="hidden items-center gap-1 md:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  Space
                </kbd>
                <span>{t('巡查', 'Patrol')}</span>
              </span>
              {data.connection !== 'live_hardware' && (
                <span className="hidden items-center gap-1 sm:inline-flex">
                  <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                    N
                  </kbd>
                  <span>{t('下一轮', 'Round')}</span>
                </span>
              )}
              <span className="hidden items-center gap-1 md:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  R
                </kbd>
                <span>{t('基准图', 'Baseline')}</span>
              </span>
              <span className="hidden items-center gap-1 sm:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  G
                </kbd>
                <span>{t('云台', 'Gimbal')}</span>
              </span>
              {data.connection !== 'live_hardware' && (
                <span className="hidden items-center gap-1 xl:inline-flex">
                  <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                    1–8
                  </kbd>
                  <span>{t('仿真', 'Sim')}</span>
                </span>
              )}
              <span className="hidden items-center gap-1 lg:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  M
                </kbd>
                <span>{t('响铃', 'Chime')}</span>
              </span>
              <span className="hidden items-center gap-1 lg:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  P
                </kbd>
                <span>{t('大屏', 'Stage')}</span>
              </span>
              <span className="hidden items-center gap-1 lg:inline-flex">
                <kbd className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                  L
                </kbd>
                <span>{t('语言', 'Lang')}</span>
              </span>
              <span className="hidden items-center gap-1.5 md:inline-flex">
                <ShieldCheck
                  className="h-3.5 w-3.5 text-[var(--sem-clear-text)]"
                  aria-hidden="true"
                />
                <span>{t('本地边缘推理', 'Local edge processing')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                <span>{activeSpotText}</span>
                <span aria-hidden="true">·</span>
                <span className="num-mono">{formatClock(data.updated_at)}</span>
              </span>
            </div>
          </div>
        </footer>
      )}

      {/* Lazy-loaded STS3215 Gimbal Calibration Modal (0 upfront chunk cost) */}
      {calibrationMounted && (
        <Suspense fallback={null}>
          <CalibrationModal
            open={calibrationOpen}
            onClose={handleCloseCalibration}
            gimbal={data.gimbal}
            onJog={handleJogGimbal}
            onCenter={handleCenterGimbal}
            onCalibrate={actions.calibrateGimbal}
          />
        </Suspense>
      )}

      {/* Max-3 Stacked Locale-Reactive Liquid Glass Toast Queue (z-[80] above modals) */}
      {toasts.length > 0 && (
        <div
          aria-label={t('系统通知', 'Notifications')}
          className="pointer-events-none fixed bottom-5 left-1/2 z-[80] flex w-[min(92vw,440px)] -translate-x-1/2 flex-col-reverse items-center gap-2"
        >
          {toasts.map((toast) => {
            const isError = toast.tone === 'error';
            const message = locale === 'zh' ? toast.zh : toast.en;
            return (
              <div
                key={toast.id}
                role={isError ? 'alert' : 'status'}
                aria-live={isError ? 'assertive' : 'polite'}
                data-glass="regular"
                data-glass-host=""
                onMouseEnter={() => pauseToast(toast.id)}
                onMouseLeave={() => resumeToast(toast.id, toast.tone)}
                className={`sentinel-dynamic-toast pointer-events-auto relative max-w-full rounded-full text-[12.5px] font-medium text-[var(--text-primary)] ${
                  toast.exiting ? 'animate-sentinel-toast-exit' : 'animate-sentinel-toast'
                }`}
              >
                <KitGlass kind="control" swell={false} pull={false} />
                <div className="relative z-10 flex items-center gap-2.5 overflow-hidden rounded-[inherit] py-2 pl-3 pr-2">
                  <ToastBadge kind={toast.kind} tone={toast.tone} />
                  <span className="min-w-0 leading-snug">{message}</span>
                  <button
                    type="button"
                    onClick={() => dismissToast(toast.id)}
                    aria-label={t('关闭通知', 'Dismiss notification')}
                    className="apple-press inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={2} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default App;
