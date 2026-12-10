import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useLocale } from '../i18n';
import type { GimbalTelemetry } from '../types/sentinel';

export interface CalibrationModalProps {
  open: boolean;
  onClose: () => void;
  gimbal: GimbalTelemetry;
  onJog: (dy: number, dp: number) => void;
  onCenter: () => void;
  onCalibrate: (
    axis: 'both' | 'yaw' | 'pitch',
    confirm: string
  ) => Promise<{ ok: boolean; message: string }>;
}

type AxisSelection = 'both' | 'yaw' | 'pitch';
type StepMode = 'fine' | 'coarse';

const CENTER_TICK = 2048;
const MAX_TICK = 4095;
const CENTER_TOLERANCE = 3;
const STEP_TICKS: Record<StepMode, number> = {
  fine: 40,
  coarse: 120,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatSignedDeg(deg: number): string {
  const safe = Number.isFinite(deg) ? deg : 0;
  const sign = safe > 0.05 ? '+' : safe < -0.05 ? '-' : '';
  return `${sign}${Math.abs(safe).toFixed(1)}°`;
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
}: {
  title: string;
  servoId: number;
  tick: number;
  deg: number;
  selected: boolean;
  offsetLabel: string;
  centeredLabel: string;
  ticksUnit: string;
}) {
  const rounded = Math.round(tick);
  const offset = rounded - CENTER_TICK;
  const isCentered = Math.abs(offset) <= CENTER_TOLERANCE;
  const pct = clamp((rounded / MAX_TICK) * 100, 0, 100);
  const barLeft = Math.min(50, pct);
  const barWidth = Math.max(1.2, Math.abs(pct - 50));

  return (
    <div
      className="flex flex-col gap-1 rounded-[13px] p-2.5 transition-all duration-200"
      style={{
        backgroundColor: selected
          ? 'color-mix(in srgb, var(--accent-brand) 8%, transparent)'
          : 'var(--bg-inset)',
        border: selected
          ? '1px solid color-mix(in srgb, var(--accent-brand) 36%, transparent)'
          : '1px solid var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
          {title}
        </span>
        <span className="telemetry-num rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
          ID {servoId}
        </span>
      </div>

      <div className="telemetry-num flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[19px] font-semibold tracking-[-0.03em] text-[var(--text-primary)]">
            {rounded}
          </span>
          <span className="text-[10.5px] text-[var(--text-muted)]">/ 4095</span>
        </div>
        <span className="text-[11.5px] font-medium text-[var(--accent-brand)]">
          {formatSignedDeg(deg)}
        </span>
      </div>

      {/* Linear balance indicator centered at 2048 */}
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
        <div
          className="absolute inset-y-0 rounded-full transition-all duration-150"
          style={{
            left: `${barLeft}%`,
            width: `${barWidth}%`,
            backgroundColor: isCentered
              ? 'var(--accent-clear)'
              : 'var(--accent-brand)',
          }}
        />
        <div
          className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-[var(--text-primary)] opacity-45"
          aria-hidden="true"
        />
      </div>

      <div className="telemetry-num flex items-center justify-between text-[11px]">
        <span className="font-sans text-[var(--text-muted)]">{offsetLabel}</span>
        <span
          className="font-semibold"
          style={{
            color: isCentered ? 'var(--accent-clear)' : 'var(--accent-warn)',
          }}
        >
          {isCentered
            ? `Δ ${offset >= 0 ? '+' : ''}${offset} (${centeredLabel})`
            : `Δ ${offset > 0 ? '+' : ''}${offset} ${ticksUnit}`}
        </span>
      </div>
    </div>
  );
}

export function CalibrationModal({
  open,
  onClose,
  gimbal,
  onJog,
  onCenter,
  onCalibrate,
}: CalibrationModalProps) {
  const { t } = useLocale();
  const [stepMode, setStepMode] = useState<StepMode>('fine');
  const [axis, setAxis] = useState<AxisSelection>('both');
  const [confirmText, setConfirmText] = useState('');
  const [isWriting, setIsWriting] = useState(false);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const stepSize = STEP_TICKS[stepMode];
  const isConfirmed = confirmText.trim() === 'YES';
  const hasLowercaseYes =
    !isConfirmed && confirmText.trim().toUpperCase() === 'YES';

  // Reset confirmation and stale feedback whenever the sheet opens
  useEffect(() => {
    if (open) {
      setConfirmText('');
      setFeedback(null);
      setIsWriting(false);
    }
  }, [open]);

  // Keyboard support: Escape closes modal (blocked while writing); Arrow keys jog (when input unfocused)
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!isWriting) {
          onClose();
        }
        return;
      }

      const activeEl = document.activeElement;
      const typingInInput =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement;
      if (typingInInput || isWriting) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        onJog(0, stepSize);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        onJog(0, -stepSize);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onJog(-stepSize, 0);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onJog(stepSize, 0);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, isWriting, onClose, onJog, stepSize]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfirmed || isWriting) return;

    setIsWriting(true);
    setFeedback(null);
    try {
      const result = await onCalibrate(axis, confirmText.trim());
      setFeedback(result);
      if (result.ok) {
        setConfirmText('');
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : t(
              '校准回读验证失败，请先检查双舵机实时位置再操作。',
              'Calibration readback failed. Inspect servo positions before retrying.'
            );
      setFeedback({ ok: false, message });
    } finally {
      setIsWriting(false);
    }
  };

  const axisOptions: Array<{
    id: AxisSelection;
    title: string;
    subtitle: string;
  }> = [
    {
      id: 'both',
      title: t('双轴同时', 'Both Axes'),
      subtitle: t('舵机 1 + 舵机 2', 'Servo 1 + Servo 2'),
    },
    {
      id: 'yaw',
      title: t('舵机 1 偏航', 'Servo 1 Yaw'),
      subtitle: t('ID 1 · 水平轴', 'ID 1 · Horizontal'),
    },
    {
      id: 'pitch',
      title: t('舵机 2 俯仰', 'Servo 2 Pitch'),
      subtitle: t('ID 2 · 垂直轴', 'ID 2 · Vertical'),
    },
  ];

  const selectedAxisLabel =
    axis === 'both'
      ? t('双轴 (ID 1 & 2)', 'Both Axes (ID 1 & 2)')
      : axis === 'yaw'
        ? t('舵机 1 (偏航)', 'Servo 1 (Yaw)')
        : t('舵机 2 (俯仰)', 'Servo 2 (Pitch)');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isWriting) {
          onClose();
        }
      }}
      style={{
        backgroundColor: 'rgba(0, 0, 0, 0.38)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="calibration-sheet-title"
        className="glass-elevated animate-sentinel-fade-up flex max-h-[94vh] w-full max-w-[580px] flex-col overflow-hidden rounded-[22px]"
      >
        {/* ================================================================
            Sheet Header
           ================================================================ */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
          <div className="flex items-center gap-3">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px]"
              style={{
                backgroundColor:
                  'color-mix(in srgb, var(--accent-brand) 13%, transparent)',
                color: 'var(--accent-brand)',
              }}
            >
              <Compass className="h-[18px] w-[18px]" strokeWidth={1.9} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="calibration-sheet-title"
                  className="text-[16px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]"
                >
                  {t('STS3215 舵机中位校准', 'STS3215 Midpoint Calibration')}
                </h2>
                <span
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                  style={
                    gimbal.simulated
                      ? {
                          backgroundColor:
                            'color-mix(in srgb, var(--accent-brand) 12%, transparent)',
                          color: 'var(--accent-brand)',
                        }
                      : gimbal.connected
                        ? {
                            backgroundColor:
                              'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
                            color: 'var(--accent-clear)',
                          }
                        : {
                            backgroundColor:
                              'color-mix(in srgb, var(--accent-danger) 13%, transparent)',
                            color: 'var(--accent-danger)',
                          }
                  }
                >
                  {gimbal.simulated
                    ? t('模拟总线', 'Simulated Bus')
                    : gimbal.connected
                      ? t('串口已连', 'Serial Online')
                      : t('串口离线', 'Serial Offline')}
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                HKU GEA <code className="telemetry-num">gimbal_calibration.py</code>{' '}
                {t('EEPROM 安全校准流程', 'EEPROM safety workflow')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => !isWriting && onClose()}
            disabled={isWriting}
            aria-label={t('关闭中位校准弹窗', 'Close calibration sheet')}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>

        {/* ================================================================
            Compact 3-Step Workflow Body (fits cleanly in 1440x900 without scroll)
           ================================================================ */}
        <form
          onSubmit={handleSubmit}
          className="apple-scroll-clean flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-3.5"
        >
          {/* --------------------------------------------------------------
              STEP 1: Mechanical Alignment & Live Encoder Readback
             -------------------------------------------------------------- */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="telemetry-num inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[11px] font-semibold text-white">
                  1
                </span>
                <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('微调云台至正前方', 'Align Gimbal Straight Ahead')}
                </h3>
              </div>

              {/* Fine ±40 / Coarse ±120 Segmented Toggle */}
              <div
                role="group"
                aria-label={t('微调步进档位', 'Jog step increment')}
                className="apple-segmented inline-flex items-center gap-0.5"
              >
                <button
                  type="button"
                  onClick={() => setStepMode('fine')}
                  className={`telemetry-num h-7 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-all duration-150 ${
                    stepMode === 'fine'
                      ? 'apple-segmented-thumb text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('精调 ±40', 'Fine ±40')}
                </button>
                <button
                  type="button"
                  onClick={() => setStepMode('coarse')}
                  className={`telemetry-num h-7 cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-all duration-150 ${
                    stepMode === 'coarse'
                      ? 'apple-segmented-thumb text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('粗调 ±120', 'Coarse ±120')}
                </button>
              </div>
            </div>

            {/* Live Servo 1 & Servo 2 Cards */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <ServoTickCard
                title={t('舵机 1 · 偏航', 'Servo 1 · Yaw')}
                servoId={1}
                tick={gimbal.yaw}
                deg={gimbal.yaw_deg}
                selected={axis === 'both' || axis === 'yaw'}
                offsetLabel={t('距 2048 偏移', 'Offset from 2048')}
                centeredLabel={t('已居中', 'Centered')}
                ticksUnit={t('刻', 'ticks')}
              />
              <ServoTickCard
                title={t('舵机 2 · 俯仰', 'Servo 2 · Pitch')}
                servoId={2}
                tick={gimbal.pitch}
                deg={gimbal.pitch_deg}
                selected={axis === 'both' || axis === 'pitch'}
                offsetLabel={t('距 2048 偏移', 'Offset from 2048')}
                centeredLabel={t('已居中', 'Centered')}
                ticksUnit={t('刻', 'ticks')}
              />
            </div>

            {/* Tactile Jog Controls + Center */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2">
              <div className="flex items-center gap-3">
                <div className="grid grid-cols-3 gap-1">
                  <div />
                  <button
                    type="button"
                    disabled={isWriting}
                    onClick={() => onJog(0, stepSize)}
                    title={t(`向上俯仰 (+${stepSize} 刻)`, `Tilt Up (+${stepSize} ticks)`)}
                    aria-label={t(`向上微调 ${stepSize} 刻`, `Tilt up ${stepSize} ticks`)}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all hover:border-[var(--border-strong)] active:scale-95 disabled:opacity-40"
                  >
                    <ChevronUp className="h-3.5 w-3.5" strokeWidth={2.2} />
                  </button>
                  <div />

                  <button
                    type="button"
                    disabled={isWriting}
                    onClick={() => onJog(-stepSize, 0)}
                    title={t(`向左偏航 (-${stepSize} 刻)`, `Pan Left (-${stepSize} ticks)`)}
                    aria-label={t(`向左微调 ${stepSize} 刻`, `Pan left ${stepSize} ticks`)}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all hover:border-[var(--border-strong)] active:scale-95 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" strokeWidth={2.2} />
                  </button>

                  <button
                    type="button"
                    disabled={isWriting}
                    onClick={onCenter}
                    title={t('移至 2048', 'Move to 2048')}
                    aria-label={t('舵机回中至 2048', 'Center servos to 2048')}
                    className="telemetry-num flex h-7 w-7 cursor-pointer items-center justify-center rounded-[9px] bg-[var(--bg-control)] text-[9px] font-semibold text-[var(--accent-brand)] transition-colors hover:bg-[var(--bg-control-hover)] active:scale-95 disabled:opacity-40"
                  >
                    2048
                  </button>

                  <button
                    type="button"
                    disabled={isWriting}
                    onClick={() => onJog(stepSize, 0)}
                    title={t(`向右偏航 (+${stepSize} 刻)`, `Pan Right (+${stepSize} ticks)`)}
                    aria-label={t(`向右微调 ${stepSize} 刻`, `Pan right ${stepSize} ticks`)}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all hover:border-[var(--border-strong)] active:scale-95 disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.2} />
                  </button>

                  <div />
                  <button
                    type="button"
                    disabled={isWriting}
                    onClick={() => onJog(0, -stepSize)}
                    title={t(`向下俯仰 (-${stepSize} 刻)`, `Tilt Down (-${stepSize} ticks)`)}
                    aria-label={t(`向下微调 ${stepSize} 刻`, `Tilt down ${stepSize} ticks`)}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all hover:border-[var(--border-strong)] active:scale-95 disabled:opacity-40"
                  >
                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={2.2} />
                  </button>
                  <div />
                </div>

                <div className="flex flex-col gap-0.5">
                  <span className="text-[12px] font-medium text-[var(--text-primary)]">
                    {t('对准正前方基准位置', 'Fine-tune straight ahead')}
                  </span>
                  <span className="telemetry-num text-[11px] text-[var(--text-secondary)]">
                    {t(
                      `步进 ±${stepSize} 刻 · 支持方向键微调`,
                      `Step ±${stepSize} ticks · Arrow keys supported`
                    )}
                  </span>
                  {gimbal.moving && (
                    <span className="text-[11px] font-medium text-[var(--accent-brand)]">
                      {t('等待编码器静止稳定…', 'Waiting for stationary encoder…')}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                disabled={isWriting}
                onClick={onCenter}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-thumb)] transition-all hover:border-[var(--border-strong)] active:scale-95 disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{t('回中 2048', 'Center 2048')}</span>
              </button>
            </div>
          </div>

          {/* --------------------------------------------------------------
              STEP 2: Target Axis Selection & Hardware Safety Warning
             -------------------------------------------------------------- */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span className="telemetry-num inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[11px] font-semibold text-white">
                2
              </span>
              <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {t('选择校准轴并确认安全', 'Select Axis & Verify Safety')}
              </h3>
            </div>

            <div
              role="radiogroup"
              aria-label={t('选择目标校准轴', 'Calibration target axis')}
              className="grid grid-cols-3 gap-2"
            >
              {axisOptions.map((opt) => {
                const selected = axis === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={isWriting}
                    onClick={() => setAxis(opt.id)}
                    className="flex cursor-pointer flex-col items-start gap-0.5 rounded-[12px] px-2.5 py-1.5 text-left transition-all duration-150 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)] disabled:opacity-50"
                    style={{
                      backgroundColor: selected
                        ? 'color-mix(in srgb, var(--accent-brand) 11%, transparent)'
                        : 'var(--bg-inset)',
                      border: selected
                        ? '1.5px solid var(--accent-brand)'
                        : '1px solid var(--border-subtle)',
                    }}
                  >
                    <span
                      className="text-[12px] font-semibold"
                      style={{
                        color: selected
                          ? 'var(--accent-brand)'
                          : 'var(--text-primary)',
                      }}
                    >
                      {opt.title}
                    </span>
                    <span className="telemetry-num text-[10px] text-[var(--text-secondary)]">
                      {opt.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Hardware EEPROM Safety Advisory */}
            <div
              className="flex items-start gap-2.5 rounded-[13px] px-3 py-2 text-[11px] leading-snug"
              style={{
                backgroundColor:
                  'color-mix(in srgb, var(--accent-warn) 11%, transparent)',
                border:
                  '1px solid color-mix(in srgb, var(--accent-warn) 30%, transparent)',
              }}
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: 'var(--accent-warn)' }}
                strokeWidth={2}
              />
              <div className="text-[var(--text-primary)]">
                <p className="font-semibold">
                  {t(
                    '请将手指远离齿轮并托稳摄像头俯仰轴。',
                    'Keep fingers clear of gears & support the camera tilt axis.'
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {t('此操作会将持久中位 ', 'Writes persistent midpoint ')}
                  <code className="telemetry-num font-semibold text-[var(--text-primary)]">
                    2048
                  </code>
                  {t(' 写入 STS3215 EEPROM 寄存器 ', ' to STS3215 EEPROM register ')}
                  <code className="telemetry-num font-semibold text-[var(--text-primary)]">
                    ADDR_TORQUE=40 → 128
                  </code>
                  {t('（自动解锁并重锁 ', ' (unlocking & relocking ')}
                  <code className="telemetry-num">ADDR_EEPROM_LOCK=55</code>
                  {t(
                    '）。写入期间请保持供电稳定，切勿触碰云台。',
                    '). Keep power stable and do not touch the gimbal during write.'
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* --------------------------------------------------------------
              STEP 3: Explicit YES Guard & Readback Result
             -------------------------------------------------------------- */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="telemetry-num inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[11px] font-semibold text-white">
                  3
                </span>
                <h3 className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                  {t('确认写入 EEPROM', 'Confirm EEPROM Write')}
                </h3>
              </div>

              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                style={
                  isConfirmed
                    ? {
                        backgroundColor:
                          'color-mix(in srgb, var(--accent-clear) 15%, transparent)',
                        color: 'var(--accent-clear)',
                      }
                    : {
                        backgroundColor: 'var(--bg-control)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {isConfirmed ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{t('已解锁', 'Unlocked')}</span>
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
              <label
                htmlFor="calibration-confirm-input"
                className="text-[12px] text-[var(--text-secondary)]"
              >
                {t('请输入全大写 ', 'Type ')}
                <code className="telemetry-num rounded bg-[var(--bg-control)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                  YES
                </code>
                {t(' 以解锁 ', ' (all caps) to unlock midpoint calibration for ')}
                <span className="font-medium text-[var(--text-primary)]">
                  {selectedAxisLabel}
                </span>
                {t(' 中位校准：', ':')}
              </label>

              <input
                ref={inputRef}
                id="calibration-confirm-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                disabled={isWriting}
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={t('输入 YES', 'Type YES')}
                className="telemetry-num h-9 w-full rounded-[11px] border bg-[var(--bg-inset)] px-3.5 text-[13px] font-semibold tracking-[0.14em] text-[var(--text-primary)] outline-none transition-all placeholder:tracking-normal placeholder:font-normal placeholder:text-[var(--text-dim)]"
                style={{
                  borderColor: isConfirmed
                    ? 'var(--accent-clear)'
                    : hasLowercaseYes
                      ? 'var(--accent-warn)'
                      : 'var(--border-strong)',
                  boxShadow: isConfirmed
                    ? '0 0 0 3px color-mix(in srgb, var(--accent-clear) 18%, transparent)'
                    : undefined,
                }}
              />

              {hasLowercaseYes && (
                <p
                  className="text-[11.5px] font-medium"
                  style={{ color: 'var(--accent-warn)' }}
                >
                  {t(
                    '确认口令区分大小写 — 请输入全大写 YES。',
                    'Confirmation is case-sensitive — please type uppercase YES.'
                  )}
                </p>
              )}
            </div>

            {/* Crisp Success / Error Readback Feedback */}
            {feedback && (
              <div
                role="status"
                aria-live="polite"
                className="animate-sentinel-fade-up flex items-start gap-2.5 rounded-[14px] px-3.5 py-2.5 text-[12px]"
                style={
                  feedback.ok
                    ? {
                        backgroundColor:
                          'color-mix(in srgb, var(--accent-clear) 13%, transparent)',
                        border:
                          '1px solid color-mix(in srgb, var(--accent-clear) 32%, transparent)',
                        color: 'var(--text-primary)',
                      }
                    : {
                        backgroundColor:
                          'color-mix(in srgb, var(--accent-danger) 13%, transparent)',
                        border:
                          '1px solid color-mix(in srgb, var(--accent-danger) 32%, transparent)',
                        color: 'var(--text-primary)',
                      }
                }
              >
                {feedback.ok ? (
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0"
                    style={{ color: 'var(--accent-clear)' }}
                  />
                ) : (
                  <XCircle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    style={{ color: 'var(--accent-danger)' }}
                  />
                )}
                <div className="min-w-0">
                  <div className="font-semibold">
                    {feedback.ok
                      ? t('中位校准已验证', 'Midpoint Calibration Verified')
                      : t('校准失败或已中止', 'Calibration Failed / Aborted')}
                  </div>
                  <div className="telemetry-num mt-0.5 break-words text-[11.5px] text-[var(--text-secondary)]">
                    {feedback.message}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ==============================================================
              Sheet Footer Actions
             ============================================================== */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-2.5">
            <button
              type="button"
              disabled={isWriting}
              onClick={onClose}
              className="inline-flex h-9 cursor-pointer items-center justify-center whitespace-nowrap rounded-full bg-[var(--bg-control)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-control-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {feedback?.ok ? t('完成', 'Done') : t('取消', 'Cancel')}
            </button>

            <button
              type="submit"
              disabled={!isConfirmed || isWriting}
              className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[12.5px] font-semibold text-white transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                backgroundColor: isConfirmed
                  ? 'var(--accent-brand)'
                  : 'var(--text-muted)',
                boxShadow: isConfirmed
                  ? '0 6px 18px -6px color-mix(in srgb, var(--accent-brand) 55%, transparent)'
                  : 'none',
              }}
            >
              {isWriting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t('正在写入 EEPROM…', 'Writing EEPROM…')}</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  <span>{t('写入中位校准', 'Write Midpoint Calibration')}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default CalibrationModal;
