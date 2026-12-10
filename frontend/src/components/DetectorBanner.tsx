import { memo } from 'react';
import { AlertTriangle } from 'lucide-react';
import { localizeFallbackReason, useLocale } from '../i18n';
import type { SentinelState } from '../types/sentinel';

export interface DetectorBannerProps {
  data: SentinelState;
  projectorMode?: boolean;
}

/**
 * Honest detector provenance banner (Gate 3) rendered inside <main>:
 * - Danger bar when a live camera is running but YOLO failed to load.
 * - Amber bar (condensed to a compact pill in Stage Mode) when person masking is off.
 */
export const DetectorBanner = memo(function DetectorBanner({
  data,
  projectorMode = false,
}: DetectorBannerProps) {
  const { locale, t } = useLocale();
  const det = data.detector;
  if (!det || data.connection === 'standalone_demo') return null;

  if (det.fallback_reason) {
    const localizedReason = localizeFallbackReason(det.fallback_reason, locale);
    return (
      <div
        role="alert"
        title={det.fallback_reason}
        className={`mb-3 flex min-h-[36px] w-full items-center gap-2.5 rounded-[var(--radius-md)] font-medium ${
          projectorMode ? 'px-3 py-1.5 text-[11.5px]' : 'px-3.5 py-2 text-[12px]'
        }`}
        style={{
          backgroundColor: 'var(--sem-danger-tint)',
          border: '1px solid var(--sem-danger-border)',
          color: 'var(--sem-danger-text)',
        }}
      >
        <span
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white"
          style={{ backgroundColor: 'var(--sem-danger-solid)' }}
          aria-hidden="true"
        >
          <AlertTriangle className="h-3 w-3" strokeWidth={2.2} />
        </span>
        <span className="min-w-0 leading-snug">
          {t(
            '检测模型未加载：摄像头已接入，但 YOLO 未运行，画面中的物品不会被识别。请放入 best.pt 后重启。',
            'Detector disabled: the camera is live, but YOLO is not running, so objects are not recognized. Place best.pt and restart.'
          )}
          {localizedReason && (
            <span className="opacity-90">
              {locale === 'zh' ? `（${localizedReason}）` : ` (${localizedReason})`}
            </span>
          )}
        </span>
      </div>
    );
  }

  if (det.kind === 'ultralytics' && det.people_masking === false) {
    const fullNotice = t(
      '行人屏蔽未启用（缺少 yolo11n.pt）：静止站立的行人可能被记为“认不出”。',
      'Person masking off (yolo11n.pt missing): a stationary person may be reported as “Unknown”.'
    );

    if (projectorMode) {
      return (
        <div className="mb-2.5 flex justify-end">
          <div
            role="status"
            title={fullNotice}
            className="inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--sem-warn-tint)',
              border: '1px solid var(--sem-warn-border)',
              color: 'var(--sem-warn-text)',
            }}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={2.2} aria-hidden="true" />
            <span>
              {t('行人屏蔽未启用（缺 yolo11n.pt）', 'Person masking off (no yolo11n.pt)')}
            </span>
          </div>
        </div>
      );
    }

    return (
      <div
        role="status"
        className="mb-3 flex min-h-[36px] w-full items-center gap-2 rounded-[var(--radius-md)] px-3.5 py-2 text-[12px] font-medium"
        style={{
          backgroundColor: 'var(--sem-warn-tint)',
          border: '1px solid var(--sem-warn-border)',
          color: 'var(--sem-warn-text)',
        }}
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
        <span className="leading-snug">{fullNotice}</span>
      </div>
    );
  }

  return null;
});

export default DetectorBanner;
