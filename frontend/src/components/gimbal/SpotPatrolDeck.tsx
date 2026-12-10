import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Lock,
  Navigation,
  Pause,
  Play,
  QrCode,
  Repeat,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  formatHazardScore,
  localizeMatchMethod,
  useLocale,
} from '../../i18n';
import { buildInterleavedSchedule } from '../../lib/hazard';
import type {
  ActionResult,
  RecognitionConfigPatch,
  RecognitionMode,
  SentinelState,
  ThresholdConfig,
} from '../../types/sentinel';
import { Collapsible, SegmentedControl, type SegmentedOption } from '../ui';
import { VisionThresholdsPanel } from './EngineeringDrawer';
import {
  getDefaultArucoId,
  getDefaultLocationCoeff,
  getSpotStateVisual,
} from './gimbalMath';

export interface SpotPatrolDeckProps {
  data: SentinelState;
  showSavePose: boolean;
  onTogglePatrol: (running: boolean) => Promise<ActionResult | void> | void;
  onGotoPreset: (spotId: string) => Promise<ActionResult | void> | void;
  onSavePose: (spotId: string) => Promise<ActionResult | void> | void;
  onUpdateThresholds: (patch: Partial<ThresholdConfig>) => Promise<ActionResult | void> | void;
  onUpdateRecognitionConfig?: (
    patch: RecognitionConfigPatch
  ) => Promise<ActionResult | void> | void;
}

function isActionRejected(result: unknown): boolean {
  return (
    typeof result === 'object' &&
    result !== null &&
    'ok' in result &&
    (result as { ok: unknown }).ok === false
  );
}

