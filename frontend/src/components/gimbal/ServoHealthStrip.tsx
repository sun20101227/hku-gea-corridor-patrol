import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Compass,
  Crosshair,
  Lock,
  Thermometer,
  Unlock,
  Zap,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  formatHostPlatform,
  localizeBackendError,
  useLocale,
} from '../../i18n';
import type { GimbalTelemetry } from '../../types/sentinel';
import { KitGlass } from '../ui';
import {
  evaluateServoHealth,
  formatSerialPort,
  formatSerialPortCompact,
  getSerialStatus,
  severitySolidVar,
  severityTextVar,
} from './gimbalMath';

/* ============================================================================
   Collapsed / Expandable Gimbal Section Header
   Single authoritative Serial Status chip; surfaces Freewheel & hardware faults
   on the collapsed bar ONLY when collapsed (eliminating expanded duplication).
   ============================================================================ */
export interface GimbalCollapsedHeaderProps {
  gimbal: GimbalTelemetry;
  open: boolean;
  onToggle: () => void;
  gimbalAimOpen?: boolean;
  onToggleSideAim?: () => void;
}

export function GimbalCollapsedHeader({
  gimbal,
  open,
  onToggle,
  gimbalAimOpen = false,
  onToggleSideAim,
}: GimbalCollapsedHeaderProps) {
  const { locale, t } = useLocale();
  const serial = getSerialStatus(gimbal, t);
  const health = evaluateServoHealth(gimbal);
  const localizedError = gimbal.last_error
    ? localizeBackendError(gimbal.last_error, locale)
    : null;

  return (
    <div
      className="squircle-card flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 border bg-[var(--surface-card)]/72 px-3.5 py-2"
      style={{
        borderColor:
          !open && health.hasWarning
            ? 'var(--sem-warn-border)'
            : 'var(--border-subtle)',
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="apple-press squircle-control flex min-w-0 flex-1 cursor-pointer flex-wrap items-center justify-between gap-2 py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Compass
            className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
            strokeWidth={1.9}
          />
          <span className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {t('STS3215 双轴云台', 'STS3215 Dual-Axis Gimbal')}
          </span>

          {/* Single authoritative serial link chip for the entire gimbal deck */}
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: serial.tint,
              color: serial.text,
              borderColor: serial.border,
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: serial.solid }}
            />
            <span>{serial.label}</span>
          </span>

          {/* Collapsed-only status cues (when expanded, consolidated strip & meters take over) */}
          {!open && !gimbal.torque_enabled && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--sem-warn-text)]">
              <Unlock className="h-3 w-3 shrink-0" />
              <span>{t('自由释放', 'Freewheel')}</span>
            </span>
          )}

          {!open && health.voltageLevel !== 'clear' && (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor:
                  health.voltageLevel === 'danger'
                    ? 'var(--sem-danger-tint)'
                    : 'var(--sem-warn-tint)',
                color: severityTextVar(health.voltageLevel),
                borderColor:
                  health.voltageLevel === 'danger'
                    ? 'var(--sem-danger-border)'
                    : 'var(--sem-warn-border)',
              }}
            >
              <Zap className="h-3 w-3 shrink-0" />
              <span className="num-mono">{health.minVoltageV.toFixed(1)} V</span>
            </span>
          )}

          {!open && health.tempLevel !== 'clear' && (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor:
                  health.tempLevel === 'danger'
                    ? 'var(--sem-danger-tint)'
                    : 'var(--sem-warn-tint)',
                color: severityTextVar(health.tempLevel),
                borderColor:
                  health.tempLevel === 'danger'
                    ? 'var(--sem-danger-border)'
                    : 'var(--sem-warn-border)',
              }}
            >
              <Thermometer className="h-3 w-3 shrink-0" />
              <span className="num-mono">{health.maxTempC} °C</span>
            </span>
          )}

          {!open && localizedError && (
            <span
              className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-full border border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--sem-danger-text)]"
              title={localizedError}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span className="truncate">{localizedError}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {!open && (
            <span className="hidden items-center gap-2 text-[11px] text-[var(--text-muted)] sm:inline-flex">
              <span>
                {t('偏航', 'Yaw')}{' '}
                <span className="num-mono font-medium text-[var(--text-secondary)]">
                  {Math.round(gimbal.yaw)}
                </span>
              </span>
              <span className="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              <span>
                {t('俯仰', 'Pitch')}{' '}
                <span className="num-mono font-medium text-[var(--text-secondary)]">
                  {Math.round(gimbal.pitch)}
                </span>
              </span>
              <span className="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              <span className="num-mono font-medium text-[var(--text-secondary)]">
                {health.minVoltageV.toFixed(1)} V
              </span>
            </span>
          )}

          <span className="squircle-xs inline-flex h-7 items-center gap-1 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[11px] font-medium text-[var(--text-primary)]">
            <span>{open ? t('收起', 'Collapse') : t('展开', 'Expand')}</span>
            <ChevronDown
              className="h-3.5 w-3.5 text-[var(--text-muted)]"
              style={{
                transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />
          </span>
        </div>
      </button>

      {/* Sibling (non-nested) Floating Liquid Glass Side-by-Side Live Aim Studio Trigger (0 WebGL teardown) */}
      {onToggleSideAim && (
        <button
          type="button"
          aria-pressed={gimbalAimOpen}
          data-glass="regular"
          data-glass-host=""
          onClick={onToggleSideAim}
          title={t(
            '在摄像头画面旁打开云台同屏瞄准 (快捷键 G)',
            'Open Live Gimbal Aim side-by-side with camera (G)'
          )}
          className={[
            'relative inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-3 text-[11.5px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]',
            gimbalAimOpen
              ? 'text-white'
              : 'text-[var(--text-primary)] hover:text-[var(--sem-brand-text)]',
          ].join(' ')}
        >
          <KitGlass kind="control" />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-[1px] z-[5] rounded-full"
            style={{
              backgroundColor: 'var(--sem-brand-solid)',
              opacity: gimbalAimOpen ? 1 : 0,
            }}
          />
          <span className="relative z-10 inline-flex items-center gap-1.5">
            <Crosshair className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span>{t('同屏瞄准', 'Side Aim')}</span>
            <kbd className="num-mono text-[10px] opacity-70">G</kbd>
          </span>
        </button>
      )}
    </div>
  );
}

