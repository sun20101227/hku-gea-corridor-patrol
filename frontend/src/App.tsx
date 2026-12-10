import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BookmarkCheck,
  Camera,
  CheckCircle2,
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
} from 'lucide-react';
import { useLocale } from './i18n';
import { useSentinel } from './hooks/useSentinel';
import { TopBar } from './components/TopBar';
import { DetectorBanner } from './components/DetectorBanner';
import { VisionViewport } from './components/VisionViewport';
import { GimbalHud } from './components/GimbalHud';
import { CalibrationModal } from './components/CalibrationModal';
import { OpsAnalytics } from './components/OpsAnalytics';
import type {
  CleanupAction,
  RecognitionConfigPatch,
  SentinelState,
  SimScenario,
} from './types/sentinel';

type ThemeMode = 'dark' | 'light';
type AmbientState = 'clear' | 'p1' | 'warn' | 'review';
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
  | 'chime_off';

interface DynamicToastState {
  id: number;
  kind: ToastKind;
  message: string;
}

const SCENARIO_SHORTCUTS: readonly {
  key: string;
  scenario: SimScenario;
  zh: string;
  en: string;
}[] = [
  { key: '1', scenario: 'clear', zh: '通道畅通', en: 'Clear Corridor' },
  {
    key: '2',
    scenario: 'metal_chair',
    zh: '金属椅（不易燃）',
    en: 'Metal Chair (Non-Flammable)',
  },
  {
    key: '3',
    scenario: 'cardboard_boxes',
    zh: '纸箱堆（易燃）',
    en: 'Cardboard Boxes (Flammable)',
  },
  { key: '4', scenario: 'mixed_compare', zh: '同框对比', en: 'Mixed Comparison' },
  {
    key: '5',
    scenario: 'unknown_item',
    zh: '未知物（认不出）',
    en: 'Unknown Item',
  },
  { key: '6', scenario: 'occluded', zh: '挡镜头（看不清）', en: 'Lens Occluded' },
  {
    key: '7',
    scenario: 'unknown_spot',
    zh: '未知位置',
    en: 'Unknown Spot',
  },
  { key: '8', scenario: 'dim_light', zh: '低照度（看不清）', en: 'Dim Light' },
];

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
  const topItem = data.cleanup_queue?.[0];
  if (
    data.sound_alert_active ||
    (topItem && topItem.category === 'flammable' && topItem.hazard_score > 6.0) ||
    data.priority === 'P1_FLAMMABLE'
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

function formatSyncTime(iso: string): string {
  if (!iso) return '--:--:--';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '--:--:--';
  return parsed.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatHostPlatform(raw: string | undefined, locale: 'zh' | 'en'): string {
  const base = raw?.trim() || 'Raspberry Pi 5';
  if (locale === 'en') return base;
  return base
    .replace(/Windows Dev \(Sim\)/gi, 'Windows 开发仿真')
    .replace(/Simulated/gi, '仿真')
    .replace(/\(Sim\)/gi, '（仿真）');
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/**
 * Plays a crisp, refined two-tone Apple glass-bell chime via Web Audio API
 * (100% offline, zero external media files).
 */
function playTwoToneAppleChime(ctxRef: { current: AudioContext | null }): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      ctxRef.current = new AudioCtx();
    }
    const ctx = ctxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const scheduleTone = (
      freq: number,
      overtoneFreq: number,
      startOffset: number,
      duration: number,
      peakGain: number,
    ) => {
      const start = now + startOffset;
      const stop = start + duration;

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, start);
      master.gain.linearRampToValueAtTime(peakGain, start + 0.014);
      master.gain.exponentialRampToValueAtTime(0.0001, stop);
      master.connect(ctx.destination);

      const fundamental = ctx.createOscillator();
      fundamental.type = 'sine';
      fundamental.frequency.setValueAtTime(freq, start);
      fundamental.connect(master);
      fundamental.start(start);
      fundamental.stop(stop + 0.02);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.24, start);
      harmonicGain.connect(master);

      const overtone = ctx.createOscillator();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(overtoneFreq, start);
      overtone.connect(harmonicGain);
      overtone.start(start);
      overtone.stop(stop + 0.02);
    };

    // Refined E5 -> B5 ascending two-tone glass chime
    scheduleTone(659.25, 1318.5, 0.01, 0.28, 0.13);
    scheduleTone(987.77, 1975.53, 0.17, 0.44, 0.15);
  } catch {
    // Gracefully ignore audio errors in restricted / headless browsers
  }
}

