import { memo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from 'lucide-react';
import { formatHazardScore, formatOccupancyPct, useLocale } from '../../i18n';
import type { ZoneTuple } from '../../lib';
import type { CleanupItem, PresetSpot, SentinelState } from '../../types/sentinel';
import { AnimatedNumber } from '../ui';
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
  isEditingZone: boolean;
  draftZone: ZoneTuple | null;
  zoneAreaPct: number;
  streamOffline: boolean;
  onRetryStream: () => void;
  onGotoPreset?: (id: string) => void;
}

function getMatchChipStyle(tone: SpotMatchChip['tone']) {
  switch (tone) {
    case 'clear':
      return {
        backgroundColor: 'var(--sem-clear-tint)',
        color: 'var(--sem-clear-text)',
        borderColor: 'var(--sem-clear-border)',
      };
    case 'info':
      return {
        backgroundColor: 'var(--sem-info-tint)',
        color: 'var(--sem-info-text)',
        borderColor: 'var(--sem-info-border)',
      };
    case 'review':
      return {
        backgroundColor: 'var(--sem-review-tint)',
        color: 'var(--sem-review-text)',
        borderColor: 'var(--sem-review-border)',
      };
    default:
      return {
        backgroundColor: 'var(--surface-control)',
        color: 'var(--text-secondary)',
        borderColor: 'var(--border-subtle)',
      };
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
  isEditingZone,
  draftZone,
  zoneAreaPct,
  streamOffline,
  onRetryStream,
  onGotoPreset,
}: ViewportHeaderRailProps) {
  const { locale, t, spotLabel } = useLocale();
  const toneTokens = getToneTokens(statusUI.tone);

  const StatusIcon =
    statusUI.icon === 'clear'
      ? ShieldCheck
      : statusUI.icon === 'danger'
        ? ShieldAlert
        : statusUI.icon === 'warn'
          ? AlertTriangle
          : ShieldQuestion;

  const localizedSpotName = activeSpot ? spotLabel(activeSpot.name) : '';
  const isUnknownSpot = data.v3_state === 'UNKNOWN_SPOT';
  const showScore = Boolean(activeTopItem);
  const numericValue = activeTopItem ? activeTopItem.hazard_score : data.occupancy_ratio * 100;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex min-h-[48px] flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 sm:px-4 ${
        projectorMode ? 'py-2.5' : 'py-2'
      }`}
    >
      {/* Left Cluster: Status Beacon + Crisp Verdict + Sound-Alert Badge */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative flex shrink-0 items-center justify-center">
          {statusUI.pulse && (
            <span
              aria-hidden="true"
              className="animate-sentinel-beacon absolute h-3.5 w-3.5 rounded-full"
              style={{ backgroundColor: toneTokens.solid }}
            />
          )}
          <span
            className={`relative flex items-center justify-center rounded-full text-white ${
              projectorMode ? 'h-8 w-8' : 'h-7 w-7'
            }`}
            style={{ backgroundColor: toneTokens.solid }}
          >
            <StatusIcon className={projectorMode ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={2.2} />
          </span>
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`truncate font-semibold leading-tight text-[var(--text-primary)] ${
                projectorMode
                  ? 'text-[19px] tracking-[-0.025em] sm:text-[22px]'
                  : 'text-[14px] tracking-[-0.02em] sm:text-[15px]'
              }`}
            >
              {statusUI.headline}
            </span>

            {data.sound_alert_active && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: 'var(--sem-danger-tint)',
                  color: 'var(--sem-danger-text)',
                  borderColor: 'var(--sem-danger-border)',
                }}
              >
                <BellRing className="h-3 w-3" />
                <span>{t('响铃提醒', 'Alert Chime')}</span>
              </span>
            )}
          </div>

          <div
            className={`truncate text-[var(--text-secondary)] ${
              projectorMode ? 'text-[12px]' : 'text-[11px]'
            }`}
          >
            {statusUI.subtitle}
          </div>
        </div>
      </div>

      {/* Right Cluster: ROI Readout / Stage Jumper / Spot Match / Animated Score / Next-Stop / Stream Health */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* Live ROI Area Readout while editing Safety Zone */}
        {isEditingZone && draftZone && (
          <div
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--sem-brand-tint)',
              color: 'var(--sem-brand-text)',
              borderColor: 'var(--sem-brand-border)',
            }}
          >
            <span>{t('安全区面积', 'Zone Area')}</span>
            <span className="telemetry-num font-semibold">{formatOccupancyPct(zoneAreaPct)}</span>
            <span className="hidden text-[var(--text-muted)] md:inline">·</span>
            <span className="telemetry-num hidden text-[var(--text-secondary)] md:inline">
              {Math.round(draftZone[0] * 100)}%,{Math.round(draftZone[1] * 100)}% →{' '}
              {Math.round(draftZone[2] * 100)}%,{Math.round(draftZone[3] * 100)}%
            </span>
          </div>
        )}

        {/* Compact A / B / C Spot Jumper ONLY in Stage Mode (no duplicate strip in standard mode) */}
        {projectorMode && !isEditingZone && data.presets.length > 0 && onGotoPreset && (
          <div
            role="group"
            aria-label={t('演讲模式点位切换', 'Stage mode spot switcher')}
            className="hidden items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-0.5 md:inline-flex"
          >
            {data.presets.map((preset) => {
              const selected = preset.id === data.active_spot_id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onGotoPreset(preset.id)}
                  className="motion-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--surface-card)',
                          color: 'var(--sem-brand-text)',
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
                  <span className="font-mono">{preset.id}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Active Spot + Match Method Chip */}
        {!isEditingZone && (
          <div className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <span className="font-mono">{isUnknownSpot ? '?' : data.active_spot_id}</span>
              {!isUnknownSpot && localizedSpotName && (
                <span className="hidden text-[var(--text-secondary)] sm:inline">
                  {localizedSpotName}
                </span>
              )}
            </span>

            <span
              title={spotMatchChip.tooltip}
              className="telemetry-num inline-flex h-7 items-center rounded-full border px-2 text-[11px] font-medium"
              style={getMatchChipStyle(spotMatchChip.tone)}
            >
              {spotMatchChip.text}
            </span>
          </div>
        )}

        {/* Animated Hazard Score / Occupancy Badge */}
        {!isEditingZone && (
          <div
            className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5"
            style={{
              backgroundColor:
                showScore || data.occupancy_ratio >= 0.03
                  ? toneTokens.tint
                  : 'var(--surface-sunken)',
              borderColor:
                showScore || data.occupancy_ratio >= 0.03
                  ? toneTokens.border
                  : 'var(--border-subtle)',
              color:
                showScore || data.occupancy_ratio >= 0.03
                  ? toneTokens.text
                  : 'var(--text-primary)',
            }}
          >
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              {showScore ? t('隐患分', 'Score') : t('占通道', 'Occ')}
            </span>
            <AnimatedNumber
              value={numericValue}
              format={(v) =>
                showScore
                  ? locale === 'zh'
                    ? `${formatHazardScore(v)} 分`
                    : `${formatHazardScore(v)} pts`
                  : formatOccupancyPct(v)
              }
              className={`font-semibold ${
                projectorMode ? 'text-[14px]' : 'text-[12px]'
              }`}
            />
          </div>
        )}

        {/* Clickable Next-Stop Guidance Pill */}
        {!isEditingZone && nextSpot && (
          <button
            type="button"
            onClick={() => onGotoPreset?.(nextSpot.id)}
            disabled={!onGotoPreset}
            className="motion-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-default"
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
            <span className="whitespace-nowrap">
              {t('下一站：', 'Next: ')}
              <strong className="font-semibold text-[var(--text-primary)]">{nextSpot.id}</strong>
            </span>
            {nextSpot.repeat_dumping && (
              <span className="whitespace-nowrap font-semibold">
                · {t('反复堆放', 'Repeat')}
              </span>
            )}
          </button>
        )}

        {/* Dedicated Right-Aligned Stream Health / Auto-Reconnect Slot (Zero Overlap) */}
        {streamOffline && (
          <div
            className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium"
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
            <span className="whitespace-nowrap">{t('自动重连中…', 'Reconnecting…')}</span>
            <button
              type="button"
              onClick={onRetryStream}
              className="motion-press inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--sem-warn-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
            >
              <RefreshCw className="h-3 w-3" />
              <span>{t('重试', 'Retry')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default ViewportHeaderRail;
