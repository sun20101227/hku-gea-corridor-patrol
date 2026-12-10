import { memo, useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import {
  AlertOctagon, Archive, Check, CheckCircle2, ChevronDown, ChevronRight, Clock, Eye,
  Flame, HelpCircle, Info, Loader2, Lock, MapPin, RefreshCw, Repeat, Shield, Volume2, X,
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
  flammable: { zh: '0 易燃物', en: '0 Flammable', tone: 'danger', solid: 'var(--sem-danger-solid)', Icon: Flame },
  non_flammable: { zh: '1 不易燃物', en: '1 Non-Flammable', tone: 'info', solid: 'var(--sem-info-solid)', Icon: Shield },
  unknown: { zh: '认不出', en: 'Unknown', tone: 'warn', solid: 'var(--sem-warn-solid)', Icon: HelpCircle },
};

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]';

function getSeverity(item: CleanupItem, isExitBlocked: boolean) {
  if (isExitBlocked || item.hazard_score > SOUND_ALERT_MIN_SCORE) {
    return { stripe: 'var(--sem-danger-solid)', scoreText: 'var(--sem-danger-text)', cardBorder: 'var(--sem-danger-border)' };
  }
  if (item.hazard_score >= 3.0 || item.category === 'unknown') {
    return { stripe: 'var(--sem-warn-solid)', scoreText: 'var(--sem-warn-text)', cardBorder: 'var(--border-subtle)' };
  }
  return { stripe: 'var(--sem-info-solid)', scoreText: 'var(--sem-info-text)', cardBorder: 'var(--border-subtle)' };
}

