import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  Flame,
  HelpCircle,
  Layers,
  MapPin,
  Maximize2,
  Minimize2,
  RefreshCw,
  Repeat,
  Shield,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import { useLocale } from '../i18n';
import type {
  CleanupAction,
  CleanupItem,
  FlammableCategory,
  IncidentRecord,
  PriorityLevel,
  ReviewAction,
} from '../types/sentinel';

/* ============================================================================
   V3 Unified Building Cleanup Priority Card (monster maker · §5.3 & §5.6)
   ============================================================================ */

export interface CleanupItemCardProps {
  item: CleanupItem;
  displayRank: number;
  isActiveSpot?: boolean;
  onCleanupAction: (itemId: string, action: CleanupAction) => void;
  onGotoSpot: (spotId: string) => void;
}

interface CategoryVisuals {
  badgeZh: string;
  badgeEn: string;
  railColor: string;
  pillBg: string;
  pillText: string;
  pillBorder: string;
  barColor: string;
  svgStroke: string;
  svgFill: string;
  Icon: typeof Flame;
}

const CATEGORY_STYLES: Record<FlammableCategory, CategoryVisuals> = {
  flammable: {
    badgeZh: '0 易燃物',
    badgeEn: '0 Flammable',
    railColor: 'bg-[#FF3B30] dark:bg-[#FF453A]',
    pillBg: 'bg-[#FF3B30]/[0.10] dark:bg-[#FF453A]/[0.16]',
    pillText: 'text-[#D70015] dark:text-[#FF6961]',
    pillBorder: 'border-[#FF3B30]/[0.20] dark:border-[#FF453A]/[0.28]',
    barColor: '#FF3B30',
    svgStroke: '#FF3B30',
    svgFill: 'rgba(255, 59, 48, 0.14)',
    Icon: Flame,
  },
  non_flammable: {
    badgeZh: '1 不易燃物',
    badgeEn: '1 Non-Flammable',
    railColor: 'bg-[#34C759] dark:bg-[#30D158]',
    pillBg: 'bg-[#34C759]/[0.10] dark:bg-[#30D158]/[0.16]',
    pillText: 'text-[#1E7F34] dark:text-[#4CD964]',
    pillBorder: 'border-[#34C759]/[0.22] dark:border-[#30D158]/[0.28]',
    barColor: '#34C759',
    svgStroke: '#34C759',
    svgFill: 'rgba(52, 199, 89, 0.14)',
    Icon: Shield,
  },
  unknown: {
    badgeZh: '认不出',
    badgeEn: 'Unidentified',
    railColor: 'bg-[#5856D6] dark:bg-[#5E5CE6]',
    pillBg: 'bg-[#5856D6]/[0.10] dark:bg-[#5E5CE6]/[0.18]',
    pillText: 'text-[#4340B8] dark:text-[#8E8CF8]',
    pillBorder: 'border-[#5856D6]/[0.22] dark:border-[#5E5CE6]/[0.30]',
    barColor: '#5856D6',
    svgStroke: '#5856D6',
    svgFill: 'rgba(88, 86, 214, 0.14)',
    Icon: HelpCircle,
  },
};

function scoreBadgeTone(score: number): {
  bg: string;
  text: string;
  border: string;
  rail: string;
} {
  if (score > 6.0) {
    return {
      bg: 'bg-[#FF3B30]/[0.12] dark:bg-[#FF453A]/[0.18]',
      text: 'text-[#D70015] dark:text-[#FF6961]',
      border: 'border-[#FF3B30]/25 dark:border-[#FF453A]/35',
      rail: 'bg-[#FF3B30] dark:bg-[#FF453A]',
    };
  }
  if (score >= 3.0) {
    return {
      bg: 'bg-[#FF9500]/[0.12] dark:bg-[#FF9F0A]/[0.18]',
      text: 'text-[#B25000] dark:text-[#FFB340]',
      border: 'border-[#FF9500]/25 dark:border-[#FF9F0A]/35',
      rail: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
    };
  }
  return {
    bg: 'bg-[#34C759]/[0.10] dark:bg-[#30D158]/[0.15]',
    text: 'text-[#1E7F34] dark:text-[#4CD964]',
    border: 'border-[#34C759]/22 dark:border-[#30D158]/28',
    rail: 'bg-[#34C759] dark:bg-[#30D158]',
  };
}

