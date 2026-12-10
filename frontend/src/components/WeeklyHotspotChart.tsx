import React, { useMemo, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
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
 * Truncates long custom spot labels proportionally to the SVG left typographic column (~66px)
 * while keeping standard A/B/C labels ("楼梯口", "出口门前", "走廊尽头", "Stairwell", "Fire Exit", "Corridor End") intact.
 */
function fitSvgSpotLabel(label: string, maxUnits = 7.4): string {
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

/**
 * Horizontal bar SVG path with square left edge flush on the x-axis and 2px-rounded right cap.
 */
function rightRoundedBarPath(x: number, y: number, w: number, h: number, r = 2): string {
  if (w <= 0 || h <= 0) return '';
  const cr = Math.min(r, w, h / 2);
  const x2 = x + w;
  const y2 = y + h;
  return [
    `M ${x} ${y}`,
    `H ${x2 - cr}`,
    `A ${cr} ${cr} 0 0 1 ${x2} ${y + cr}`,
    `V ${y2 - cr}`,
    `A ${cr} ${cr} 0 0 1 ${x2 - cr} ${y2}`,
    `H ${x}`,
    'Z',
  ].join(' ');
}

/**
 * Vertical sparkline bar SVG path seated flush on the flat baseline with 2px-rounded top corners.
 */
function topRoundedBarPath(x: number, baselineY: number, w: number, h: number, r = 2): string {
  if (w <= 0 || h <= 0) return '';
  const y = baselineY - h;
  const cr = Math.min(r, w / 2, h);
  const x2 = x + w;
  return [
    `M ${x} ${baselineY}`,
    `V ${y + cr}`,
    `A ${cr} ${cr} 0 0 1 ${x + cr} ${y}`,
    `H ${x2 - cr}`,
    `A ${cr} ${cr} 0 0 1 ${x2} ${y + cr}`,
    `V ${baselineY}`,
    'Z',
  ].join(' ');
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

interface ScrubTarget {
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
  const [scrubDay, setScrubDay] = useState<ScrubTarget | null>(null);
  const [hoveredAxisSpot, setHoveredAxisSpot] = useState<string | null>(null);
  const [focusedAxisSpot, setFocusedAxisSpot] = useState<string | null>(null);

  const safeRepeatThreshold = Math.max(
    1,
    Math.round(Number.isFinite(repeatThreshold) ? repeatThreshold : 2)
  );

  const weekdays = locale === 'zh' ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const weekdaysShort = locale === 'zh' ? WEEKDAYS_SHORT_ZH : WEEKDAYS_SHORT_EN;

  // Step 1: Build base rows without nextVisits so fallback schedule computes exact interleaved visit counts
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

  // Step 2: Interleaved schedule matching backend (B -> A -> B -> C, never consecutive B -> B)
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

  // Step 3: Enrich rows with scheduled next-round visits
  const rows = useMemo<UnifiedSpotHistoryRow[]>(
    () =>
      baseRows.map((row) => ({
        ...row,
        nextVisits: scheduleCountMap.get(row.spotId) ?? (row.repeatDumping ? 2 : 1),
      })),
    [baseRows, scheduleCountMap]
  );

  // Resolve ONE unambiguous index for the upcoming nextSpotId step in effectiveSchedule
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
    // Honest Provenance Truth: live_hardware ALWAYS reports live telemetry even when hotspots is empty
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

    // Threshold vertical rule ALWAYS sits clearly inside the plot (never pinned at right edge)
    const maxRedumpScale = Math.max(safeRepeatThreshold + 1, ...rows.map((r) => r.redumpCount), 3);
    const axisTicks = buildAxisTicks(maxRedumpScale);

    // ONE shared global maxDay across all spots so 7-day sparklines are honestly comparable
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

  // Part 1 — Apple Health / Stripe Repeat-Dumping Axis SVG geometry
  const axisSvgW = 320;
  const plotLeft = 86;
  const plotRight = 282;
  const plotW = plotRight - plotLeft;
  const plotTop = 20;
  const axisRowH = 26;
  const axisBarH = 7;
  const plotBottom = plotTop + rows.length * axisRowH;
  const axisSvgH = plotBottom + 18;
  const thresholdX = plotLeft + (safeRepeatThreshold / summary.maxRedumpScale) * plotW;
  const thresholdLabel = t(`门槛 ≥${safeRepeatThreshold}`, `Limit ≥${safeRepeatThreshold}`);
  const thresholdLabelX = Math.max(plotLeft + 24, Math.min(axisSvgW - 24, thresholdX));

  return (
    <section
      className="flex flex-col"
      data-provenance={summary.isSimulated ? 'simulated' : 'live'}
      aria-label={t(
        `点位历史与反复堆放调度（${summary.isSimulated ? '集成仿真' : '实测日志'}）`,
        `Spot History and Repeat-Dumping Schedule (${summary.isSimulated ? 'Integration Sim' : 'Live Telemetry'})`
      )}
    >
      {/* 1. Unified Hairline 3-Col Metric Band (De-nested, matches OpsAnalytics) */}
      <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] border-b border-[var(--border-subtle)] pb-3 pt-1">
        {/* Current Round */}
        <div className="pr-2.5">
          <div className="type-micro text-[var(--text-muted)]">{t('当前轮次', 'Round')}</div>
          <div className="mt-1 flex items-baseline gap-1">
            <span
              className="num-display text-[22px] font-semibold leading-none tracking-[-0.03em] text-[var(--text-primary)]"
              aria-label={t(`第 ${patrolRound} 轮`, `Round ${patrolRound}`)}
            >
              {locale === 'zh' ? (
                <AnimatedNumber value={patrolRound} format={formatInt} />
              ) : (
                <>
                  R<AnimatedNumber value={patrolRound} format={formatInt} />
                </>
              )}
            </span>
            {locale === 'zh' && (
              <span className="text-[11px] text-[var(--text-muted)]">轮</span>
            )}
            {nextSpotId && (
              <span
                className="num-mono ml-0.5 text-[11px] font-medium text-[var(--text-dim)]"
                title={t(`下一站：点位 ${nextSpotId}`, `Next stop: Spot ${nextSpotId}`)}
              >
                →{nextSpotId}
              </span>
            )}
          </div>
        </div>

        {/* Repeat-Dumping Spots */}
        <div className="px-2.5">
          <div className="type-micro text-[var(--text-muted)]">{t('反复堆放', 'Repeat')}</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={summary.repeatSpotCount}
              format={formatInt}
              className={[
                'num-display text-[22px] font-semibold leading-none tracking-[-0.03em]',
                summary.repeatSpotCount > 0
                  ? 'text-[var(--sem-warn-text)]'
                  : 'text-[var(--text-muted)]',
              ].join(' ')}
            />
            <span className="num-mono text-[11px] text-[var(--text-dim)]">
              ≥{safeRepeatThreshold}
            </span>
          </div>
        </div>

        {/* Total Clear-and-Redump Cycles */}
        <div className="pl-2.5">
          <div className="type-micro text-[var(--text-muted)]">{t('清了又堆', 'Redumps')}</div>
          <div className="mt-1 flex items-baseline gap-1">
            <AnimatedNumber
              value={summary.totalRedumps}
              format={formatInt}
              className={[
                'num-display text-[22px] font-semibold leading-none tracking-[-0.03em]',
                summary.totalRedumps > 0
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)]',
              ].join(' ')}
            />
            <span className="text-[11px] text-[var(--text-dim)]">{t('次', 'cyc')}</span>
          </div>
        </div>
      </div>

      {/* 2. Architectural Railway Schedule Ribbon (Transparent hairline track) */}
      {effectiveSchedule.length > 0 && (
        <div className="border-b border-[var(--border-subtle)] py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="type-micro text-[var(--text-muted)]">
              {t('巡查排程', 'Patrol Route')}
            </span>
            <span className="text-[11px] text-[var(--text-dim)]">
              {safeRepeatThreshold === 2
                ? locale === 'zh' ? (
                    <>
                      演示 <span className="num-mono">≥2</span> 次 · 部署{' '}
                      <span className="num-mono">7</span> 天 <span className="num-mono">≥3</span> 次
                    </>
                  ) : (
                    <>
                      Demo <span className="num-mono">≥2×</span> · Deploy{' '}
                      <span className="num-mono">≥3× / 7d</span>
                    </>
                  )
                : locale === 'zh' ? (
                    <>
                      部署 <span className="num-mono">7</span> 天{' '}
                      <span className="num-mono">≥{safeRepeatThreshold}</span> 次
                    </>
                  ) : (
                    <>
                      Deploy <span className="num-mono">≥{safeRepeatThreshold}× / 7d</span>
                    </>
                  )}
            </span>
          </div>

          <div
            className="mt-2.5 flex flex-wrap items-start gap-y-2"
            role="list"
            aria-label={t('巡查点位顺序', 'Patrol spot sequence')}
          >
            {effectiveSchedule.map((spotId, idx) => {
              const row = rows.find((r) => r.spotId === spotId);
              const isFirst = idx === 0;
              const isLiveNext = idx === activeNextScheduleIdx;
              const isRepeat = Boolean(row?.repeatDumping);
              const localized = row ? spotLabel(row.spotName) : spotId;

              return (
                <div
                  key={`${spotId}-${idx}`}
                  role="listitem"
                  className="inline-flex items-start"
                >
                  <div className="flex flex-col items-center">
                    <button
                      type="button"
                      onClick={() => onSelectSpot?.(spotId)}
                      disabled={!onSelectSpot}
                      className={[
                        'apple-press inline-flex h-7 min-w-[28px] items-center justify-center rounded-full border px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                        onSelectSpot
                          ? 'cursor-pointer hover:shadow-[var(--elev-1)]'
                          : 'cursor-default',
                        isLiveNext
                          ? 'border-[var(--sem-brand-solid)] bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[inset_0_0_0_1px_var(--sem-brand-solid)]'
                          : 'border-[var(--border-strong)] bg-transparent text-[var(--text-secondary)] hover:border-[var(--text-primary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]',
                      ].join(' ')}
                      title={t(
                        `${spotId} ${localized}${isFirst ? ' · 本轮首检' : ''}${isLiveNext ? ' · 当前下一站' : ''}${isRepeat ? ' · 反复堆放间隔双检' : ''}`,
                        `${spotId} ${localized}${isFirst ? ' · Cycle 1st stop' : ''}${isLiveNext ? ' · Live next stop' : ''}${isRepeat ? ' · Repeat-dumping 2× interleaved' : ''}`
                      )}
                    >
                      <span className="num-mono text-[12px] font-semibold leading-none">
                        {spotId}
                      </span>
                      {isRepeat && (
                        <sup className="num-mono ml-0.5 -top-0.5 text-[9.5px] font-semibold leading-none text-[var(--sem-warn-text)]">
                          2×
                        </sup>
                      )}
                    </button>

                    <span className="mt-1 h-3.5 text-[10px] leading-[14px]">
                      {isLiveNext && isFirst ? (
                        <span className="font-medium text-[var(--sem-brand-text)]">
                          {t('首·下站', '1st·Next')}
                        </span>
                      ) : isLiveNext ? (
                        <span className="font-medium text-[var(--sem-brand-text)]">
                          {t('下一站', 'Next')}
                        </span>
                      ) : isFirst ? (
                        <span className="text-[var(--text-dim)]">{t('首检', '1st')}</span>
                      ) : null}
                    </span>
                  </div>

                  {idx < effectiveSchedule.length - 1 && (
                    <span
                      aria-hidden="true"
                      className="mx-1 mt-[13.5px] flex items-center"
                    >
                      <span className="h-px w-4 bg-[var(--border-strong)]" />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Main Pure-SVG Repeat-Dumping Axis + Shared-Scale 7-Day Sparklines */}
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center border-b border-[var(--border-subtle)] px-6 py-10 text-center">
          <Sparkles className="h-5 w-5 text-[var(--text-dim)]" strokeWidth={1.7} />
          <p className="mt-2 text-[13px] font-medium text-[var(--text-secondary)]">
            {t('暂无点位历史记录', 'No spot history yet')}
          </p>
        </div>
      ) : (
        <>
          {/* Part 1 — Apple Health / Stripe Flat Axis SVG */}
          <div className="border-b border-[var(--border-subtle)] py-3">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <span className="type-micro text-[var(--text-muted)]">
                {t('清了又堆进度', 'Redump Progress')}
              </span>
              <div className="flex items-center gap-3 text-[11px] text-[var(--text-dim)]">
                <span className="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-[1px] bg-[var(--sem-danger-solid)]"
                  />
                  <span>{t('已达复堆', 'Repeat')}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-[1px] bg-[var(--sem-warn-solid)]"
                  />
                  <span>{t('累计', 'Count')}</span>
                </span>
              </div>
            </div>

            <svg
              viewBox={`0 0 ${axisSvgW} ${axisSvgH}`}
              className="block h-auto w-full overflow-visible select-none"
              role="img"
              onMouseLeave={() => setHoveredAxisSpot(null)}
              aria-label={t(
                `各点位清了又堆对比图，门槛 ${safeRepeatThreshold} 次，横轴刻度 0 至 ${summary.maxRedumpScale} 次`,
                `Clear-and-redump comparison chart across spots, threshold ${safeRepeatThreshold}, axis 0 to ${summary.maxRedumpScale}`
              )}
            >
              {/* Crisp 0.5px Vertical Gridlines & Bottom Numeric Ticks (zero 4px tick stubs) */}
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
                      strokeWidth={isZero ? '0.75' : '0.5'}
                    />
                    <text
                      x={tx}
                      y={plotBottom + 14}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight={tick === safeRepeatThreshold ? '600' : '400'}
                      fill={
                        tick === safeRepeatThreshold
                          ? 'var(--sem-danger-text)'
                          : 'var(--text-dim)'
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

              {/* Subtle Bottom Axis Rule */}
              <line
                x1={plotLeft}
                y1={plotBottom}
                x2={plotRight}
                y2={plotBottom}
                stroke="var(--border-subtle)"
                strokeWidth="0.75"
              />

              {/* Spot Horizontal Bars (Clean typographic left column, 7px square-left/2px-right bars, honest empty zero) */}
              {rows.map((row, idx) => {
                const rowY = plotTop + idx * axisRowH;
                const barY = rowY + (axisRowH - axisBarH) / 2;
                const centerY = rowY + axisRowH / 2;
                const localizedName = spotLabel(row.spotName);
                const shortName = fitSvgSpotLabel(localizedName);
                const isSelected = activeSpotId === row.spotId;
                const isAxisFocused = focusedAxisSpot === row.spotId;
                const activeAxisHover = hoveredAxisSpot ?? focusedAxisSpot;
                const isAxisEmphasized = activeAxisHover === row.spotId;
                const isAxisDimmed = activeAxisHover !== null && !isAxisEmphasized;

                const barW =
                  row.redumpCount > 0
                    ? Math.max(3, Math.min(plotW, (row.redumpCount / summary.maxRedumpScale) * plotW))
                    : 0;

                const barFill = row.repeatDumping
                  ? 'var(--sem-danger-solid)'
                  : 'var(--sem-warn-solid)';

                const valueFill = row.repeatDumping
                  ? 'var(--sem-danger-text)'
                  : row.redumpCount > 0
                    ? 'var(--sem-warn-text)'
                    : 'var(--text-dim)';

                return (
                  <g
                    key={`axis-row-${row.spotId}`}
                    onClick={onSelectSpot ? () => onSelectSpot(row.spotId) : undefined}
                    onMouseEnter={() => setHoveredAxisSpot(row.spotId)}
                    onMouseLeave={() =>
                      setHoveredAxisSpot((prev) => (prev === row.spotId ? null : prev))
                    }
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
                    className={[
                      'group',
                      onSelectSpot
                        ? 'cursor-pointer active:opacity-80 focus-visible:outline-none'
                        : '',
                      isAxisDimmed ? 'opacity-[0.56]' : 'opacity-100',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{
                      transition: 'opacity 160ms var(--ease-settle)',
                    }}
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

                    {/* Subtle Selection / Hover / Press / Keyboard Focus Row Highlight */}
                    <rect
                      x={0}
                      y={rowY + 1}
                      width={axisSvgW}
                      height={axisRowH - 2}
                      rx={6}
                      className={
                        onSelectSpot ? 'group-active:fill-[var(--surface-control-hover)]' : undefined
                      }
                      fill={
                        isSelected || isAxisEmphasized ? 'var(--surface-control)' : 'transparent'
                      }
                      stroke={isAxisFocused ? 'var(--focus-ring)' : 'none'}
                      strokeWidth={isAxisFocused ? '1.25' : '0'}
                      style={{ transition: 'fill 150ms var(--ease-settle)' }}
                    />

                    {/* Clean Typographic Spot ID + Name (no boxed SVG chips) */}
                    <text
                      x={4}
                      y={centerY + 3.5}
                      textAnchor="start"
                      fontSize="11"
                      fontWeight="700"
                      fill={
                        isSelected || isAxisEmphasized
                          ? 'var(--sem-brand-text)'
                          : 'var(--text-primary)'
                      }
                      style={{ fontFamily: 'var(--font-mono)' }}
                    >
                      {row.spotId}
                    </text>
                    <text
                      x={19}
                      y={centerY + 3.5}
                      textAnchor="start"
                      fontSize="11"
                      fontWeight={isSelected || isAxisEmphasized ? '600' : '400'}
                      fill={
                        isSelected || isAxisEmphasized
                          ? 'var(--text-primary)'
                          : 'var(--text-secondary)'
                      }
                      style={{ fontFamily: 'var(--font-sans)' }}
                    >
                      {shortName}
                    </text>

                    {/* Full-Scale Track (7px, square-left / 2px-rounded right) */}
                    <path
                      d={rightRoundedBarPath(plotLeft, barY, plotW, axisBarH, 2)}
                      fill="var(--surface-control)"
                    />

                    {/* Flat Architectural Value Bar (0 stays cleanly empty; calm 280ms ease-settle mount grow) */}
                    {barW > 0 && (
                      <path
                        d={rightRoundedBarPath(plotLeft, barY, barW, axisBarH, 2)}
                        fill={barFill}
                        className="svg-bar-grow-x"
                        style={{
                          transformBox: 'fill-box',
                          transformOrigin: 'left center',
                          animationDuration: '280ms',
                          animationTimingFunction: 'var(--ease-settle)',
                          animationDelay: `${idx * 35}ms`,
                        }}
                      />
                    )}

                    {/* Right-Aligned Value Readout */}
                    <text
                      x={axisSvgW - 2}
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

              {/* 1px 2-2 Dashed Threshold Rule + Crisp 10px Inline Crimson Label (No Cramped Pill) */}
              <g pointerEvents="none">
                <line
                  x1={thresholdX}
                  y1={plotTop - 4}
                  x2={thresholdX}
                  y2={plotBottom + 2}
                  stroke="var(--sem-danger-solid)"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <text
                  x={thresholdLabelX}
                  y={11.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="600"
                  fill="var(--sem-danger-text)"
                  style={{
                    fontFamily: locale === 'zh' ? 'var(--font-sans)' : 'var(--font-mono)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {thresholdLabel}
                </text>
              </g>
            </svg>
          </div>

          {/* Part 2 — Apple Health Shared-Scale 7-Day Sparklines (Flush divide-y rows + zero-jitter inline scrub) */}
          <div className="border-b border-[var(--border-subtle)] pt-3">
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
              <span className="type-micro text-[var(--text-muted)]">
                {t('近 7 日堆放趋势', '7-Day Trend')}
              </span>
              <span className="text-[11px] text-[var(--text-dim)]">
                {summary.globalMaxDay > 0
                  ? locale === 'zh' ? (
                      <>
                        同尺度 · 日峰值 <span className="num-mono">{summary.globalMaxDay}</span> 次
                      </>
                    ) : (
                      <>
                        Shared scale · max <span className="num-mono">{summary.globalMaxDay}/d</span>
                      </>
                    )
                  : t('同尺度 · 暂无记录', 'Shared scale · 0/d')}
              </span>
            </div>

            <div className="divide-y divide-[var(--border-subtle)]">
              {rows.map((row, rowIdx) => {
                const daily = row.dailyCounts;
                const rowPeakVal = Math.max(0, ...daily);
                const peakDayIdx = rowPeakVal > 0 ? daily.indexOf(rowPeakVal) : -1;
                const peakTieCount =
                  rowPeakVal > 0 ? daily.filter((c) => c === rowPeakVal).length : 0;
                const localizedName = spotLabel(row.spotName);
                const isSelected = activeSpotId === row.spotId;
                const activeDayIdx = scrubDay?.spotId === row.spotId ? scrubDay.dayIdx : null;
                const scaleDenom = Math.max(1, summary.globalMaxDay);

                const spotHeaderInner = (
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span
                      className={[
                        'num-mono shrink-0 text-[12px] font-bold',
                        isSelected ? 'text-[var(--sem-brand-text)]' : 'text-[var(--text-primary)]',
                      ].join(' ')}
                    >
                      {row.spotId}
                    </span>
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {localizedName}
                    </span>
                    <span className="num-mono shrink-0 text-[11px] text-[var(--text-dim)]">
                      ×{row.locationCoeff}
                    </span>
                    {row.repeatDumping && (
                      <span
                        className="num-mono shrink-0 text-[10.5px] font-semibold text-[var(--sem-warn-text)]"
                        title={t(
                          '反复堆放点位：下一轮排最前，间隔巡查 2 次且停留时间加倍',
                          'Repeat-dumping spot: moved first, 2 interleaved visits & doubled dwell'
                        )}
                      >
                        {row.nextVisits}×
                      </span>
                    )}
                    {onSelectSpot && (
                      <ChevronRight
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 text-[var(--text-dim)] opacity-0 transition-opacity duration-150 group-hover:opacity-100"
                      />
                    )}
                  </div>
                );

                return (
                  <div
                    key={row.spotId}
                    className={[
                      'flex items-center justify-between gap-2 py-2.5 transition-colors duration-150',
                      isSelected ? 'bg-[var(--surface-control)]/50 -mx-1.5 px-1.5 squircle-xs' : '',
                    ].join(' ')}
                  >
                    {/* Left Column: Clean Spot Header + Zero-Jitter Inline Scrub Readout */}
                    <div className="flex min-w-0 flex-1 flex-col">
                      {onSelectSpot ? (
                        <button
                          type="button"
                          onClick={() => onSelectSpot(row.spotId)}
                          className="group inline-flex max-w-full cursor-pointer items-center text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] squircle-xs"
                        >
                          {spotHeaderInner}
                        </button>
                      ) : (
                        spotHeaderInner
                      )}

                      {/* Fixed-height single line: swaps cleanly between weekly summary and active day scrub */}
                      <div className="mt-1 flex h-[20px] items-center text-[11.5px] leading-[20px]">
                        {activeDayIdx !== null ? (
                          <span className="inline-flex items-center whitespace-nowrap text-[var(--text-primary)]">
                            <span className="font-medium">{weekdays[activeDayIdx]}</span>
                            <span className="mx-1.5 text-[var(--text-dim)]">·</span>
                            {locale === 'zh' ? (
                              <>
                                <span className="num-mono font-semibold">
                                  {daily[activeDayIdx]}
                                </span>
                                <span className="ml-0.5 text-[var(--text-secondary)]">次</span>
                              </>
                            ) : (
                              <span className="num-mono font-semibold">
                                {daily[activeDayIdx]}×
                              </span>
                            )}
                          </span>
                        ) : peakDayIdx >= 0 ? (
                          <span className="inline-flex items-center truncate text-[var(--text-secondary)]">
                            {locale === 'zh' ? (
                              <>
                                <span>周累计</span>
                                <span className="num-mono mx-1 font-medium text-[var(--text-primary)]">
                                  {row.totalBlocks}
                                </span>
                                <span>次</span>
                              </>
                            ) : (
                              <>
                                <span className="num-mono font-medium text-[var(--text-primary)]">
                                  {row.totalBlocks}
                                </span>
                                <span className="ml-1">/ wk</span>
                              </>
                            )}
                            <span className="mx-1.5 text-[var(--text-dim)]">·</span>
                            <span className="truncate text-[var(--text-muted)]">
                              {peakTieCount > 1
                                ? t(
                                    `峰值 ${weekdays[peakDayIdx]}等`,
                                    `Peak ${weekdays[peakDayIdx]}+`
                                  )
                                : t(`峰值 ${weekdays[peakDayIdx]}`, `Peak ${weekdays[peakDayIdx]}`)}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center text-[var(--text-muted)]">
                            {locale === 'zh' ? (
                              <>
                                <span>周累计</span>
                                <span className="num-mono mx-1">{row.totalBlocks}</span>
                                <span>次 · 暂无高峰</span>
                              </>
                            ) : (
                              <>
                                <span className="num-mono">{row.totalBlocks}</span>
                                <span className="ml-1">/ wk · No peak</span>
                              </>
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Right Column: Apple Health 154x48 Shared-Scale Sparkline (2-tone + 1px scrub column) */}
                    <div
                      className="shrink-0"
                      onMouseLeave={() =>
                        setScrubDay((prev) => (prev?.spotId === row.spotId ? null : prev))
                      }
                      onBlur={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setScrubDay((prev) => (prev?.spotId === row.spotId ? null : prev));
                        }
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <svg
                        viewBox="0 0 154 48"
                        className="block h-[48px] w-[154px] shrink-0 overflow-visible select-none"
                        role="group"
                        aria-label={t(
                          `${row.spotId} 周一至周日堆放趋势（同尺度）`,
                          `7-day clutter trend Monday to Sunday for ${row.spotId} (shared scale)`
                        )}
                      >
                        {/* Crisp 0.75px Baseline Rule */}
                        <line
                          x1={2}
                          y1={32}
                          x2={152}
                          y2={32}
                          stroke="var(--border-strong)"
                          strokeWidth="0.75"
                        />

                        {daily.map((count, idx) => {
                          const slotX = idx * 22;
                          const cx = slotX + 11;
                          const barX = cx - 4;
                          const maxBarH = 28;
                          const barH =
                            count > 0
                              ? Math.max(3, Math.round((count / scaleDenom) * maxBarH))
                              : 0;
                          const isActive = activeDayIdx === idx;
                          const hasRowScrub = activeDayIdx !== null;
                          const isSiblingDimmed = hasRowScrub && !isActive;
                          const isGlobalPeak =
                            count > 0 && summary.globalMaxDay > 0 && count === summary.globalMaxDay;
                          const isRowPeak = !isGlobalPeak && count > 0 && count === rowPeakVal;

                          // Strict 2-tone restraint: neutral ink@16% + crisp 46% row peak + ONE vermilion global peak + Machined Ink on scrub
                          const barFill = isActive
                            ? 'var(--action-primary-bg)'
                            : isGlobalPeak
                              ? 'var(--sem-danger-solid)'
                              : 'var(--text-primary)';
                          const barOpacity = isActive || isGlobalPeak ? 1 : isRowPeak ? 0.46 : 0.16;

                          const labelFill = isActive
                            ? 'var(--text-primary)'
                            : isGlobalPeak
                              ? 'var(--sem-danger-text)'
                              : isRowPeak
                                ? 'var(--text-secondary)'
                                : 'var(--text-dim)';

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
                                setScrubDay({ spotId: row.spotId, dayIdx: idx })
                              }
                              onFocus={() => setScrubDay({ spotId: row.spotId, dayIdx: idx })}
                              onClick={(e) => {
                                e.stopPropagation();
                                setScrubDay((prev) =>
                                  prev && prev.spotId === row.spotId && prev.dayIdx === idx
                                    ? null
                                    : { spotId: row.spotId, dayIdx: idx }
                                );
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setScrubDay((prev) =>
                                    prev && prev.spotId === row.spotId && prev.dayIdx === idx
                                      ? null
                                      : { spotId: row.spotId, dayIdx: idx }
                                  );
                                } else if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setScrubDay(null);
                                }
                              }}
                              className="cursor-pointer focus-visible:outline-none"
                            >
                              {/* Full-Slot Hit Target + Subtle Active Band */}
                              <rect
                                x={slotX + 1}
                                y={1}
                                width={20}
                                height={46}
                                rx={5}
                                fill={isActive ? 'var(--surface-control)' : 'transparent'}
                              />

                              {/* Crisp 1px Vertical Scrub Hairline on Hover/Focus */}
                              {isActive && (
                                <line
                                  x1={cx}
                                  y1={3}
                                  x2={cx}
                                  y2={32}
                                  stroke="var(--border-strong)"
                                  strokeWidth="1"
                                  pointerEvents="none"
                                />
                              )}

                              {/* Top-Rounded 8px Bar Seated Flush on Baseline (calm opacity-focus on scrub + 280ms ease-settle mount grow) */}
                              {barH > 0 ? (
                                <g
                                  style={{
                                    opacity: isSiblingDimmed ? 0.45 : 1,
                                    transition: 'opacity 160ms var(--ease-settle)',
                                  }}
                                >
                                  <path
                                    d={topRoundedBarPath(barX, 32, 8, barH, 2)}
                                    fill={barFill}
                                    fillOpacity={barOpacity}
                                    className="svg-bar-grow-y"
                                    style={{
                                      transformBox: 'fill-box',
                                      transformOrigin: 'center bottom',
                                      animationDuration: '280ms',
                                      animationTimingFunction: 'var(--ease-settle)',
                                      animationDelay: `${Math.min(rowIdx, 3) * 25 + idx * 20}ms`,
                                      transition:
                                        'fill 160ms var(--ease-settle), fill-opacity 160ms var(--ease-settle)',
                                    }}
                                  />
                                </g>
                              ) : isActive ? (
                                <circle
                                  cx={cx}
                                  cy={32}
                                  r={2.25}
                                  fill="var(--action-primary-bg)"
                                  pointerEvents="none"
                                />
                              ) : null}

                              {/* Crisp 10px Weekday Tick */}
                              <text
                                x={cx}
                                y={44}
                                textAnchor="middle"
                                fontSize="10"
                                fontWeight={isActive || isGlobalPeak || isRowPeak ? '600' : '500'}
                                fill={labelFill}
                                style={{
                                  fontFamily:
                                    locale === 'zh' ? 'var(--font-sans)' : 'var(--font-mono)',
                                  opacity: isSiblingDimmed ? 0.45 : 1,
                                  transition: 'opacity 160ms var(--ease-settle)',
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
        </>
      )}

      {/* 4. Quiet border-l-2 Editorial Decision Note (Zero blue wash, zero PR hype) */}
      {summary.topRow && (
        <div
          className={[
            'mt-3 border-l-2 py-0.5 pl-3',
            summary.topRow.repeatDumping
              ? 'border-[var(--sem-warn-solid)]'
              : 'border-[var(--border-strong)]',
          ].join(' ')}
        >
          <div className="text-[12px] font-medium text-[var(--text-primary)]">
            {summary.topRow.repeatDumping
              ? t(
                  `重点复核：${summary.topRow.spotId} ${spotLabel(summary.topRow.spotName)}（反复堆放）`,
                  `Priority Follow-Up: ${summary.topRow.spotId} ${spotLabel(summary.topRow.spotName)} (Repeat Dumping)`
                )
              : t(
                  `最高堆放压力：${summary.topRow.spotId} ${spotLabel(summary.topRow.spotName)}`,
                  `Highest Pressure: ${summary.topRow.spotId} ${spotLabel(summary.topRow.spotName)}`
                )}
          </div>
          <p className="mt-0.5 text-[11.5px] leading-[var(--body-lh,1.5)] text-[var(--text-muted)]">
            {summary.topRow.repeatDumping
              ? locale === 'zh' ? (
                  <>
                    累计“清了又堆”{' '}
                    <span className="num-mono font-medium text-[var(--text-secondary)]">
                      {summary.topRow.redumpCount}
                    </span>{' '}
                    次（门槛 <span className="num-mono">≥{safeRepeatThreshold}</span>{' '}
                    次），已排至下一轮首检并间隔巡查 <span className="num-mono">2</span> 次。
                  </>
                ) : (
                  <>
                    Logged{' '}
                    <span className="num-mono font-medium text-[var(--text-secondary)]">
                      {summary.topRow.redumpCount}
                    </span>{' '}
                    clear-and-redump cycles (<span className="num-mono">≥{safeRepeatThreshold}</span>{' '}
                    threshold); scheduled first next round with{' '}
                    <span className="num-mono">2</span> interleaved visits and doubled dwell.
                  </>
                )
              : locale === 'zh' ? (
                  <>
                    各点位按常规频次巡查；任意点位“清了又堆”达到{' '}
                    <span className="num-mono">{safeRepeatThreshold}</span>{' '}
                    次后自动标记并排至下一轮首检（间隔 <span className="num-mono">2</span> 次）。
                  </>
                ) : (
                  <>
                    All spots run on standard cadence. Reaching{' '}
                    <span className="num-mono">{safeRepeatThreshold}</span> clear-and-redump cycles
                    flags Repeat Dumping and schedules <span className="num-mono">2</span>{' '}
                    interleaved visits next round.
                  </>
                )}
          </p>
        </div>
      )}
    </section>
  );
}

export const WeeklyHotspotChart = React.memo(WeeklyHotspotChartInner);
WeeklyHotspotChart.displayName = 'WeeklyHotspotChart';

export default WeeklyHotspotChart;
