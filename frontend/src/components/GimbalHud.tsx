import React, { useCallback, useMemo, useState } from 'react';
import { Crosshair, Move, Route, Unlock } from 'lucide-react';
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
import { PITCH_MAX, PITCH_MIN } from './gimbal/gimbalMath';
import {
  GimbalCollapsedHeader,
  ServoHealthStrip,
} from './gimbal/ServoHealthStrip';
import { SpotPatrolDeck } from './gimbal/SpotPatrolDeck';

export interface GimbalHudProps {
  data: SentinelState;
  onSetMode: (m: SystemMode) => Promise<ActionResult | void> | void;
  onTogglePatrol: (r: boolean) => Promise<ActionResult | void> | void;
  onGotoPreset: (id: string) => Promise<ActionResult | void> | void;
  onSavePose: (id: string) => Promise<ActionResult | void> | void;
  onAddSpot?: (name: string, locationCoeff: number) => Promise<ActionResult | void> | void;
  onDeleteSpot?: (id: string) => Promise<ActionResult | void> | void;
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
  gimbalAimOpen?: boolean;
  onToggleSideAim?: () => void;
}

function GimbalHudInner({
  data,
  onSetMode,
  onTogglePatrol,
  onGotoPreset,
  onSavePose,
  onAddSpot,
  onDeleteSpot,
  onMoveGimbal,
  onJogGimbal,
  onCenterGimbal,
  onOpenCalibration,
  onUpdatePid,
  onUpdateThresholds,
  onSetTorque,
  onUpdateRecognitionConfig,
  gimbalAimOpen = false,
  onToggleSideAim,
}: GimbalHudProps) {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [gimbalOpen, setGimbalOpen] = useState(false);
  const [pidDrawerOpen, setPidDrawerOpen] = useState(false);

  const { gimbal, pid, presets } = data;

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

  const handleLockedControl = useCallback(() => {
    openSignIn(
      t('请登录管理员账号以操控双轴云台', 'Sign in as admin to operate the gimbal')
    );
  }, [openSignIn, t]);

  const handleCompassMove = useCallback(
    (y?: number, p?: number) => {
      void onMoveGimbal(y, p);
    },
    [onMoveGimbal]
  );

  return (
    <section
      aria-label={t('多点位巡查与双轴云台控制台', 'Spot Patrol & Dual-Axis Gimbal Deck')}
      className="glass-panel squircle-panel flex flex-col gap-3.5 p-4 sm:p-5"
    >
      {/* Primary Deck: Spot Patrol, A/B/C Checkpoints, Policy & Vision Thresholds */}
      <SpotPatrolDeck
        data={data}
        showSavePose={gimbalOpen}
        onTogglePatrol={onTogglePatrol}
        onGotoPreset={onGotoPreset}
        onSavePose={onSavePose}
        onAddSpot={onAddSpot}
        onDeleteSpot={onDeleteSpot}
        onUpdateThresholds={onUpdateThresholds}
        onUpdateRecognitionConfig={onUpdateRecognitionConfig}
      />

      {/* Collapsible Official HKU GEA 2× STS3215 + ESP32 Pan-Tilt Deck */}
      <div className="border-t border-[var(--border-subtle)] pt-3">
        <GimbalCollapsedHeader
          gimbal={gimbal}
          open={gimbalOpen}
          onToggle={() => setGimbalOpen((prev) => !prev)}
          gimbalAimOpen={gimbalAimOpen}
          onToggleSideAim={onToggleSideAim}
        />

        <Collapsible open={gimbalOpen} innerClassName="pt-3.5">
          <div className="flex flex-col gap-3.5">
            {/* Mode Bar (no duplicate serial pill — lives once in GimbalCollapsedHeader above) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <span className="type-micro text-[var(--text-muted)]">
                  {t('运行模式', 'OPERATING MODE')}
                </span>
                {gimbal.moving && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--sem-brand-text)]">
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

            {/* Consolidated Single Calm Amber Freewheel Notice (replaces 4× duplicate banners) */}
            {!gimbal.torque_enabled && (
              <div
                role="status"
                className="squircle-control flex items-center gap-2 border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-3 py-2 text-[11.5px] font-medium text-[var(--sem-warn-text)]"
              >
                <Unlock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {t(
                    '自由释放模式已开启 — 可直接手调云台，重新开启扭矩后恢复电动点动与自动巡查。',
                    'Freewheel active — move gimbal freely by hand; re-engage torque to resume motorized control & patrol.'
                  )}
                </span>
              </div>
            )}

            {/* ESP32 & STS3215 Flat Hairline Health Meters + Torque Switch + Single Calibrate */}
            <ServoHealthStrip
              gimbal={gimbal}
              onSetTorque={onSetTorque}
              onOpenCalibration={onOpenCalibration}
            />

            {/* Container-Query Responsive Layout: side-by-side ONLY >= 640px (0 overflow at 720p/1024/1280×800) */}
            <div className="[container-type:inline-size] py-1">
              <div className="grid grid-cols-1 items-center gap-4 @[640px]:grid-cols-[auto_minmax(280px,1fr)]">
                <div className="flex justify-center">
                  {gimbalOpen && (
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
                      onMoveGimbal={handleCompassMove}
                    />
                  )}
                </div>

                <div className="flex min-w-0 flex-col gap-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <ServoAxisCard
                      title={t('偏航', 'Yaw')}
                      servoId={1}
                      tick={gimbal.yaw}
                      deg={gimbal.yaw_deg}
                      torqueEnabled={gimbal.torque_enabled}
                    />
                    <ServoAxisCard
                      title={t('俯仰', 'Pitch')}
                      servoId={2}
                      tick={gimbal.pitch}
                      deg={gimbal.pitch_deg}
                      torqueEnabled={gimbal.torque_enabled}
                      minLimit={PITCH_MIN}
                      maxLimit={PITCH_MAX}
                    />
                  </div>

                  <ServoJogPad
                    onJog={(dy, dp) => void onJogGimbal(dy, dp)}
                    onCenter={() => void onCenterGimbal()}
                    torqueEnabled={gimbal.torque_enabled}
                    locked={isWriteLocked}
                    onLockedAttempt={handleLockedControl}
                  />
                </div>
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