export function SpotPatrolDeck({
  data,
  showSavePose,
  onTogglePatrol,
  onGotoPreset,
  onSavePose,
  onUpdateThresholds,
  onUpdateRecognitionConfig,
}: SpotPatrolDeckProps) {
  const { locale, t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [thresholdsOpen, setThresholdsOpen] = useState(false);
  const [savedSpotId, setSavedSpotId] = useState<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const { presets, gimbal, thresholds } = data;
  const calibratedCount = presets.filter((p) => p.has_reference).length;
  const recognitionMode: RecognitionMode = data.recognition_mode ?? 'auto';
  const repeatThreshold = (data.repeat_threshold ?? 2) >= 3 ? '3' : '2';
  const repeatThresholdNum = repeatThreshold === '3' ? 3 : 2;
  const patrolRound = data.patrol_round ?? 1;
  const nextSpotId = data.next_spot_id ?? '';
  const spotMatch = data.spot_match;
  const cleanupQueue = data.cleanup_queue ?? [];

  const effectiveSchedule = useMemo(() => {
    if (data.patrol_schedule && data.patrol_schedule.length > 0) {
      return data.patrol_schedule;
    }
    return buildInterleavedSchedule(presets);
  }, [data.patrol_schedule, presets]);

  // Highest active hazard score per spot for card summary badge
  const topHazardBySpot = useMemo(() => {
    const map = new Map<string, { score: number; rounds: number; sound: boolean }>();
    for (const item of cleanupQueue) {
      if (item.review_status !== 'pending' && item.review_status !== 'confirm_correct') continue;
      const existing = map.get(item.spot_id);
      if (!existing || item.hazard_score > existing.score) {
        map.set(item.spot_id, {
          score: item.hazard_score,
          rounds: item.rounds_present,
          sound: item.sound_alert,
        });
      }
    }
    return map;
  }, [cleanupQueue]);

  const activePreset = presets.find((p) => p.id === data.active_spot_id) ?? presets[0];

  const spotMatchBadge = useMemo(() => {
    if (data.v3_state === 'UNKNOWN_SPOT') {
      return {
        label: t('不认识这个地方', 'Unknown Spot'),
        solid: 'var(--sem-review-solid)',
        text: 'var(--sem-review-text)',
        tint: 'var(--sem-review-tint)',
        border: 'var(--sem-review-border)',
      };
    }
    if (data.v3_state === 'MISALIGNED') {
      return {
        label: t('对不准 · 请微调机位', 'Misaligned'),
        solid: 'var(--sem-review-solid)',
        text: 'var(--sem-review-text)',
        tint: 'var(--sem-review-tint)',
        border: 'var(--sem-review-border)',
      };
    }
    if (spotMatch) {
      if (spotMatch.method === 'aruco') {
        const arucoNum =
          activePreset?.aruco_id ??
          getDefaultArucoId(spotMatch.recognized_spot_id ?? data.active_spot_id, 0);
        return {
          label: `ArUco #${arucoNum} · ${t('已认出', 'Matched')}`,
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'orb') {
        return {
          label: t(
            `ORB ${spotMatch.match_count} 特征点`,
            `ORB ${spotMatch.match_count} kpts`
          ),
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'pose') {
        return {
          label: t('云台位置 · 已认出', 'Gimbal pose · Matched'),
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'manual') {
        return {
          label: localizeMatchMethod('manual', locale),
          solid: 'var(--sem-brand-solid)',
          text: 'var(--sem-brand-text)',
          tint: 'var(--sem-brand-tint)',
          border: 'var(--sem-brand-border)',
        };
      }
    }
    return {
      label: t('认地点就绪', 'Matcher Ready'),
      solid: 'var(--sem-brand-solid)',
      text: 'var(--sem-brand-text)',
      tint: 'var(--sem-brand-tint)',
      border: 'var(--sem-brand-border)',
    };
  }, [activePreset?.aruco_id, data.active_spot_id, data.v3_state, locale, spotMatch, t]);

  const recognitionOptions: ReadonlyArray<SegmentedOption<RecognitionMode>> = useMemo(
    () => [
      {
        value: 'auto',
        label: t('自动', 'Auto'),
        icon: <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'aruco',
        label: 'ArUco 0-1-2',
        icon: <QrCode className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'orb',
        label: t('ORB 特征', 'ORB'),
        icon: <ScanSearch className="h-3.5 w-3.5" strokeWidth={2} />,
      },
    ],
    [t]
  );

  const thresholdOptions: ReadonlyArray<SegmentedOption<'2' | '3'>> = useMemo(
    () => [
      { value: '2', label: t('演示 2 次', 'Demo 2×') },
      { value: '3', label: t('部署 3 次', 'Deploy 3×') },
    ],
    [t]
  );

  const handleRecognitionModeChange = (mode: RecognitionMode) => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以切换认地点方式', 'Sign in as admin to change spot matching mode')
      );
      return;
    }
    void onUpdateRecognitionConfig?.({ mode });
  };

  const handleRepeatThresholdChange = (val: '2' | '3') => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以修改反复堆放门槛', 'Sign in as admin to change repeat-dumping threshold')
      );
      return;
    }
    void onUpdateRecognitionConfig?.({ repeat_threshold: Number(val) });
  };

  const handleTogglePatrolClick = () => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以控制自动巡查', 'Sign in as admin to control auto-patrol')
      );
      return;
    }
    void onTogglePatrol(!data.patrol_running);
  };

  const handleGotoSpot = (spotId: string) => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以切换巡查点位', 'Sign in as admin to switch corridor spots')
      );
      return;
    }
    void onGotoPreset(spotId);
  };

  const handleSaveSpotPose = async (spotId: string) => {
    if (isWriteLocked) {
      openSignIn(
        t('请登录管理员账号以保存云台点位', 'Sign in as admin to save gimbal pose')
      );
      return;
    }
    const res = await onSavePose(spotId);
    if (isActionRejected(res)) return;
    setSavedSpotId(spotId);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      setSavedSpotId((prev) => (prev === spotId ? null : prev));
    }, 1600);
  };

  const matchTooltip = spotMatch
    ? t(
        `认地点方式：${localizeMatchMethod(spotMatch.method, locale)}，匹配数 ${spotMatch.match_count}（次高 ${spotMatch.runner_up_count}）`,
        `Match method: ${localizeMatchMethod(spotMatch.method, locale)}, matches ${spotMatch.match_count} (runner-up ${spotMatch.runner_up_count})`
      )
    : undefined;

  return (
    <div className="flex flex-col gap-3.5">
      {/* ====================================================================
          Deck Header: Spot Recognition & Repeat-Dumping Threshold Controls
         ==================================================================== */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              {t('多点位巡查与认地点', 'Spot Recognition & Patrol')}
            </h2>
            <span className="telemetry-num rounded-full bg-[var(--surface-sunken)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              {t(`第 ${patrolRound} 轮`, `Round ${patrolRound}`)}
            </span>
          </div>

          {/* Live Spot Match Status & Stability Pill (single Next-Stop lives on Spot Card + Route) */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="telemetry-num inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold"
              style={{
                backgroundColor: spotMatchBadge.tint,
                color: spotMatchBadge.text,
                borderColor: spotMatchBadge.border,
              }}
              title={matchTooltip}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: spotMatchBadge.solid }}
              />
              <span>{spotMatchBadge.label}</span>
            </span>

            {spotMatch && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-sunken)] px-2.5 py-0.5 font-medium text-[var(--text-secondary)]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${spotMatch.stable ? '' : 'animate-sentinel-pulse'}`}
                  style={{
                    backgroundColor: spotMatch.stable
                      ? 'var(--sem-clear-solid)'
                      : 'var(--sem-warn-solid)',
                  }}
                />
                <span>
                  {spotMatch.stable
                    ? t('画面静止', 'Frame Stable')
                    : t('等待稳定…', 'Settling…')}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* WAI-ARIA radiogroup SegmentedControls */}
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            value={recognitionMode}
            options={recognitionOptions}
            onChange={handleRecognitionModeChange}
            ariaLabel={t('认地点方式', 'Spot recognition mode')}
            size="sm"
            role="radiogroup"
          />

          <SegmentedControl
            value={repeatThreshold}
            options={thresholdOptions}
            onChange={handleRepeatThresholdChange}
            ariaLabel={t('反复堆放门槛', 'Repeat-dumping threshold')}
            title={t(
              '反复堆放判定门槛：演示用清了又堆 2 次，真实楼栋部署用 7 天 3 次',
              'Repeat-dumping trigger: 2 clear-and-redumps for demo, 3 in 7 days for deployment'
            )}
            size="sm"
            role="radiogroup"
          />
        </div>
      </div>

      {/* ====================================================================
          Checkpoints Header, Interleaved Route & Auto-Patrol Control
         ==================================================================== */}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {t('楼道点位', 'Corridor Spots')}
            </h3>
            <span className="telemetry-num text-[11px] text-[var(--text-muted)]">
              {calibratedCount}/{presets.length} {t('已存基准图', 'Baselines')}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {effectiveSchedule.length > 0 && (
              <div
                className="telemetry-num hidden items-center gap-1 rounded-full bg-[var(--surface-sunken)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] md:inline-flex"
                title={t(
                  '本轮巡查顺序（反复堆放点位自动排最前且一轮看两次，绝不连续重复）',
                  'Round patrol sequence (repeat-dumping spots move first with 2 interleaved visits)'
                )}
              >
                <span className="font-sans text-[var(--text-muted)]">
                  {t('本轮顺序：', 'Route: ')}
                </span>
                {effectiveSchedule.map((sid, idx) => (
                  <React.Fragment key={`${sid}-${idx}`}>
                    {idx > 0 && <span className="text-[var(--text-muted)]">→</span>}
                    <span
                      className={
                        sid === nextSpotId
                          ? 'font-bold text-[var(--sem-brand-text)]'
                          : 'font-medium text-[var(--text-primary)]'
                      }
                    >
                      {sid}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={handleTogglePatrolClick}
              aria-pressed={data.patrol_running}
              className={`motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] ${
                data.patrol_running ? '' : 'text-white'
              }`}
              style={
                data.patrol_running
                  ? {
                      backgroundColor: 'var(--sem-clear-tint)',
                      color: 'var(--sem-clear-text)',
                      border: '1px solid var(--sem-clear-border)',
                    }
                  : {
                      backgroundColor: 'var(--sem-brand-solid)',
                    }
              }
            >
              {isWriteLocked && <Lock className="h-3 w-3 shrink-0 opacity-80" />}
              {data.patrol_running ? (
                <>
                  <Pause className="h-3.5 w-3.5 fill-current" />
                  <span>{t('暂停巡查', 'Pause Patrol')}</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{t('自动巡查', 'Auto-Patrol')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* ====================================================================
            3 Semantic Checkpoint Cards (Zero Nested Interactive Elements!)
           ==================================================================== */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {presets.map((preset, idx) => {
            const isActive = preset.id === data.active_spot_id;
            const isNextSpot = Boolean(nextSpotId && nextSpotId === preset.id);
            const locCoeff =
              preset.location_coeff ?? getDefaultLocationCoeff(preset.id);
            const arucoId = preset.aruco_id ?? getDefaultArucoId(preset.id, idx);
            const redumpCount = preset.redump_count ?? 0;
            const repeatDumping = Boolean(preset.repeat_dumping);
            const visitsInSchedule = effectiveSchedule.filter(
              (id) => id === preset.id
            ).length;
            const topHazard = topHazardBySpot.get(preset.id);
            const visual = getSpotStateVisual(
              preset.last_state,
              t,
              isActive ? data.v3_state : undefined
            );
            const displaySpotName = spotLabel(preset.name);
            const justSaved = savedSpotId === preset.id;

            // Fixed 1px border + inset 1.5px ring via boxShadow -> ZERO border-width layout jump
            const selectionShadow = isActive
              ? 'inset 0 0 0 1.5px var(--sem-brand-solid), var(--elev-1)'
              : isNextSpot
                ? 'inset 0 0 0 1.5px var(--sem-warn-solid), var(--elev-1)'
                : 'none';

            return (
              <article
                key={preset.id}
                aria-label={`${preset.id} ${displaySpotName}`}
                className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-md)] border p-3.5"
                style={{
                  backgroundColor: isActive
                    ? 'var(--sem-brand-tint)'
                    : isNextSpot
                      ? 'var(--sem-warn-tint)'
                      : 'var(--surface-sunken)',
                  borderColor: isActive
                    ? 'var(--sem-brand-solid)'
                    : isNextSpot
                      ? 'var(--sem-warn-solid)'
                      : 'var(--border-subtle)',
                  boxShadow: selectionShadow,
                  transition: 'border-color 180ms var(--ease-settle), background-color 180ms var(--ease-settle)',
                }}
              >
                {/* Top Row: Spot ID + Multiplier + ArUco ID + Live State Pill */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="telemetry-num whitespace-nowrap text-[14px] font-bold text-[var(--text-primary)]">
                      {preset.id}
                    </span>
                    <span
                      className="telemetry-num rounded-full border px-1.5 py-0.5 text-[11px] font-semibold"
                      title={t(
                        `位置系数 ×${locCoeff}`,
                        `Location hazard multiplier ×${locCoeff}`
                      )}
                      style={
                        locCoeff >= 3
                          ? {
                              backgroundColor: 'var(--sem-warn-tint)',
                              color: 'var(--sem-warn-text)',
                              borderColor: 'var(--sem-warn-border)',
                            }
                          : {
                              backgroundColor: 'var(--surface-control)',
                              color: 'var(--text-secondary)',
                              borderColor: 'transparent',
                            }
                      }
                    >
                      ×{locCoeff}
                    </span>
                    {/* Marker number only matters when spots are recognised by printed ArUco markers. */}
                    {data.recognition_mode === 'aruco' && (
                      <span
                        className="telemetry-num rounded-full bg-[var(--surface-control)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                        title={t(
                          `ArUco 4×4 标记编号 #${arucoId}`,
                          `ArUco 4×4 Marker #${arucoId}`
                        )}
                      >
                        #{arucoId}
                      </span>
                    )}
                  </div>

                  <span
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      backgroundColor: visual.pillBg,
                      color: visual.pillText,
                      borderColor: visual.pillBorder,
                    }}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${visual.pulse ? 'animate-sentinel-pulse' : ''}`}
                      style={{ backgroundColor: visual.dotColor }}
                    />
                    <span>{visual.label}</span>
                  </span>
                </div>

                {/* Middle: Spot Name + Top Hazard Score + Redump Counter + Badges */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
                      title={displaySpotName}
                    >
                      {displaySpotName}
                    </span>
                    {topHazard && (
                      <span
                        className="telemetry-num shrink-0 text-[12px] font-bold"
                        style={{
                          color:
                            topHazard.score > 6
                              ? 'var(--sem-danger-text)'
                              : 'var(--sem-warn-text)',
                        }}
                      >
                        {formatHazardScore(topHazard.score)}{' '}
                        <span className="text-[11px] font-medium">
                          {t('分', 'pts')}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span
                      className="telemetry-num inline-flex items-center gap-1 font-medium"
                      style={{
                        color: repeatDumping || redumpCount > 0
                          ? 'var(--sem-warn-text)'
                          : 'var(--text-secondary)',
                      }}
                    >
                      <Repeat className="h-3 w-3 shrink-0" />
                      <span>
                        {t('清了又堆', 'Redumps')} {redumpCount}/{repeatThresholdNum}
                      </span>
                    </span>

                    <span
                      className="inline-flex items-center gap-1 font-medium"
                      style={{
                        color: preset.has_reference
                          ? 'var(--sem-clear-text)'
                          : 'var(--sem-warn-text)',
                      }}
                    >
                      {preset.has_reference ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>{t('已存基准图', 'Baseline')}</span>
                        </>
                      ) : (
                        <>
                          <CircleDashed className="h-3.5 w-3.5 shrink-0" />
                          <span>{t('未采基准图', 'No Baseline')}</span>
                        </>
                      )}
                    </span>
                  </div>

                  {(repeatDumping || isNextSpot) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {repeatDumping && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--sem-warn-text)]">
                          <Repeat className="h-3 w-3 shrink-0" />
                          <span>
                            {t('反复堆放', 'Repeat Dumping')}
                            {visitsInSchedule >= 2
                              ? ` · ${t('一轮 2 次', '2× / round')}`
                              : ''}
                          </span>
                        </span>
                      )}

                      {isNextSpot && (
                        <span
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold text-white"
                          style={{
                            backgroundColor: repeatDumping
                              ? 'var(--sem-warn-solid)'
                              : 'var(--sem-brand-solid)',
                          }}
                        >
                          <ArrowRight className="h-3 w-3 shrink-0" />
                          <span>{t('下一站', 'Next Stop')}</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Dedicated Card Action Buttons (no nested interactive container) */}
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => handleGotoSpot(preset.id)}
                    className={`motion-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] ${
                      isActive ? 'text-white' : ''
                    }`}
                    style={
                      isActive
                        ? {
                            backgroundColor: 'var(--sem-brand-solid)',
                          }
                        : {
                            backgroundColor: 'var(--surface-card)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-subtle)',
                          }
                    }
                  >
                    <Navigation className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                    <span>
                      {isActive ? t('当前点位', 'Active') : t('巡检', 'Inspect')}
                    </span>
                  </button>

                  {showSavePose && (
                    <button
                      type="button"
                      onClick={() => void handleSaveSpotPose(preset.id)}
                      title={t(
                        `将当前云台位姿（偏航 ${Math.round(gimbal.yaw)}，俯仰 ${Math.round(gimbal.pitch)}）保存到点位 ${preset.id}`,
                        `Save current gimbal pose (Yaw ${Math.round(gimbal.yaw)}, Pitch ${Math.round(gimbal.pitch)}) to spot ${preset.id}`
                      )}
                      aria-label={t(
                        `保存当前云台位姿到点位 ${preset.id}`,
                        `Save current gimbal pose to spot ${preset.id}`
                      )}
                      className="motion-press inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--elev-1)] hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
                      style={{
                        color: justSaved
                          ? 'var(--sem-clear-text)'
                          : 'var(--text-secondary)',
                      }}
                    >
                      {justSaved ? (
                        <Check className="h-4 w-4" strokeWidth={2.4} />
                      ) : (
                        <BookmarkPlus className="h-4 w-4" strokeWidth={1.9} />
                      )}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>

      {/* ====================================================================
          Direct Top-Level Vision Thresholds Drawer (Unburied from Gimbal!)
         ==================================================================== */}
      <div className="border-t border-[var(--border-subtle)] pt-3">
        <button
          type="button"
          onClick={() => setThresholdsOpen((prev) => !prev)}
          aria-expanded={thresholdsOpen}
          className="motion-press flex min-h-[40px] w-full cursor-pointer flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3.5 py-2 text-left hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
        >
          <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
            <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            <span>{t('视觉与画质阈值', 'Vision & Quality Thresholds')}</span>
          </span>

          <div className="flex items-center gap-2.5">
            {!thresholdsOpen && (
              <span className="telemetry-num hidden text-[11px] text-[var(--text-secondary)] md:inline">
                {t('置信度', 'Conf')}{' '}
                {(data.detector?.model_conf ?? thresholds.ebike_conf).toFixed(2)} ·{' '}
                {t('亮度', 'Lum')} ≥ {Math.round(thresholds.min_brightness)} ·{' '}
                {t('清晰度', 'Sharp')} ≥ {Math.round(thresholds.min_sharpness)} ·{' '}
                {t('对齐', 'Align')}{' '}
                {thresholds.enable_align ? t('开', 'ON') : t('关', 'OFF')}
              </span>
            )}
            <ChevronDown
              className="h-4 w-4 text-[var(--text-muted)]"
              style={{
                transform: thresholdsOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 200ms var(--ease-settle)',
              }}
            />
          </div>
        </button>

        <Collapsible open={thresholdsOpen} innerClassName="pt-3">
          <VisionThresholdsPanel
            thresholds={thresholds}
            onUpdateThresholds={onUpdateThresholds}
            modelConf={data.detector?.model_conf ?? null}
          />
        </Collapsible>
      </div>
    </div>
  );
}
