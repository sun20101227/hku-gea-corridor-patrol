import { memo, useMemo } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  Crop,
  Eye,
  FastForward,
  Flame,
  Loader2,
  Lock,
  RotateCcw,
  Scan,
  X,
} from 'lucide-react';
import { useLocale } from '../../i18n';
import type { OverlayMode } from '../../types/sentinel';
import { SegmentedControl, type SegmentedOption } from '../ui';

export interface ViewportControlBarProps {
  overlay: OverlayMode;
  onOverlayChange: (mode: OverlayMode) => void;
  patrolRound: number;
  isWriteLocked: boolean;
  // Advance round
  canAdvanceRound: boolean;
  advancingRound: boolean;
  onAdvanceRoundClick: () => void;
  // Zone editor
  isEditingZone: boolean;
  savingZone: boolean;
  zoneSavedFeedback: boolean;
  zoneError: string | null;
  onStartEditZone: () => void;
  onResetZone: () => void;
  onCancelEditZone: () => void;
  onSaveZone: () => void;
  // Capture baseline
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
  advancingRound,
  onAdvanceRoundClick,
  isEditingZone,
  savingZone,
  zoneSavedFeedback,
  zoneError,
  onStartEditZone,
  onResetZone,
  onCancelEditZone,
  onSaveZone,
  capturingRef,
  capturedFeedback,
  captureError,
  onCaptureRefClick,
}: ViewportControlBarProps) {
  const { locale, t } = useLocale();

  const overlayOptions = useMemo<ReadonlyArray<SegmentedOption<OverlayMode>>>(
    () => [
      {
        value: 'hud',
        label: t('标注视图', 'HUD'),
        icon: <Scan className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'diff',
        label: t('差分', 'Diff'),
        icon: <Flame className="h-3.5 w-3.5" strokeWidth={2} />,
      },
      {
        value: 'raw',
        label: t('原画', 'Raw'),
        icon: <Eye className="h-3.5 w-3.5" strokeWidth={2} />,
      },
    ],
    [t]
  );

  const activeError = isEditingZone ? zoneError : captureError;

  return (
    <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 sm:px-4">
      <div className="flex min-h-[38px] flex-wrap items-center justify-between gap-2">
        {/* Left: Segmented Overlay Switcher */}
        <SegmentedControl<OverlayMode>
          value={overlay}
          options={overlayOptions}
          onChange={onOverlayChange}
          role="tablist"
          size="md"
          ariaLabel={t('视觉叠加模式', 'Vision overlay mode')}
        />

        {/* Right: ROI Edit Controls OR Primary Action Cluster (>= 36px hit targets) */}
        {isEditingZone ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onResetZone}
              disabled={savingZone}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
              <span>{t('重置', 'Reset')}</span>
            </button>

            <button
              type="button"
              onClick={onCancelEditZone}
              disabled={savingZone}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2.2} />
              <span>{t('取消', 'Cancel')}</span>
              <kbd className="rounded bg-[var(--surface-sunken)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                Esc
              </kbd>
            </button>

            <button
              type="button"
              disabled={savingZone}
              onClick={onSaveZone}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-65"
              style={{ backgroundColor: 'var(--sem-brand-solid)' }}
            >
              {savingZone ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
              )}
              <span>{savingZone ? t('保存中…', 'Saving…') : t('保存区域', 'Save Zone')}</span>
              {!savingZone && (
                <kbd className="hidden rounded bg-white/20 px-1 py-0.5 font-mono text-[10px] text-white sm:inline">
                  ↵
                </kbd>
              )}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* AA-Compliant +1 Patrol Round Action */}
            {canAdvanceRound && (
              <button
                type="button"
                disabled={advancingRound}
                onClick={onAdvanceRoundClick}
                title={t(
                  '推进下一巡查轮次（演示连续 2 轮响铃提醒与第 3 轮 2× 分值翻倍）',
                  'Advance to next patrol round (demo Round 2 alert chime and Round 3 2× score)'
                )}
                className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--sem-warn-tint)',
                  color: 'var(--sem-warn-text)',
                  borderColor: 'var(--sem-warn-border)',
                }}
              >
                {advancingRound ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isWriteLocked ? (
                  <Lock className="h-3 w-3" />
                ) : (
                  <FastForward className="h-3.5 w-3.5" strokeWidth={2.2} />
                )}
                <span>{t('+1 轮', '+1 Round')}</span>
                <span className="telemetry-num rounded-full border border-[var(--sem-warn-border)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[11px] font-semibold leading-none">
                  {locale === 'zh' ? `第 ${patrolRound} 轮` : `R${patrolRound}`}
                </span>
              </button>
            )}

            {/* Interactive Safety Zone Editor Toggle */}
            <button
              type="button"
              onClick={onStartEditZone}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)]"
              style={
                zoneSavedFeedback
                  ? {
                      backgroundColor: 'var(--sem-clear-tint)',
                      color: 'var(--sem-clear-text)',
                      borderColor: 'var(--sem-clear-border)',
                    }
                  : {
                      backgroundColor: 'var(--surface-control)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }
              }
            >
              {zoneSavedFeedback ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                  <span>{t('区域已保存', 'Zone Saved')}</span>
                </>
              ) : (
                <>
                  {isWriteLocked ? (
                    <Lock className="h-3 w-3 text-[var(--text-muted)]" />
                  ) : (
                    <Crop className="h-3.5 w-3.5" strokeWidth={2} />
                  )}
                  <span>{t('编辑区域', 'Edit Zone')}</span>
                </>
              )}
            </button>

            {/* Primary Capture Baseline (R) CTA */}
            <button
              type="button"
              disabled={capturingRef}
              onClick={onCaptureRefClick}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-65"
              style={{
                backgroundColor: capturedFeedback
                  ? 'var(--sem-clear-solid)'
                  : 'var(--sem-brand-solid)',
              }}
            >
              {capturingRef ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{t('采集中…', 'Capturing…')}</span>
                </>
              ) : capturedFeedback ? (
                <>
                  <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                  <span>{t('基准图已更新', 'Baseline Updated')}</span>
                </>
              ) : (
                <>
                  {isWriteLocked ? (
                    <Lock className="h-3.5 w-3.5" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" strokeWidth={2} />
                  )}
                  <span>{t('采基准图', 'Capture Ref')}</span>
                  <kbd className="rounded-full bg-white/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white">
                    R
                  </kbd>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Inline Localized Error Strip (Preserves ROI Draft / Reports 409/422/503 Honestly) */}
      {activeError && (
        <div
          role="alert"
          className="mt-2 flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-[11.5px] font-medium"
          style={{
            backgroundColor: 'var(--sem-danger-tint)',
            color: 'var(--sem-danger-text)',
            borderColor: 'var(--sem-danger-border)',
          }}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{activeError}</span>
        </div>
      )}
    </div>
  );
});

export default ViewportControlBar;