/* ============================================================================
   ESP32 & STS3215 Hardware Health Strip
   Flat hairline-separated precision meters (zero nested card-in-card boxing):
   1) Bus Voltage (9.5–13.0 V shaded nominal band + GPU needle pip)
   2) Dual Temp (ID 1 & ID 2 split micro-bars + 55/65 °C markers)
   3) Dual Load (each axis colored strictly by its own load severity)
   ============================================================================ */
export interface ServoHealthStripProps {
  gimbal: GimbalTelemetry;
  onSetTorque?: (enabled: boolean) => Promise<unknown> | void;
  onOpenCalibration: () => void;
}

export function ServoHealthStrip({
  gimbal,
  onSetTorque,
  onOpenCalibration,
}: ServoHealthStripProps) {
  const { locale, t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [torqueBusy, setTorqueBusy] = useState(false);
  const torqueBusyRef = useRef(false);

  const health = evaluateServoHealth(gimbal);
  const fullPortPath = formatSerialPort(gimbal.port, gimbal.simulated, locale);
  const compactPortLabel = formatSerialPortCompact(gimbal.port, gimbal.simulated, locale);
  const hostLabel = formatHostPlatform(gimbal.host_platform, locale);
  const localizedError = gimbal.last_error
    ? localizeBackendError(gimbal.last_error, locale)
    : null;

  const handleToggleTorque = async () => {
    if (!onSetTorque || torqueBusyRef.current) return;
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以切换舵机扭矩', 'Sign in as admin to toggle servo torque')
      );
      return;
    }
    const nextEnabled = !gimbal.torque_enabled;
    torqueBusyRef.current = true;
    setTorqueBusy(true);
    try {
      await onSetTorque(nextEnabled);
    } finally {
      torqueBusyRef.current = false;
      setTorqueBusy(false);
    }
  };

  // Nominal voltage band (9.5..13.0 V on a 6.0..14.0 V scale)
  const nominalLeftPct = ((9.5 - 6.0) / 8.0) * 100;
  const nominalWidthPct = ((13.0 - 9.5) / 8.0) * 100;

  // Thermal threshold tick positions across 20..80 °C
  const warnTempPct = ((55 - 20) / 60) * 100;
  const dangerTempPct = ((65 - 20) / 60) * 100;

  const busIdsStr =
    health.detectedIds.length > 0 ? health.detectedIds.join(', ') : '—';
  const portIsAscii = /^[ -~·…]+$/.test(compactPortLabel);

  return (
    <div
      aria-label={t('ESP32 与 STS3215 硬件健康遥测', 'ESP32 & STS3215 Hardware Health')}
      className="squircle-card overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-card)]/78"
    >
      {/* Top Row: Compact Apple Settings Spec Line | True iOS 42×24 Toggle + Liquid Glass Calibrate */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]"
          title={t(
            `ESP32 串行总线 ID：${busIdsStr} · 端口：${fullPortPath} · 主机：${hostLabel}`,
            `ESP32 Bus IDs: ${busIdsStr} · Port: ${fullPortPath} · Host: ${hostLabel}`
          )}
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: severitySolidVar(health.busLevel) }}
          />
          <span className="num-mono font-semibold text-[var(--text-primary)]">
            ESP32
          </span>
          <span className="text-[var(--text-dim)]" aria-hidden="true">
            ·
          </span>
          <span className="num-mono text-[var(--text-secondary)]">
            ID {busIdsStr}
          </span>
          <span className="text-[var(--text-dim)]" aria-hidden="true">
            ·
          </span>
          <span
            className={
              portIsAscii
                ? 'num-mono whitespace-nowrap font-medium text-[var(--text-secondary)]'
                : 'whitespace-nowrap font-medium text-[var(--text-secondary)]'
            }
          >
            {compactPortLabel}
          </span>
          <span className="hidden text-[var(--text-dim)] xl:inline" aria-hidden="true">
            ·
          </span>
          <span className="hidden max-w-[160px] truncate text-[var(--text-muted)] xl:inline">
            {hostLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* True Apple iOS 42×24px Spring Toggle Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={gimbal.torque_enabled}
            aria-busy={torqueBusy}
            disabled={!onSetTorque || torqueBusy}
            onClick={() => void handleToggleTorque()}
            title={t(
              '切换 STS3215 舵机扭矩锁定或自由释放模式',
              'Toggle STS3215 holding torque ON or Freewheel mode'
            )}
            className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-2 whitespace-nowrap px-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              color: gimbal.torque_enabled
                ? 'var(--text-primary)'
                : 'var(--sem-warn-text)',
            }}
          >
            {isWriteLocked && (
              <Lock className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            <span>
              {gimbal.torque_enabled
                ? t('扭矩锁定', 'Torque ON')
                : t('自由释放', 'Freewheel')}
            </span>
            <span
              className="relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full p-[2px]"
              style={{
                backgroundColor: gimbal.torque_enabled
                  ? 'var(--sem-clear-solid)'
                  : 'var(--bg-segmented)',
                transition: 'background-color 180ms var(--ease-settle)',
              }}
            >
              <span
                className="h-[20px] w-[20px] rounded-full bg-white"
                style={{
                  transform: gimbal.torque_enabled
                    ? 'translate3d(18px, 0, 0)'
                    : 'translate3d(0, 0, 0)',
                  transition: 'transform 260ms var(--spring-snappy)',
                  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.24)',
                }}
              />
            </span>
          </button>

          {/* Single Authoritative Floating Liquid Glass Calibrate Midpoint Pill */}
          <button
            type="button"
            data-glass="regular"
            data-glass-host=""
            onClick={onOpenCalibration}
            className="relative inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-full px-3 text-[11.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--sem-brand-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <KitGlass kind="control" />
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <Compass className="h-3.5 w-3.5 shrink-0" />
              <span>{t('校准中位', 'Calibrate Midpoint')}</span>
            </span>
          </button>
        </div>
      </div>

      {/* Bottom Row: 3 Flat Hairline-Separated Precision Meters */}
      <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {/* Meter 1: Bus Voltage with 9.5–13.0 V shaded nominal band + GPU needle pip */}
        <div
          className="flex flex-col justify-between gap-2 px-3.5 py-2.5"
          title={t(
            `舵机 1：${health.yawV.toFixed(1)} V · 舵机 2：${health.pitchV.toFixed(1)} V（正常 9.5–13.0 V）`,
            `Servo 1: ${health.yawV.toFixed(1)} V · Servo 2: ${health.pitchV.toFixed(1)} V (Nominal 9.5–13.0 V)`
          )}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="type-micro text-[var(--text-muted)]">
              {t('母线电压', 'BUS VOLTAGE')}
            </span>
            <span
              className="num-mono text-[12px] font-semibold"
              style={{
                color:
                  health.voltageLevel === 'clear'
                    ? 'var(--text-primary)'
                    : severityTextVar(health.voltageLevel),
              }}
            >
              {health.minVoltageV.toFixed(1)} V
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <div className="relative flex h-3 w-full items-center">
              {/* Base hairline rail */}
              <div className="relative h-[4px] w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
                {/* 9.5–13.0 V shaded nominal operating band */}
                <div
                  aria-hidden="true"
                  className="absolute inset-y-0 border-x border-[var(--sem-clear-border)] bg-[var(--sem-clear-tint)]"
                  style={{
                    left: `${nominalLeftPct}%`,
                    width: `${nominalWidthPct}%`,
                  }}
                />
              </div>

              {/* GPU-composited vertical needle pip */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center"
                style={{
                  transform: `translate3d(${(health.voltageRatio * 100).toFixed(2)}%, 0, 0)`,
                  transition: 'transform 220ms var(--ease-settle)',
                }}
              >
                <span
                  className="block h-3 w-[3px] -translate-x-1/2 rounded-full"
                  style={{
                    backgroundColor:
                      health.voltageLevel === 'clear'
                        ? 'var(--text-primary)'
                        : severitySolidVar(health.voltageLevel),
                  }}
                />
              </div>
            </div>

            <div className="num-mono flex items-center justify-between text-[10px] text-[var(--text-dim)]">
              <span>6V</span>
              <span>9.5–13.0V</span>
              <span>14V</span>
            </div>
          </div>
        </div>

        {/* Meter 2: Dual Temp (ID 1 & ID 2 split micro-bars + shared 55/65 °C markers) */}
        <div
          className="flex flex-col justify-between gap-2 px-3.5 py-2.5"
          title={t(
            `ID 1 偏航 ${health.yawTempC} °C · ID 2 俯仰 ${health.pitchTempC} °C（警告 55 °C / 过温 65 °C）`,
            `ID 1 Yaw ${health.yawTempC} °C · ID 2 Pitch ${health.pitchTempC} °C (Warn 55 °C / Critical 65 °C)`
          )}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="type-micro text-[var(--text-muted)]">
              {t('双轴温度', 'DUAL TEMP')}
            </span>
            <span
              className="num-mono text-[12px] font-semibold"
              style={{
                color:
                  health.tempLevel === 'clear'
                    ? 'var(--text-primary)'
                    : severityTextVar(health.tempLevel),
              }}
            >
              {health.yawTempC}° / {health.pitchTempC}°C
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <div className="relative flex flex-col gap-1.5">
              {/* Shared 55 °C & 65 °C threshold ticks spanning both servo bars */}
              <div className="flex items-center gap-1.5">
                <span className="num-mono w-3 shrink-0 text-[10px] text-[var(--text-dim)]">
                  1
                </span>
                <div className="relative h-[3.5px] flex-1 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
                  <div
                    className="absolute inset-0 origin-left rounded-full"
                    style={{
                      transform: `scaleX(${health.yawTempRatio})`,
                      backgroundColor:
                        health.yawTempLevel === 'clear'
                          ? 'var(--text-secondary)'
                          : severitySolidVar(health.yawTempLevel),
                      transition: 'transform 220ms var(--ease-settle)',
                    }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-warn-solid)] opacity-75"
                    style={{ left: `${warnTempPct}%` }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-danger-solid)] opacity-85"
                    style={{ left: `${dangerTempPct}%` }}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="num-mono w-3 shrink-0 text-[10px] text-[var(--text-dim)]">
                  2
                </span>
                <div className="relative h-[3.5px] flex-1 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
                  <div
                    className="absolute inset-0 origin-left rounded-full"
                    style={{
                      transform: `scaleX(${health.pitchTempRatio})`,
                      backgroundColor:
                        health.pitchTempLevel === 'clear'
                          ? 'var(--text-secondary)'
                          : severitySolidVar(health.pitchTempLevel),
                      transition: 'transform 220ms var(--ease-settle)',
                    }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-warn-solid)] opacity-75"
                    style={{ left: `${warnTempPct}%` }}
                  />
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-danger-solid)] opacity-85"
                    style={{ left: `${dangerTempPct}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="num-mono flex items-center justify-end gap-2 text-[10px] text-[var(--text-dim)]">
              <span>55° / 65°C</span>
            </div>
          </div>
        </div>

        {/* Meter 3: Dual Load (each axis colored strictly by its OWN load severity) */}
        <div
          className="flex flex-col justify-between gap-2 px-3.5 py-2.5"
          title={t(
            `ID 1 偏航负载 ${health.yawLoadPct}% · ID 2 俯仰负载 ${health.pitchLoadPct}%`,
            `ID 1 Yaw load ${health.yawLoadPct}% · ID 2 Pitch load ${health.pitchLoadPct}%`
          )}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="type-micro text-[var(--text-muted)]">
              {t('双轴负载', 'DUAL LOAD')}
            </span>
            <span className="num-mono text-[12px] font-semibold">
              <span
                style={{
                  color:
                    health.yawLoadLevel === 'clear' || health.yawLoadLevel === 'brand'
                      ? 'var(--text-primary)'
                      : severityTextVar(health.yawLoadLevel),
                }}
              >
                {health.yawLoadPct}%
              </span>
              <span className="mx-1 text-[var(--text-dim)]">/</span>
              <span
                style={{
                  color:
                    health.pitchLoadLevel === 'clear' || health.pitchLoadLevel === 'brand'
                      ? 'var(--text-primary)'
                      : severityTextVar(health.pitchLoadLevel),
                }}
              >
                {health.pitchLoadPct}%
              </span>
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex flex-col gap-1.5">
              {/* ID 1 Yaw — colored strictly by health.yawLoadLevel */}
              <div className="flex items-center gap-1.5">
                <span className="num-mono w-3 shrink-0 text-[10px] text-[var(--text-dim)]">
                  1
                </span>
                <div className="relative h-[3.5px] flex-1 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
                  <div
                    className="absolute inset-0 origin-left rounded-full"
                    style={{
                      transform: `scaleX(${health.yawLoadPct / 100})`,
                      backgroundColor:
                        health.yawLoadLevel === 'clear'
                          ? 'var(--text-secondary)'
                          : severitySolidVar(health.yawLoadLevel),
                      transition: 'transform 200ms var(--ease-settle)',
                    }}
                  />
                </div>
              </div>

              {/* ID 2 Pitch — colored strictly by health.pitchLoadLevel */}
              <div className="flex items-center gap-1.5">
                <span className="num-mono w-3 shrink-0 text-[10px] text-[var(--text-dim)]">
                  2
                </span>
                <div className="relative h-[3.5px] flex-1 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
                  <div
                    className="absolute inset-0 origin-left rounded-full"
                    style={{
                      transform: `scaleX(${health.pitchLoadPct / 100})`,
                      backgroundColor:
                        health.pitchLoadLevel === 'clear'
                          ? 'var(--text-secondary)'
                          : severitySolidVar(health.pitchLoadLevel),
                      transition: 'transform 200ms var(--ease-settle)',
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="num-mono flex items-center justify-end gap-2 text-[10px] text-[var(--text-dim)]">
              <span>0–100%</span>
            </div>
          </div>
        </div>
      </div>

      {/* Localized Hardware Error Callout */}
      {localizedError && (
        <div
          role="alert"
          className="flex items-center gap-2 border-t border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] px-3.5 py-2 text-[12px] font-medium text-[var(--sem-danger-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{localizedError}</span>
        </div>
      )}
    </div>
  );
}
