import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Lock,
  Unlock,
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

/* ============================================================================
   Hairline Range Slider (GPU scaleX fill + peer-focus-visible ring)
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
        <span className="telemetry-num shrink-0 rounded-[var(--radius-xs)] bg-[var(--surface-sunken)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
          {formatValue(draft)}
        </span>
      </div>

      <div
        className={`group relative flex h-6 items-center ${isInactive ? 'opacity-65' : ''}`}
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
          }}
          onChange={(e) => handleInput(parseFloat(e.target.value))}
          onPointerUp={(e) =>
            handleCommit(parseFloat((e.target as HTMLInputElement).value))
          }
          onBlur={(e) => {
            if (isDraggingRef.current) {
              handleCommit(parseFloat(e.target.value));
            }
          }}
          onKeyDown={(e) => {
            if (locked && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
              e.preventDefault();
              onLockedAttempt?.();
            }
          }}
          onKeyUp={(e) => {
            if (!locked && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
              handleCommit(parseFloat((e.target as HTMLInputElement).value));
            }
          }}
          className={`peer absolute inset-0 z-10 m-0 h-full w-full opacity-0 ${
            locked ? 'cursor-not-allowed' : 'cursor-pointer'
          }`}
        />

        {/* Hairline track with GPU scaleX() active fill */}
        <div className="pointer-events-none relative h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
          <div
            className="absolute inset-0 origin-left rounded-full"
            style={{
              transform: `scaleX(${ratio})`,
              backgroundColor: 'var(--sem-brand-solid)',
              transition: 'transform 90ms var(--ease-settle)',
            }}
          />
        </div>

        {/* Visual circular thumb with keyboard peer-focus-visible ring */}
        <div
          className="pointer-events-none absolute top-1/2 h-[15px] w-[15px] rounded-full bg-white transition-transform duration-150 group-hover:scale-110 peer-focus-visible:scale-110 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--sem-brand-solid)] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[var(--surface-card)]"
          style={{
            left: `${pct}%`,
            transform: 'translate3d(-50%, -50%, 0)',
            boxShadow:
              '0 1px 3px rgba(0, 0, 0, 0.28), 0 0 0 0.5px rgba(0, 0, 0, 0.08)',
          }}
        />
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
      className="motion-press flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3.5 py-2.5 text-left hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-55"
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
          <div className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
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
   Servo Axis Readout Card (AnimatedNumber + GPU scaleX centered position bar)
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

  // Center-anchored GPU scaleX bar across 0..4095 (center = 50%)
  const halfSpan = SERVO_CENTER;
  const fillRatio = clamp(Math.abs(delta) / halfSpan, 0, 1);
  const fillPositive = delta >= 0;

  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3 py-2.5">
      <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
        <span className="truncate">{title}</span>
        <span className="telemetry-num shrink-0 rounded-[var(--radius-xs)] bg-[var(--surface-control)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
          ID {servoId}
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <div className="telemetry-num flex items-baseline gap-1">
          <AnimatedNumber
            value={safeTick}
            format={(v) => String(Math.round(v))}
            durationMs={200}
            className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
          />
          <span className="text-[11px] text-[var(--text-muted)]">/ 4095</span>
        </div>

        <AnimatedNumber
          value={deg}
          format={formatSignedDeg}
          durationMs={200}
          className="text-[12px] font-semibold text-[var(--sem-brand-text)]"
        />
      </div>

      {/* Centered GPU scaleX() balance bar */}
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
        <div
          className="absolute inset-y-0 left-1/2 w-1/2 rounded-r-full"
          style={{
            transformOrigin: 'left center',
            transform: `scaleX(${fillPositive ? Math.max(centered ? 0.02 : 0, fillRatio) : 0})`,
            backgroundColor: !torqueEnabled
              ? 'var(--sem-warn-solid)'
              : nearLimit
                ? 'var(--sem-warn-solid)'
                : centered
                  ? 'var(--sem-clear-solid)'
                  : 'var(--sem-brand-solid)',
            transition: 'transform 180ms var(--ease-settle)',
          }}
        />
        <div
          className="absolute inset-y-0 right-1/2 w-1/2 rounded-l-full"
          style={{
            transformOrigin: 'right center',
            transform: `scaleX(${!fillPositive ? fillRatio : 0})`,
            backgroundColor: !torqueEnabled
              ? 'var(--sem-warn-solid)'
              : nearLimit
                ? 'var(--sem-warn-solid)'
                : 'var(--sem-brand-solid)',
            transition: 'transform 180ms var(--ease-settle)',
          }}
        />
        <div
          className="absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-[var(--text-primary)] opacity-35"
          aria-hidden="true"
        />
      </div>

      <div className="telemetry-num flex items-center justify-between gap-2 text-[11px]">
        <span
          className="font-medium"
          style={{
            color: nearLimit
              ? 'var(--sem-warn-text)'
              : centered
                ? 'var(--sem-clear-text)'
                : 'var(--text-muted)',
          }}
        >
          {nearLimit
            ? t('接近软限位', 'Near Limit')
            : formatTickOffset(safeTick, locale)}
        </span>
        <span className="text-[var(--text-muted)]">2048</span>
      </div>
    </div>
  );
}

