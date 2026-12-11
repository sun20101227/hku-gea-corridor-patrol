import { memo } from 'react';
import { useLocale } from '../../i18n';
import type { SentinelState } from '../../types/sentinel';
import { formatModeLabel } from './statusPresentation';

export interface ViewportTelemetryRailProps {
  data: SentinelState;
}

interface MetricCellProps {
  label: string;
  value: string;
  minWidthClass: string;
  dotColor?: string;
  title: string;
}

function MetricCell({ label, value, minWidthClass, dotColor, title }: MetricCellProps) {
  return (
    <div className="inline-flex shrink-0 items-center gap-1.5" title={title}>
      {dotColor && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
      )}
      <span className="text-[var(--text-muted)]">{label}</span>
      <span
        className={`num-mono inline-block text-right font-semibold text-[var(--text-primary)] ${minWidthClass}`}
      >
        {value}
      </span>
    </div>
  );
}

export const ViewportTelemetryRail = memo(function ViewportTelemetryRail({
  data,
}: ViewportTelemetryRailProps) {
  const { locale, t } = useLocale();

  const lumOk = data.quality.brightness >= data.thresholds.min_brightness;
  const sharpOk = data.quality.sharpness >= data.thresholds.min_sharpness;
  const isPoseMatch = data.spot_match?.method === 'pose';
  const alignOk = data.quality.alignment_ok && data.quality.alignment_score >= 0.65;
  const alignPct = Math.round(data.quality.alignment_score * 100);
  const patrolRound = Math.max(1, data.patrol_round ?? 1);

  const live = data.live_detection;
  // Which processor ran the last live frame: Orange Pi NPU over USB / Wi-Fi, or the Pi CPU.
  const npu = data.detector?.npu;
  const npuChip = npu ? (
    <span
      className="inline-flex h-4 items-center rounded-full border border-[var(--border-subtle)] px-1.5 text-[10px] font-semibold"
      style={{ color: npu.active ? 'var(--sem-clear-text)' : 'var(--sem-warn-text)' }}
      title={
        npu.active
          ? t(
              `香橙派 NPU 计算（经 ${npu.via === 'usb' ? 'USB 线' : 'Wi-Fi'}），往返 ${Math.round(npu.remote_ms ?? 0)} ms`,
              `Orange Pi NPU (via ${npu.via === 'usb' ? 'USB' : 'Wi-Fi'}), round trip ${Math.round(npu.remote_ms ?? 0)} ms`
            )
          : t(
              '香橙派 NPU 暂时连不上，正在用树莓派 CPU 计算（较慢）；USB 或 Wi-Fi 恢复后会自动切回',
              'Orange Pi NPU unreachable: running on the Pi CPU (slower); switches back automatically'
            )
      }
    >
      {npu.active ? t(`香橙派 NPU·${npu.via === 'usb' ? 'USB' : 'Wi-Fi'}`, `Orange Pi NPU·${npu.via === 'usb' ? 'USB' : 'Wi-Fi'}`) : t('树莓派 CPU', 'Pi CPU')}
    </span>
  ) : null;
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

  const liveCountSummary = t(
    `实时检测计数：易燃物 ${liveCounts.flammable} · 不易燃物 ${liveCounts.non_flammable} · 认不出 ${liveCounts.unknown}`,
    `Live detections: Flammable ${liveCounts.flammable} · Non-Flammable ${liveCounts.non_flammable} · Unknown ${liveCounts.unknown}`
  );

  return (
    <div className="apple-scroll-clean flex h-7 flex-nowrap items-center justify-between gap-2.5 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3.5 text-[11px] whitespace-nowrap sm:px-4">
      {/* Left: Single-Row Optical EXIF Strip (pure numeric leaf spans prevent jitter & font clash) */}
      <div className="flex shrink-0 items-center gap-2">
        <MetricCell
          label={t('亮度', 'Lum')}
          value={String(Math.round(data.quality.brightness))}
          minWidthClass="min-w-[3ch]"
          dotColor={lumOk ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)'}
          title={t('画面平均亮度（0–255）', 'Frame luminance (0-255)')}
        />

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        <MetricCell
          label={t('清晰度', 'Sharp')}
          value={String(Math.round(data.quality.sharpness))}
          minWidthClass="min-w-[3ch]"
          dotColor={sharpOk ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)'}
          title={t('拉普拉斯清晰度方差', 'Laplacian sharpness variance')}
        />

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        {isPoseMatch ? (
          <div
            className="inline-flex shrink-0 items-center gap-1.5 text-[var(--text-secondary)]"
            title={t('云台角度已锁定预设点位（无需特征配准）', 'Spot locked by gimbal pose (alignment not required)')}
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: 'var(--sem-clear-solid)' }}
            />
            <span className={locale === 'en' ? 'num-mono text-[10.5px] font-medium tracking-[0.04em]' : 'font-medium'}>
              {t('姿态锁定', 'POSE LOCK')}
            </span>
          </div>
        ) : (
          <MetricCell
            label={t('配准', 'Align')}
            value={`${alignPct}%`}
            minWidthClass="min-w-[4ch]"
            dotColor={alignOk ? 'var(--sem-clear-solid)' : 'var(--sem-warn-solid)'}
            title={t('单应性配准置信度', 'Homography alignment confidence')}
          />
        )}

        <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />

        <div
          className="inline-flex shrink-0 items-center gap-1 text-[var(--text-secondary)]"
          title={t('当前巡查轮次', 'Current patrol round')}
        >
          {locale === 'zh' ? (
            <>
              <span>第</span>
              <span className="num-mono font-semibold text-[var(--text-primary)]">
                {patrolRound}
              </span>
              <span>轮</span>
            </>
          ) : (
            <>
              <span>Round</span>
              <span className="num-mono font-semibold text-[var(--text-primary)]">
                {patrolRound}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right: Mode + Compact Pi 5 Live YOLO Telemetry (FPS/ms deduped from TopBar, <540px total) */}
      <div className="flex shrink-0 items-center gap-2 text-[var(--text-secondary)]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: modeDotColor }}
          />
          <span>{formatModeLabel(data.mode, data.patrol_running, locale)}</span>
        </span>

        {live?.enabled && (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-[var(--border-subtle)]" />
            <div
              className="inline-flex items-center gap-1.5"
              title={t(
                live.static
                  ? `画面没有变化、云台静止：沿用上一次识别结果，暂停模型以省电；画面一动立即恢复（最多 2 秒强制刷新一次）。单帧 ${Math.round(live.infer_ms)} ms`
                  : `实时全画面 YOLO 检测：${live.fps.toFixed(1)} FPS · ${Math.round(live.infer_ms)} ms（仅展示；计分需先认出点位）`,
                live.static
                  ? `Scene unchanged and gimbal still: the last result is reused and the model idles; it resumes as soon as the view changes (forced refresh at least every 2 s). ${Math.round(live.infer_ms)} ms per frame`
                  : `Live full-frame YOLO overlay: ${live.fps.toFixed(1)} FPS · ${Math.round(live.infer_ms)} ms (display only; scoring requires matched spot)`
              )}
            >
              <span className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      live.fps > 0 || live.static ? 'var(--sem-clear-solid)' : 'var(--sem-review-solid)',
                  }}
                />
                {npuChip}
                <span className="num-mono font-semibold text-[var(--text-primary)]">
                  {live.static
                    ? t('YOLO 画面静止·省电', 'YOLO idle · scene still')
                    : `YOLO ${live.fps.toFixed(1)} · ${Math.round(live.infer_ms)}ms`}
                </span>
              </span>

              {liveCounts.total > 0 && (
                <span
                  className="inline-flex items-center gap-1.5"
                  title={liveCountSummary}
                  aria-label={liveCountSummary}
                >
                  <span className="inline-flex items-center gap-0.5">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--sem-danger-solid)' }}
                    />
                    <span className="num-mono font-semibold text-[var(--text-primary)]">
                      {liveCounts.flammable}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-0.5">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--sem-info-solid)' }}
                    />
                    <span className="num-mono font-semibold text-[var(--text-primary)]">
                      {liveCounts.non_flammable}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-0.5">
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--sem-warn-solid)' }}
                    />
                    <span className="num-mono font-semibold text-[var(--text-primary)]">
                      {liveCounts.unknown}
                    </span>
                  </span>
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

export default ViewportTelemetryRail;
