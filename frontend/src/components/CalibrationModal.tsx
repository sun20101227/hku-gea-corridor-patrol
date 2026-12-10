import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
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
  RotateCcw,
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
  'motion-press flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-40';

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
  { reg: 'ADDR_OFFSET = 31', zh: '2 字节中位偏移回读验证', en: '2-byte midpoint offset readback' },
  { reg: 'ADDR_MODE = 33', zh: '预检确认 0 = 位置控制模式', en: 'Preflight verify 0 = position mode' },
  { reg: 'ADDR_TORQUE = 40 → 128', zh: '写入当前机械位置为中位 2048', en: 'Write current mechanical pose as 2048' },
  { reg: 'ADDR_EEPROM_LOCK = 55', zh: '写入前自动解锁，完成后自动重锁', en: 'Auto-unlock before write, relock after' },
];

function toneBadge(tone: SemTone, withBorder = true): React.CSSProperties {
  return {
    backgroundColor: `var(--sem-${tone}-tint)`,
    color: `var(--sem-${tone}-text)`,
    ...(withBorder ? { border: `1px solid var(--sem-${tone}-border)` } : {}),
  };
}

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

function StepBadge({
  step,
  state,
}: {
  step: number;
  state: 'done' | 'active' | 'warn' | 'armed' | 'idle';
}) {
  const bgMap: Record<typeof state, React.CSSProperties> = {
    done: { backgroundColor: 'var(--sem-clear-solid)', color: '#ffffff' },
    armed: { backgroundColor: 'var(--sem-danger-solid)', color: '#ffffff' },
    warn: { backgroundColor: 'var(--sem-warn-solid)', color: '#ffffff' },
    active: { backgroundColor: 'var(--sem-brand-solid)', color: '#ffffff' },
    idle: { backgroundColor: 'var(--surface-control)', color: 'var(--text-secondary)' },
  };
  return (
    <span
      className="telemetry-num inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold transition-colors duration-150"
      style={bgMap[state]}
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
  locale: Locale;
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
  locale,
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
  const barColor = isCentered
    ? 'var(--sem-clear-solid)'
    : exceedsWindow
      ? 'var(--sem-warn-solid)'
      : 'var(--sem-brand-solid)';

  return (
    <div
      className="flex flex-col gap-1.5 rounded-[var(--radius-md)] p-2.5 transition-colors duration-150"
      style={{
        backgroundColor: selected ? 'var(--sem-brand-tint)' : 'var(--surface-sunken)',
        border: selected
          ? '1px solid var(--sem-brand-border)'
          : '1px solid var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          {title}
        </span>
        <span className="telemetry-num rounded-full bg-[var(--surface-control)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
          ID {servoId}
        </span>
      </div>

      <div className="telemetry-num flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1">
          <span className="text-[19px] leading-none font-semibold tracking-[-0.03em] text-[var(--text-primary)]">
            {rounded}
          </span>
          <span className="text-[10.5px] text-[var(--text-muted)]">/ {SERVO_MAX}</span>
        </div>
        <span
          className="text-[12px] font-semibold"
          style={{
            color: isCentered
              ? 'var(--sem-clear-text)'
              : exceedsWindow
                ? 'var(--sem-warn-text)'
                : 'var(--sem-brand-text)',
          }}
        >
          {formatSignedDeg(deg)}
        </span>
      </div>

      {/* Zoomed ±45° GPU scaleX() fine balance bar */}
      <div className="flex flex-col gap-0.5">
        <div
          className="relative h-2 w-full overflow-hidden rounded-full bg-[var(--surface-control)]"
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
          <div className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-[var(--text-primary)] opacity-45" />
        </div>
        <div className="telemetry-num flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>-45°</span>
          <span>2048 · 0°</span>
          <span>+45°</span>
        </div>
      </div>

      <div className="telemetry-num flex items-center justify-between gap-2 text-[11px]">
        <span className="font-sans text-[var(--text-muted)]">{offsetLabel}</span>
        <span
          className="font-semibold"
          style={{ color: isCentered ? 'var(--sem-clear-text)' : 'var(--sem-warn-text)' }}
        >
          {isCentered
            ? locale === 'zh'
              ? `Δ ${formatSignedTicks(offset)}（${centeredLabel}）`
              : `Δ ${formatSignedTicks(offset)} (${centeredLabel})`
            : exceedsWindow
              ? `Δ ${formatSignedTicks(offset)} ${ticksUnit} · ${outOfWindowLabel}`
              : `Δ ${formatSignedTicks(offset)} ${ticksUnit}`}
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

  const yawReady = Math.abs(Math.round(gimbal.yaw) - SERVO_CENTER) <= NEAR_CENTER_TICKS;
  const pitchReady = Math.abs(Math.round(gimbal.pitch) - SERVO_CENTER) <= NEAR_CENTER_TICKS;
  const selectedAxesNearCenter =
    axis === 'both' ? yawReady && pitchReady : axis === 'yaw' ? yawReady : pitchReady;

  const step1State = gimbal.moving
    ? 'warn'
    : selectedAxesNearCenter && (gimbal.connected || gimbal.simulated)
      ? 'done'
      : 'active';
  const step2State = isConfirmed || feedback?.ok ? 'done' : 'active';
  const step3State = feedback?.ok
    ? 'done'
    : isConfirmed && !gimbal.moving && !isWriteLocked
      ? 'armed'
      : isConfirmed && gimbal.moving
        ? 'warn'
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
            'Midpoint calibration verified at 2048 (integration sim — no physical EEPROM written).'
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

  const serialTone: SemTone = gimbal.simulated
    ? 'review'
    : gimbal.connected
      ? 'clear'
      : 'danger';

  const headerNode = (
    <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-sm)]"
          style={toneBadge('brand', false)}
        >
          <Compass className="h-[18px] w-[18px]" strokeWidth={1.9} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2
              id={titleId}
              className="text-[15.5px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]"
            >
              {t('STS3215 舵机中位校准', 'STS3215 Midpoint Calibration')}
            </h2>
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
              style={toneBadge(serialTone)}
            >
              {gimbal.simulated
                ? t('集成仿真', 'Sim Bus')
                : gimbal.connected
                  ? t('串口已连', 'Serial Online')
                  : t('串口离线', 'Serial Offline')}
            </span>
            {gimbal.moving && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                style={toneBadge('warn')}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{t('运动中', 'Moving')}</span>
              </span>
            )}
            {!gimbal.torque_enabled && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                style={toneBadge('warn')}
              >
                <LockOpen className="h-3 w-3" />
                <span>{t('已卸力', 'Freewheel')}</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
            HKU GEA <code className="telemetry-num">gimbal_calibration.py</code> ·{' '}
            {t('EEPROM 安全校准流程', 'EEPROM safety workflow')}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={handleRequestClose}
        disabled={isWriting}
        aria-label={t('关闭中位校准弹窗', 'Close calibration modal')}
        className="motion-press flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-control)] text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-45"
      >
        <X className="h-4 w-4" strokeWidth={2} />
      </button>
    </div>
  );

  const footerStatusText = isWriteLocked
    ? t('需管理员登录后执行写入', 'Admin sign-in required to write')
    : gimbal.moving
      ? t('舵机运动中 · 等待编码器静止', 'Moving · Waiting for stationary encoder')
      : isConfirmed
        ? t('已解锁 · 点击写入 EEPROM 2048', 'Armed · Ready to write EEPROM 2048')
        : t('步骤 3 输入全大写 YES 解锁写入', 'Type uppercase YES in Step 3 to arm');

  const footerNode = (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-4 py-2.5 sm:px-5">
      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{
            backgroundColor: isWriteLocked
              ? 'var(--sem-brand-solid)'
              : gimbal.moving
                ? 'var(--sem-warn-solid)'
                : isConfirmed
                  ? 'var(--sem-danger-solid)'
                  : 'var(--text-muted)',
          }}
          aria-hidden="true"
        />
        <span
          className="truncate font-medium"
          style={{
            color: gimbal.moving
              ? 'var(--sem-warn-text)'
              : isConfirmed && !isWriteLocked
                ? 'var(--sem-danger-text)'
                : 'var(--text-secondary)',
          }}
        >
          {footerStatusText}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={isWriting}
          onClick={handleRequestClose}
          className="motion-press inline-flex h-9 cursor-pointer items-center justify-center whitespace-nowrap rounded-full bg-[var(--surface-control)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {feedback?.ok ? t('完成', 'Done') : t('取消', 'Cancel')}
        </button>

        {isWriteLocked ? (
          <button
            type="button"
            onClick={promptAdminSignIn}
            className="motion-press inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[12.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
            style={{ backgroundColor: 'var(--sem-brand-solid)' }}
          >
            <Lock className="h-3.5 w-3.5" />
            <span>{t('管理员登录以校准', 'Sign In to Calibrate')}</span>
          </button>
        ) : (
          <button
            type="submit"
            form={formId}
            disabled={writeDisabled}
            className="motion-press inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[12.5px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-danger-solid)] disabled:cursor-not-allowed"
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
                <span>{t('正在写入 EEPROM…', 'Writing EEPROM…')}</span>
              </>
            ) : (
              <>
                {isConfirmed && !gimbal.moving ? (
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

  return (
    <ModalShell
      open={open}
      onClose={handleRequestClose}
      zIndex={50}
      ariaLabel={t('STS3215 舵机中位校准', 'STS3215 Midpoint Calibration')}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-[580px]"
      shakeKey={shakeKey}
      initialFocusRef={isWriteLocked ? undefined : jogPadRef}
      closeOnBackdrop={!isWriting}
      header={headerNode}
      footer={footerNode}
      bodyClassName="px-4 py-3 sm:px-5 sm:py-3.5"
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-3">
        {/* Upfront Safety & Auth Banners */}
        {isWriteLocked && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] px-3 py-2 text-[12px]"
            style={toneBox('brand')}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Lock className="h-4 w-4 shrink-0" style={{ color: 'var(--sem-brand-text)' }} />
              <span>
                {t(
                  '当前为只读状态：请先登录管理员账号，再微调云台或写入 EEPROM。',
                  'Read-only mode: sign in as admin before jogging servos or writing EEPROM.'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={promptAdminSignIn}
              className="motion-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 text-[11.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
              style={{ backgroundColor: 'var(--sem-brand-solid)' }}
            >
              {t('立即登录', 'Sign In')}
            </button>
          </div>
        )}

        {(localizedLastError || localizedJogError) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[var(--radius-md)] px-3 py-2 text-[11.5px]"
            style={toneBox('danger')}
          >
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--sem-danger-text)' }} />
            <div className="min-w-0">
              <span className="font-semibold" style={{ color: 'var(--sem-danger-text)' }}>
                {t('硬件总线告警：', 'Bus alert: ')}
              </span>
              <span>{localizedJogError ?? localizedLastError}</span>
            </div>
          </div>
        )}

        {!gimbal.torque_enabled && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-[var(--radius-md)] px-3 py-2 text-[11.5px]"
            style={toneBox('warn')}
          >
            <LockOpen className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--sem-warn-text)' }} />
            <span>
              {t(
                '云台当前已卸力（扭矩已关闭）：可轻托摄像头手动对正；点击下方微调按钮将重新上电锁定扭矩。',
                'Freewheel active (Torque OFF): hand-align gently while supporting the camera; jog controls re-energize holding torque.'
              )}
            </span>
          </div>
        )}

        {/* STEP 1: Alignment & Zoomed ±45° Encoder Readback */}
        <section className="flex flex-col gap-2" aria-label={t('步骤 1：对准正前方', 'Step 1: Align Straight Ahead')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StepBadge step={1} state={step1State} />
              <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('微调云台至正前方', 'Align Gimbal Straight Ahead')}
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

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <ServoTickCard
              title={t('舵机 1 · 偏航', 'Servo 1 · Yaw')}
              servoId={1}
              tick={gimbal.yaw}
              deg={gimbal.yaw_deg}
              selected={axis === 'both' || axis === 'yaw'}
              locale={locale}
              offsetLabel={t('距 2048 偏移', 'Offset from 2048')}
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
              locale={locale}
              offsetLabel={t('距 2048 偏移', 'Offset from 2048')}
              centeredLabel={t('已居中', 'Centered')}
              ticksUnit={t('刻', 'ticks')}
              outOfWindowLabel={t('超 ±45°', '>±45°')}
            />
          </div>

          {/* Dedicated focusable jog pad (strictly isolates Arrow-key servo jogging) */}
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
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border px-3 py-2.5 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
            style={{
              backgroundColor: 'var(--surface-sunken)',
              borderColor: jogPadFocused ? 'var(--sem-brand-border)' : 'var(--border-subtle)',
            }}
          >
            {/* 3x3 tactile D-pad (>=36x36px buttons, SINGLE center 2048 button) */}
            <div className="grid shrink-0 grid-cols-3 gap-1">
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
                className="motion-press telemetry-num flex h-9 w-9 cursor-pointer flex-col items-center justify-center rounded-[var(--radius-sm)] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-40"
                style={toneBadge('brand')}
              >
                <RotateCcw className="h-2.5 w-2.5" strokeWidth={2.2} />
                <span className="text-[9px] leading-tight">2048</span>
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

            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  {t('微调对准正前方基准', 'Fine-tune straight ahead')}
                </span>
                {selectedAxesNearCenter && !gimbal.moving && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                    style={toneBadge('clear', false)}
                  >
                    <Check className="h-3 w-3" strokeWidth={2.5} />
                    <span>{t('已静止接近中位', 'Stationary near center')}</span>
                  </span>
                )}
              </div>

              <span className="telemetry-num text-[11px] text-[var(--text-secondary)]">
                {t(
                  `当前步进 ±${stepSize} 刻 · 中心键一键回中 2048`,
                  `Step ±${stepSize} ticks · Center key returns to 2048`
                )}
              </span>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors duration-150"
                  style={
                    jogPadFocused
                      ? toneBadge('brand', false)
                      : { backgroundColor: 'var(--surface-control)', color: 'var(--text-muted)' }
                  }
                >
                  <Keyboard className="h-3 w-3" />
                  <span>
                    {jogPadFocused
                      ? t('方向键微调已激活（↑ ↓ ← →）', 'Arrow-key jog active (↑ ↓ ← →)')
                      : t('点选此空白框后可用方向键微调', 'Focus this box to jog with Arrow keys')}
                  </span>
                </span>
              </div>

              {gimbal.moving && (
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold"
                  style={{ color: 'var(--sem-warn-text)' }}
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>
                    {t(
                      '编码器仍在运动，已暂时锁定 EEPROM 写入…',
                      'Encoder moving — EEPROM write paused until stationary…'
                    )}
                  </span>
                </span>
              )}
            </div>
          </div>
        </section>

        {/* STEP 2: Target Axis & Safety Advisory + Collapsible Register Reference */}
        <section className="flex flex-col gap-2" aria-label={t('步骤 2：选择目标校准轴', 'Step 2: Select Target Axis')}>
          <div className="flex items-center gap-2">
            <StepBadge step={2} state={step2State} />
            <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
              {t('选择校准轴与安全核对', 'Select Target Axis & Safety Check')}
            </h3>
          </div>

          <SegmentedControl
            value={axis}
            options={axisOptions}
            onChange={(next) => {
              if (!isWriting) setAxis(next);
            }}
            size="md"
            role="radiogroup"
            fullWidth
            ariaLabel={t('选择目标校准轴', 'Calibration target axis')}
          />

          <div
            className="rounded-[var(--radius-md)] px-3 py-2 text-[11.5px] leading-snug"
            style={toneBox('warn')}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: 'var(--sem-warn-text)' }}
                strokeWidth={2}
              />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {t(
                    '手指远离齿轮并托稳俯仰轴；写入期间保持供电稳定，切勿触碰云台。',
                    'Keep fingers clear of gears & support tilt axis; keep power stable and do not touch during write.'
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {isRemoteHost && !gimbal.simulated
                    ? t(
                        '提示：当前为非本机访问，后端安全策略仅允许在 Raspberry Pi 5 本机（localhost）写入 EEPROM（远程请求返回 403）。',
                        'Note: remote origin detected — backend policy restricts EEPROM writes to local Raspberry Pi 5 (localhost; remote returns 403).'
                      )
                    : t(
                        '安全策略：EEPROM 写入仅限在 Raspberry Pi 5 本机（localhost）执行，远程访问将自动拒绝。',
                        'Safety policy: EEPROM writes are restricted to local Raspberry Pi 5 (localhost); remote writes are refused.'
                      )}
                </p>
              </div>
            </div>

            <div className="mt-1.5 border-t border-[var(--sem-warn-border)] pt-1.5">
              <button
                type="button"
                aria-expanded={showRegisters}
                aria-controls={registerPanelId}
                onClick={() => setShowRegisters((prev) => !prev)}
                className="motion-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-xs)] px-1.5 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
                style={{ color: 'var(--sem-warn-text)' }}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>{t('STS3215 EEPROM 寄存器协议参考', 'STS3215 EEPROM Register Reference')}</span>
                <ChevronDown
                  className="h-3.5 w-3.5 transition-transform duration-150"
                  style={{ transform: showRegisters ? 'rotate(180deg)' : 'rotate(0deg)' }}
                />
              </button>

              <Collapsible open={showRegisters} id={registerPanelId}>
                <div className="mt-1.5 grid grid-cols-1 gap-1.5 pt-0.5 sm:grid-cols-2">
                  {STS3215_REGISTERS.map((item) => (
                    <div
                      key={item.reg}
                      className="rounded-[var(--radius-xs)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[10.5px]"
                    >
                      <div className="telemetry-num font-semibold text-[var(--text-primary)]">
                        {item.reg}
                      </div>
                      <div className="text-[var(--text-secondary)]">{t(item.zh, item.en)}</div>
                    </div>
                  ))}
                </div>
              </Collapsible>
            </div>
          </div>
        </section>

        {/* STEP 3: Strict Uppercase YES Guard & Structured Readback */}
        <section className="flex flex-col gap-2" aria-label={t('步骤 3：确认写入 EEPROM', 'Step 3: Confirm EEPROM Write')}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StepBadge step={3} state={step3State} />
              <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('确认写入 EEPROM', 'Confirm EEPROM Write')}
              </h3>
            </div>

            <span
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={
                isWriteLocked
                  ? toneBadge('brand', false)
                  : isConfirmed && !gimbal.moving
                    ? toneBadge('danger')
                    : isConfirmed && gimbal.moving
                      ? toneBadge('warn', false)
                      : { backgroundColor: 'var(--surface-control)', color: 'var(--text-muted)' }
              }
            >
              {isWriteLocked ? (
                <>
                  <Lock className="h-3 w-3" />
                  <span>{t('需管理员登录', 'Sign-In Required')}</span>
                </>
              ) : isConfirmed && !gimbal.moving ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>{t('已武装 · 可写入', 'Armed · Ready')}</span>
                </>
              ) : isConfirmed && gimbal.moving ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{t('等待静止', 'Wait: Moving')}</span>
                </>
              ) : (
                <>
                  <Lock className="h-3 w-3" />
                  <span>{t('已锁定', 'Locked')}</span>
                </>
              )}
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={confirmInputId} className="text-[12px] text-[var(--text-secondary)]">
              {t('请输入完整全大写 ', 'Type exact uppercase ')}
              <code className="telemetry-num rounded-[var(--radius-xs)] bg-[var(--surface-control)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                YES
              </code>
              {t(' 以解锁 ', ' to arm midpoint EEPROM calibration for ')}
              <span className="font-semibold text-[var(--text-primary)]">{selectedAxisLabel}</span>
              {t('：', ':')}
            </label>

            <input
              ref={inputRef}
              id={confirmInputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              disabled={isWriting || isWriteLocked}
              value={confirmText}
              onChange={(e) => {
                setConfirmText(e.target.value);
                if (attemptedInvalidSubmit) setAttemptedInvalidSubmit(false);
              }}
              onKeyDown={handleConfirmInputKeyDown}
              placeholder={t('输入全大写 YES', 'Type uppercase YES')}
              aria-invalid={hasLowercaseYes || attemptedInvalidSubmit}
              className="telemetry-num h-9 w-full rounded-[var(--radius-sm)] border bg-[var(--surface-card)] px-3.5 text-[13px] font-semibold tracking-[0.14em] text-[var(--text-primary)] transition-colors duration-150 placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--text-muted)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                borderColor: isConfirmed
                  ? 'var(--sem-danger-solid)'
                  : hasLowercaseYes || attemptedInvalidSubmit
                    ? 'var(--sem-warn-solid)'
                    : 'var(--border-strong)',
              }}
            />

            {(hasLowercaseYes || attemptedInvalidSubmit) && (
              <p role="alert" className="text-[11.5px] font-medium" style={{ color: 'var(--sem-warn-text)' }}>
                {hasLowercaseYes
                  ? t(
                      '确认口令严格区分大小写：必须输入全大写 YES。',
                      'Confirmation is strictly case-sensitive: type uppercase YES.'
                    )
                  : t(
                      '未解锁写入：请先输入完整全大写 YES 再提交。',
                      'Write still locked: type exact uppercase YES before submitting.'
                    )}
              </p>
            )}
          </div>

          {feedback && feedbackSummary && (
            <div
              role={feedback.ok ? 'status' : 'alert'}
              aria-live="polite"
              className="animate-sentinel-fade-up flex items-start gap-2.5 rounded-[var(--radius-md)] px-3.5 py-2.5 text-[12px]"
              style={toneBox(feedback.ok ? 'clear' : 'danger')}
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
                  style={{ color: feedback.ok ? 'var(--sem-clear-text)' : 'var(--sem-danger-text)' }}
                >
                  {feedback.ok
                    ? t('中位校准已验证', 'Midpoint Calibration Verified')
                    : t('校准未完成或已中止', 'Calibration Failed / Aborted')}
                </div>
                <p className="mt-0.5 break-words text-[11.5px] text-[var(--text-primary)]">
                  {feedbackSummary}
                </p>

                {readbackPills.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {readbackPills.map((pill) => (
                      <span
                        key={pill.label}
                        className="telemetry-num inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-clear-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] text-[var(--text-primary)]"
                      >
                        <span className="font-sans font-semibold text-[var(--text-secondary)]">
                          {pill.label}
                        </span>
                        <span>{pill.pos}</span>
                        {typeof pill.offset === 'number' && (
                          <span style={{ color: 'var(--sem-clear-text)' }}>
                            {t('偏移', 'offset')} {formatSignedTicks(pill.offset)}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </form>
    </ModalShell>
  );
};

export default CalibrationModal;
