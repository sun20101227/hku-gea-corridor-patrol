import { useMemo, useState } from 'react';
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
import type { PresetSpot, WeeklyHotspot } from '../types/sentinel';

export interface WeeklyHotspotChartProps {
  hotspots: WeeklyHotspot[];
  presets?: PresetSpot[];
  patrolSchedule?: string[];
  nextSpotId?: string;
  repeatThreshold?: number;
  patrolRound?: number;
  activeSpotId?: string;
  onSelectSpot?: (spotId: string) => void;
}

const WEEKDAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEKDAYS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
const WEEKDAYS_SHORT_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const WEEKDAYS_SHORT_ZH = ['一', '二', '三', '四', '五', '六', '日'] as const;

function normalizeDailyCounts(counts: number[] | undefined): number[] {
  const safe = Array.isArray(counts) ? counts.slice(0, 7) : [];
  while (safe.length < 7) {
    safe.push(0);
  }
  return safe.map((n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0));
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

export function WeeklyHotspotChart({
  hotspots,
  presets = [],
  patrolSchedule = [],
  nextSpotId,
  repeatThreshold = 2,
  patrolRound = 1,
  activeSpotId,
  onSelectSpot,
}: WeeklyHotspotChartProps) {
  const { locale, t, spotLabel } = useLocale();
  const [hoveredDay, setHoveredDay] = useState<{
    spotId: string;
    dayIdx: number;
  } | null>(null);

  const weekdays = locale === 'zh' ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const weekdaysShort = locale === 'zh' ? WEEKDAYS_SHORT_ZH : WEEKDAYS_SHORT_EN;

  const scheduleCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of patrolSchedule) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [patrolSchedule]);

  const rows = useMemo<UnifiedSpotHistoryRow[]>(() => {
    const hotspotById = new Map<string, WeeklyHotspot>();
    for (const h of hotspots) {
      hotspotById.set(h.spot_id, h);
    }

    if (presets.length > 0) {
      return presets.map((preset) => {
        const matched = hotspotById.get(preset.id);
        const redumpCount = Math.max(0, preset.redump_count ?? 0);
        const repeatDumping = Boolean(preset.repeat_dumping) || redumpCount >= repeatThreshold;
        const scheduledVisits =
          scheduleCountMap.get(preset.id) ?? (repeatDumping ? 2 : 1);
        return {
          spotId: preset.id,
          spotName: preset.name,
          floor: preset.floor,
          locationCoeff: preset.location_coeff ?? (preset.id === 'C' ? 1 : 3),
          arucoId: preset.aruco_id,
          redumpCount,
          repeatDumping,
          nextVisits: scheduledVisits,
          totalBlocks: matched?.total_blocks ?? Math.max(redumpCount, 0),
          flammableBlocks: matched?.ebike_blocks ?? 0,
          avgDurationMin: matched?.avg_duration_min ?? 0,
          dailyCounts: normalizeDailyCounts(matched?.daily_counts),
          isSimulated: matched?.is_simulated ?? true,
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
      nextVisits: 1,
      totalBlocks: Math.max(0, h.total_blocks),
      flammableBlocks: Math.max(0, h.ebike_blocks),
      avgDurationMin: Math.max(0, h.avg_duration_min),
      dailyCounts: normalizeDailyCounts(h.daily_counts),
      isSimulated: h.is_simulated,
    }));
  }, [presets, hotspots, repeatThreshold, scheduleCountMap]);

  const summary = useMemo(() => {
    const hasSimulated =
      hotspots.length > 0
        ? hotspots.some((h) => h.is_simulated)
        : rows.some((r) => r.isSimulated);
    const repeatSpotCount = rows.filter((r) => r.repeatDumping).length;
    const totalRedumps = rows.reduce((acc, r) => acc + r.redumpCount, 0);
    const maxRedumpScale = Math.max(repeatThreshold, ...rows.map((r) => r.redumpCount), 2);

    // Highest-pressure spot: prioritize repeat_dumping, then redumpCount, then totalBlocks
    let topRow: UnifiedSpotHistoryRow | null = null;
    for (const row of rows) {
      if (!topRow) {
        topRow = row;
        continue;
      }
      const rowScore =
        (row.repeatDumping ? 100 : 0) + row.redumpCount * 20 + row.flammableBlocks * 2 + row.totalBlocks;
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
      hasSimulated,
      repeatSpotCount,
      totalRedumps,
      maxRedumpScale,
      topRow,
    };
  }, [rows, hotspots, repeatThreshold]);

  const effectiveSchedule = useMemo(() => {
    if (patrolSchedule.length > 0) return patrolSchedule;
    const list: string[] = [];
    const repeats = rows.filter((r) => r.repeatDumping);
    const normals = rows.filter((r) => !r.repeatDumping);
    for (const r of repeats) {
      list.push(r.spotId, r.spotId);
    }
    for (const n of normals) {
      list.push(n.spotId);
    }
    return list;
  }, [patrolSchedule, rows]);

  return (
    <section
      className="flex flex-col gap-3"
      aria-label={t('点位历史与反复堆放调度', 'Spot History and Repeat-Dumping Schedule')}
    >
      {/* Header + Honest Provenance Pill */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('历史与反复堆放调度', 'History & Repeat-Dumping')}
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            {t(
              '按“清了又堆”历史自动重排下一轮巡查顺序与频次',
              'Auto-adjusts next-round order & visit cadence from clear-and-redump history',
            )}
          </p>
        </div>

        {summary.hasSimulated ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#5856D6]/22 bg-[#5856D6]/[0.09] px-2 py-0.5 text-[10px] font-medium text-[#4340B8] dark:border-[#5E5CE6]/30 dark:bg-[#5E5CE6]/[0.16] dark:text-[#A5A3FF]"
            title={t(
              '诚实说明：当前为流程集成仿真数据（用于验证排程与复堆统计，不代表真实模型准确率或真实楼栋实测），接入实机后自动切换为实测日志。',
              'Honesty notice: Integration simulation data (verifies ranking & scheduling flow only — not real model accuracy or building stats); switches automatically on live hardware.',
            )}
          >
            <Info className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span>{t('集成仿真（非准确率）', 'Integration Sim (Not Accuracy)')}</span>
          </span>
        ) : (
          <span
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#34C759]/25 bg-[#34C759]/[0.10] px-2 py-0.5 text-[10px] font-medium text-[#1E7F34] dark:border-[#30D158]/30 dark:bg-[#30D158]/[0.16] dark:text-[#4CD964]"
          >
            <Radio className="h-3 w-3 shrink-0" strokeWidth={2.2} />
            <span>{t('实测日志数据', 'Live Logged Data')}</span>
          </span>
        )}
      </div>

      {/* 3-Cell Summary Strip */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
            <RotateCw className="h-2.5 w-2.5 shrink-0 text-[#0071E3] dark:text-[#0A84FF]" strokeWidth={2.2} />
            <span>{t('当前轮次', 'Round')}</span>
          </div>
          <div className="mt-0.5 flex items-baseline justify-between">
            <span className="font-mono text-[18px] font-semibold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums">
              R{patrolRound}
            </span>
            {nextSpotId && (
              <span className="font-mono text-[10px] font-semibold text-[#0071E3] dark:text-[#409CFF]">
                {t(`下:${nextSpotId}`, `→ ${nextSpotId}`)}
              </span>
            )}
          </div>
        </div>

        <div
          className={[
            'rounded-[15px] border px-2.5 py-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)]',
            summary.repeatSpotCount > 0
              ? 'border-[#FF9500]/28 bg-[#FF9500]/[0.06] dark:border-[#FF9F0A]/32 dark:bg-[#FF9F0A]/[0.10]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]',
          ].join(' ')}
        >
          <div className="flex items-center gap-1 text-[10px] font-medium text-[#B25000] dark:text-[#FFB340]">
            <Repeat className="h-2.5 w-2.5 shrink-0" strokeWidth={2.2} />
            <span>{t('反复堆放', 'Repeat')}</span>
          </div>
          <div className="mt-0.5 flex items-baseline justify-between">
            <span className="font-mono text-[18px] font-semibold tracking-[-0.03em] text-[#B25000] tabular-nums dark:text-[#FFB340]">
              {summary.repeatSpotCount}
            </span>
            <span className="font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
              ≥{repeatThreshold}{t('次', '×')}
            </span>
          </div>
        </div>

        <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
            <Clock className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
            <span>{t('清了又堆', 'Redumps')}</span>
          </div>
          <div className="mt-0.5 flex items-baseline justify-between">
            <span className="font-mono text-[18px] font-semibold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums">
              {summary.totalRedumps}
            </span>
            <span className="text-[10px] text-[var(--text-muted)]">
              {t('次', 'cnt')}
            </span>
          </div>
        </div>
      </div>

      {/* Self-Adjusting Next-Round Patrol Queue Banner */}
      {effectiveSchedule.length > 0 && (
        <div className="rounded-[16px] border border-[#0071E3]/18 bg-[#0071E3]/[0.045] px-3 py-2.5 dark:border-[#0A84FF]/24 dark:bg-[#0A84FF]/[0.09]">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
              <Navigation className="h-3 w-3 text-[#0071E3] dark:text-[#409CFF]" strokeWidth={2.2} />
              <span>{t('下一轮自动巡查排程', 'Next-Round Auto Schedule')}</span>
            </span>
            <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
              {repeatThreshold === 2
                ? t('演示门槛 ≥2 次（部署 7 天 ≥3 次）', 'Demo ≥2× (Deploy ≥3× / 7d)')
                : t('部署门槛 7 天 ≥3 次', 'Deploy threshold ≥3× / 7d')}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1">
            {effectiveSchedule.map((spotId, idx) => {
              const row = rows.find((r) => r.spotId === spotId);
              const isNext = idx === 0 || spotId === nextSpotId;
              const isRepeat = Boolean(row?.repeatDumping);
              return (
                <div key={`${spotId}-${idx}`} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectSpot?.(spotId)}
                    className={[
                      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold transition-transform active:scale-[0.96]',
                      isRepeat
                        ? 'border-[#FF9500]/35 bg-[#FF9500]/[0.14] text-[#B25000] dark:border-[#FF9F0A]/40 dark:bg-[#FF9F0A]/[0.20] dark:text-[#FFB340]'
                        : isNext
                          ? 'border-[#0071E3]/35 bg-[#0071E3]/[0.14] text-[#0071E3] dark:border-[#0A84FF]/40 dark:bg-[#0A84FF]/[0.22] dark:text-[#409CFF]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
                    ].join(' ')}
                  >
                    <span>{spotId}</span>
                    {idx === 0 && (
                      <span className="font-sans text-[9px] font-medium">
                        {t('首检', '1st')}
                      </span>
                    )}
                  </button>
                  {idx < effectiveSchedule.length - 1 && (
                    <ArrowRight className="h-2.5 w-2.5 text-[var(--text-muted)] opacity-60" />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Pure-SVG Repeat-Dumping & Weekly Trend Card */}
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-6 py-10 text-center">
          <Sparkles className="h-6 w-6 text-[var(--text-muted)] opacity-60" strokeWidth={1.7} />
          <p className="mt-2.5 text-[13px] font-medium text-[var(--text-primary)]">
            {t('暂无点位历史记录', 'No spot history yet')}
          </p>
        </div>
      ) : (
        <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_10px_24px_-12px_rgba(0,0,0,0.06)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.35),0_12px_28px_-12px_rgba(0,0,0,0.5)]">
          {/* Legend */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2 text-[10.5px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#FF3B30] dark:bg-[#FF453A]" />
                <span>{t('已达反复堆放', 'Repeat Triggered')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#FF9500] dark:bg-[#FF9F0A]" />
                <span>{t('清了又堆进度', 'Redump Count')}</span>
              </span>
            </div>
            <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
              {t('下一轮频次', 'Next Visits')}
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            {rows.map((row) => {
              const svgW = 240;
              const barH = 10;
              const barY = 3;
              const filledW =
                row.redumpCount > 0
                  ? Math.max(
                      18,
                      Math.min(svgW, (row.redumpCount / summary.maxRedumpScale) * svgW),
                    )
                  : 0;
              const thresholdX = Math.min(
                svgW - 2,
                (repeatThreshold / summary.maxRedumpScale) * svgW,
              );

              const daily = row.dailyCounts;
              const maxDay = Math.max(1, ...daily);
              const peakDayIdx = daily.indexOf(Math.max(...daily));
              const localizedName = spotLabel(row.spotName);
              const isSelected = activeSpotId === row.spotId;
              const isNext = nextSpotId === row.spotId;
              const activeDayHover =
                hoveredDay?.spotId === row.spotId ? hoveredDay.dayIdx : null;

              return (
                <div
                  key={row.spotId}
                  onClick={() => onSelectSpot?.(row.spotId)}
                  role={onSelectSpot ? 'button' : undefined}
                  tabIndex={onSelectSpot ? 0 : undefined}
                  onKeyDown={(e) => {
                    if (onSelectSpot && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onSelectSpot(row.spotId);
                    }
                  }}
                  className={[
                    'group rounded-[15px] border p-2.5 transition-all duration-150',
                    onSelectSpot ? 'cursor-pointer' : '',
                    isSelected
                      ? 'border-[#0071E3]/30 bg-[#0071E3]/[0.05] dark:border-[#0A84FF]/35 dark:bg-[#0A84FF]/[0.09]'
                      : 'border-transparent bg-[var(--bg-control)]/60 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-control)]',
                  ].join(' ')}
                >
                  {/* Row Header */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 whitespace-nowrap rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] shadow-[0_1px_1px_rgba(0,0,0,0.04)]">
                        {row.spotId}
                      </span>
                      <span className="truncate text-[12px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                        {localizedName}
                      </span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--bg-elevated)] px-1.5 py-[1px] font-mono text-[9.5px] text-[var(--text-muted)]">
                        ×{row.locationCoeff}
                      </span>
                      {row.repeatDumping && (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-[#FF3B30]/[0.12] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#D70015] dark:bg-[#FF453A]/[0.18] dark:text-[#FF6961]">
                          {t('反复堆放', 'Repeat')}
                        </span>
                      )}
                      {isNext && !row.repeatDumping && (
                        <span className="shrink-0 whitespace-nowrap rounded-full bg-[#0071E3]/[0.12] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#0071E3] dark:bg-[#0A84FF]/[0.18] dark:text-[#409CFF]">
                          {t('下一站', 'Next')}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                      <span
                        className={[
                          'rounded-full px-1.5 py-[1px] text-[10px] font-semibold',
                          row.nextVisits >= 2
                            ? 'bg-[#FF9500]/[0.14] text-[#B25000] dark:bg-[#FF9F0A]/[0.20] dark:text-[#FFB340]'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
                        ].join(' ')}
                        title={t(
                          row.nextVisits >= 2
                            ? '反复堆放点位：下一轮排最前，巡查 2 次且停留时间加倍'
                            : '常规点位：每轮巡查 1 次',
                          row.nextVisits >= 2
                            ? 'Repeat-dumping spot: moved first, 2 visits & doubled dwell'
                            : 'Standard spot: 1 visit per round',
                        )}
                      >
                        {t(`下轮 ×${row.nextVisits}`, `×${row.nextVisits} / rd`)}
                      </span>
                      {onSelectSpot && (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] opacity-55 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" />
                      )}
                    </div>
                  </div>

                  {/* Pure-SVG Clear-and-Redump Progress Bar toward Threshold */}
                  <div className="mt-2">
                    <svg
                      viewBox={`0 0 ${svgW} 16`}
                      className="h-4 w-full overflow-visible"
                      role="img"
                      aria-label={t(
                        `${localizedName}：清了又堆 ${row.redumpCount} 次（门槛 ${repeatThreshold} 次），下一轮巡查 ${row.nextVisits} 次`,
                        `${localizedName}: ${row.redumpCount} clear-and-redumps (threshold ${repeatThreshold}), ${row.nextVisits} visits next round`,
                      )}
                    >
                      <defs>
                        <linearGradient
                          id={`redump-hot-${row.spotId}`}
                          x1="0%"
                          y1="0%"
                          x2="100%"
                          y2="0%"
                        >
                          <stop offset="0%" stopColor="#FF3B30" />
                          <stop offset="100%" stopColor="#FF6961" />
                        </linearGradient>
                        <linearGradient
                          id={`redump-warn-${row.spotId}`}
                          x1="0%"
                          y1="0%"
                          x2="100%"
                          y2="0%"
                        >
                          <stop offset="0%" stopColor="#FF9500" />
                          <stop offset="100%" stopColor="#FFB340" />
                        </linearGradient>
                      </defs>

                      <rect
                        x="0"
                        y={barY}
                        width={svgW}
                        height={barH}
                        rx="5"
                        fill="rgba(118, 118, 128, 0.14)"
                      />

                      {filledW > 0 && (
                        <rect
                          x="0"
                          y={barY}
                          width={filledW}
                          height={barH}
                          rx="5"
                          fill={
                            row.repeatDumping
                              ? `url(#redump-hot-${row.spotId})`
                              : `url(#redump-warn-${row.spotId})`
                          }
                        />
                      )}

                      {/* Threshold marker hairline */}
                      <line
                        x1={thresholdX}
                        y1={1}
                        x2={thresholdX}
                        y2={15}
                        stroke="#FF3B30"
                        strokeOpacity="0.65"
                        strokeWidth="1.25"
                        strokeDasharray="2 2"
                      />
                    </svg>
                  </div>

                  {/* Bottom strip: Clear->Redump count + 7-Day Sparkline */}
                  <div className="mt-1.5 flex items-end justify-between gap-2">
                    <div className="flex flex-col gap-0.5">
                      <div className="font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                        {t(
                          `清了又堆：${row.redumpCount} / ${repeatThreshold} 次`,
                          `Redumps: ${row.redumpCount} / ${repeatThreshold}`,
                        )}
                      </div>
                      <div className="font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
                        {activeDayHover !== null ? (
                          <span className="font-medium text-[#0071E3] dark:text-[#409CFF]">
                            {t(
                              `${weekdays[activeDayHover]}：${daily[activeDayHover]} 次堆放`,
                              `${weekdays[activeDayHover]}: ${daily[activeDayHover]} events`,
                            )}
                          </span>
                        ) : (
                          <span>
                            {t(
                              `周累计 ${row.totalBlocks} 次 · 峰值 ${weekdays[peakDayIdx]}`,
                              `${row.totalBlocks} wk · Peak ${weekdays[peakDayIdx]}`,
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 7-Day Sparkline Micro-Bars */}
                    <svg
                      viewBox="0 0 112 34"
                      className="h-[32px] w-[108px] shrink-0 overflow-visible"
                      role="img"
                      aria-label={t(
                        `${row.spotId} 周一至周日堆放趋势`,
                        `7-day clutter trend Monday to Sunday for ${row.spotId}`,
                      )}
                      onMouseLeave={() => setHoveredDay(null)}
                    >
                      {daily.map((count, idx) => {
                        const x = idx * 16 + 3;
                        const maxBarH = 19;
                        const h =
                          count > 0
                            ? Math.max(4, Math.round((count / maxDay) * maxBarH))
                            : 2.5;
                        const y = 20 - h;
                        const isPeakDay = idx === peakDayIdx && count > 0;
                        const isHovered = activeDayHover === idx;
                        const fill = isHovered
                          ? '#0071E3'
                          : isPeakDay
                            ? '#FF3B30'
                            : count > 0
                              ? 'rgba(118, 118, 128, 0.45)'
                              : 'rgba(118, 118, 128, 0.16)';

                        return (
                          <g
                            key={WEEKDAYS_EN[idx]}
                            onMouseEnter={() =>
                              setHoveredDay({ spotId: row.spotId, dayIdx: idx })
                            }
                            className="cursor-pointer"
                          >
                            <rect x={x - 3} y={0} width={14} height={34} fill="transparent" />
                            <rect
                              x={x}
                              y={y}
                              width={8}
                              height={h}
                              rx={4}
                              fill={fill}
                              className="transition-all duration-150"
                            />
                            <text
                              x={x + 4}
                              y={31}
                              textAnchor="middle"
                              fontSize="8"
                              fontWeight={isHovered || isPeakDay ? '600' : '500'}
                              fill={
                                isHovered
                                  ? '#0071E3'
                                  : isPeakDay
                                    ? '#FF3B30'
                                    : 'currentColor'
                              }
                              fillOpacity={isHovered || isPeakDay ? '1' : '0.5'}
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
              );
            })}
          </div>
        </div>
      )}

      {/* Self-Adjustment Decision Callout */}
      {summary.topRow && (
        <div className="rounded-[18px] border border-[#0071E3]/18 bg-[#0071E3]/[0.055] p-3 dark:border-[#0A84FF]/24 dark:bg-[#0A84FF]/[0.10]">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#0071E3]/[0.12] text-[#0071E3] dark:bg-[#0A84FF]/[0.20] dark:text-[#409CFF]">
              <Lightbulb className="h-3.5 w-3.5" strokeWidth={2.2} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[11.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {summary.topRow.repeatDumping
                  ? t(
                      `自动重点关注：${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}（反复堆放）`,
                      `Auto-Prioritized: ${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)} (Repeat Dumping)`,
                    )
                  : t(
                      `最高堆放压力：${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}`,
                      `Highest Pressure Spot: ${summary.topRow.spotId} · ${spotLabel(summary.topRow.spotName)}`,
                    )}
              </div>
              <p className="mt-0.5 text-[11px] leading-[1.52] text-[var(--text-secondary)]">
                {summary.topRow.repeatDumping
                  ? t(
                      `该点位已触发“清了又堆” ${summary.topRow.redumpCount} 次（达到 ≥${repeatThreshold} 次门槛）。系统已将其自动移至下一轮巡查最前、单轮看 2 次并加倍停留时间，帮助物业精准盯防顽固复堆区域。`,
                      `Logged ${summary.topRow.redumpCount} clear-and-redump cycles (≥${repeatThreshold} threshold). Automatically moved to the front of next round with 2 visits and doubled dwell so property staff target persistent repeat-dumping spots.`,
                    )
                  : t(
                      `当前各点位按常规频次轮巡；一旦任意点位“清了又堆”累计达到 ${repeatThreshold} 次，系统将自动打标“反复堆放”并将其排至下一轮最前（单轮双检）。`,
                      `All spots currently run on standard cadence. Once any spot hits ${repeatThreshold} clear-and-redump cycles, it is flagged Repeat Dumping and auto-scheduled first for 2× visits next round.`,
                    )}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default WeeklyHotspotChart;
