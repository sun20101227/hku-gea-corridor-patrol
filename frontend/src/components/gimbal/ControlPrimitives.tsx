import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Lock,
} from 'lucide-react';
import { useLocale } from '../../i18n';
import { AnimatedNumber } from '../ui';
import {
  JOG_STEP,
  SERVO_CENTER,
  SERVO_MAX,
  SERVO_MIN,
  SOFT_LIMIT_MARGIN,
  clamp,
  formatSignedDeg,
  formatTickOffset,
} from './gimbalMath';

const formatIntTick = (v: number): string => String(Math.round(v));

/* ============================================================================
   Hairline Range Slider (100% GPU scaleX fill + GPU translate3d thumb carrier)
   Zero-lag direct drag (`transition: none` while dragging, smooth settle on release).
   ============================================================================ */
export interface HairlineSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  formatValue: (v: number) => string;
  onChange: (value: number) => void;
  disabled?: boolean;
  locked?: boolean;
  onLockedAttempt?: () => void;
}

export function HairlineSlider({
  label,
  value,
  min,
  max,
  step,
  formatValue,
  onChange,
  disabled = false,
  locked = false,
  onLockedAttempt,
}: HairlineSliderProps) {
  const inputId = useId();
  const [draft, setDraft] = useState<number>(clamp(value, min, max));
  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const lastEmitRef = useRef(0);

  useEffect(() => {
    if (!isDraggingRef.current) {
      setDraft(clamp(value, min, max));
    }
  }, [value, min, max]);

  const span = max - min;
  const ratio = span > 0 ? clamp((draft - min) / span, 0, 1) : 0;
  const pct = ratio * 100;
  const isInactive = disabled || locked;

  const handleInput = (next: number) => {
    if (locked) {
      onLockedAttempt?.();
      return;
    }
    const bounded = clamp(next, min, max);
    setDraft(bounded);
    const now = performance.now();
    if (now - lastEmitRef.current >= 75) {
      lastEmitRef.current = now;
      onChange(bounded);
    }
  };

  const handleCommit = (next: number) => {
    isDraggingRef.current = false;
    setIsDragging(false);
    if (locked) return;
    const bounded = clamp(next, min, max);
    setDraft(bounded);
    onChange(bounded);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]"
        >
          <span className="truncate">{label}</span>
          {locked && (
            <Lock
              className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
              aria-hidden="true"
            />
          )}
        </label>
        <span className="num-mono squircle-xs shrink-0 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
          {formatValue(draft)}
        </span>
      </div>

      <div
        className={`group relative flex h-6 items-center ${isInactive ? 'opacity-60' : ''}`}
      >
        {/* Native input sits first as `peer` so keyboard focus lights up the visual thumb */}
        <input
          id={inputId}
          type="range"
          min={min}
          max={max}
          step={step}
          value={draft}
          disabled={disabled}
          aria-label={label}
          aria-disabled={isInactive}
          onPointerDown={(e) => {
            if (locked) {
              e.preventDefault();
              onLockedAttempt?.();
              return;
            }
            isDraggingRef.current = true;
            setIsDragging(true);
          }}
          onChange={(e) => handleInput(parseFloat(e.target.value))}
          onPointerUp={(e) =>
            handleCommit(parseFloat((e.target as HTMLInputElement).value))
          }
          onPointerCancel={(e) =>
            handleCommit(parseFloat((e.target as HTMLInputElement).value))
          }
          onBlur={(e) => {
            if (isDraggingRef.current) {
              handleCommit(parseFloat(e.target.value));
            }
          }}
          onKeyDown={(e) => {
            if (
              locked &&
              ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(
                e.key
              )
            ) {
              e.preventDefault();
              onLockedAttempt?.();
            }
          }}
          onKeyUp={(e) => {
            if (
              !locked &&
              [
                'ArrowLeft',
                'ArrowRight',
                'ArrowUp',
                'ArrowDown',
                'Home',
                'End',
                'PageUp',
                'PageDown',
              ].includes(e.key)
            ) {
              handleCommit(parseFloat((e.target as HTMLInputElement).value));
            }
          }}
          className={`peer absolute inset-0 z-10 m-0 h-full w-full opacity-0 ${
            locked ? 'cursor-not-allowed' : 'cursor-pointer'
          }`}
        />

        {/* Hairline track with GPU scaleX() active fill (0ms direct tracking during drag) */}
        <div className="pointer-events-none relative h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
          <div
            className="absolute inset-0 origin-left rounded-full"
            style={{
              transform: `scaleX(${ratio})`,
              backgroundColor: 'var(--sem-brand-solid)',
              transition: isDragging ? 'none' : 'transform 140ms var(--ease-settle)',
            }}
          />
        </div>

        {/* Full-width compositor carrier: translate3d(pct%) moves thumb purely on GPU (0 layout left) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center peer-focus-visible:[&>span]:scale-110 peer-focus-visible:[&>span]:ring-2 peer-focus-visible:[&>span]:ring-[var(--focus-ring)] peer-focus-visible:[&>span]:ring-offset-2 peer-focus-visible:[&>span]:ring-offset-[var(--surface-card)]"
          style={{
            transform: `translate3d(${pct.toFixed(2)}%, 0, 0)`,
            transition: isDragging ? 'none' : 'transform 140ms var(--ease-settle)',
          }}
        >
          <span
            className="block h-[15px] w-[15px] -translate-x-1/2 rounded-full bg-white transition-transform duration-150 group-hover:scale-110"
            style={{
              boxShadow:
                '0 1px 3px rgba(0, 0, 0, 0.26), 0 0 0 0.5px rgba(0, 0, 0, 0.09)',
            }}
          />
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
   Capsule Toggle Switch
   ============================================================================ */
export interface CapsuleSwitchProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
  locked?: boolean;
  onLockedAttempt?: () => void;
}

export function CapsuleSwitch({
  label,
  description,
  checked,
  onChange,
  disabled = false,
  busy = false,
  locked = false,
  onLockedAttempt,
}: CapsuleSwitchProps) {
  const handleClick = () => {
    if (disabled || busy) return;
    if (locked) {
      onLockedAttempt?.();
      return;
    }
    onChange(!checked);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={busy}
      disabled={disabled || busy}
      onClick={handleClick}
      className="apple-press squircle-card flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-2.5 text-left hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
    >
      <div className="min-w-0">
        <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
          <span>{label}</span>
          {locked && (
            <Lock
              className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
              aria-hidden="true"
            />
          )}
        </div>
        {description && (
          <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
            {description}
          </div>
        )}
      </div>
      <span
        className="relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full p-[2px]"
        style={{
          backgroundColor: checked
            ? 'var(--sem-clear-solid)'
            : 'var(--bg-segmented)',
          transition: 'background-color 180ms var(--ease-settle)',
        }}
      >
        <span
          className="h-[18px] w-[18px] rounded-full bg-white"
          style={{
            transform: checked
              ? 'translate3d(16px, 0, 0)'
              : 'translate3d(0, 0, 0)',
            transition: 'transform 220ms var(--spring-snappy)',
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.24)',
          }}
        />
      </span>
    </button>
  );
}

