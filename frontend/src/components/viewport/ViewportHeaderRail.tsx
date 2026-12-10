import { memo } from 'react';
import { ArrowRight, BellRing, RefreshCw } from 'lucide-react';
import { formatHazardScore, formatOccupancyPct, useLocale } from '../../i18n';
import type { CleanupItem, PresetSpot, SentinelState } from '../../types/sentinel';
import { AnimatedNumber } from '../ui';
import { DangerLevelBadge, spotDanger } from '../DangerLevelBadge';
import {
  getToneTokens,
  presetStateDotToken,
  type SpotMatchChip,
  type StatusPresentation,
} from './statusPresentation';

export interface ViewportHeaderRailProps {
  data: SentinelState;
  activeSpot: PresetSpot | null;
  nextSpot: PresetSpot | null;
  activeTopItem: CleanupItem | null;
  statusUI: StatusPresentation;
  spotMatchChip: SpotMatchChip;
  projectorMode: boolean;
  streamOffline: boolean;
  onRetryStream: () => void;
  onGotoPreset?: (id: string) => void;
}

const formatHeaderScore = (v: number): string => formatHazardScore(v);
const formatHeaderOccupancy = (v: number): string => formatOccupancyPct(v);

function getMatchDotColor(tone: SpotMatchChip['tone']): string {
  switch (tone) {
    case 'clear':
      return 'var(--sem-clear-solid)';
    case 'info':
      return 'var(--sem-info-solid)';
    case 'review':
      return 'var(--sem-review-solid)';
    default:
      return 'var(--text-muted)';
  }
}