function formatTimestamps(
  raw: string,
  t: (zh: string, en: string) => string,
): { relative: string; exact: string; clockOnly: string } {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return {
      relative: raw || t('刚刚', 'Just now'),
      exact: raw || '—',
      clockOnly: raw || '—',
    };
  }

  const nowMs = Date.now();
  const diffSec = Math.max(0, Math.floor((nowMs - parsed.getTime()) / 1000));

  let relative: string;
  if (diffSec < 10) {
    relative = t('刚刚', 'Just now');
  } else if (diffSec < 60) {
    relative = t(`${diffSec}秒前`, `${diffSec}s ago`);
  } else if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    relative = t(`${mins}分钟前`, `${mins}m ago`);
  } else if (diffSec < 86400) {
    const hrs = Math.floor(diffSec / 3600);
    relative = t(`${hrs}小时前`, `${hrs}h ago`);
  } else {
    const days = Math.floor(diffSec / 86400);
    relative = t(`${days}天前`, `${days}d ago`);
  }

  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  const ss = String(parsed.getSeconds()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');

  return {
    relative,
    exact: `${month}-${day} ${hh}:${mm}:${ss}`,
    clockOnly: `${hh}:${mm}:${ss}`,
  };
}

function formatCleanupTitle(
  item: CleanupItem,
  t: (zh: string, en: string) => string,
): string {
  const raw = (item.label || '').trim().toLowerCase();
  if (item.category === 'unknown' || raw.includes('unknown') || raw.includes('认不出')) {
    return t('未知堆积物（需人工查看）', 'Unidentified Clutter (Needs Human)');
  }
  if (raw.includes('cardboard') || raw.includes('box') || raw.includes('纸箱')) {
    return t('易燃堆积物（纸箱类）', 'Flammable Clutter (Boxes)');
  }
  if (raw.includes('chair') || raw.includes('metal') || raw.includes('金属')) {
    return t('不易燃障碍物（金属件）', 'Non-Flammable Item (Metal)');
  }
  if (item.category === 'flammable') {
    return t('通道易燃堆积物', 'Flammable Corridor Clutter');
  }
  return t('通道不易燃障碍物', 'Non-Flammable Obstacle');
}

function CleanupPreviewPlaceholder({
  category,
  spotId,
  ariaLabel,
}: {
  category: FlammableCategory;
  spotId: string;
  ariaLabel: string;
}) {
  const style = CATEGORY_STYLES[category] ?? CATEGORY_STYLES.unknown;
  return (
    <div
      className="relative flex h-[48px] w-[66px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-control)]"
      aria-label={ariaLabel}
    >
      <svg
        viewBox="0 0 78 58"
        className="h-full w-full"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M0 8 L24 22 L54 22 L78 8"
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="1"
        />
        <path
          d="M0 54 L24 38 L54 38 L78 54"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="1"
        />
        <rect
          x="24"
          y="22"
          width="30"
          height="16"
          rx="2.5"
          stroke="currentColor"
          strokeOpacity="0.20"
          strokeWidth="1"
        />
        <polygon
          points="19,28 59,28 64,50 14,50"
          fill={style.svgFill}
          stroke={style.svgStroke}
          strokeOpacity="0.65"
          strokeWidth="1.2"
          strokeDasharray={category === 'unknown' ? '3 2' : undefined}
        />
        {category === 'flammable' && (
          <g stroke={style.svgStroke} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="29" y="34" width="12" height="11" rx="1.5" />
            <rect x="40" y="37" width="9" height="8" rx="1.5" />
            <path d="M35 34 V45" strokeOpacity="0.7" />
          </g>
        )}
        {category === 'non_flammable' && (
          <g stroke={style.svgStroke} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M33 34 V45 M45 34 V45 M33 39 H45 M33 34 H45" />
          </g>
        )}
        {category === 'unknown' && (
          <g stroke={style.svgStroke} strokeWidth="1.5" strokeLinecap="round">
            <path d="M36 36.5 C36 34.5 42 34.5 42 37 C42 38.5 39 39 39 40.8" />
            <circle cx="39" cy="43.8" r="0.8" fill={style.svgStroke} />
          </g>
        )}
      </svg>
      <span className="pointer-events-none absolute top-1 left-1.5 rounded-full bg-[var(--bg-elevated)]/90 px-1.5 py-[1px] font-mono text-[8.5px] font-semibold tracking-tight text-[var(--text-secondary)]">
        {spotId}
      </span>
    </div>
  );
}

