import { useMemo, useState } from 'react';
import {
  Calculator,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  Eye,
  FileSpreadsheet,
  Flame,
  Inbox,
  Lock,
  Navigation,
  Repeat,
  Scale,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Volume2,
} from 'lucide-react';
import { useLocale } from '../i18n';
import type {
  CleanupAction,
  CleanupItem,
  FlammableCategory,
  IncidentRecord,
  ReviewAction,
  SentinelState,
} from '../types/sentinel';
import { CleanupItemCard } from './IncidentCard';
import { WeeklyHotspotChart } from './WeeklyHotspotChart';

export interface OpsAnalyticsProps {
  data: SentinelState;
  onReviewIncident: (id: string, action: ReviewAction) => void;
  onGotoSpot: (spotId: string) => void;
  onCleanupAction?: (itemId: string, action: CleanupAction) => Promise<void> | void;
  onReviewCleanupItem?: (itemId: string, action: CleanupAction) => Promise<void> | void;
}

type OpsTab = 'queue' | 'history' | 'formula';
type QueueFilter = 'all' | 'flammable' | 'needs_human' | 'pending';
type CsvMode = 'events' | 'spots';
type FormulaDemoRound = 1 | 2 | 3;

const INITIAL_VISIBLE_LIMIT = 12;

function escapeCsvCell(value: string | number | boolean): string {
  const raw = String(value ?? '');
  if (raw.includes(',') || raw.includes('"') || raw.includes('\n')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function formatHostPlatform(raw: string | undefined, locale: 'zh' | 'en'): string {
  const base = raw?.trim() || 'Raspberry Pi 5';
  if (locale === 'en') return base;
  return base
    .replace(/Windows Dev \(Sim\)/gi, 'Windows 开发仿真')
    .replace(/Simulated/gi, '仿真')
    .replace(/\(Sim\)/gi, '（仿真）');
}

function adaptIncidentToCleanupItem(inc: IncidentRecord, rank: number): CleanupItem {
  const rawLabel = (inc.label || '').toLowerCase();
  let category: FlammableCategory = 'flammable';
  if (
    inc.state === 'UNREADABLE' ||
    inc.state === 'MISALIGNED' ||
    rawLabel.includes('unknown') ||
    inc.priority === 'P3_REVIEW'
  ) {
    category = 'unknown';
  } else if (rawLabel.includes('metal') || rawLabel.includes('chair') || rawLabel.includes('bicycle')) {
    category = 'non_flammable';
  }
  const flammableCoeff =
    category === 'flammable' ? 2.0 : category === 'non_flammable' ? 0.2 : 1.0;
  const locCoeff = inc.spot_id === 'C' ? 1.0 : 3.0;
  const rounds = Math.max(1, inc.streak || 1);
  const roundCoeff = rounds >= 3 ? 2.0 : rounds === 2 ? 1.5 : 1.0;
  const occPct = Math.round(inc.occupancy_ratio * 1000) / 10;
  const hazardScore = Math.round(((flammableCoeff * occPct * locCoeff * roundCoeff) / 10) * 100) / 100;

  let reviewStatus: CleanupItem['review_status'] = 'pending';
  if (inc.review_status === 'confirmed_cleared') reviewStatus = 'mark_cleared';
  else if (inc.review_status === 'false_positive') reviewStatus = 'mark_wrong';
  else if (inc.review_status === 'facility_updated') reviewStatus = 'new_facility';

  const flags: string[] = [];
  if (category === 'unknown') flags.push('needs_human');
  if (inc.is_simulated) flags.push('simulated');

  return {
    id: inc.id,
    rank,
    hazard_score: hazardScore,
    spot_id: inc.spot_id,
    spot_name: inc.spot_name,
    category,
    label: inc.label,
    confidence: 0.85,
    occupancy_pct: occPct,
    flammable_coeff: flammableCoeff,
    location_coeff: locCoeff,
    rounds_present: rounds,
    round_coeff: roundCoeff,
    first_seen: inc.timestamp,
    flags,
    sound_alert: rounds >= 2 && hazardScore > 6.0,
    review_status: reviewStatus,
    snapshot_url: inc.snapshot_url,
    is_simulated: inc.is_simulated,
  };
}

function buildStateChangeCsv(
  data: SentinelState,
  items: CleanupItem[],
): string {
  // Exact §5.7 State-Change-Only CSV Header
  const header =
    'timestamp,spot_id,match_method,match_count,state,object_id,category,confidence,occupancy_pct,rounds_present,hazard_score,sound_alert,redump_count,snapshot';
  const matchMethod = data.spot_match?.method ?? data.recognition_mode ?? 'auto';
  const matchCount = data.spot_match?.match_count ?? 0;
  const redumpBySpot = new Map<string, number>();
  for (const spot of data.presets) {
    redumpBySpot.set(spot.id, spot.redump_count ?? 0);
  }

  const rows = items.map((item) =>
    [
      item.first_seen,
      item.spot_id,
      matchMethod,
      matchCount,
      item.category === 'unknown' ? 'UNKNOWN_OBJ' : 'DETECTED',
      item.id,
      item.category,
      item.confidence.toFixed(2),
      item.occupancy_pct.toFixed(1),
      item.rounds_present,
      item.hazard_score.toFixed(2),
      item.sound_alert,
      redumpBySpot.get(item.spot_id) ?? 0,
      item.snapshot_url ?? '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return [header, ...rows].join('\n');
}

function buildSpotsScheduleCsv(
  data: SentinelState,
  spotLabel: (rawName: string) => string,
): string {
  const header =
    'spot_id,spot_name,floor,location_coeff,aruco_id,redump_count,repeat_dumping,next_visits,is_simulated';
  const scheduleCounts = new Map<string, number>();
  for (const id of data.patrol_schedule ?? []) {
    scheduleCounts.set(id, (scheduleCounts.get(id) ?? 0) + 1);
  }
  const isSim = data.connection !== 'live_hardware';
  const rows = data.presets.map((spot) => {
    const redumps = spot.redump_count ?? 0;
    const isRepeat = Boolean(spot.repeat_dumping);
    const visits = scheduleCounts.get(spot.id) ?? (isRepeat ? 2 : 1);
    return [
      spot.id,
      spotLabel(spot.name),
      spot.floor,
      spot.location_coeff ?? (spot.id === 'C' ? 1 : 3),
      spot.aruco_id ?? '',
      redumps,
      isRepeat,
      visits,
      isSim,
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return [header, ...rows].join('\n');
}

export function OpsAnalytics({
  data,
  onReviewIncident,
  onGotoSpot,
  onCleanupAction,
  onReviewCleanupItem,
}: OpsAnalyticsProps) {
  const { locale, t, spotLabel } = useLocale();
  const [activeTab, setActiveTab] = useState<OpsTab>('queue');
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [showAllItems, setShowAllItems] = useState(false);
  const [csvMode, setCsvMode] = useState<CsvMode>('events');
  const [copiedCsv, setCopiedCsv] = useState(false);
  const [demoRound, setDemoRound] = useState<FormulaDemoRound>(1);

  // Unified cleanup queue: prefer V3 data.cleanup_queue, fallback cleanly to adapted legacy incidents
  const sortedCleanupQueue = useMemo(() => {
    const rawItems: CleanupItem[] =
      Array.isArray(data.cleanup_queue)
        ? data.cleanup_queue
        : data.incidents.map((inc, idx) => adaptIncidentToCleanupItem(inc, idx + 1));

    return [...rawItems].sort((a, b) => {
      // Pending items sorted strictly descending by hazard_score; reviewed items follow descending
      const pendA = a.review_status === 'pending' ? 0 : 1;
      const pendB = b.review_status === 'pending' ? 0 : 1;
      if (pendA !== pendB) return pendA - pendB;
      if (b.hazard_score !== a.hazard_score) return b.hazard_score - a.hazard_score;
      if (b.rounds_present !== a.rounds_present) return b.rounds_present - a.rounds_present;
      return b.first_seen.localeCompare(a.first_seen);
    });
  }, [data.cleanup_queue, data.incidents]);

  const counts = useMemo(() => {
    let highRisk = 0;
    let pending = 0;
    let flammable = 0;
    let needsHuman = 0;
    for (const item of sortedCleanupQueue) {
      const isPend = item.review_status === 'pending';
      if (isPend) {
        pending += 1;
        if (item.hazard_score > 6.0) highRisk += 1;
      }
      if (item.category === 'flammable') flammable += 1;
      if (item.category === 'unknown' || item.flags.includes('needs_human')) needsHuman += 1;
    }
    const repeatSpots = data.presets.filter((p) => p.repeat_dumping).length;
    return {
      all: sortedCleanupQueue.length,
      highRisk,
      pending,
      flammable,
      needsHuman,
      repeatSpots,
    };
  }, [sortedCleanupQueue, data.presets]);

  const visibleItems = useMemo(() => {
    if (filter === 'flammable') {
      return sortedCleanupQueue.filter((item) => item.category === 'flammable');
    }
    if (filter === 'needs_human') {
      return sortedCleanupQueue.filter(
        (item) => item.category === 'unknown' || item.flags.includes('needs_human'),
      );
    }
    if (filter === 'pending') {
      return sortedCleanupQueue.filter((item) => item.review_status === 'pending');
    }
    return sortedCleanupQueue;
  }, [sortedCleanupQueue, filter]);

  const displayedItems = useMemo(
    () => (showAllItems ? visibleItems : visibleItems.slice(0, INITIAL_VISIBLE_LIMIT)),
    [visibleItems, showAllItems],
  );
  const hiddenCount = Math.max(0, visibleItems.length - displayedItems.length);

  const handleCleanupItemAction = (itemId: string, action: CleanupAction) => {
    const handler = onCleanupAction ?? onReviewCleanupItem;
    if (handler) {
      void handler(itemId, action);
      return;
    }
    // Graceful fallback if connected to a legacy V2 parent
    if (action === 'mark_cleared' || action === 'confirm_correct') {
      onReviewIncident(itemId, 'confirmed_cleared');
    } else if (action === 'mark_wrong') {
      onReviewIncident(itemId, 'false_positive');
    } else {
      onReviewIncident(itemId, 'facility_updated');
    }
  };

  const csvContent = useMemo(
    () =>
      csvMode === 'events'
        ? buildStateChangeCsv(data, sortedCleanupQueue)
        : buildSpotsScheduleCsv(data, spotLabel),
    [csvMode, data, sortedCleanupQueue, spotLabel],
  );

  const csvPreviewLines = useMemo(() => {
    const lines = csvContent.split('\n');
    return {
      totalRows: Math.max(0, lines.length - 1),
      preview: lines.slice(0, 6).join('\n'),
      hasMore: lines.length > 6,
    };
  }, [csvContent]);

  const handleCopyCsv = async () => {
    try {
      await navigator.clipboard.writeText(csvContent);
      setCopiedCsv(true);
      window.setTimeout(() => setCopiedCsv(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleDownloadCsv = () => {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const stamp = new Date().toISOString().slice(0, 10);
    link.download =
      csvMode === 'events'
        ? `patrol_state_changes_${stamp}.csv`
        : `patrol_spot_schedule_${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const nextSpotId = data.next_spot_id;
  const soundAlertActive = Boolean(data.sound_alert_active);
  const hostPlatform = formatHostPlatform(data.gimbal.host_platform, locale);
  const recognitionMethod = data.spot_match?.method ?? data.recognition_mode ?? 'auto';
  const recognitionText =
    recognitionMethod === 'aruco'
      ? t('ArUco 标记（DICT_4X4_50）', 'ArUco Markers (DICT_4X4_50)')
      : recognitionMethod === 'orb'
        ? t('ORB 特征匹配（≥30 点 · ≥1.5×）', 'ORB Keypoints (≥30 pts · ≥1.5×)')
        : t('自动（ArUco 优先 / ORB 回退）', 'Auto (ArUco primary / ORB fallback)');

  // Interactive §5.3 Formula Demo values (13% occupancy at Spot A, location_coeff = 3)
  const demoRoundCoeff = demoRound === 1 ? 1.0 : demoRound === 2 ? 1.5 : 2.0;
  const demoBoxScore = (2.0 * 13 * 3 * demoRoundCoeff) / 10;
  const demoChairScore = (0.2 * 13 * 3 * demoRoundCoeff) / 10;
  const demoUnknownScore = (1.0 * 13 * 3 * demoRoundCoeff) / 10;
  const demoBoxRing = demoRound >= 2 && demoBoxScore > 6.0;

  return (
    <section
      className="glass-panel flex h-full min-h-[540px] flex-col overflow-hidden rounded-[22px] lg:max-h-[calc(100vh-5.5rem)]"
      aria-label={t('全楼统一清理顺序表与评分中心', 'Unified Building Cleanup Queue and Scoring Console')}
    >
      {/* Top Header & Segmented Control */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.022em] text-[var(--text-primary)]">
              {t('全楼统一清理顺序表', 'Unified Cleanup Order')}
            </h2>
            <p className="truncate text-[11px] text-[var(--text-secondary)]">
              {t('火灾隐患分排序、反复堆放与评分透明', 'Hazard ranking, repeat-dumping & formula')}
            </p>
          </div>

          {soundAlertActive ? (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#FF3B30]/[0.13] px-2.5 py-1 text-[10.5px] font-semibold text-[#D70015] dark:bg-[#FF453A]/[0.18] dark:text-[#FF6961]">
              <Volume2 className="h-3 w-3 shrink-0 animate-pulse" strokeWidth={2.3} />
              <span>{t('响铃提醒', 'Sound Alert')}</span>
            </span>
          ) : nextSpotId ? (
            <button
              type="button"
              onClick={() => onGotoSpot(nextSpotId)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#0071E3]/[0.11] px-2.5 py-1 text-[10.5px] font-semibold text-[#0071E3] transition-colors hover:bg-[#0071E3]/[0.18] active:scale-[0.97] dark:bg-[#0A84FF]/[0.18] dark:text-[#409CFF]"
              title={t(`点击跳转至下一站点位 ${nextSpotId}`, `Jump to next scheduled spot ${nextSpotId}`)}
            >
              <Navigation className="h-3 w-3 shrink-0" strokeWidth={2.2} />
              <span>{t(`下一站：${nextSpotId}`, `Next: ${nextSpotId}`)}</span>
            </button>
          ) : null}
        </div>

        {/* Segmented Control */}
        <div
          className="apple-segmented mt-2.5 flex items-center gap-0.5"
          role="tablist"
          aria-label={t('功能视图切换', 'Operations tabs')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'queue'}
            onClick={() => setActiveTab('queue')}
            className={[
              'flex flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition-all duration-200',
              activeTab === 'queue'
                ? 'apple-segmented-thumb text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            <span>{t('清理顺序', 'Cleanup Order')}</span>
            <span
              className={[
                'inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-semibold tabular-nums',
                counts.highRisk > 0
                  ? 'bg-[#FF3B30] text-white dark:bg-[#FF453A]'
                  : counts.pending > 0
                    ? 'bg-[#FF9500] text-white dark:bg-[#FF9F0A] dark:text-black'
                    : 'bg-[rgba(118,118,128,0.18)] text-[var(--text-secondary)]',
              ].join(' ')}
            >
              {counts.pending}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            className={[
              'flex flex-1 items-center justify-center rounded-full px-2 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition-all duration-200',
              activeTab === 'history'
                ? 'apple-segmented-thumb text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            <span>{t('历史与反复堆放', 'Repeat History')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'formula'}
            onClick={() => setActiveTab('formula')}
            className={[
              'flex flex-1 items-center justify-center rounded-full px-2 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition-all duration-200',
              activeTab === 'formula'
                ? 'apple-segmented-thumb text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            <span>{t('评分与声明', 'Formula & Honesty')}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Content Region */}
      <div className="apple-scroll-clean flex-1 overflow-y-auto px-4 py-3">
        {/* ======================== TAB 1: UNIFIED CLEANUP PRIORITY TABLE ======================== */}
        {activeTab === 'queue' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-3">
            {/* Top KPI Micro-Strip */}
            <div className="grid grid-cols-3 gap-2">
              <div
                className={[
                  'rounded-[15px] border px-2.5 py-2 transition-colors',
                  counts.highRisk > 0
                    ? 'border-[#FF3B30]/25 bg-[#FF3B30]/[0.06] dark:border-[#FF453A]/30 dark:bg-[#FF453A]/[0.11]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]',
                ].join(' ')}
              >
                <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                  <Flame
                    className={[
                      'h-3 w-3 shrink-0',
                      counts.highRisk > 0
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                    strokeWidth={2.2}
                  />
                  <span>{t('高危 >6 分', 'Score >6')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between">
                  <span
                    className={[
                      'font-mono text-[19px] font-semibold tracking-[-0.03em] tabular-nums',
                      counts.highRisk > 0
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[var(--text-primary)]',
                    ].join(' ')}
                  >
                    {counts.highRisk}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {t('优先清', 'urgent')}
                  </span>
                </div>
              </div>

              <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                  <Inbox
                    className="h-3 w-3 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]"
                    strokeWidth={2.1}
                  />
                  <span>{t('待清理项', 'Pending')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between">
                  <span
                    className={[
                      'font-mono text-[19px] font-semibold tracking-[-0.03em] tabular-nums',
                      counts.pending > 0
                        ? 'text-[#B25000] dark:text-[#FFB340]'
                        : 'text-[#1E7F34] dark:text-[#30D158]',
                    ].join(' ')}
                  >
                    {counts.pending}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {t('项', 'items')}
                  </span>
                </div>
              </div>

              <div className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2">
                <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-muted)]">
                  <Repeat
                    className="h-3 w-3 shrink-0 text-[#0071E3] dark:text-[#0A84FF]"
                    strokeWidth={2.1}
                  />
                  <span>{t('反复堆放', 'Repeat')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between">
                  <span className="font-mono text-[19px] font-semibold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums">
                    {counts.repeatSpots}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {t('点位', 'spots')}
                  </span>
                </div>
              </div>
            </div>

            {/* Filter Pills Row */}
            <div className="flex items-center justify-between gap-2">
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label={t('筛选清理项', 'Filter cleanup items')}
              >
                {(
                  [
                    { id: 'all', label: t('全部', 'All'), count: counts.all },
                    { id: 'flammable', label: t('0 易燃物', '0 Flammable'), count: counts.flammable },
                    { id: 'needs_human', label: t('需人看', 'Needs Human'), count: counts.needsHuman },
                    { id: 'pending', label: t('待处理', 'Pending'), count: counts.pending },
                  ] as const
                ).map((item) => {
                  const active = filter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setFilter(item.id);
                        setShowAllItems(false);
                      }}
                      className={[
                        'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10.5px] font-medium whitespace-nowrap transition-all duration-150',
                        active
                          ? 'bg-[#1D1D1F] text-white shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:bg-[#F5F5F7] dark:text-[#1D1D1F]'
                          : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]',
                      ].join(' ')}
                    >
                      <span>{item.label}</span>
                      <span
                        className={[
                          'font-mono text-[9.5px] tabular-nums',
                          active ? 'opacity-80' : 'opacity-65',
                        ].join(' ')}
                      >
                        {item.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className="hidden shrink-0 items-center gap-1 text-[10px] font-medium text-[var(--text-muted)] sm:inline-flex">
                <SlidersHorizontal className="h-2.5 w-2.5" />
                <span>{t('分高优先', 'By score')}</span>
              </span>
            </div>

            {/* Ranked Cleanup Cards OR Serene Empty State */}
            {visibleItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-6 py-10 text-center shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#34C759]/[0.12] text-[#248A3D] dark:bg-[#30D158]/[0.16] dark:text-[#30D158]">
                  <ShieldCheck className="h-6 w-6" strokeWidth={1.9} />
                </div>
                {sortedCleanupQueue.length === 0 ? (
                  <>
                    <h3 className="mt-3 text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      {t('全楼点位畅通', 'All Corridor Spots Clear')}
                    </h3>
                    <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {t(
                        'A/B/C 巡检点位均无易燃物或障碍物堆积。发现新堆放时将自动计算火灾隐患分并按最危险优先排序。',
                        'Monitored spots A/B/C are unobstructed. Newly detected clutter will be scored automatically and ranked highest hazard first.',
                      )}
                    </p>
                  </>
                ) : (
                  <>
                    <h3 className="mt-3 text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      {filter === 'pending'
                        ? t('全部清理项已处置', 'All Cleanup Items Handled')
                        : filter === 'needs_human'
                          ? t('暂无“需人看”未知物', 'No Needs-Human Items')
                          : t('暂无 0 类易燃物记录', 'No Flammable Items')}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setFilter('all')}
                      className="mt-3 rounded-full bg-[#0071E3] px-3.5 py-1.5 text-[11.5px] font-medium text-white transition-opacity hover:opacity-90 dark:bg-[#0A84FF]"
                    >
                      {t(`查看全部 (${counts.all})`, `Show All (${counts.all})`)}
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {displayedItems.map((item, idx) => (
                  <CleanupItemCard
                    key={item.id}
                    item={item}
                    displayRank={idx + 1}
                    isActiveSpot={item.spot_id === data.active_spot_id}
                    onCleanupAction={handleCleanupItemAction}
                    onGotoSpot={onGotoSpot}
                  />
                ))}

                {visibleItems.length > INITIAL_VISIBLE_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllItems((prev) => !prev)}
                    className="mt-0.5 inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-all duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:scale-[0.98]"
                  >
                    {showAllItems ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" strokeWidth={2} />
                        <span>
                          {t(
                            `收起至前 ${INITIAL_VISIBLE_LIMIT} 条`,
                            `Show top ${INITIAL_VISIBLE_LIMIT}`,
                          )}
                        </span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                        <span>
                          {t(
                            `展开更多（还有 ${hiddenCount} 条）`,
                            `Show more (${hiddenCount} more)`,
                          )}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* ======================== TAB 2: REPEAT-DUMPING HISTORY & §5.7 CSV ======================== */}
        {activeTab === 'history' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-3.5">
            <WeeklyHotspotChart
              hotspots={data.weekly_hotspots}
              presets={data.presets}
              patrolSchedule={data.patrol_schedule}
              nextSpotId={data.next_spot_id}
              repeatThreshold={data.repeat_threshold ?? 2}
              patrolRound={data.patrol_round ?? 1}
              activeSpotId={data.active_spot_id}
              onSelectSpot={onGotoSpot}
            />

            {/* §5.7 State-Change-Only CSV Preview & Export */}
            <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-primary)]">
                    <FileSpreadsheet className="h-3.5 w-3.5" strokeWidth={2} />
                  </div>
                  <div>
                    <h4 className="text-[12.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      {t('状态变化精简 CSV 日志', 'State-Change CSV Log')}
                    </h4>
                    <p className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                      {csvMode === 'events' ? 'patrol_events.csv' : 'spot_schedule.csv'} ·{' '}
                      {t(`共 ${csvPreviewLines.totalRows} 行`, `${csvPreviewLines.totalRows} rows`)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="apple-segmented flex text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setCsvMode('events')}
                      className={[
                        'rounded-full px-2 py-0.5 font-medium transition-colors',
                        csvMode === 'events'
                          ? 'apple-segmented-thumb text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)]',
                      ].join(' ')}
                    >
                      {t('变化日志', 'Changes')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCsvMode('spots')}
                      className={[
                        'rounded-full px-2 py-0.5 font-medium transition-colors',
                        csvMode === 'spots'
                          ? 'apple-segmented-thumb text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)]',
                      ].join(' ')}
                    >
                      {t('点位调度', 'Schedule')}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyCsv}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                    title={t('复制 CSV 到剪贴板', 'Copy CSV to clipboard')}
                  >
                    {copiedCsv ? (
                      <Check className="h-3.5 w-3.5 text-[#34C759]" strokeWidth={2.3} />
                    ) : (
                      <Copy className="h-3.5 w-3.5" strokeWidth={2} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    className="inline-flex items-center gap-1 rounded-full bg-[#0071E3] px-2.5 py-1 text-[11px] font-medium text-white transition-opacity hover:opacity-90 active:scale-[0.98] dark:bg-[#0A84FF]"
                    title={t('导出 CSV 文件', 'Export CSV file')}
                  >
                    <Download className="h-3 w-3" strokeWidth={2.2} />
                    <span>{t('导出', 'Export')}</span>
                  </button>
                </div>
              </div>

              <div className="apple-scroll-clean mt-2.5 overflow-x-auto rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-2.5">
                <pre className="font-mono text-[10px] leading-[1.6] text-[var(--text-secondary)] tabular-nums">
                  {csvPreviewLines.preview}
                  {csvPreviewLines.hasMore &&
                    `\n${t(
                      `… 导出文件包含其余 ${csvPreviewLines.totalRows - 5} 行`,
                      `… +${csvPreviewLines.totalRows - 5} more rows included on export`,
                    )}`}
                </pre>
              </div>
              <p className="mt-2 text-[10.5px] text-[var(--text-muted)]">
                {t(
                  '仅在点位状态变化或新轮次确认堆放时写入（不刷冗余空场行），完整保留点位匹配方式、轮次与隐患分审计字段。',
                  'Logs strictly on state transitions and confirmed rounds (no redundant CLEAR spam), preserving spot-match method, round count & hazard score audit fields.',
                )}
              </p>
            </div>
          </div>
        )}

        {/* ======================== TAB 3: HAZARD FORMULA & HONEST PROVENANCE ======================== */}
        {activeTab === 'formula' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-3.5">
            <div>
              <h3 className="text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                {t('评分公式与诚实声明', 'Hazard Formula & Honesty')}
              </h3>
              <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {t(
                  '可解释火灾隐患分、与单检方案对比及本地隐私声明',
                  'Transparent fire-risk scoring, baseline comparison & local privacy',
                )}
              </p>
            </div>

            {/* Interactive §5.3 Hazard Score Formula Card */}
            <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Calculator className="h-3.5 w-3.5 text-[#0071E3] dark:text-[#0A84FF]" strokeWidth={2.1} />
                  <span>{t('火灾隐患分计算公式', 'Fire Hazard Score Formula')}</span>
                </span>
                <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                  {t('两类 + 认不出', '2 Classes + Unknown')}
                </span>
              </div>

              <div className="mt-2.5 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-2 text-center font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                {t(
                  '隐患分 = 易燃系数 × 占通道% × 位置系数 × 放置轮数系数 ÷ 10',
                  'Score = Flammable × Occ% × Location × Round ÷ 10',
                )}
              </div>

              {/* Interactive Round Switcher: Cardboard vs Same-Size Metal Chair */}
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="font-medium text-[var(--text-secondary)]">
                    {t('同尺寸（占 13% @ A 楼梯口 ×3）对比', 'Same Size (13% @ Spot A ×3)')}
                  </span>
                  <div className="apple-segmented flex text-[10px]">
                    {([1, 2, 3] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setDemoRound(r)}
                        className={[
                          'rounded-full px-2 py-0.5 font-mono font-semibold transition-colors',
                          demoRound === r
                            ? 'apple-segmented-thumb text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)]',
                        ].join(' ')}
                      >
                        {t(`第${r}轮`, `R${r}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-2 flex flex-col gap-1.5">
                  {/* Cardboard box (flammable, 2.0) */}
                  <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[#FF3B30]/20 bg-[#FF3B30]/[0.05] px-2.5 py-2 dark:border-[#FF453A]/28 dark:bg-[#FF453A]/[0.10]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                        <span className="h-2 w-2 rounded-full bg-[#FF3B30]" />
                        <span>{t('纸箱堆（0 易燃物 ×2）', 'Cardboard Boxes (0 Flammable ×2)')}</span>
                        {demoBoxRing && (
                          <span className="rounded-full bg-[#FF3B30] px-1.5 py-[0.5px] text-[9px] font-semibold text-white">
                            {t('当场响铃', 'Chime')}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
                        2.0 × 13% × 3 × {demoRoundCoeff.toFixed(1)} ÷ 10
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[15px] font-bold text-[#D70015] tabular-nums dark:text-[#FF6961]">
                      {demoBoxScore.toFixed(1)} {t('分', 'pts')}
                    </span>
                  </div>

                  {/* Unidentified (unknown, 1.0) */}
                  <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[#5856D6]/18 bg-[#5856D6]/[0.045] px-2.5 py-1.5 dark:border-[#5E5CE6]/25 dark:bg-[#5E5CE6]/[0.09]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                        <Eye className="h-3 w-3 text-[#5856D6] dark:text-[#8E8CF8]" />
                        <span>{t('未知物（认不出 ×1 · 需人看）', 'Unknown (×1 · Needs Human)')}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
                        1.0 × 13% × 3 × {demoRoundCoeff.toFixed(1)} ÷ 10
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[13.5px] font-bold text-[#4340B8] tabular-nums dark:text-[#A5A3FF]">
                      {demoUnknownScore.toFixed(1)} {t('分', 'pts')}
                    </span>
                  </div>

                  {/* Metal chair (non_flammable, 0.2) */}
                  <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[#34C759]/20 bg-[#34C759]/[0.05] px-2.5 py-1.5 dark:border-[#30D158]/26 dark:bg-[#30D158]/[0.09]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                        <span className="h-2 w-2 rounded-full bg-[#34C759]" />
                        <span>{t('同尺寸金属椅（1 不易燃 ×0.2）', 'Metal Chair (1 Non-Flammable ×0.2)')}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums">
                        0.2 × 13% × 3 × {demoRoundCoeff.toFixed(1)} ÷ 10
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[13.5px] font-bold text-[#1E7F34] tabular-nums dark:text-[#4CD964]">
                      {demoChairScore.toFixed(1)} {t('分', 'pts')}
                    </span>
                  </div>
                </div>
              </div>

              <p className="mt-2.5 text-[10.5px] leading-[1.48] text-[var(--text-muted)]">
                {t(
                  '系数说明：易燃 2 / 不易燃 0.2 参考 CATAS 燃烧热负荷差异，位置 A·B=3 / 普通走廊=2 / C=1，轮数系数 1→1.5→2（上限 2）。所有权重均为团队初始值，物业可按楼栋实际调整。',
                  'Coefficients: Flammable 2.0 vs Non-Flammable 0.2 informed by CATAS fire-load ratios; Location A/B=3, General=2, C=1; Round 1→1.5→2 (cap 2). Starter values are tunable by property management.',
                )}
              </p>
            </div>

            {/* 4-Row Comparison Table vs Detection-Only (Guide 7 Slide 4) */}
            <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <div className="mb-2.5 flex items-center gap-1.5">
                <Scale className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={2} />
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  {t('对比仅做目标检测的方案', 'Comparison vs Detection-Only')}
                </span>
              </div>

              <div className="overflow-hidden rounded-[12px] border border-[var(--border-subtle)] text-[10.5px]">
                <div className="grid grid-cols-12 bg-[var(--bg-control)] px-2.5 py-1.5 font-semibold text-[var(--text-secondary)]">
                  <div className="col-span-3">{t('维度', 'Axis')}</div>
                  <div className="col-span-4">{t('仅目标检测', 'Detect-Only')}</div>
                  <div className="col-span-5 text-[#0071E3] dark:text-[#409CFF]">
                    {t('本系统', 'Our System')}
                  </div>
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {[
                    {
                      axis: t('清理顺序', 'Priority'),
                      base: t('只报有物，不排先后', 'Flags objects, no order'),
                      ours: t('算隐患分，最危险先清', 'Unified score, risk-first'),
                    },
                    {
                      axis: t('跨轮演变', 'Duration'),
                      base: t('单帧孤立，无时间记忆', 'Stateless single frame'),
                      ours: t('IoU 跨轮加权，≥2轮且>6分响铃', 'IoU rounds; chime ≥2 & >6'),
                    },
                    {
                      axis: t('巡检排程', 'Schedule'),
                      base: t('固定顺序，平均分配', 'Fixed equal cadence'),
                      ours: t('反复堆放自动排最前双检', 'Auto-prioritizes repeat spots'),
                    },
                    {
                      axis: t('未知与遮挡', 'Fail-Safe'),
                      base: t('未训物品漏报或硬猜', 'Misses unseen / guesses'),
                      ours: t('差分兜底标“需人看”+拒识', 'Diff Unknown + abstention'),
                    },
                  ].map((row) => (
                    <div key={row.axis} className="grid grid-cols-12 items-start gap-1 px-2.5 py-2">
                      <div className="col-span-3 font-semibold text-[var(--text-primary)]">
                        {row.axis}
                      </div>
                      <div className="col-span-4 text-[var(--text-muted)]">{row.base}</div>
                      <div className="col-span-5 font-medium text-[var(--text-primary)]">
                        {row.ours}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Hardware, Local Privacy & Honest Provenance */}
            <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                  <Cpu className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={2} />
                  <span>{t('运行环境与诚实声明', 'Runtime & Honest Provenance')}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#34C759]/[0.11] px-2 py-0.5 text-[10px] font-semibold text-[#1E7F34] dark:bg-[#30D158]/[0.16] dark:text-[#4CD964]">
                  <Lock className="h-2.5 w-2.5" strokeWidth={2.4} />
                  <span>{t('仅本地运行', 'Local Only')}</span>
                </span>
              </div>

              <div className="mt-2 divide-y divide-[var(--border-subtle)] text-[11px]">
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--text-secondary)]">{t('边缘主机', 'Edge Host')}</span>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {hostPlatform}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--text-secondary)]">{t('云台与相机', 'Gimbal & Cam')}</span>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {t('ESP32 · STS3215 ×2 · USB 摄像头', 'ESP32 · STS3215 ×2 · USB Camera')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--text-secondary)]">{t('认地点工具', 'Spot Matcher')}</span>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {recognitionText}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--text-secondary)]">{t('隐私保护', 'Privacy')}</span>
                  <span className="text-right font-medium text-[var(--text-primary)]">
                    {t('零云端上传 · 无人脸识别', 'Zero cloud upload · No face ID')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-[var(--text-secondary)]">{t('当前数据模式', 'Data Mode')}</span>
                  <span className="text-right font-medium text-[var(--text-primary)]">
                    {data.connection === 'live_hardware'
                      ? t('实机摄像头实时输入', 'Live camera hardware input')
                      : t('集成仿真（非真实模型准确率）', 'Integration Sim (not model accuracy)')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1.5">
                  <span className="text-[var(--text-secondary)]">{t('来源诚实性', 'Provenance')}</span>
                  <span className="text-right font-medium text-[var(--text-primary)]">
                    {t('现成认地点工具不冒充创新；仿真框非准确率', 'Off-the-shelf matching disclosed; sim boxes ≠ accuracy')}
                  </span>
                </div>
              </div>
            </div>

            {/* 3-Step Real-Building Scaling Card */}
            <div className="rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-3">
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
                  <Server className="h-3.5 w-3.5" strokeWidth={2} />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    {t('真实楼宇三步推广路径', '3-Step Real-Building Rollout')}
                  </span>
                  <p className="mt-0.5 text-[11px] leading-[1.52] text-[var(--text-secondary)]">
                    {t(
                      '① 先在单层楼道试点验证排名与物业实际一致；② 单栋接入存量楼道监控 + 边缘主机复用本套算分与历史调度引擎；③ 小区汇总反复堆放点位，为物业精准整改提供依据。',
                      '1) Pilot on one floor to validate ranking alignment with property staff; 2) Scale to a full tower by reusing existing corridor CCTV + an edge mini-PC; 3) Aggregate repeat-dumping hotspots across estates for targeted prevention.',
                    )}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export default OpsAnalytics;
