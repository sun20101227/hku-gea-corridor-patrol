import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Camera,
  Check,
  Crop,
  Eye,
  FastForward,
  Flame,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scan,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  X,
} from 'lucide-react';
import { useLocale, type Locale } from '../i18n';
import type {
  CleanupItem,
  DetectionState,
  OverlayMode,
  PatrolStateV3,
  PriorityLevel,
  SentinelState,
  SimScenario,
  SpotMatchInfo,
  SystemMode,
} from '../types/sentinel';
import { CorridorCanvas } from './CorridorCanvas';

export interface VisionViewportProps {
  data: SentinelState;
  streamUrl: string | null;
  overlay: OverlayMode;
  onOverlayChange: (m: OverlayMode) => void;
  projectorMode: boolean;
  onCaptureRef: () => void;
  onSelectScenario: (s: SimScenario) => void;
  onUpdateZone?: (
    spotId: string,
    zone: [number, number, number, number]
  ) => Promise<void>;
  onGotoPreset?: (id: string) => Promise<void> | void;
  onTogglePatrol?: (running: boolean) => Promise<void> | void;
  onAdvanceRound?: () => Promise<void> | void;
}

type ZoneTuple = [number, number, number, number];
type DragHandle = 'nw' | 'ne' | 'sw' | 'se' | 'move';

interface MediaProjection {
  left: number;
  top: number;
  width: number;
  height: number;
  stageWidth: number;
  stageHeight: number;
}

interface DragSession {
  handle: DragHandle;
  startClientX: number;
  startClientY: number;
  startZone: ZoneTuple;
  projection: MediaProjection;
}

interface StatusPresentation {
  headline: string;
  subtitle: string;
  dotColor: string;
  accentText: string;
  topBarGradient: string;
  ringColor: string;
  haloBg: string;
  pulse: boolean;
  icon: 'clear' | 'warn' | 'danger' | 'review';
}

interface ScenarioItem {
  id: SimScenario;
  zhLabel: string;
  enLabel: string;
  zhTag: string;
  enTag: string;
  dotColor: string;
  activeBg: string;
}

const DEFAULT_ZONE: ZoneTuple = [0.18, 0.38, 0.82, 0.94];
const MIN_ZONE_SPAN = 0.16;
const COVER_OBJECT_Y = 0.68;

const OVERLAY_OPTIONS: ReadonlyArray<{
  id: OverlayMode;
  zhLabel: string;
  enLabel: string;
  zhShort: string;
  enShort: string;
  Icon: typeof Scan;
}> = [
  { id: 'hud', zhLabel: '视觉 HUD', enLabel: 'HUD', zhShort: 'HUD', enShort: 'HUD', Icon: Scan },
  {
    id: 'diff',
    zhLabel: '差分热力',
    enLabel: 'Diff Heatmap',
    zhShort: '差分',
    enShort: 'Diff',
    Icon: Flame,
  },
  {
    id: 'raw',
    zhLabel: '原始画面',
    enLabel: 'Clean Raw',
    zhShort: '原画',
    enShort: 'Raw',
    Icon: Eye,
  },
];

