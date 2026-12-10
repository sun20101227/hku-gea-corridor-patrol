import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Cpu,
  Keyboard,
  Loader2,
  Lock,
  LockOpen,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { localizeBackendError, useLocale, type Locale } from '../i18n';
import { SERVO_CENTER, SERVO_MAX, clamp, formatSignedDeg } from '../lib/math';
import type {
  ActionError,
  ActionResult,
  CalibrationActionResult,
  GimbalTelemetry,
} from '../types/sentinel';
import { Collapsible, ModalShell, SegmentedControl, type SegmentedOption } from './ui';

export interface CalibrationModalProps {
  open: boolean;
  onClose: () => void;
  gimbal: GimbalTelemetry;
  onJog: (dy: number, dp: number) => Promise<ActionResult> | Promise<void> | void;
  onCenter: () => Promise<ActionResult> | Promise<void> | void;
  onCalibrate: (
    axis: 'both' | 'yaw' | 'pitch',
    confirm: string
  ) => Promise<CalibrationActionResult>;
}

type AxisSelection = 'both' | 'yaw' | 'pitch';
type StepMode = 'fine' | 'coarse';
type SemTone = 'brand' | 'clear' | 'warn' | 'danger' | 'review';
type StepState = 'done' | 'active' | 'warn' | 'armed' | 'idle';

interface CalibrationFeedback {
  ok: boolean;
  axis: AxisSelection;
  simulated: boolean;
  rawMessage: string;
  error?: ActionError;
  yaw?: number;
  pitch?: number;
  yawOffset?: number;
  pitchOffset?: number;
}

const CENTER_TOLERANCE = 3;
const NEAR_CENTER_TICKS = 24;
/** ±45° fine-alignment balance window (±512 ticks around 2048). */
const FINE_WINDOW_HALF_TICKS = 512;

const STEP_TICKS: Record<StepMode, number> = { fine: 40, coarse: 120 };

const JOG_BTN_CLASS =
  'apple-press squircle-control flex h-10 w-10 cursor-pointer items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40';

const INTERACTIVE_JOG_BLOCK_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a[href]',
  '[contenteditable="true"]',
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="tablist"]',
].join(', ');

const STS3215_REGISTERS: ReadonlyArray<{ reg: string; zh: string; en: string }> = [
  { reg: 'ADDR_OFFSET = 31', zh: '中位偏移回读（2 字节）', en: 'Midpoint offset readback (2B)' },
  { reg: 'ADDR_MODE = 33', zh: '预检 0 = 位置模式', en: 'Preflight 0 = position mode' },
  { reg: 'ADDR_TORQUE = 40 → 128', zh: '写入当前机械位为 2048', en: 'Write current pose as 2048' },
  { reg: 'ADDR_EEPROM_LOCK = 55', zh: '写入前后自动解锁/重锁', en: 'Auto-unlock & relock EEPROM' },
];

function toneBox(tone: SemTone): React.CSSProperties {
  return {
    backgroundColor: `var(--sem-${tone}-tint)`,
    border: `1px solid var(--sem-${tone}-border)`,
    color: 'var(--text-primary)',
  };
}

function isBlockedJogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return true;
  return (
    target.matches(INTERACTIVE_JOG_BLOCK_SELECTOR) ||
    Boolean(target.closest(INTERACTIVE_JOG_BLOCK_SELECTOR))
  );
}

function isLoopbackOrigin(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  );
}

