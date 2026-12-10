import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Compass,
  Cpu,
  Gauge,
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
import {
  evaluateServoHealth,
  formatSerialPort,
  getSerialStatus,
  severitySolidVar,
  severityTextVar,
} from './gimbalMath';

/* ============================================================================
   Collapsed / Expandable Gimbal Section Header
   Surfaces serial status, Freewheel, voltage/thermal warnings & localized last_error
   directly on the collapsed bar (identical status semantics to expanded panel).
   ============================================================================ */
export interface GimbalCollapsedHeaderProps {
  gimbal: GimbalTelemetry;
  open: boolean;
  onToggle: () => void;
}

export function GimbalCollapsedHeader({
  gimbal,
  open,
  onToggle,
}: GimbalCollapsedHeaderProps) {
  const { locale, t } = useLocale();
  const serial = getSerialStatus(gimbal, t);
  const health = evaluateServoHealth(gimbal);
  const localizedError = gimbal.last_error
    ? localizeBackendError(gimbal.last_error, locale)
    : null;

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="motion-press flex min-h-[44px] w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-left hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
      style={{
        backgroundColor:
          !open && health.hasWarning
            ? 'var(--sem-warn-tint)'
            : 'var(--surface-sunken)',
        borderColor:
          !open && health.hasWarning
            ? 'var(--sem-warn-border)'
            : 'var(--border-subtle)',
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Compass
          className="h-4 w-4 shrink-0"
          style={{ color: 'var(--sem-brand-solid)' }}
          strokeWidth={2}
        />
        <span className="text-[13px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
          {t('STS3215 双轴云台', 'STS3215 Dual-Axis Gimbal')}
        </span>

        {/* Unified serial status pill — identical to expanded panel */}
        <span
          className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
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

        {/* Surface Freewheel warning directly when collapsed */}
        {!gimbal.torque_enabled && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--sem-warn-text)]">
            <Unlock className="h-3 w-3 shrink-0" />
            <span>{t('自由释放', 'Freewheel')}</span>
          </span>
        )}

        {/* Surface voltage or thermal fault directly when collapsed */}
        {health.voltageLevel !== 'clear' && (
          <span
            className="telemetry-num inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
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
            <span>{health.minVoltageV.toFixed(1)} V</span>
          </span>
        )}

        {health.tempLevel !== 'clear' && (
          <span
            className="telemetry-num inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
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
            <span>{health.maxTempC} °C</span>
          </span>
        )}

        {/* Surface localized last_error directly when collapsed */}
        {localizedError && (
          <span
            className="inline-flex max-w-[260px] items-center gap-1 truncate rounded-full border border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--sem-danger-text)]"
            title={localizedError}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span className="truncate">{localizedError}</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        {!open && (
          <span className="telemetry-num hidden text-[11px] text-[var(--text-secondary)] sm:inline">
            {t('偏航', 'Yaw')} {Math.round(gimbal.yaw)} · {t('俯仰', 'Pitch')}{' '}
            {Math.round(gimbal.pitch)} · {health.minVoltageV.toFixed(1)} V
          </span>
        )}
        <span className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] shadow-[var(--elev-1)]">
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
  );
}

