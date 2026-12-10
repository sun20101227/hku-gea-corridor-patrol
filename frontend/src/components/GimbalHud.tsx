import React, { useMemo, useState } from 'react';
import { Crosshair, Move, Route } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLocale } from '../i18n';
import type {
  ActionResult,
  PidConfig,
  RecognitionConfigPatch,
  SentinelState,
  SystemMode,
  ThresholdConfig,
} from '../types/sentinel';
import { Collapsible, SegmentedControl, type SegmentedOption } from './ui';
import { ServoAxisCard, ServoJogPad } from './gimbal/ControlPrimitives';
import { PidEngineeringDrawer } from './gimbal/EngineeringDrawer';
import { GimbalCompass } from './gimbal/GimbalCompass';
import {
  GimbalCollapsedHeader,
  ServoHealthStrip,
} from './gimbal/ServoHealthStrip';
import { SpotPatrolDeck } from './gimbal/SpotPatrolDeck';
import { getSerialStatus } from './gimbal/gimbalMath';

export interface GimbalHudProps {
  data: SentinelState;
  onSetMode: (m: SystemMode) => Promise<ActionResult | void> | void;
  onTogglePatrol: (r: boolean) => Promise<ActionResult | void> | void;
  onGotoPreset: (id: string) => Promise<ActionResult | void> | void;
  onSavePose: (id: string) => Promise<ActionResult | void> | void;
  onMoveGimbal: (yaw?: number, pitch?: number) => Promise<ActionResult | void> | void;
  onJogGimbal: (dy: number, dp: number) => Promise<ActionResult | void> | void;
  onCenterGimbal: () => Promise<ActionResult | void> | void;
  onOpenCalibration: () => void;
  onUpdatePid: (p: Partial<PidConfig>) => Promise<ActionResult | void> | void;
  onUpdateThresholds: (
    t: Partial<ThresholdConfig>
  ) => Promise<ActionResult | void> | void;
  onSetTorque?: (enabled: boolean) => Promise<ActionResult | void> | void;
  onUpdateRecognitionConfig?: (
    patch: RecognitionConfigPatch
  ) => Promise<ActionResult | void> | void;
}