function StatusPill({
  tone, icon: Icon, label, title,
}: { tone: SemanticTone; icon: typeof Flame; label: string; title?: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold"
      style={toneStyle(tone)}
      title={title}
    >
      <Icon className="h-3 w-3 shrink-0" strokeWidth={2.2} />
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

export const CleanupItemCard = memo(function CleanupItemCard({
  item, displayRank, isActiveSpot = false, onCleanupAction, onGotoSpot,
}: CleanupItemCardProps) {
  const { t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const detailsId = useId();

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [failedSnapUrl, setFailedSnapUrl] = useState<string | null>(null);
  const [confirmFacility, setConfirmFacility] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<CleanupAction | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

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
  const severity = getSeverity(item, isExitBlocked);
  const hasStatusPills = isExitBlocked || item.sound_alert || isRepeat || needsHuman;

  const localizedSpot = spotLabel(item.spot_name);
  const occPct = Math.min(100, Math.max(0, Number.isFinite(item.occupancy_pct) ? item.occupancy_pct : 0));
  const occScale = occPct > 0 ? Math.max(0.02, occPct / 100) : 0;
  const isExitSpot = item.location_coeff >= 3.0 || item.spot_id === 'A' || item.spot_id === 'B';
  const markPct = isExitSpot ? EXIT_OBSTRUCTION_THRESHOLD_PCT : OTHER_OBSTRUCTION_THRESHOLD_PCT;
  const hasSnapshot = Boolean(item.snapshot_url) && failedSnapUrl !== item.snapshot_url;
  const barColor = isExitBlocked ? 'var(--sem-danger-solid)' : cat.solid;
  const isBusy = submittingAction !== null;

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

  const detailsToggle = (
    <button
      type="button"
      onClick={() => setDetailsOpen((prev) => !prev)}
      aria-expanded={detailsOpen}
      aria-controls={detailsId}
      className={`motion-press ml-auto inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] ${FOCUS_RING}`}
    >
      <Info className="h-3 w-3 shrink-0" strokeWidth={2} />
      <span>{hasSnapshot ? t('公式 / 截图', 'Formula / Photo') : t('公式', 'Formula')}</span>
      <ChevronDown
        className={`h-3 w-3 shrink-0 transition-transform duration-200 ${detailsOpen ? 'rotate-180' : ''}`}
        strokeWidth={2}
      />
    </button>
  );

  const isTopDanger = displayRank === 1 && isHighSeverity && isActive;
  const rankStyle: CSSProperties = isTopDanger
    ? { backgroundColor: 'var(--sem-danger-solid)' }
    : isActive
      ? { backgroundColor: 'var(--text-primary)', color: 'var(--surface-card)' }
      : { backgroundColor: 'var(--surface-control)', color: 'var(--text-muted)' };

  return (
    <article
      data-flip-key={item.id}
      className={`group relative overflow-hidden rounded-[var(--radius-md)] border bg-[var(--surface-card)] transition-[border-color,opacity] duration-200 ${isActive ? 'opacity-100' : 'opacity-75 hover:opacity-100'}`}
      style={{
        borderColor: isActive ? severity.cardBorder : 'var(--border-subtle)',
        boxShadow: 'var(--elev-1)',
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-[1.5px]"
        style={{ backgroundColor: severity.stripe, opacity: isActive ? 1 : 0.45 }}
      />

      <div className="px-3 py-2.5 pl-3.5">
        {/* ROW 1: #Rank + Spot Jump + Category Pill (+ Verified) | 22px Animated Hazard Score */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5">
            <span
              className={`inline-flex h-5 min-w-[24px] shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[11px] font-bold ${isTopDanger ? 'text-white' : ''}`}
              style={rankStyle}
            >
              #{displayRank}
            </span>

            <button
              type="button"
              onClick={handleGotoSpot}
              className={`motion-press inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${FOCUS_RING}`}
              style={
                isActiveSpot
                  ? toneStyle('brand')
                  : { backgroundColor: 'var(--surface-control)', color: 'var(--text-primary)', borderColor: 'transparent' }
              }
              title={t(`切换至点位 ${item.spot_id}（${localizedSpot}）`, `Jump to Spot ${item.spot_id} (${localizedSpot})`)}
            >
              <MapPin className="h-3 w-3 shrink-0 opacity-80" strokeWidth={2.1} />
              <span className="shrink-0 font-mono text-[11px] font-semibold">{item.spot_id}</span>
              <span className="truncate">{localizedSpot}</span>
              <ChevronRight className="h-3 w-3 shrink-0 opacity-55" />
            </button>

            <StatusPill tone={cat.tone} icon={cat.Icon} label={t(cat.zh, cat.en)} />
            {isConfirmed && <StatusPill tone="clear" icon={Check} label={t('已核实', 'Verified')} />}
          </div>

          <div
            className="flex shrink-0 items-baseline gap-0.5 pl-1 text-right"
            style={{ color: severity.scoreText }}
            title={t(
              `火灾隐患分：${formatHazardScore(item.hazard_score)} 分`,
              `Fire hazard score: ${formatHazardScore(item.hazard_score)} pts`
            )}
          >
            <AnimatedNumber
              value={item.hazard_score}
              format={formatHazardScore}
              className="text-[22px] leading-none font-bold tracking-[-0.03em]"
            />
            <span className="text-[11px] font-semibold opacity-85">{t('分', 'pts')}</span>
          </div>
        </div>

        {/* ROW 2: Honest 0-100% GPU scaleX Occupancy Bar + Round + Clock */}
        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <div
            className="relative h-1.5 min-w-[54px] flex-1 overflow-hidden rounded-full bg-[var(--surface-sunken)]"
            title={t(
              `占画面面积 ${formatOccupancyPct(occPct)}（通道堵塞判定线 ≥${markPct}%）`,
              `Corridor occupancy ${formatOccupancyPct(occPct)} (obstruction mark ≥${markPct}%)`
            )}
          >
            <div
              className="h-full w-full origin-left rounded-full transition-transform duration-300 ease-out"
              style={{ transform: `scaleX(${occScale})`, backgroundColor: barColor }}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-[1px] bg-[var(--border-strong)] opacity-75"
              style={{ left: `${markPct}%` }}
            />
          </div>

          <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--text-primary)]">
            {formatOccupancyPct(occPct)}
          </span>
          <span
            className="shrink-0 font-mono text-[11px] font-semibold"
            style={{
              color: item.rounds_present >= SOUND_ALERT_MIN_ROUNDS ? 'var(--sem-danger-text)' : 'var(--text-secondary)',
            }}
          >
            {t(`第 ${item.rounds_present} 轮`, `Round ${item.rounds_present}`)}
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[11px] text-[var(--text-muted)]"
            title={t(`首次发现：${formatDateTime(item.first_seen)}`, `First seen: ${formatDateTime(item.first_seen)}`)}
          >
            <Clock className="h-3 w-3 opacity-70" strokeWidth={1.9} />
            <span>{formatClock(item.first_seen)}</span>
          </span>
          {!hasStatusPills && detailsToggle}
        </div>

        {/* Critical Status Pills (when triggered) + Details Toggle */}
        {hasStatusPills && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {isExitBlocked && <StatusPill tone="danger" icon={AlertOctagon} label={t('堵塞通道', 'Blocks Exit')} />}
            {item.sound_alert && (
              <StatusPill tone="danger" icon={Volume2} label={t('响铃', 'Chime')} title={t('当场响铃提醒已触发', 'Local alert chime active')} />
            )}
            {isRepeat && <StatusPill tone="warn" icon={Repeat} label={t('反复堆放', 'Repeat Dumping')} />}
            {needsHuman && <StatusPill tone="warn" icon={Eye} label={t('需人看', 'Needs Human')} />}
            {detailsToggle}
          </div>
        )}

        {/* Expandable §5.3 Formula & Optional Snapshot (<Collapsible>) */}
        <Collapsible open={detailsOpen} id={detailsId}>
          <div className="mt-2 flex flex-col gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-2">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
              <span className="text-[var(--text-muted)]">
                {t('易燃 × 占画面% × 位置 × 轮数 ÷ 10', 'Flammable × Occ% × Loc × Round ÷ 10')}
              </span>
              <span className="font-mono font-semibold text-[var(--text-primary)]">
                {item.flammable_coeff.toFixed(1)} × {formatOccupancyPct(occPct)} ×{' '}
                {item.location_coeff.toFixed(1)} × {item.round_coeff.toFixed(1)} ÷ 10 ={' '}
                {formatHazardScore(item.hazard_score)}
              </span>
            </div>
            {hasSnapshot && (
              <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)]">
                <img
                  src={item.snapshot_url ?? undefined}
                  alt={t(`${localizedSpot} 巡检抓拍图`, `${localizedSpot} inspection snapshot`)}
                  loading="lazy"
                  onError={() => setFailedSnapUrl(item.snapshot_url)}
                  className="max-h-44 w-full bg-[var(--surface-sunken)] object-contain"
                />
                <div className="flex items-center justify-between px-2 py-1 font-mono text-[11px] text-[var(--text-muted)]">
                  <span>{item.spot_id} · {t(cat.zh, cat.en)}</span>
                  <span>{formatDateTime(item.first_seen)}</span>
                </div>
              </div>
            )}
            {item.person_snapshot_url && (
              <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)]">
                <img
                  src={item.person_snapshot_url}
                  alt={t('物品出现前在这里拍到的人', 'Person seen here before the item appeared')}
                  loading="lazy"
                  className="max-h-44 w-full bg-[var(--surface-sunken)] object-contain"
                />
                <div className="px-2 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
                  {t(
                    '可能的放置者：物品出现前 3 分钟内，最后一次在这个点位拍到的人（仅供参考，不做身份识别）',
                    'Possible placer: the last person seen at this spot within 3 minutes before the item appeared (for reference only; no identification)'
                  )}
                </div>
              </div>
            )}
          </div>
        </Collapsible>

        {/* ROW 3: §5.6 Ergonomic Action Bar | Locked-Admin Strip | Resolved Stamp */}
        <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
          {!isActive ? (
            <CleanupResolvedStamp status={item.review_status} />
          ) : isWriteLocked ? (
            <button
              type="button"
              onClick={() => openSignIn(t('请以管理员身份登录以处置清理项', 'Sign in as admin to manage cleanup items'))}
              className={`motion-press inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-control)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] ${FOCUS_RING}`}
            >
              <Lock className="h-3.5 w-3.5 shrink-0" strokeWidth={2.1} />
              <span>{t('管理员登录后可处置', 'Sign in as admin to manage')}</span>
            </button>
          ) : confirmFacility ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void runAction('new_facility')}
                className={`motion-press inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-3 text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
                style={{ backgroundColor: 'var(--sem-brand-solid)' }}
              >
                {submittingAction === 'new_facility' ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
                )}
                <span>{t('确认覆盖基准？', 'Overwrite baseline?')}</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmFacility(false)}
                className={`motion-press inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-control)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
              >
                {t('取消', 'Cancel')}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void runAction('mark_cleared')}
                className={`motion-press inline-flex h-9 min-w-[70px] flex-[1.2_1_70px] cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-sm)] px-2.5 text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
                style={{ backgroundColor: 'var(--sem-clear-solid)' }}
                title={t('标记已清理（若下次复堆将计入反复堆放历史）', 'Mark cleared (logs event for repeat-dumping history)')}
              >
                {submittingAction === 'mark_cleared' ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2.3} />
                )}
                <span>{t('已清', 'Cleared')}</span>
              </button>

              <button
                type="button"
                disabled={isBusy || isConfirmed}
                aria-pressed={isConfirmed}
                onClick={() => void runAction('confirm_correct')}
                className={`motion-press inline-flex h-9 flex-[0.85_1_auto] cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-sm)] border px-2 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-65 ${FOCUS_RING}`}
                style={
                  isConfirmed
                    ? toneStyle('clear')
                    : { backgroundColor: 'var(--surface-control)', color: 'var(--text-primary)', borderColor: 'var(--border-subtle)' }
                }
                title={
                  isConfirmed
                    ? t('已核实准确，可继续标记已清', 'Already verified — still ready to mark cleared')
                    : t('确认分类与隐患分准确', 'Confirm class and hazard score are accurate')
                }
              >
                {submittingAction === 'confirm_correct' ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <Check className="h-3 w-3 shrink-0" strokeWidth={2.4} />
                )}
                <span>{isConfirmed ? t('已核实', 'Verified') : t('对', 'Correct')}</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void runAction('mark_wrong')}
                className={`motion-press inline-flex h-9 flex-[0.9_1_auto] cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-sm)] border px-2 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
                style={toneStyle('warn')}
                title={t('标记识别有误并归档待复查', 'Mark wrong and archive for review')}
              >
                {submittingAction === 'mark_wrong' ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : (
                  <X className="h-3 w-3 shrink-0" strokeWidth={2.4} />
                )}
                <span>{t('认错了', 'Wrong')}</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => setConfirmFacility(true)}
                className={`motion-press inline-flex h-9 flex-[1.1_1_auto] cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-sm)] border px-2 text-[11.5px] font-medium disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
                style={toneStyle('brand')}
                title={t('确认为楼道固定新设施并覆盖该点位基准图（需二次确认）', 'Confirm permanent facility and overwrite spot baseline (requires 2nd click)')}
              >
                <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={2.2} />
                <span>{t('这是新设施', 'New Facility')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
});

function CleanupResolvedStamp({ status }: { status: CleanupItem['review_status'] }) {
  const { t } = useLocale();
  if (status === 'mark_wrong') {
    return <StatusPill tone="warn" icon={Archive} label={t('已标记认错 · 归档复查', 'Marked Wrong · Archived')} />;
  }
  if (status === 'new_facility') {
    return <StatusPill tone="brand" icon={RefreshCw} label={t('已确认为新设施 · 基准图已更新', 'New Facility · Baseline Refreshed')} />;
  }
  return <StatusPill tone="clear" icon={CheckCircle2} label={t('已清理 · 恢复畅通', 'Cleared · Corridor Clear')} />;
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