/* ============================================================================
   Tactile Servo Jog Pad (>= 36x36px keys, single center 2048 button, Freewheel state)
   ============================================================================ */
export interface ServoJogPadProps {
  onJog: (dy: number, dp: number) => void;
  onCenter: () => void;
  onOpenCalibration: () => void;
  torqueEnabled: boolean;
  locked?: boolean;
  onLockedAttempt?: () => void;
  step?: number;
}

export function ServoJogPad({
  onJog,
  onCenter,
  onOpenCalibration,
  torqueEnabled,
  locked = false,
  onLockedAttempt,
  step = JOG_STEP,
}: ServoJogPadProps) {
  const { t } = useLocale();
  const motionBlocked = !torqueEnabled;

  const guardMove = (fn: () => void) => {
    if (motionBlocked) return;
    if (locked) {
      onLockedAttempt?.();
      return;
    }
    fn();
  };

  const keyClass =
    'motion-press flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div
      className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3"
      style={{
        backgroundColor: motionBlocked
          ? 'var(--sem-warn-tint)'
          : 'var(--surface-sunken)',
        borderColor: motionBlocked
          ? 'var(--sem-warn-border)'
          : 'var(--border-subtle)',
      }}
    >
      <div className="flex items-center justify-between gap-3">
        {/* 3x3 D-pad with single center 2048 button (>= 36x36px touch targets) */}
        <div className="flex flex-col items-center gap-1">
          <div className="grid grid-cols-3 gap-1.5">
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
              className="motion-press telemetry-num flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] text-[11px] font-semibold text-[var(--sem-brand-text)] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-45"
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
          <span className="telemetry-num text-[11px] text-[var(--text-muted)]">
            {t(`步进 ±${step} 刻`, `Step ±${step} ticks`)}
          </span>
        </div>

        {/* Right action column: single Calibrate Midpoint button + status */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <button
            type="button"
            onClick={onOpenCalibration}
            className="motion-press inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-3.5 text-[12px] font-semibold text-[var(--sem-brand-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
          >
            <Compass className="h-3.5 w-3.5 shrink-0" />
            <span>{t('校准中位', 'Calibrate Midpoint')}</span>
          </button>

          <p className="text-center text-[11px] leading-snug text-[var(--text-secondary)]">
            {t('EEPROM 中位归零 · ID 1 & 2', 'EEPROM midpoint · ID 1 & 2')}
          </p>

          {locked && (
            <p className="inline-flex items-center justify-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
              <Lock className="h-3 w-3 shrink-0" />
              <span>{t('需管理员登录控制', 'Admin sign-in required')}</span>
            </p>
          )}
        </div>
      </div>

      {motionBlocked && (
        <div className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--sem-warn-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--sem-warn-text)]">
          <Unlock className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t(
              '当前处于自由释放状态，重新开启扭矩后可电动微调。',
              'Freewheel active — engage torque to command servo moves.'
            )}
          </span>
        </div>
      )}
    </div>
  );
}