function GimbalHudInner({
  data,
  onSetMode,
  onTogglePatrol,
  onGotoPreset,
  onSavePose,
  onMoveGimbal,
  onJogGimbal,
  onCenterGimbal,
  onOpenCalibration,
  onUpdatePid,
  onUpdateThresholds,
  onSetTorque,
  onUpdateRecognitionConfig,
}: GimbalHudProps) {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [gimbalOpen, setGimbalOpen] = useState(false);
  const [pidDrawerOpen, setPidDrawerOpen] = useState(false);

  const { gimbal, pid, presets } = data;
  const serial = getSerialStatus(gimbal, t);

  const modeOptions: ReadonlyArray<SegmentedOption<SystemMode>> = useMemo(
    () => [
      {
        value: 'patrol',
        label: t('多点巡查', 'Multi-Spot Patrol'),
        icon: <Route className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'track',
        label: t('工作坊 PID 追踪', 'Workshop PID Track'),
        icon: <Crosshair className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'manual',
        label: t('手动瞄准', 'Manual Aim'),
        icon: <Move className="h-3.5 w-3.5" strokeWidth={2} />,
      },
    ],
    [t]
  );

  const handleModeChange = (mode: SystemMode) => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以切换云台模式', 'Sign in as admin to switch gimbal mode')
      );
      return;
    }
    void onSetMode(mode);
  };

  const handleLockedControl = () => {
    openSignIn(
      t('请登录管理员账号以操控双轴云台', 'Sign in as admin to operate the gimbal')
    );
  };

  return (
    <section
      aria-label={t('多点位巡查与双轴云台控制台', 'Spot Patrol & Dual-Axis Gimbal Deck')}
      className="glass-panel flex flex-col gap-3.5 rounded-[var(--radius-lg)] p-4 sm:p-5"
    >
      {/* Primary Deck: Spot Recognition, A/B/C Checkpoints & Direct Vision Thresholds */}
      <SpotPatrolDeck
        data={data}
        showSavePose={gimbalOpen}
        onTogglePatrol={onTogglePatrol}
        onGotoPreset={onGotoPreset}
        onSavePose={onSavePose}
        onUpdateThresholds={onUpdateThresholds}
        onUpdateRecognitionConfig={onUpdateRecognitionConfig}
      />

      {/* Collapsible Official HKU GEA 2× STS3215 + ESP32 Pan-Tilt Deck */}
      <div className="border-t border-[var(--border-subtle)] pt-3">
        <GimbalCollapsedHeader
          gimbal={gimbal}
          open={gimbalOpen}
          onToggle={() => setGimbalOpen((prev) => !prev)}
        />

        <Collapsible open={gimbalOpen} innerClassName="pt-3.5">
          <div className="flex flex-col gap-3.5">
            {/* Mode Bar & Active Motion Badge */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold"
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

                {gimbal.moving && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-2.5 py-0.5 font-semibold text-[var(--sem-brand-text)]">
                    <span className="animate-sentinel-pulse h-1.5 w-1.5 rounded-full bg-[var(--sem-brand-solid)]" />
                    <span>{t('转向中', 'Moving')}</span>
                  </span>
                )}
              </div>

              <SegmentedControl
                value={data.mode}
                options={modeOptions}
                onChange={handleModeChange}
                ariaLabel={t('云台运行模式', 'Gimbal operating mode')}
                size="sm"
                role="radiogroup"
              />
            </div>

            {/* ESP32 & STS3215 Health Gauges + Torque Switch + Calibrate */}
            <ServoHealthStrip
              gimbal={gimbal}
              onSetTorque={onSetTorque}
              onOpenCalibration={onOpenCalibration}
            />

            {/* Precision 2-Axis Compass Dial + Servo Axis Cards + Tactile Jog Pad */}
            <div className="grid grid-cols-1 items-center gap-4 py-1 md:grid-cols-12">
              <div className="flex justify-center md:col-span-6 lg:col-span-7">
                <GimbalCompass
                  yaw={gimbal.yaw}
                  pitch={gimbal.pitch}
                  yawDeg={gimbal.yaw_deg}
                  pitchDeg={gimbal.pitch_deg}
                  moving={gimbal.moving}
                  torqueEnabled={gimbal.torque_enabled}
                  presets={presets}
                  activeSpotId={data.active_spot_id}
                  onMoveGimbal={(y, p) => void onMoveGimbal(y, p)}
                />
              </div>

              <div className="flex flex-col gap-3 md:col-span-6 lg:col-span-5">
                <div className="grid grid-cols-2 gap-2.5">
                  <ServoAxisCard
                    title={t('舵机 1 · 偏航', 'Servo 1 · Yaw')}
                    servoId={1}
                    tick={gimbal.yaw}
                    deg={gimbal.yaw_deg}
                    torqueEnabled={gimbal.torque_enabled}
                  />
                  <ServoAxisCard
                    title={t('舵机 2 · 俯仰', 'Servo 2 · Pitch')}
                    servoId={2}
                    tick={gimbal.pitch}
                    deg={gimbal.pitch_deg}
                    torqueEnabled={gimbal.torque_enabled}
                  />
                </div>

                <ServoJogPad
                  onJog={(dy, dp) => void onJogGimbal(dy, dp)}
                  onCenter={() => void onCenterGimbal()}
                  onOpenCalibration={onOpenCalibration}
                  torqueEnabled={gimbal.torque_enabled}
                  locked={isWriteLocked}
                  onLockedAttempt={handleLockedControl}
                />
              </div>
            </div>

            {/* Pure PID Tracking Gains Drawer */}
            <PidEngineeringDrawer
              open={pidDrawerOpen}
              onToggle={() => setPidDrawerOpen((prev) => !prev)}
              pid={pid}
              onUpdatePid={(patch) => void onUpdatePid(patch)}
            />
          </div>
        </Collapsible>
      </div>
    </section>
  );
}

export const GimbalHud = React.memo(GimbalHudInner);
export default GimbalHud;
