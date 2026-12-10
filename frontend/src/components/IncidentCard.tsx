import { memo, useCallback, useEffect, useId, useRef, useState, type ComponentType, type CSSProperties } from 'react';
import {
  AlertOctagon, Archive, Camera, Check, CheckCircle2, ChevronRight, Clock, Eye,
  Flame, HelpCircle, Info, Loader2, Lock, RefreshCw, Repeat, Volume2, X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { formatClock, formatDateTime, formatHazardScore, formatOccupancyPct, useLocale } from '../i18n';
import {
  EXIT_OBSTRUCTION_THRESHOLD_PCT, FLAMMABLE_COEFF, OTHER_OBSTRUCTION_THRESHOLD_PCT,
  SOUND_ALERT_MIN_ROUNDS, SOUND_ALERT_MIN_SCORE, computeHazardScore, computeRoundCoeff,
} from '../lib';
import type {
  CleanupAction, CleanupItem, FlammableCategory, IncidentRecord, ReviewAction,
} from '../types/sentinel';
import { AnimatedNumber, Collapsible } from './ui';

type SemanticTone = 'danger' | 'info' | 'warn' | 'clear' | 'brand';

const toneStyle = (tone: SemanticTone): CSSProperties => ({
  backgroundColor: `var(--sem-${tone}-tint)`,
  color: `var(--sem-${tone}-text)`,
  borderColor: `var(--sem-${tone}-border)`,
});

const CATEGORY_META: Record<
  FlammableCategory,
  { zh: string; en: string; tone: SemanticTone; solid: string; Icon: typeof Flame }
> = {
  flammable: { zh: '易燃物', en: 'Flammable', tone: 'danger', solid: 'var(--sem-danger-solid)', Icon: Flame },
  non_flammable: { zh: '不易燃物', en: 'Non-Flammable', tone: 'info', solid: 'var(--sem-info-solid)', Icon: Info },
  unknown: { zh: '认不出', en: 'Unknown', tone: 'warn', solid: 'var(--sem-warn-solid)', Icon: HelpCircle },
};

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]';

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>;

function CheckDrawIcon({ className = 'h-3 w-3 shrink-0' }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <path
        d="M3.2 8.4 6.5 11.7 12.8 4.8"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="check-stroke-draw"
      />
    </svg>
  );
}

function CircleCheckDrawIcon({ className = 'h-3 w-3 shrink-0' }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M5.2 8.2 7.2 10.2 11 6.1"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="check-stroke-draw"
      />
    </svg>
  );
}

interface FlagDescriptor {
  key: string;
  tone: SemanticTone;
  Icon: IconComponent;
  label: string;
  title?: string;
}

function StatusPill({ tone, icon: Icon, label, title }: {
  tone: SemanticTone; icon: IconComponent; label: string; title?: string;
}) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-[1px] text-[11px] font-semibold leading-[1.35]"
      style={toneStyle(tone)}
      title={title}
    >
      <Icon className="h-3 w-3 shrink-0" strokeWidth={2.2} />
      <span>{label}</span>
    </span>
  );
}

function InlineFlagNote({ tone, icon: Icon, label, title }: {
  tone: SemanticTone; icon: IconComponent; label: string; title?: string;
}) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[11px] font-medium"
      style={{ color: `var(--sem-${tone}-text)` }}
      title={title}
    >
      <Icon className="h-3 w-3 shrink-0" strokeWidth={2.1} />
      <span>{label}</span>
    </span>
  );
}

export interface CleanupItemCardProps {
  item: CleanupItem;
  displayRank: number;
  isActiveSpot?: boolean;
  onCleanupAction: (itemId: string, action: CleanupAction) => Promise<unknown> | void;
  onGotoSpot: (spotId: string) => Promise<unknown> | void;
}

function formatAgo(sec: number, lang: 'zh' | 'en'): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return lang === 'zh' ? `${s} 秒` : `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return lang === 'zh' ? `${m} 分钟` : `${m} min`;
  const h = Math.floor(m / 60);
  return lang === 'zh' ? `${h} 小时${m % 60 ? ` ${m % 60} 分` : ''}` : `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

