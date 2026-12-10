import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Calculator,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Flame,
  HelpCircle,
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
import {
  formatClock,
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
  FlammableCategory,
  IncidentRecord,
  PatrolStateV3,
  ReviewAction,
  SentinelState,
} from '../types/sentinel';
import { CleanupItemCard } from './IncidentCard';
import { WeeklyHotspotChart } from './WeeklyHotspotChart';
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

const INITIAL_VISIBLE_LIMIT = 12;
const CSV_PREVIEW_LIMIT = 5;

function isActiveCleanupItem(item: CleanupItem): boolean {
  return item.review_status === 'pending' || item.review_status === 'confirm_correct';
}

function hasExitObstruction(item: CleanupItem): boolean {
  return item.flags.includes('exit_obstruction');
}

function isUrgentItem(item: CleanupItem): boolean {
  return item.hazard_score > SOUND_ALERT_MIN_SCORE || hasExitObstruction(item);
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
  // Canonical §5.7 State-Change-Only CSV Header (UTF-8)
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
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [showAllItems, setShowAllItems] = useState(false);
  const [csvMode, setCsvMode] = useState<CsvMode>('events');
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [demoRound, setDemoRound] = useState<FormulaDemoRound>('1');
  const [demoSpot, setDemoSpot] = useState<FormulaDemoSpot>('exit');

  const listRef = useRef<HTMLDivElement | null>(null);

  // Unified cleanup queue: Active (pending + confirm_correct) ALWAYS pinned above Resolved,
  // sorted strictly descending by hazard_score so confirming a Rank #1 hazard NEVER demotes it!
  const sortedCleanupQueue = useMemo(() => {
    const rawItems: CleanupItem[] = Array.isArray(data.cleanup_queue)
      ? data.cleanup_queue
      : data.incidents.map((inc, idx) => adaptIncidentToCleanupItem(inc, idx + 1));

    return [...rawItems].sort((a, b) => {
      const activeA = isActiveCleanupItem(a) ? 0 : 1;
      const activeB = isActiveCleanupItem(b) ? 0 : 1;
      if (activeA !== activeB) return activeA - activeB;
      if (b.hazard_score !== a.hazard_score) return b.hazard_score - a.hazard_score;
      const obsA = hasExitObstruction(a) ? 0 : 1;
      const obsB = hasExitObstruction(b) ? 0 : 1;
      if (obsA !== obsB) return obsA - obsB;
      if (b.rounds_present !== a.rounds_present) return b.rounds_present - a.rounds_present;
      return b.first_seen.localeCompare(a.first_seen);
    });
  }, [data.cleanup_queue, data.incidents]);

  // Preserve global rank across filter pills (1..N matching sorted order, or valid backend rank)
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

  // Compositor-threaded WAAPI FLIP animation on Cleanup Priority Queue rank changes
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

  const isQueueSimulated = useMemo(
    () =>
      data.connection !== 'live_hardware' ||
      sortedCleanupQueue.some((item) => item.is_simulated || item.flags.includes('simulated')),
    [data.connection, sortedCleanupQueue]
  );

  // Guard CSV generation strictly behind Tab 2 (`activeTab === 'history'`) — zero 10Hz waste on Tab 1!
  const exportDateStamp = formatLocalDateStamp();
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
    if (activeTab !== 'history') return new Map<string, number>();
    const map = new Map<string, number>();
    for (const id of data.patrol_schedule ?? []) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [activeTab, data.patrol_schedule]);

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
    window.setTimeout(() => setCopyState('idle'), 2200);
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

  // Top-level SegmentedControl options (short labels so 3rd tab NEVER clips at 1024px `lg`)
  const tabOptions = useMemo<ReadonlyArray<SegmentedOption<OpsTab>>>(
    () => [
      {
        value: 'queue',
        label: t('清理表', 'Order'),
        title: t('全楼统一清理顺序表', 'Unified Building Cleanup Order'),
        badge: (
          <span
            className={[
              'inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-semibold',
              counts.highRisk > 0 || counts.active > 0
                ? 'text-white'
                : 'text-[var(--text-secondary)]',
            ].join(' ')}
            style={{
              backgroundColor:
                counts.highRisk > 0
                  ? 'var(--sem-danger-solid)'
                  : counts.active > 0
                    ? 'var(--sem-warn-solid)'
                    : 'var(--surface-sunken)',
            }}
          >
            {counts.active}
          </span>
        ),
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
    [t, counts.highRisk, counts.active]
  );

  const csvModeOptions = useMemo<ReadonlyArray<SegmentedOption<CsvMode>>>(
    () => [
      { value: 'events', label: t('变化日志', 'Changes') },
      { value: 'spots', label: t('点位调度', 'Schedule') },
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
  const hostPlatform = formatHostPlatform(data.gimbal.host_platform, locale);
  const recognitionText = localizeMatchMethod(matchMethodRaw, locale);

  // Live Detector & Gimbal telemetry for Tab 3 Matrix
  const detector = data.detector;
  const detectorModelName = fileBasename(detector?.model_path) || 'best.pt';
  const detectorImgsz = detector?.imgsz ?? 416;
  const detectorFallbackText = localizeFallbackReason(detector?.fallback_reason, locale);
  const isRealDetector =
    detector?.kind === 'ultralytics' && !detector.simulated && Boolean(detector.main_model_loaded);
  const detectedServoIds =
    Array.isArray(data.gimbal.detected_ids) && data.gimbal.detected_ids.length > 0
      ? data.gimbal.detected_ids.join(' / ')
      : t('未检出', 'None');
  const gimbalPortLabel =
    (data.gimbal.port ?? '').trim().toLowerCase() === 'sim-bus'
      ? t('仿真总线', 'Sim Bus')
      : data.gimbal.port || t('未连接串口', 'No port');

  // Interactive §5.3 Formula Bench calculations (13.0% occupancy)
  const demoRoundNum = Number(demoRound);
  const demoLocCoeff = demoSpot === 'exit' ? 3.0 : 1.0;
  const demoRoundCoeff = computeRoundCoeff(demoRoundNum);
  const demoBoxScore = computeHazardScore('flammable', 13.0, demoLocCoeff, demoRoundNum);
  const demoUnknownScore = computeHazardScore('unknown', 13.0, demoLocCoeff, demoRoundNum);
  const demoChairScore = computeHazardScore('non_flammable', 13.0, demoLocCoeff, demoRoundNum);
  const demoBoxChime = shouldTriggerSoundAlert(demoRoundNum, demoBoxScore, false);

  const effectiveEmptyState = resolveEffectiveEmptyState(data);
  const csvRowCount = csvMode === 'events' ? sortedCleanupQueue.length : data.presets.length;

  return (
    <section
      className="glass-panel flex min-h-[380px] flex-col overflow-hidden rounded-[var(--radius-lg)] lg:sticky lg:top-[60px] lg:h-[calc(100dvh-76px)] lg:max-h-[820px]"
      aria-label={t(
        '全楼统一清理顺序表与评分中心',
        'Unified Building Cleanup Queue and Scoring Console'
      )}
    >
      {/* Header & Spring-Sliding Segmented Tabs */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-[14.5px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {t('全楼统一清理顺序表', 'Unified Cleanup Order')}
            </h2>
            <p className="truncate text-[11px] text-[var(--text-secondary)]">
              {t(
                '火灾隐患分排序、反复堆放与实机遥测',
                'Hazard ranking, repeat-dumping & live telemetry'
              )}
            </p>
          </div>

          {soundAlertActive ? (
            <span
              className="animate-sentinel-chime inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold"
              style={{
                backgroundColor: 'var(--sem-danger-tint)',
                color: 'var(--sem-danger-text)',
                borderColor: 'var(--sem-danger-border)',
              }}
            >
              <Volume2 className="h-3 w-3 shrink-0" strokeWidth={2.2} />
              <span>{t('响铃提醒', 'Alert Chime')}</span>
            </span>
          ) : nextSpotId ? (
            <button
              type="button"
              onClick={() => void onGotoSpot(nextSpotId)}
              className="motion-press inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
              style={{
                backgroundColor: 'var(--sem-brand-tint)',
                color: 'var(--sem-brand-text)',
                borderColor: 'var(--sem-brand-border)',
              }}
              title={t(
                `点击跳转至下一站点位 ${nextSpotId}`,
                `Jump to next scheduled spot ${nextSpotId}`
              )}
            >
              <Navigation className="h-3 w-3 shrink-0" strokeWidth={2.2} />
              <span>{t(`下一站：${nextSpotId}`, `Next: ${nextSpotId}`)}</span>
            </button>
          ) : null}
        </div>

        <div className="mt-2.5">
          <SegmentedControl<OpsTab>
            value={activeTab}
            options={tabOptions}
            onChange={setActiveTab}
            ariaLabel={t('运维面板视图切换', 'Operations console views')}
            size="sm"
            role="tablist"
            fullWidth
          />
        </div>
      </div>

      {/* Scrollable Panel Body */}
      <div className="apple-scroll-clean flex-1 overflow-y-auto px-3.5 py-3">
        {/* ======================== TAB 1: UNIFIED CLEANUP PRIORITY TABLE ======================== */}
        {activeTab === 'queue' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-2.5">
            {/* Top KPI Micro-Strip */}
            <div className="grid grid-cols-3 gap-2">
              <div
                className="rounded-[var(--radius-md)] border px-2.5 py-2"
                style={{
                  backgroundColor:
                    counts.highRisk > 0 ? 'var(--sem-danger-tint)' : 'var(--surface-card)',
                  borderColor:
                    counts.highRisk > 0 ? 'var(--sem-danger-border)' : 'var(--border-subtle)',
                  boxShadow: 'var(--elev-1)',
                }}
              >
                <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                  <Flame
                    className="h-3 w-3 shrink-0"
                    style={{
                      color: counts.highRisk > 0 ? 'var(--sem-danger-text)' : 'var(--text-muted)',
                    }}
                    strokeWidth={2.2}
                  />
                  <span className="truncate">{t('高危 / 阻塞', 'High / Block')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                  <span
                    className="telemetry-num text-[19px] font-semibold tracking-[-0.03em]"
                    style={{
                      color:
                        counts.highRisk > 0 ? 'var(--sem-danger-text)' : 'var(--text-primary)',
                    }}
                  >
                    {counts.highRisk}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('优先', 'urgent')}
                  </span>
                </div>
              </div>

              <div
                className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
                style={{ boxShadow: 'var(--elev-1)' }}
              >
                <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                  <Inbox
                    className="h-3 w-3 shrink-0"
                    style={{ color: 'var(--sem-warn-text)' }}
                    strokeWidth={2.1}
                  />
                  <span className="truncate">{t('待清理', 'Active')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                  <span
                    className="telemetry-num text-[19px] font-semibold tracking-[-0.03em]"
                    style={{
                      color: counts.active > 0 ? 'var(--sem-warn-text)' : 'var(--sem-clear-text)',
                    }}
                  >
                    {counts.active}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('项', 'items')}
                  </span>
                </div>
              </div>

              <div
                className="rounded-[var(--radius-md)] border px-2.5 py-2"
                style={{
                  backgroundColor:
                    counts.repeatSpots > 0 ? 'var(--sem-warn-tint)' : 'var(--surface-card)',
                  borderColor:
                    counts.repeatSpots > 0 ? 'var(--sem-warn-border)' : 'var(--border-subtle)',
                  boxShadow: 'var(--elev-1)',
                }}
              >
                <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                  <Repeat
                    className="h-3 w-3 shrink-0"
                    style={{
                      color: counts.repeatSpots > 0 ? 'var(--sem-warn-text)' : 'var(--text-muted)',
                    }}
                    strokeWidth={2.1}
                  />
                  <span className="truncate">{t('反复堆放', 'Repeat')}</span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                  <span
                    className="telemetry-num text-[19px] font-semibold tracking-[-0.03em]"
                    style={{
                      color:
                        counts.repeatSpots > 0 ? 'var(--sem-warn-text)' : 'var(--text-primary)',
                    }}
                  >
                    {counts.repeatSpots}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('点位', 'spots')}
                  </span>
                </div>
              </div>
            </div>

            {/* Filter Pills + Single Queue-Level Simulation Provenance Pill */}
            <div className="flex flex-wrap items-center justify-between gap-1.5">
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
                    { id: 'active', label: t('待清理', 'Active'), count: counts.active },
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
                      className="motion-press inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--text-primary)',
                              color: 'var(--surface-card)',
                              borderColor: 'transparent',
                            }
                          : {
                              backgroundColor: 'var(--surface-control)',
                              color: 'var(--text-secondary)',
                              borderColor: 'transparent',
                            }
                      }
                    >
                      <span>{item.label}</span>
                      <span className="font-mono text-[10px] opacity-80">{item.count}</span>
                    </button>
                  );
                })}
              </div>

              {isQueueSimulated ? (
                <span
                  className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--sem-review-tint)',
                    color: 'var(--sem-review-text)',
                    borderColor: 'var(--sem-review-border)',
                  }}
                  title={t(
                    '流程集成仿真数据，不代表真实模型检测准确率',
                    'Pipeline integration simulation — not real YOLO model accuracy'
                  )}
                >
                  {t('集成仿真（非准确率）', 'Integration Sim')}
                </span>
              ) : (
                <span className="hidden shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] sm:inline-flex">
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>{t('按隐患分降序', 'By score')}</span>
                </span>
              )}
            </div>

            {/* Ranked FLIP Cleanup Queue OR Accurate State-Aware Empty State */}
            {visibleItems.length === 0 ? (
              <QueueEmptyState
                hasAnyItems={sortedCleanupQueue.length > 0}
                filter={filter}
                totalCount={counts.all}
                v3State={effectiveEmptyState}
                qualityReason={data.quality?.reason}
                onResetFilter={() => setFilter('all')}
              />
            ) : (
              <div ref={listRef} className="flex flex-col gap-2">
                {displayedItems.map((item) => (
                  <CleanupItemCard
                    key={item.id}
                    item={item}
                    displayRank={globalRankById.get(item.id) ?? item.rank ?? 1}
                    isActiveSpot={item.spot_id === data.active_spot_id}
                    onCleanupAction={handleCleanupItemAction}
                    onGotoSpot={onGotoSpot}
                  />
                ))}

                {visibleItems.length > INITIAL_VISIBLE_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllItems((prev) => !prev)}
                    className="motion-press mt-0.5 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    {showAllItems ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" strokeWidth={2} />
                        <span>
                          {t(
                            `收起至前 ${INITIAL_VISIBLE_LIMIT} 条`,
                            `Show top ${INITIAL_VISIBLE_LIMIT}`
                          )}
                        </span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                        <span>
                          {t(
                            `展开更多（还有 ${hiddenCount} 条）`,
                            `Show more (${hiddenCount} more)`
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

        {/* ======================== TAB 2: REPEAT HISTORY & LOCALIZED CSV ======================== */}
        {activeTab === 'history' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-3">
            <WeeklyHotspotChart
              hotspots={data.weekly_hotspots}
              presets={data.presets}
              patrolSchedule={data.patrol_schedule}
              nextSpotId={data.next_spot_id}
              repeatThreshold={data.repeat_threshold ?? 2}
              patrolRound={data.patrol_round ?? 1}
              activeSpotId={data.active_spot_id}
              connection={data.connection}
              onSelectSpot={onGotoSpot}
            />

            {/* §5.7 State-Change-Only CSV Preview (Localized Table) + Canonical UTF-8 Export */}
            <div
              className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3"
              style={{ boxShadow: 'var(--elev-1)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-control)] text-[var(--text-primary)]">
                    <FileSpreadsheet className="h-3.5 w-3.5" strokeWidth={2} />
                  </div>
                  <div className="min-w-0">
                    <h4 className="truncate text-[12.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                      {t('状态变化日志导出', 'State-Change CSV Export')}
                    </h4>
                    <p
                      className="truncate font-mono text-[10.5px] text-[var(--text-muted)]"
                      title={csvFilename}
                    >
                      {csvFilename} · {t(`共 ${csvRowCount} 行`, `${csvRowCount} rows`)}
                    </p>
                  </div>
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
                    className="motion-press inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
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
                    className="motion-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
                    style={{ backgroundColor: 'var(--sem-brand-solid)' }}
                    title={t('导出标准 UTF-8 CSV 文件', 'Download canonical UTF-8 CSV file')}
                  >
                    <Download className="h-3 w-3" strokeWidth={2.2} />
                    <span>{t('导出', 'Export')}</span>
                  </button>
                </div>
              </div>

              {copyState === 'error' && (
                <p
                  className="mt-2 rounded-[var(--radius-sm)] border px-2.5 py-1 text-[11px]"
                  style={{
                    backgroundColor: 'var(--sem-warn-tint)',
                    color: 'var(--sem-warn-text)',
                    borderColor: 'var(--sem-warn-border)',
                  }}
                >
                  {t(
                    '当前浏览器限制剪贴板写入，请点击右侧“导出”直接下载 CSV。',
                    'Clipboard access blocked in this browser — use Export to download CSV.'
                  )}
                </p>
              )}

              {/* Zero-Mixing Localized Table Preview (canonical §5.7 UTF-8 used on Copy/Export) */}
              <div className="apple-scroll-clean mt-2.5 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)]">
                {csvMode === 'events' ? (
                  sortedCleanupQueue.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                      {t('暂无状态变化记录（仅在发现或变更时写入）', 'No state-change rows logged yet')}
                    </div>
                  ) : (
                    <table className="w-full border-collapse text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                          <th className="px-2 py-1.5 font-medium">{t('时间', 'Time')}</th>
                          <th className="px-2 py-1.5 font-medium">{t('点位', 'Spot')}</th>
                          <th className="px-2 py-1.5 font-medium">{t('类别', 'Class')}</th>
                          <th className="px-2 py-1.5 text-right font-medium">{t('占通道', 'Occ')}</th>
                          <th className="px-2 py-1.5 text-right font-medium">{t('轮数', 'Rd')}</th>
                          <th className="px-2 py-1.5 text-right font-medium">{t('隐患分', 'Score')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {sortedCleanupQueue.slice(0, CSV_PREVIEW_LIMIT).map((item) => (
                          <tr key={item.id} className="text-[var(--text-secondary)]">
                            <td className="px-2 py-1.5 font-mono whitespace-nowrap">
                              {formatClock(item.first_seen)}
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap font-medium text-[var(--text-primary)]">
                              {item.spot_id} {spotLabel(item.spot_name)}
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap">
                              {item.category === 'flammable'
                                ? t('0 易燃物', '0 Flammable')
                                : item.category === 'non_flammable'
                                  ? t('1 不易燃物', '1 Non-Flammable')
                                  : t('认不出', 'Unknown')}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              {formatOccupancyPct(item.occupancy_pct)}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              {t(`第 ${item.rounds_present} 轮`, `R${item.rounds_present}`)}
                            </td>
                            <td
                              className="px-2 py-1.5 text-right font-mono font-semibold whitespace-nowrap"
                              style={{
                                color: isUrgentItem(item)
                                  ? 'var(--sem-danger-text)'
                                  : 'var(--text-primary)',
                              }}
                            >
                              {formatHazardScore(item.hazard_score)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                ) : (
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                        <th className="px-2 py-1.5 font-medium">{t('点位', 'Spot')}</th>
                        <th className="px-2 py-1.5 text-right font-medium">{t('位置系数', 'Loc')}</th>
                        <th className="px-2 py-1.5 text-right font-medium">{t('清了又堆', 'Redumps')}</th>
                        <th className="px-2 py-1.5 text-center font-medium">{t('反复堆放', 'Repeat')}</th>
                        <th className="px-2 py-1.5 text-right font-medium">{t('下轮频次', 'Visits')}</th>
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
                            <td className="px-2 py-1.5 whitespace-nowrap font-medium text-[var(--text-primary)]">
                              {spot.id} {spotLabel(spot.name)}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              ×{locCoeff}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              {redumps}
                            </td>
                            <td className="px-2 py-1.5 text-center whitespace-nowrap">
                              <span
                                className="inline-flex rounded-full px-1.5 py-[1px] text-[10.5px] font-semibold"
                                style={
                                  isRepeat
                                    ? {
                                        backgroundColor: 'var(--sem-warn-tint)',
                                        color: 'var(--sem-warn-text)',
                                      }
                                    : {
                                        color: 'var(--text-muted)',
                                      }
                                }
                              >
                                {isRepeat ? t('是', 'Yes') : t('否', 'No')}
                              </span>
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono font-semibold whitespace-nowrap text-[var(--text-primary)]">
                              {visits}×
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {csvMode === 'events' && sortedCleanupQueue.length > CSV_PREVIEW_LIMIT && (
                <p className="mt-1.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                  {t(
                    `预览前 ${CSV_PREVIEW_LIMIT} 行，导出文件包含全部 ${sortedCleanupQueue.length} 行标准 §5.7 UTF-8 字段。`,
                    `Previewing top ${CSV_PREVIEW_LIMIT} rows — export includes all ${sortedCleanupQueue.length} canonical §5.7 UTF-8 rows.`
                  )}
                </p>
              )}

              <p className="mt-1.5 text-[11px] leading-[1.45] text-[var(--text-muted)]">
                {t(
                  '仅记录状态变化与跨轮确认事件（不写冗余空场行）；导出 CSV 按标准 14 列字段输出，含数据来源标记。',
                  'Logs strictly on state transitions and confirmed rounds (no CLEAR spam); exported CSV uses the canonical 14-column schema with provenance.'
                )}
              </p>
            </div>
          </div>
        )}

        {/* ======================== TAB 3: FORMULA BENCH & LIVE RUNTIME MATRIX ======================== */}
        {activeTab === 'formula' && (
          <div className="animate-sentinel-fade-up flex flex-col gap-3">
            {/* Interactive §5.3 Formula Bench + Evacuation Obstruction Rule */}
            <div
              className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5"
              style={{ boxShadow: 'var(--elev-1)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                  <Calculator
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: 'var(--sem-brand-text)' }}
                    strokeWidth={2.1}
                  />
                  <span>{t('火灾隐患分交互算分器', 'Interactive Hazard Formula')}</span>
                </span>
                <span className="rounded-full bg-[var(--surface-sunken)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                  {t('两类 + 认不出', '2 Classes + Unknown')}
                </span>
              </div>

              <div className="mt-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2.5 py-2 text-center font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                {t(
                  '隐患分 = 易燃系数 × 占通道% × 位置系数 × 放置轮数系数 ÷ 10',
                  'Score = Flammable × Occ% × Location × Round ÷ 10'
                )}
              </div>

              {/* Dual Segmented Controls: Spot Multiplier + Round Multiplier */}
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

              <div className="mt-2.5 flex flex-col gap-1.5">
                {/* 0 Flammable — --sem-danger-* */}
                <div
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2"
                  style={{
                    backgroundColor: 'var(--sem-danger-tint)',
                    borderColor: 'var(--sem-danger-border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: 'var(--sem-danger-solid)' }}
                      />
                      <span>{t('纸箱堆（0 易燃物 ×2.0）', 'Cardboard (0 Flammable ×2.0)')}</span>
                      {demoBoxChime && (
                        <span
                          className="rounded-full px-1.5 py-[1px] text-[10px] font-semibold text-white"
                          style={{ backgroundColor: 'var(--sem-danger-solid)' }}
                        >
                          {t('触发响铃', 'Chime')}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      2.0 × 13.0% × {demoLocCoeff.toFixed(1)} × {demoRoundCoeff.toFixed(1)} ÷ 10
                    </div>
                  </div>
                  <div
                    className="shrink-0 font-mono text-[15px] font-bold whitespace-nowrap"
                    style={{ color: 'var(--sem-danger-text)' }}
                  >
                    <AnimatedNumber value={demoBoxScore} format={formatHazardScore} />{' '}
                    <span className="text-[11px] font-semibold">{t('分', 'pts')}</span>
                  </div>
                </div>

                {/* Unknown — --sem-warn-* amber (strictly NOT indigo!) */}
                <div
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5"
                  style={{
                    backgroundColor: 'var(--sem-warn-tint)',
                    borderColor: 'var(--sem-warn-border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <Eye
                        className="h-3 w-3 shrink-0"
                        style={{ color: 'var(--sem-warn-text)' }}
                      />
                      <span>{t('未知物（认不出 ×1.0 · 需人看）', 'Unknown (×1.0 · Needs Human)')}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      1.0 × 13.0% × {demoLocCoeff.toFixed(1)} × {demoRoundCoeff.toFixed(1)} ÷ 10
                    </div>
                  </div>
                  <div
                    className="shrink-0 font-mono text-[14px] font-bold whitespace-nowrap"
                    style={{ color: 'var(--sem-warn-text)' }}
                  >
                    <AnimatedNumber value={demoUnknownScore} format={formatHazardScore} />{' '}
                    <span className="text-[11px] font-semibold">{t('分', 'pts')}</span>
                  </div>
                </div>

                {/* 1 Non-Flammable — --sem-info-* cyan (strictly NEVER green!) */}
                <div
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5"
                  style={{
                    backgroundColor: 'var(--sem-info-tint)',
                    borderColor: 'var(--sem-info-border)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: 'var(--sem-info-solid)' }}
                      />
                      <span>
                        {t('同尺寸金属椅（1 不易燃物 ×0.2）', 'Metal Chair (1 Non-Flammable ×0.2)')}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                      0.2 × 13.0% × {demoLocCoeff.toFixed(1)} × {demoRoundCoeff.toFixed(1)} ÷ 10
                    </div>
                  </div>
                  <div
                    className="shrink-0 font-mono text-[14px] font-bold whitespace-nowrap"
                    style={{ color: 'var(--sem-info-text)' }}
                  >
                    <AnimatedNumber value={demoChairScore} format={formatHazardScore} />{' '}
                    <span className="text-[11px] font-semibold">{t('分', 'pts')}</span>
                  </div>
                </div>
              </div>

              {/* Evacuation Obstruction Dual-Trigger Alert Rule (commit 28f6934) */}
              <div
                className="mt-2.5 flex items-start gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2 text-[11px] leading-[1.48]"
                style={{
                  backgroundColor: 'var(--sem-danger-tint)',
                  borderColor: 'var(--sem-danger-border)',
                }}
              >
                <AlertOctagon
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--sem-danger-text)' }}
                  strokeWidth={2.1}
                />
                <div className="min-w-0 text-[var(--text-secondary)]">
                  <strong className="font-semibold text-[var(--text-primary)]">
                    {t('双轨响铃触发条件：', 'Dual Alert Chime Rule: ')}
                  </strong>
                  {t(
                    `① 连续 ≥ ${SOUND_ALERT_MIN_ROUNDS} 轮且隐患分 > ${SOUND_ALERT_MIN_SCORE.toFixed(1)} 分；② 逃生阻塞：任意类别在楼梯口 / 出口占通道 ≥ ${EXIT_OBSTRUCTION_THRESHOLD_PCT}%（其余点位 ≥ ${OTHER_OBSTRUCTION_THRESHOLD_PCT}%）且连续 ≥ ${SOUND_ALERT_MIN_ROUNDS} 轮。`,
                    `(1) ≥ ${SOUND_ALERT_MIN_ROUNDS} rounds & score > ${SOUND_ALERT_MIN_SCORE.toFixed(1)} pts; or (2) Exit Obstruction: any class occupying ≥ ${EXIT_OBSTRUCTION_THRESHOLD_PCT}% at stairwell/exit (≥ ${OTHER_OBSTRUCTION_THRESHOLD_PCT}% elsewhere) for ≥ ${SOUND_ALERT_MIN_ROUNDS} rounds.`
                  )}
                </div>
              </div>

              <p className="mt-2 text-[11px] leading-[1.46] text-[var(--text-muted)]">
                {t(
                  '权重参考 CATAS 燃烧热负荷比例（易燃 2.0 vs 不易燃 0.2），轮数系数 1.0 → 1.5 → 2.0（封顶 2.0）；均为初始建议值，物业可按楼栋实际微调。',
                  'Weights reflect CATAS fire-load ratios (2.0 vs 0.2) with round factor 1.0 → 1.5 → 2.0 (cap 2.0). All starter weights are tunable by property managers.'
                )}
              </p>
            </div>

            {/* 4-Row Comparison Table vs Detection-Only */}
            <div
              className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5"
              style={{ boxShadow: 'var(--elev-1)' }}
            >
              <div className="mb-2 flex items-center gap-1.5">
                <Scale className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={2} />
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  {t('对比仅做目标检测的方案', 'Comparison vs Detection-Only')}
                </span>
              </div>

              <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[11px]">
                <div className="grid grid-cols-12 bg-[var(--surface-sunken)] px-2.5 py-1.5 font-semibold text-[var(--text-secondary)]">
                  <div className="col-span-3">{t('维度', 'Axis')}</div>
                  <div className="col-span-4">{t('仅目标检测', 'Detect-Only')}</div>
                  <div className="col-span-5" style={{ color: 'var(--sem-brand-text)' }}>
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
                      axis: t('跨轮记忆', 'Duration'),
                      base: t('单帧孤立，无时间记忆', 'Stateless single frame'),
                      ours: t('IoU 跨轮加权，高危 / 阻塞响铃', 'IoU rounds; risk / exit chime'),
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

            {/* Live Hardware, Detector & Honest T1-T4 Matrix */}
            <div
              className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5"
              style={{ boxShadow: 'var(--elev-1)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                  <Cpu className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={2} />
                  <span>{t('实时检测器与硬件矩阵', 'Live Detector & Hardware Matrix')}</span>
                </span>
                <span
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold"
                  style={{
                    backgroundColor: 'var(--sem-clear-tint)',
                    color: 'var(--sem-clear-text)',
                    borderColor: 'var(--sem-clear-border)',
                  }}
                >
                  <Lock className="h-2.5 w-2.5" strokeWidth={2.4} />
                  <span>{t('仅本地运行', 'Local Only')}</span>
                </span>
              </div>

              {detectorFallbackText && (
                <div
                  className="mt-2.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--sem-danger-tint)',
                    color: 'var(--sem-danger-text)',
                    borderColor: 'var(--sem-danger-border)',
                  }}
                >
                  {t('模型回退说明：', 'Detector fallback: ')}
                  {detectorFallbackText}
                </div>
              )}

              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {/* Detector card */}
                <div className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-2.5">
                  <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                    {t('视觉检测器', 'Object Detector')}
                  </div>
                  <div
                    className="mt-0.5 truncate text-[12px] font-semibold text-[var(--text-primary)]"
                    title={
                      isRealDetector
                        ? `${detectorModelName} (${detectorImgsz} px)`
                        : t('集成仿真检测器', 'Mock Detector')
                    }
                  >
                    {isRealDetector
                      ? `YOLO · ${detectorModelName}`
                      : t('集成仿真检测器', 'Mock Detector (Sim)')}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    <span>{detectorImgsz} px</span>
                    <span>·</span>
                    <span>
                      {detector?.people_masking
                        ? t('行人遮罩开', 'Mask On')
                        : t('行人遮罩关', 'Mask Off')}
                    </span>
                  </div>
                </div>

                {/* Gimbal / Bus card */}
                <div className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-2.5">
                  <div className="text-[10.5px] font-medium text-[var(--text-muted)]">
                    {t('ESP32 / 2× STS3215 总线', 'ESP32 / 2× STS3215 Bus')}
                  </div>
                  <div
                    className="mt-0.5 truncate text-[12px] font-semibold text-[var(--text-primary)]"
                    title={`${gimbalPortLabel} · ID ${detectedServoIds}`}
                  >
                    {data.gimbal.connected ? t('在线', 'Online') : t('离线', 'Offline')} ·{' '}
                    <span className="font-mono text-[11px]">{gimbalPortLabel}</span>
                  </div>
                  <div className="mt-1 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {t(`舵机 ID：${detectedServoIds}`, `IDs: ${detectedServoIds}`)}
                  </div>
                </div>
              </div>

              <div className="mt-2 divide-y divide-[var(--border-subtle)] text-[11px]">
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="shrink-0 text-[var(--text-secondary)]">
                    {t('边缘主机', 'Edge Host')}
                  </span>
                  <span
                    className="truncate font-medium text-[var(--text-primary)]"
                    title={hostPlatform}
                  >
                    {hostPlatform}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-1.5">
                  <span className="shrink-0 text-[var(--text-secondary)]">
                    {t('认地点工具', 'Spot Matcher')}
                  </span>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {recognitionText} · {t('现成工具', 'Off-the-shelf')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1.5">
                  <span className="shrink-0 text-[var(--text-secondary)]">
                    {t('隐私与诚实边界', 'Privacy & Honesty')}
                  </span>
                  <span className="text-right font-medium text-[var(--text-primary)]">
                    {t('零云端上传 · 无人脸识别', 'Zero cloud upload · No face ID')}
                  </span>
                </div>
              </div>

              {/* Honest T1-T4 Verification Status Pills */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                <span
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--sem-clear-tint)',
                    color: 'var(--sem-clear-text)',
                    borderColor: 'var(--sem-clear-border)',
                  }}
                >
                  <Check className="h-2.5 w-2.5" strokeWidth={2.4} />
                  <span>{t('T1–T3 宿主机联调通过', 'T1–T3 Host QA Verified')}</span>
                </span>
                <span
                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium"
                  style={
                    data.connection === 'live_hardware'
                      ? {
                          backgroundColor: 'var(--sem-clear-tint)',
                          color: 'var(--sem-clear-text)',
                          borderColor: 'var(--sem-clear-border)',
                        }
                      : {
                          backgroundColor: 'var(--sem-warn-tint)',
                          color: 'var(--sem-warn-text)',
                          borderColor: 'var(--sem-warn-border)',
                        }
                  }
                >
                  <span>
                    {data.connection === 'live_hardware'
                      ? t('T4 树莓派 5 实机在线', 'T4 Pi 5 Live Online')
                      : t('T4 树莓派 5 实机待验收', 'T4 Physical Pi 5 Pending')}
                  </span>
                </span>
              </div>
            </div>

            {/* 3-Step Real-Building Rollout Stepper */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3">
              <div className="flex items-center gap-2">
                <div
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-card)] text-[var(--text-primary)]"
                  style={{ boxShadow: 'var(--elev-1)' }}
                >
                  <Server className="h-3.5 w-3.5" strokeWidth={2} />
                </div>
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  {t('真实楼宇三步推广路径', '3-Step Real-Building Rollout')}
                </span>
              </div>

              <ol className="mt-2.5 flex flex-col gap-2 text-[11px]">
                {[
                  {
                    step: '1',
                    title: t('单层试点', 'Single-Floor Pilot'),
                    desc: t(
                      '验证火灾隐患排名与物业现场清理先后顺序一致',
                      'Validate hazard ranking alignment with on-site property cleanup order'
                    ),
                  },
                  {
                    step: '2',
                    title: t('存量监控 + 边缘主机', 'Existing CCTV + Edge Host'),
                    desc: t(
                      '直接接入楼道既有 RTSP 监控流，无需额外机械云台',
                      'Ingest existing corridor RTSP feeds on a local edge host with zero moving parts'
                    ),
                  },
                  {
                    step: '3',
                    title: t('小区复堆治理', 'Estate Repeat-Dumping View'),
                    desc: t(
                      '汇总跨楼栋反复堆放点位，辅助物业优化巡查与清障排班',
                      'Aggregate repeat-dumping spots across towers to guide patrol schedules'
                    ),
                  },
                ].map((item) => (
                  <li key={item.step} className="flex items-start gap-2">
                    <span
                      className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold"
                      style={{
                        backgroundColor: 'var(--sem-brand-tint)',
                        color: 'var(--sem-brand-text)',
                      }}
                    >
                      {item.step}
                    </span>
                    <div className="min-w-0 leading-[1.45]">
                      <span className="font-semibold text-[var(--text-primary)]">{item.title}</span>
                      <span className="text-[var(--text-secondary)]">
                        {t('：', ': ')}
                        {item.desc}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

interface QueueEmptyStateProps {
  hasAnyItems: boolean;
  filter: QueueFilter;
  totalCount: number;
  v3State: PatrolStateV3;
  qualityReason?: string | null;
  onResetFilter: () => void;
}

function QueueEmptyState({
  hasAnyItems,
  filter,
  totalCount,
  v3State,
  qualityReason,
  onResetFilter,
}: QueueEmptyStateProps) {
  const { locale, t } = useLocale();

  if (hasAnyItems) {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-5 py-8 text-center"
        style={{ boxShadow: 'var(--elev-1)' }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-full"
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
          className="motion-press mt-3 cursor-pointer rounded-full px-3.5 py-1.5 text-[11.5px] font-semibold text-white"
          style={{ backgroundColor: 'var(--sem-brand-solid)' }}
        >
          {t(`查看全部（${totalCount}）`, `Show All (${totalCount})`)}
        </button>
      </div>
    );
  }

  // Empty queue: reflect actual v3_state honestly instead of claiming All Clear during abstention!
  if (v3State === 'UNREADABLE') {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border px-5 py-8 text-center"
        style={{
          backgroundColor: 'var(--sem-review-tint)',
          borderColor: 'var(--sem-review-border)',
        }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-card)]"
          style={{ color: 'var(--sem-review-text)' }}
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
      <div
        className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border px-5 py-8 text-center"
        style={{
          backgroundColor: 'var(--sem-review-tint)',
          borderColor: 'var(--sem-review-border)',
        }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-card)]"
          style={{ color: 'var(--sem-review-text)' }}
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
      <div
        className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border px-5 py-8 text-center"
        style={{
          backgroundColor: 'var(--sem-review-tint)',
          borderColor: 'var(--sem-review-border)',
        }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-card)]"
          style={{ color: 'var(--sem-review-text)' }}
        >
          <HelpCircle className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {t('不认识这个地方', 'Unknown Spot')}
        </h3>
        <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {t(
            '当前视角未匹配到已登记点位（A / B / C），暂不生成清理顺序记录。',
            'Current camera view does not match registered spots (A / B / C); no cleanup item recorded.'
          )}
        </p>
      </div>
    );
  }

  if (v3State === 'NO_REF') {
    return (
      <div
        className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border px-5 py-8 text-center"
        style={{
          backgroundColor: 'var(--sem-warn-tint)',
          borderColor: 'var(--sem-warn-border)',
        }}
      >
        <div
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-card)]"
          style={{ color: 'var(--sem-warn-text)' }}
        >
          <Camera className="h-5 w-5" strokeWidth={1.9} />
        </div>
        <h3 className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
          {t('未采基准图', 'No Baseline Captured')}
        </h3>
        <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {t(
            '请在空通道状态下先按 R 键或点击“采集基准图”，系统方可开启差分与隐患评分。',
            'Press R or click Capture Baseline on an empty corridor to enable diffing and hazard scoring.'
          )}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-5 py-8 text-center"
      style={{ boxShadow: 'var(--elev-1)' }}
    >
      <div
        className="flex h-11 w-11 items-center justify-center rounded-full"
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

export const OpsAnalytics = memo(OpsAnalyticsInner);
export default OpsAnalytics;
