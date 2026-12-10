import { memo, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Camera,
  Compass,
  Eye,
  FastForward,
  Flame,
  Loader2,
  Lock,
  Scan,
} from 'lucide-react';
import { useLocale } from '../../i18n';
import type { OverlayMode } from '../../types/sentinel';
import { KitGlass, SegmentedControl, type SegmentedOption } from '../ui';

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
  gimbalAimOpen?: boolean;
  onToggleGimbalAim?: () => void;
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
  gimbalAimOpen = false,
  onToggleGimbalAim,
}: ViewportControlBarProps) {
  const { t } = useLocale();
  // Hover help for "Capture Ref": a fixed-position popover portalled to <body>
  // so the video panel's overflow clipping cannot cut it off.
  const [refHelpPos, setRefHelpPos] = useState<{ top: number; right: number } | null>(null);
  const refHelpOpen = refHelpPos !== null;
  const refHelpBadge = useRef<HTMLSpanElement | null>(null);
  const showRefHelp = () => {
    const r = refHelpBadge.current?.getBoundingClientRect();
    if (r) setRefHelpPos({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right - 4) });
  };
  const hideRefHelp = () => setRefHelpPos(null);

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
    <div className="border-t border-[var(--border-subtle)] [container-type:inline-size]">
      <div className="px-2.5 py-1 @[560px]:px-4">
        <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-1.5 @[560px]:gap-2">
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
          <span className="hidden min-w-0 truncate text-[11px] font-medium text-[var(--text-muted)] @[680px]:inline">
            {t(
              '全画面检测 · 采基准图后启用差分',
              'Full-frame YOLO · Capture baseline for diff'
            )}
          </span>
        )}

        {/* Right: Floating Rounded-Full WebGL2 Liquid Glass Pills (`swell` + `pull` physics) */}
        <div className="flex items-center gap-1.5">
          {canAdvanceRound && (
            <button
              type="button"
              disabled={advancingRound}
              onClick={onAdvanceRoundClick}
              data-glass="regular"
              data-glass-host=""
              title={t(
                '推进下一巡查轮次（演示连续 2 轮响铃提醒与第 3 轮 2× 分值翻倍）',
                'Advance to next patrol round (demo Round 2 alert chime and Round 3 2× score)'
              )}
              className="relative inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-full border border-[var(--border-subtle)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:opacity-55 @[560px]:px-2.5"
            >
              <KitGlass kind="control" />
              <span className="relative z-10 inline-flex items-center gap-1 @[560px]:gap-1.5">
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
                <span className="hidden @[560px]:inline">{t('+1 轮', '+1 Round')}</span>
                <span className="@[560px]:hidden">{t('下轮', '+1R')}</span>
                <span className="text-[var(--text-muted)]">·</span>
                <span className="num-mono font-semibold text-[var(--text-secondary)]">
                  R{patrolRound}
                </span>
              </span>
            </button>
          )}

          {/* Side-by-Side Live Gimbal Aim Studio Toggle (`Aim G`, keeps KitGlass mounted — 0 WebGL teardown) */}
          {onToggleGimbalAim && (
            <button
              type="button"
              aria-pressed={gimbalAimOpen}
              onClick={onToggleGimbalAim}
              data-glass="regular"
              data-glass-host=""
              title={
                gimbalAimOpen
                  ? t(
                      '关闭云台同屏瞄准，返回清理顺序表 (G)',
                      'Close live gimbal aim studio and return to cleanup order (G)'
                    )
                  : t(
                      '在右侧同屏打开云台瞄准罗盘，边调边看画面 (G)',
                      'Open live gimbal aim compass beside the camera feed (G)'
                    )
              }
              className={`relative inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-full border px-2 text-[11.5px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] @[560px]:px-2.5 ${
                gimbalAimOpen
                  ? 'border-[var(--sem-brand-border)] font-semibold text-[var(--sem-brand-text)]'
                  : 'border-[var(--border-subtle)] font-medium text-[var(--text-primary)]'
              }`}
            >
              <KitGlass kind="control" />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-[1px] z-[5] rounded-full"
                style={{
                  backgroundColor: 'var(--sem-brand-tint)',
                  boxShadow: 'inset 0 0 0 1px var(--sem-brand-border)',
                  opacity: gimbalAimOpen ? 1 : 0,
                }}
              />
              <span className="relative z-10 inline-flex items-center gap-1 @[560px]:gap-1.5">
                <Compass
                  className="h-3.5 w-3.5 shrink-0 text-[var(--sem-brand-text)]"
                  strokeWidth={2}
                />
                <span>{t('云台', 'Aim')}</span>
                <kbd className="num-mono hidden rounded-[5px] border border-current/20 bg-current/10 px-1 py-0.5 text-[10px] font-semibold leading-none opacity-80 @[640px]:inline-flex">
                  G
                </kbd>
              </span>
            </button>
          )}

          <span className="relative inline-flex">
          {/* Primary Liquid Glass CTA (`Capture Ref R`, keeps KitGlass mounted — 0 WebGL teardown) */}
          <button
            type="button"
            disabled={capturingRef}
            onClick={onCaptureRefClick}
            data-glass="regular"
            data-glass-host=""
            className={`relative inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-full border px-2.5 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-65 @[560px]:px-3 ${
              capturedFeedback
                ? 'border-[var(--sem-clear-solid)] text-white'
                : 'border-[var(--border-strong)] text-[var(--text-primary)]'
            }`}
          >
            <KitGlass kind="control" />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-[1px] z-[5] rounded-full"
              style={{
                backgroundColor: 'var(--sem-clear-solid)',
                opacity: capturedFeedback ? 1 : 0,
              }}
            />
            <span className="relative z-10 inline-flex items-center gap-1.5">
              <span className="relative flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                {capturingRef ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--sem-brand-text)]" />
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
                  <Lock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                ) : (
                  <Camera className="h-3.5 w-3.5 text-[var(--sem-brand-text)]" strokeWidth={2} />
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
                <kbd className="num-mono ml-0.5 hidden rounded-[5px] border border-current/20 bg-current/10 px-1.5 py-0.5 text-[10px] font-semibold leading-none opacity-80 @[640px]:inline-flex">
                  R
                </kbd>
              )}
            </span>
          </button>
          <span
            tabIndex={0}
            aria-label={t('基准图怎么用', 'How baselines work')}
            aria-describedby={refHelpOpen ? 'ref-help-pop' : undefined}
            ref={refHelpBadge}
            onMouseEnter={showRefHelp}
            onMouseLeave={hideRefHelp}
            onFocus={showRefHelp}
            onBlur={hideRefHelp}
            className="absolute -right-1.5 -top-1.5 z-20 inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] text-[10px] font-bold leading-none text-[var(--text-muted)] shadow-sm hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
          >
            ?
          </span>
          {refHelpPos &&
            createPortal(
  <div role="tooltip" id="ref-help-pop" style={{ position: 'fixed', top: refHelpPos.top, right: refHelpPos.right }}
              className="squircle-xs z-[1000] flex w-[min(340px,80vw)] flex-col gap-1.5 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2.5 text-left text-[11.5px] font-normal leading-relaxed text-[var(--text-secondary)] shadow-lg">
              <span className="font-semibold text-[var(--text-primary)]">{t('基准图是什么', 'What a baseline is')}</span>
              <span>
                {t(
                  '某个点位"清空时"的一张照片。之后每次巡到这里都和它比一比：多出来、但模型说不出是什么的东西，会标成"认不出，需人看"；它也帮系统认出镜头对着的是哪个点位。',
                  'A photo of a spot while it is clear. Each later visit is compared with it: anything new the model cannot name is flagged "unknown, needs a human"; it also helps tell which spot the camera faces.'
                )}
              </span>
              <span>
                {t(
                  '不采也能用：系统按云台位置认点位，易燃物 / 不易燃物照常识别和计分，只是少了"画面变化"这一层检查。',
                  'Optional: without one, spots are recognised by gimbal position and items are still detected and scored; only the change check is missing.'
                )}
              </span>
              <span className="mt-1 font-semibold text-[var(--text-primary)]">{t('怎么采', 'How to capture')}</span>
              <ol className="flex flex-col gap-0.5">
                <li>{t('1. 在下方点位卡片上点「巡检」，让云台转到这个点位并停稳。', '1. Press "Patrol" on the spot card below so the gimbal goes there and settles.')}</li>
                <li>{t('2. 确认画面里没有杂物、灯是亮的、画面不糊。', '2. Make sure the view is clear of items, lit and sharp.')}</li>
                <li>{t('3. 点「采基准图」（或按 R），一个点位采一次就行；场地布置变了再重采。', '3. Press "Capture Ref" (or R). Once per spot; recapture when the layout changes.')}</li>
              </ol>
              <span className="mt-1 text-[11px] text-[var(--text-muted)]">
                {t(
                  '这些情况会被拒绝：云台还在转、镜头不在点位上、画面太暗或太糊、这个点位还有没清理的隐患（先清掉再采）。需要管理员登录。',
                  'Rejected when: the gimbal is moving, the camera is not at a spot, the view is too dark or blurry, or the spot still has open hazards (clear them first). Admin sign-in required.'
                )}
              </span>
            </div>,
              document.body
            )}
          </span>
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
    </div>
  );
});

export default ViewportControlBar;