/* ============================================================================
   Servo Axis Readout Card (AnimatedNumber variant="mono" + Symmetric Detent Bar)
   ============================================================================ */
export interface ServoAxisCardProps {
  title: string;
  servoId: number;
  tick: number;
  deg: number;
  torqueEnabled: boolean;
  minLimit?: number;
  maxLimit?: number;
}

export function ServoAxisCard({
  title,
  servoId,
  tick,
  deg,
  torqueEnabled,
  minLimit = SERVO_MIN,
  maxLimit = SERVO_MAX,
}: ServoAxisCardProps) {
  const { locale, t } = useLocale();
  const safeTick = clamp(Math.round(tick), SERVO_MIN, SERVO_MAX);
  const delta = safeTick - SERVO_CENTER;
  const centered = Math.abs(delta) <= 3;
  const nearLimit =
    safeTick <= minLimit + SOFT_LIMIT_MARGIN ||
    safeTick >= maxLimit - SOFT_LIMIT_MARGIN;

  // Symmetric center-anchored GPU scaleX() balance bar (0 fill when centered; crisp center detent pip)
  const halfSpan = SERVO_CENTER;
  const fillRatio = centered ? 0 : clamp(Math.abs(delta) / halfSpan, 0, 1);
  const fillPositive = delta > 0;
  const barColor = !torqueEnabled
    ? 'var(--sem-warn-solid)'
    : nearLimit
      ? 'var(--sem-warn-solid)'
      : 'var(--sem-brand-solid)';

  const offsetText = formatTickOffset(safeTick, locale);

  return (
    <div className="squircle-card flex min-w-0 flex-col gap-1.5 overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-card)]/82 px-3 py-2.5">
      <div className="flex items-center justify-between gap-1.5 whitespace-nowrap">
        <span className="inline-flex min-w-0 items-center gap-1 text-[11.5px] font-medium">
          <span className="num-mono shrink-0 text-[11px] font-semibold text-[var(--text-muted)]">
            ID {servoId}
          </span>
          <span className="shrink-0 text-[var(--text-dim)]" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-[var(--text-secondary)]">{title}</span>
        </span>

        <AnimatedNumber
          variant="mono"
          value={deg}
          format={formatSignedDeg}
          durationMs={200}
          className="shrink-0 text-[11.5px] font-semibold text-[var(--sem-brand-text)]"
        />
      </div>

      <div className="flex items-baseline gap-1 whitespace-nowrap">
        <AnimatedNumber
          variant="display"
          value={safeTick}
          format={formatIntTick}
          durationMs={200}
          className="text-[20px] font-semibold leading-none tracking-[-0.025em] text-[var(--text-primary)]"
        />
        <span className="num-mono shrink-0 text-[11px] text-[var(--text-muted)]">
          / 4095
        </span>
      </div>

      {/* Refined 5px rounded Apple pill balance gauge with symmetric center detent pip */}
      <div className="relative flex h-2.5 w-full items-center">
        <div className="relative h-[5px] w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
          <div
            className="absolute inset-y-0 left-1/2 w-1/2 rounded-r-full"
            style={{
              transformOrigin: 'left center',
              transform: `scaleX(${fillPositive ? fillRatio : 0})`,
              backgroundColor: barColor,
              transition: 'transform 180ms var(--ease-settle)',
            }}
          />
          <div
            className="absolute inset-y-0 right-1/2 w-1/2 rounded-l-full"
            style={{
              transformOrigin: 'right center',
              transform: `scaleX(${!fillPositive ? fillRatio : 0})`,
              backgroundColor: barColor,
              transition: 'transform 180ms var(--ease-settle)',
            }}
          />
        </div>
        {/* Symmetric center detent pip */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-full"
          style={{
            width: centered ? '5px' : '1.5px',
            height: centered ? '8px' : '7px',
            backgroundColor: centered
              ? torqueEnabled
                ? 'var(--sem-clear-solid)'
                : 'var(--sem-warn-solid)'
              : 'var(--text-dim)',
            opacity: centered ? 1 : 0.65,
          }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span
          className={`font-medium ${!nearLimit && !centered ? 'num-mono' : ''}`}
          style={{
            color: nearLimit
              ? 'var(--sem-warn-text)'
              : centered
                ? 'var(--sem-clear-text)'
                : 'var(--text-muted)',
          }}
        >
          {nearLimit ? t('接近软限位', 'Near Limit') : offsetText}
        </span>
        <span className="num-mono text-[var(--text-dim)]">2048</span>
      </div>
    </div>
  );
}

/* ============================================================================
   Tactile Servo Jog Pad (3x3 Precision D-Pad, Single Center 2048, Zero Duplicate Chrome)
   ============================================================================ */
export interface ServoJogPadProps {
  onJog: (dy: number, dp: number) => void;
  onCenter: () => void;
  torqueEnabled: boolean;
  locked?: boolean;
  onLockedAttempt?: () => void;
  step?: number;
}

export function ServoJogPad({
  onJog,
  onCenter,
  torqueEnabled,
  locked = false,
  onLockedAttempt,
  step = JOG_STEP,
}: ServoJogPadProps) {
  const { t } = useLocale();
  const motionBlocked = !torqueEnabled;
  const stepDeg = ((step / SERVO_CENTER) * 180).toFixed(1);

  const guardMove = (fn: () => void) => {
    if (motionBlocked) return;
    if (locked) {
      onLockedAttempt?.();
      return;
    }
    fn();
  };

  const keyClass =
    'apple-press squircle-control flex h-[38px] w-[38px] cursor-pointer items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className="squircle-card flex items-center justify-between gap-4 border border-[var(--border-subtle)] bg-[var(--surface-card)]/75 px-3.5 py-3">
      {/* 3x3 Precision D-pad with single center 2048 button (>= 38x38px targets) */}
      <div className="grid shrink-0 grid-cols-3 gap-1.5">
        <div />
        <button
          type="button"
          disabled={motionBlocked}
          onClick={() => guardMove(() => onJog(0, step))}
          title={t(`向上俯仰（+${step} 刻）`, `Tilt Up (+${step} ticks)`)}
          aria-label={t(`向上微调 ${step} 刻`, `Tilt up ${step} ticks`)}
          className={keyClass}
        >
          <ChevronUp className="h-4 w-4" strokeWidth={2.2} />
        </button>
        <div />

        <button
          type="button"
          disabled={motionBlocked}
          onClick={() => guardMove(() => onJog(-step, 0))}
          title={t(`向左偏航（-${step} 刻）`, `Pan Left (-${step} ticks)`)}
          aria-label={t(`向左微调 ${step} 刻`, `Pan left ${step} ticks`)}
          className={keyClass}
        >
          <ChevronLeft className="h-4 w-4" strokeWidth={2.2} />
        </button>

        <button
          type="button"
          disabled={motionBlocked}
          onClick={() => guardMove(onCenter)}
          title={t('双轴回中至 2048', 'Center both axes to 2048')}
          aria-label={t('云台回中至 2048', 'Center gimbal to 2048')}
          className="apple-press squircle-control num-mono flex h-[38px] w-[38px] cursor-pointer items-center justify-center bg-[var(--action-primary-bg)] text-[11px] font-semibold text-[var(--action-primary-fg)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          2048
        </button>

        <button
          type="button"
          disabled={motionBlocked}
          onClick={() => guardMove(() => onJog(step, 0))}
          title={t(`向右偏航（+${step} 刻）`, `Pan Right (+${step} ticks)`)}
          aria-label={t(`向右微调 ${step} 刻`, `Pan right ${step} ticks`)}
          className={keyClass}
        >
          <ChevronRight className="h-4 w-4" strokeWidth={2.2} />
        </button>

        <div />
        <button
          type="button"
          disabled={motionBlocked}
          onClick={() => guardMove(() => onJog(0, -step))}
          title={t(`向下俯仰（-${step} 刻）`, `Tilt Down (-${step} ticks)`)}
          aria-label={t(`向下微调 ${step} 刻`, `Tilt down ${step} ticks`)}
          className={keyClass}
        >
          <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
        </button>
        <div />
      </div>

      {/* Right precision readout column (Calibrate lives once in ServoHealthStrip) */}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="type-micro text-[var(--text-muted)]">
            {t('点动步进', 'JOG STEP')}
          </span>
          <div className="flex items-baseline gap-1.5">
            <span className="num-mono text-[15px] font-semibold text-[var(--text-primary)]">
              ±{step}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {t('刻', 'ticks')}
            </span>
            <span className="num-mono text-[11px] text-[var(--text-dim)]">
              (±{stepDeg}°)
            </span>
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
          {motionBlocked
            ? t(
                '自由释放状态下已暂停电动点动',
                'Motorized jog paused while in Freewheel'
              )
            : t(
                '按 2048 双轴回中，方向键按步微调',
                'Press 2048 to center both axes, arrows to jog'
              )}
        </p>

        {locked && !motionBlocked && (
          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            <Lock className="h-3 w-3 shrink-0" />
            <span>{t('需管理员登录控制', 'Admin sign-in required')}</span>
          </p>
        )}
      </div>
    </div>
  );
}
