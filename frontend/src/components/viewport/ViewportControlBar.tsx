import { memo, useMemo } from 'react';
import {
  AlertCircle,
  Camera,
  Eye,
  FastForward,
  Flame,
  Loader2,
  Lock,
  Scan,
} from 'lucide-react';
import { useLocale } from '../../i18n';
import type { OverlayMode } from '../../types/sentinel';
import { SegmentedControl, type SegmentedOption } from '../ui';

export interface ViewportControlBarProps {
  overlay: OverlayMode;
  onOverlayChange: (mode: OverlayMode) => void;
  patrolRound: number;
  isWriteLocked: boolean;
  canAdvanceRound: boolean;
  /** Diff view needs a matched reference image; hidden otherwise. */
  diffAvailable: boolean;
  advancingRound: boolean;
  onAdvanceRoundClick: () => void;
  capturingRef: boolean;
  capturedFeedback: boolean;
  captureError: string | null;
  onCaptureRefClick: () => void;
}

export const ViewportControlBar = memo(function ViewportControlBar({
  overlay,
  onOverlayChange,
  patrolRound,
  isWriteLocked,
  canAdvanceRound,
  diffAvailable,
  advancingRound,
  onAdvanceRoundClick,
  capturingRef,
  capturedFeedback,
  captureError,
  onCaptureRefClick,
}: ViewportControlBarProps) {
  const { t } = useLocale();

  const overlayOptions = useMemo<ReadonlyArray<SegmentedOption<OverlayMode>>>(
    () => [
      {
        value: 'hud',
        label: t('标注视图', 'HUD'),
        icon: <Scan className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      ...(diffAvailable
        ? [
            {
              value: 'diff' as const,
              label: t('差分', 'Diff'),
              icon: <Flame className="h-3.5 w-3.5" strokeWidth={2} />,
            },
          ]
        : []),
      {
        value: 'raw',
        label: t('原画', 'Raw'),
        icon: <Eye className="h-3.5 w-3.5" strokeWidth={2} />,
      },
    ],
    [diffAvailable, t]
  );

  const showPoseModeHint = !diffAvailable && !canAdvanceRound;

  return (
    <div className="border-t border-[var(--border-subtle)] px-3.5 py-1 sm:px-4">
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2">
        {/* Left: Liquid Glass Segmented Overlay Switcher */}
        <SegmentedControl<OverlayMode>
          value={overlay}
          options={overlayOptions}
          onChange={onOverlayChange}
          role="tablist"
          size="sm"
          ariaLabel={t('视觉叠加模式', 'Vision overlay mode')}
        />

        {/* Center Hint on Live Pi 5 Pose Mode (eliminates dead center void when Diff & +1 Round hide) */}
        {showPoseModeHint && (
          <span className="hidden truncate text-[11px] font-medium text-[var(--text-muted)] md:inline">
            {t(
              '全画面检测 · 采基准图后启用差分',
              'Full-frame YOLO · Capture baseline for diff'
            )}
          </span>
        )}

        {/* Right: Flat Machined Controls (no pill-inside-pill, Machined Ink CTA) */}
        <div className="flex items-center gap-2">
          {canAdvanceRound && (
            <button
              type="button"
              disabled={advancingRound}
              onClick={onAdvanceRoundClick}
              title={t(
                '推进下一巡查轮次（演示连续 2 轮响铃提醒与第 3 轮 2× 分值翻倍）',
                'Advance to next patrol round (demo Round 2 alert chime and Round 3 2× score)'
              )}
              className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:opacity-55"
            >
              {advancingRound ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--sem-warn-text)]" />
              ) : isWriteLocked ? (
                <Lock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <FastForward
                  className="h-3.5 w-3.5 text-[var(--sem-warn-text)]"
                  strokeWidth={2.2}
                />
              )}
              <span>{t('+1 轮', '+1 Round')}</span>
              <span className="text-[var(--text-muted)]">·</span>
              <span className="num-mono font-semibold text-[var(--text-secondary)]">
                R{patrolRound}
              </span>
            </button>
          )}

          {/* Primary Machined Obsidian Ink CTA (`Capture Ref R`) with Apple Pay-style SVG check-draw */}
          <button
            type="button"
            disabled={capturingRef}
            onClick={onCaptureRefClick}
            className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap px-3 text-[12px] font-semibold hover:opacity-92 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-65"
            style={
              capturedFeedback
                ? {
                    backgroundColor: 'var(--sem-clear-solid)',
                    color: '#FFFFFF',
                  }
                : {
                    backgroundColor: 'var(--action-primary-bg)',
                    color: 'var(--action-primary-fg)',
                  }
            }
          >
            <span className="relative flex h-3.5 w-3.5 shrink-0 items-center justify-center">
              {capturingRef ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : capturedFeedback ? (
                <svg
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path className="check-stroke-draw" d="M20 6 9 17l-5-5" />
                </svg>
              ) : isWriteLocked ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Camera className="h-3.5 w-3.5" strokeWidth={2} />
              )}
            </span>

            <span>
              {capturingRef
                ? t('采集中…', 'Capturing…')
                : capturedFeedback
                  ? t('基准图已更新', 'Baseline Updated')
                  : t('采基准图', 'Capture Ref')}
            </span>

            {!capturingRef && !capturedFeedback && (
              <kbd className="num-mono ml-0.5 rounded-[5px] border border-current/20 bg-current/10 px-1.5 py-0.5 text-[10px] font-semibold leading-none opacity-85">
                R
              </kbd>
            )}
          </button>
        </div>
      </div>

      {/* Inline Localized Error Strip (reports 409 / 422 / 503 honestly) */}
      {captureError && (
        <div
          role="alert"
          className="squircle-xs mt-2 flex items-center gap-2 border px-3 py-1.5 text-[11.5px] font-medium"
          style={{
            backgroundColor: 'var(--sem-danger-tint)',
            color: 'var(--sem-danger-text)',
            borderColor: 'var(--sem-danger-border)',
          }}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{captureError}</span>
        </div>
      )}
    </div>
  );
});

export default ViewportControlBar;
