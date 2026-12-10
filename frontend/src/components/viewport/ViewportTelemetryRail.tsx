import { memo } from 'react';
import { formatFps, formatLatencyMs, useLocale } from '../../i18n';
import type { SentinelState } from '../../types/sentinel';
import { formatModeLabel } from './statusPresentation';

export interface ViewportTelemetryRailProps {
  data: SentinelState;
}

interface MetricItemProps {
  label: string;
  value: string;
  dotColor?: string;
  title: string;
}

function MetricItem({ label, value, dotColor, title }: MetricItemProps) {
  return (
    <div className="inline-flex items-center gap-1.5" title={title}>
      {dotColor && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
      )}
      <span className="text-[var(--text-muted)]">{label}</span>
      <span className="telemetry-num font-semibold text-[var(--text-primary)]">{value}</span>
    </div>
  );
}

export const ViewportTelemetryRail = memo(function ViewportTelemetryRail({
  data,
}: ViewportTelemetryRailProps) {
  const { locale, t } = useLocale();

  const lumOk = data.quality.brightness >= data.thresholds.min_brightness;
  const sharpOk = data.quality.sharpness >= data.thresholds.min_sharpness;
  const alignOk = data.quality.alignment_ok && data.quality.alignment_score >= 0.65;
  const alignPct = Math.round(data.quality.alignment_score * 100);
  const patrolRound = Math.max(1, data.patrol_round ?? 1);
  const live = data.live_detection;
  const liveDets = live?.detections ?? [];
  const liveCounts = {
    total: liveDets.filter((d) => d.category !== 'person').length,
    flammable: liveDets.filter((d) => d.category === 'flammable').length,
    non_flammable: liveDets.filter((d) => d.category === 'non_flammable').length,
    unknown: liveDets.filter((d) => d.category === 'unknown').length,
  };

  const modeDotColor =
    data.mode === 'track'
      ? 'var(--sem-brand-solid)'
      : data.mode === 'patrol' && data.patrol_running
        ? 'var(--sem-clear-solid)'
        : 'var(--text-muted)';

  return (
    <div className="flex min-h-[32px] flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3.5 py-1.5 text-[11px] sm:px-4">
      {/* Left: Optical Quality & Patrol Round Telemetry */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <MetricItem
          label={t('亮度', 'Lum')}
          value={String(Math.round(data.quality.brightness))}
          dotColor={lumOk ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)'}
          title={t('画面平均亮度（0–255）', 'Frame luminance (0-255)')}
        />

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        <MetricItem
          label={t('清晰度', 'Sharp')}
          value={String(Math.round(data.quality.sharpness))}
          dotColor={sharpOk ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)'}
          title={t('拉普拉斯清晰度方差', 'Laplacian sharpness variance')}
        />

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        <MetricItem
          label={t('配准', 'Align')}
          value={`${alignPct}%`}
          dotColor={alignOk ? 'var(--sem-clear-solid)' : 'var(--sem-warn-solid)'}
          title={t('单应性配准置信度', 'Homography alignment confidence')}
        />

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        <div className="inline-flex items-center gap-1" title={t('当前巡查轮次', 'Current patrol round')}>
          <span className="telemetry-num font-semibold text-[var(--text-primary)]">
            {locale === 'zh' ? `第 ${patrolRound} 轮` : `Round ${patrolRound}`}
          </span>
        </div>
      </div>

      {/* Right: Mode + FPS + Latency (canonical SI spacing) */}
      <div className="flex items-center gap-2 text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: modeDotColor }}
          />
          <span>{formatModeLabel(data.mode, data.patrol_running, locale)}</span>
        </span>
        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />
        <span className="telemetry-num" title={t('摄像头采集帧率 · 巡检分析耗时', 'Camera capture FPS · inspection latency')}>
          {formatFps(data.fps)} · {formatLatencyMs(data.latency_ms)}
        </span>
        {live?.enabled && (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />
            <span
              className="telemetry-num inline-flex items-center gap-1.5"
              title={t(
                '实时全画面检测（仅显示，不计分；计分要先认出点位）',
                'Live full-frame detection (display only; scoring needs a matched spot)'
              )}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: live.fps > 0 ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)' }}
              />
              <span className="text-[var(--text-muted)]">{t('检测', 'Detect')}</span>
              <span className="font-semibold text-[var(--text-primary)]">
                {live.fps.toFixed(1)} FPS · {Math.round(live.infer_ms)} ms
              </span>
              {liveCounts.total > 0 && (
                <span className="text-[var(--text-secondary)]">
                  ·{' '}
                  {t(
                    `易燃 ${liveCounts.flammable} / 不易燃 ${liveCounts.non_flammable} / 认不出 ${liveCounts.unknown}`,
                    `Flam ${liveCounts.flammable} / Non ${liveCounts.non_flammable} / Unk ${liveCounts.unknown}`
                  )}
                </span>
              )}
            </span>
          </>
        )}
      </div>
    </div>
  );
});

export default ViewportTelemetryRail;