export const ViewportHeaderRail = memo(function ViewportHeaderRail({
  data,
  activeSpot,
  nextSpot,
  activeTopItem,
  statusUI,
  spotMatchChip,
  projectorMode,
  streamOffline,
  onRetryStream,
  onGotoPreset,
}: ViewportHeaderRailProps) {
  const { locale, t, spotLabel } = useLocale();
  const toneTokens = getToneTokens(statusUI.tone);

  const localizedSpotName = activeSpot ? spotLabel(activeSpot.name) : '';
  const isUnknownSpot = data.v3_state === 'UNKNOWN_SPOT';
  const showScore = Boolean(activeTopItem);
  const numericValue = activeTopItem ? activeTopItem.hazard_score : data.occupancy_ratio * 100;
  const scoreAccentColor =
    showScore && statusUI.tone !== 'clear' ? toneTokens.text : 'var(--text-primary)';
  const showNextStop = Boolean(
    !streamOffline && nextSpot && (nextSpot.repeat_dumping || projectorMode)
  );
  // Reserve beacon pulse strictly for critical P1 danger states (calm solid dot otherwise)
  const showCriticalBeacon =
    statusUI.tone === 'danger' && (statusUI.pulse || data.sound_alert_active);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3.5 sm:px-4 ${
        projectorMode ? 'min-h-[52px] py-2' : 'min-h-12 py-1.5'
      }`}
    >
      {/* Left Cluster: Minimal Optical Beacon + Pure Verdict + Compact Mono Factors */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative flex h-3 w-3 shrink-0 items-center justify-center">
          {showCriticalBeacon && (
            <span
              aria-hidden="true"
              className="animate-sentinel-beacon absolute h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: toneTokens.solid }}
            />
          )}
          <span
            aria-hidden="true"
            className="relative h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: toneTokens.solid }}
          />
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`truncate font-semibold leading-tight text-[var(--text-primary)] ${
                projectorMode
                  ? 'text-[19px] tracking-[-0.025em] sm:text-[21px]'
                  : 'text-[14.5px] tracking-[-0.02em]'
              }`}
            >
              {statusUI.headline}
            </span>

            {data.sound_alert_active && (
              <span
                className="squircle-xs inline-flex shrink-0 items-center gap-1 border px-1.5 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--sem-danger-tint)',
                  color: 'var(--sem-danger-text)',
                  borderColor: 'var(--sem-danger-border)',
                }}
              >
                <BellRing className="h-3 w-3" />
                <span>{t('响铃提醒', 'Alert')}</span>
              </span>
            )}
          </div>

          {statusUI.factors ? (
            <div className="mt-0.5 flex items-center gap-1 overflow-hidden whitespace-nowrap text-[11px] text-[var(--text-secondary)]">
              <span>{t('占', 'Occ')}</span>
              <span className="num-mono font-medium text-[var(--text-primary)]">
                {statusUI.factors.occPct}
              </span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="num-mono truncate">
                F {statusUI.factors.flamCoeff} · L {statusUI.factors.locCoeff} · R{' '}
                {statusUI.factors.roundCoeff}
              </span>
            </div>
          ) : (
            <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
              {statusUI.subtitle}
            </div>
          )}
        </div>
      </div>

      {/* Right Cluster: Max 3 Crisp Tokens (Compound Spot Chip | Sculptural Score | Conditional Next/Reconnect) */}
      <div className="flex shrink-0 items-center gap-2.5">
        {/* Stage Mode compact spot switcher (kept off standard layout to avoid duplication) */}
        {projectorMode && data.presets.length > 0 && onGotoPreset && (
          <div
            role="group"
            aria-label={t('演讲模式点位切换', 'Stage mode spot switcher')}
            className="squircle-control hidden items-center gap-0.5 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-0.5 md:inline-flex"
          >
            {data.presets.map((preset) => {
              const selected = preset.id === data.active_spot_id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onGotoPreset(preset.id)}
                  className="apple-press squircle-xs inline-flex h-7 cursor-pointer items-center gap-1.5 px-2 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--surface-card)',
                          color: 'var(--text-primary)',
                          boxShadow: 'var(--elev-1)',
                        }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: presetStateDotToken(
                        preset.last_state,
                        preset.repeat_dumping
                      ),
                    }}
                  />
                  <span className="num-mono">{preset.id}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Token 1: Unified Compound Hairline Chip [ A 楼梯口 | ArUco #0 ] */}
        <div
          title={spotMatchChip.tooltip}
          className="squircle-control inline-flex h-7 items-center gap-2 border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 text-[11.5px]"
        >
          <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
            <span className="num-mono">{isUnknownSpot ? '?' : data.active_spot_id}</span>
            {!isUnknownSpot && localizedSpotName && (
              <span className="hidden font-medium text-[var(--text-secondary)] sm:inline">
                {localizedSpotName}
              </span>
            )}
          </span>

          <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: getMatchDotColor(spotMatchChip.tone) }}
            />
            <span className="whitespace-nowrap">
              {spotMatchChip.prefix}
              {spotMatchChip.numeric && (
                <span className="num-mono font-medium">{spotMatchChip.numeric}</span>
              )}
              {spotMatchChip.suffix}
            </span>
          </span>
        </div>

        {/* Danger level of the active spot (same rules as the building summary) */}
        {(() => {
          const danger = spotDanger(data.danger_level, data.active_spot_id);
          return danger && danger.level > 0 ? <DangerLevelBadge danger={danger} /> : null;
        })()}

        {/* Token 2: Sculptural Right-Aligned 22px Display Hazard Score (zero pink pill box) */}
        <div
          className="flex items-baseline justify-end gap-1 pl-0.5 text-right"
          title={showScore ? t('当前点位火灾隐患分', 'Active spot fire hazard score') : t('占画面比例', 'Frame occupancy')}
        >
          {!showScore && (
            <span className="hidden text-[11px] font-medium text-[var(--text-muted)] sm:inline">
              {t('占画面', 'Occ')}
            </span>
          )}
          <span style={{ color: scoreAccentColor }}>
            <AnimatedNumber
              variant="display"
              value={numericValue}
              format={showScore ? formatHeaderScore : formatHeaderOccupancy}
              className={`font-semibold leading-none tracking-[-0.03em] ${
                projectorMode ? 'text-[26px]' : 'text-[22px]'
              }`}
            />
          </span>
          {showScore && (
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              {locale === 'zh' ? '分' : 'pts'}
            </span>
          )}
        </div>

        {/* Token 3A: Dedicated Stream Health / Reconnect Slot (only when stream offline) */}
        {streamOffline && (
          <div
            className="squircle-control inline-flex h-7 items-center gap-1.5 border px-2 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--sem-warn-tint)',
              color: 'var(--sem-warn-text)',
              borderColor: 'var(--sem-warn-border)',
            }}
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: 'var(--sem-warn-solid)' }}
            />
            <span className="hidden whitespace-nowrap sm:inline">
              {t('自动重连中…', 'Reconnecting…')}
            </span>
            <button
              type="button"
              onClick={onRetryStream}
              className="apple-press squircle-xs inline-flex cursor-pointer items-center gap-1 border border-[var(--sem-warn-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t('重试', 'Retry')}</span>
            </button>
          </div>
        )}

        {/* Token 3B: Compact Next-Stop Chip ONLY when repeat_dumping or Stage Mode */}
        {showNextStop && nextSpot && (
          <button
            type="button"
            onClick={() => onGotoPreset?.(nextSpot.id)}
            disabled={!onGotoPreset}
            title={
              nextSpot.repeat_dumping
                ? t(
                    `下一站：${nextSpot.id}（反复堆放 · 优先双检）`,
                    `Next stop: ${nextSpot.id} (Repeat dumping · 2× visits)`
                  )
                : t(`下一站：${nextSpot.id}`, `Next stop: ${nextSpot.id}`)
            }
            className="apple-press squircle-control inline-flex h-7 cursor-pointer items-center gap-1 border px-2 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-default"
            style={
              nextSpot.repeat_dumping
                ? {
                    backgroundColor: 'var(--sem-warn-tint)',
                    color: 'var(--sem-warn-text)',
                    borderColor: 'var(--sem-warn-border)',
                  }
                : {
                    backgroundColor: 'var(--surface-control)',
                    color: 'var(--text-secondary)',
                    borderColor: 'var(--border-subtle)',
                  }
            }
          >
            <ArrowRight className="h-3 w-3 shrink-0" />
            <span className="num-mono text-[var(--text-primary)]">{nextSpot.id}</span>
            {nextSpot.repeat_dumping && (
              <span className="hidden whitespace-nowrap sm:inline">
                · {t('反复堆放', 'Repeat')}
              </span>
            )}
          </button>
        )}
      </div>
    </div>
  );
});

export default ViewportHeaderRail;