/* ============================================================================
   ESP32 & STS3215 Hardware Health Strip (Micro-Bar Gauges + Torque + Calibrate)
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
  const portLabel = formatSerialPort(gimbal.port, gimbal.simulated, locale);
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

  // Thermal gauge threshold marker positions across 20..80 °C
  const warnTempPct = ((55 - 20) / 60) * 100;
  const dangerTempPct = ((65 - 20) / 60) * 100;

  return (
    <div
      aria-label={t('ESP32 与 STS3215 硬件健康遥测', 'ESP32 & STS3215 Hardware Health')}
      className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3"
    >
      {/* Top Row: Bus IDs + Port + Host | Prominent Torque Switch + Calibrate */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className="telemetry-num inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 font-semibold text-[var(--text-primary)] shadow-[var(--elev-1)]"
            title={t(
              `ESP32 串行总线已识别舵机 ID：${health.detectedIds.length ? health.detectedIds.join(' ') : '无'}`,
              `ESP32 Bus Scan — Detected IDs: ${health.detectedIds.length ? health.detectedIds.join(' ') : 'none'}`
            )}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: severitySolidVar(health.busLevel) }}
            />
            <span>
              {t('总线 ID', 'Bus IDs')}:{' '}
              {health.detectedIds.length > 0 ? health.detectedIds.join(' ') : '—'}
            </span>
          </span>

          <span className="telemetry-num inline-flex h-7 items-center gap-1 rounded-full bg-[var(--surface-control)] px-2.5 font-medium text-[var(--text-secondary)]">
            <Cpu className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <span>{portLabel}</span>
          </span>

          <span
            className="hidden h-7 max-w-[190px] items-center truncate rounded-full bg-[var(--surface-control)] px-2.5 font-medium text-[var(--text-secondary)] xl:inline-flex"
            title={hostLabel}
          >
            {hostLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Prominent Torque ON / Freewheel Switch */}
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
            className="motion-press inline-flex h-9 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border px-3 text-[12px] font-semibold shadow-[var(--elev-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              backgroundColor: gimbal.torque_enabled
                ? 'var(--surface-card)'
                : 'var(--sem-warn-tint)',
              borderColor: gimbal.torque_enabled
                ? 'var(--border-subtle)'
                : 'var(--sem-warn-border)',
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
              className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[2px]"
              style={{
                backgroundColor: gimbal.torque_enabled
                  ? 'var(--sem-clear-solid)'
                  : 'var(--bg-segmented)',
                transition: 'background-color 180ms var(--ease-settle)',
              }}
            >
              <span
                className="h-[14px] w-[14px] rounded-full bg-white"
                style={{
                  transform: gimbal.torque_enabled
                    ? 'translate3d(14px, 0, 0)'
                    : 'translate3d(0, 0, 0)',
                  transition: 'transform 220ms var(--spring-snappy)',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.25)',
                }}
              />
            </span>
          </button>

          {/* Calibrate Midpoint button (cleanly located in hardware deck, moved from TopBar) */}
          <button
            type="button"
            onClick={onOpenCalibration}
            className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-3 text-[12px] font-semibold text-[var(--sem-brand-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
          >
            <Compass className="h-3.5 w-3.5 shrink-0" />
            <span>{t('校准中位', 'Calibrate')}</span>
          </button>
        </div>
      </div>

      {/* Bottom Row: 3 Micro-Bar Gauges (Min Bus V, Max Temp with 55/65 °C markers, Dual Load %) */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {/* Gauge 1: Min Bus Voltage */}
        <div
          className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
          title={t(
            `舵机 1：${health.yawV.toFixed(1)} V · 舵机 2：${health.pitchV.toFixed(1)} V`,
            `Servo 1: ${health.yawV.toFixed(1)} V · Servo 2: ${health.pitchV.toFixed(1)} V`
          )}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
              <Zap
                className="h-3 w-3 shrink-0"
                style={{ color: severitySolidVar(health.voltageLevel) }}
              />
              <span>{t('最低母线电压', 'Min Bus V')}</span>
            </span>
            <span
              className="telemetry-num font-semibold"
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
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
            <div
              className="absolute inset-0 origin-left rounded-full"
              style={{
                transform: `scaleX(${health.voltageRatio})`,
                backgroundColor: severitySolidVar(health.voltageLevel),
                transition: 'transform 220ms var(--ease-settle)',
              }}
            />
            {/* 9.5 V minimum healthy threshold mark */}
            <div
              className="absolute inset-y-0 w-[1.5px] bg-[var(--text-primary)] opacity-30"
              style={{ left: `${((9.5 - 6) / 8) * 100}%` }}
              aria-hidden="true"
            />
          </div>
        </div>

        {/* Gauge 2: Max Servo Temp (with 55 °C / 65 °C markers) */}
        <div
          className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
          title={t(
            `偏航 ${health.yawTempC} °C · 俯仰 ${health.pitchTempC} °C（警告 55 °C / 过温 65 °C）`,
            `Yaw ${health.yawTempC} °C · Pitch ${health.pitchTempC} °C (Warn 55 °C / Critical 65 °C)`
          )}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
              <Thermometer
                className="h-3 w-3 shrink-0"
                style={{ color: severitySolidVar(health.tempLevel) }}
              />
              <span>{t('舵机温度', 'Max Temp')}</span>
            </span>
            <span
              className="telemetry-num font-semibold"
              style={{
                color:
                  health.tempLevel === 'clear'
                    ? 'var(--text-primary)'
                    : severityTextVar(health.tempLevel),
              }}
            >
              {health.yawTempC} / {health.pitchTempC} °C
            </span>
          </div>
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-segmented)]">
            <div
              className="absolute inset-0 origin-left rounded-full"
              style={{
                transform: `scaleX(${health.tempRatio})`,
                backgroundColor: severitySolidVar(health.tempLevel),
                transition: 'transform 220ms var(--ease-settle)',
              }}
            />
            <div
              className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-warn-solid)] opacity-75"
              style={{ left: `${warnTempPct}%` }}
              title="55 °C"
              aria-hidden="true"
            />
            <div
              className="absolute inset-y-0 w-[1.5px] bg-[var(--sem-danger-solid)] opacity-85"
              style={{ left: `${dangerTempPct}%` }}
              title="65 °C"
              aria-hidden="true"
            />
          </div>
        </div>

        {/* Gauge 3: Dual Load % */}
        <div
          className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
          title={t(
            `偏航负载 ${health.yawLoadPct}% · 俯仰负载 ${health.pitchLoadPct}%`,
            `Yaw load ${health.yawLoadPct}% · Pitch load ${health.pitchLoadPct}%`
          )}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
              <Gauge
                className="h-3 w-3 shrink-0"
                style={{ color: severitySolidVar(health.loadLevel) }}
              />
              <span>{t('双轴负载', 'Dual Load')}</span>
            </span>
            <span
              className="telemetry-num font-semibold"
              style={{
                color:
                  health.loadLevel === 'clear'
                    ? 'var(--text-primary)'
                    : severityTextVar(health.loadLevel),
              }}
            >
              {health.yawLoadPct}% / {health.pitchLoadPct}%
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="relative h-1.5 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
              <div
                className="absolute inset-0 origin-left rounded-full"
                style={{
                  transform: `scaleX(${health.yawLoadPct / 100})`,
                  backgroundColor: severitySolidVar(health.loadLevel),
                  transition: 'transform 200ms var(--ease-settle)',
                }}
              />
            </div>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-[var(--bg-segmented)]">
              <div
                className="absolute inset-0 origin-left rounded-full"
                style={{
                  transform: `scaleX(${health.pitchLoadPct / 100})`,
                  backgroundColor: severitySolidVar(health.loadLevel),
                  transition: 'transform 200ms var(--ease-settle)',
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Localized Hardware Error Callout */}
      {localizedError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] px-3 py-2 text-[12px] font-medium text-[var(--sem-danger-text)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{localizedError}</span>
        </div>
      )}
    </div>
  );
}
