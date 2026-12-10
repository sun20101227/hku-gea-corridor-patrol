import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Lock,
  Target,
  Unlock,
  X,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { ActionResult, SentinelState } from '../../types/sentinel';
import { AnimatedNumber, GlassLens, KitGlass } from '../ui';
import { GimbalCompass } from './GimbalCompass';
import {
  JOG_STEP,
  SERVO_CENTER,
  formatSerialPort,
  formatSerialPortCompact,
  formatSignedDeg,
  getSerialStatus,
  getSpotStateVisual,
} from './gimbalMath';

const formatIntTick = (v: number): string => String(Math.round(v));

function isActionRejected(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'ok' in result &&
    (result as { ok: unknown }).ok === false
  );
}

export interface GimbalAimSidebarProps {
  data: SentinelState;
  onMoveGimbal: (yaw?: number, pitch?: number) => void;
  onJogGimbal: (dyaw: number, dpitch: number) => void;
  onGotoPreset: (spotId: string) => void;
  onSavePose?: (id: string) => Promise<ActionResult | void> | ActionResult | void;
  onSetTorque?: (enabled: boolean) => Promise<unknown> | void;
  onOpenCalibration: () => void;
  onClose: () => void;
}

function GimbalAimSidebarInner({
  data,
  onMoveGimbal,
  onJogGimbal,
  onGotoPreset,
  onSavePose,
  onSetTorque,
  onOpenCalibration,
  onClose,
}: GimbalAimSidebarProps) {
  const { locale, t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [torqueBusy, setTorqueBusy] = useState(false);
  const [poseSaved, setPoseSaved] = useState(false);
  const torqueBusyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const { gimbal, presets } = data;
  const serial = getSerialStatus(gimbal, t);
  const fullPortPath = formatSerialPort(gimbal.port, gimbal.simulated, locale);
  const compactPortLabel = formatSerialPortCompact(gimbal.port, gimbal.simulated, locale);
  const portIsAscii = /^[ -~·…]+$/.test(compactPortLabel);
  const motionBlocked = !gimbal.torque_enabled;
  const activeSpotId = data.active_spot_id || presets[0]?.id || '';

  const promptAuth = useCallback(
    () =>
      openSignIn(
        t('请登录管理员账号以操控双轴云台', 'Sign in as admin to operate the gimbal')
      ),
    [openSignIn, t]
  );

  const guardMove = (fn: () => void) => {
    if (motionBlocked) return;
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    fn();
  };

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

  const handleGotoSpot = (spotId: string) => {
    if (motionBlocked) return;
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以切换巡查点位', 'Sign in as admin to switch corridor spots')
      );
      return;
    }
    onGotoPreset(spotId);
  };

  const handleSaveActivePose = async () => {
    if (!onSavePose || !activeSpotId) return;
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以保存云台点位', 'Sign in as admin to save gimbal pose')
      );
      return;
    }
    const res = await onSavePose(activeSpotId);
    if (isActionRejected(res)) return;
    setPoseSaved(true);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      setPoseSaved(false);
    }, 1600);
  };

  const jogKeyClass =
    'apple-press squircle-control flex h-8 flex-1 cursor-pointer items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40';

  const glassCircleBtnClass =
    'relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]';

  return (
    <section
      aria-label={t('云台同屏瞄准工作室', 'Live Gimbal Aim Studio')}
      className="glass-panel squircle-panel flex max-h-[calc(100svh-84px)] flex-col overflow-hidden"
    >
      {/* Compact Header (44px): Compass + Status Dot + Safe >=150px Title | Torque + Liquid Glass Orbs */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5">
        <div
          className="flex min-w-0 flex-1 items-center gap-2"
          title={`${serial.label} · ${fullPortPath}`}
        >
          <span className="relative inline-flex shrink-0 items-center">
            <Compass
              className="h-4 w-4 text-[var(--sem-brand-text)]"
              strokeWidth={2}
            />
            <span
              className="absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-[var(--surface-card)]"
              style={{ backgroundColor: serial.solid }}
            />
          </span>
          <h2 className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('云台同屏瞄准', 'Live Gimbal Aim')}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Compact iOS Torque Toggle */}
          <button
            type="button"
            role="switch"
            aria-checked={gimbal.torque_enabled}
            aria-busy={torqueBusy}
            disabled={!onSetTorque || torqueBusy}
            onClick={() => void handleToggleTorque()}
            title={
              gimbal.torque_enabled
                ? t('扭矩已锁定，点击进入自由释放', 'Torque ON — click for Freewheel')
                : t('自由释放模式，点击恢复扭矩锁定', 'Freewheel — click to engage Torque')
            }
            className="apple-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)]/80 px-2 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              color: gimbal.torque_enabled
                ? 'var(--text-primary)'
                : 'var(--sem-warn-text)',
            }}
          >
            {isWriteLocked && (
              <Lock className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
            )}
            <span>
              {gimbal.torque_enabled
                ? t('扭矩', 'Torque')
                : t('释放', 'Free')}
            </span>
            <span
              className="relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full p-[2px]"
              style={{
                backgroundColor: gimbal.torque_enabled
                  ? 'var(--sem-clear-solid)'
                  : 'var(--bg-segmented)',
                transition: 'background-color 180ms var(--ease-settle)',
              }}
            >
              <span
                className="h-[12px] w-[12px] rounded-full bg-white"
                style={{
                  transform: gimbal.torque_enabled
                    ? 'translate3d(12px, 0, 0)'
                    : 'translate3d(0, 0, 0)',
                  transition: 'transform 220ms var(--ease-settle)',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.24)',
                }}
              />
            </span>
          </button>

          {/* Floating Liquid Glass Orb: Save Current Pose to Active Spot */}
          {onSavePose && activeSpotId && (
            <button
              type="button"
              data-glass="regular"
              data-glass-host=""
              onClick={() => void handleSaveActivePose()}
              title={t(
                `保存当前位姿到点位 ${activeSpotId}`,
                `Save current pose to spot ${activeSpotId}`
              )}
              aria-label={t(
                `保存当前位姿到点位 ${activeSpotId}`,
                `Save current pose to spot ${activeSpotId}`
              )}
              className={glassCircleBtnClass}
              style={{
                color: poseSaved ? 'var(--sem-clear-text)' : undefined,
              }}
            >
              <KitGlass kind="control" />
              <span className="relative z-10 inline-flex items-center justify-center">
                {poseSaved ? (
                  <Check className="check-stroke-draw h-3.5 w-3.5" strokeWidth={2.4} />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.9} />
                )}
              </span>
            </button>
          )}

          {/* Floating Liquid Glass Orb: Calibrate Midpoint */}
          <button
            type="button"
            data-glass="regular"
            data-glass-host=""
            onClick={onOpenCalibration}
            title={t('校准中位 (EEPROM 2048)', 'Calibrate Midpoint (EEPROM 2048)')}
            aria-label={t('校准中位', 'Calibrate Midpoint')}
            className={`${glassCircleBtnClass} hover:text-[var(--sem-brand-text)]`}
          >
            <KitGlass kind="control" />
            <span className="relative z-10 inline-flex items-center justify-center">
              <Target className="h-3.5 w-3.5" strokeWidth={2} />
            </span>
          </button>

          {/* Floating Liquid Glass Orb: Close back to Cleanup Order */}
          <button
            type="button"
            data-glass="regular"
            data-glass-host=""
            onClick={onClose}
            title={t('返回清理表 (Esc)', 'Done (Esc)')}
            aria-label={t('返回清理表', 'Back to Cleanup Order')}
            className={`${glassCircleBtnClass} text-[var(--text-primary)]`}
          >
            <KitGlass kind="control" />
            <span className="relative z-10 inline-flex items-center justify-center">
              <X className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
            </span>
          </button>
        </div>
      </div>

      {/* Single Calm Amber Freewheel Banner (only when torque is OFF) */}
      {motionBlocked && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-3.5 py-1.5 text-[11px] font-medium text-[var(--sem-warn-text)]"
        >
          <Unlock className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            {t(
              '自由释放模式 — 开启右上角扭矩后可拖动瞄准或切换点位',
              'Freewheel active — engage Torque above to aim or jump spots'
            )}
          </span>
        </div>
      )}

      {/* Centerpiece: Zero-Deviation Polar GimbalCompass + Vertical Pitch Bar + Horizontal Yaw Bar */}
      <div className="apple-scroll-clean flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-3 py-2.5">
        <GimbalCompass
          yaw={gimbal.yaw}
          pitch={gimbal.pitch}
          yawDeg={gimbal.yaw_deg}
          pitchDeg={gimbal.pitch_deg}
          moving={gimbal.moving}
          torqueEnabled={gimbal.torque_enabled}
          autoPatrolActive={data.patrol_running}
          presets={presets}
          activeSpotId={data.active_spot_id}
          onMoveGimbal={onMoveGimbal}
        />
      </div>

      {/* Quick Spot Presets Strip: Real WebGL2 <GlassLens> Pill Track (1..5 dynamic spots, Freewheel-locked) */}
      {presets.length > 0 && (
        <div className="shrink-0 border-t border-[var(--border-subtle)] px-3.5 py-2">
          <div
            role="radiogroup"
            aria-label={t('快速切换点位', 'Quick spot presets')}
            data-glass-host=""
            className="apple-segmented relative isolate flex w-full items-center select-none"
          >
            <GlassLens
              value={data.active_spot_id}
              disabled={motionBlocked}
              dispersion={0}
            />
            {presets.map((preset) => {
              const isActive = preset.id === data.active_spot_id;
              const visual = getSpotStateVisual(
                preset.last_state,
                t,
                isActive ? data.v3_state : undefined
              );
              const name = spotLabel(preset.name);
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  disabled={motionBlocked}
                  onClick={() => handleGotoSpot(preset.id)}
                  title={
                    motionBlocked
                      ? t('自由释放中，请先开启扭矩', 'Freewheel active — engage Torque first')
                      : `${preset.id} ${name}`
                  }
                  className={[
                    'relative z-10 flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-full px-1.5 text-[11.5px] font-medium transition-[color,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45',
                    isActive
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)]',
                  ].join(' ')}
                >
                  {isActive && (
                    <span
                      aria-hidden="true"
                      data-glass-highlight=""
                      className="apple-segmented-thumb pointer-events-none absolute inset-0 rounded-full bg-[var(--lg-thumb-solid)]"
                    />
                  )}
                  <span className="relative z-20 flex min-w-0 items-center justify-center gap-1">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: visual.dotColor }}
                    />
                    <span
                      className="num-mono shrink-0 font-semibold"
                      style={{
                        color: isActive ? 'var(--sem-brand-text)' : 'inherit',
                      }}
                    >
                      {preset.id}
                    </span>
                    {presets.length <= 3 && (
                      <span className="truncate">{name}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Compact Telemetry + Inline 5-Key Siri-Remote Precision Jog Bar (360px wrap-safe) */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-card)]/45 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-[11px]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <div className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="num-mono text-[10.5px] font-semibold text-[var(--text-muted)]">
                ID 1
              </span>
              <span className="text-[var(--text-secondary)]">
                {t('偏航', 'Yaw')}
              </span>
              <AnimatedNumber
                variant="mono"
                value={Math.round(gimbal.yaw)}
                format={formatIntTick}
                durationMs={180}
                className="text-[12px] font-semibold text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-dim)]" aria-hidden="true">
                ·
              </span>
              <AnimatedNumber
                variant="mono"
                value={gimbal.yaw_deg}
                format={formatSignedDeg}
                durationMs={180}
                className="text-[11px] font-semibold text-[var(--sem-brand-text)]"
              />
            </div>

            <div className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="num-mono text-[10.5px] font-semibold text-[var(--text-muted)]">
                ID 2
              </span>
              <span className="text-[var(--text-secondary)]">
                {t('俯仰', 'Pitch')}
              </span>
              <AnimatedNumber
                variant="mono"
                value={Math.round(gimbal.pitch)}
                format={formatIntTick}
                durationMs={180}
                className="text-[12px] font-semibold text-[var(--text-primary)]"
              />
              <span className="text-[var(--text-dim)]" aria-hidden="true">
                ·
              </span>
              <AnimatedNumber
                variant="mono"
                value={gimbal.pitch_deg}
                format={formatSignedDeg}
                durationMs={180}
                className="text-[11px] font-semibold text-[var(--sem-brand-text)]"
              />
            </div>
          </div>

          <span
            className={`shrink-0 text-[10.5px] text-[var(--text-muted)] ${portIsAscii ? 'num-mono' : ''}`}
            title={`${serial.label} · ${fullPortPath}`}
          >
            {compactPortLabel}
          </span>
        </div>

        {/* Inline 5-Key Siri-Remote Precision Jog Bar */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={motionBlocked}
            onClick={() => guardMove(() => onJogGimbal(-JOG_STEP, 0))}
            title={t(`向左偏航（-${JOG_STEP} 刻）`, `Pan Left (-${JOG_STEP} ticks)`)}
            aria-label={t(`向左微调 ${JOG_STEP} 刻`, `Pan left ${JOG_STEP} ticks`)}
            className={jogKeyClass}
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={2.2} />
          </button>

          <button
            type="button"
            disabled={motionBlocked}
            onClick={() => guardMove(() => onJogGimbal(0, JOG_STEP))}
            title={t(`向上俯仰（+${JOG_STEP} 刻）`, `Tilt Up (+${JOG_STEP} ticks)`)}
            aria-label={t(`向上微调 ${JOG_STEP} 刻`, `Tilt up ${JOG_STEP} ticks`)}
            className={jogKeyClass}
          >
            <ChevronUp className="h-4 w-4" strokeWidth={2.2} />
          </button>

          <button
            type="button"
            disabled={motionBlocked}
            onClick={() => guardMove(() => onMoveGimbal(SERVO_CENTER, SERVO_CENTER))}
            title={t('双轴回中至 2048', 'Center both axes to 2048')}
            aria-label={t('云台回中至 2048', 'Center gimbal to 2048')}
            className="apple-press squircle-control num-mono flex h-8 flex-[1.25] cursor-pointer items-center justify-center bg-[var(--action-primary-bg)] text-[11px] font-semibold text-[var(--action-primary-fg)] hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            2048
          </button>

          <button
            type="button"
            disabled={motionBlocked}
            onClick={() => guardMove(() => onJogGimbal(0, -JOG_STEP))}
            title={t(`向下俯仰（-${JOG_STEP} 刻）`, `Tilt Down (-${JOG_STEP} ticks)`)}
            aria-label={t(`向下微调 ${JOG_STEP} 刻`, `Tilt down ${JOG_STEP} ticks`)}
            className={jogKeyClass}
          >
            <ChevronDown className="h-4 w-4" strokeWidth={2.2} />
          </button>

          <button
            type="button"
            disabled={motionBlocked}
            onClick={() => guardMove(() => onJogGimbal(JOG_STEP, 0))}
            title={t(`向右偏航（+${JOG_STEP} 刻）`, `Pan Right (+${JOG_STEP} ticks)`)}
            aria-label={t(`向右微调 ${JOG_STEP} 刻`, `Pan right ${JOG_STEP} ticks`)}
            className={jogKeyClass}
          >
            <ChevronRight className="h-4 w-4" strokeWidth={2.2} />
          </button>

          <span className="num-mono shrink-0 pl-1 text-[10.5px] font-medium text-[var(--text-muted)]">
            ±{JOG_STEP}
          </span>
        </div>
        <div className="pt-1.5 text-center text-[10.5px] text-[var(--text-muted)]">
          {t('键盘：W A S D 或 ↑ ← ↓ → 转动云台，按住 Shift 大步（×3）', 'Keyboard: W A S D or arrow keys steer, hold Shift for 3× steps')}
        </div>
      </div>
    </section>
  );
}

export const GimbalAimSidebar = React.memo(GimbalAimSidebarInner);
export default GimbalAimSidebar;