export const CleanupItemCard = memo(function CleanupItemCard({
  item, displayRank, isActiveSpot = false, onCleanupAction, onGotoSpot,
}: CleanupItemCardProps) {
  const { t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const detailsId = useId();

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [failedSnapUrl, setFailedSnapUrl] = useState<string | null>(null);
  const [failedPlacerUrl, setFailedPlacerUrl] = useState<string | null>(null);
  const [confirmFacility, setConfirmFacility] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<CleanupAction | null>(null);
  const [isEscalating, setIsEscalating] = useState(false);

  const mountedRef = useRef(true);
  const facilityBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmFacilityBtnRef = useRef<HTMLButtonElement | null>(null);
  const facilityFocusIntentRef = useRef<'confirm' | 'restore' | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const intent = facilityFocusIntentRef.current;
    facilityFocusIntentRef.current = null;
    if (confirmFacility && intent === 'confirm') {
      confirmFacilityBtnRef.current?.focus();
    } else if (!confirmFacility && intent === 'restore') {
      facilityBtnRef.current?.focus();
    }
  }, [confirmFacility]);

  useEffect(() => {
    if (!confirmFacility) return;
    const timer = window.setTimeout(() => setConfirmFacility(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmFacility]);

  const isConfirmed = item.review_status === 'confirm_correct';
  const isActive = item.review_status === 'pending' || isConfirmed;

  useEffect(() => {
    if (!isActive || isWriteLocked) setConfirmFacility(false);
  }, [isActive, isWriteLocked]);

  const cat = CATEGORY_META[item.category] ?? CATEGORY_META.unknown;
  const isExitBlocked = item.flags.includes('exit_obstruction');
  const isRepeat = item.flags.includes('repeat_dumping');
  const needsHuman = item.flags.includes('needs_human') || item.category === 'unknown';
  const isHighSeverity = isExitBlocked || item.hazard_score > SOUND_ALERT_MIN_SCORE;
  const isMediumSeverity = !isHighSeverity && (item.hazard_score >= 3.0 || item.category === 'unknown');
  const isLowRisk = !isHighSeverity && !isMediumSeverity;
  const isHeroRank1 = isActive && displayRank === 1 && isHighSeverity;

  // One-shot Rank #1 / high-severity escalation pulse (0 infinite loops)
  const prevRankRef = useRef(displayRank);
  const prevHighSevRef = useRef(isHighSeverity);
  useEffect(() => {
    const climbedToFirst = isActive && displayRank === 1 && prevRankRef.current > 1;
    const crossedHighRisk = isActive && isHighSeverity && !prevHighSevRef.current;
    prevRankRef.current = displayRank;
    prevHighSevRef.current = isHighSeverity;
    if (climbedToFirst || crossedHighRisk) {
      setIsEscalating(true);
    }
  }, [displayRank, isHighSeverity, isActive]);

  useEffect(() => {
    if (!isEscalating) return;
    const timer = window.setTimeout(() => setIsEscalating(false), 750);
    return () => window.clearTimeout(timer);
  }, [isEscalating]);

  const localizedSpot = spotLabel(item.spot_name);
  const occPct = Math.min(100, Math.max(0, Number.isFinite(item.occupancy_pct) ? item.occupancy_pct : 0));
  const occScale = occPct > 0 ? Math.max(0.02, occPct / 100) : 0;
  const isExitSpot = item.location_coeff >= 3.0 || item.spot_id === 'A' || item.spot_id === 'B';
  const markPct = isExitSpot ? EXIT_OBSTRUCTION_THRESHOLD_PCT : OTHER_OBSTRUCTION_THRESHOLD_PCT;
  const barColor = isExitBlocked ? 'var(--sem-danger-solid)' : cat.solid;

  const hasSnapshot = Boolean(item.snapshot_url) && failedSnapUrl !== item.snapshot_url;
  const hasPlacerPhoto = Boolean(item.person_snapshot_url) && failedPlacerUrl !== item.person_snapshot_url;
  const evidenceCount = Number(hasSnapshot) + Number(hasPlacerPhoto);

  const isBusy = submittingAction !== null;
  const rankIndexText = String(displayRank).padStart(2, '0');
  const fullClock = formatClock(item.first_seen);
  const shortClock = fullClock.length >= 5 ? fullClock.slice(0, 5) : fullClock;

  const handleGotoSpot = useCallback(() => {
    if (isWriteLocked) {
      openSignIn(t('请以管理员身份登录以切换点位', 'Sign in as admin to switch spots'), () => {
        void onGotoSpot(item.spot_id);
      });
      return;
    }
    void onGotoSpot(item.spot_id);
  }, [isWriteLocked, item.spot_id, onGotoSpot, openSignIn, t]);

  const runAction = useCallback(
    async (action: CleanupAction) => {
      if (submittingAction !== null) return;
      if (isWriteLocked) {
        openSignIn(t('请以管理员身份登录以处置清理项', 'Sign in as admin to manage cleanup items'), () => {
          void onCleanupAction(item.id, action);
        });
        return;
      }
      setSubmittingAction(action);
      setConfirmFacility(false);
      try {
        await onCleanupAction(item.id, action);
      } finally {
        if (mountedRef.current) setSubmittingAction(null);
      }
    },
    [isWriteLocked, item.id, onCleanupAction, openSignIn, submittingAction, t]
  );

  // Strict max 2 semantic pills per row (non_flammable uses a quiet 6px cyan dot, 0 pill slots)
  const useCategoryPill = item.category !== 'non_flammable' && isActive;
  const flagDescriptors: FlagDescriptor[] = [];
  if (isExitBlocked) {
    flagDescriptors.push({ key: 'exit', tone: 'danger', Icon: AlertOctagon, label: t('堵塞通道', 'Blocks Exit') });
  }
  // Past the handling deadline for its danger level: escalated and ringing again.
  if (isActive && item.overdue) {
    flagDescriptors.push({
      key: 'overdue', tone: 'danger', Icon: Clock, label: t('已超时', 'Overdue'),
      title: item.deadline
        ? t(`处置时限 ${formatDateTime(item.deadline)} 已过，已升级提醒`, `Deadline ${formatDateTime(item.deadline)} passed - escalated`)
        : undefined,
    });
  }
  // Dwell time: someone just put it down vs. long-term dumping.
  if (isActive && item.persistence && item.persistence.key !== 'lingering') {
    const longTerm = item.persistence.key === 'long_term';
    flagDescriptors.push({
      key: 'persistence', tone: longTerm ? 'warn' : 'info', Icon: longTerm ? Archive : Clock,
      label: t(longTerm ? '长期堆放' : '短暂物品', longTerm ? 'Long-term' : 'Transient'),
      title: t(
        `${item.persistence.zh} · 已停留 ${Math.round(item.persistence.dwell_min)} 分钟`,
        `${item.persistence.en} · present for ${Math.round(item.persistence.dwell_min)} min`
      ),
    });
  }
  if (item.sound_alert) {
    flagDescriptors.push({
      key: 'chime', tone: 'danger', Icon: Volume2, label: t('响铃', 'Chime'),
      title: t('当场响铃提醒已触发', 'Local alert chime active'),
    });
  }
  if (isRepeat) {
    flagDescriptors.push({ key: 'repeat', tone: 'warn', Icon: Repeat, label: t('反复堆放', 'Repeat') });
  }
  if (needsHuman && item.category !== 'unknown') {
    flagDescriptors.push({ key: 'human', tone: 'warn', Icon: Eye, label: t('需人看', 'Needs Human') });
  }
  if (isConfirmed) {
    flagDescriptors.push({ key: 'verified', tone: 'clear', Icon: CheckDrawIcon, label: t('已核实', 'Verified') });
  }

  const remainingPillSlots = Math.max(0, 2 - (useCategoryPill ? 1 : 0));
  const pillFlags = flagDescriptors.slice(0, remainingPillSlots);
  const inlineFlags = flagDescriptors.slice(remainingPillSlots);

  const scoreColor = !isActive
    ? 'var(--text-muted)'
    : isHighSeverity
      ? 'var(--sem-danger-text)'
      : isMediumSeverity
        ? 'var(--sem-warn-text)'
        : 'var(--sem-info-text)';

  const rowPadding = isHeroRank1 ? 'py-3 px-3.5' : isLowRisk || !isActive ? 'py-2 px-3.5' : 'py-2.5 px-3.5';
  const scoreClass = isHeroRank1
    ? 'text-[30px] leading-[0.95] font-bold tracking-[-0.045em]'
    : isLowRisk || !isActive
      ? 'text-[17px] leading-none font-semibold tracking-[-0.025em]'
      : 'text-[22px] leading-none font-semibold tracking-[-0.035em]';

  const evidenceLabel = hasPlacerPhoto
    ? evidenceCount === 2
      ? t('证据 2', '2 Photos')
      : t('含放置者图', 'Placer Photo')
    : hasSnapshot
      ? t('证据 1', '1 Photo')
      : t('公式', 'Formula');

  const evidenceTitle = hasPlacerPhoto
    ? t('查看算分公式、现场抓拍与疑似放置者图', 'Inspect formula, scene photo & possible placer photo')
    : hasSnapshot
      ? t('查看算分公式与现场抓拍', 'Inspect score formula & scene photo')
      : t('展开查看算分公式', 'Expand score breakdown');

  const detailsToggle = (
    <button
      type="button"
      onClick={() => setDetailsOpen((prev) => !prev)}
      aria-expanded={detailsOpen}
      aria-controls={detailsId}
      title={evidenceTitle}
      className={`apple-press ml-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 squircle-xs px-1.5 text-[11px] font-medium ${
        evidenceCount > 0
          ? 'text-[var(--text-secondary)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)]'
          : 'text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)]'
      } ${FOCUS_RING}`}
    >
      {evidenceCount > 0 ? (
        <Camera className="h-3 w-3 shrink-0 opacity-80" strokeWidth={2} />
      ) : (
        <Info className="h-3 w-3 shrink-0 opacity-75" strokeWidth={2} />
      )}
      <span>{evidenceLabel}</span>
      <ChevronRight
        className={`h-3 w-3 shrink-0 opacity-65 transition-transform duration-200 ${detailsOpen ? 'rotate-90' : ''}`}
        strokeWidth={2}
      />
    </button>
  );

  return (
    <article
      data-flip-key={item.id}
      className={`group relative transition-[background-color,border-color,opacity] duration-150 ease-out ${rowPadding} ${
        isHeroRank1
          ? 'bg-[color-mix(in_srgb,var(--sem-danger-solid)_3.5%,transparent)] hover:bg-[color-mix(in_srgb,var(--sem-danger-solid)_6%,transparent)] dark:bg-[color-mix(in_srgb,var(--sem-danger-solid)_7.5%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--sem-danger-solid)_11%,transparent)]'
          : 'bg-transparent hover:bg-[var(--surface-control)]'
      } ${isActive ? 'opacity-100' : 'opacity-70 hover:opacity-100'}`}
    >
      {/* Left accent rail: crisp 2.5px vermilion on Rank #1 hero with one-shot shimmer on escalation */}
      {isActive && (isHighSeverity || isMediumSeverity) && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 overflow-hidden ${isHeroRank1 ? 'w-[2.5px]' : 'w-[1.5px]'} ${
            isEscalating && isHighSeverity ? 'rank-rail-shimmer' : ''
          }`}
          style={{
            backgroundColor: isHighSeverity ? 'var(--sem-danger-solid)' : 'var(--sem-warn-solid)',
            opacity: isHeroRank1 ? 1 : 0.65,
          }}
        />
      )}

      {/* ROW 1: Architectural Index + Spot Jump + Category / Max-2 Semantic Pills | Sculptural Score */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span
            className={`num-mono w-[20px] shrink-0 pt-[3px] text-[12px] leading-none ${
              isHeroRank1
                ? 'font-bold text-[var(--sem-danger-text)]'
                : isLowRisk || !isActive
                  ? 'font-medium text-[var(--text-dim)]'
                  : 'font-semibold text-[var(--text-muted)]'
            }`}
            aria-label={t(`第 ${displayRank} 位`, `Rank ${displayRank}`)}
          >
            {rankIndexText}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <button
                type="button"
                onClick={handleGotoSpot}
                className={`group/spot apple-press inline-flex max-w-full cursor-pointer items-center gap-1 rounded-[var(--radius-xs)] text-left text-[13px] font-semibold leading-snug text-[var(--text-primary)] hover:text-[var(--sem-brand-text)] ${FOCUS_RING}`}
                title={t(`切换至点位 ${item.spot_id}（${localizedSpot}）`, `Jump to Spot ${item.spot_id} (${localizedSpot})`)}
              >
                {isActiveSpot && (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sem-brand-solid)]"
                  />
                )}
                <span className="num-mono shrink-0 text-[12px] font-bold">{item.spot_id}</span>
                <span className="truncate">{localizedSpot}</span>
                <ChevronRight
                  className="h-3 w-3 shrink-0 text-[var(--text-dim)] transition-transform duration-150 group-hover/spot:translate-x-[2px] group-hover/spot:text-[var(--sem-brand-text)]"
                  strokeWidth={2}
                />
              </button>

              {useCategoryPill ? (
                <StatusPill tone={cat.tone} icon={cat.Icon} label={t(cat.zh, cat.en)} />
              ) : (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-[var(--text-secondary)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: cat.solid }}
                  />
                  <span>{t(cat.zh, cat.en)}</span>
                </span>
              )}

              {pillFlags.map((flag) => (
                <StatusPill
                  key={flag.key}
                  tone={flag.tone}
                  icon={flag.Icon}
                  label={flag.label}
                  title={flag.title}
                />
              ))}

              {inlineFlags.map((flag) => (
                <InlineFlagNote
                  key={flag.key}
                  tone={flag.tone}
                  icon={flag.Icon}
                  label={flag.label}
                  title={flag.title}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Sculptural Proportional Hazard Score */}
        <div
          className="flex shrink-0 items-baseline pl-1 text-right"
          style={{ color: scoreColor }}
          title={t(
            `火灾隐患分：${formatHazardScore(item.hazard_score)} 分`,
            `Fire hazard score: ${formatHazardScore(item.hazard_score)} pts`
          )}
        >
          <AnimatedNumber
            value={item.hazard_score}
            format={formatHazardScore}
            variant="display"
            className={scoreClass}
          />
          <span className="ml-1 text-[11px] font-medium text-[var(--text-muted)]">
            {t('分', 'pts')}
          </span>
        </div>
      </div>

      {/* ROW 2: Leica-Style Precision Occupancy Meter (>= 120px) + Round + Clock */}
      <div className="mt-2 flex items-center gap-2.5 pl-[28px] text-[11.5px] text-[var(--text-secondary)]">
        <div
          className="relative h-[3px] min-w-[120px] flex-1 rounded-[1.5px] bg-[var(--surface-sunken)]"
          title={t(
            `占画面面积 ${formatOccupancyPct(occPct)}（堵塞判定线 ≥${markPct}%）`,
            `Frame occupancy ${formatOccupancyPct(occPct)} (obstruction mark ≥${markPct}%)`
          )}
        >
          <div className="h-full w-full overflow-hidden rounded-[1.5px]">
            <div
              className="h-full w-full origin-left rounded-[1.5px] transition-transform duration-300 ease-out"
              style={{ transform: `scaleX(${occScale})`, backgroundColor: barColor }}
            />
          </div>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-[2px] h-[7px] w-[1.5px] rounded-full bg-[var(--text-secondary)]"
            style={{ left: `${markPct}%` }}
          />
        </div>

        <span className="num-mono shrink-0 text-[11.5px] font-semibold text-[var(--text-primary)]">
          {formatOccupancyPct(occPct)}
        </span>

        <span
          className="shrink-0 whitespace-nowrap text-[11.5px] font-medium"
          style={{
            color:
              item.rounds_present >= SOUND_ALERT_MIN_ROUNDS && isActive
                ? 'var(--sem-danger-text)'
                : 'var(--text-muted)',
          }}
        >
          {t('第 ', 'Round ')}
          <span className="num-mono font-semibold">{item.rounds_present}</span>
          {t(' 轮', '')}
        </span>

        <span
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]"
          title={t(`首次发现：${formatDateTime(item.first_seen)}`, `First seen: ${formatDateTime(item.first_seen)}`)}
        >
          <Clock className="h-3 w-3 opacity-80" strokeWidth={1.9} />
          <span className="num-mono">{fullClock}</span>
        </span>
      </div>

      {/* ROW 2b: where it is + when it was last seen / next auto-recheck */}
      {item.location && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-[28px] text-[11px] text-[var(--text-muted)]">
          <span title={t(`云台朝向 水平 ${item.location.yaw_deg}°，俯仰 ${item.location.pitch_deg}°`, `Gimbal yaw ${item.location.yaw_deg}°, pitch ${item.location.pitch_deg}°`)}>
            {item.item && (
              <span className="mr-1.5 font-medium text-[var(--text-secondary)]">{t(item.item_zh || item.item, item.item)} ·</span>
            )}
            {t('位置：', 'At: ')}
            {item.location.spot_id} · {t(item.location.where_zh, item.location.where_en)} · {t('云台', 'gimbal')}{' '}
            <span className="num-mono">{item.location.yaw_deg > 0 ? '+' : ''}{item.location.yaw_deg}°</span>
          </span>
          {isActive && typeof item.seen_ago_sec === 'number' && (
            <span className="num-mono">
              {t(`${formatAgo(item.seen_ago_sec, 'zh')}前看到`, `seen ${formatAgo(item.seen_ago_sec, 'en')} ago`)}
              {typeof item.recheck_in_sec === 'number' &&
                (item.recheck_in_sec > 0
                  ? t(` · ${formatAgo(item.recheck_in_sec, 'zh')}后自动复查`, ` · recheck in ${formatAgo(item.recheck_in_sec, 'en')}`)
                  : t(' · 等待复查', ' · recheck due'))}
            </span>
          )}
        </div>
      )}

      {/* ROW 3: 1 Quiet Primary + 3 Ghost Hairline Actions (h-7 / 28px) + Evidence/Formula Trigger */}
      <div className="mt-2 flex items-center gap-1 pl-[28px]">
        {!isActive ? (
          <CleanupResolvedStamp status={item.review_status} />
        ) : isWriteLocked ? (
          <button
            type="button"
            onClick={() =>
              openSignIn(t('请以管理员身份登录以处置清理项', 'Sign in as admin to manage cleanup items'))
            }
            className={`apple-press inline-flex h-7 cursor-pointer items-center gap-1.5 squircle-xs border border-[var(--border-subtle)] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] ${FOCUS_RING}`}
          >
            <Lock className="h-3 w-3 shrink-0" strokeWidth={2.1} />
            <span>{t('管理员登录后可处置', 'Sign in to manage')}</span>
          </button>
        ) : confirmFacility ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              ref={confirmFacilityBtnRef}
              type="button"
              disabled={isBusy}
              onClick={() => void runAction('new_facility')}
              className={`apple-press inline-flex h-7 cursor-pointer items-center justify-center gap-1 squircle-xs border px-2.5 text-[11.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
              style={toneStyle('brand')}
            >
              {submittingAction === 'new_facility' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={2.2} />
              )}
              <span>{t('确认覆盖基准？', 'Overwrite baseline?')}</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                facilityFocusIntentRef.current = 'restore';
                setConfirmFacility(false);
              }}
              className={`apple-press inline-flex h-7 shrink-0 cursor-pointer items-center justify-center squircle-xs px-2 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
            >
              {t('取消', 'Cancel')}
            </button>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {/* Primary Action: 已清 / Clear — Machined Obsidian Ink on #1 urgent, neutral hairline on #2+ */}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void runAction('mark_cleared')}
              className={`group/clear apple-press inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap squircle-xs px-2.5 text-[11.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${
                isHeroRank1
                  ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:opacity-90'
                  : 'border border-[var(--border-strong)] bg-transparent text-[var(--text-primary)] hover:border-[var(--sem-clear-border)] hover:bg-[var(--sem-clear-tint)] hover:text-[var(--sem-clear-text)]'
              } ${FOCUS_RING}`}
              title={t(
                '标记已清理（若下次复堆将计入反复堆放历史）',
                'Mark cleared (logs event for repeat-dumping history)'
              )}
            >
              {submittingAction === 'mark_cleared' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : (
                <CheckCircle2
                  className={`h-3 w-3 shrink-0 transition-colors duration-150 ${
                    isHeroRank1 ? 'group-hover/clear:text-[var(--sem-clear-text)]' : ''
                  }`}
                  strokeWidth={2.2}
                />
              )}
              <span>{t('已清', 'Clear')}</span>
            </button>

            {/* Ghost 1: 核实 / Verify (对) */}
            <button
              type="button"
              disabled={isBusy || isConfirmed}
              aria-pressed={isConfirmed}
              onClick={() => void runAction('confirm_correct')}
              className={`apple-press inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap squircle-xs bg-transparent px-1.5 text-[11.5px] font-medium disabled:cursor-not-allowed ${
                isConfirmed
                  ? 'text-[var(--sem-clear-text)] opacity-85'
                  : 'text-[var(--text-muted)] hover:bg-[var(--sem-clear-tint)] hover:text-[var(--sem-clear-text)] disabled:opacity-55'
              } ${FOCUS_RING}`}
              title={
                isConfirmed
                  ? t('已核实准确，可继续标记已清', 'Already verified — still ready to mark cleared')
                  : t('确认分类与隐患分准确（对）', 'Confirm class and hazard score are accurate')
              }
            >
              {submittingAction === 'confirm_correct' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : isConfirmed ? (
                <CheckDrawIcon className="h-3 w-3 shrink-0" />
              ) : (
                <Check className="h-3 w-3 shrink-0" strokeWidth={2.3} />
              )}
              <span>{isConfirmed ? t('已核实', 'Verified') : t('核实', 'Verify')}</span>
            </button>

            {/* Ghost 2: 误报 / Wrong (认错了) */}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void runAction('mark_wrong')}
              className={`apple-press inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-0.5 whitespace-nowrap squircle-xs bg-transparent px-1.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--sem-warn-tint)] hover:text-[var(--sem-warn-text)] disabled:cursor-not-allowed disabled:opacity-55 ${FOCUS_RING}`}
              title={t('标记识别有误（认错了）并归档待复查', 'Mark wrong and archive for review')}
            >
              {submittingAction === 'mark_wrong' ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : (
                <X className="h-3 w-3 shrink-0" strokeWidth={2.3} />
              )}
              <span>{t('误报', 'Wrong')}</span>
            </button>

            {/* Ghost 3: 新设施 / Facility (这是新设施 — 2-click protected) */}
            <button
              ref={facilityBtnRef}
              type="button"
              disabled={isBusy}
              onClick={() => {
                facilityFocusIntentRef.current = 'confirm';
                setConfirmFacility(true);
              }}
              className={`apple-press inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-0.5 whitespace-nowrap squircle-xs bg-transparent px-1.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--sem-brand-tint)] hover:text-[var(--sem-brand-text)] disabled:cursor-not-allowed disabled:opacity-55 ${FOCUS_RING}`}
              title={t(
                '确认为楼道固定新设施并覆盖该点位基准图（需二次确认）',
                'Confirm permanent facility and overwrite spot baseline (requires 2nd click)'
              )}
            >
              <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={2.1} />
              <span>{t('新设施', 'Facility')}</span>
            </button>
          </div>
        )}
        {detailsToggle}
      </div>

      {/* Expandable Formula Rail + Side-by-Side Hazard & Placer Evidence Pair */}
      <Collapsible open={detailsOpen} id={detailsId}>
        <div className="mt-2.5 ml-[28px] border-t border-[var(--border-subtle)] pt-2">
          {/* Factor-labeled hairline formula rail (zero sunken box) */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-1.5 text-[var(--text-muted)]">
              <span>
                {t('易燃', 'Flam')}{' '}
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {item.flammable_coeff.toFixed(1)}
                </span>
              </span>
              <span aria-hidden="true" className="text-[var(--text-dim)]">×</span>
              <span>
                {t('占', 'Occ')}{' '}
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {formatOccupancyPct(occPct)}
                </span>
              </span>
              <span aria-hidden="true" className="text-[var(--text-dim)]">×</span>
              <span>
                {t('位置', 'Loc')}{' '}
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {item.location_coeff.toFixed(1)}
                </span>
              </span>
              <span aria-hidden="true" className="text-[var(--text-dim)]">×</span>
              <span>
                {t('轮', 'Rd')}{' '}
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {item.round_coeff.toFixed(1)}
                </span>
              </span>
              <span aria-hidden="true" className="text-[var(--text-dim)]">÷ 10</span>
            </div>

            <span className="num-mono font-semibold text-[var(--text-primary)]">
              = {formatHazardScore(item.hazard_score)}
            </span>
          </div>

          {/* Side-by-Side Evidence Pair (aspect-[4/3] object-cover, optical zoom + top-corner glass caption pills) */}
          {evidenceCount > 0 && (
            <div className="mt-2">
              <div className="grid grid-cols-2 gap-2">
                {hasSnapshot && (
                  <figure className="group/photo m-0 overflow-hidden">
                    <div className="relative overflow-hidden squircle-xs border border-[var(--border-subtle)] bg-[var(--surface-aperture)]">
                      <img
                        src={item.snapshot_url ?? undefined}
                        alt={t(`${localizedSpot} 现场抓拍`, `${localizedSpot} scene snapshot`)}
                        loading="lazy"
                        onError={() => setFailedSnapUrl(item.snapshot_url)}
                        className="aspect-[4/3] w-full object-cover transition-transform duration-[220ms] [transition-timing-function:var(--ease-settle)] group-hover/photo:scale-[1.015]"
                      />
                      <figcaption className="pointer-events-none absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-12px)] items-center gap-1.5 truncate rounded-full bg-[var(--surface-aperture)]/80 px-2 py-[2px] text-[10.5px] font-medium leading-tight text-white ring-1 ring-inset ring-white/15">
                        <span className="truncate">{t('现场抓拍', 'Scene')}</span>
                        <span className="num-mono shrink-0 opacity-80">{shortClock}</span>
                      </figcaption>
                    </div>
                  </figure>
                )}

                {hasPlacerPhoto && (
                  <figure className="group/photo m-0 overflow-hidden">
                    <div className="relative overflow-hidden squircle-xs border border-[var(--border-subtle)] bg-[var(--surface-aperture)]">
                      <img
                        src={item.person_snapshot_url ?? undefined}
                        alt={t('疑似放置者抓拍', 'Possible placer snapshot')}
                        loading="lazy"
                        onError={() => setFailedPlacerUrl(item.person_snapshot_url ?? null)}
                        className="aspect-[4/3] w-full object-cover transition-transform duration-[220ms] [transition-timing-function:var(--ease-settle)] group-hover/photo:scale-[1.015]"
                      />
                      <figcaption className="pointer-events-none absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-12px)] items-center gap-1.5 truncate rounded-full bg-[var(--surface-aperture)]/80 px-2 py-[2px] text-[10.5px] font-medium leading-tight text-white ring-1 ring-inset ring-white/15">
                        <span className="truncate">{t('疑似放置者', 'Placer')}</span>
                        <span className="shrink-0 opacity-80">
                          <span className="num-mono">{t('≤3min', '≤3m')}</span>
                          {t('前', ' ago')}
                        </span>
                      </figcaption>
                    </div>
                  </figure>
                )}
              </div>

              {hasPlacerPhoto && (
                <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--text-muted)]">
                  {t('仅供参考 · 不做身份识别', 'Reference only · No face ID')}
                </p>
              )}
            </div>
          )}
        </div>
      </Collapsible>
    </article>
  );
});

function CleanupResolvedStamp({ status }: { status: CleanupItem['review_status'] }) {
  const { t } = useLocale();
  if (status === 'mark_wrong') {
    return <InlineFlagNote tone="warn" icon={Archive} label={t('已标记误报 · 归档复查', 'Marked Wrong · Archived')} />;
  }
  if (status === 'new_facility') {
    return <InlineFlagNote tone="brand" icon={RefreshCw} label={t('已确认为新设施 · 基准已更新', 'Facility · Baseline Refreshed')} />;
  }
  return <InlineFlagNote tone="clear" icon={CircleCheckDrawIcon} label={t('已清理 · 恢复畅通', 'Cleared · Corridor Clear')} />;
}

export interface IncidentCardProps {
  incident: IncidentRecord;
  isActiveSpot?: boolean;
  onReviewIncident: (id: string, action: ReviewAction) => Promise<unknown> | void;
  onGotoSpot: (spotId: string) => Promise<unknown> | void;
}

export const IncidentCard = memo(function IncidentCard({
  incident, isActiveSpot = false, onReviewIncident, onGotoSpot,
}: IncidentCardProps) {
  const category: FlammableCategory =
    incident.priority === 'P3_REVIEW' ? 'unknown' : incident.priority === 'P2_OBSTACLE' ? 'non_flammable' : 'flammable';
  const locationCoeff = incident.spot_id === 'C' ? 1.0 : 3.0;
  const rounds = Math.max(1, incident.streak || 1);
  const occPct = Math.round(incident.occupancy_ratio * 1000) / 10;
  const score = computeHazardScore(category, occPct, locationCoeff, rounds);
  const reviewStatus: CleanupItem['review_status'] =
    incident.review_status === 'confirmed_cleared' ? 'mark_cleared'
      : incident.review_status === 'false_positive' ? 'mark_wrong'
        : incident.review_status === 'facility_updated' ? 'new_facility' : 'pending';

  const adapted: CleanupItem = {
    id: incident.id, rank: 1, hazard_score: score, spot_id: incident.spot_id, spot_name: incident.spot_name,
    category, label: incident.label, confidence: 1, occupancy_pct: occPct,
    flammable_coeff: FLAMMABLE_COEFF[category], location_coeff: locationCoeff, rounds_present: rounds,
    round_coeff: computeRoundCoeff(rounds), first_seen: incident.timestamp,
    flags: category === 'unknown' ? ['needs_human'] : [],
    sound_alert: rounds >= SOUND_ALERT_MIN_ROUNDS && score > SOUND_ALERT_MIN_SCORE,
    review_status: reviewStatus, snapshot_url: incident.snapshot_url, is_simulated: incident.is_simulated,
  };

  const handleAction = useCallback(
    (itemId: string, action: CleanupAction) =>
      onReviewIncident(itemId, action === 'mark_wrong' ? 'false_positive' : action === 'new_facility' ? 'facility_updated' : 'confirmed_cleared'),
    [onReviewIncident]
  );

  return (
    <CleanupItemCard
      item={adapted}
      displayRank={1}
      isActiveSpot={isActiveSpot}
      onCleanupAction={handleAction}
      onGotoSpot={onGotoSpot}
    />
  );
});

export default CleanupItemCard;