export function CleanupItemCard({
  item,
  displayRank,
  isActiveSpot = false,
  onCleanupAction,
  onGotoSpot,
}: CleanupItemCardProps) {
  const { t, spotLabel } = useLocale();
  const [imgError, setImgError] = useState(false);
  const [expandedSnap, setExpandedSnap] = useState(false);

  const catStyle = CATEGORY_STYLES[item.category] ?? CATEGORY_STYLES.unknown;
  const CatIcon = catStyle.Icon;
  const scoreTone = scoreBadgeTone(item.hazard_score);
  const isPending = item.review_status === 'pending';
  const isRepeat = item.flags.includes('repeat_dumping');
  const isExitBlocked = item.flags.includes('exit_obstruction');
  const needsHuman = item.flags.includes('needs_human') || item.category === 'unknown';
  const isSimulated = item.is_simulated || item.flags.includes('simulated');
  const { exact, clockOnly } = formatTimestamps(item.first_seen, t);
  const title = formatCleanupTitle(item, t);
  const localizedSpot = spotLabel(item.spot_name);
  const occPct = Math.min(100, Math.max(0, Number.isFinite(item.occupancy_pct) ? item.occupancy_pct : 0));
  const hasValidSnapshot = Boolean(item.snapshot_url) && !imgError;

  const railClass =
    item.category === 'unknown'
      ? catStyle.railColor
      : scoreTone.rail;

  return (
    <article
      className={[
        'group relative overflow-hidden rounded-[18px] border transition-all duration-200',
        'bg-[var(--bg-elevated)] backdrop-blur-xl',
        isPending
          ? 'border-[var(--border-subtle)] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_22px_-8px_rgba(0,0,0,0.07)] hover:border-[var(--border-strong)] dark:shadow-[0_1px_3px_rgba(0,0,0,0.35),0_10px_24px_-10px_rgba(0,0,0,0.55)]'
          : 'border-[var(--border-subtle)] opacity-75 hover:opacity-100',
      ].join(' ')}
    >
      {/* Left priority accent rail */}
      <div
        className={[
          'absolute top-2.5 bottom-2.5 left-1.5 w-[3px] rounded-full transition-opacity duration-200',
          railClass,
          isPending ? 'opacity-100' : 'opacity-45',
        ].join(' ')}
        aria-hidden="true"
      />

      <div className="py-2.5 pr-3 pl-4">
        {/* Top Row: #Rank + Category Pill + Flags + Big Hazard Score */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span
              className={[
                'inline-flex h-[19px] min-w-[24px] shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[10.5px] font-bold tabular-nums',
                displayRank === 1 && item.hazard_score > 6.0 && isPending
                  ? 'bg-[#FF3B30] text-white dark:bg-[#FF453A]'
                  : 'bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]',
              ].join(' ')}
            >
              #{displayRank}
            </span>

            <span
              className={[
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-[1.5px] text-[10.5px] font-semibold tracking-[-0.01em]',
                catStyle.pillBg,
                catStyle.pillText,
                catStyle.pillBorder,
              ].join(' ')}
            >
              <CatIcon className="h-3 w-3 shrink-0" strokeWidth={2.1} />
              <span>{t(catStyle.badgeZh, catStyle.badgeEn)}</span>
            </span>

            {isSimulated && (
              <span
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 py-[1px] font-mono text-[9.5px] font-medium text-[var(--text-secondary)]"
                title={t(
                  '模拟引擎生成的演示数据（学术诚信标注）',
                  'Generated by simulator for academic demo integrity',
                )}
              >
                {t('模拟', 'Sim')}
              </span>
            )}
          </div>

          {/* Right-aligned prominent Hazard Score badge */}
          <div
            className={[
              'inline-flex shrink-0 items-baseline gap-0.5 rounded-full border px-2 py-[2px] font-mono tabular-nums',
              scoreTone.bg,
              scoreTone.text,
              scoreTone.border,
            ].join(' ')}
            title={t(
              `火灾隐患分：${item.hazard_score.toFixed(1)} 分`,
              `Fire hazard score: ${item.hazard_score.toFixed(1)} pts`,
            )}
          >
            <span className="text-[13px] font-bold leading-none">
              {item.hazard_score.toFixed(1)}
            </span>
            <span className="text-[9.5px] font-semibold opacity-85">
              {t('分', 'pts')}
            </span>
          </div>
        </div>

        {/* Middle Row: Snapshot + Spot + Occupancy + Rounds + First Seen */}
        <div className="mt-2 flex items-start gap-2.5">
          {hasValidSnapshot ? (
            <button
              type="button"
              onClick={() => setExpandedSnap((v) => !v)}
              className="group/thumb relative h-[48px] w-[66px] shrink-0 overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0071E3]"
              title={
                expandedSnap
                  ? t('收起抓拍图', 'Collapse snapshot')
                  : t('放大查看现场抓拍', 'Inspect snapshot')
              }
            >
              <img
                src={item.snapshot_url ?? undefined}
                alt={`${localizedSpot} — ${title}`}
                onError={() => setImgError(true)}
                className="h-full w-full object-cover transition-transform duration-300 group-hover/thumb:scale-105"
              />
              <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/thumb:opacity-100">
                {expandedSnap ? (
                  <Minimize2 className="h-2.5 w-2.5" />
                ) : (
                  <Maximize2 className="h-2.5 w-2.5" />
                )}
              </span>
            </button>
          ) : (
            <CleanupPreviewPlaceholder
              category={item.category}
              spotId={item.spot_id}
              ariaLabel={t(
                `${item.spot_id} 点位结构示意图`,
                `Architectural preview for spot ${item.spot_id}`,
              )}
            />
          )}

          <div className="min-w-0 flex-1">
            {/* Title + Spot jump button */}
            <div className="flex items-center justify-between gap-1.5">
              <h4 className="truncate text-[12.5px] font-semibold tracking-[-0.016em] text-[var(--text-primary)]">
                {title}
              </h4>
              <span
                className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[9.5px] text-[var(--text-muted)] tabular-nums"
                title={t(`首次发现于 ${exact}`, `First seen at ${exact}`)}
              >
                <Clock className="h-2.5 w-2.5 opacity-70" strokeWidth={1.9} />
                <span>{clockOnly}</span>
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onGotoSpot(item.spot_id)}
                className={[
                  'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-[2px] text-[11px] font-medium transition-all duration-150',
                  'active:scale-[0.97]',
                  isActiveSpot
                    ? 'bg-[#0071E3]/[0.12] text-[#0071E3] dark:bg-[#0A84FF]/[0.18] dark:text-[#409CFF]'
                    : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[#0071E3]/[0.10] hover:text-[#0071E3] dark:hover:bg-[#0A84FF]/[0.16] dark:hover:text-[#409CFF]',
                ].join(' ')}
                title={t(
                  `切换至点位 ${item.spot_id}（${localizedSpot}）`,
                  `Jump to spot ${item.spot_id} (${localizedSpot})`,
                )}
              >
                <MapPin className="h-2.5 w-2.5 shrink-0" strokeWidth={2.1} />
                <span className="shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold">
                  {item.spot_id}
                </span>
                <span className="truncate opacity-85">{localizedSpot}</span>
                <ChevronRight className="h-2.5 w-2.5 shrink-0 opacity-60" />
              </button>

              <span
                className={[
                  'inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-[2px] font-mono text-[10px] font-semibold tabular-nums',
                  item.rounds_present >= 2
                    ? 'bg-[#FF3B30]/[0.10] text-[#D70015] dark:bg-[#FF453A]/[0.16] dark:text-[#FF6961]'
                    : 'bg-[var(--bg-control)] text-[var(--text-secondary)]',
                ].join(' ')}
              >
                <Layers className="h-2.5 w-2.5 shrink-0" strokeWidth={2} />
                <span>{t(`第 ${item.rounds_present} 轮`, `R${item.rounds_present}`)}</span>
              </span>
            </div>

            {/* Occupancy % bar */}
            <div className="mt-1.5 flex items-center gap-2 text-[10.5px] text-[var(--text-secondary)] tabular-nums">
              <span className="text-[10px] text-[var(--text-muted)]">
                {t('占通道', 'Occ')}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[rgba(118,118,128,0.16)]">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(5, Math.min(100, occPct * 2.2))}%`,
                    backgroundColor: catStyle.barColor,
                  }}
                />
              </div>
              <span className="shrink-0 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                {occPct.toFixed(1)}%
              </span>
            </div>
          </div>
        </div>

        {/* Transparent §5.3 Formula Micro-Chip + Alert/Repeat/Human Flags */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 py-[2px] font-mono text-[9.5px] text-[var(--text-secondary)] tabular-nums"
            title={t(
              '易燃系数 × 占通道% × 位置系数 × 放置轮数系数 ÷ 10',
              'Flammable × Occ% × Location × Round ÷ 10',
            )}
          >
            {item.flammable_coeff} × {occPct.toFixed(1)}% × {item.location_coeff} ×{' '}
            {item.round_coeff.toFixed(1)} ÷ 10 ={' '}
            <strong className="ml-0.5 text-[var(--text-primary)]">
              {item.hazard_score.toFixed(1)}
            </strong>
          </span>

          {item.sound_alert && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#FF3B30]/[0.12] px-1.5 py-[1.5px] text-[9.5px] font-semibold text-[#D70015] dark:bg-[#FF453A]/[0.18] dark:text-[#FF6961]">
              <Volume2 className="h-2.5 w-2.5 shrink-0" strokeWidth={2.2} />
              <span>{t('响铃提醒', 'Sound Alert')}</span>
            </span>
          )}

          {isExitBlocked && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#FF3B30]/[0.12] px-1.5 py-[1.5px] text-[9.5px] font-semibold text-[#C4180F] dark:bg-[#FF453A]/[0.2] dark:text-[#FF8A80]">
              <span>{t('堵塞通道', 'Blocks Exit Route')}</span>
            </span>
          )}

          {isRepeat && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#FF9500]/[0.12] px-1.5 py-[1.5px] text-[9.5px] font-semibold text-[#B25000] dark:bg-[#FF9F0A]/[0.18] dark:text-[#FFB340]">
              <Repeat className="h-2.5 w-2.5 shrink-0" strokeWidth={2.2} />
              <span>{t('反复堆放', 'Repeat Dumping')}</span>
            </span>
          )}

          {needsHuman && (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[#5856D6]/[0.11] px-1.5 py-[1.5px] text-[9.5px] font-semibold text-[#4340B8] dark:bg-[#5E5CE6]/[0.18] dark:text-[#A5A3FF]">
              <Eye className="h-2.5 w-2.5 shrink-0" strokeWidth={2.2} />
              <span>{t('需人看', 'Needs Human')}</span>
            </span>
          )}
        </div>

        {/* Optional expandable crisp snapshot preview */}
        {expandedSnap && hasValidSnapshot && (
          <div className="mt-2 overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-black/10">
            <img
              src={item.snapshot_url ?? undefined}
              alt={t(`${localizedSpot} 巡检抓拍原图`, `${localizedSpot} inspection snapshot`)}
              className="max-h-40 w-full object-cover"
            />
            <div className="flex items-center justify-between px-2.5 py-1 font-mono text-[10px] text-[var(--text-muted)]">
              <span>
                {item.spot_id} · {t(catStyle.badgeZh, catStyle.badgeEn)} · {exact}
              </span>
              <button
                type="button"
                onClick={() => setExpandedSnap(false)}
                className="font-sans font-medium text-[#0071E3] hover:underline dark:text-[#0A84FF]"
              >
                {t('收起', 'Close')}
              </button>
            </div>
          </div>
        )}

        {/* Footer: §5.6 Single-Row 4-Action Bar (对 / 认错了 / 新设施 / 已清) OR Stamp */}
        <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
          {item.review_status === 'pending' ? (
            <div className="grid grid-cols-4 gap-1">
              <button
                type="button"
                onClick={() => onCleanupAction(item.id, 'confirm_correct')}
                className="inline-flex items-center justify-center gap-0.5 rounded-full border border-[#34C759]/25 bg-[#34C759]/[0.09] px-1.5 py-1 text-[10.5px] font-medium whitespace-nowrap text-[#1E7F34] transition-all duration-150 hover:border-[#34C759]/45 hover:bg-[#34C759]/[0.16] active:scale-[0.97] dark:border-[#30D158]/30 dark:bg-[#30D158]/[0.13] dark:text-[#4CD964] dark:hover:bg-[#30D158]/[0.22]"
                title={t('确认分类与打分准确', 'Confirm detection & score are accurate')}
              >
                <Check className="h-2.5 w-2.5 shrink-0" strokeWidth={2.5} />
                <span>{t('对', 'Correct')}</span>
              </button>

              <button
                type="button"
                onClick={() => onCleanupAction(item.id, 'mark_wrong')}
                className="inline-flex items-center justify-center gap-0.5 rounded-full border border-[#FF9500]/25 bg-[#FF9500]/[0.09] px-1.5 py-1 text-[10.5px] font-medium whitespace-nowrap text-[#B25000] transition-all duration-150 hover:border-[#FF9500]/45 hover:bg-[#FF9500]/[0.16] active:scale-[0.97] dark:border-[#FF9F0A]/30 dark:bg-[#FF9F0A]/[0.13] dark:text-[#FFB340] dark:hover:bg-[#FF9F0A]/[0.22]"
                title={t('标记识别有误并存入误报待复查池', 'Mark wrong & archive for review')}
              >
                <X className="h-2.5 w-2.5 shrink-0" strokeWidth={2.4} />
                <span>{t('认错了', 'Wrong')}</span>
              </button>

              <button
                type="button"
                onClick={() => onCleanupAction(item.id, 'new_facility')}
                className="inline-flex items-center justify-center gap-0.5 rounded-full border border-[#0071E3]/25 bg-[#0071E3]/[0.08] px-1.5 py-1 text-[10.5px] font-medium whitespace-nowrap text-[#0071E3] transition-all duration-150 hover:border-[#0071E3]/45 hover:bg-[#0071E3]/[0.15] active:scale-[0.97] dark:border-[#0A84FF]/30 dark:bg-[#0A84FF]/[0.14] dark:text-[#409CFF] dark:hover:bg-[#0A84FF]/[0.22]"
                title={t(
                  '确认为楼道新增固定设施并刷新该点位参考基准图',
                  'Confirm permanent facility & refresh spot baseline',
                )}
              >
                <RefreshCw className="h-2.5 w-2.5 shrink-0" strokeWidth={2.2} />
                <span>{t('新设施', 'Facility')}</span>
              </button>

              <button
                type="button"
                onClick={() => onCleanupAction(item.id, 'mark_cleared')}
                className="inline-flex items-center justify-center gap-0.5 rounded-full border border-[#34C759]/30 bg-[#34C759]/[0.14] px-1.5 py-1 text-[10.5px] font-semibold whitespace-nowrap text-[#17692B] transition-all duration-150 hover:border-[#34C759]/55 hover:bg-[#34C759]/[0.22] active:scale-[0.97] dark:border-[#30D158]/35 dark:bg-[#30D158]/[0.18] dark:text-[#5BE57A] dark:hover:bg-[#30D158]/[0.28]"
                title={t(
                  '标记已清理（若下次复堆将累计计入“清了又堆”历史）',
                  'Mark cleared (logs clear event for repeat-dumping history)',
                )}
              >
                <CheckCircle2 className="h-2.5 w-2.5 shrink-0" strokeWidth={2.3} />
                <span>{t('已清', 'Cleared')}</span>
              </button>
            </div>
          ) : (
            <CleanupActionStamp status={item.review_status} />
          )}
        </div>
      </div>
    </article>
  );
}

