import React, { useId, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronRight,
  Clock,
  Info,
  Lightbulb,
  Navigation,
  Radio,
  Repeat,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import { useLocale } from '../i18n';
import { buildInterleavedSchedule } from '../lib/hazard';
import type { ConnectionMode, PresetSpot, WeeklyHotspot } from '../types/sentinel';
import { AnimatedNumber } from './ui/AnimatedNumber';

export type { ConnectionMode };

export interface WeeklyHotspotChartProps {
  hotspots: WeeklyHotspot[];
  presets?: PresetSpot[];
  patrolSchedule?: string[];
  nextSpotId?: string;
  repeatThreshold?: number;
  patrolRound?: number;
  activeSpotId?: string;
  connection?: ConnectionMode;
  onSelectSpot?: (spotId: string) => void | Promise<unknown>;
}

const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEKDAYS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
const WEEKDAYS_SHORT_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const WEEKDAYS_SHORT_ZH = ['一', '二', '三', '四', '五', '六', '日'] as const;

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function formatInt(value: number): string {
  return String(Math.round(value));
}

function normalizeDailyCounts(counts: number[] | undefined): number[] {
  const safe = Array.isArray(counts) ? counts.slice(0, 7) : [];
  while (safe.length < 7) {
    safe.push(0);
  }
  return safe.map((n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0));
}

function buildAxisTicks(maxScale: number): number[] {
  if (maxScale <= 6) {
    return Array.from({ length: maxScale + 1 }, (_, i) => i);
  }
  const step = Math.ceil(maxScale / 5);
  const ticks: number[] = [];
  for (let v = 0; v < maxScale; v += step) {
    ticks.push(v);
  }
  if (ticks[ticks.length - 1] !== maxScale) {
    ticks.push(maxScale);
  }
  return ticks;
}

/**
 * Truncates long custom spot labels proportionally to visual width (~62px budget in SVG left column)
 * while keeping standard A/B/C labels ("楼梯口", "出口门前", "走廊尽头", "Stairwell", "Fire Exit", "Corridor End") intact.
 */
function fitSvgSpotLabel(label: string, maxUnits = 7.2): string {
  let units = 0;
  let out = '';
  for (const ch of label) {
    const charUnits = CJK_CHAR_RE.test(ch) ? 1.0 : 0.56;
    if (units + charUnits > maxUnits) {
      return `${out.trimEnd()}…`;
    }
    out += ch;
    units += charUnits;
  }
  return out;
}

interface UnifiedSpotHistoryRow {
  spotId: string;
  spotName: string;
  floor: string;
  locationCoeff: number;
  arucoId?: number;
  redumpCount: number;
  repeatDumping: boolean;
  nextVisits: number;
  totalBlocks: number;
  flammableBlocks: number;
  avgDurationMin: number;
  dailyCounts: number[];
  isSimulated: boolean;
}

interface ActiveDayTooltip {
  spotId: string;
  dayIdx: number;
}

function WeeklyHotspotChartInner({
  hotspots,
  presets = [],
  patrolSchedule = [],
  nextSpotId,
  repeatThreshold = 2,
  patrolRound = 1,
  activeSpotId,
  connection,
  onSelectSpot,
}: WeeklyHotspotChartProps) {
  const { locale, t, spotLabel } = useLocale();
  const rawUid = useId();
  const uid = useMemo(() => rawUid.replace(/[^a-zA-Z0-9_-]/g, ''), [rawUid]);

  const [activeDay, setActiveDay] = useState<ActiveDayTooltip | null>(null);
  const [focusedAxisSpot, setFocusedAxisSpot] = useState<string | null>(null);

  const safeRepeatThreshold = Math.max(
    1,
    Math.round(Number.isFinite(repeatThreshold) ? repeatThreshold : 2)
  );

  const weekdays = locale === 'zh' ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const weekdaysShort = locale === 'zh' ? WEEKDAYS_SHORT_ZH : WEEKDAYS_SHORT_EN;

  // Step 1: Build base rows without nextVisits so fallback schedule can compute exact interleaved visit counts
  const baseRows = useMemo<Omit<UnifiedSpotHistoryRow, 'nextVisits'>[]>(() => {
    const hotspotById = new Map<string, WeeklyHotspot>();
    for (const h of hotspots) {
      hotspotById.set(h.spot_id, h);
    }

    const defaultSim = connection ? connection !== 'live_hardware' : true;

    if (presets.length > 0) {
      return presets.map((preset) => {
        const matched = hotspotById.get(preset.id);
        const redumpCount = Math.max(0, preset.redump_count ?? 0);
        const repeatDumping =
          Boolean(preset.repeat_dumping) || redumpCount >= safeRepeatThreshold;
        const dailyCounts = normalizeDailyCounts(matched?.daily_counts);
        const dailySum = dailyCounts.reduce((acc, v) => acc + v, 0);
        return {
          spotId: preset.id,
          spotName: preset.name,
          floor: preset.floor,
          locationCoeff: preset.location_coeff ?? (preset.id === 'C' ? 1 : 3),
          arucoId: preset.aruco_id,
          redumpCount,
          repeatDumping,
          totalBlocks: matched?.total_blocks ?? Math.max(redumpCount, dailySum),
          flammableBlocks: matched?.ebike_blocks ?? 0,
          avgDurationMin: matched?.avg_duration_min ?? 0,
          dailyCounts,
          isSimulated:
            connection === 'live_hardware'
              ? false
              : connection
                ? true
                : (matched?.is_simulated ?? defaultSim),
        };
      });
    }

    return hotspots.map((h) => ({
      spotId: h.spot_id,
      spotName: h.spot_name,
      floor: h.floor,
      locationCoeff: h.spot_id === 'C' ? 1 : 3,
      redumpCount: 0,
      repeatDumping: false,
      totalBlocks: Math.max(0, h.total_blocks),
      flammableBlocks: Math.max(0, h.ebike_blocks),
      avgDurationMin: Math.max(0, h.avg_duration_min),
      dailyCounts: normalizeDailyCounts(h.daily_counts),
      isSimulated: connection === 'live_hardware' ? false : connection ? true : h.is_simulated,
    }));
  }, [presets, hotspots, safeRepeatThreshold, connection]);

  // Step 2: Effective interleaved schedule (mirrors backend B -> A -> B -> C, NEVER consecutive B -> B)
  const effectiveSchedule = useMemo<string[]>(() => {
    if (patrolSchedule.length > 0) {
      return patrolSchedule;
    }
    if (baseRows.length === 0) {
      return [];
    }
    return buildInterleavedSchedule(
      baseRows.map((row) => ({
        id: row.spotId,
        repeat_dumping: row.repeatDumping,
        redump_count: row.redumpCount,
        location_coeff: row.locationCoeff,
      }))
    );
  }, [patrolSchedule, baseRows]);

  const scheduleCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of effectiveSchedule) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [effectiveSchedule]);

  // Step 3: Enrich rows with exact scheduled visits
  const rows = useMemo<UnifiedSpotHistoryRow[]>(
    () =>
      baseRows.map((row) => ({
        ...row,
        nextVisits: scheduleCountMap.get(row.spotId) ?? (row.repeatDumping ? 2 : 1),
      })),
    [baseRows, scheduleCountMap]
  );

  // Locate ONE unambiguous index for the live nextSpotId pointer in effectiveSchedule
  const activeNextScheduleIdx = useMemo(() => {
    if (!nextSpotId || effectiveSchedule.length === 0) {
      return -1;
    }
    if (activeSpotId) {
      for (let i = 0; i < effectiveSchedule.length; i += 1) {
        const nextIdx = (i + 1) % effectiveSchedule.length;
        if (effectiveSchedule[i] === activeSpotId && effectiveSchedule[nextIdx] === nextSpotId) {
          return nextIdx;
        }
      }
    }
    return effectiveSchedule.indexOf(nextSpotId);
  }, [effectiveSchedule, activeSpotId, nextSpotId]);

  const summary = useMemo(() => {
    // Honest Provenance Truth: live_hardware ALWAYS reports live telemetry even if hotspots is empty
    const isSimulated =
      connection === 'live_hardware'
        ? false
        : connection === 'backend_sim' || connection === 'standalone_demo'
          ? true
          : hotspots.length > 0
            ? hotspots.some((h) => h.is_simulated)
            : rows.some((r) => r.isSimulated);

    const repeatSpotCount = rows.filter((r) => r.repeatDumping).length;
    const totalRedumps = rows.reduce((acc, r) => acc + r.redumpCount, 0);

    // Threshold rule ALWAYS sits clearly inside the plot (never pinned at right edge)
    const maxRedumpScale = Math.max(safeRepeatThreshold + 1, ...rows.map((r) => r.redumpCount), 3);
    const axisTicks = buildAxisTicks(maxRedumpScale);

    // Single shared global maxDay across ALL spots for honest cross-spot sparkline comparison
    let globalMaxDay = 0;
    for (const row of rows) {
      for (const count of row.dailyCounts) {
        if (count > globalMaxDay) {
          globalMaxDay = count;
        }
      }
    }

    let topRow: UnifiedSpotHistoryRow | null = null;
    for (const row of rows) {
      if (!topRow) {
        topRow = row;
        continue;
      }
      const rowScore =
        (row.repeatDumping ? 100 : 0) +
        row.redumpCount * 20 +
        row.flammableBlocks * 2 +
        row.totalBlocks;
      const topScore =
        (topRow.repeatDumping ? 100 : 0) +
        topRow.redumpCount * 20 +
        topRow.flammableBlocks * 2 +
        topRow.totalBlocks;
      if (rowScore > topScore) {
        topRow = row;
      }
    }

    return {
      isSimulated,
      repeatSpotCount,
      totalRedumps,
      maxRedumpScale,
      axisTicks,
      globalMaxDay,
      topRow,
    };
  }, [connection, hotspots, rows, safeRepeatThreshold]);

  // Axis-backed Repeat-Dumping SVG geometry
  const axisSvgW = 320;
  const plotLeft = 94;
  const plotRight = 278;
  const plotW = plotRight - plotLeft;
  const plotTop = 24;
  const axisRowH = 30;
  const axisBarH = 12;
  const plotBottom = plotTop + rows.length * axisRowH;
  const axisSvgH = plotBottom + 24;
  const thresholdX = plotLeft + (safeRepeatThreshold / summary.maxRedumpScale) * plotW;
  const thresholdLabel = t(`门槛 ≥${safeRepeatThreshold}`, `Limit ≥${safeRepeatThreshold}`);
  const thresholdPillW = (locale === 'zh' ? 54 : 58) + (safeRepeatThreshold >= 10 ? 6 : 0);
  const thresholdPillCx = Math.max(
    plotLeft + thresholdPillW / 2,
    Math.min(axisSvgW - thresholdPillW / 2 - 2, thresholdX)
  );

  const gradRepeatId = `${uid}-redump-repeat`;
  const gradProgressId = `${uid}-redump-progress`;

  return (
    <section
      className="flex flex-col gap-3"
      aria-label={t('点位历史与反复堆放调度', 'Spot History and Repeat-Dumping Schedule')}
    >
      {/* Header + Honest Provenance Pill */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('历史与反复堆放调度', 'History & Repeat-Dumping')}
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            {t(
              '按“清了又堆”历史自动重排下一轮巡查顺序与频次',
              'Auto-adjusts next-round order & cadence from clear-and-redump history'
            )}
          </p>
        </div>

        {summary.isSimulated ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--sem-review-border)] bg-[var(--sem-review-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--sem-review-text)]"
            title={t(
              '诚实说明：当前为流程集成仿真数据（仅验证排序与复堆排程流程，不代表真实模型准确率或真实楼栋统计），接入实机后自动切换为实测日志。',
              'Honesty notice: Integration simulation data (verifies ranking & scheduling flow only — not real model accuracy or building stats); switches automatically on live hardware.'
            )}
          >
            <Info className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span>{t('集成仿真（非准确率）', 'Integration Sim (Not Accuracy)')}</span>
          </span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--sem-clear-border)] bg-[var(--sem-clear-tint)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--sem-clear-text)]">
            <Radio className="h-3 w-3 shrink-0" strokeWidth={2.2} />
            <span>{t('实测日志', 'Live Telemetry')}</span>
          </span>
        )}
      </div>

      {/* 3-Cell Summary Strip */}
      <div className="grid grid-cols-3 gap-2">
        {/* Current Round + Live Next Stop */}
        <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2 shadow-[var(--elev-1)]">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            <RotateCw
              className="h-3 w-3 shrink-0 text-[var(--sem-brand-text)]"
              strokeWidth={2.1}
            />
            <span className="truncate">{t('当前轮次', 'Round')}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <span
              className="font-mono text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] tabular-nums"
              aria-label={t(`第 ${patrolRound} 轮`, `Round ${patrolRound}`)}
            >
              {locale === 'zh' ? (
                <>
                  第 <AnimatedNumber value={patrolRound} format={formatInt} /> 轮
                </>
              ) : (
                <>
                  R<AnimatedNumber value={patrolRound} format={formatInt} />
                </>
              )}
            </span>
            {nextSpotId && (
              <span
                className="shrink-0 font-mono text-[11px] font-semibold text-[var(--sem-brand-text)] tabular-nums"
                title={t(`下一站：点位 ${nextSpotId}`, `Next stop: Spot ${nextSpotId}`)}
              >
                → {nextSpotId}
              </span>
            )}
          </div>
        </div>

        {/* Repeat-Dumping Spots Count (neutral slate when 0, amber only when > 0) */}
        <div
          className={[
            'rounded-[var(--radius-md)] border px-2.5 py-2 shadow-[var(--elev-1)] transition-colors duration-150',
            summary.repeatSpotCount > 0
              ? 'border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)]'
              : 'border-[var(--border-subtle)] bg-[var(--surface-card)]',
          ].join(' ')}
        >
          <div
            className={[
              'flex items-center gap-1 text-[11px] font-medium',
              summary.repeatSpotCount > 0
                ? 'text-[var(--sem-warn-text)]'
                : 'text-[var(--text-muted)]',
            ].join(' ')}
          >
            <Repeat className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span className="truncate">{t('反复堆放', 'Repeat')}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <AnimatedNumber
              value={summary.repeatSpotCount}
              format={formatInt}
              className={[
                'text-[18px] font-semibold tracking-[-0.03em]',
                summary.repeatSpotCount > 0
                  ? 'text-[var(--sem-warn-text)]'
                  : 'text-[var(--text-primary)]',
              ].join(' ')}
            />
            <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              {t(`≥${safeRepeatThreshold} 次`, `≥${safeRepeatThreshold}×`)}
            </span>
          </div>
        </div>

        {/* Total Clear-and-Redump Cycles */}
        <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2 shadow-[var(--elev-1)]">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
            <Clock className="h-3 w-3 shrink-0" strokeWidth={2} />
            <span className="truncate">{t('清了又堆', 'Redumps')}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <AnimatedNumber
              value={summary.totalRedumps}
              format={formatInt}
              className="text-[18px] font-semibold tracking-[-0.03em] text-[var(--text-primary)]"
            />
            <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
              {t('次', 'cycles')}
            </span>
          </div>
        </div>
      </div>

      {/* Interleaved Next-Round Patrol Schedule Ribbon */}
      {effectiveSchedule.length > 0 && (
        <div className="rounded-[var(--radius-md)] border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <Navigation
                className="h-3.5 w-3.5 shrink-0 text-[var(--sem-brand-text)]"
                strokeWidth={2.2}
              />
              <span>{t('下一轮自动巡查排程', 'Next-Round Auto Schedule')}</span>
            </span>
            <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
              {safeRepeatThreshold === 2
                ? t('演示 ≥2 次（部署 7 天 ≥3 次）', 'Demo ≥2× (Deploy ≥3× / 7d)')
                : t(
                    `部署门槛 7 天 ≥${safeRepeatThreshold} 次`,
                    `Deploy ≥${safeRepeatThreshold}× / 7d`
                  )}
            </span>
          </div>

          <div
            className="mt-2 flex flex-wrap items-center gap-1.5"
            role="list"
            aria-label={t('巡查点位顺序', 'Patrol spot sequence')}
          >
            {effectiveSchedule.map((spotId, idx) => {
              const row = rows.find((r) => r.spotId === spotId);
              const isFirst = idx === 0;
              const isLiveNext = idx === activeNextScheduleIdx;
              const isRepeat = Boolean(row?.repeatDumping);
              const localized = row ? spotLabel(row.spotName) : spotId;

              const pillToneClass = isLiveNext
                ? 'border-[var(--sem-brand-solid)] bg-[var(--surface-card)] text-[var(--sem-brand-text)] shadow-[inset_0_0_0_1px_var(--sem-brand-border)]'
                : isRepeat
                  ? 'border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] text-[var(--sem-warn-text)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]';

              return (
                <div
                  key={`${spotId}-${idx}`}
                  role="listitem"
                  className="inline-flex items-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => onSelectSpot?.(spotId)}
                    disabled={!onSelectSpot}
                    className={[
                      'motion-press inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sem-brand-solid)]',
                      onSelectSpot ? 'cursor-pointer' : 'cursor-default',
                      pillToneClass,
                    ].join(' ')}
                    title={t(
                      `${spotId} ${localized}${isFirst ? ' · 本轮首检' : ''}${isLiveNext ? ' · 当前下一站' : ''}${isRepeat ? ' · 反复堆放间隔双检' : ''}`,
                      `${spotId} ${localized}${isFirst ? ' · Cycle 1st stop' : ''}${isLiveNext ? ' · Live next stop' : ''}${isRepeat ? ' · Repeat-dumping 2× interleaved' : ''}`
                    )}
                  >
                    {isLiveNext && (
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sem-brand-solid)]"
                      />
                    )}
                    {isRepeat && !isLiveNext && (
                      <Repeat className="h-2.5 w-2.5 shrink-0" strokeWidth={2.3} />
                    )}
                    <span>{spotId}</span>
                    {isFirst && (
                      <span className="rounded-full bg-[var(--surface-sunken)] px-1 py-[0.5px] font-sans text-[10px] font-medium text-[var(--text-secondary)]">
                        {t('首检', '1st')}
                      </span>
                    )}
                    {isLiveNext && (
                      <span className="font-sans text-[10px] font-semibold text-[var(--sem-brand-text)]">
                        {t('下一站', 'Next')}
                      </span>
                    )}
                  </button>
                  {idx < effectiveSchedule.length - 1 && (
                    <ArrowRight
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                      strokeWidth={2}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Axis-Backed Pure-SVG Repeat-Dumping & Shared-Scale 7-Day Trend Card */}
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-6 py-10 text-center shadow-[var(--elev-1)]">
          <Sparkles className="h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.7} />
          <p className="mt-2.5 text-[13px] font-medium text-[var(--text-primary)]">
            {t('暂无点位历史记录', 'No spot history yet')}
          </p>
        </div>
      ) : (
        <div className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 shadow-[var(--elev-1)]">
          {/* Part 1: Axis-Backed Pure-SVG Repeat-Dumping Comparison Chart */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2 text-[11px] text-[var(--text-secondary)]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full bg-[var(--sem-danger-solid)]"
                  />
                  <span>{t('已达反复堆放', 'Repeat Triggered')}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full bg-[var(--sem-warn-solid)]"
                  />
                  <span>{t('复堆累计', 'Redump Count')}</span>
                </span>
              </div>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {t('清了又堆进度', 'Redump Axis')}
              </span>
            </div>

            <svg
              viewBox={`0 0 ${axisSvgW} ${axisSvgH}`}
              className="block h-auto w-full overflow-visible select-none"
              role="img"
              aria-label={t(
                `各点位清了又堆对比图，门槛 ${safeRepeatThreshold} 次，横轴刻度 0 至 ${summary.maxRedumpScale} 次`,
                `Clear-and-redump comparison chart across spots, threshold ${safeRepeatThreshold}, axis 0 to ${summary.maxRedumpScale}`
              )}
            >
              <defs>
                <linearGradient id={gradRepeatId} x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" style={{ stopColor: 'var(--sem-warn-solid)' }} />
                  <stop offset="100%" style={{ stopColor: 'var(--sem-danger-solid)' }} />
                </linearGradient>
                <linearGradient id={gradProgressId} x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop
                    offset="0%"
                    style={{ stopColor: 'var(--sem-warn-solid)', stopOpacity: 0.78 }}
                  />
                  <stop offset="100%" style={{ stopColor: 'var(--sem-warn-solid)' }} />
                </linearGradient>
              </defs>

              {/* Vertical Gridlines & Bottom Numeric Ticks */}
              {summary.axisTicks.map((tick) => {
                const tx = plotLeft + (tick / summary.maxRedumpScale) * plotW;
                const isZero = tick === 0;
                return (
                  <g key={`tick-${tick}`}>
                    <line
                      x1={tx}
                      y1={plotTop}
                      x2={tx}
                      y2={plotBottom}
                      stroke={isZero ? 'var(--border-strong)' : 'var(--border-subtle)'}
                      strokeWidth={isZero ? '1.2' : '1'}
                    />
                    <line
                      x1={tx}
                      y1={plotBottom}
                      x2={tx}
                      y2={plotBottom + 4}
                      stroke="var(--border-strong)"
                      strokeWidth="1"
                    />
                    <text
                      x={tx}
                      y={plotBottom + 17}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight={tick === safeRepeatThreshold ? '600' : '500'}
                      fill={
                        tick === safeRepeatThreshold
                          ? 'var(--sem-danger-text)'
                          : 'var(--text-secondary)'
                      }
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {tick}
                    </text>
                  </g>
                );
              })}

              {/* Horizontal Baseline Axis + Axis Unit Hint */}
              <line
                x1={plotLeft}
                y1={plotBottom}
                x2={plotRight}
                y2={plotBottom}
                stroke="var(--border-strong)"
                strokeWidth="1"
              />
              <text
                x={4}
                y={plotBottom + 17}
                textAnchor="start"
                fontSize="10"
                fontWeight="500"
                fill="var(--text-muted)"
                style={{ fontFamily: 'var(--font-sans)' }}
              >
                {t('复堆次数', 'Redumps')}
              </text>

              {/* Spot Horizontal Bars */}
              {rows.map((row, idx) => {
                const rowY = plotTop + idx * axisRowH;
                const barY = rowY + (axisRowH - axisBarH) / 2;
                const centerY = rowY + axisRowH / 2;
                const localizedName = spotLabel(row.spotName);
                const shortName = fitSvgSpotLabel(localizedName);
                const isSelected = activeSpotId === row.spotId;
                const isAxisFocused = focusedAxisSpot === row.spotId;

                // Strictly proportional width when > 0; honest zero-baseline marker when === 0
                const barW =
                  row.redumpCount > 0
                    ? Math.max(4, Math.min(plotW, (row.redumpCount / summary.maxRedumpScale) * plotW))
                    : 0;

                const valueFill = row.repeatDumping
                  ? 'var(--sem-danger-text)'
                  : row.redumpCount > 0
                    ? 'var(--sem-warn-text)'
                    : 'var(--text-muted)';

                return (
                  <g
                    key={`axis-row-${row.spotId}`}
                    onClick={onSelectSpot ? () => onSelectSpot(row.spotId) : undefined}
                    onFocus={onSelectSpot ? () => setFocusedAxisSpot(row.spotId) : undefined}
                    onBlur={
                      onSelectSpot
                        ? () =>
                            setFocusedAxisSpot((prev) => (prev === row.spotId ? null : prev))
                        : undefined
                    }
                    onKeyDown={
                      onSelectSpot
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              onSelectSpot(row.spotId);
                            }
                          }
                        : undefined
                    }
                    role={onSelectSpot ? 'button' : undefined}
                    tabIndex={onSelectSpot ? 0 : undefined}
                    className={onSelectSpot ? 'cursor-pointer focus-visible:outline-none' : undefined}
                    aria-label={t(
                      `点位 ${row.spotId} ${localizedName}：清了又堆 ${row.redumpCount} 次，门槛 ${safeRepeatThreshold} 次`,
                      `Spot ${row.spotId} ${localizedName}: ${row.redumpCount} of ${safeRepeatThreshold} redumps`
                    )}
                  >
                    <title>
                      {t(
                        `${row.spotId} ${localizedName} · 清了又堆 ${row.redumpCount} / ${safeRepeatThreshold} 次`,
                        `${row.spotId} ${localizedName} · Redumps ${row.redumpCount} / ${safeRepeatThreshold}`
                      )}
                    </title>

                    {/* Row Selection & Keyboard Focus Highlight */}
                    <rect
                      x={1}
                      y={rowY + 2}
                      width={axisSvgW - 2}
                      height={axisRowH - 4}
                      rx={8}
                      fill={isSelected ? 'var(--sem-brand-tint)' : 'transparent'}
                      stroke={isAxisFocused ? 'var(--sem-brand-solid)' : 'none'}
                      strokeWidth={isAxisFocused ? '1.5' : '0'}
                    />

                    {/* Spot ID Chip */}
                    <rect
                      x={4}
                      y={rowY + 6}
                      width={20}
                      height={18}
                      rx={5}
                      fill={isSelected ? 'var(--sem-brand-tint)' : 'var(--surface-sunken)'}
                      stroke={isSelected ? 'var(--sem-brand-border)' : 'var(--border-subtle)'}
                      strokeWidth="1"
                    />
                    <text
                      x={14}
                      y={centerY + 3.5}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight="700"
                      fill={isSelected ? 'var(--sem-brand-text)' : 'var(--text-primary)'}
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {row.spotId}
                    </text>

                    {/* Localized Spot Name */}
                    <text
                      x={29}
                      y={centerY + 3.5}
                      textAnchor="start"
                      fontSize="10.5"
                      fontWeight="500"
                      fill="var(--text-primary)"
                      style={{ fontFamily: 'var(--font-sans)' }}
                    >
                      {shortName}
                    </text>

                    {/* Full-Scale Track */}
                    <rect
                      x={plotLeft}
                      y={barY}
                      width={plotW}
                      height={axisBarH}
                      rx={6}
                      fill="var(--surface-sunken)"
                    />

                    {/* Honest Value Bar or Subtle 0-Baseline Marker */}
                    {barW > 0 ? (
                      <rect
                        x={plotLeft}
                        y={barY}
                        width={barW}
                        height={axisBarH}
                        rx={6}
                        fill={
                          row.repeatDumping ? `url(#${gradRepeatId})` : `url(#${gradProgressId})`
                        }
                      />
                    ) : (
                      <rect
                        x={plotLeft}
                        y={barY + 1}
                        width={3}
                        height={axisBarH - 2}
                        rx={1.5}
                        fill="var(--border-strong)"
                      />
                    )}

                    {/* Right-Aligned Value Readout */}
                    <text
                      x={axisSvgW - 4}
                      y={centerY + 3.5}
                      textAnchor="end"
                      fontSize="10.5"
                      fontWeight="600"
                      fill={valueFill}
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {row.redumpCount}/{safeRepeatThreshold}
                    </text>
                  </g>
                );
              })}

              {/* Dashed Threshold Rule + >=10px Callout Pill (Always Inside Plot) */}
              <g pointerEvents="none">
                <line
                  x1={thresholdX}
                  y1={plotTop - 5}
                  x2={thresholdX}
                  y2={plotBottom + 3}
                  stroke="var(--sem-danger-solid)"
                  strokeWidth="1.4"
                  strokeDasharray="3.5 2.5"
                />
                <rect
                  x={thresholdPillCx - thresholdPillW / 2}
                  y={2}
                  width={thresholdPillW}
                  height={17}
                  rx={8.5}
                  fill="var(--sem-danger-tint)"
                  stroke="var(--sem-danger-border)"
                  strokeWidth="1"
                />
                <text
                  x={thresholdPillCx}
                  y={13.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="600"
                  fill="var(--sem-danger-text)"
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {thresholdLabel}
                </text>
              </g>
            </svg>
          </div>

          {/* Part 2: Shared-Scale 7-Day Sparkline Rows */}
          <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[var(--text-primary)]">
                {t('近 7 日堆放趋势（各点同尺度）', '7-Day Clutter Trend (Shared Scale)')}
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                {summary.globalMaxDay > 0
                  ? t(`日峰值上限 ${summary.globalMaxDay} 次`, `Scale max ${summary.globalMaxDay} / d`)
                  : t('近 7 日暂无堆放', 'No clutter in 7d')}
              </span>
            </div>

            <div className="flex flex-col gap-2">
              {rows.map((row) => {
                const daily = row.dailyCounts;
                const rowPeakVal = Math.max(0, ...daily);
                const peakDayIdx = rowPeakVal > 0 ? daily.indexOf(rowPeakVal) : -1;
                const localizedName = spotLabel(row.spotName);
                const isSelected = activeSpotId === row.spotId;
                const isNext = nextSpotId === row.spotId;
                const activeDayIdx = activeDay?.spotId === row.spotId ? activeDay.dayIdx : null;
                const scaleDenom = Math.max(1, summary.globalMaxDay);

                // Pixel-exact tooltip placement above active bar (never overflows left/right edge)
                const tooltipPositionStyle: React.CSSProperties | undefined =
                  activeDayIdx === null
                    ? undefined
                    : activeDayIdx <= 1
                      ? { left: 0 }
                      : activeDayIdx >= 5
                        ? { right: 0 }
                        : { left: `${activeDayIdx * 20 + 10}px`, transform: 'translateX(-50%)' };

                const caretPositionStyle: React.CSSProperties | undefined =
                  activeDayIdx === null
                    ? undefined
                    : activeDayIdx === 0
                      ? { left: '6px' }
                      : activeDayIdx === 1
                        ? { left: '26px' }
                        : activeDayIdx === 5
                          ? { right: '26px' }
                          : activeDayIdx === 6
                            ? { right: '6px' }
                            : { left: '50%', transform: 'translateX(-50%) rotate(45deg)' };

                const rowHeaderInner = (
                  <>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 whitespace-nowrap rounded-[var(--radius-xs)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] shadow-[var(--elev-1)] tabular-nums">
                        {row.spotId}
                      </span>
                      <span className="truncate text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                        {localizedName}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        ×{row.locationCoeff}
                      </span>
                      {row.repeatDumping && (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--sem-warn-text)]">
                          {t('反复堆放', 'Repeat')}
                        </span>
                      )}
                      {isNext && (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--sem-brand-text)]">
                          {t('下一站', 'Next')}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                      <span
                        className={[
                          'rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold',
                          row.nextVisits >= 2
                            ? 'border border-[var(--sem-warn-border)] bg-[var(--sem-warn-tint)] text-[var(--sem-warn-text)]'
                            : 'bg-[var(--surface-card)] text-[var(--text-secondary)]',
                        ].join(' ')}
                        title={t(
                          row.nextVisits >= 2
                            ? '反复堆放点位：下一轮排最前，间隔巡查 2 次且停留时间加倍'
                            : '常规点位：每轮巡查 1 次',
                          row.nextVisits >= 2
                            ? 'Repeat-dumping spot: moved first, 2 interleaved visits & doubled dwell'
                            : 'Standard spot: 1 visit per round'
                        )}
                      >
                        {t(`下轮 ${row.nextVisits}×`, `${row.nextVisits}× / rd`)}
                      </span>
                      {onSelectSpot && (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)]" />
                      )}
                    </div>
                  </>
                );

                return (
                  <div
                    key={row.spotId}
                    className={[
                      'rounded-[var(--radius-md)] border p-2.5 transition-colors duration-150',
                      isSelected
                        ? 'border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] shadow-[inset_0_0_0_1px_var(--sem-brand-border)]'
                        : 'border-[var(--border-subtle)] bg-[var(--surface-sunken)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control)]',
                    ].join(' ')}
                  >
                    {/* Spot Row Header (separate interactive target from sparkline bars) */}
                    {onSelectSpot ? (
                      <button
                        type="button"
                        onClick={() => onSelectSpot(row.spotId)}
                        className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-xs)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sem-brand-solid)]"
                      >
                        {rowHeaderInner}
                      </button>
                    ) : (
                      <div className="flex items-center justify-between gap-2">{rowHeaderInner}</div>
                    )}

                    {/* Bottom Strip: Weekly Summary + Shared-Scale 7-Day Sparkline w/ Floating Popover */}
                    <div className="mt-2 flex items-end justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="truncate font-mono text-[11px] font-medium text-[var(--text-primary)] tabular-nums">
                          {peakDayIdx >= 0
                            ? t(
                                `周累计 ${row.totalBlocks} 次 · 峰值 ${weekdays[peakDayIdx]}`,
                                `${row.totalBlocks} / wk · Peak ${weekdays[peakDayIdx]}`
                              )
                            : t(
                                `周累计 ${row.totalBlocks} 次 · 暂无高峰`,
                                `${row.totalBlocks} / wk · No peak`
                              )}
                        </div>
                        <div className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                          {t(
                            `清了又堆：${row.redumpCount} / ${safeRepeatThreshold} 次`,
                            `Redumps: ${row.redumpCount} / ${safeRepeatThreshold}`
                          )}
                        </div>
                      </div>

                      {/* 7-Day Shared-Scale Sparkline + Anchored Hover/Focus Floating Tooltip */}
                      <div
                        className="relative shrink-0"
                        onMouseLeave={() =>
                          setActiveDay((prev) => (prev?.spotId === row.spotId ? null : prev))
                        }
                        onBlur={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setActiveDay((prev) => (prev?.spotId === row.spotId ? null : prev));
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {activeDayIdx !== null && (
                          <div
                            role="tooltip"
                            style={tooltipPositionStyle}
                            className="pointer-events-none absolute -top-1.5 z-20 -translate-y-full whitespace-nowrap rounded-[var(--radius-xs)] border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2 py-1 font-mono text-[11px] font-medium text-[var(--text-primary)] shadow-[var(--elev-3)] tabular-nums"
                          >
                            <span>{weekdays[activeDayIdx]}</span>
                            <span className="mx-1 text-[var(--text-muted)]">·</span>
                            <span className="font-semibold text-[var(--sem-brand-text)]">
                              {t(`${daily[activeDayIdx]} 次`, `${daily[activeDayIdx]} events`)}
                            </span>
                            <span
                              aria-hidden="true"
                              style={caretPositionStyle}
                              className={[
                                'absolute top-full -mt-[4px] h-2 w-2 border-b border-r border-[var(--border-strong)] bg-[var(--surface-elevated)]',
                                activeDayIdx <= 1 || activeDayIdx >= 5 ? 'rotate-45' : '',
                              ].join(' ')}
                            />
                          </div>
                        )}

                        <svg
                          viewBox="0 0 140 42"
                          className="block h-[42px] w-[140px] shrink-0 overflow-visible select-none"
                          role="group"
                          aria-label={t(
                            `${row.spotId} 周一至周日堆放趋势（同尺度）`,
                            `7-day clutter trend Monday to Sunday for ${row.spotId} (shared scale)`
                          )}
                        >
                          {/* Crisp 1px Baseline Rule */}
                          <line
                            x1={2}
                            y1={26}
                            x2={138}
                            y2={26}
                            stroke="var(--border-strong)"
                            strokeWidth="1"
                          />

                          {daily.map((count, idx) => {
                            const slotX = idx * 20;
                            const barX = slotX + 5;
                            const maxBarH = 22;
                            const barH =
                              count > 0
                                ? Math.max(3, Math.round((count / scaleDenom) * maxBarH))
                                : 2;
                            const barY = 26 - barH;
                            const isActive = activeDayIdx === idx;
                            const isGlobalPeak =
                              count > 0 && summary.globalMaxDay > 0 && count === summary.globalMaxDay;
                            const isRowPeak = count > 0 && idx === peakDayIdx;

                            const barFill = isActive
                              ? 'var(--sem-brand-solid)'
                              : isGlobalPeak
                                ? 'var(--sem-danger-solid)'
                                : isRowPeak
                                  ? 'var(--sem-warn-solid)'
                                  : count > 0
                                    ? 'var(--text-muted)'
                                    : 'var(--border-subtle)';

                            const labelFill = isActive
                              ? 'var(--sem-brand-text)'
                              : isGlobalPeak
                                ? 'var(--sem-danger-text)'
                                : isRowPeak
                                  ? 'var(--text-primary)'
                                  : 'var(--text-secondary)';

                            return (
                              <g
                                key={WEEKDAYS_EN[idx]}
                                role="button"
                                tabIndex={0}
                                aria-pressed={isActive}
                                aria-label={t(
                                  `${row.spotId} ${weekdays[idx]}：${count} 次堆放`,
                                  `${row.spotId} ${weekdays[idx]}: ${count} events`
                                )}
                                onMouseEnter={() =>
                                  setActiveDay({ spotId: row.spotId, dayIdx: idx })
                                }
                                onFocus={() => setActiveDay({ spotId: row.spotId, dayIdx: idx })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveDay((prev) =>
                                    prev && prev.spotId === row.spotId && prev.dayIdx === idx
                                      ? null
                                      : { spotId: row.spotId, dayIdx: idx }
                                  );
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setActiveDay((prev) =>
                                      prev && prev.spotId === row.spotId && prev.dayIdx === idx
                                        ? null
                                        : { spotId: row.spotId, dayIdx: idx }
                                    );
                                  } else if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setActiveDay(null);
                                  }
                                }}
                                className="cursor-pointer focus-visible:outline-none"
                              >
                                {/* Full-Slot Hit Target & Active Tint Column */}
                                <rect
                                  x={slotX + 1}
                                  y={1}
                                  width={18}
                                  height={40}
                                  rx={5}
                                  fill={isActive ? 'var(--sem-brand-tint)' : 'transparent'}
                                  stroke={isActive ? 'var(--sem-brand-border)' : 'none'}
                                  strokeWidth={isActive ? '1' : '0'}
                                />
                                {/* Shared-Scale Bar */}
                                <rect
                                  x={barX}
                                  y={barY}
                                  width={10}
                                  height={barH}
                                  rx={count > 0 ? 3 : 1}
                                  fill={barFill}
                                  style={{ transition: 'fill 150ms ease' }}
                                />
                                {/* >=10px High-Contrast Weekday Tick */}
                                <text
                                  x={slotX + 10}
                                  y={38}
                                  textAnchor="middle"
                                  fontSize="10"
                                  fontWeight={isActive || isRowPeak ? '600' : '500'}
                                  fill={labelFill}
                                  style={{
                                    fontFamily:
                                      locale === 'zh' ? 'var(--font-sans)' : 'var(--font-mono)',
                                  }}
                                >
                                  {weekdaysShort[idx]}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Self-Adjustment Decision Callout (Factual, Zero PR Hype) */}
      {summary.topRow && (
        <div className="rounded-[var(--radius-md)] border border-[var(--sem-brand-border)] bg-[var(--sem-brand-tint)] p-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-card)] text-[var(--sem-brand-text)] shadow-[var(--elev-1)]">
              <Lightbulb className="h-3.5 w-3.5" strokeWidth={2.2} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {summary.topRow.repeatDumping
                  ? t(
                      `自动重点关注：${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}（反复堆放）`,
                      `Auto-Prioritized: ${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)} (Repeat Dumping)`
                    )
                  : t(
                      `最高堆放压力：${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}`,
                      `Highest Pressure Spot: ${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}`
                    )}
              </div>
              <p className="mt-0.5 text-[11px] leading-[1.55] text-[var(--text-secondary)]">
                {summary.topRow.repeatDumping
                  ? t(
                      `该点位已累计“清了又堆” ${summary.topRow.redumpCount} 次（达到 ≥${safeRepeatThreshold} 次门槛）。系统已将其自动排至下一轮巡查最前，单轮间隔巡查 2 次并加倍停留时间，便于物业优先复核。`,
                      `Logged ${summary.topRow.redumpCount} clear-and-redump cycles (≥${safeRepeatThreshold} threshold). Automatically scheduled first next round with 2 interleaved visits and doubled dwell for priority follow-up.`
                    )
                  : t(
                      `当前各点位按常规频次巡查；一旦任意点位“清了又堆”累计达到 ${safeRepeatThreshold} 次，系统将自动标记“反复堆放”并将其排至下一轮最前（单轮间隔 2 次）。`,
                      `All spots currently run on standard cadence. Once any spot reaches ${safeRepeatThreshold} clear-and-redump cycles, it is flagged Repeat Dumping and auto-scheduled first next round (2 interleaved visits).`
                    )}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export const WeeklyHotspotChart = React.memo(WeeklyHotspotChartInner);
WeeklyHotspotChart.displayName = 'WeeklyHotspotChart';

export default WeeklyHotspotChart;
