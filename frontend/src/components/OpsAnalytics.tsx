import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  EyeOff,
  HelpCircle,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  formatHazardScore,
  formatHostPlatform,
  formatOccupancyPct,
  localizeFallbackReason,
  localizeMatchMethod,
  localizeQualityReason,
  useLocale,
} from '../i18n';
import {
  EXIT_OBSTRUCTION_THRESHOLD_PCT,
  OTHER_OBSTRUCTION_THRESHOLD_PCT,
  SOUND_ALERT_MIN_ROUNDS,
  SOUND_ALERT_MIN_SCORE,
  computeHazardScore,
  computeRoundCoeff,
  shouldTriggerSoundAlert,
} from '../lib';
import { useFlipList } from '../motion';
import type {
  CleanupAction,
  CleanupItem,
  DetectionBox,
  FlammableCategory,
  IncidentRecord,
  PatrolStateV3,
  ReviewAction,
  SentinelState,
} from '../types/sentinel';
import { CleanupItemCard } from './IncidentCard';
import { AddSpotGuide, LiveComposition } from './LiveComposition';
import { DangerLevelBadge } from './DangerLevelBadge';
import { WeeklyHotspotChart } from './WeeklyHotspotChart';
import { formatSerialPortCompact } from './gimbal/gimbalMath';
import { AnimatedNumber, SegmentedControl, type SegmentedOption } from './ui';

export interface OpsAnalyticsProps {
  data: SentinelState;
  onReviewIncident: (id: string, action: ReviewAction) => Promise<unknown> | void;
  onGotoSpot: (spotId: string) => Promise<unknown> | void;
  onCleanupAction?: (itemId: string, action: CleanupAction) => Promise<unknown> | void;
  onReviewCleanupItem?: (itemId: string, action: CleanupAction) => Promise<unknown> | void;
}

type OpsTab = 'queue' | 'history' | 'formula';
type QueueFilter = 'all' | 'flammable' | 'needs_human' | 'active';
type CsvMode = 'events' | 'spots';
type FormulaDemoRound = '1' | '2' | '3';
type FormulaDemoSpot = 'exit' | 'end';
type CopyState = 'idle' | 'copied' | 'error';
type TabSlideDirection = 'none' | 'left' | 'right';

const INITIAL_VISIBLE_LIMIT = 12;
const CSV_PREVIEW_LIMIT = 5;
const CADENCE_FOOTER_MAX_ITEMS = 3;

const TAB_INDEX: Readonly<Record<OpsTab, number>> = {
  queue: 0,
  history: 1,
  formula: 2,
};

const ESCALATION_LADDER = [
  {
    tier: 1,
    tag: 'R1',
    mult: '1.0×',
    zhTip: '第 1 轮 · 轮数系数 1.0×',
    enTip: 'Round 1 · 1.0× round multiplier',
  },
  {
    tier: 2,
    tag: 'R2',
    mult: '1.5×',
    zhTip: '第 2 轮 · 轮数系数 1.5×',
    enTip: 'Round 2 · 1.5× round multiplier',
  },
  {
    tier: 3,
    tag: 'R3+',
    mult: '2.0×',
    zhTip: '第 3 轮及以上 · 轮数系数封顶 2.0×',
    enTip: 'Round 3+ · 2.0× round multiplier cap',
  },
] as const;

function formatInt(value: number): string {
  return String(Math.round(value));
}

function isActiveCleanupItem(item: CleanupItem): boolean {
  return item.review_status === 'pending' || item.review_status === 'confirm_correct';
}

function hasExitObstruction(item: CleanupItem): boolean {
  return item.flags.includes('exit_obstruction');
}

function isUrgentItem(item: CleanupItem): boolean {
  return item.hazard_score > SOUND_ALERT_MIN_SCORE || hasExitObstruction(item);
}

/**
 * Removal order (what to clear first):
 *  1. still open before resolved
 *  2. blocks an exit / stairwell (escape route first)
 *  3. higher danger level (I > II > III > IV)
 *  4. higher hazard score (flammable x size x location x rounds)
 *  5. flammable before non-flammable / unknown
 *  6. older first (has been there longest)
 */
export function compareRemovalOrder(a: CleanupItem, b: CleanupItem): number {
  const activeA = isActiveCleanupItem(a) ? 0 : 1;
  const activeB = isActiveCleanupItem(b) ? 0 : 1;
  if (activeA !== activeB) return activeA - activeB;
  const obsA = hasExitObstruction(a) ? 0 : 1;
  const obsB = hasExitObstruction(b) ? 0 : 1;
  if (obsA !== obsB) return obsA - obsB;
  const lvA = a.danger_level ?? 0;
  const lvB = b.danger_level ?? 0;
  if (lvA !== lvB) return lvB - lvA;
  if (b.hazard_score !== a.hazard_score) return b.hazard_score - a.hazard_score;
  const flA = a.category === 'flammable' ? 0 : 1;
  const flB = b.category === 'flammable' ? 0 : 1;
  if (flA !== flB) return flA - flB;
  return a.first_seen.localeCompare(b.first_seen);
}

function removalReason(item: CleanupItem, t: (zh: string, en: string) => string): string {
  if (hasExitObstruction(item)) return t('挡住出口 / 楼梯，影响逃生', 'Blocks an exit / stairwell');
  if (item.sound_alert) return t('已触发声音报警', 'Sound alert raised');
  if ((item.danger_level ?? 0) >= 3) return t('危险等级高', 'High danger level');
  if (item.category === 'flammable' && item.occupancy_pct >= 20) return t('大量易燃物', 'Large flammable pile');
  if (item.category === 'flammable') return t('易燃物', 'Flammable');
  if (item.category === 'unknown') return t('认不出，需人工确认', 'Unrecognised, check by hand');
  return t('不易燃，占用通道', 'Non-flammable, takes up space');
}