function CleanupActionStamp({ status }: { status: CleanupAction }) {
  const { t } = useLocale();
  if (status === 'confirm_correct') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/[0.10] px-2.5 py-0.5 text-[10.5px] font-medium text-[#1E7F34] dark:bg-[#30D158]/[0.14] dark:text-[#4CD964]">
        <Check className="h-3 w-3 shrink-0" strokeWidth={2.3} />
        <span>{t('已确认识别准确', 'Confirmed Accurate')}</span>
      </div>
    );
  }
  if (status === 'mark_wrong') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-full bg-[#FF9500]/[0.10] px-2.5 py-0.5 text-[10.5px] font-medium text-[#B25000] dark:bg-[#FF9F0A]/[0.15] dark:text-[#FFB340]">
        <Archive className="h-3 w-3 shrink-0" strokeWidth={2.1} />
        <span>{t('已标记认错 · 归档复查', 'Marked Wrong · Archived')}</span>
      </div>
    );
  }
  if (status === 'new_facility') {
    return (
      <div className="inline-flex items-center gap-1.5 rounded-full bg-[#0071E3]/[0.10] px-2.5 py-0.5 text-[10.5px] font-medium text-[#0071E3] dark:bg-[#0A84FF]/[0.15] dark:text-[#409CFF]">
        <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={2.1} />
        <span>{t('已确认新设施 · 更新基准', 'Facility · Baseline Refreshed')}</span>
      </div>
    );
  }
  return (
    <div className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/[0.12] px-2.5 py-0.5 text-[10.5px] font-medium text-[#1E7F34] dark:bg-[#30D158]/[0.16] dark:text-[#4CD964]">
      <CheckCircle2 className="h-3 w-3 shrink-0" strokeWidth={2.1} />
      <span>{t('已确认清理 · 恢复畅通', 'Marked Cleared')}</span>
    </div>
  );
}