function formatSignedTicks(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

function localizeCalibrationFailure(
  error: ActionError | undefined,
  rawMessage: string,
  locale: Locale
): string {
  const lower = (error?.message ?? rawMessage).toLowerCase();
  if (lower.includes('final midpoint check failed')) {
    return locale === 'zh'
      ? '中位回读校验未落在 2048 ±3 刻容差内，请检查机械负载或限位后重试。'
      : 'Final midpoint readback fell outside 2048 ±3 ticks — inspect mechanical load before retrying.';
  }
  if (lower.includes('invalid axis')) {
    return locale === 'zh'
      ? '目标校准轴参数无效，请重新选择校准轴。'
      : 'Invalid target axis selection — choose an axis and retry.';
  }
  return localizeBackendError(error ?? rawMessage, locale);
}

function StepBadge({ step, state }: { step: number; state: StepState }) {
  const styleMap: Record<StepState, React.CSSProperties> = {
    done: { backgroundColor: 'var(--sem-clear-solid)', color: '#ffffff' },
    armed: { backgroundColor: 'var(--sem-danger-solid)', color: '#ffffff' },
    warn: { backgroundColor: 'var(--sem-warn-solid)', color: '#ffffff' },
    active: { backgroundColor: 'var(--action-primary-bg)', color: 'var(--action-primary-fg)' },
    idle: { backgroundColor: 'var(--surface-control)', color: 'var(--text-muted)' },
  };
  return (
    <span
      className="num-mono inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold transition-colors duration-150"
      style={styleMap[state]}
      aria-hidden="true"
    >
      {state === 'done' ? <Check className="h-3 w-3" strokeWidth={2.6} /> : step}
    </span>
  );
}

interface ServoTickCardProps {
  title: string;
  servoId: number;
  tick: number;
  deg: number;
  selected: boolean;
  offsetLabel: string;
  centeredLabel: string;
  ticksUnit: string;
  outOfWindowLabel: string;
}

function ServoTickCard({
  title,
  servoId,
  tick,
  deg,
  selected,
  offsetLabel,
  centeredLabel,
  ticksUnit,
  outOfWindowLabel,
}: ServoTickCardProps) {
  const rounded = Math.round(tick);
  const offset = rounded - SERVO_CENTER;
  const isCentered = Math.abs(offset) <= CENTER_TOLERANCE;
  const norm = clamp(offset / FINE_WINDOW_HALF_TICKS, -1, 1);
  const exceedsWindow = Math.abs(offset) > FINE_WINDOW_HALF_TICKS;

  const posScale = offset > 0 ? Math.max(0.03, norm) : 0;
  const negScale = offset < 0 ? Math.max(0.03, -norm) : 0;

  // Restrained offset coloring: clear green within ±3 ticks, neutral ink within ±45°, amber only beyond ±45°
  const barColor = isCentered
    ? 'var(--sem-clear-solid)'
    : exceedsWindow
      ? 'var(--sem-warn-solid)'
      : 'var(--action-primary-bg)';

  const offsetTextColor = isCentered
    ? 'var(--sem-clear-text)'
    : exceedsWindow
      ? 'var(--sem-warn-text)'
      : 'var(--text-primary)';

  const degTextColor = isCentered
    ? 'var(--sem-clear-text)'
    : exceedsWindow
      ? 'var(--sem-warn-text)'
      : 'var(--text-secondary)';

  return (
    <div
      className={`squircle-card flex flex-col gap-2 bg-[var(--surface-card)] p-3 shadow-[var(--elev-1)] transition-opacity duration-200 ${
        selected
          ? 'border border-[var(--border-strong)] opacity-100'
          : 'border border-[var(--border-subtle)] opacity-50'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-[var(--text-primary)]">{title}</span>
        <span className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
          ID {servoId}
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1">
          <span className="num-display text-[22px] leading-none font-semibold tracking-[-0.035em] text-[var(--text-primary)]">
            {rounded}
          </span>
          <span className="num-mono text-[11px] text-[var(--text-dim)]">/ {SERVO_MAX}</span>
        </div>
        <span className="num-mono text-[12px] font-semibold" style={{ color: degTextColor }}>
          {formatSignedDeg(deg)}
        </span>
      </div>

      {/* Zoomed ±45° GPU scaleX() fine balance bar */}
      <div className="flex flex-col gap-1">
        <div
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-control)]"
          aria-hidden="true"
        >
          <div
            className="absolute inset-y-0 right-1/2 w-1/2 origin-right rounded-l-full transition-transform duration-150"
            style={{ backgroundColor: barColor, transform: `scaleX(${negScale})` }}
          />
          <div
            className="absolute inset-y-0 left-1/2 w-1/2 origin-left rounded-r-full transition-transform duration-150"
            style={{ backgroundColor: barColor, transform: `scaleX(${posScale})` }}
          />
          {isCentered && (
            <div
              className="absolute top-1/2 left-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ backgroundColor: 'var(--sem-clear-solid)' }}
            />
          )}
          <div className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-[var(--text-primary)] opacity-40" />
        </div>
        <div className="num-mono flex items-center justify-between text-[11px] text-[var(--text-dim)]">
          <span>-45°</span>
          <span>0°</span>
          <span>+45°</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="type-micro">{offsetLabel}</span>
        <span className="inline-flex items-baseline gap-1 font-semibold" style={{ color: offsetTextColor }}>
          <span className="num-mono">Δ {formatSignedTicks(offset)}</span>
          {isCentered ? (
            <span>{centeredLabel}</span>
          ) : exceedsWindow ? (
            <span>{outOfWindowLabel}</span>
          ) : (
            <span className="font-normal text-[var(--text-muted)]">{ticksUnit}</span>
          )}
        </span>
      </div>
    </div>
  );
}

export const CalibrationModal: React.FC<CalibrationModalProps> = ({
  open,
  onClose,
  gimbal,
  onJog,
  onCenter,
  onCalibrate,
}) => {
  const { locale, t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();

  const titleId = useId();
  const confirmInputId = useId();
  const registerPanelId = useId();
  const formId = useId();

  const [stepMode, setStepMode] = useState<StepMode>('fine');
  const [axis, setAxis] = useState<AxisSelection>('both');
  const [hasReviewedAxis, setHasReviewedAxis] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [isWriting, setIsWriting] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [attemptedInvalidSubmit, setAttemptedInvalidSubmit] = useState(false);
  const [showRegisters, setShowRegisters] = useState(false);
  const [jogPadFocused, setJogPadFocused] = useState(false);
  const [jogError, setJogError] = useState<ActionError | null>(null);
  const [feedback, setFeedback] = useState<CalibrationFeedback | null>(null);

  const jogPadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stepSize = STEP_TICKS[stepMode];
  const trimmedConfirm = confirmText.trim();
  const isConfirmed = trimmedConfirm === 'YES';
  const hasLowercaseYes = !isConfirmed && trimmedConfirm.toUpperCase() === 'YES';
  const isRemoteHost = useMemo(() => !isLoopbackOrigin(), []);

  useEffect(() => {
    if (!open) return;
    setHasReviewedAxis(false);
    setConfirmText('');
    setFeedback(null);
    setJogError(null);
    setIsWriting(false);
    setAttemptedInvalidSubmit(false);
    setShowRegisters(false);
    setShakeKey(0);
  }, [open]);

  const handleRequestClose = useCallback(() => {
    if (!isWriting) onClose();
  }, [isWriting, onClose]);

  const promptAdminSignIn = useCallback(() => {
    openSignIn(
      t(
        '请先登录管理员账号，再执行 STS3215 微调或中位 EEPROM 校准。',
        'Sign in as admin to jog servos or write STS3215 midpoint EEPROM.'
      )
    );
  }, [openSignIn, t]);

  const triggerShake = useCallback(() => {
    setShakeKey((prev) => prev + 1);
  }, []);

  const runJogCommand = useCallback(
    async (fn: () => Promise<ActionResult> | Promise<void> | void) => {
      if (isWriting) return;
      if (isWriteLocked) {
        promptAdminSignIn();
        return;
      }
      setJogError(null);
      try {
        const res = await fn();
        if (mountedRef.current && res && !res.ok && res.error && res.error.status !== 401) {
          setJogError(res.error);
        }
      } catch {
        // Surfaced via hardware telemetry / backend error state
      }
    },
    [isWriting, isWriteLocked, promptAdminSignIn]
  );

  // Scoped Arrow-key jog ONLY when the dedicated focusable jog pad itself holds focus
  // (NEVER hijacks INPUT, TEXTAREA, BUTTON, [role="radio"], [role="radiogroup"], or [role="switch"])
  const handleJogPadKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isWriting || isWriteLocked) return;
      if (e.target !== e.currentTarget || isBlockedJogTarget(e.target)) return;

      const deltaMap: Record<string, [number, number]> = {
        ArrowUp: [0, stepSize],
        ArrowDown: [0, -stepSize],
        ArrowLeft: [-stepSize, 0],
        ArrowRight: [stepSize, 0],
      };
      const delta = deltaMap[e.key];
      if (!delta) return;

      e.preventDefault();
      e.stopPropagation();
      void runJogCommand(() => onJog(delta[0], delta[1]));
    },
    [isWriting, isWriteLocked, stepSize, runJogCommand, onJog]
  );

  const executeCalibration = useCallback(async () => {
    if (isWriting) return;
    if (isWriteLocked) {
      promptAdminSignIn();
      return;
    }
    if (!isConfirmed) {
      setAttemptedInvalidSubmit(true);
      triggerShake();
      inputRef.current?.focus();
      return;
    }
    if (gimbal.moving) {
      triggerShake();
      return;
    }

    setIsWriting(true);
    setFeedback(null);
    setJogError(null);
    setAttemptedInvalidSubmit(false);

    try {
      const result = await onCalibrate(axis, trimmedConfirm);
      if (!mountedRef.current) return;
      setFeedback({
        ok: Boolean(result.ok),
        axis,
        simulated: gimbal.simulated,
        rawMessage: result.message,
        error: result.error,
        yaw: result.yaw,
        pitch: result.pitch,
        yawOffset: result.yaw_offset,
        pitchOffset: result.pitch_offset,
      });
      if (result.ok) {
        setConfirmText('');
      } else {
        triggerShake();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        ok: false,
        axis,
        simulated: gimbal.simulated,
        rawMessage: err instanceof Error ? err.message : 'Calibration request failed.',
      });
      triggerShake();
    } finally {
      if (mountedRef.current) setIsWriting(false);
    }
  }, [
    isWriting,
    isWriteLocked,
    promptAdminSignIn,
    isConfirmed,
    gimbal.moving,
    gimbal.simulated,
    onCalibrate,
    axis,
    trimmedConfirm,
    triggerShake,
  ]);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void executeCalibration();
    },
    [executeCalibration]
  );

  const handleConfirmInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      void executeCalibration();
    },
    [executeCalibration]
  );

  // Clean 1 -> 2 -> 3 progression
  const yawReady = Math.abs(Math.round(gimbal.yaw) - SERVO_CENTER) <= NEAR_CENTER_TICKS;
  const pitchReady = Math.abs(Math.round(gimbal.pitch) - SERVO_CENTER) <= NEAR_CENTER_TICKS;
  const selectedAxesNearCenter =
    axis === 'both' ? yawReady && pitchReady : axis === 'yaw' ? yawReady : pitchReady;

  const step1State: StepState = gimbal.moving
    ? 'warn'
    : selectedAxesNearCenter && (gimbal.connected || gimbal.simulated)
      ? 'done'
      : 'active';

  const step2State: StepState =
    feedback?.ok || isConfirmed || (step1State === 'done' && (hasReviewedAxis || confirmText.length > 0))
      ? 'done'
      : step1State === 'done' || hasReviewedAxis
        ? 'active'
        : 'idle';

  const step3State: StepState = feedback?.ok
    ? 'done'
    : isConfirmed && !gimbal.moving && !isWriteLocked
      ? 'armed'
      : isConfirmed && gimbal.moving
        ? 'warn'
        : step2State === 'done' || confirmText.length > 0
          ? 'active'
          : 'idle';

  const stepModeOptions = useMemo<ReadonlyArray<SegmentedOption<StepMode>>>(
    () => [
      { value: 'fine', label: t('精调 ±40', 'Fine ±40') },
      { value: 'coarse', label: t('粗调 ±120', 'Coarse ±120') },
    ],
    [t]
  );

  const axisOptions = useMemo<ReadonlyArray<SegmentedOption<AxisSelection>>>(
    () => [
      {
        value: 'both',
        label: t('双轴（1+2）', 'Both (1+2)'),
        title: t('同时校准舵机 1 偏航与舵机 2 俯仰', 'Calibrate Servo 1 Yaw and Servo 2 Pitch'),
      },
      {
        value: 'yaw',
        label: t('ID 1 偏航', 'ID 1 Yaw'),
        title: t('仅校准水平偏航轴（ID 1）', 'Calibrate Horizontal Yaw only (ID 1)'),
      },
      {
        value: 'pitch',
        label: t('ID 2 俯仰', 'ID 2 Pitch'),
        title: t('仅校准垂直俯仰轴（ID 2）', 'Calibrate Vertical Pitch only (ID 2)'),
      },
    ],
    [t]
  );

  const selectedAxisLabel =
    axis === 'both'
      ? t('双轴（ID 1 & 2）', 'Both Axes (ID 1 & 2)')
      : axis === 'yaw'
        ? t('舵机 1（偏航）', 'Servo 1 (Yaw)')
        : t('舵机 2（俯仰）', 'Servo 2 (Pitch)');

  const writeDisabled = !isConfirmed || isWriting || gimbal.moving || isWriteLocked;

  const localizedLastError = useMemo(
    () => (gimbal.last_error ? localizeBackendError(gimbal.last_error, locale) : null),
    [gimbal.last_error, locale]
  );
  const localizedJogError = useMemo(
    () => (jogError ? localizeBackendError(jogError, locale) : null),
    [jogError, locale]
  );

  const feedbackSummary = useMemo(() => {
    if (!feedback) return null;
    if (feedback.ok) {
      return feedback.simulated
        ? t(
            '已完成中位校准校验（2048，集成仿真模式，未写入物理舵机）。',
            'Midpoint verified at 2048 (integration sim — no physical EEPROM written).'
          )
        : t(
            'STS3215 中位 2048 已写入 EEPROM 并通过静止回读校验。',
            'STS3215 midpoint 2048 written to EEPROM and verified by stationary readback.'
          );
    }
    return localizeCalibrationFailure(feedback.error, feedback.rawMessage, locale);
  }, [feedback, locale, t]);

  const readbackPills = useMemo(() => {
    if (!feedback?.ok) return [];
    const items: Array<{ label: string; pos: number; offset?: number }> = [];
    if (
      (feedback.axis === 'both' || feedback.axis === 'yaw') &&
      (typeof feedback.yaw === 'number' || typeof feedback.yawOffset === 'number')
    ) {
      items.push({
        label: t('ID 1 偏航', 'ID 1 Yaw'),
        pos: Math.round(feedback.yaw ?? SERVO_CENTER),
        offset: feedback.yawOffset,
      });
    }
    if (
      (feedback.axis === 'both' || feedback.axis === 'pitch') &&
      (typeof feedback.pitch === 'number' || typeof feedback.pitchOffset === 'number')
    ) {
      items.push({
        label: t('ID 2 俯仰', 'ID 2 Pitch'),
        pos: Math.round(feedback.pitch ?? SERVO_CENTER),
        offset: feedback.pitchOffset,
      });
    }
    return items;
  }, [feedback, t]);

  // Serene header: Title + ONE Serial Status Chip + Close ONLY
  const serialDotColor = gimbal.simulated
    ? 'var(--sem-review-solid)'
    : gimbal.connected
      ? 'var(--sem-clear-solid)'
      : 'var(--sem-danger-solid)';

  const serialLabel = gimbal.simulated
    ? t('集成仿真', 'Sim Bus')
    : gimbal.connected
      ? t('串口已连', 'Serial Online')
      : t('串口离线', 'Serial Offline');

  const headerNode = (
    <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="squircle-control flex h-8 w-8 shrink-0 items-center justify-center bg-[var(--surface-control)] text-[var(--text-primary)]">
          <Compass className="h-[17px] w-[17px]" strokeWidth={1.9} />
        </div>
        <h2
          id={titleId}
          className="truncate text-[15px] font-semibold tracking-[var(--track-head,-0.02em)] text-[var(--text-primary)]"
        >
          {t('STS3215 舵机中位校准', 'STS3215 Midpoint Calibration')}
        </h2>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: serialDotColor }}
            aria-hidden="true"
          />
          <span>{serialLabel}</span>
        </span>
      </div>

      <button
        type="button"
        onClick={handleRequestClose}
        disabled={isWriting}
        aria-label={t('关闭中位校准弹窗', 'Close calibration modal')}
        className="apple-press flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-control)] text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
      >
        <X className="h-4 w-4" strokeWidth={2} />
      </button>
    </div>
  );

  // ONE unified authoritative state pill in the sticky footer (replaces 5x scattered indicators)
  const unifiedFooterPill = useMemo(() => {
    if (isWriteLocked) {
      return {
        label: t('只读模式 · 需登录', 'Read-Only'),
        icon: <Lock className="h-3.5 w-3.5" />,
        style: {
          backgroundColor: 'var(--surface-control)',
          color: 'var(--text-secondary)',
          border: '1px solid var(--border-subtle)',
        } as React.CSSProperties,
      };
    }
    if (isWriting) {
      return {
        label: t('正在写入 EEPROM…', 'Writing EEPROM…'),
        icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />,
        style: {
          backgroundColor: 'var(--sem-danger-tint)',
          color: 'var(--sem-danger-text)',
          border: '1px solid var(--sem-danger-border)',
        } as React.CSSProperties,
      };
    }
    if (gimbal.moving) {
      return {
        label: t('编码器运动中 · 请等待静止', 'Encoder Moving — Wait'),
        icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />,
        style: {
          backgroundColor: 'var(--sem-warn-tint)',
          color: 'var(--sem-warn-text)',
          border: '1px solid var(--sem-warn-border)',
        } as React.CSSProperties,
      };
    }
    if (!gimbal.connected && !gimbal.simulated) {
      return {
        label: t('串口离线 · 无法写入', 'Serial Offline'),
        icon: <XCircle className="h-3.5 w-3.5" />,
        style: {
          backgroundColor: 'var(--sem-danger-tint)',
          color: 'var(--sem-danger-text)',
          border: '1px solid var(--sem-danger-border)',
        } as React.CSSProperties,
      };
    }
    if (feedback?.ok && !isConfirmed) {
      return {
        label: t('中位校准已验证', 'Calibration Verified'),
        icon: <ShieldCheck className="h-3.5 w-3.5" />,
        style: {
          backgroundColor: 'var(--sem-clear-tint)',
          color: 'var(--sem-clear-text)',
          border: '1px solid var(--sem-clear-border)',
        } as React.CSSProperties,
      };
    }
    if (isConfirmed) {
      return {
        label: t('已武装 · 可写入 EEPROM 2048', 'Armed · Ready to Write EEPROM 2048'),
        icon: <ShieldAlert className="h-3.5 w-3.5" />,
        style: {
          backgroundColor: 'var(--sem-danger-tint)',
          color: 'var(--sem-danger-text)',
          border: '1px solid var(--sem-danger-border)',
        } as React.CSSProperties,
      };
    }
    return {
      label: t('已锁定 · 等待输入 YES', 'Locked'),
      icon: <Lock className="h-3.5 w-3.5" />,
      style: {
        backgroundColor: 'var(--surface-control)',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border-subtle)',
      } as React.CSSProperties,
    };
  }, [isWriteLocked, isWriting, gimbal.moving, gimbal.connected, gimbal.simulated, feedback?.ok, isConfirmed, t]);

  const footerNode = (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] px-5 py-3">
      <span
        role="status"
        aria-live="polite"
        className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors duration-150"
        style={unifiedFooterPill.style}
      >
        <span className="shrink-0">{unifiedFooterPill.icon}</span>
        <span className="truncate">{unifiedFooterPill.label}</span>
      </span>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={isWriting}
          onClick={handleRequestClose}
          className="apple-press inline-flex h-9 cursor-pointer items-center justify-center whitespace-nowrap rounded-full bg-[var(--surface-control)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {feedback?.ok ? t('完成', 'Done') : t('取消', 'Cancel')}
        </button>

        {isWriteLocked ? (
          <button
            type="button"
            onClick={promptAdminSignIn}
            className="apple-press inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--action-primary-bg)] px-4 text-[12.5px] font-semibold text-[var(--action-primary-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>{t('管理员登录以校准', 'Sign In to Calibrate')}</span>
          </button>
        ) : (
          <button
            type="submit"
            form={formId}
            disabled={writeDisabled}
            className="apple-press inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[12.5px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-danger-solid)] disabled:cursor-not-allowed"
            style={
              !writeDisabled
                ? {
                    backgroundColor: 'var(--sem-danger-solid)',
                    color: '#ffffff',
                    boxShadow: 'var(--elev-1)',
                  }
                : {
                    backgroundColor: 'var(--surface-control)',
                    color: 'var(--text-muted)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
          >
            {isWriting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t('正在写入…', 'Writing…')}</span>
              </>
            ) : (
              <>
                {!writeDisabled ? (
                  <ShieldAlert className="h-4 w-4" />
                ) : (
                  <Lock className="h-3.5 w-3.5" />
                )}
                <span>{t('写入中位校准', 'Write Midpoint Calibration')}</span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );

  // Recessed Arming Well surface transitions cleanly from slate -> crimson (armed) -> clear (verified)
  const armingWellStyle: React.CSSProperties =
    isConfirmed && !isWriteLocked
      ? toneBox('danger')
      : feedback?.ok && !isConfirmed
        ? toneBox('clear')
        : {
            backgroundColor: 'var(--surface-sunken)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-primary)',
          };

  return (
    <ModalShell
      open={open}
      onClose={handleRequestClose}
      zIndex={50}
      ariaLabel={t('STS3215 舵机中位校准', 'STS3215 Midpoint Calibration')}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-[760px]"
      shakeKey={shakeKey}
      initialFocusRef={isWriteLocked ? undefined : jogPadRef}
      closeOnBackdrop={!isWriting}
      header={headerNode}
      footer={footerNode}
      bodyClassName="px-5 py-4"
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {/* Conditional full-width notices (shown ONLY when active) */}
        {isWriteLocked && (
          <div
            role="status"
            className="squircle-card flex flex-wrap items-center justify-between gap-2.5 border border-[var(--border-strong)] bg-[var(--surface-sunken)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Lock className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
              <span>
                {t(
                  '当前为只读模式：登录管理员后方可微调云台或写入中位 EEPROM。',
                  'Read-only mode: sign in as admin to jog servos or write midpoint EEPROM.'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={promptAdminSignIn}
              className="apple-press inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full bg-[var(--action-primary-bg)] px-3 text-[11.5px] font-semibold text-[var(--action-primary-fg)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
            >
              {t('立即登录', 'Sign In')}
            </button>
          </div>
        )}

        {(localizedLastError || localizedJogError) && (
          <div
            role="alert"
            className="squircle-card flex items-start gap-2 px-3.5 py-2 text-[12px]"
            style={toneBox('danger')}
          >
            <XCircle
              className="mt-0.5 h-4 w-4 shrink-0"
              style={{ color: 'var(--sem-danger-text)' }}
            />
            <div className="min-w-0">
              <span className="font-semibold" style={{ color: 'var(--sem-danger-text)' }}>
                {t('总线告警：', 'Bus alert: ')}
              </span>
              <span>{localizedJogError ?? localizedLastError}</span>
            </div>
          </div>
        )}

        {!gimbal.torque_enabled && (
          <div
            role="status"
            className="squircle-card flex items-start gap-2 px-3.5 py-2 text-[12px]"
            style={toneBox('warn')}
          >
            <LockOpen
              className="mt-0.5 h-4 w-4 shrink-0"
              style={{ color: 'var(--sem-warn-text)' }}
            />
            <span>
              {t(
                '云台当前已卸力（扭矩关闭）：可轻托摄像头手动对正，微调键将重新上电锁紧。',
                'Freewheel active (Torque OFF): align gently by hand while supporting the camera; jog controls re-energize torque.'
              )}
            </span>
          </div>
        )}

        {/* ================================================================
            Desktop 2-Column Bench: Left Alignment Bench | Right Arming Chamber
           ================================================================ */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-[1.12fr_1fr] md:items-start">
          {/* LEFT COLUMN: Alignment Bench */}
          <section
            className="flex flex-col gap-3"
            aria-label={t('步骤 1：对准正前方基准', 'Step 1: Alignment Bench')}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepBadge step={1} state={step1State} />
                <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('微调云台至正前方', 'Alignment Bench')}
                </h3>
              </div>
              <SegmentedControl
                value={stepMode}
                options={stepModeOptions}
                onChange={setStepMode}
                size="sm"
                role="radiogroup"
                ariaLabel={t('微调步进档位', 'Jog step increment')}
              />
            </div>

            {/* Live Yaw / Pitch Neutral Elevated Encoder Cards */}
            <div className="grid grid-cols-2 gap-2.5">
              <ServoTickCard
                title={t('舵机 1 · 偏航', 'Servo 1 · Yaw')}
                servoId={1}
                tick={gimbal.yaw}
                deg={gimbal.yaw_deg}
                selected={axis === 'both' || axis === 'yaw'}
                offsetLabel={t('距中位', 'Offset')}
                centeredLabel={t('已居中', 'Centered')}
                ticksUnit={t('刻', 'ticks')}
                outOfWindowLabel={t('超 ±45°', '>±45°')}
              />
              <ServoTickCard
                title={t('舵机 2 · 俯仰', 'Servo 2 · Pitch')}
                servoId={2}
                tick={gimbal.pitch}
                deg={gimbal.pitch_deg}
                selected={axis === 'both' || axis === 'pitch'}
                offsetLabel={t('距中位', 'Offset')}
                centeredLabel={t('已居中', 'Centered')}
                ticksUnit={t('刻', 'ticks')}
                outOfWindowLabel={t('超 ±45°', '>±45°')}
              />
            </div>

            {/* Scoped Focusable Jog Pad (strictly isolates Arrow-key servo jogging) */}
            <div
              ref={jogPadRef}
              tabIndex={isWriteLocked ? -1 : 0}
              role="group"
              aria-label={t(
                '云台微调键盘区：聚焦此区域时按方向键微调舵机',
                'Gimbal jog pad: press Arrow keys while focused here to jog servos'
              )}
              onKeyDown={handleJogPadKeyDown}
              onFocus={(e) => {
                if (e.target === e.currentTarget) setJogPadFocused(true);
              }}
              onBlur={() => setJogPadFocused(false)}
              className="squircle-card flex items-center gap-3.5 border bg-[var(--surface-sunken)] p-3 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
              style={{
                borderColor: jogPadFocused ? 'var(--focus-ring)' : 'var(--border-subtle)',
              }}
            >
              {/* Spacious 40x40px 3x3 D-Pad with single-line >=11px 2048 Center button */}
              <div className="grid shrink-0 grid-cols-3 gap-1.5">
                <div />
                <button
                  type="button"
                  disabled={isWriting || isWriteLocked}
                  onClick={() => void runJogCommand(() => onJog(0, stepSize))}
                  title={t(`向上俯仰（+${stepSize} 刻）`, `Tilt Up (+${stepSize} ticks)`)}
                  aria-label={t(`向上微调 ${stepSize} 刻`, `Tilt up ${stepSize} ticks`)}
                  className={JOG_BTN_CLASS}
                >
                  <ChevronUp className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <div />

                <button
                  type="button"
                  disabled={isWriting || isWriteLocked}
                  onClick={() => void runJogCommand(() => onJog(-stepSize, 0))}
                  title={t(`向左偏航（-${stepSize} 刻）`, `Pan Left (-${stepSize} ticks)`)}
                  aria-label={t(`向左微调 ${stepSize} 刻`, `Pan left ${stepSize} ticks`)}
                  className={JOG_BTN_CLASS}
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={2.2} />
                </button>

                <button
                  type="button"
                  disabled={isWriting || isWriteLocked}
                  onClick={() => void runJogCommand(onCenter)}
                  title={t('双轴回中至 2048', 'Center both servos to 2048')}
                  aria-label={t('舵机回中至 2048', 'Center servos to 2048')}
                  className="apple-press squircle-control num-mono flex h-10 w-10 cursor-pointer items-center justify-center border border-[var(--border-strong)] bg-[var(--surface-card)] text-[11px] font-semibold leading-none text-[var(--text-primary)] shadow-[var(--elev-1)] hover:bg-[var(--action-primary-bg)] hover:text-[var(--action-primary-fg)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  2048
                </button>

                <button
                  type="button"
                  disabled={isWriting || isWriteLocked}
                  onClick={() => void runJogCommand(() => onJog(stepSize, 0))}
                  title={t(`向右偏航（+${stepSize} 刻）`, `Pan Right (+${stepSize} ticks)`)}
                  aria-label={t(`向右微调 ${stepSize} 刻`, `Pan right ${stepSize} ticks`)}
                  className={JOG_BTN_CLASS}
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={2.2} />
                </button>

                <div />
                <button
                  type="button"
                  disabled={isWriting || isWriteLocked}
                  onClick={() => void runJogCommand(() => onJog(0, -stepSize))}
                  title={t(`向下俯仰（-${stepSize} 刻）`, `Tilt Down (-${stepSize} ticks)`)}
                  aria-label={t(`向下微调 ${stepSize} 刻`, `Tilt down ${stepSize} ticks`)}
                  className={JOG_BTN_CLASS}
                >
                  <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
                </button>
                <div />
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  {t('微调对准正前方', 'Fine-tune straight ahead')}
                </span>

                <p className="text-[11.5px] leading-snug text-[var(--text-secondary)]">
                  {t('步进 ', 'Step ')}
                  <span className="num-mono font-medium text-[var(--text-primary)]">±{stepSize}</span>
                  {t(' 刻，中心键 ', ' ticks · center key ')}
                  <span className="num-mono font-medium text-[var(--text-primary)]">2048</span>
                  {t(' 回中。', ' homes both axes.')}
                </p>

                <span
                  className="inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors duration-150"
                  style={
                    jogPadFocused
                      ? {
                          backgroundColor: 'var(--action-primary-bg)',
                          color: 'var(--action-primary-fg)',
                        }
                      : {
                          backgroundColor: 'var(--surface-control)',
                          color: 'var(--text-muted)',
                        }
                  }
                >
                  <Keyboard className="h-3 w-3 shrink-0" />
                  <span>
                    {jogPadFocused
                      ? t('方向键已激活 ↑↓←→', 'Arrow keys active ↑↓←→')
                      : t('点选空白区启用方向键', 'Focus pad for Arrow keys')}
                  </span>
                </span>
              </div>
            </div>
          </section>

          {/* RIGHT COLUMN: Axis Scope & Recessed EEPROM Arming Chamber */}
          <div className="flex flex-col gap-3.5 md:border-l md:border-[var(--border-subtle)] md:pl-4">
            {/* STEP 2: Axis Scope & Calm Safety Note */}
            <section
              className="flex flex-col gap-2.5"
              aria-label={t('步骤 2：选择目标校准轴', 'Step 2: Axis Scope')}
            >
              <div className="flex items-center gap-2">
                <StepBadge step={2} state={step2State} />
                <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('选择校准轴与安全核对', 'Axis Scope & Safety')}
                </h3>
              </div>

              <SegmentedControl
                value={axis}
                options={axisOptions}
                onChange={(next) => {
                  if (!isWriting) {
                    setAxis(next);
                    setHasReviewedAxis(true);
                  }
                }}
                size="md"
                role="radiogroup"
                fullWidth
                ariaLabel={t('选择目标校准轴', 'Calibration target axis')}
              />

              {/* Calm 2-bullet mechanical safety note */}
              <ul className="space-y-1 border-l-2 border-[var(--sem-warn-solid)] pl-3 text-[12px] leading-snug text-[var(--text-secondary)]">
                <li>
                  {t(
                    '手指远离齿轮，并轻托摄像头俯仰轴。',
                    'Keep fingers clear of gears and support the tilt axis.'
                  )}
                </li>
                <li>
                  {t(
                    '写入期间保持供电稳定，切勿触碰云台。',
                    'Keep power stable and do not touch the gimbal during write.'
                  )}
                </li>
              </ul>

              {isRemoteHost && !gimbal.simulated && (
                <p
                  className="text-[11.5px] font-medium"
                  style={{ color: 'var(--sem-warn-text)' }}
                >
                  {t(
                    '检测到非本机访问：EEPROM 写入仅限 Raspberry Pi 5 本机执行。',
                    'Remote origin detected: EEPROM writes are allowed only locally on Raspberry Pi 5.'
                  )}
                </p>
              )}

              {/* Quiet neutral Protocol & Registers collapsible accordion */}
              <div className="squircle-control border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2.5 py-1.5">
                <button
                  type="button"
                  aria-expanded={showRegisters}
                  aria-controls={registerPanelId}
                  onClick={() => {
                    setShowRegisters((prev) => !prev);
                    setHasReviewedAxis(true);
                  }}
                  className="apple-press flex h-7 w-full cursor-pointer items-center justify-between gap-2 text-left text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <span>{t('STS3215 协议与寄存器', 'STS3215 Protocol & Registers')}</span>
                  </span>
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150"
                    style={{ transform: showRegisters ? 'rotate(180deg)' : 'rotate(0deg)' }}
                  />
                </button>

                <Collapsible open={showRegisters} id={registerPanelId}>
                  <div className="mt-2 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2">
                    <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                      {t('遵循 HKU GEA ', 'Follows HKU GEA ')}
                      <code className="num-mono text-[var(--text-secondary)]">
                        gimbal_calibration.py
                      </code>
                      {t(
                        '；安全策略限定仅限 Raspberry Pi 5 本机（',
                        '; write policy restricted to local Raspberry Pi 5 ('
                      )}
                      <code className="num-mono text-[var(--text-secondary)]">localhost</code>
                      {t('）执行。', ').')}
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {STS3215_REGISTERS.map((item) => (
                        <div
                          key={item.reg}
                          className="squircle-xs border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1.5"
                        >
                          <div className="num-mono text-[11px] font-semibold text-[var(--text-primary)]">
                            {item.reg}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                            {t(item.zh, item.en)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </Collapsible>
              </div>
            </section>

            {/* STEP 3: Recessed Slate-to-Crimson EEPROM Arming Well */}
            <section
              className="flex flex-col gap-2"
              aria-label={t('步骤 3：EEPROM 确认写入舱', 'Step 3: EEPROM Arming Chamber')}
            >
              <div className="flex items-center gap-2">
                <StepBadge step={3} state={step3State} />
                <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('确认写入 EEPROM', 'EEPROM Arming Chamber')}
                </h3>
              </div>

              <div
                className="squircle-card flex flex-col gap-2.5 p-3 transition-colors duration-200"
                style={armingWellStyle}
              >
                <label
                  htmlFor={confirmInputId}
                  className="text-[12px] leading-snug text-[var(--text-secondary)]"
                >
                  {t('输入完整全大写 ', 'Type exact uppercase ')}
                  <code className="num-mono squircle-xs bg-[var(--surface-control)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                    YES
                  </code>
                  {t(' 以解锁 ', ' to arm ')}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {selectedAxisLabel}
                  </span>
                  {t(' 写入：', ':')}
                </label>

                <input
                  ref={inputRef}
                  id={confirmInputId}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isWriting || isWriteLocked}
                  value={confirmText}
                  onFocus={() => setHasReviewedAxis(true)}
                  onChange={(e) => {
                    setConfirmText(e.target.value);
                    if (attemptedInvalidSubmit) setAttemptedInvalidSubmit(false);
                  }}
                  onKeyDown={handleConfirmInputKeyDown}
                  placeholder={t('输入全大写 YES', 'Type uppercase YES')}
                  aria-invalid={hasLowercaseYes || attemptedInvalidSubmit}
                  className="num-mono squircle-control h-9 w-full border bg-[var(--surface-card)] px-3.5 text-[13px] font-semibold tracking-[0.14em] text-[var(--text-primary)] transition-colors duration-150 placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--text-muted)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                  style={{
                    borderColor: isConfirmed
                      ? 'var(--sem-danger-solid)'
                      : hasLowercaseYes || attemptedInvalidSubmit
                        ? 'var(--sem-warn-solid)'
                        : 'var(--border-strong)',
                  }}
                />

                {(hasLowercaseYes || attemptedInvalidSubmit) && (
                  <p
                    role="alert"
                    className="text-[11.5px] font-medium"
                    style={{ color: 'var(--sem-warn-text)' }}
                  >
                    {hasLowercaseYes
                      ? t(
                          '确认口令严格区分大小写：必须输入全大写 YES。',
                          'Confirmation is strictly case-sensitive: type uppercase YES.'
                        )
                      : t(
                          '尚未解锁：请先输入完整全大写 YES 再提交。',
                          'Still locked: type exact uppercase YES before submitting.'
                        )}
                  </p>
                )}

                {/* Inline Post-Write Readback Verification & Offset Pills */}
                {feedback && feedbackSummary && (
                  <div
                    role={feedback.ok ? 'status' : 'alert'}
                    aria-live="polite"
                    className="animate-sentinel-fade-up flex items-start gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[12px]"
                  >
                    {feedback.ok ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: 'var(--sem-clear-text)' }}
                      />
                    ) : (
                      <XCircle
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: 'var(--sem-danger-text)' }}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div
                        className="font-semibold"
                        style={{
                          color: feedback.ok
                            ? 'var(--sem-clear-text)'
                            : 'var(--sem-danger-text)',
                        }}
                      >
                        {feedback.ok
                          ? t('中位校准已验证', 'Midpoint Calibration Verified')
                          : t('校准未完成或已中止', 'Calibration Failed / Aborted')}
                      </div>
                      <p className="mt-0.5 break-words text-[11.5px] text-[var(--text-secondary)]">
                        {feedbackSummary}
                      </p>

                      {readbackPills.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {readbackPills.map((pill) => (
                            <span
                              key={pill.label}
                              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-clear-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] text-[var(--text-primary)]"
                            >
                              <span className="font-semibold text-[var(--text-secondary)]">
                                {pill.label}
                              </span>
                              <span className="num-mono font-semibold">{pill.pos}</span>
                              {typeof pill.offset === 'number' && (
                                <span
                                  className="inline-flex items-center gap-0.5"
                                  style={{ color: 'var(--sem-clear-text)' }}
                                >
                                  <span>{t('偏移', 'offset')}</span>
                                  <span className="num-mono font-semibold">
                                    {formatSignedTicks(pill.offset)}
                                  </span>
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </form>
    </ModalShell>
  );
};

export default CalibrationModal;
