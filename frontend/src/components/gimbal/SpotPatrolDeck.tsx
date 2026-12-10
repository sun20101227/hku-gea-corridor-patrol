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
  Settings2,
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
  PresetSpot,
  RecognitionConfigPatch,
  RecognitionMode,
  SentinelState,
  ThresholdConfig,
} from '../../types/sentinel';
import { Collapsible, SegmentedControl, type SegmentedOption } from '../ui';
import { VisionThresholdsPanel } from './EngineeringDrawer';
import { SpotManager } from './SpotManager';
import { AreaScanPanel } from './AreaScanPanel';
import { RecheckPanel } from './RecheckPanel';
import {
  findNextScheduleIndex,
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
  onAddSpot?: (name: string, locationCoeff: number) => Promise<ActionResult | void> | void;
  onDeleteSpot?: (spotId: string) => Promise<ActionResult | void> | void;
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

/* True Apple Continuous Superellipse Monogram Plate (28×28) for Spot A / B / C */
function SpotMonogramPlate({
  id,
  active,
}: {
  id: string;
  active: boolean;
}) {
  return (
    <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center select-none">
      <svg
        viewBox="0 0 28 28"
        aria-hidden="true"
        className="absolute inset-0 h-full w-full"
      >
        <path
          d="M14 0.75 C22.8 0.75 27.25 5.2 27.25 14 C27.25 22.8 22.8 27.25 14 27.25 C5.2 27.25 0.75 22.8 0.75 14 C0.75 5.2 5.2 0.75 14 0.75 Z"
          fill={active ? 'var(--action-primary-bg)' : 'var(--surface-sunken)'}
          stroke={active ? 'transparent' : 'var(--border-subtle)'}
          strokeWidth="1"
        />
      </svg>
      <span
        className="num-display relative z-10 text-[14px] font-bold leading-none"
        style={{
          color: active ? 'var(--action-primary-fg)' : 'var(--text-primary)',
        }}
      >
        {id}
      </span>
    </span>
  );
}

/* ============================================================================
   Quiet Liquid-Glass-Sheen Checkpoint Card (A / B / C)
   ============================================================================ */
interface SpotCheckpointCardProps {
  preset: PresetSpot;
  displaySpotName: string;
  isActive: boolean;
  isNextSpot: boolean;
  locCoeff: number;
  arucoId: number;
  showAruco: boolean;
  redumpCount: number;
  repeatThresholdNum: number;
  repeatDumping: boolean;
  visitsInSchedule: number;
  topHazard?: { score: number; rounds: number; sound: boolean };
  visual: ReturnType<typeof getSpotStateVisual>;
  showSavePose: boolean;
  justSaved: boolean;
  gimbalYaw: number;
  gimbalPitch: number;
  onGoto: () => void;
  onSavePose: () => void;
}

function SpotCheckpointCard({
  preset,
  displaySpotName,
  isActive,
  isNextSpot,
  locCoeff,
  arucoId,
  showAruco,
  redumpCount,
  repeatThresholdNum,
  repeatDumping,
  visitsInSchedule,
  topHazard,
  visual,
  showSavePose,
  justSaved,
  gimbalYaw,
  gimbalPitch,
  onGoto,
  onSavePose,
}: SpotCheckpointCardProps) {
  const { t } = useLocale();

  return (
    <article
      aria-label={`${preset.id} ${displaySpotName}`}
      className="squircle-card relative flex flex-col justify-between gap-2.5 overflow-hidden border bg-[var(--surface-card)] p-3.5"
      style={{
        borderColor: isActive
          ? 'var(--sem-brand-solid)'
          : 'var(--border-subtle)',
        boxShadow: isActive
          ? 'inset 0 0 0 0.5px var(--sem-brand-solid), var(--elev-1)'
          : 'none',
        transition:
          'border-color 180ms var(--ease-settle), background-color 180ms var(--ease-settle)',
      }}
    >
      {/* Top Row: Apple Squircle Monogram + Name + Live State Pill (Accent #1) */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SpotMonogramPlate id={preset.id} active={isActive} />
          <div className="min-w-0">
            <div
              className="truncate text-[13px] font-semibold leading-tight tracking-[-0.012em] text-[var(--text-primary)]"
              title={displaySpotName}
            >
              {displaySpotName}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span
                className="num-mono"
                title={t(
                  `位置系数 ×${locCoeff}`,
                  `Location hazard multiplier ×${locCoeff}`
                )}
              >
                ×{locCoeff}
              </span>
              {showAruco && (
                <>
                  <span className="text-[var(--text-dim)]" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className="num-mono text-[var(--text-dim)]"
                    title={t(
                      `ArUco 4×4 标记编号 #${arucoId}`,
                      `ArUco 4×4 Marker #${arucoId}`
                    )}
                  >
                    #{arucoId}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Semantic Accent #1: Live Spot State */}
        <span
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium"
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

      {/* Middle Row: Neutral Metadata + Semantic Accent #2 (Top Active Hazard Score) */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <span className="text-[var(--text-muted)]">
                {t('复堆', 'Redumps')}
              </span>
              <span
                className="num-mono font-medium"
                style={{
                  color: repeatDumping
                    ? 'var(--sem-warn-text)'
                    : 'var(--text-secondary)',
                }}
              >
                {redumpCount}/{repeatThresholdNum}
              </span>
            </span>

            <span className="text-[var(--text-dim)]" aria-hidden="true">
              ·
            </span>

            <span
              className="inline-flex items-center gap-1"
              style={{
                color: preset.has_reference
                  ? 'var(--text-secondary)'
                  : 'var(--sem-warn-text)',
              }}
            >
              {preset.has_reference ? (
                <>
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <span>{t('基准', 'Baseline')}</span>
                </>
              ) : (
                <>
                  <CircleDashed className="h-3 w-3 shrink-0" />
                  <span>{t('无基准', 'No Ref')}</span>
                </>
              )}
            </span>
          </div>

          {/* Semantic Accent #2: Sculptural Top Active Hazard Score */}
          {topHazard && (
            <span
              className="inline-flex shrink-0 items-baseline gap-0.5"
              style={{
                color:
                  topHazard.score > 6
                    ? 'var(--sem-danger-text)'
                    : 'var(--sem-warn-text)',
              }}
            >
              <span className="num-display text-[17px] font-bold leading-none">
                {formatHazardScore(topHazard.score)}
              </span>
              <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                {t('分', 'pts')}
              </span>
            </span>
          )}
        </div>

        {/* Quiet Inline Indicator Strip (replaces heavy stacked repeat/next pills) */}
        {(repeatDumping || isNextSpot) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-1.5 text-[11px] font-medium">
            {repeatDumping && (
              <span className="inline-flex items-center gap-1 text-[var(--sem-warn-text)]">
                <Repeat className="h-3 w-3 shrink-0" />
                <span>{t('反复堆放', 'Repeat')}</span>
                {visitsInSchedule >= 2 && (
                  <span className="num-mono text-[10.5px]">2×</span>
                )}
              </span>
            )}
            {isNextSpot && (
              <span className="inline-flex items-center gap-1 text-[var(--sem-brand-text)]">
                <ArrowRight className="h-3 w-3 shrink-0" />
                <span>{t('下一站', 'Next Stop')}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Card Action Row */}
      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={onGoto}
          className="apple-press squircle-control inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap px-3 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          style={
            isActive
              ? {
                  backgroundColor: 'var(--action-primary-bg)',
                  color: 'var(--action-primary-fg)',
                  border: '1px solid transparent',
                }
              : {
                  backgroundColor: 'var(--surface-sunken)',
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
            onClick={onSavePose}
            title={t(
              `将当前云台位姿（偏航 ${Math.round(gimbalYaw)}，俯仰 ${Math.round(gimbalPitch)}）保存到点位 ${preset.id}`,
              `Save current gimbal pose (Yaw ${Math.round(gimbalYaw)}, Pitch ${Math.round(gimbalPitch)}) to spot ${preset.id}`
            )}
            aria-label={t(
              `保存当前云台位姿到点位 ${preset.id}`,
              `Save current gimbal pose to spot ${preset.id}`
            )}
            className="apple-press squircle-control inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-sunken)] hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            style={{
              color: justSaved
                ? 'var(--sem-clear-text)'
                : 'var(--text-secondary)',
            }}
          >
            {justSaved ? (
              <Check className="check-stroke-draw h-3.5 w-3.5" strokeWidth={2.4} />
            ) : (
              <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.9} />
            )}
          </button>
        )}
      </div>
    </article>
  );
}

export function SpotPatrolDeck({
  data,
  showSavePose,
  onTogglePatrol,
  onGotoPreset,
  onSavePose,
  onAddSpot,
  onDeleteSpot,
  onUpdateThresholds,
  onUpdateRecognitionConfig,
}: SpotPatrolDeckProps) {
  const { locale, t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [policyOpen, setPolicyOpen] = useState(false);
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

  // Index-accurate upcoming step highlight (never lights both B's in B→A→B→C!)
  const nextStepIdx = useMemo(
    () => findNextScheduleIndex(effectiveSchedule, data.active_spot_id, nextSpotId),
    [effectiveSchedule, data.active_spot_id, nextSpotId]
  );

  // Highest active hazard score per spot (strictly pending / confirm_correct)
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
        node: <span>{t('不认识这个地方', 'Unknown Spot')}</span>,
        solid: 'var(--sem-review-solid)',
        text: 'var(--sem-review-text)',
        tint: 'var(--sem-review-tint)',
        border: 'var(--sem-review-border)',
      };
    }
    if (data.v3_state === 'MISALIGNED') {
      return {
        node: <span>{t('对不准', 'Misaligned')}</span>,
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
          node: (
            <span className="inline-flex items-center gap-1">
              <span className="num-mono">ArUco #{arucoNum}</span>
              <span>{t('已认出', 'Matched')}</span>
            </span>
          ),
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'orb') {
        return {
          node: (
            <span className="inline-flex items-center gap-1">
              <span className="num-mono">ORB {spotMatch.match_count}</span>
              <span>{t('特征点', 'kpts')}</span>
            </span>
          ),
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'pose') {
        return {
          node: <span>{t('云台姿态锁定', 'Pose Lock')}</span>,
          solid: 'var(--sem-clear-solid)',
          text: 'var(--sem-clear-text)',
          tint: 'var(--sem-clear-tint)',
          border: 'var(--sem-clear-border)',
        };
      }
      if (spotMatch.method === 'manual') {
        return {
          node: <span>{localizeMatchMethod('manual', locale)}</span>,
          solid: 'var(--sem-brand-solid)',
          text: 'var(--sem-brand-text)',
          tint: 'var(--sem-brand-tint)',
          border: 'var(--sem-brand-border)',
        };
      }
    }
    return {
      node: <span>{t('认地点就绪', 'Matcher Ready')}</span>,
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

  const recognitionShortLabel =
    recognitionMode === 'aruco'
      ? 'ArUco'
      : recognitionMode === 'orb'
        ? 'ORB'
        : t('自动', 'Auto');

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
          Ultra-Clean Deck Header:
          Left: Title + Round + SpotMatch Chip
          Right: Index-Accurate Route Strip + Auto-Patrol Action
         ==================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold tracking-[-0.022em] text-[var(--text-primary)]">
            {t('多点位巡查', 'Spot Patrol')}
          </h2>

          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-sunken)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {locale === 'zh' ? (
              <>
                <span>第</span>
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {patrolRound}
                </span>
                <span>轮</span>
              </>
            ) : (
              <>
                <span>Round</span>
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {patrolRound}
                </span>
              </>
            )}
          </span>

          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: spotMatchBadge.tint,
              color: spotMatchBadge.text,
              borderColor: spotMatchBadge.border,
            }}
            title={matchTooltip}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${spotMatch && !spotMatch.stable ? 'animate-sentinel-pulse' : ''}`}
              style={{
                backgroundColor:
                  spotMatch && !spotMatch.stable
                    ? 'var(--sem-warn-solid)'
                    : spotMatchBadge.solid,
              }}
            />
            {spotMatchBadge.node}
          </span>

          <span className="hidden items-center gap-1 text-[11px] text-[var(--text-muted)] xl:inline-flex">
            <span className="num-mono font-medium text-[var(--text-secondary)]">
              {calibratedCount}/{presets.length}
            </span>
            <span>{t('基准', 'Baselines')}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {effectiveSchedule.length > 0 && (
            <div
              className="squircle-control hidden items-center gap-1 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2.5 py-1 text-[11px] md:inline-flex"
              title={t(
                '本轮巡查顺序（反复堆放点位自动排最前且一轮看两次，绝不连续重复）',
                'Round patrol sequence (repeat-dumping spots move first with 2 interleaved visits)'
              )}
            >
              <span className="text-[var(--text-muted)]">
                {t('路线', 'Route')}
              </span>
              <span className="mx-0.5 h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              {effectiveSchedule.map((sid, idx) => {
                const isUpcomingStep = idx === nextStepIdx;
                return (
                  <React.Fragment key={`${sid}-${idx}`}>
                    {idx > 0 && (
                      <span className="text-[var(--text-dim)]" aria-hidden="true">
                        →
                      </span>
                    )}
                    <span
                      className={`num-mono squircle-xs px-1 py-0.25 ${
                        isUpcomingStep
                          ? 'bg-[var(--sem-brand-tint)] font-bold text-[var(--sem-brand-text)]'
                          : 'font-medium text-[var(--text-secondary)]'
                      }`}
                    >
                      {sid}
                    </span>
                  </React.Fragment>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={handleTogglePatrolClick}
            aria-pressed={data.patrol_running}
            className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap px-3 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            style={
              data.patrol_running
                ? {
                    backgroundColor: 'var(--sem-clear-tint)',
                    color: 'var(--sem-clear-text)',
                    border: '1px solid var(--sem-clear-border)',
                  }
                : {
                    backgroundColor: 'var(--action-primary-bg)',
                    color: 'var(--action-primary-fg)',
                    border: '1px solid transparent',
                  }
            }
          >
            {isWriteLocked && <Lock className="h-3 w-3 shrink-0 opacity-75" />}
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
          3 Quiet A/B/C Checkpoint Cards (.squircle-card)
          Neutral --surface-card surface, single 1.5px active rim, max 2 semantic accents
         ==================================================================== */}
      <div
        className={`grid grid-cols-1 gap-2.5 ${
          presets.length === 1 ? 'sm:grid-cols-1' : presets.length === 2 || presets.length === 4 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
        }`}
      >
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

          return (
            <SpotCheckpointCard
              key={preset.id}
              preset={preset}
              displaySpotName={displaySpotName}
              isActive={isActive}
              isNextSpot={isNextSpot}
              locCoeff={locCoeff}
              arucoId={arucoId}
              showAruco={data.recognition_mode === 'aruco'}
              redumpCount={redumpCount}
              repeatThresholdNum={repeatThresholdNum}
              repeatDumping={repeatDumping}
              visitsInSchedule={visitsInSchedule}
              topHazard={topHazard}
              visual={visual}
              showSavePose={showSavePose}
              justSaved={justSaved}
              gimbalYaw={gimbal.yaw}
              gimbalPitch={gimbal.pitch}
              onGoto={() => handleGotoSpot(preset.id)}
              onSavePose={() => void handleSaveSpotPose(preset.id)}
            />
          );
        })}
      </div>

      {/* 360° scan -> auto spots, and the live model picker */}
      <AreaScanPanel scan={data.area_scan} spotCount={presets.length} />
      <RecheckPanel recheck={data.recheck} messages={data.notifications ?? []} />

      {/* Add / remove patrol spots (1..5) */}
      <SpotManager
        presets={presets}
        gimbalYaw={gimbal.yaw}
        gimbalPitch={gimbal.pitch}
        onAddSpot={onAddSpot}
        onDeleteSpot={onDeleteSpot}
      />

      {/* ====================================================================
          Paired Collapsible Utility Drawers:
          1) Patrol Policy (Spot Recognition Mode + Repeat Threshold 2×/3×)
          2) Vision & Quality Thresholds
         ==================================================================== */}
      <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {/* Drawer Trigger 1: Patrol Policy */}
          <button
            type="button"
            onClick={() => setPolicyOpen((prev) => !prev)}
            aria-expanded={policyOpen}
            className="apple-press squircle-control flex min-h-[38px] w-full cursor-pointer items-center justify-between gap-2 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3 py-1.5 text-left hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <Settings2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate">{t('巡查策略', 'Patrol Policy')}</span>
            </span>

            <span className="inline-flex shrink-0 items-center gap-2">
              {!policyOpen && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  <span>{recognitionShortLabel}</span>
                  <span className="mx-1 text-[var(--text-dim)]">·</span>
                  <span className="num-mono">{repeatThresholdNum}×</span>
                </span>
              )}
              <ChevronDown
                className="h-3.5 w-3.5 text-[var(--text-muted)]"
                style={{
                  transform: policyOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 200ms var(--ease-settle)',
                }}
              />
            </span>
          </button>

          {/* Drawer Trigger 2: Vision & Quality Thresholds */}
          <button
            type="button"
            onClick={() => setThresholdsOpen((prev) => !prev)}
            aria-expanded={thresholdsOpen}
            className="apple-press squircle-control flex min-h-[38px] w-full cursor-pointer items-center justify-between gap-2 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3 py-1.5 text-left hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate">
                {t('视觉与画质阈值', 'Vision Thresholds')}
              </span>
            </span>

            <span className="inline-flex shrink-0 items-center gap-2">
              {!thresholdsOpen && (
                <span className="hidden items-center gap-1.5 text-[11px] text-[var(--text-muted)] xl:inline-flex">
                  <span className="num-mono">
                    {(data.detector?.model_conf ?? thresholds.ebike_conf).toFixed(2)}
                  </span>
                  <span className="text-[var(--text-dim)]">·</span>
                  <span className="num-mono">
                    L≥{Math.round(thresholds.min_brightness)}
                  </span>
                  <span className="text-[var(--text-dim)]">·</span>
                  <span className="num-mono">
                    S≥{Math.round(thresholds.min_sharpness)}
                  </span>
                </span>
              )}
              <ChevronDown
                className="h-3.5 w-3.5 text-[var(--text-muted)]"
                style={{
                  transform: thresholdsOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 200ms var(--ease-settle)',
                }}
              />
            </span>
          </button>
        </div>

        {/* Expanded Patrol Policy Panel */}
        <Collapsible open={policyOpen} innerClassName="pt-1">
          <div className="squircle-card flex flex-wrap items-center justify-between gap-3 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3.5">
            <div className="flex flex-col gap-1.5">
              <span className="type-micro text-[var(--text-muted)]">
                {t('认地点方式', 'SPOT RECOGNITION')}
              </span>
              <SegmentedControl
                value={recognitionMode}
                options={recognitionOptions}
                onChange={handleRecognitionModeChange}
                ariaLabel={t('认地点方式', 'Spot recognition mode')}
                size="sm"
                role="radiogroup"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="type-micro text-[var(--text-muted)]">
                {t('反复堆放门槛', 'REPEAT-DUMP TRIGGER')}
              </span>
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
        </Collapsible>

        {/* Expanded Vision Thresholds Panel */}
        <Collapsible open={thresholdsOpen} innerClassName="pt-1">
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