/* ============================================================================
   Backwards-Compatible IncidentCard (Fallback if legacy V2 backend connects)
   ============================================================================ */

export interface IncidentCardProps {
  incident: IncidentRecord;
  isActiveSpot?: boolean;
  onReviewIncident: (id: string, action: ReviewAction) => void;
  onGotoSpot: (spotId: string) => void;
}

interface PriorityVisuals {
  badgeZh: string;
  badgeEn: string;
  railColor: string;
  pillBg: string;
  pillText: string;
  pillBorder: string;
  barColor: string;
  Icon: typeof Flame;
}

const LEGACY_PRIORITY_STYLES: Record<PriorityLevel, PriorityVisuals> = {
  P1_FLAMMABLE: {
    badgeZh: '0 易燃物 · 高危',
    badgeEn: '0 Flammable · High',
    railColor: 'bg-[#FF3B30] dark:bg-[#FF453A]',
    pillBg: 'bg-[#FF3B30]/[0.10] dark:bg-[#FF453A]/[0.16]',
    pillText: 'text-[#D70015] dark:text-[#FF6961]',
    pillBorder: 'border-[#FF3B30]/[0.20] dark:border-[#FF453A]/[0.28]',
    barColor: '#FF3B30',
    Icon: Flame,
  },
  P2_OBSTACLE: {
    badgeZh: '障碍物',
    badgeEn: 'Obstacle',
    railColor: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
    pillBg: 'bg-[#FF9500]/[0.11] dark:bg-[#FF9F0A]/[0.16]',
    pillText: 'text-[#B25000] dark:text-[#FFB340]',
    pillBorder: 'border-[#FF9500]/[0.22] dark:border-[#FF9F0A]/[0.28]',
    barColor: '#FF9500',
    Icon: AlertTriangle,
  },
  P3_REVIEW: {
    badgeZh: '需人看',
    badgeEn: 'Needs Human',
    railColor: 'bg-[#5856D6] dark:bg-[#5E5CE6]',
    pillBg: 'bg-[#5856D6]/[0.10] dark:bg-[#5E5CE6]/[0.18]',
    pillText: 'text-[#4340B8] dark:text-[#8E8CF8]',
    pillBorder: 'border-[#5856D6]/[0.20] dark:border-[#5E5CE6]/[0.30]',
    barColor: '#5856D6',
    Icon: EyeOff,
  },
  NONE: {
    badgeZh: '畅通',
    badgeEn: 'Clear',
    railColor: 'bg-[#34C759] dark:bg-[#30D158]',
    pillBg: 'bg-[#34C759]/[0.10] dark:bg-[#30D158]/[0.16]',
    pillText: 'text-[#1E7F34] dark:text-[#4CD964]',
    pillBorder: 'border-[#34C759]/[0.20] dark:border-[#30D158]/[0.28]',
    barColor: '#34C759',
    Icon: ShieldCheck,
  },
};