// Guide 6 exact 5-step demo dock — strictly 2 classes (0 易燃物 / 1 不易燃物) + fail-safe states
const SCENARIO_ITEMS: ReadonlyArray<ScenarioItem> = [
  {
    id: 'clear',
    zhLabel: '畅通',
    enLabel: 'Clear',
    zhTag: '空楼道畅通基准 · 隐患分 0.0',
    enTag: 'Clear Baseline · Score 0.0',
    dotColor: '#34C759',
    activeBg: '#34C759',
  },
  {
    id: 'metal_chair',
    zhLabel: '金属椅(不易燃)',
    enLabel: 'Metal Chair',
    zhTag: '1 不易燃物 · 易燃系数 0.2 · 低火险',
    enTag: '1 Non-Flammable · Coeff 0.2 · Low Risk',
    dotColor: '#32ADE6',
    activeBg: '#0A84FF',
  },
  {
    id: 'cardboard_boxes',
    zhLabel: '纸箱堆(易燃)',
    enLabel: 'Cardboard',
    zhTag: '0 易燃物 · 系数 2.0 · 7.8→15.6 分',
    enTag: '0 Flammable · Coeff 2.0 · 7.8→15.6 pts',
    dotColor: '#FF3B30',
    activeBg: '#FF3B30',
  },
  {
    id: 'mixed_compare',
    zhLabel: '同框对比',
    enLabel: 'Compare',
    zhTag: '同尺寸对照：易燃 7.8 分 vs 不易燃 0.8 分',
    enTag: 'Same Size: Flammable 7.8 vs Non-Flam 0.8',
    dotColor: '#FF9500',
    activeBg: '#FF9500',
  },
  {
    id: 'unknown_item',
    zhLabel: '未知物(认不出)',
    enLabel: 'Unknown',
    zhTag: '基线差分 >5% · 认不出 · 系数 1.0 需人看',
    enTag: 'Baseline Diff >5% · Unknown · Coeff 1.0',
    dotColor: '#FF9500',
    activeBg: '#FF9500',
  },
  {
    id: 'occluded',
    zhLabel: '挡镜头(看不清)',
    enLabel: 'Occlude',
    zhTag: '画质门禁 · 看不清绝不静默判畅通',
    enTag: 'Quality Gate · Never Silent Clear',
    dotColor: '#5856D6',
    activeBg: '#5856D6',
  },
  {
    id: 'unknown_spot',
    zhLabel: '未知位置',
    enLabel: 'Bad Spot',
    zhTag: '未匹配 A/B/C 参考图 · 不认识这个地方',
    enTag: 'Unmatched A/B/C Ref · Unknown Spot',
    dotColor: '#5856D6',
    activeBg: '#5856D6',
  },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundZone(zone: ZoneTuple): ZoneTuple {
  return [
    Math.round(zone[0] * 1000) / 1000,
    Math.round(zone[1] * 1000) / 1000,
    Math.round(zone[2] * 1000) / 1000,
    Math.round(zone[3] * 1000) / 1000,
  ];
}

function computeMediaProjection(
  stageWidth: number,
  stageHeight: number,
  isLiveStream: boolean,
  naturalWidth: number,
  naturalHeight: number
): MediaProjection {
  if (!isLiveStream || stageWidth <= 0 || stageHeight <= 0) {
    return {
      left: 0,
      top: 0,
      width: Math.max(1, stageWidth),
      height: Math.max(1, stageHeight),
      stageWidth: Math.max(1, stageWidth),
      stageHeight: Math.max(1, stageHeight),
    };
  }

  const natRatio =
    naturalWidth > 0 && naturalHeight > 0 ? naturalWidth / naturalHeight : 4 / 3;
  const stageRatio = stageWidth / stageHeight;

  if (stageRatio > natRatio) {
    const coverH = stageWidth / natRatio;
    const top = (stageHeight - coverH) * COVER_OBJECT_Y;
    return {
      left: 0,
      top,
      width: stageWidth,
      height: coverH,
      stageWidth,
      stageHeight,
    };
  }

  const coverW = stageHeight * natRatio;
  const left = (stageWidth - coverW) * 0.5;
  return {
    left,
    top: 0,
    width: coverW,
    height: stageHeight,
    stageWidth,
    stageHeight,
  };
}

function presetStateDotColor(state: DetectionState, repeatDumping?: boolean): string {
  if (repeatDumping && state === 'CLEAR') return '#FF9F0A';
  switch (state) {
    case 'CLEAR':
      return '#30D158';
    case 'CHECKING':
    case 'BLOCKED':
      return '#FF453A';
    case 'UNREADABLE':
    case 'MISALIGNED':
      return '#5E5CE6';
    case 'NO_REF':
    default:
      return '#0A84FF';
  }
}

function localizeQualityReason(reason: string | null, locale: Locale): string {
  if (!reason) {
    return locale === 'zh' ? '镜头遮挡或照度不足' : 'Lens occlusion or low illumination';
  }
  const lower = reason.toLowerCase();
  if (lower.includes('camera') || lower.includes('disconnect')) {
    return locale === 'zh' ? '摄像头断开，正在自动重连' : 'Camera disconnected — auto-reconnecting';
  }
  if (lower.includes('occlud') || lower.includes('blur') || lower.includes('sharp')) {
    return locale === 'zh' ? '镜头遮挡或严重虚焦' : 'Lens occluded or severely blurred';
  }
  if (
    lower.includes('dark') ||
    lower.includes('dim') ||
    lower.includes('bright') ||
    lower.includes('light')
  ) {
    return locale === 'zh' ? '楼道照度过低' : 'Insufficient corridor illumination';
  }
  if (lower.includes('align') || lower.includes('shift') || lower.includes('homograph')) {
    return locale === 'zh' ? '画面偏移未配准' : 'Camera frame misalignment';
  }
  return locale === 'zh' ? '画质未达安全门禁' : reason;
}

function formatSpotMatchChip(
  spotMatch: SpotMatchInfo | undefined,
  v3State: PatrolStateV3 | undefined,
  arucoId: number | undefined,
  locale: Locale
): { text: string; tone: 'emerald' | 'sky' | 'indigo' | 'neutral' } {
  if (v3State === 'UNKNOWN_SPOT' || spotMatch?.method === 'none') {
    return {
      text: locale === 'zh' ? '不认识位置' : 'Unmatched',
      tone: 'indigo',
    };
  }
  if (spotMatch?.method === 'aruco') {
    const id = typeof arucoId === 'number' ? arucoId : 0;
    return { text: `ArUco #${id}`, tone: 'emerald' };
  }
  if (spotMatch?.method === 'orb') {
    const pts = Math.max(0, Math.round(spotMatch.match_count));
    return { text: `ORB ${pts}pts`, tone: 'sky' };
  }
  return {
    text: locale === 'zh' ? '参考点位' : 'Manual Ref',
    tone: 'neutral',
  };
}

function resolveStatusPresentation(
  state: DetectionState,
  priority: PriorityLevel,
  primaryLabel: string,
  streak: number,
  qualityReason: string | null,
  v3State: PatrolStateV3 | undefined,
  topItem: CleanupItem | null,
  patrolRound: number,
  locale: Locale
): StatusPresentation {
  const lowerLabel = primaryLabel.toLowerCase();
  const normalizedLabel = lowerLabel.replace(/[_-]+/g, ' ');
  const isFreewheel = lowerLabel.includes('freewheel');
  const isNoHelmet = normalizedLabel.includes('no helmet');
  const isHelmetDetected = !isNoHelmet && normalizedLabel.includes('helmet');

  // 1. Freewheel safety interlock (takes precedence over BLOCKED in Workshop PID Track mode)
  if (isFreewheel) {
    return {
      headline: locale === 'zh' ? 'PID 追踪暂停 · 自由手调' : 'PID PAUSED · FREEWHEEL',
      subtitle:
        locale === 'zh'
          ? '舵机扭矩已释放 · 安全手调云台姿态'
          : 'Servo Torque Released · Safe Manual Positioning',
      dotColor: '#FF9F0A',
      accentText: '#FFB340',
      topBarGradient: 'from-transparent via-[#FF9500]/65 to-transparent',
      ringColor: 'rgba(255, 159, 10, 0.40)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(255, 149, 0, 0.12) 0%, transparent 100%)',
      pulse: false,
      icon: 'warn',
    };
  }

  // 2. Optional PID tracking labels (if running a custom helmet model in PID track mode)
  if (isNoHelmet) {
    return {
      headline: locale === 'zh' ? 'PID 锁定 · 目标告警' : 'PID LOCK · ALERT TARGET',
      subtitle:
        locale === 'zh'
          ? '双轴云台追踪模式 · 实时居中锁定'
          : 'Dual-Axis PID Tracking · Centering Target',
      dotColor: '#FF453A',
      accentText: '#FF6961',
      topBarGradient: 'from-transparent via-[#FF3B30]/78 to-transparent',
      ringColor: 'rgba(255, 69, 58, 0.48)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(255, 59, 48, 0.20) 0%, transparent 100%)',
      pulse: true,
      icon: 'danger',
    };
  }

  if (isHelmetDetected && state === 'CLEAR') {
    return {
      headline: locale === 'zh' ? 'PID 待命 · 状态正常' : 'PID READY · CLEAR',
      subtitle:
        locale === 'zh'
          ? '双轴云台追踪模式 · 保持当前姿态'
          : 'Dual-Axis PID Tracking · Holding Pose',
      dotColor: '#30D158',
      accentText: '#4CD964',
      topBarGradient: 'from-transparent via-[#34C759]/68 to-transparent',
      ringColor: 'rgba(48, 209, 88, 0.34)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(48, 209, 88, 0.10) 0%, transparent 100%)',
      pulse: false,
      icon: 'clear',
    };
  }

  // 3. Explicit V3 7-State Flammable Patrol Semantics (Section 2 Lock)
  if (v3State === 'UNKNOWN_SPOT') {
    return {
      headline: locale === 'zh' ? '不认识这个地方' : 'UNKNOWN SPOT',
      subtitle:
        locale === 'zh'
          ? '未匹配 A/B/C 点位参考图 · 拒绝误报'
          : 'No A/B/C Reference Match · Abstaining',
      dotColor: '#5E5CE6',
      accentText: '#9D9BFF',
      topBarGradient: 'from-transparent via-[#5856D6]/78 to-transparent',
      ringColor: 'rgba(94, 92, 230, 0.50)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(94, 92, 230, 0.20) 0%, transparent 100%)',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'UNREADABLE' || state === 'UNREADABLE') {
    const reasonText = localizeQualityReason(qualityReason, locale);
    return {
      headline: locale === 'zh' ? '看不清 · 需人看' : 'UNREADABLE · NEEDS REVIEW',
      subtitle:
        locale === 'zh'
          ? `严禁静默判畅通 · ${reasonText}`
          : `Never Silent Clear · ${reasonText}`,
      dotColor: '#5E5CE6',
      accentText: '#9D9BFF',
      topBarGradient: 'from-transparent via-[#5856D6]/78 to-transparent',
      ringColor: 'rgba(94, 92, 230, 0.50)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(94, 92, 230, 0.20) 0%, transparent 100%)',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'MISALIGNED' || state === 'MISALIGNED') {
    return {
      headline: locale === 'zh' ? '对不准 · 请重拍' : 'MISALIGNED · RE-AIM',
      subtitle:
        locale === 'zh'
          ? '单应性配准失败 · 请对准点位参考墙面'
          : 'Homography Alignment Failed · Re-Aim Spot',
      dotColor: '#5E5CE6',
      accentText: '#9D9BFF',
      topBarGradient: 'from-transparent via-[#5856D6]/72 to-transparent',
      ringColor: 'rgba(94, 92, 230, 0.44)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(94, 92, 230, 0.16) 0%, transparent 100%)',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'NO_REF' || state === 'NO_REF') {
    return {
      headline: locale === 'zh' ? '未采基准图' : 'NO REFERENCE',
      subtitle:
        locale === 'zh'
          ? '请按 R 键采集当前点位空楼道基准图'
          : 'Press R to Capture Clear Corridor Reference',
      dotColor: '#0A84FF',
      accentText: '#64B5FF',
      topBarGradient: 'from-transparent via-[#0071E3]/68 to-transparent',
      ringColor: 'rgba(10, 132, 255, 0.42)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(10, 132, 255, 0.14) 0%, transparent 100%)',
      pulse: false,
      icon: 'review',
    };
  }

  if (v3State === 'UNKNOWN_OBJ' || topItem?.category === 'unknown') {
    const scoreStr = topItem ? topItem.hazard_score.toFixed(1) : null;
    const occStr = topItem ? Math.round(topItem.occupancy_pct) : null;
    return {
      headline:
        locale === 'zh'
          ? scoreStr
            ? `认不出 · ${scoreStr} 分 · 需人看`
            : '认不出 · 需人看'
          : scoreStr
            ? `UNKNOWN · ${scoreStr} PTS · REVIEW`
            : 'UNKNOWN · NEEDS REVIEW',
      subtitle:
        locale === 'zh'
          ? `基线差分兜底检出${occStr ? ` (${occStr}%)` : ' (>5%)'} · 易燃系数 1.0`
          : `Baseline Diff Fallback${occStr ? ` (${occStr}%)` : ' (>5%)'} · Coeff 1.0`,
      dotColor: '#FF9F0A',
      accentText: '#FFB340',
      topBarGradient: 'from-transparent via-[#FF9500]/75 to-transparent',
      ringColor: 'rgba(255, 159, 10, 0.46)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(255, 149, 0, 0.18) 0%, transparent 100%)',
      pulse: true,
      icon: 'warn',
    };
  }

  if (v3State === 'DETECTED' || topItem || state === 'BLOCKED' || priority === 'P1_FLAMMABLE') {
    if (topItem) {
      const scoreStr = topItem.hazard_score.toFixed(1);
      const occ = Math.round(topItem.occupancy_pct);
      const rounds = topItem.rounds_present;
      const loc = Number.isInteger(topItem.location_coeff)
        ? String(topItem.location_coeff)
        : topItem.location_coeff.toFixed(1);
      const rCoeff = topItem.round_coeff.toFixed(1);

      if (topItem.category === 'non_flammable') {
        return {
          headline:
            locale === 'zh'
              ? `不易燃物 · ${scoreStr} 分`
              : `NON-FLAMMABLE · ${scoreStr} PTS`,
          subtitle:
            locale === 'zh'
              ? `第 ${rounds} 轮 · 占通道 ${occ}% · 系数 0.2 × ${loc} × ${rCoeff}`
              : `Round ${rounds} · ${occ}% Occ · 0.2 × ${loc} × ${rCoeff}`,
          dotColor: '#32ADE6',
          accentText: '#64D2FF',
          topBarGradient: 'from-transparent via-[#32ADE6]/72 to-transparent',
          ringColor: 'rgba(50, 173, 230, 0.44)',
          haloBg:
            'radial-gradient(60% 100% at 50% 0%, rgba(50, 173, 230, 0.15) 0%, transparent 100%)',
          pulse: false,
          icon: 'warn',
        };
      }

      // Flammable (0 易燃物)
      return {
        headline:
          locale === 'zh'
            ? `易燃物 · ${scoreStr} 分`
            : `FLAMMABLE · ${scoreStr} PTS`,
        subtitle:
          locale === 'zh'
            ? `第 ${rounds} 轮 · 占通道 ${occ}% · 系数 2 × ${loc} × ${rCoeff}`
            : `Round ${rounds} · ${occ}% Occ · 2 × ${loc} × ${rCoeff}`,
        dotColor: '#FF453A',
        accentText: '#FF6961',
        topBarGradient: 'from-transparent via-[#FF3B30]/82 to-transparent',
        ringColor: 'rgba(255, 69, 58, 0.52)',
        haloBg:
          'radial-gradient(60% 100% at 50% 0%, rgba(255, 59, 48, 0.22) 0%, transparent 100%)',
        pulse: true,
        icon: 'danger',
      };
    }

    // Fallback when legacy state=BLOCKED without cleanup_queue item
    return {
      headline: locale === 'zh' ? '安全区有堆放物' : 'OBSTRUCTION DETECTED',
      subtitle:
        locale === 'zh'
          ? '已纳入全楼统一清理顺序表'
          : 'Added to Unified Building Cleanup Queue',
      dotColor: '#FF9F0A',
      accentText: '#FFB340',
      topBarGradient: 'from-transparent via-[#FF9500]/72 to-transparent',
      ringColor: 'rgba(255, 159, 10, 0.44)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(255, 149, 0, 0.16) 0%, transparent 100%)',
      pulse: true,
      icon: 'warn',
    };
  }

  if (state === 'CHECKING') {
    const step = Math.max(1, streak);
    return {
      headline: locale === 'zh' ? '复核确认中' : 'CHECKING',
      subtitle:
        locale === 'zh'
          ? `画面稳定复核 (${step}/2) · 过滤瞬时干扰`
          : `Verifying Stability (${step}/2)`,
      dotColor: '#FF9F0A',
      accentText: '#FFB340',
      topBarGradient: 'from-transparent via-[#FF9500]/60 to-transparent',
      ringColor: 'rgba(255, 159, 10, 0.38)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(255, 149, 0, 0.12) 0%, transparent 100%)',
      pulse: true,
      icon: 'warn',
    };
  }

  if (lowerLabel.startsWith('pid lock:')) {
    return {
      headline: locale === 'zh' ? 'PID 追踪锁定' : 'PID TRACKING LOCKED',
      subtitle:
        locale === 'zh'
          ? '双轴云台实时居中跟踪目标'
          : 'Dual-Axis Gimbal Centering Target',
      dotColor: '#0A84FF',
      accentText: '#64B5FF',
      topBarGradient: 'from-transparent via-[#0071E3]/68 to-transparent',
      ringColor: 'rgba(10, 132, 255, 0.40)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(10, 132, 255, 0.12) 0%, transparent 100%)',
      pulse: false,
      icon: 'clear',
    };
  }

  if (lowerLabel === 'pid scanning') {
    return {
      headline: locale === 'zh' ? 'PID 追踪待命' : 'PID SCANNING',
      subtitle:
        locale === 'zh'
          ? '等待检出追踪目标 · 云台保持姿态'
          : 'Awaiting Trackable Target · Holding Pose',
      dotColor: '#30D158',
      accentText: '#4CD964',
      topBarGradient: 'from-transparent via-[#34C759]/68 to-transparent',
      ringColor: 'rgba(48, 209, 88, 0.34)',
      haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(48, 209, 88, 0.10) 0%, transparent 100%)',
      pulse: false,
      icon: 'clear',
    };
  }

  return {
    headline: locale === 'zh' ? '通道畅通' : 'CLEAR',
    subtitle:
      locale === 'zh'
        ? `安全区无堆积 · 第 ${patrolRound} 轮实时巡检`
        : `Safe Zone Unobstructed · Round ${patrolRound}`,
    dotColor: '#30D158',
    accentText: '#4CD964',
    topBarGradient: 'from-transparent via-[#34C759]/68 to-transparent',
    ringColor: 'rgba(48, 209, 88, 0.34)',
    haloBg: 'radial-gradient(60% 100% at 50% 0%, rgba(48, 209, 88, 0.10) 0%, transparent 100%)',
    pulse: false,
    icon: 'clear',
  };
}

function formatModeLabel(mode: SystemMode, patrolRunning: boolean, locale: Locale): string {
  if (mode === 'patrol') {
    return patrolRunning
      ? locale === 'zh'
        ? '自动巡查'
        : 'Auto Patrol'
      : locale === 'zh'
        ? '手动巡查'
        : 'Manual Patrol';
  }
  if (mode === 'track') return locale === 'zh' ? 'PID 追踪' : 'PID Track';
  return locale === 'zh' ? '手动点位' : 'Manual Spot';
}

export function VisionViewport({
  data,
  streamUrl,
  overlay,
  onOverlayChange,
  projectorMode,
  onCaptureRef,
  onSelectScenario,
  onUpdateZone,
  onGotoPreset,
  onTogglePatrol,
  onAdvanceRound,
}: VisionViewportProps) {
  const { locale, t, spotLabel } = useLocale();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const shutterTimerRef = useRef<number | null>(null);
  const zoneSavedTimerRef = useRef<number | null>(null);

  const [captureFlash, setCaptureFlash] = useState(0);
  const [capturedFeedback, setCapturedFeedback] = useState(false);
  const [shutterVisible, setShutterVisible] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamRetryNonce, setStreamRetryNonce] = useState(0);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 640, h: 480 });
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 800, h: 600 });
  const [advancingRound, setAdvancingRound] = useState(false);

  // Interactive Safety Zone (ROI) Visual Editor state
  const [isEditingZone, setIsEditingZone] = useState(false);
  const [draftZone, setDraftZone] = useState<ZoneTuple | null>(null);
  const [isDraggingZone, setIsDraggingZone] = useState(false);
  const [savingZone, setSavingZone] = useState(false);
  const [zoneSavedFeedback, setZoneSavedFeedback] = useState(false);

  const activeSpot = useMemo(
    () => data.presets.find((p) => p.id === data.active_spot_id) ?? data.presets[0] ?? null,
    [data.presets, data.active_spot_id]
  );

  const nextSpot = useMemo(() => {
    const nextId = data.next_spot_id;
    if (!nextId) return null;
    return data.presets.find((p) => p.id === nextId) ?? null;
  }, [data.next_spot_id, data.presets]);

  const activeTopItem = useMemo(() => {
    const queue = data.cleanup_queue ?? [];
    const items = queue.filter(
      (item) => item.spot_id === data.active_spot_id && item.review_status !== 'mark_cleared'
    );
    if (items.length === 0) return null;
    return items.reduce((best, cur) => (cur.hazard_score > best.hazard_score ? cur : best));
  }, [data.active_spot_id, data.cleanup_queue]);

  const activeSpotZone: ZoneTuple = activeSpot?.zone ?? DEFAULT_ZONE;
  const patrolRound = Math.max(1, data.patrol_round ?? 1);

  const statusUI = useMemo(
    () =>
      resolveStatusPresentation(
        data.state,
        data.priority,
        data.primary_label,
        data.streak,
        data.quality.reason,
        data.v3_state,
        activeTopItem,
        patrolRound,
        locale
      ),
    [
      data.state,
      data.priority,
      data.primary_label,
      data.streak,
      data.quality.reason,
      data.v3_state,
      activeTopItem,
      patrolRound,
      locale,
    ]
  );

  const spotMatchChip = useMemo(
    () =>
      formatSpotMatchChip(
        data.spot_match,
        data.v3_state,
        activeSpot?.aruco_id,
        locale
      ),
    [data.spot_match, data.v3_state, activeSpot?.aruco_id, locale]
  );

  // Track exact stage pixel size so ROI handles align 1:1 with live 4:3 MJPEG
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ w: rect.width, h: rect.height });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Exit ROI edit mode cleanly if active spot changes
  useEffect(() => {
    setIsEditingZone(false);
    setDraftZone(null);
    dragSessionRef.current = null;
    setIsDraggingZone(false);
  }, [data.active_spot_id]);

  // Reset MJPEG error whenever streamUrl or overlay changes
  useEffect(() => {
    setStreamError(false);
  }, [streamUrl, overlay, streamRetryNonce]);

  const triggerCaptureVisual = useCallback(() => {
    setCaptureFlash((n) => n + 1);
    setCapturedFeedback(true);
    setShutterVisible(true);

    if (shutterTimerRef.current !== null) {
      window.clearTimeout(shutterTimerRef.current);
    }
    shutterTimerRef.current = window.setTimeout(() => {
      setShutterVisible(false);
      shutterTimerRef.current = null;
    }, 260);

    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setCapturedFeedback(false);
      feedbackTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      if (shutterTimerRef.current !== null) window.clearTimeout(shutterTimerRef.current);
      if (zoneSavedTimerRef.current !== null) window.clearTimeout(zoneSavedTimerRef.current);
    };
  }, []);

  // Sync shutter flash with global `R` shortcut & allow `Escape` to cancel ROI edit mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isEditingZone) {
        setIsEditingZone(false);
        setDraftZone(null);
        dragSessionRef.current = null;
        setIsDraggingZone(false);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement) {
        const tag = e.target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          e.target.isContentEditable
        ) {
          return;
        }
      }
      if (e.key.toLowerCase() === 'r') {
        triggerCaptureVisual();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEditingZone, triggerCaptureVisual]);

  const handleCaptureClick = useCallback(() => {
    triggerCaptureVisual();
    onCaptureRef();
  }, [onCaptureRef, triggerCaptureVisual]);

  const handleAdvanceRoundClick = useCallback(async () => {
    if (!onAdvanceRound || advancingRound) return;
    setAdvancingRound(true);
    try {
      await onAdvanceRound();
    } finally {
      setAdvancingRound(false);
    }
  }, [advancingRound, onAdvanceRound]);

  const handleRetryStream = useCallback(() => {
    setStreamError(false);
    setStreamRetryNonce((n) => n + 1);
  }, []);

  const handleStreamLoad = useCallback((e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize((prev) =>
        prev.w === img.naturalWidth && prev.h === img.naturalHeight
          ? prev
          : { w: img.naturalWidth, h: img.naturalHeight }
      );
    }
  }, []);

  const effectiveStreamSrc = useMemo(() => {
    if (!streamUrl) return null;
    if (streamRetryNonce === 0) return streamUrl;
    const sep = streamUrl.includes('?') ? '&' : '?';
    return `${streamUrl}${sep}_r=${streamRetryNonce}`;
  }, [streamUrl, streamRetryNonce]);

  // Automatically retry MJPEG stream every 2.5s whenever it drops until live frames resume
  useEffect(() => {
    if (!streamError || !effectiveStreamSrc) return;
    const timerId = window.setInterval(() => {
      setStreamError(false);
      setStreamRetryNonce((n) => n + 1);
    }, 2500);
    return () => {
      window.clearInterval(timerId);
    };
  }, [streamError, effectiveStreamSrc]);

  const isLiveStreamActive = Boolean(effectiveStreamSrc && !streamError);

  const mediaProjection = useMemo(
    () =>
      computeMediaProjection(
        stageSize.w,
        stageSize.h,
        isLiveStreamActive,
        naturalSize.w,
        naturalSize.h
      ),
    [stageSize.w, stageSize.h, isLiveStreamActive, naturalSize.w, naturalSize.h]
  );

  // Interactive Safety Zone Editor actions (auto-pauses patrol so editor never auto-closes)
  const handleStartEditZone = useCallback(() => {
    if (data.patrol_running && onTogglePatrol) {
      void onTogglePatrol(false);
    }
    setDraftZone([...activeSpotZone] as ZoneTuple);
    setIsEditingZone(true);
  }, [activeSpotZone, data.patrol_running, onTogglePatrol]);

  const handleCancelEditZone = useCallback(() => {
    setIsEditingZone(false);
    setDraftZone(null);
    dragSessionRef.current = null;
    setIsDraggingZone(false);
  }, []);

  const handleResetDraftZone = useCallback(() => {
    setDraftZone([...DEFAULT_ZONE] as ZoneTuple);
  }, []);

  const handleSaveZone = useCallback(async () => {
    if (!draftZone) return;
    const normalized = roundZone(draftZone);
    if (onUpdateZone) {
      setSavingZone(true);
      try {
        await onUpdateZone(data.active_spot_id, normalized);
      } finally {
        setSavingZone(false);
      }
    }
    setIsEditingZone(false);
    setDraftZone(null);
    setZoneSavedFeedback(true);
    if (zoneSavedTimerRef.current !== null) {
      window.clearTimeout(zoneSavedTimerRef.current);
    }
    zoneSavedTimerRef.current = window.setTimeout(() => {
      setZoneSavedFeedback(false);
      zoneSavedTimerRef.current = null;
    }, 1800);
  }, [data.active_spot_id, draftZone, onUpdateZone]);

  const handleZonePointerDown = useCallback(
    (handle: DragHandle) => (e: ReactPointerEvent<HTMLElement>) => {
      if (!draftZone || !stageRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const projection = computeMediaProjection(
        rect.width,
        rect.height,
        isLiveStreamActive,
        naturalSize.w,
        naturalSize.h
      );

      dragSessionRef.current = {
        handle,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startZone: [...draftZone] as ZoneTuple,
        projection,
      };
      setIsDraggingZone(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [draftZone, isLiveStreamActive, naturalSize.h, naturalSize.w]
  );

  const handleZonePointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const session = dragSessionRef.current;
    if (!session) return;
    e.preventDefault();

    const { projection } = session;
    const dx = (e.clientX - session.startClientX) / projection.width;
    const dy = (e.clientY - session.startClientY) / projection.height;
    let [x1, y1, x2, y2] = session.startZone;

    const minVisibleX = clamp((-projection.left + 12) / projection.width, 0.03, 0.25);
    const maxVisibleX = clamp(
      (projection.stageWidth - projection.left - 12) / projection.width,
      0.75,
      0.97
    );
    const minVisibleY = clamp((-projection.top + 28) / projection.height, 0.06, 0.35);
    const maxVisibleY = clamp(
      (projection.stageHeight - projection.top - 12) / projection.height,
      0.7,
      0.97
    );

    if (session.handle === 'move') {
      const spanX = x2 - x1;
      const spanY = y2 - y1;
      const nextX1 = clamp(x1 + dx, minVisibleX, Math.max(minVisibleX, maxVisibleX - spanX));
      const nextY1 = clamp(y1 + dy, minVisibleY, Math.max(minVisibleY, maxVisibleY - spanY));
      x1 = nextX1;
      y1 = nextY1;
      x2 = nextX1 + spanX;
      y2 = nextY1 + spanY;
    } else {
      if (session.handle === 'nw' || session.handle === 'sw') {
        x1 = clamp(x1 + dx, minVisibleX, x2 - MIN_ZONE_SPAN);
      }
      if (session.handle === 'ne' || session.handle === 'se') {
        x2 = clamp(x2 + dx, x1 + MIN_ZONE_SPAN, maxVisibleX);
      }
      if (session.handle === 'nw' || session.handle === 'ne') {
        y1 = clamp(y1 + dy, minVisibleY, y2 - MIN_ZONE_SPAN);
      }
      if (session.handle === 'sw' || session.handle === 'se') {
        y2 = clamp(y2 + dy, y1 + MIN_ZONE_SPAN, maxVisibleY);
      }
    }

    setDraftZone([x1, y1, x2, y2]);
  }, []);

  const handleZonePointerUp = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (!dragSessionRef.current) return;
    dragSessionRef.current = null;
    setIsDraggingZone(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const showQuickPresetStrip =
    data.presets.length > 0 && Boolean(onGotoPreset || onTogglePatrol);

  const showScenarioStrip =
    data.connection === 'standalone_demo' || data.connection === 'backend_sim';

  const activeScenarioMeta = useMemo(() => {
    const normalizedId =
      data.sim_scenario === 'box' || data.sim_scenario === 'ebike'
        ? 'cardboard_boxes'
        : data.sim_scenario === 'bicycle'
          ? 'metal_chair'
          : data.sim_scenario;
    return SCENARIO_ITEMS.find((s) => s.id === normalizedId) ?? SCENARIO_ITEMS[0];
  }, [data.sim_scenario]);

  // Quality telemetry color indicators
  const lumOk = data.quality.brightness >= data.thresholds.min_brightness;
  const sharpOk = data.quality.sharpness >= data.thresholds.min_sharpness;
  const alignOk = data.quality.alignment_ok && data.quality.alignment_score >= 0.65;
  const occPct = (data.occupancy_ratio * 100).toFixed(1);
  const alignPct = Math.round(data.quality.alignment_score * 100);

  const StatusIcon =
    statusUI.icon === 'clear'
      ? ShieldCheck
      : statusUI.icon === 'danger'
        ? ShieldAlert
        : statusUI.icon === 'warn'
          ? AlertTriangle
          : ShieldQuestion;

  const localizedSpotName = activeSpot ? spotLabel(activeSpot.name) : '';
  const isPatrolActive = data.mode === 'patrol' && data.patrol_running;

  const chipToneClass =
    spotMatchChip.tone === 'emerald'
      ? 'bg-[#30D158]/20 text-[#6EE794]'
      : spotMatchChip.tone === 'sky'
        ? 'bg-[#32ADE6]/20 text-[#7DD3FC]'
        : spotMatchChip.tone === 'indigo'
          ? 'bg-[#5E5CE6]/30 text-[#B4B2FF]'
          : 'bg-white/12 text-white/75';

  return (
    <div className="glass-panel relative overflow-hidden rounded-[22px]">
      {/* Subtle state-reactive hairline top accent */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 z-30 h-[2px] bg-gradient-to-r ${statusUI.topBarGradient} transition-all duration-500`}
      />

      {/* Native 4:3 Cinema Stage matching 640×480 camera & MJPEG (zero black pillar-bars) */}
      <div
        ref={stageRef}
        className={`relative aspect-[4/3] w-full overflow-hidden bg-[#111113] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          projectorMode ? 'max-h-[68vh]' : 'max-h-[58vh]'
        }`}
      >
        {/* Subtle top semantic atmosphere inside cinema stage */}
        <div
          aria-hidden="true"
          style={{ background: statusUI.haloBg }}
          className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 transition-all duration-500"
        />

        {/* Live MJPEG Stream (edge-to-edge object-cover) OR Retina 60fps Corridor Canvas */}
        {isLiveStreamActive && effectiveStreamSrc ? (
          <img
            src={effectiveStreamSrc}
            alt={t(
              `楼道易燃物巡检实时画面 (${data.active_spot_id})`,
              `Corridor flammable patrol live feed (${data.active_spot_id})`
            )}
            style={{ objectPosition: `50% ${Math.round(COVER_OBJECT_Y * 100)}%` }}
            className="h-full w-full select-none bg-[#0e0e10] object-cover"
            onLoad={handleStreamLoad}
            onError={() => setStreamError(true)}
          />
        ) : (
          <CorridorCanvas
            data={data}
            overlay={overlay}
            captureFlash={captureFlash}
            zoneOverride={isEditingZone ? draftZone : null}
            editingZone={isEditingZone}
          />
        )}

        {/* Brief white optical shutter flash (visible over live MJPEG stream) */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-20 bg-white transition-opacity duration-200 ${
            shutterVisible && isLiveStreamActive ? 'opacity-35' : 'opacity-0'
          }`}
        />

        {/* Graceful Stream Reconnect Pill when live MJPEG drops */}
        {effectiveStreamSrc && streamError && (
          <div className="absolute right-3.5 top-3.5 z-30 flex items-center gap-2 rounded-full border border-white/15 bg-[#141416]/82 px-3 py-1.5 text-[11.5px] font-medium text-[#F5F5F7] backdrop-blur-xl">
            <span className="h-2 w-2 animate-pulse rounded-full bg-[#FF9F0A]" />
            <span>
              {t('视频流中断 · 自动重连中...', 'Stream offline · Auto-reconnecting...')}
            </span>
            <button
              type="button"
              onClick={handleRetryStream}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/12 px-2 py-0.5 text-[11px] text-white transition-all duration-150 hover:bg-white/22 active:scale-[0.97]"
            >
              <RefreshCw className="h-3 w-3" />
              {t('重试', 'Retry')}
            </button>
          </div>
        )}

        {/* ================================================================
            Interactive Safety Zone (ROI) Visual Editor Overlay
            Aligned 1:1 to exact rendered media projection (640×480 MJPEG or Canvas)
           ================================================================ */}
        {isEditingZone && draftZone && (
          <div className="absolute inset-0 z-30 select-none">
            <div
              className="absolute"
              style={{
                left: `${mediaProjection.left}px`,
                top: `${mediaProjection.top}px`,
                width: `${mediaProjection.width}px`,
                height: `${mediaProjection.height}px`,
              }}
            >
              {/* Soft exterior scrim framing the editable Safety Zone */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 bg-black/42"
                style={{ height: `${draftZone[1] * 100}%` }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/42"
                style={{ height: `${(1 - draftZone[3]) * 100}%` }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-0 bg-black/42"
                style={{
                  top: `${draftZone[1] * 100}%`,
                  height: `${(draftZone[3] - draftZone[1]) * 100}%`,
                  width: `${draftZone[0] * 100}%`,
                }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-0 bg-black/42"
                style={{
                  top: `${draftZone[1] * 100}%`,
                  height: `${(draftZone[3] - draftZone[1]) * 100}%`,
                  width: `${(1 - draftZone[2]) * 100}%`,
                }}
              />

              {/* Editable Safety Zone Box */}
              <div
                role="region"
                aria-label={t('安全区交互框选框', 'Interactive safety zone box')}
                onPointerDown={handleZonePointerDown('move')}
                onPointerMove={handleZonePointerMove}
                onPointerUp={handleZonePointerUp}
                onPointerCancel={handleZonePointerUp}
                style={{
                  left: `${draftZone[0] * 100}%`,
                  top: `${draftZone[1] * 100}%`,
                  width: `${(draftZone[2] - draftZone[0]) * 100}%`,
                  height: `${(draftZone[3] - draftZone[1]) * 100}%`,
                }}
                className={`absolute touch-none rounded-[14px] border-2 border-[#0A84FF] bg-[#0A84FF]/[0.08] shadow-[0_0_0_1px_rgba(255,255,255,0.28),0_12px_32px_rgba(0,0,0,0.35)] ${
                  isDraggingZone ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 overflow-hidden rounded-[12px]"
                >
                  <div className="absolute inset-y-0 left-1/3 w-px bg-white/18" />
                  <div className="absolute inset-y-0 left-2/3 w-px bg-white/18" />
                  <div className="absolute inset-x-0 top-1/3 h-px bg-white/18" />
                  <div className="absolute inset-x-0 top-2/3 h-px bg-white/18" />
                </div>

                <div
                  className={`pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/18 bg-[#141416]/88 px-2.5 py-0.5 text-[10.5px] font-medium text-white shadow-md backdrop-blur-xl ${
                    draftZone[1] * mediaProjection.height + mediaProjection.top < 42
                      ? 'top-2'
                      : '-top-8'
                  }`}
                >
                  <span>{t('拖动四角调整安全区', 'Drag corners to resize')}</span>
                  <span className="mx-1.5 text-white/30">·</span>
                  <span className="telemetry-num text-[#64B5FF]">
                    {Math.round(draftZone[0] * 100)}%,{Math.round(draftZone[1] * 100)}% →{' '}
                    {Math.round(draftZone[2] * 100)}%,{Math.round(draftZone[3] * 100)}%
                  </span>
                </div>

                {(
                  [
                    { id: 'nw', pos: '-left-3 -top-3', cursor: 'cursor-nwse-resize' },
                    { id: 'ne', pos: '-right-3 -top-3', cursor: 'cursor-nesw-resize' },
                    { id: 'sw', pos: '-bottom-3 -left-3', cursor: 'cursor-nesw-resize' },
                    { id: 'se', pos: '-bottom-3 -right-3', cursor: 'cursor-nwse-resize' },
                  ] as const
                ).map(({ id, pos, cursor }) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={t(
                      `调整安全区角点 ${id.toUpperCase()}`,
                      `Resize zone corner ${id.toUpperCase()}`
                    )}
                    onPointerDown={handleZonePointerDown(id)}
                    onPointerMove={handleZonePointerMove}
                    onPointerUp={handleZonePointerUp}
                    onPointerCancel={handleZonePointerUp}
                    className={`absolute ${pos} ${cursor} flex h-6 w-6 touch-none items-center justify-center rounded-full focus:outline-none`}
                  >
                    <span className="h-3.5 w-3.5 rounded-full border-2 border-[#0A84FF] bg-white shadow-[0_2px_6px_rgba(0,0,0,0.42)] transition-transform hover:scale-115 active:scale-95" />
                  </button>
                ))}
              </div>
            </div>

            {/* Floating Zone Edit Confirmation Bar */}
            <div className="absolute inset-x-3 bottom-3.5 flex justify-center">
              <div className="flex items-center gap-1.5 rounded-full border border-white/16 bg-[#141416]/88 p-1.5 text-[12px] text-white shadow-[0_12px_32px_rgba(0,0,0,0.48)] backdrop-blur-2xl backdrop-saturate-[180%]">
                <button
                  type="button"
                  onClick={handleResetDraftZone}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-white/80 transition-all duration-150 hover:bg-white/12 hover:text-white active:scale-[0.97]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{t('默认', 'Reset')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCancelEditZone}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-white/80 transition-all duration-150 hover:bg-white/12 hover:text-white active:scale-[0.97]"
                >
                  <X className="h-3 w-3" />
                  <span>{t('取消', 'Cancel')}</span>
                </button>
                <button
                  type="button"
                  disabled={savingZone}
                  onClick={() => void handleSaveZone()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[#0A84FF] px-3.5 py-1 text-[11.5px] font-semibold text-white shadow-sm transition-all duration-150 hover:bg-[#1E8FFF] active:scale-[0.97] disabled:opacity-60"
                >
                  <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  <span>
                    {savingZone
                      ? t('保存中…', 'Saving…')
                      : t('保存安全区', 'Save Zone')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            V3 Top-Center Status Capsule:
            7-State Flammable Verdict + Live Spot Match Badge + Next-Stop Pill
           ================================================================ */}
        {!isEditingZone && (
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center sm:inset-x-4 sm:top-3.5">
            <div
              role="status"
              aria-live="polite"
              style={{
                boxShadow: `0 14px 38px -8px rgba(0,0,0,0.52), 0 0 0 1px ${statusUI.ringColor}`,
              }}
              className={`flex max-w-full items-center bg-[#141416]/86 text-[#F5F5F7] backdrop-blur-2xl backdrop-saturate-[180%] transition-[padding,border-radius,box-shadow,background-color,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                projectorMode
                  ? 'gap-4 rounded-[28px] px-5 py-3 sm:gap-5 sm:px-7 sm:py-3.5'
                  : 'gap-3 rounded-full px-4 py-2 sm:gap-4 sm:px-5 sm:py-2.5'
              }`}
            >
              {/* Semantic Status Beacon */}
              <div className="relative flex shrink-0 items-center justify-center">
                {statusUI.pulse && (
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: statusUI.dotColor }}
                    className={`animate-sentinel-beacon absolute rounded-full ${
                      projectorMode ? 'h-4 w-4' : 'h-3 w-3'
                    }`}
                  />
                )}
                <span
                  style={{ backgroundColor: statusUI.dotColor }}
                  className={`relative flex items-center justify-center rounded-full text-white shadow-sm transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    projectorMode ? 'h-9 w-9 sm:h-10 sm:w-10' : 'h-7 w-7'
                  }`}
                >
                  <StatusIcon
                    className={projectorMode ? 'h-5 w-5 sm:h-6 sm:w-6' : 'h-3.5 w-3.5'}
                    strokeWidth={2.2}
                  />
                </span>
              </div>

              {/* Primary 7-State Flammable Headline + Subtitle */}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`truncate font-semibold leading-tight text-white transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      projectorMode
                        ? 'text-[18px] tracking-[-0.03em] sm:text-[26px] md:text-[30px]'
                        : 'text-[13.5px] tracking-[-0.02em] sm:text-[15px]'
                    }`}
                  >
                    {statusUI.headline}
                  </span>
                  {data.sound_alert_active && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF453A]/25 px-2 py-0.5 text-[10px] font-semibold text-[#FF7B73]">
                      <BellRing className="h-3 w-3" />
                      <span className="hidden sm:inline">{t('当场提醒', 'Alert')}</span>
                    </span>
                  )}
                </div>
                <div
                  className={`flex items-center gap-2 truncate text-white/70 ${
                    projectorMode
                      ? 'mt-0.5 text-[12px] sm:text-[13.5px]'
                      : 'text-[10.5px] sm:text-[11px]'
                  }`}
                >
                  <span className="truncate">{statusUI.subtitle}</span>
                  <span className="telemetry-num shrink-0 rounded-full bg-white/12 px-1.5 py-0.5 text-[10px] font-semibold text-white sm:hidden">
                    {data.v3_state === 'UNKNOWN_SPOT'
                      ? spotMatchChip.text
                      : `${data.active_spot_id} · ${spotMatchChip.text}`}
                  </span>
                </div>
              </div>

              {/* Hairline Divider */}
              <div
                aria-hidden="true"
                className={`hidden shrink-0 bg-white/15 sm:block ${
                  projectorMode ? 'h-10 w-px' : 'h-7 w-px'
                }`}
              />

              {/* Live Spot Match Badge + Hazard Score / Occupancy Tile */}
              <div className="hidden shrink-0 items-center gap-3 sm:flex">
                <div className="text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <span
                      className={`rounded-full bg-white/12 font-mono font-semibold text-white ${
                        projectorMode ? 'px-2.5 py-0.5 text-[12px]' : 'px-2 py-0.5 text-[10.5px]'
                      }`}
                    >
                      {data.v3_state === 'UNKNOWN_SPOT'
                        ? '?'
                        : `${data.active_spot_id}${localizedSpotName ? ` ${localizedSpotName}` : ''}`}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-end gap-1.5">
                    <span
                      className={`telemetry-num rounded-full px-2 py-0.5 font-medium ${chipToneClass} ${
                        projectorMode ? 'text-[10.5px]' : 'text-[9.5px]'
                      }`}
                    >
                      {spotMatchChip.text}
                    </span>
                  </div>
                </div>

                <div className="rounded-2xl bg-white/[0.08] px-2.5 py-1 text-right">
                  <div
                    className={`tracking-[0.04em] text-white/55 ${
                      projectorMode ? 'text-[9.5px]' : 'text-[8.5px]'
                    }`}
                  >
                    {activeTopItem ? t('隐患分', 'SCORE') : t('占用率', 'OCC')}
                  </div>
                  <div
                    style={{
                      color:
                        activeTopItem || data.occupancy_ratio >= 0.03
                          ? statusUI.accentText
                          : '#F5F5F7',
                    }}
                    className={`telemetry-num font-semibold leading-tight transition-colors duration-200 ${
                      projectorMode ? 'text-[17px] sm:text-[20px]' : 'text-[13.5px]'
                    }`}
                  >
                    {activeTopItem ? activeTopItem.hazard_score.toFixed(1) : `${occPct}%`}
                  </div>
                </div>
              </div>
            </div>

            {/* Sleek Clickable Next-Stop Guidance Pill */}
            {nextSpot && (
              <button
                type="button"
                onClick={() => onGotoPreset && void onGotoPreset(nextSpot.id)}
                className={`pointer-events-auto mt-1.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium shadow-[0_6px_20px_rgba(0,0,0,0.34)] backdrop-blur-xl backdrop-saturate-[180%] transition-all duration-200 active:scale-[0.97] ${
                  nextSpot.repeat_dumping
                    ? 'border-[#FF9F0A]/45 bg-[#1C1710]/86 text-[#FFD27D] hover:bg-[#261F14]/92'
                    : 'border-white/14 bg-[#141416]/78 text-white/88 hover:bg-[#1C1C1E]/90'
                }`}
              >
                <ArrowRight className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  {t('下一站：', 'Next: ')}
                  <strong className="font-semibold text-white">
                    {nextSpot.id} {spotLabel(nextSpot.name)}
                  </strong>
                </span>
                {nextSpot.repeat_dumping && (
                  <span className="shrink-0 rounded-full bg-[#FF9F0A]/24 px-1.5 py-0.5 text-[10px] font-semibold text-[#FFB340]">
                    {t('反复堆放 · 优先双检', 'Repeat · ×2 Priority')}
                  </span>
                )}
              </button>
            )}
          </div>
        )}

        {/* ================================================================
            Floating Micro-Telemetry Bar (Bottom-Left) + Round/Mode Pill (Bottom-Right)
           ================================================================ */}
        {!isEditingZone && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-wrap items-end justify-between gap-2 sm:inset-x-4 sm:bottom-3.5">
            {/* Bottom-Left Vision Quality Micro-Telemetry Pill */}
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full border border-white/12 bg-[#141416]/78 text-[#F5F5F7] shadow-[0_6px_20px_rgba(0,0,0,0.3)] backdrop-blur-xl backdrop-saturate-[180%] ${
                projectorMode ? 'px-4 py-2 text-[12px]' : 'px-3.5 py-1.5 text-[11px]'
              }`}
            >
              <div
                className="flex items-center gap-1.5"
                title={t('画面平均亮度 (0–255)', 'Frame Luminance (0–255)')}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: lumOk ? '#30D158' : '#5E5CE6' }}
                />
                <span className="text-white/55">{t('亮度', 'Lum')}</span>
                <span className="telemetry-num font-medium text-white">
                  {Math.round(data.quality.brightness)}
                </span>
              </div>

              <span aria-hidden="true" className="h-3 w-px bg-white/14" />

              <div
                className="flex items-center gap-1.5"
                title={t('拉普拉斯清晰度方差', 'Laplacian Sharpness Variance')}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: sharpOk ? '#30D158' : '#5E5CE6' }}
                />
                <span className="text-white/55">{t('清晰度', 'Sharp')}</span>
                <span className="telemetry-num font-medium text-white">
                  {Math.round(data.quality.sharpness)}
                </span>
              </div>

              <span aria-hidden="true" className="h-3 w-px bg-white/14" />

              <div
                className="flex items-center gap-1.5"
                title={t('单应性配准置信度', 'Homography Alignment Confidence')}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: alignOk ? '#30D158' : '#FF9F0A' }}
                />
                <span className="text-white/55">{t('配准', 'Align')}</span>
                <span className="telemetry-num font-medium text-white">{alignPct}%</span>
              </div>

              <span aria-hidden="true" className="h-3 w-px bg-white/14" />

              <div
                className="flex items-center gap-1.5"
                title={t('当前巡查轮次', 'Current Patrol Round')}
              >
                <span className="text-white/55">{t('轮次', 'Round')}</span>
                <span className="telemetry-num font-medium text-white">R{patrolRound}</span>
              </div>
            </div>

            {/* Bottom-Right Subtle Mode & Telemetry Chip */}
            <div className="hidden items-center gap-2 rounded-full border border-white/12 bg-[#141416]/76 px-3 py-1.5 text-[11px] text-white/80 backdrop-blur-xl backdrop-saturate-[180%] md:flex">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor:
                    data.mode === 'track'
                      ? '#0A84FF'
                      : data.mode === 'patrol' && data.patrol_running
                        ? '#30D158'
                        : '#98989D',
                }}
              />
              <span className="font-medium text-white">
                {formatModeLabel(data.mode, data.patrol_running, locale)}
              </span>
              <span aria-hidden="true" className="h-3 w-px bg-white/14" />
              <span className="telemetry-num text-white/65">
                {Math.round(data.fps)} FPS · {Math.round(data.latency_ms)}ms
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ================================================================
          Control Dock:
          1) Overlay Switcher + Prominent `+1 巡查轮` + Edit Zone + Capture Ref
          2) Inline Quick Spot Strip (`A/B/C` + repeat flag) & Auto-Patrol Chip
          3) Guide 6 Single-Row 7-Pill Quick Demo Dock
         ================================================================ */}
      <div className="border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Segmented Overlay Switcher */}
          <div
            role="tablist"
            aria-label={t('视觉叠加模式', 'Vision overlay mode')}
            className="apple-segmented inline-flex items-center gap-0.5"
          >
            {OVERLAY_OPTIONS.map(({ id, zhLabel, enLabel, zhShort, enShort, Icon }) => {
              const active = overlay === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onOverlayChange(id)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[12px] font-medium transition-all duration-200 active:scale-[0.97] ${
                    active
                      ? 'apple-segmented-thumb text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                  <span className="hidden sm:inline">{t(zhLabel, enLabel)}</span>
                  <span className="sm:hidden">{t(zhShort, enShort)}</span>
                </button>
              );
            })}
          </div>

          {/* Right Action Cluster: +1 Patrol Round + Edit Zone + Capture Baseline */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Prominent +1 Patrol Round Demo Action (Round 1 -> 2 sound -> 3 doubled score) */}
            {onAdvanceRound && (
              <button
                type="button"
                disabled={advancingRound}
                onClick={() => void handleAdvanceRoundClick()}
                title={t(
                  '推进下一巡查轮次（演示连续 2 轮响铃提醒与第 3 轮 2× 分值翻倍）',
                  'Advance to next patrol round (demo Round 2 alert & Round 3 ×2 score)'
                )}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--accent-warn)]/40 bg-[var(--accent-warn)]/12 px-3.5 py-2 text-[12.5px] font-semibold text-[var(--accent-warn)] transition-all duration-200 hover:bg-[var(--accent-warn)]/20 active:scale-[0.97] disabled:opacity-60"
              >
                <FastForward className="h-3.5 w-3.5" strokeWidth={2.2} />
                <span>{t('+1 巡查轮', '+1 Round')}</span>
                <span className="telemetry-num rounded-full bg-[var(--accent-warn)]/18 px-1.5 py-0.5 text-[10px] font-bold leading-none">
                  R{patrolRound}
                </span>
              </button>
            )}

            {/* Interactive Safety Zone (ROI) Editor Toggle */}
            <button
              type="button"
              onClick={isEditingZone ? handleCancelEditZone : handleStartEditZone}
              className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-2 text-[12px] font-medium transition-all duration-200 active:scale-[0.97] ${
                isEditingZone
                  ? 'border-[var(--accent-brand)] bg-[var(--accent-brand)]/12 text-[var(--accent-brand)]'
                  : zoneSavedFeedback
                    ? 'border-[var(--accent-clear)]/40 bg-[var(--accent-clear)]/12 text-[var(--accent-clear)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]'
              }`}
            >
              {zoneSavedFeedback ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                  <span>{t('安全区已保存', 'Zone Saved')}</span>
                </>
              ) : isEditingZone ? (
                <>
                  <X className="h-3.5 w-3.5" strokeWidth={2.2} />
                  <span>{t('退出框选', 'Cancel Edit')}</span>
                </>
              ) : (
                <>
                  <Crop className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>{t('框选安全区', 'Edit Zone')}</span>
                </>
              )}
            </button>

            {/* Primary Capture Baseline (R) Pill Button */}
            <button
              type="button"
              onClick={handleCaptureClick}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-[12.5px] font-medium text-white shadow-[0_2px_8px_-2px_rgba(0,113,227,0.42)] transition-all duration-200 active:scale-[0.97]"
              style={{
                backgroundColor: capturedFeedback
                  ? 'var(--accent-clear)'
                  : 'var(--accent-brand)',
              }}
            >
              {capturedFeedback ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  <span>{t('基准已更新', 'Baseline Captured')}</span>
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>{t('采空楼道基准', 'Capture Ref')}</span>
                  <kbd className="rounded-full bg-white/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white">
                    R
                  </kbd>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Inline Quick Spot Strip (A / B / C + Repeat Flag + Auto-Patrol Chip) */}
        {showQuickPresetStrip && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
            <div
              role="group"
              aria-label={t('快速切换巡检点位', 'Quick patrol checkpoints')}
              className="flex flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {data.presets.map((preset) => {
                const isSelected = preset.id === data.active_spot_id;
                const dotColor = presetStateDotColor(preset.last_state, preset.repeat_dumping);
                const label = spotLabel(preset.name);
                const locCoeff = preset.location_coeff;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={!onGotoPreset}
                    onClick={() => onGotoPreset && void onGotoPreset(preset.id)}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[11.5px] font-medium transition-all duration-200 active:scale-[0.97] disabled:cursor-default ${
                      isSelected
                        ? 'border-[var(--accent-brand)]/40 bg-[var(--accent-brand)]/12 text-[var(--accent-brand)] shadow-[0_1px_4px_rgba(0,113,227,0.12)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span className="font-mono font-semibold">{preset.id}</span>
                    {label && (
                      <span
                        className={`hidden sm:inline ${
                          isSelected
                            ? 'text-[var(--accent-brand)]/85'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {label}
                      </span>
                    )}
                    {typeof locCoeff === 'number' && (
                      <span className="telemetry-num text-[10px] text-[var(--text-muted)]">
                        ×{Number.isInteger(locCoeff) ? locCoeff : locCoeff.toFixed(1)}
                      </span>
                    )}
                    {preset.repeat_dumping && (
                      <span className="rounded-full bg-[var(--accent-warn)]/18 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-warn)]">
                        {t('反复堆放', 'Repeat')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {onTogglePatrol && (
              <button
                type="button"
                aria-pressed={isPatrolActive}
                onClick={() => void onTogglePatrol(!isPatrolActive)}
                title={
                  !data.gimbal.torque_enabled
                    ? t('舵机自由手调中，请先开启扭矩', 'Torque released — enable torque to patrol')
                    : t('一键启停多点自动巡查 (Space)', 'Toggle auto-patrol (Space)')
                }
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[11.5px] font-medium transition-all duration-200 active:scale-[0.97] ${
                  isPatrolActive
                    ? 'border-[var(--accent-clear)]/35 bg-[var(--accent-clear)]/14 text-[var(--accent-clear)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {isPatrolActive ? (
                  <>
                    <Pause className="h-3 w-3 fill-current" />
                    <span>{t('暂停巡查', 'Pause Patrol')}</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3 fill-current" />
                    <span>{t('自动巡查', 'Auto-Patrol')}</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {/* Guide 6 Single-Row 7-Pill Integration Simulation Dock */}
        {showScenarioStrip && (
          <div className="mt-2.5 border-t border-[var(--border-subtle)] pt-2.5">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                  {t('集成仿真场景', 'Integration Sim Scenarios')}
                </span>
                <span className="rounded-full bg-[#5856D6]/[0.10] px-1.5 py-0.5 text-[9.5px] font-medium text-[#4340B8] dark:bg-[#5E5CE6]/[0.18] dark:text-[#A5A3FF]">
                  {t('仅测流程 · 非模型准确率', 'Flow Only · Not Model Accuracy')}
                </span>
              </div>
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t(activeScenarioMeta.zhTag, activeScenarioMeta.enTag)}
              </span>
            </div>

            <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {SCENARIO_ITEMS.map((item) => {
                const isActive =
                  data.sim_scenario === item.id ||
                  (item.id === 'cardboard_boxes' &&
                    (data.sim_scenario === 'box' || data.sim_scenario === 'ebike')) ||
                  (item.id === 'metal_chair' && data.sim_scenario === 'bicycle');
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={isActive}
                    title={t(item.zhTag, item.enTag)}
                    onClick={() => onSelectScenario(item.id)}
                    style={
                      isActive
                        ? {
                            backgroundColor: item.activeBg,
                            color: '#FFFFFF',
                            boxShadow: `0 2px 10px -2px ${item.activeBg}70`,
                          }
                        : undefined
                    }
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition-all duration-200 active:scale-[0.97] ${
                      isActive
                        ? 'border border-transparent'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{
                        backgroundColor: isActive ? '#FFFFFF' : item.dotColor,
                      }}
                    />
                    <span>{t(item.zhLabel, item.enLabel)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default VisionViewport;