function RemovalOrderPanel({ items }: { items: CleanupItem[] }) {
  const { t, spotLabel } = useLocale();
  const open = items.filter(isActiveCleanupItem).slice(0, 5);
  if (open.length < 2) return null;
  return (
    <div className="border-b border-[var(--border-subtle)] px-3.5 py-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-semibold text-[var(--text-primary)]">
          {t('建议清理顺序', 'Suggested removal order')}
        </span>
        <span
          className="text-[10.5px] text-[var(--text-tertiary)]"
          title={t(
            '先清挡出口的 → 危险等级高的 → 隐患分高的 → 易燃物优先 → 放得久的优先',
            'Exit blockers first, then danger level, hazard score, flammables, then the oldest'
          )}
        >
          {t('出口 > 等级 > 分数 > 易燃 > 时长', 'exit > level > score > flammable > age')}
        </span>
      </div>
      <ol className="space-y-1">
        {open.map((item, i) => (
          <li key={item.id} className="flex items-center gap-2 text-[12px]">
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${
                i === 0 ? 'bg-[#FF3B30] text-white' : 'bg-[var(--surface-2,#E5E5EA)] text-[var(--text-secondary)]'
              }`}
            >
              {i + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">
              {spotLabel(item.spot_name)} · {item.category === 'flammable'
                ? t('易燃物', 'Flammable')
                : item.category === 'non_flammable'
                  ? t('不易燃物', 'Non-flammable')
                  : t('认不出', 'Unknown')}{' '}
              <span className="tabular-nums text-[var(--text-tertiary)]">{item.occupancy_pct.toFixed(0)}%</span>
            </span>
            <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">{removalReason(item, t)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function escapeCsvCell(value: string | number | boolean): string {
  const raw = String(value ?? '');
  if (raw.includes(',') || raw.includes('"') || raw.includes('\n')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function formatLocalDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function fileBasename(rawPath: string | null | undefined): string {
  const trimmed = (rawPath ?? '').trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || trimmed;
}

const ASCII_PRINTABLE_RE = /^[\x20-\x7E\u00B7\u2026]+$/;

function isAsciiPrintable(text: string): boolean {
  return text.length > 0 && ASCII_PRINTABLE_RE.test(text);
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
  } else if (
    rawLabel.includes('metal') ||
    rawLabel.includes('chair') ||
    rawLabel.includes('bicycle')
  ) {
    category = 'non_flammable';
  }

  const locCoeff = inc.spot_id === 'C' ? 1.0 : 3.0;
  const rounds = Math.max(1, inc.streak || 1);
  const roundCoeff = computeRoundCoeff(rounds);
  const occPct = Math.round(inc.occupancy_ratio * 1000) / 10;
  const flammableCoeff =
    category === 'flammable' ? 2.0 : category === 'non_flammable' ? 0.2 : 1.0;
  const hazardScore = computeHazardScore(category, occPct, locCoeff, rounds);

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
    sound_alert: shouldTriggerSoundAlert(rounds, hazardScore, false),
    review_status: reviewStatus,
    snapshot_url: inc.snapshot_url,
    is_simulated: inc.is_simulated,
  };
}

function buildStateChangeCsv(
  items: readonly CleanupItem[],
  presets: SentinelState['presets'],
  matchMethod: string,
  matchCount: number
): string {
  const header =
    'timestamp,spot_id,match_method,match_count,state,object_id,category,confidence,occupancy_pct,rounds_present,hazard_score,sound_alert,redump_count,snapshot';
  const redumpBySpot = new Map<string, number>();
  for (const spot of presets) {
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
      .join(',')
  );
  return [header, ...rows].join('\n');
}

function buildSpotsScheduleCsv(
  presets: SentinelState['presets'],
  patrolSchedule: readonly string[] | undefined,
  isSimulated: boolean,
  spotLabel: (rawName: string) => string
): string {
  const header =
    'spot_id,spot_name,floor,location_coeff,aruco_id,redump_count,repeat_dumping,next_visits,is_simulated';
  const scheduleCounts = new Map<string, number>();
  for (const id of patrolSchedule ?? []) {
    scheduleCounts.set(id, (scheduleCounts.get(id) ?? 0) + 1);
  }
  const rows = presets.map((spot) => {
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
      isSimulated,
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return [header, ...rows].join('\n');
}

function resolveEffectiveEmptyState(data: SentinelState): PatrolStateV3 {
  if (data.v3_state) return data.v3_state;
  if (data.state === 'UNREADABLE') return 'UNREADABLE';
  if (data.state === 'MISALIGNED') return 'MISALIGNED';
  if (data.state === 'NO_REF') return 'NO_REF';
  return 'CLEAR';
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function OpsAnalyticsInner({
  data,
  onReviewIncident,
  onGotoSpot,
  onCleanupAction,
  onReviewCleanupItem,
}: OpsAnalyticsProps) {
  const { locale, t, spotLabel } = useLocale();
  const [activeTab, setActiveTab] = useState<OpsTab>('queue');
  const [tabSlideDir, setTabSlideDir] = useState<TabSlideDirection>('none');
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [showAllItems, setShowAllItems] = useState(false);
  const [csvMode, setCsvMode] = useState<CsvMode>('events');
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [demoRound, setDemoRound] = useState<FormulaDemoRound>('1');
  const [demoSpot, setDemoSpot] = useState<FormulaDemoSpot>('exit');
  const [staggerDone, setStaggerDone] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const prevTabIdxRef = useRef<number>(TAB_INDEX.queue);
  const copyTimerRef = useRef<number | null>(null);

  // Release initial mount stagger after first entrance (max 5*45ms + 440ms = 665ms) so FLIP reorder runs cleanly
  useEffect(() => {
    const timer = window.setTimeout(() => setStaggerDone(true), 700);
    return () => window.clearTimeout(timer);
  }, []);

  // Clear pending CSV copy feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleTabChange = useCallback((nextTab: OpsTab) => {
    const prevIdx = prevTabIdxRef.current;
    const nextIdx = TAB_INDEX[nextTab];
    if (nextIdx !== prevIdx) {
      setTabSlideDir(nextIdx > prevIdx ? 'right' : 'left');
      prevTabIdxRef.current = nextIdx;
    }
    setActiveTab(nextTab);
  }, []);

  // Unified cleanup queue: Active (pending + confirm_correct) ALWAYS pinned above Resolved,
  // sorted strictly descending by hazard_score so confirming a Rank #1 hazard NEVER demotes it.
  const sortedCleanupQueue = useMemo(() => {
    const rawItems: CleanupItem[] = Array.isArray(data.cleanup_queue)
      ? data.cleanup_queue
      : data.incidents.map((inc, idx) => adaptIncidentToCleanupItem(inc, idx + 1));

    return [...rawItems].sort(compareRemovalOrder);
  }, [data.cleanup_queue, data.incidents]);

  // Preserve global rank across filter pills
  const globalRankById = useMemo(() => {
    const map = new Map<string, number>();
    sortedCleanupQueue.forEach((item, idx) => {
      map.set(item.id, idx + 1);
    });
    return map;
  }, [sortedCleanupQueue]);

  const counts = useMemo(() => {
    let highRisk = 0;
    let active = 0;
    let flammable = 0;
    let needsHuman = 0;
    for (const item of sortedCleanupQueue) {
      const isAct = isActiveCleanupItem(item);
      if (isAct) {
        active += 1;
        if (isUrgentItem(item)) highRisk += 1;
      }
      if (item.category === 'flammable') flammable += 1;
      if (item.category === 'unknown' || item.flags.includes('needs_human')) needsHuman += 1;
    }
    const repeatSpots = data.presets.filter((p) => p.repeat_dumping).length;
    return {
      all: sortedCleanupQueue.length,
      highRisk,
      active,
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
        (item) => item.category === 'unknown' || item.flags.includes('needs_human')
      );
    }
    if (filter === 'active') {
      return sortedCleanupQueue.filter((item) => isActiveCleanupItem(item));
    }
    return sortedCleanupQueue;
  }, [sortedCleanupQueue, filter]);

  const displayedItems = useMemo(
    () => (showAllItems ? visibleItems : visibleItems.slice(0, INITIAL_VISIBLE_LIMIT)),
    [visibleItems, showAllItems]
  );
  const hiddenCount = Math.max(0, visibleItems.length - displayedItems.length);

  // Scroll-safe compositor WAAPI FLIP animation on Cleanup Priority Queue rank changes
  const orderedItemKeys = useMemo(
    () => (activeTab === 'queue' ? displayedItems.map((item) => item.id) : []),
    [activeTab, displayedItems]
  );
  useFlipList(orderedItemKeys, listRef);

  const handleCleanupItemAction = useCallback(
    (itemId: string, action: CleanupAction) => {
      const handler = onCleanupAction ?? onReviewCleanupItem;
      if (handler) {
        return handler(itemId, action);
      }
      if (action === 'mark_cleared' || action === 'confirm_correct') {
        return onReviewIncident(itemId, 'confirmed_cleared');
      }
      if (action === 'mark_wrong') {
        return onReviewIncident(itemId, 'false_positive');
      }
      return onReviewIncident(itemId, 'facility_updated');
    },
    [onCleanupAction, onReviewCleanupItem, onReviewIncident]
  );

  const handleFilterChange = useCallback((next: QueueFilter) => {
    setFilter(next);
    setShowAllItems(false);
  }, []);

  const isQueueSimulated = useMemo(
    () =>
      data.connection !== 'live_hardware' ||
      sortedCleanupQueue.some((item) => item.is_simulated || item.flags.includes('simulated')),
    [data.connection, sortedCleanupQueue]
  );

  // Guard CSV generation & date formatting strictly behind Tab 2 (`activeTab === 'history'`)
  const exportDateStamp = useMemo(
    () => (activeTab === 'history' ? formatLocalDateStamp() : ''),
    [activeTab]
  );
  const csvFilename =
    csvMode === 'events'
      ? `patrol_state_changes_${exportDateStamp}.csv`
      : `patrol_spot_schedule_${exportDateStamp}.csv`;

  const matchMethodRaw = data.spot_match?.method ?? data.recognition_mode ?? 'auto';
  const matchCountRaw = data.spot_match?.match_count ?? 0;

  const csvContent = useMemo(() => {
    if (activeTab !== 'history') return '';
    return csvMode === 'events'
      ? buildStateChangeCsv(sortedCleanupQueue, data.presets, matchMethodRaw, matchCountRaw)
      : buildSpotsScheduleCsv(
          data.presets,
          data.patrol_schedule,
          data.connection !== 'live_hardware',
          spotLabel
        );
  }, [
    activeTab,
    csvMode,
    sortedCleanupQueue,
    data.presets,
    data.patrol_schedule,
    data.connection,
    matchMethodRaw,
    matchCountRaw,
    spotLabel,
  ]);

  const scheduleCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of data.patrol_schedule ?? []) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [data.patrol_schedule]);

  const patrolRouteStops = useMemo(() => {
    const raw =
      Array.isArray(data.patrol_schedule) && data.patrol_schedule.length > 0
        ? data.patrol_schedule
        : data.presets.map((p) => p.id);
    return raw.length > 0 ? raw : ['A', 'B', 'C'];
  }, [data.patrol_schedule, data.presets]);

  const presetById = useMemo(() => {
    const map = new Map<string, SentinelState['presets'][number]>();
    for (const preset of data.presets) {
      map.set(preset.id, preset);
    }
    return map;
  }, [data.presets]);

  const handleCopyCsv = useCallback(async () => {
    if (!csvContent) return;
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(csvContent);
        ok = true;
      } else {
        ok = fallbackCopyText(csvContent);
      }
    } catch {
      ok = fallbackCopyText(csvContent);
    }
    setCopyState(ok ? 'copied' : 'error');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopyState('idle');
    }, 2200);
  }, [csvContent]);

  const handleDownloadCsv = useCallback(() => {
    if (!csvContent) return;
    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = csvFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [csvContent, csvFilename]);

  // Top-level SegmentedControl options (quiet monochrome count; short labels never clip at lg)
  const tabOptions = useMemo<ReadonlyArray<SegmentedOption<OpsTab>>>(
    () => [
      {
        value: 'queue',
        label: t('清理表', 'Order'),
        title: t('全楼统一清理顺序表', 'Unified Building Cleanup Order'),
        badge:
          counts.active > 0 ? (
            <span
              className={
                activeTab === 'queue'
                  ? 'num-mono text-[10.5px] font-medium text-current opacity-85'
                  : 'num-mono text-[10.5px] font-medium text-current'
              }
            >
              {counts.active}
            </span>
          ) : undefined,
      },
      {
        value: 'history',
        label: t('复堆史', 'History'),
        title: t('历史趋势与反复堆放调度', 'Repeat-Dumping History & Schedule'),
      },
      {
        value: 'formula',
        label: t('公式', 'Formula'),
        title: t('评分公式与实机遥测', 'Hazard Formula & Live Runtime'),
      },
    ],
    [t, counts.active, activeTab]
  );

  // Sliding filter pills inside Tab 1 (no provenance badge crammed into row)
  const filterOptions = useMemo<ReadonlyArray<SegmentedOption<QueueFilter>>>(
    () => [
      {
        value: 'all',
        label: t('全部', 'All'),
        badge: (
          <span
            className={
              filter === 'all'
                ? 'num-mono text-[10px] font-medium text-current opacity-85'
                : 'num-mono text-[10px] font-normal text-current'
            }
          >
            {counts.all}
          </span>
        ),
      },
      {
        value: 'flammable',
        label: t('易燃', 'Flam'),
        title: t('仅看 易燃物', 'Filter Flammable items'),
        badge: (
          <span
            className={
              filter === 'flammable'
                ? 'num-mono text-[10px] font-medium text-current opacity-85'
                : 'num-mono text-[10px] font-normal text-current'
            }
          >
            {counts.flammable}
          </span>
        ),
      },
      {
        value: 'needs_human',
        label: t('需人看', 'Human'),
        title: t('仅看认不出 / 需人工复核项', 'Filter Unknown / Needs Human items'),
        badge: (
          <span
            className={
              filter === 'needs_human'
                ? 'num-mono text-[10px] font-medium text-current opacity-85'
                : 'num-mono text-[10px] font-normal text-current'
            }
          >
            {counts.needsHuman}
          </span>
        ),
      },
      {
        value: 'active',
        label: t('待清', 'Active'),
        title: t('仅看未清理项', 'Filter uncleaned active items'),
      },
    ],
    [t, counts.all, counts.flammable, counts.needsHuman, filter]
  );

  const csvModeOptions = useMemo<ReadonlyArray<SegmentedOption<CsvMode>>>(
    () => [
      { value: 'events', label: t('日志', 'Log') },
      { value: 'spots', label: t('排程', 'Plan') },
    ],
    [t]
  );

  const formulaRoundOptions = useMemo<ReadonlyArray<SegmentedOption<FormulaDemoRound>>>(
    () => [
      { value: '1', label: t('第 1 轮', 'R1') },
      { value: '2', label: t('第 2 轮', 'R2') },
      { value: '3', label: t('第 3 轮+', 'R3+') },
    ],
    [t]
  );

  const formulaSpotOptions = useMemo<ReadonlyArray<SegmentedOption<FormulaDemoSpot>>>(
    () => [
      { value: 'exit', label: t('A · B 出口 ×3', 'A · B ×3') },
      { value: 'end', label: t('C 尽头 ×1', 'C ×1') },
    ],
    [t]
  );

  const nextSpotId = data.next_spot_id;
  const soundAlertActive = Boolean(data.sound_alert_active);
  const patrolRound = data.patrol_round ?? 1;
  const hostPlatform = formatHostPlatform(data.gimbal.host_platform, locale);
  const recognitionText = localizeMatchMethod(matchMethodRaw, locale);

  // Live Detector & Gimbal telemetry for Tab 3 Editorial Spec Ledger
  const detector = data.detector;
  const detectorModelName = fileBasename(detector?.model_path) || 'best.pt';
  const detectorModelIsAscii = isAsciiPrintable(detectorModelName);
  const detectorImgsz = detector?.imgsz ?? 416;
  const detectorFallbackText = localizeFallbackReason(detector?.fallback_reason, locale);
  const isRealDetector =
    detector?.kind === 'ultralytics' && !detector.simulated && Boolean(detector.main_model_loaded);
  const detectedServoIds =
    Array.isArray(data.gimbal.detected_ids) && data.gimbal.detected_ids.length > 0
      ? data.gimbal.detected_ids.join(' / ')
      : t('未检出', 'None');
  const detectedServoIdsIsAscii = isAsciiPrintable(detectedServoIds);
  const rawGimbalPort = (data.gimbal.port ?? '').trim();
  const gimbalPortLabel =
    !rawGimbalPort && !data.gimbal.simulated
      ? t('未连接串口', 'No port')
      : formatSerialPortCompact(rawGimbalPort, data.gimbal.simulated, locale);
  const gimbalPortIsAscii = isAsciiPrintable(gimbalPortLabel);

  // Interactive Formula Bench (13.0% occupancy, 10 : 5 : 1 ratio)
  const demoRoundNum = Number(demoRound);
  const demoLocCoeff = demoSpot === 'exit' ? 3.0 : 1.0;
  const demoRoundCoeff = computeRoundCoeff(demoRoundNum);
  const demoBoxScore = computeHazardScore('flammable', 13.0, demoLocCoeff, demoRoundNum);
  const demoUnknownScore = computeHazardScore('unknown', 13.0, demoLocCoeff, demoRoundNum);
  const demoChairScore = computeHazardScore('non_flammable', 13.0, demoLocCoeff, demoRoundNum);
  const demoBoxChime = shouldTriggerSoundAlert(demoRoundNum, demoBoxScore, false);
  const demoMaxScore = Math.max(demoBoxScore, 0.01);

  const effectiveEmptyState = resolveEffectiveEmptyState(data);
  const csvRowCount = csvMode === 'events' ? sortedCleanupQueue.length : data.presets.length;

  const tabGlideClass =
    tabSlideDir === 'right'
      ? 'tab-slide-right'
      : tabSlideDir === 'left'
        ? 'tab-slide-left'
        : '';

  return (
    <section
      className="glass-panel squircle-panel flex min-h-[380px] flex-col overflow-hidden lg:sticky lg:top-[60px] lg:h-[calc(100dvh-76px)] lg:max-h-[820px]"
      aria-label={t(
        '全楼统一清理顺序表与评分中心',
        'Unified Building Cleanup Queue and Scoring Console'
      )}
    >
      {/* Compact Single-Row Header (h-11) + Optical Segmented Tabs */}
      <div className="shrink-0">
        <div className="flex h-11 items-center justify-between gap-2 px-4">
          <h2 className="truncate text-[14px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('全楼统一清理顺序表', 'Cleanup Order')}
          </h2>

          {soundAlertActive ? (
            <span
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold"
              style={{ color: 'var(--sem-danger-text)' }}
              role="status"
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: 'var(--sem-danger-solid)' }}
              />
              <span>{t('响铃提醒', 'Chime')}</span>
            </span>
          ) : nextSpotId ? (
            <button
              type="button"
              onClick={() => void onGotoSpot(nextSpotId)}
              className="apple-press inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
              title={t(`下一站点位 ${nextSpotId}`, `Next scheduled spot ${nextSpotId}`)}
            >
              <span className={isAsciiPrintable(nextSpotId) ? 'num-mono' : 'font-sans'}>
                → {nextSpotId}
              </span>
            </button>
          ) : null}
        </div>

        <div className="px-3.5 pb-2.5">
          <SegmentedControl<OpsTab>
            value={activeTab}
            options={tabOptions}
            onChange={handleTabChange}
            ariaLabel={t('运维面板视图切换', 'Operations console views')}
            size="sm"
            role="tablist"
            fullWidth
          />
        </div>
        {data.danger_level && (
          <div className="px-3.5 pb-2.5">
            <DangerLevelBadge danger={data.danger_level} variant="banner" />
          </div>
        )}
      </div>

      {/* Scrollable De-Boxed Interior */}
      <div className="apple-scroll-clean flex flex-1 flex-col overflow-y-auto">
        {/* ======================== TAB 1: UNIFIED CLEANUP PRIORITY TABLE ======================== */}
        {activeTab === 'queue' && (
          <div
            key="queue"
            className={['flex min-h-full flex-1 flex-col', tabGlideClass].filter(Boolean).join(' ')}
          >
            {/* Full-Bleed Editorial Hairline Metric Band (0 shadows, 0 pastel boxes) */}
            <div className="grid shrink-0 grid-cols-3 divide-x divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              <div className="px-3.5 py-2.5">
                <div className="type-micro truncate text-[var(--text-muted)]">
                  {t('高危 / 阻塞', 'High / Block')}
                </div>
                <div className="mt-1 flex items-baseline">
                  <AnimatedNumber
                    value={counts.highRisk}
                    format={formatInt}
                    className={[
                      'num-display text-[24px] font-bold leading-none tracking-[-0.03em]',
                      counts.highRisk > 0
                        ? 'text-[var(--sem-danger-text)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span className="ml-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {t('项', 'urgent')}
                  </span>
                </div>
              </div>

              <div className="px-3.5 py-2.5">
                <div className="type-micro truncate text-[var(--text-muted)]">
                  {t('待清理', 'Active')}
                </div>
                <div className="mt-1 flex items-baseline">
                  <AnimatedNumber
                    value={counts.active}
                    format={formatInt}
                    className={[
                      'num-display text-[24px] font-bold leading-none tracking-[-0.03em]',
                      counts.active > 0
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span className="ml-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {t('项', 'items')}
                  </span>
                </div>
              </div>

              <div className="px-3.5 py-2.5">
                <div className="type-micro truncate text-[var(--text-muted)]">
                  {t('反复堆放', 'Repeat')}
                </div>
                <div className="mt-1 flex items-baseline">
                  <AnimatedNumber
                    value={counts.repeatSpots}
                    format={formatInt}
                    className={[
                      'num-display text-[24px] font-bold leading-none tracking-[-0.03em]',
                      counts.repeatSpots > 0
                        ? 'text-[var(--sem-warn-text)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span className="ml-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    {t('点位', 'spots')}
                  </span>
                </div>
              </div>
            </div>

            {/* Sliding Filter Strip */}
            <div className="shrink-0 border-b border-[var(--border-subtle)] px-3.5 py-2">
              <SegmentedControl<QueueFilter>
                value={filter}
                options={filterOptions}
                onChange={handleFilterChange}
                ariaLabel={t('筛选清理项', 'Filter cleanup items')}
                size="sm"
                fullWidth
              />
            </div>

            {/* Flush Editorial Hairline Cleanup Queue + Scroll-Safe FLIP */}
            {visibleItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-4 py-6">
                <QueueEmptyState
                  hasAnyItems={sortedCleanupQueue.length > 0}
                  filter={filter}
                  totalCount={counts.all}
                  v3State={effectiveEmptyState}
                  qualityReason={data.quality?.reason}
                  liveDetections={data.live_detection?.detections ?? data.detections ?? []}
                  onResetFilter={() => handleFilterChange('all')}
                />
              </div>
            ) : (
              <div ref={listRef} className="divide-y divide-[var(--border-subtle)]">
                {filter === 'all' && <RemovalOrderPanel items={sortedCleanupQueue} />}
                {displayedItems.map((item, idx) => (
                  <div
                    key={item.id}
                    className={staggerDone ? undefined : 'stagger-enter'}
                    style={
                      staggerDone
                        ? undefined
                        : ({ '--stagger-i': Math.min(idx, 5) } as CSSProperties)
                    }
                  >
                    <CleanupItemCard
                      item={item}
                      displayRank={globalRankById.get(item.id) ?? item.rank ?? 1}
                      isActiveSpot={item.spot_id === data.active_spot_id}
                      onCleanupAction={handleCleanupItemAction}
                      onGotoSpot={onGotoSpot}
                    />
                  </div>
                ))}

                {visibleItems.length > INITIAL_VISIBLE_LIMIT && (
                  <div className="px-3.5 py-2.5">
                    <button
                      type="button"
                      onClick={() => setShowAllItems((prev) => !prev)}
                      className="apple-press squircle-control inline-flex w-full cursor-pointer items-center justify-center gap-1.5 border border-[var(--border-subtle)] bg-transparent px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
                    >
                      {showAllItems ? (
                        <>
                          <ChevronUp className="h-3.5 w-3.5" strokeWidth={2} />
                          <span>
                            {t('收起至前 ', 'Show top ')}
                            <span className="num-mono">{INITIAL_VISIBLE_LIMIT}</span>
                            {t(' 条', '')}
                          </span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                          <span>
                            {t('展开更多（还有 ', 'Show more (')}
                            <span className="num-mono">{hiddenCount}</span>
                            {t(' 条）', ' more)')}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Serene Editorial Patrol Cadence & Escalation Block (balances right rail when <= 3 items) */}
            {visibleItems.length <= CADENCE_FOOTER_MAX_ITEMS && (
              <PatrolCadenceFooter
                routeStops={patrolRouteStops}
                activeSpotId={data.active_spot_id}
                presetById={presetById}
                scheduleCountMap={scheduleCountMap}
                patrolRound={patrolRound}
                patrolRunning={Boolean(data.patrol_running)}
                soundAlertActive={soundAlertActive}
                onGotoSpot={onGotoSpot}
                onOpenFormula={() => handleTabChange('formula')}
              />
            )}
          </div>
        )}

        {/* ======================== TAB 2: REPEAT HISTORY & SLIM 4-COL CSV ======================== */}
        {activeTab === 'history' && (
          <div
            key="history"
            className={['flex flex-col px-3.5 py-3', tabGlideClass].filter(Boolean).join(' ')}
          >
            <WeeklyHotspotChart
              hotspots={data.weekly_hotspots}
              presets={data.presets}
              patrolSchedule={data.patrol_schedule}
              nextSpotId={data.next_spot_id}
              repeatThreshold={data.repeat_threshold ?? 2}
              patrolRound={patrolRound}
              activeSpotId={data.active_spot_id}
              connection={data.connection}
              onSelectSpot={onGotoSpot}
            />

            {/* Editorial Hairline State-Change CSV Section */}
            <div className="mt-4 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="type-micro text-[var(--text-muted)]">
                    {t('状态变化日志', 'STATE-CHANGE LOG')}
                  </div>
                  <p
                    className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]"
                    title={csvFilename}
                  >
                    <span className="num-mono">{csvFilename}</span>
                    <span className="mx-1 text-[var(--text-dim)]">·</span>
                    <span className="num-mono">{csvRowCount}</span>
                    {t(' 行', ' rows')}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <SegmentedControl<CsvMode>
                    value={csvMode}
                    options={csvModeOptions}
                    onChange={setCsvMode}
                    ariaLabel={t('选择导出表类型', 'Select CSV export table')}
                    size="sm"
                  />

                  <button
                    type="button"
                    onClick={() => void handleCopyCsv()}
                    className="apple-press squircle-control inline-flex h-7 w-7 cursor-pointer items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-control)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
                    title={t('复制标准 CSV 到剪贴板', 'Copy canonical CSV to clipboard')}
                    aria-label={t('复制 CSV', 'Copy CSV')}
                  >
                    {copyState === 'copied' ? (
                      <Check
                        className="h-3.5 w-3.5"
                        style={{ color: 'var(--sem-clear-text)' }}
                        strokeWidth={2.3}
                      />
                    ) : (
                      <Copy className="h-3.5 w-3.5" strokeWidth={2} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    className="apple-press squircle-control inline-flex h-7 cursor-pointer items-center gap-1 px-2.5 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
                    style={{
                      backgroundColor: 'var(--action-primary-bg)',
                      color: 'var(--action-primary-fg)',
                    }}
                    title={t('导出标准 UTF-8 CSV 文件', 'Download canonical UTF-8 CSV file')}
                  >
                    <Download className="h-3 w-3" strokeWidth={2.2} />
                    <span>{t('导出', 'Export')}</span>
                  </button>
                </div>
              </div>

              {copyState === 'error' && (
                <p
                  className="mt-2 border-l-2 py-0.5 pl-2.5 text-[11px]"
                  style={{
                    borderColor: 'var(--sem-warn-solid)',
                    color: 'var(--sem-warn-text)',
                  }}
                >
                  {t(
                    '当前浏览器限制剪贴板写入，请点击右侧“导出”直接下载 CSV。',
                    'Clipboard access blocked in this browser — use Export to download CSV.'
                  )}
                </p>
              )}

              {/* Slim 4-Column Borderless Preview Table (0px horizontal overflow at 370px) */}
              <div className="mt-2.5 border-y border-[var(--border-subtle)]">
                {csvMode === 'events' ? (
                  sortedCleanupQueue.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                      {t('暂无状态变化记录（仅在发现或变更时写入）', 'No state-change rows logged yet')}
                    </div>
                  ) : (
                    <table className="w-full table-fixed border-collapse text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                          <th className="w-[34%] py-1.5 pr-2 font-medium">{t('点位', 'Spot')}</th>
                          <th className="w-[24%] py-1.5 pr-2 font-medium">{t('类别', 'Class')}</th>
                          <th className="w-[24%] py-1.5 pr-2 text-right font-medium">
                            {t('占比·轮', 'Occ·Rd')}
                          </th>
                          <th className="w-[18%] py-1.5 text-right font-medium">
                            {t('隐患分', 'Score')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {sortedCleanupQueue.slice(0, CSV_PREVIEW_LIMIT).map((item) => (
                          <tr key={item.id} className="text-[var(--text-secondary)]">
                            <td className="truncate py-1.5 pr-2 font-medium text-[var(--text-primary)]">
                              <span
                                className={
                                  isAsciiPrintable(item.spot_id) ? 'num-mono mr-1' : 'mr-1 font-sans'
                                }
                              >
                                {item.spot_id}
                              </span>
                              <span>{spotLabel(item.spot_name)}</span>
                            </td>
                            <td className="truncate py-1.5 pr-2">
                              {item.category === 'flammable'
                                ? t('易燃物', 'Flammable')
                                : item.category === 'non_flammable'
                                  ? t('不易燃', 'Non-Flam')
                                  : t('认不出', 'Unknown')}
                            </td>
                            <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                              <span className="num-mono">
                                {formatOccupancyPct(item.occupancy_pct)}
                              </span>
                              <span className="mx-1 text-[var(--text-dim)]">·</span>
                              {locale === 'zh' ? (
                                <>
                                  <span className="num-mono">{item.rounds_present}</span>
                                  <span>轮</span>
                                </>
                              ) : (
                                <span className="num-mono">R{item.rounds_present}</span>
                              )}
                            </td>
                            <td
                              className="py-1.5 text-right font-semibold whitespace-nowrap"
                              style={{
                                color: isUrgentItem(item)
                                  ? 'var(--sem-danger-text)'
                                  : 'var(--text-primary)',
                              }}
                            >
                              <span className="num-mono">
                                {formatHazardScore(item.hazard_score)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                ) : (
                  <table className="w-full table-fixed border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                        <th className="w-[42%] py-1.5 pr-2 font-medium">{t('点位', 'Spot')}</th>
                        <th className="w-[18%] py-1.5 pr-2 text-right font-medium">
                          {t('系数', 'Loc')}
                        </th>
                        <th className="w-[20%] py-1.5 pr-2 text-right font-medium">
                          {t('复堆', 'Redump')}
                        </th>
                        <th className="w-[20%] py-1.5 text-right font-medium">
                          {t('下轮', 'Next')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {data.presets.map((spot) => {
                        const redumps = spot.redump_count ?? 0;
                        const isRepeat = Boolean(spot.repeat_dumping);
                        const visits = scheduleCountMap.get(spot.id) ?? (isRepeat ? 2 : 1);
                        const locCoeff = spot.location_coeff ?? (spot.id === 'C' ? 1 : 3);
                        return (
                          <tr key={spot.id} className="text-[var(--text-secondary)]">
                            <td className="truncate py-1.5 pr-2 font-medium text-[var(--text-primary)]">
                              <span
                                className={
                                  isAsciiPrintable(spot.id) ? 'num-mono mr-1' : 'mr-1 font-sans'
                                }
                              >
                                {spot.id}
                              </span>
                              <span>{spotLabel(spot.name)}</span>
                            </td>
                            <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                              <span className="num-mono">×{locCoeff}</span>
                            </td>
                            <td
                              className="py-1.5 pr-2 text-right whitespace-nowrap"
                              style={{
                                color: isRepeat ? 'var(--sem-warn-text)' : 'var(--text-secondary)',
                              }}
                            >
                              <span className="num-mono font-medium">{redumps}</span>
                            </td>
                            <td className="py-1.5 text-right font-semibold whitespace-nowrap text-[var(--text-primary)]">
                              <span className="num-mono">{visits}×</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <p className="mt-2 text-[11px] leading-[1.48] text-[var(--text-muted)]">
                {csvMode === 'events' && sortedCleanupQueue.length > CSV_PREVIEW_LIMIT
                  ? t(
                      `预览前 ${CSV_PREVIEW_LIMIT} 条，导出包含全部 ${sortedCleanupQueue.length} 条状态变化记录（含时间、匹配方式与来源标记）。`,
                      `Showing top ${CSV_PREVIEW_LIMIT} of ${sortedCleanupQueue.length} state-change rows; CSV export includes full 14-column audit fields.`
                    )
                  : t(
                      '仅在状态变化或跨轮确认时写入，避免冗余空场记录；导出 UTF-8 CSV 含完整 14 列审计字段。',
                      'Writes strictly on state transitions and confirmed rounds (no CLEAR spam); exported UTF-8 CSV contains all 14 audit columns.'
                    )}
              </p>
            </div>
          </div>
        )}

        {/* ======================== TAB 3: EDITORIAL SPEC SHEET (01..04) ======================== */}
        {activeTab === 'formula' && (
          <div
            key="formula"
            className={['flex flex-col px-4 py-3', tabGlideClass].filter(Boolean).join(' ')}
          >
            {/* 01 HAZARD SCORING — Monochrome Ledger + 10:5:1 Live Proportional Ratio Bars */}
            <section className="pb-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="type-micro text-[var(--text-muted)]">
                  <span className="num-mono mr-1.5 text-[var(--text-dim)]">01</span>
                  {t('算分器', 'HAZARD SCORING')}
                </h3>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {t('两类 + 认不出', '2 Classes + Unknown')}
                </span>
              </div>

              <div className="squircle-control mt-2 bg-[var(--surface-sunken)] px-3 py-2 text-center text-[11.5px] font-medium text-[var(--text-primary)]">
                {t(
                  '隐患分 = 易燃系数 × 占通道% × 位置系数 × 轮数系数 ÷ 10',
                  'Score = Flammable × Occ% × Location × Round ÷ 10'
                )}
              </div>

              {/* Dual Optical Segmented Controls */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl<FormulaDemoSpot>
                  value={demoSpot}
                  options={formulaSpotOptions}
                  onChange={setDemoSpot}
                  ariaLabel={t('选择示例点位系数', 'Select demo spot location multiplier')}
                  size="sm"
                />
                <SegmentedControl<FormulaDemoRound>
                  value={demoRound}
                  options={formulaRoundOptions}
                  onChange={setDemoRound}
                  ariaLabel={t('选择示例放置轮数', 'Select demo round count')}
                  size="sm"
                />
              </div>

              {/* 3-Row Monochrome Ledger + Proportional Ratio Bars (10 : 5 : 1) */}
              <div className="mt-2.5 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                {[
                  {
                    key: 'flammable',
                    dot: 'var(--sem-danger-solid)',
                    scoreColor: 'var(--sem-danger-text)',
                    label: t('纸箱堆 · 易燃物', 'Cardboard · Flammable'),
                    factor: '2.0',
                    score: demoBoxScore,
                    ratio: demoBoxScore / demoMaxScore,
                    chime: demoBoxChime,
                  },
                  {
                    key: 'unknown',
                    dot: 'var(--sem-warn-solid)',
                    scoreColor: 'var(--sem-warn-text)',
                    label: t('未知物 · 认不出（需人看）', 'Unknown · Needs Human'),
                    factor: '1.0',
                    score: demoUnknownScore,
                    ratio: demoUnknownScore / demoMaxScore,
                    chime: false,
                  },
                  {
                    key: 'non_flammable',
                    dot: 'var(--sem-info-solid)',
                    scoreColor: 'var(--sem-info-text)',
                    label: t('同尺寸金属椅 · 不易燃物', 'Metal Chair · Non-Flammable'),
                    factor: '0.2',
                    score: demoChairScore,
                    ratio: demoChairScore / demoMaxScore,
                    chime: false,
                  },
                ].map((row) => (
                  <div key={row.key} className="py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: row.dot }}
                        />
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {row.label}
                        </span>
                        {row.chime && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-semibold text-white"
                            style={{ backgroundColor: 'var(--sem-danger-solid)' }}
                          >
                            {t('响铃', 'Chime')}
                          </span>
                        )}
                      </div>

                      <div className="shrink-0 whitespace-nowrap" style={{ color: row.scoreColor }}>
                        <AnimatedNumber
                          value={row.score}
                          format={formatHazardScore}
                          className="num-display text-[17px] font-bold"
                        />
                        <span className="ml-1 text-[11px] font-medium text-[var(--text-muted)]">
                          {t('分', 'pts')}
                        </span>
                      </div>
                    </div>

                    {/* Live Proportional Ratio Bar (GPU scaleX, 10 : 5 : 1 visual weight) */}
                    <div className="mt-1.5 flex items-center gap-2.5">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--surface-sunken)]">
                        <div
                          className="h-full w-full origin-left rounded-full"
                          style={{
                            backgroundColor: row.dot,
                            transform: `scaleX(${Math.max(0.04, Math.min(1, row.ratio))})`,
                            transition: 'transform 320ms var(--spring-snappy)',
                          }}
                        />
                      </div>
                      <span className="num-mono shrink-0 text-[10.5px] text-[var(--text-muted)]">
                        {row.factor} × 13.0% × {demoLocCoeff.toFixed(1)} ×{' '}
                        {demoRoundCoeff.toFixed(1)} ÷ 10
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Crisp Left-Rule Dual Chime Callout (zero pastel box) */}
              <div
                className="mt-3 border-l-2 py-0.5 pl-3 text-[11px] leading-[1.52] text-[var(--text-secondary)]"
                style={{ borderColor: 'var(--sem-danger-solid)' }}
              >
                <strong className="font-semibold text-[var(--text-primary)]">
                  {t('双轨响铃条件：', 'Dual Alert Chime: ')}
                </strong>
                {locale === 'zh' ? (
                  <>
                    ① 连续 ≥ <span className="num-mono">{SOUND_ALERT_MIN_ROUNDS}</span> 轮且隐患分
                    &gt; <span className="num-mono">{SOUND_ALERT_MIN_SCORE.toFixed(1)}</span>{' '}
                    分；② 逃生阻塞：任意类别在楼梯口 / 出口占通道 ≥{' '}
                    <span className="num-mono">{EXIT_OBSTRUCTION_THRESHOLD_PCT}%</span>
                    （其余点位 ≥{' '}
                    <span className="num-mono">{OTHER_OBSTRUCTION_THRESHOLD_PCT}%</span>
                    ）且连续 ≥ <span className="num-mono">{SOUND_ALERT_MIN_ROUNDS}</span> 轮。
                  </>
                ) : (
                  <>
                    (1) ≥ <span className="num-mono">{SOUND_ALERT_MIN_ROUNDS}</span> rounds &amp;
                    score &gt;{' '}
                    <span className="num-mono">{SOUND_ALERT_MIN_SCORE.toFixed(1)}</span> pts; or
                    (2) Exit Obstruction: any class occupying ≥{' '}
                    <span className="num-mono">{EXIT_OBSTRUCTION_THRESHOLD_PCT}%</span> at
                    stairwell/exit (≥{' '}
                    <span className="num-mono">{OTHER_OBSTRUCTION_THRESHOLD_PCT}%</span> elsewhere)
                    for ≥ <span className="num-mono">{SOUND_ALERT_MIN_ROUNDS}</span> rounds.
                  </>
                )}
              </div>

              <p className="mt-2 text-[11px] leading-[1.48] text-[var(--text-muted)]">
                {t(
                  '系数参考 CATAS 燃烧热负荷差异（易燃 2.0 vs 不易燃 0.2），轮数系数 1.0 → 1.5 → 2.0（封顶 2.0）；均为初始建议值，物业可按楼栋实际调整。',
                  'Starter weights reflect CATAS fire-load ratios (2.0 vs 0.2) with round factor 1.0 → 1.5 → 2.0 (cap 2.0), tunable by property management.'
                )}
              </p>
            </section>

            {/* 02 COMPARISON VS DETECTION-ONLY */}
            <section className="border-t border-[var(--border-subtle)] py-4">
              <h3 className="type-micro text-[var(--text-muted)]">
                <span className="num-mono mr-1.5 text-[var(--text-dim)]">02</span>
                {t('对比仅目标检测', 'VS DETECTION-ONLY')}
              </h3>

              <div className="mt-2 text-[11px]">
                <div className="grid grid-cols-12 border-b border-[var(--border-subtle)] py-1.5 font-semibold text-[var(--text-muted)]">
                  <div className="col-span-3">{t('维度', 'Axis')}</div>
                  <div className="col-span-4">{t('仅检测', 'Detect-Only')}</div>
                  <div className="col-span-5 text-[var(--text-primary)]">
                    {t('本系统', 'This System')}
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
                      axis: t('跨轮记忆', 'Duration'),
                      base: t('单帧孤立，无历史记忆', 'Stateless single frame'),
                      ours: t('跨轮加权，高危 / 阻塞响铃', 'IoU rounds; risk / exit chime'),
                    },
                    {
                      axis: t('巡查排程', 'Schedule'),
                      base: t('固定顺序，平均分配', 'Fixed equal cadence'),
                      ours: t('反复堆放自动排最前双检', 'Auto-prioritizes repeat spots'),
                    },
                    {
                      axis: t('未知与遮挡', 'Fail-Safe'),
                      base: t('未训物品漏报或硬猜', 'Misses unseen / guesses'),
                      ours: t('差分兜底标“需人看”+ 拒识', 'Diff Unknown + abstention'),
                    },
                  ].map((row) => (
                    <div key={row.axis} className="grid grid-cols-12 items-start gap-1 py-2">
                      <div className="col-span-3 font-medium text-[var(--text-primary)]">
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
            </section>

            {/* 03 LIVE DETECTOR & HARDWARE SPEC LEDGER */}
            <section className="border-t border-[var(--border-subtle)] py-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="type-micro text-[var(--text-muted)]">
                  <span className="num-mono mr-1.5 text-[var(--text-dim)]">03</span>
                  {t('实时遥测与诚实边界', 'LIVE TELEMETRY & PROVENANCE')}
                </h3>
                <span
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
                  style={{ color: 'var(--sem-clear-text)' }}
                >
                  <Lock className="h-3 w-3" strokeWidth={2.2} />
                  <span>{t('仅本地运行', 'Local Only')}</span>
                </span>
              </div>

              {detectorFallbackText && (
                <div
                  className="mt-2 border-l-2 py-0.5 pl-2.5 text-[11px] font-medium"
                  style={{
                    borderColor: 'var(--sem-danger-solid)',
                    color: 'var(--sem-danger-text)',
                  }}
                >
                  {t('模型回退：', 'Detector fallback: ')}
                  {detectorFallbackText}
                </div>
              )}

              <dl className="mt-2 divide-y divide-[var(--border-subtle)] text-[11.5px]">
                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('视觉检测器', 'Detector')}
                  </dt>
                  <dd className="min-w-0 truncate text-right font-medium text-[var(--text-primary)]">
                    {isRealDetector ? (
                      <>
                        <span className="num-mono">YOLO</span>
                        <span className="mx-1 text-[var(--text-dim)]">·</span>
                        <span className={detectorModelIsAscii ? 'num-mono' : 'font-sans'}>
                          {detectorModelName}
                        </span>
                        <span className="mx-1 text-[var(--text-dim)]">·</span>
                        <span className="num-mono">{detectorImgsz} px</span>
                      </>
                    ) : (
                      <>
                        <span>{t('集成仿真检测器', 'Mock Detector')}</span>
                        <span className="mx-1 text-[var(--text-dim)]">·</span>
                        <span className="num-mono">{detectorImgsz} px</span>
                      </>
                    )}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('行人遮罩', 'People Masking')}
                  </dt>
                  <dd className="text-right font-medium text-[var(--text-primary)]">
                    {detector?.people_masking
                      ? t('已启用（过滤路过行人）', 'Enabled (passersby masked)')
                      : t('未启用', 'Disabled')}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('ESP32 / 舵机总线', 'ESP32 / Servo Bus')}
                  </dt>
                  <dd className="min-w-0 truncate text-right font-medium text-[var(--text-primary)]">
                    <span>{data.gimbal.connected ? t('在线', 'Online') : t('离线', 'Offline')}</span>
                    <span className="mx-1 text-[var(--text-dim)]">·</span>
                    <span
                      className={gimbalPortIsAscii ? 'num-mono' : 'font-sans'}
                      title={rawGimbalPort || undefined}
                    >
                      {gimbalPortLabel}
                    </span>
                    <span className="mx-1 text-[var(--text-dim)]">·</span>
                    <span className={detectedServoIdsIsAscii ? 'num-mono' : 'font-sans'}>
                      ID {detectedServoIds}
                    </span>
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('边缘主机', 'Edge Host')}
                  </dt>
                  <dd
                    className="min-w-0 truncate text-right font-medium text-[var(--text-primary)]"
                    title={hostPlatform}
                  >
                    {hostPlatform}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('认地点工具', 'Spot Matcher')}
                  </dt>
                  <dd className="min-w-0 truncate text-right font-medium text-[var(--text-primary)]">
                    {recognitionText}
                    <span className="mx-1 text-[var(--text-dim)]">·</span>
                    <span className="text-[var(--text-muted)]">
                      {t('现成工具', 'Off-the-shelf')}
                    </span>
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-2 py-2">
                  <dt className="shrink-0 text-[var(--text-secondary)]">
                    {t('隐私边界', 'Privacy')}
                  </dt>
                  <dd className="text-right font-medium text-[var(--text-primary)]">
                    {t('零云端上传 · 无人脸识别', 'Zero cloud upload · No face ID')}
                  </dd>
                </div>
              </dl>

              {/* Quiet Inline T1-T4 Verification Readout */}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--sem-clear-solid)' }}
                  />
                  <span className="num-mono font-semibold text-[var(--text-primary)]">T1–T3</span>
                  <span>{t('宿主机联调通过', 'Host QA Passed')}</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        data.connection === 'live_hardware'
                          ? 'var(--sem-clear-solid)'
                          : 'var(--sem-warn-solid)',
                    }}
                  />
                  <span className="num-mono font-semibold text-[var(--text-primary)]">T4</span>
                  <span>
                    {data.connection === 'live_hardware'
                      ? t('树莓派 5 实机在线', 'Pi 5 Live Online')
                      : t('树莓派 5 实机待验收', 'Physical Pi 5 Pending')}
                  </span>
                </span>
              </div>
            </section>

            {/* 04 THREE-STEP REAL-BUILDING ROLLOUT */}
            <section className="border-t border-[var(--border-subtle)] pt-4 pb-1">
              <h3 className="type-micro text-[var(--text-muted)]">
                <span className="num-mono mr-1.5 text-[var(--text-dim)]">04</span>
                {t('三步落地', '3-STEP ROLLOUT')}
              </h3>

              <ol className="mt-2.5 divide-y divide-[var(--border-subtle)] text-[11.5px]">
                {[
                  {
                    step: '01',
                    title: t('单层试点', 'Single-Floor Pilot'),
                    desc: t(
                      '验证火灾隐患排序与物业现场清理先后一致',
                      'Validate hazard ranking alignment with on-site property cleanup order'
                    ),
                  },
                  {
                    step: '02',
                    title: t('存量监控 + 边缘主机', 'Existing CCTV + Edge Host'),
                    desc: t(
                      '直接接入既有楼道 RTSP 监控流，无需机械云台',
                      'Ingest existing corridor RTSP feeds on a local edge host with zero moving parts'
                    ),
                  },
                  {
                    step: '03',
                    title: t('小区复堆治理', 'Estate Repeat-Dumping View'),
                    desc: t(
                      '汇总跨楼栋反复堆放点位，辅助制定巡查与清障排班',
                      'Aggregate repeat-dumping spots across towers to guide patrol schedules'
                    ),
                  },
                ].map((item) => (
                  <li key={item.step} className="flex items-start gap-2.5 py-2">
                    <span className="num-mono mt-0.5 shrink-0 text-[11px] font-semibold text-[var(--text-dim)]">
                      {item.step}
                    </span>
                    <div className="min-w-0 leading-[1.48]">
                      <span className="font-semibold text-[var(--text-primary)]">{item.title}</span>
                      <span className="text-[var(--text-secondary)]">
                        {t('：', ': ')}
                        {item.desc}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </div>

      {/* Calm Bottom Hairline Provenance Footer (100% honest, zero row wrap) */}
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-[5px] w-[5px] shrink-0 rounded-full"
            style={{
              backgroundColor: isQueueSimulated
                ? 'var(--sem-review-solid)'
                : 'var(--sem-clear-solid)',
            }}
          />
          <span className="type-micro truncate text-[var(--text-muted)]">
            {isQueueSimulated
              ? t('集成仿真（非模型准确率）', 'Integration Sim · Not Model Accuracy')
              : t('树莓派 5 实机本地推理', 'Live Local Pi 5 Inference')}
          </span>
        </div>

        <span className="shrink-0 text-[11px] text-[var(--text-dim)]">
          {locale === 'zh' ? (
            <>
              第 <span className="num-mono font-medium text-[var(--text-secondary)]">{patrolRound}</span> 轮
            </>
          ) : (
            <span className="num-mono font-medium text-[var(--text-secondary)]">
              R{patrolRound}
            </span>
          )}
        </span>
      </footer>
    </section>
  );
}

interface QueueEmptyStateProps {
  hasAnyItems: boolean;
  filter: QueueFilter;
  totalCount: number;
  v3State: PatrolStateV3;
  qualityReason?: string | null;
  liveDetections?: DetectionBox[];
  onResetFilter: () => void;
}

function QueueEmptyState({
  hasAnyItems,
  filter,
  totalCount,
  v3State,
  qualityReason,
  liveDetections = [],
  onResetFilter,
}: QueueEmptyStateProps) {
  const { locale, t } = useLocale();

  if (hasAnyItems) {
    return (
      <div className="flex flex-col items-center justify-center py-6 text-center">
        <div
          className="flex h-10 w-10 items-center justify-center rounded-full"
          style={{
            backgroundColor: 'var(--sem-clear-tint)',
            color: 'var(--sem-clear-text)',
          }}
        >
          <ShieldCheck className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {filter === 'active'
            ? t('当前清理项均已处置', 'All Cleanup Items Handled')
            : filter === 'needs_human'
              ? t('暂无“需人看”未知物', 'No Needs-Human Items')
              : t('暂无 0 类易燃物记录', 'No Flammable Items')}
        </h3>
        <button
          type="button"
          onClick={onResetFilter}
          className="apple-press squircle-control mt-3 cursor-pointer px-3.5 py-1.5 text-[11.5px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
          style={{
            backgroundColor: 'var(--action-primary-bg)',
            color: 'var(--action-primary-fg)',
          }}
        >
          {t('查看全部（', 'Show All (')}
          <span className="num-mono">{totalCount}</span>
          {t('）', ')')}
        </button>
      </div>
    );
  }

  if (v3State === 'UNREADABLE') {
    return (
      <div className="flex flex-col items-center justify-center py-6 text-center">
        <div
          className="flex h-10 w-10 items-center justify-center rounded-full"
          style={{
            backgroundColor: 'var(--sem-review-tint)',
            color: 'var(--sem-review-text)',
          }}
        >
          <EyeOff className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {t('当前画面看不清（已拒识）', 'Frame Unreadable — Abstained')}
        </h3>
        <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {localizeQualityReason(qualityReason, locale)}
        </p>
      </div>
    );
  }

  if (v3State === 'MISALIGNED') {
    return (
      <div className="flex flex-col items-center justify-center py-6 text-center">
        <div
          className="flex h-10 w-10 items-center justify-center rounded-full"
          style={{
            backgroundColor: 'var(--sem-review-tint)',
            color: 'var(--sem-review-text)',
          }}
        >
          <AlertTriangle className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {t('视角对不准（暂停判读）', 'View Misaligned — Paused')}
        </h3>
        <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {t(
            '当前画面与点位基准图偏差过大，系统拒绝盲目作差；请回正摄像头或重采基准图。',
            'Live frame drifted too far from spot baseline. Re-center camera or recapture baseline before scoring.'
          )}
        </p>
      </div>
    );
  }

  if (v3State === 'UNKNOWN_SPOT') {
    return (
      <div className="flex w-full flex-col items-stretch gap-3 py-2">
        <div className="flex items-start gap-2.5 text-left">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ backgroundColor: 'var(--sem-review-tint)', color: 'var(--sem-review-text)' }}
          >
            <HelpCircle className="h-4 w-4" strokeWidth={1.9} />
          </div>
          <div className="flex flex-col">
            <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {t('这里还不是巡查点位', 'This view is not a patrol spot yet')}
            </h3>
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t(
                '下面照常显示画面里的易燃物和不易燃物，但不会计分、也不会进清理表，要先把这里添加为点位。',
                'Items in view are still shown below, but they are not scored or listed for cleanup until this view is added as a spot.'
              )}
            </p>
          </div>
        </div>
        <LiveComposition detections={liveDetections} />
        <AddSpotGuide />
      </div>
    );
  }

  if (v3State === 'NO_REF') {
    return (
      <div className="flex flex-col items-center justify-center py-6 text-center">
        <div
          className="flex h-10 w-10 items-center justify-center rounded-full"
          style={{
            backgroundColor: 'var(--sem-warn-tint)',
            color: 'var(--sem-warn-text)',
          }}
        >
          <Camera className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {t('未采基准图', 'No Baseline Captured')}
        </h3>
        <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {t(
            '这个点位还没有"清空时"的照片。物品照常识别计分；想多一层"画面变化"检查：等点位清空、云台停稳后，点画面上方的「采基准图」（或按 R），旁边的 ? 有详细说明。',
            'This spot has no clear-state photo yet. Items are still detected and scored; for the extra change check, wait until the spot is clear and the gimbal has settled, then press "Capture Ref" (or R) above the video. The ? next to it explains more.'
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-6 text-center">
      <div
        className="flex h-10 w-10 items-center justify-center rounded-full"
        style={{
          backgroundColor: 'var(--sem-clear-tint)',
          color: 'var(--sem-clear-text)',
        }}
      >
        <ShieldCheck className="h-5 w-5" strokeWidth={1.9} />
      </div>
      <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
        {t('全楼点位畅通', 'All Corridor Spots Clear')}
      </h3>
      <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
        {t(
          'A / B / C 巡查点位均无易燃物或障碍物堆积。发现新堆放时将按火灾隐患分自动排序。',
          'Spots A / B / C are unobstructed. New clutter will be scored automatically and ranked highest hazard first.'
        )}
      </p>
    </div>
  );
}

interface PatrolCadenceFooterProps {
  routeStops: readonly string[];
  activeSpotId: string | null | undefined;
  presetById: ReadonlyMap<string, SentinelState['presets'][number]>;
  scheduleCountMap: ReadonlyMap<string, number>;
  patrolRound: number;
  patrolRunning: boolean;
  soundAlertActive: boolean;
  onGotoSpot: (spotId: string) => Promise<unknown> | void;
  onOpenFormula: () => void;
}

function PatrolCadenceFooter({
  routeStops,
  activeSpotId,
  presetById,
  scheduleCountMap,
  patrolRound,
  patrolRunning,
  soundAlertActive,
  onGotoSpot,
  onOpenFormula,
}: PatrolCadenceFooterProps) {
  const { locale, t, spotLabel } = useLocale();
  const activeSlotIdx = activeSpotId ? routeStops.indexOf(activeSpotId) : -1;
  const effectiveRound = Math.max(1, patrolRound);
  const activeLadderTier = effectiveRound >= 3 ? 3 : effectiveRound;
  const seenRepeatSpots = new Set<string>();

  return (
    <aside
      className="mt-auto shrink-0 border-t border-[var(--border-subtle)] px-4 py-3"
      aria-label={t('巡检节拍与升级规则', 'Patrol Cadence and Escalation Rules')}
    >
      {/* Header Row: Editorial Micro-Title + Live Current Round Pill */}
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-micro truncate text-[var(--text-muted)]">
          {t('巡检节拍与升级规则', 'PATROL CADENCE & ESCALATION')}
        </h3>
        <span
          className="squircle-xs inline-flex shrink-0 items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2 py-0.5 text-[10.5px] whitespace-nowrap text-[var(--text-secondary)]"
          title={
            patrolRunning
              ? t('自动巡航进行中', 'Auto-patrol active')
              : t('手动待机中', 'Manual standby')
          }
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor: patrolRunning ? 'var(--sem-clear-solid)' : 'var(--text-muted)',
            }}
          />
          {locale === 'zh' ? (
            <span>
              第{' '}
              <span className="num-mono font-semibold text-[var(--text-primary)]">
                {patrolRound}
              </span>{' '}
              轮
            </span>
          ) : (
            <span className="num-mono font-semibold text-[var(--text-primary)]">
              Round {patrolRound}
            </span>
          )}
        </span>
      </div>

      {/* Row 1: Compact Live Interleaved Patrol Route (A — B — C / B ×2 — A — B — C) */}
      <div className="mt-2.5 flex items-center gap-2">
        <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
          {t('路线', 'Route')}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-y-1.5">
          {routeStops.map((stopId, idx) => {
            const preset = presetById.get(stopId);
            const visits = scheduleCountMap.get(stopId) ?? 1;
            const isRepeat = visits > 1 || Boolean(preset?.repeat_dumping);
            const showRepeatBadge = isRepeat && !seenRepeatSpots.has(stopId);
            if (showRepeatBadge) {
              seenRepeatSpots.add(stopId);
            }
            const isActiveSlot = idx === activeSlotIdx;
            const dotColor = soundAlertActive
              ? 'var(--sem-danger-solid)'
              : 'var(--sem-brand-solid)';
            const spotName = preset ? spotLabel(preset.name) : '';
            const tooltip = spotName
              ? t(`跳转点位 ${stopId} · ${spotName}`, `Jump to Spot ${stopId} · ${spotName}`)
              : t(`跳转点位 ${stopId}`, `Jump to Spot ${stopId}`);

            return (
              <div key={`${stopId}-${idx}`} className="inline-flex items-center">
                {idx > 0 && (
                  <span
                    aria-hidden="true"
                    className="mx-1.5 h-px w-3 shrink-0 bg-[var(--border-strong)]"
                  />
                )}
                <button
                  type="button"
                  onClick={() => void onGotoSpot(stopId)}
                  title={tooltip}
                  className={[
                    'apple-press squircle-xs inline-flex shrink-0 cursor-pointer items-center gap-1 border px-2 py-0.5 text-[11px] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]',
                    isActiveSlot
                      ? 'border-[var(--border-strong)] bg-[var(--surface-control)] font-semibold text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-transparent font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
                  ].join(' ')}
                >
                  {isActiveSlot && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                  )}
                  <span className={isAsciiPrintable(stopId) ? 'num-mono' : 'font-sans'}>
                    {stopId}
                  </span>
                  {showRepeatBadge && (
                    <span
                      className="num-mono text-[10px] font-semibold"
                      style={{ color: 'var(--sem-warn-text)' }}
                    >
                      ×{Math.max(2, visits)}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Row 2: 3-Step Escalation Ladder (R1 · 1.0× -> R2 · 1.5× -> R3+ · 2.0×) */}
      <div
        className="mt-2.5 flex items-center gap-1"
        aria-label={t('跨轮升级系数阶梯', 'Cross-round escalation multiplier ladder')}
      >
        {ESCALATION_LADDER.map((step, idx) => {
          const isCurrentTier = step.tier === activeLadderTier;
          return (
            <Fragment key={step.tag}>
              {idx > 0 && (
                <span aria-hidden="true" className="shrink-0 text-[10px] text-[var(--text-dim)]">
                  →
                </span>
              )}
              <div
                title={t(step.zhTip, step.enTip)}
                aria-current={isCurrentTier ? 'step' : undefined}
                className={[
                  'squircle-xs flex min-w-0 flex-1 items-center justify-center gap-1.5 border px-1.5 py-1 text-[10.5px] whitespace-nowrap transition-[background-color,border-color,color] duration-200',
                  isCurrentTier
                    ? 'border-[var(--border-strong)] bg-[var(--surface-control)] font-semibold text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-transparent font-medium text-[var(--text-muted)]',
                ].join(' ')}
              >
                {isCurrentTier && (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        soundAlertActive && step.tier >= 2
                          ? 'var(--sem-danger-solid)'
                          : 'var(--text-primary)',
                    }}
                  />
                )}
                <span className="num-mono">
                  {step.tag} · {step.mult}
                </span>
              </div>
            </Fragment>
          );
        })}
      </div>

      {/* Crisp 1-Line Chime Trigger Reminder */}
      <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor: soundAlertActive
                ? 'var(--sem-danger-solid)'
                : 'var(--text-muted)',
            }}
          />
          <span className="truncate">
            {locale === 'zh' ? (
              <>
                ≥
                <span className="num-mono font-medium text-[var(--text-primary)]">
                  {SOUND_ALERT_MIN_ROUNDS}
                </span>{' '}
                轮且 &gt;
                <span className="num-mono font-medium text-[var(--text-primary)]">
                  {SOUND_ALERT_MIN_SCORE.toFixed(1)}
                </span>{' '}
                分响铃
              </>
            ) : (
              <>
                Chime at ≥
                <span className="num-mono font-medium text-[var(--text-primary)]">
                  {SOUND_ALERT_MIN_ROUNDS}
                </span>{' '}
                rounds &amp; &gt;
                <span className="num-mono font-medium text-[var(--text-primary)]">
                  {SOUND_ALERT_MIN_SCORE.toFixed(1)}
                </span>{' '}
                pts
              </>
            )}
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenFormula}
          className="apple-press shrink-0 cursor-pointer whitespace-nowrap text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
        >
          {t('算分公式 →', 'Formula →')}
        </button>
      </div>
    </aside>
  );
}

export const OpsAnalytics = memo(OpsAnalyticsInner);
export default OpsAnalytics;