export function IncidentCard({
  incident,
  isActiveSpot = false,
  onReviewIncident,
  onGotoSpot,
}: IncidentCardProps) {
  const { t, spotLabel } = useLocale();
  const style = LEGACY_PRIORITY_STYLES[incident.priority] ?? LEGACY_PRIORITY_STYLES.P2_OBSTACLE;
  const PriorityIcon = style.Icon;
  const isPending = incident.review_status === 'pending';
  const { relative, exact } = formatTimestamps(incident.timestamp, t);
  const localizedSpot = spotLabel(incident.spot_name);
  const occupancyPct = Math.min(100, Math.max(0, Math.round(incident.occupancy_ratio * 100)));

  return (
    <article
      className={[
        'group relative overflow-hidden rounded-[18px] border transition-all duration-200',
        'bg-[var(--bg-elevated)] backdrop-blur-xl',
        isPending
          ? 'border-[var(--border-subtle)] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_22px_-8px_rgba(0,0,0,0.07)] hover:border-[var(--border-strong)]'
          : 'border-[var(--border-subtle)] opacity-80 hover:opacity-100',
      ].join(' ')}
    >
      <div
        className={[
          'absolute top-2.5 bottom-2.5 left-1.5 w-[3px] rounded-full',
          style.railColor,
          isPending ? 'opacity-100' : 'opacity-45',
        ].join(' ')}
        aria-hidden="true"
      />
      <div className="py-2.5 pr-3 pl-4">
        <div className="flex items-center justify-between gap-2">
          <span
            className={[
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-[1.5px] text-[10.5px] font-semibold',
              style.pillBg,
              style.pillText,
              style.pillBorder,
            ].join(' ')}
          >
            <PriorityIcon className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span>{t(style.badgeZh, style.badgeEn)}</span>
          </span>
          <span
            className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
            title={exact}
          >
            {relative}
          </span>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onGotoSpot(incident.spot_id)}
            className={[
              'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-[2px] text-[11px] font-medium',
              isActiveSpot
                ? 'bg-[#0071E3]/[0.12] text-[#0071E3]'
                : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:text-[#0071E3]',
            ].join(' ')}
          >
            <MapPin className="h-2.5 w-2.5 shrink-0" strokeWidth={2.1} />
            <span className="shrink-0 whitespace-nowrap font-mono text-[10.5px] font-semibold">
              {incident.spot_id}
            </span>
            <span className="truncate">{localizedSpot}</span>
          </button>
          <span className="font-mono text-[10.5px] font-semibold text-[var(--text-primary)] tabular-nums">
            {occupancyPct}% · ×{incident.streak}
          </span>
        </div>

        <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
          {incident.review_status === 'pending' ? (
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onReviewIncident(incident.id, 'confirmed_cleared')}
                className="inline-flex items-center justify-center gap-1 rounded-full border border-[#34C759]/25 bg-[#34C759]/[0.09] px-2 py-1 text-[10.5px] font-medium text-[#1E7F34]"
              >
                <Check className="h-3 w-3" />
                <span>{t('已清', 'Cleared')}</span>
              </button>
              <button
                type="button"
                onClick={() => onReviewIncident(incident.id, 'false_positive')}
                className="inline-flex items-center justify-center gap-1 rounded-full border border-[#FF9500]/25 bg-[#FF9500]/[0.09] px-2 py-1 text-[10.5px] font-medium text-[#B25000]"
              >
                <Archive className="h-3 w-3" />
                <span>{t('认错了', 'Wrong')}</span>
              </button>
              <button
                type="button"
                onClick={() => onReviewIncident(incident.id, 'facility_updated')}
                className="inline-flex items-center justify-center gap-1 rounded-full border border-[#0071E3]/25 bg-[#0071E3]/[0.08] px-2 py-1 text-[10.5px] font-medium text-[#0071E3]"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{t('新设施', 'Facility')}</span>
              </button>
            </div>
          ) : (
            <span className="text-[10.5px] font-medium text-[var(--text-secondary)]">
              {t('已处理', 'Reviewed')}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

export default CleanupItemCard;