function ToastBadge({ kind }: { kind: ToastKind }) {
  switch (kind) {
    case 'capture':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0A84FF] text-white">
          <Camera className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'torque':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF9F0A] text-white">
          <Power className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'pose':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#30D158] text-white">
          <BookmarkCheck className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'zone':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0A84FF] text-white">
          <Scan className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'patrol_on':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#30D158] text-white">
          <Play className="h-2.5 w-2.5 fill-current" />
        </span>
      );
    case 'patrol_off':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#8E8E93] text-white">
          <Pause className="h-2.5 w-2.5 fill-current" />
        </span>
      );
    case 'scenario':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#BF5AF2] text-white">
          <Layers className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'locale':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#5E5CE6] text-white">
          <Globe className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'stage':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0A84FF] text-white">
          <Presentation className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'round':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF9F0A] text-white">
          <FastForward className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'cleanup':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#30D158] text-white">
          <CheckCircle2 className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'recognition':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#5E5CE6] text-white">
          <SlidersHorizontal className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'chime_on':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF453A] text-white">
          <Bell className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
    case 'chime_off':
      return (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#8E8E93] text-white">
          <BellOff className="h-3 w-3" strokeWidth={2.2} />
        </span>
      );
  }
}

export function App() {
  const { locale, toggleLocale, t, spotLabel } = useLocale();
  const { data, overlay, setOverlay, streamUrl, actions } = useSentinel();

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [projectorMode, setProjectorMode] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [soundMuted, setSoundMuted] = useState<boolean>(getInitialSoundMuted);
  const [toast, setToast] = useState<DynamicToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const prevSoundAlertRef = useRef<boolean>(false);
  const prevAlertRoundRef = useRef<number>(0);

  const ambientState = useMemo(() => resolveAmbientState(data), [data]);

  const activeSpot = useMemo(
    () => data.presets.find((p) => p.id === data.active_spot_id) ?? null,
    [data.presets, data.active_spot_id],
  );

  // Sync document title to active locale (Section 2 monster maker brand)
  useEffect(() => {
    document.title =
      locale === 'zh'
        ? '楼道易燃物巡检 · monster maker · HKU GEA'
        : 'Corridor Flammable Patrol · monster maker · HKU GEA';
  }, [locale]);

  // Sync theme to <html data-theme="..." class="dark?"> & <meta name="theme-color">
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('sentinel-theme', theme);
    } catch {
      // Ignore storage errors
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#000000' : '#f5f5f7');
    }
  }, [theme]);

  // Persist chime mute preference
  useEffect(() => {
    try {
      localStorage.setItem('sentinel-sound-muted', soundMuted ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  }, [soundMuted]);

  // Unlock AudioContext cleanly on first user gesture so stage chimes never stall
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

  const showToast = useCallback((kind: ToastKind, message: string) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, kind, message });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Trigger crisp two-tone Apple chime when sound_alert_active rises (rounds >= 2 && score > 6)
  // or escalates onto a new patrol round while active
  useEffect(() => {
    const active = Boolean(data.sound_alert_active);
    const currentRound = data.patrol_round ?? 1;
    const risingEdge = active && !prevSoundAlertRef.current;
    const roundEscalation = active && currentRound > prevAlertRoundRef.current;

    if ((risingEdge || roundEscalation) && !soundMuted) {
      playTwoToneAppleChime(audioCtxRef);
      prevAlertRoundRef.current = currentRound;
    } else if (!active) {
      prevAlertRoundRef.current = 0;
    }

    prevSoundAlertRef.current = active;
  }, [data.sound_alert_active, data.patrol_round, soundMuted]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const handleToggleSoundMuted = useCallback(() => {
    setSoundMuted((prev) => {
      const nextMuted = !prev;
      showToast(
        nextMuted ? 'chime_off' : 'chime_on',
        nextMuted
          ? t('当场响铃提醒已静音', 'Alert chime muted')
          : t(
              '当场响铃提醒已开启（连续 2 轮且分 > 6 触发）',
              'Alert chime enabled (>=2 rounds & score > 6)',
            ),
      );
      return nextMuted;
    });
  }, [showToast, t]);

  const handleToggleProjector = useCallback(() => {
    setProjectorMode((prev) => {
      const next = !prev;
      showToast(
        'stage',
        next
          ? t('已开启演讲大屏影院视图', 'Stage cinema mode enabled')
          : t('已返回标准工作台视图', 'Returned to standard console'),
      );
      return next;
    });
  }, [showToast, t]);

  const handleCaptureReference = useCallback(() => {
    void actions.captureReference();
    const spotText = activeSpot
      ? `${activeSpot.id} · ${spotLabel(activeSpot.name)}`
      : data.active_spot_id;
    showToast(
      'capture',
      `${t('已采集空楼道基准图', 'Baseline captured')} · ${spotText}`,
    );
  }, [actions, activeSpot, data.active_spot_id, showToast, spotLabel, t]);

  const handleAdvanceRound = useCallback(async () => {
    const nextRound = (data.patrol_round ?? 1) + 1;
    await actions.advanceRound();
    showToast(
      'round',
      t(`已推进至第 ${nextRound} 轮巡查`, `Advanced to patrol round ${nextRound}`),
    );
  }, [actions, data.patrol_round, showToast, t]);

  const handleCleanupAction = useCallback(
    async (itemId: string, action: CleanupAction) => {
      await actions.reviewCleanupItem(itemId, action);
      const labelMap: Record<CleanupAction, { zh: string; en: string }> = {
        confirm_correct: { zh: '已确认识别正确', en: 'Confirmed accurate' },
        mark_wrong: { zh: '已记录认错并归档', en: 'Marked incorrect' },
        new_facility: {
          zh: '已标记新设施并更新基准',
          en: 'Marked new facility · Ref updated',
        },
        mark_cleared: { zh: '已标记清理完成', en: 'Marked cleared' },
      };
      const entry = labelMap[action];
      showToast('cleanup', t(entry.zh, entry.en));
    },
    [actions, showToast, t],
  );

  const handleUpdateRecognitionConfig = useCallback(
    async (patch: RecognitionConfigPatch) => {
      await actions.updateRecognitionConfig(patch);
      if (patch.mode) {
        const modeText =
          patch.mode === 'aruco'
            ? 'ArUco 0-1-2'
            : patch.mode === 'orb'
              ? t('ORB 特征匹配', 'ORB Keypoints')
              : t('自动认地点（ArUco/ORB）', 'Auto (ArUco/ORB)');
        showToast(
          'recognition',
          `${t('认地点模式', 'Spot recognition')} · ${modeText}`,
        );
      } else if (typeof patch.repeat_threshold === 'number') {
        showToast(
          'recognition',
          t(
            `反复堆放门槛已设为 ${patch.repeat_threshold} 次`,
            `Repeat-dumping threshold set to ${patch.repeat_threshold}×`,
          ),
        );
      }
    },
    [actions, showToast, t],
  );

  const handleUpdateZone = useCallback(
    async (spotId: string, zone: [number, number, number, number]) => {
      await actions.updateZone(spotId, zone);
      showToast(
        'zone',
        `${t('安全区边界已保存', 'Safety zone saved')} · ${spotId}`,
      );
    },
    [actions, showToast, t],
  );

  const handleSetTorque = useCallback(
    async (enabled: boolean) => {
      await actions.setTorque(enabled);
      showToast(
        'torque',
        enabled
          ? t('STS3215 舵机扭矩已开启', 'STS3215 torque engaged')
          : t('STS3215 扭矩已释放（可手调）', 'Torque released (freewheel)'),
      );
    },
    [actions, showToast, t],
  );

  const handleSavePose = useCallback(
    (spotId: string) => {
      void actions.savePresetPose(spotId);
      const target = data.presets.find((p) => p.id === spotId);
      const label = target ? `${target.id} · ${spotLabel(target.name)}` : spotId;
      showToast(
        'pose',
        `${t('已记录云台点位', 'Preset pose saved')} · ${label}`,
      );
    },
    [actions, data.presets, showToast, spotLabel, t],
  );

  const handleTogglePatrol = useCallback(
    (running: boolean) => {
      if (running && data.mode !== 'patrol') {
        void actions.setMode('patrol');
      }
      void actions.togglePatrol(running);
      showToast(
        running ? 'patrol_on' : 'patrol_off',
        running
          ? t('多点位自动巡查已启动', 'Auto-patrol started')
          : t('自动巡查已暂停', 'Auto-patrol paused'),
      );
    },
    [actions, data.mode, showToast, t],
  );

  const handleSelectScenario = useCallback(
    (scenario: SimScenario) => {
      void actions.setSimScenario(scenario);
      const entry = SCENARIO_SHORTCUTS.find((item) => item.scenario === scenario);
      if (entry) {
        showToast(
          'scenario',
          `${t('已切换演示场景', 'Demo scene')} · ${t(entry.zh, entry.en)}`,
        );
      }
    },
    [actions, showToast, t],
  );

  // Global keyboard shortcuts:
  // N -> +1 patrol round, R -> capture baseline, Space -> patrol toggle,
  // M -> mute/unmute chime, P -> stage mode, L -> language toggle,
  // 1-8 -> Guide 6 demo scenarios, Escape -> close modal / exit stage
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'Escape') {
        if (calibrationOpen) {
          setCalibrationOpen(false);
          return;
        }
        if (projectorMode) {
          setProjectorMode(false);
          showToast(
            'stage',
            t('已返回标准工作台视图', 'Returned to standard console'),
          );
        }
        return;
      }

      if (calibrationOpen || isEditableTarget(event.target)) return;

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        handleTogglePatrol(!data.patrol_running);
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'r') {
        event.preventDefault();
        handleCaptureReference();
        return;
      }

      if (key === 'n') {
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
        const nextLocale = locale === 'zh' ? 'en' : 'zh';
        toggleLocale();
        showToast(
          'locale',
          nextLocale === 'zh' ? '已切换至简体中文' : 'Switched to English',
        );
        return;
      }

      if (key >= '1' && key <= '8') {
        const match = SCENARIO_SHORTCUTS.find((item) => item.key === key);
        if (match && data.connection !== 'live_hardware') {
          event.preventDefault();
          handleSelectScenario(match.scenario);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    calibrationOpen,
    data.connection,
    data.patrol_running,
    handleAdvanceRound,
    handleCaptureReference,
    handleSelectScenario,
    handleTogglePatrol,
    handleToggleProjector,
    handleToggleSoundMuted,
    locale,
    projectorMode,
    showToast,
    t,
    toggleLocale,
  ]);

  const hostLabel = formatHostPlatform(data.gimbal.host_platform, locale);
  const activeSpotText = activeSpot
    ? `${activeSpot.id} · ${spotLabel(activeSpot.name)}`
    : data.active_spot_id;

  return (
    <div
      className="sentinel-ambient-bg flex min-h-screen flex-col text-[var(--text-primary)]"
      data-sentinel-state={ambientState}
      data-projector={projectorMode ? 'true' : 'false'}
    >
      {/* Whisper-quiet state-reactive ambient wash */}
      <div
        className={`sentinel-halo-orb pointer-events-none fixed inset-0 z-0 ${
          ambientState === 'p1' ? 'animate-sentinel-breathe' : ''
        }`}
        aria-hidden="true"
      />

      {/* Sticky macOS Sequoia translucent toolbar */}
      <TopBar
        data={data}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        projectorMode={projectorMode}
        onToggleProjector={handleToggleProjector}
        onOpenCalibration={() => setCalibrationOpen(true)}
        soundMuted={soundMuted}
        onToggleSoundMuted={handleToggleSoundMuted}
      />
      <div className="relative z-10 px-4 sm:px-6 lg:px-8">
        <DetectorBanner data={data} />
      </div>

      {/* Main Apple Bento / Keynote Stage Workspace */}
      <main
        className={`relative z-10 mx-auto w-full flex-1 px-4 sm:px-6 lg:px-8 ${
          projectorMode ? 'max-w-[1640px] py-3.5 lg:py-4' : 'max-w-[1520px] py-4 lg:py-5'
        }`}
      >
        {projectorMode ? (
          /* Apple Keynote Cinema Stage Layout */
          <div className="flex flex-col gap-4 xl:gap-5">
            <section
              aria-label={t('通道视觉主演示舞台', 'Corridor Vision Keynote Stage')}
              className="sentinel-stage-rim sentinel-stage-cinema rounded-[24px]"
            >
              <VisionViewport
                data={data}
                streamUrl={streamUrl}
                overlay={overlay}
                onOverlayChange={setOverlay}
                projectorMode={projectorMode}
                onCaptureRef={handleCaptureReference}
                onSelectScenario={handleSelectScenario}
                onUpdateZone={handleUpdateZone}
                onGotoPreset={actions.gotoPreset}
                onTogglePatrol={handleTogglePatrol}
                onAdvanceRound={handleAdvanceRound}
              />
            </section>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start xl:gap-5">
              <section
                aria-label={t(
                  '多点位巡查与认地点控制台',
                  'Spot Recognition and Patrol Controls',
                )}
                className="min-w-0 lg:col-span-7"
              >
                <GimbalHud
                  data={data}
                  onSetMode={actions.setMode}
                  onTogglePatrol={handleTogglePatrol}
                  onGotoPreset={actions.gotoPreset}
                  onSavePose={handleSavePose}
                  onMoveGimbal={actions.moveGimbal}
                  onJogGimbal={actions.jogGimbal}
                  onCenterGimbal={actions.centerGimbal}
                  onOpenCalibration={() => setCalibrationOpen(true)}
                  onUpdatePid={actions.updatePid}
                  onUpdateThresholds={actions.updateThresholds}
                  onSetTorque={handleSetTorque}
                  onUpdateRecognitionConfig={handleUpdateRecognitionConfig}
                />
              </section>

              <aside
                aria-label={t(
                  '全楼统一清理顺序表与历史分析',
                  'Unified Cleanup Priority Table and History',
                )}
                className="min-w-0 lg:col-span-5"
              >
                <OpsAnalytics
                  data={data}
                  onReviewIncident={actions.reviewIncident}
                  onGotoSpot={actions.gotoPreset}
                  onCleanupAction={handleCleanupAction}
                />
              </aside>
            </div>
          </div>
        ) : (
          /* Standard Apple Pro Studio 12-Column Bento Layout */
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start xl:gap-5">
            {/* Primary Column: Hero Vision Stage + Spot Recognition & Patrol Deck */}
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-8 xl:gap-5">
              <section
                aria-label={t('通道视觉主画布', 'Corridor Vision Stage')}
                className="sentinel-stage-rim rounded-[22px]"
              >
                <VisionViewport
                  data={data}
                  streamUrl={streamUrl}
                  overlay={overlay}
                  onOverlayChange={setOverlay}
                  projectorMode={projectorMode}
                  onCaptureRef={handleCaptureReference}
                  onSelectScenario={handleSelectScenario}
                  onUpdateZone={handleUpdateZone}
                  onGotoPreset={actions.gotoPreset}
                  onTogglePatrol={handleTogglePatrol}
                  onAdvanceRound={handleAdvanceRound}
                />
              </section>

              <section
                aria-label={t(
                  '多点位巡查与认地点控制台',
                  'Spot Recognition and Patrol Controls',
                )}
              >
                <GimbalHud
                  data={data}
                  onSetMode={actions.setMode}
                  onTogglePatrol={handleTogglePatrol}
                  onGotoPreset={actions.gotoPreset}
                  onSavePose={handleSavePose}
                  onMoveGimbal={actions.moveGimbal}
                  onJogGimbal={actions.jogGimbal}
                  onCenterGimbal={actions.centerGimbal}
                  onOpenCalibration={() => setCalibrationOpen(true)}
                  onUpdatePid={actions.updatePid}
                  onUpdateThresholds={actions.updateThresholds}
                  onSetTorque={handleSetTorque}
                  onUpdateRecognitionConfig={handleUpdateRecognitionConfig}
                />
              </section>
            </div>

            {/* Operations Column: Unified Cleanup Priority Table & Repeat-Dumping History */}
            <aside
              aria-label={t(
                '全楼统一清理顺序表与历史分析',
                'Unified Cleanup Priority Table and History',
              )}
              className="flex min-w-0 flex-col lg:sticky lg:top-[68px] lg:col-span-4"
            >
              <OpsAnalytics
                data={data}
                onReviewIncident={actions.reviewIncident}
                onGotoSpot={actions.gotoPreset}
                onCleanupAction={handleCleanupAction}
              />
            </aside>
          </div>
        )}
      </main>

      {/* Minimal localized Apple Pro Studio footer */}
      <footer className="relative z-10 mt-auto border-t border-[var(--border-subtle)]">
        <div
          className={`mx-auto flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-2.5 text-[11.5px] text-[var(--text-secondary)] sm:px-6 lg:px-8 ${
            projectorMode ? 'max-w-[1640px]' : 'max-w-[1520px]'
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-[var(--text-primary)]">
              {t('硬件基线', 'Hardware Baseline')}
            </span>
            <span className="text-[var(--text-muted)]">
              {t(
                `${hostLabel} · ESP32 · STS3215 ×2 · USB 摄像头 · YOLO11 (0 易燃 / 1 不易燃)`,
                `${hostLabel} · ESP32 · STS3215 ×2 · USB Camera · YOLO11 (Flammable / Non-Flammable)`,
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] text-[var(--text-muted)]">
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <kbd className="rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                N
              </kbd>
              <span>{t('下一轮', 'Next Round')}</span>
            </span>
            <span className="hidden items-center gap-1.5 md:inline-flex">
              <kbd className="rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                R
              </kbd>
              <span>{t('基准', 'Baseline')}</span>
            </span>
            <span className="hidden items-center gap-1.5 xl:inline-flex">
              <kbd className="rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                1–7
              </kbd>
              <span>{t('演示', 'Demo')}</span>
            </span>
            <span className="hidden items-center gap-1.5 lg:inline-flex">
              <kbd className="rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                M
              </kbd>
              <span>{t('响铃', 'Chime')}</span>
            </span>
            <span className="hidden items-center gap-1.5 lg:inline-flex">
              <kbd className="rounded-md bg-[var(--bg-control)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                L
              </kbd>
              <span>{t('语言', 'Lang')}</span>
            </span>
            <span className="hidden items-center gap-1.5 md:inline-flex">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-clear)]" />
              <span>{t('本地边缘推理', 'Local edge processing')}</span>
            </span>
            <span className="telemetry-num text-[var(--text-secondary)]">
              {activeSpotText} · {formatSyncTime(data.updated_at)}
            </span>
          </div>
        </div>
      </footer>

      {/* Optional STS3215 Gimbal Frosted Calibration Sheet Modal */}
      <CalibrationModal
        open={calibrationOpen}
        onClose={() => setCalibrationOpen(false)}
        gimbal={data.gimbal}
        onJog={actions.jogGimbal}
        onCenter={actions.centerGimbal}
        onCalibrate={actions.calibrateGimbal}
      />

      {/* Apple Dynamic Toast pill for user actions */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className="sentinel-dynamic-toast animate-sentinel-toast pointer-events-none fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-full px-4 py-2 text-[12.5px] font-medium"
        >
          <ToastBadge kind={toast.kind} />
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}

export default App;
