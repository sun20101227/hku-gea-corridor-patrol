import { memo } from 'react';
import { AlertTriangle } from 'lucide-react';
import { localizeFallbackReason, useLocale } from '../i18n';
import type { SentinelState } from '../types/sentinel';

export interface DetectorBannerProps {
  data: SentinelState;
  projectorMode?: boolean;
}

/**
 * Honest detector provenance strip (Gate 3) rendered inside <main>:
 * - Crisp neutral studio strip with 2.5px vermilion left rail when live YOLO failed to load.
 * - Crisp neutral studio strip with 2.5px amber left rail (compact pill in Stage Mode) when person masking is off.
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
        className={`squircle-control relative flex min-h-[36px] w-full items-center gap-2.5 overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-card)] font-medium text-[var(--text-primary)] ${
          projectorMode ? 'py-1.5 pl-3.5 pr-3 text-[11.5px]' : 'py-2 pl-4 pr-3.5 text-[12px]'
        }`}
        style={{ boxShadow: 'var(--elev-1)' }}
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[2.5px]"
          style={{ backgroundColor: 'var(--sem-danger-solid)' }}
        />
        <AlertTriangle
          className="h-3.5 w-3.5 shrink-0"
          style={{ color: 'var(--sem-danger-text)' }}
          strokeWidth={2.2}
          aria-hidden="true"
        />
        <span className="min-w-0 leading-snug">
          <span>
            {t(
              '检测模型未加载：摄像头已接入，但 YOLO 未运行，画面中的物品不会被识别。请放入 best.pt 后重启。',
              'Detector disabled: the camera is live, but YOLO is not running, so objects are not recognized. Place best.pt and restart.'
            )}
          </span>
          {localizedReason && (
            <span className="text-[var(--text-secondary)]">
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
        <div className="flex justify-end">
          <div
            role="status"
            title={fullNotice}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 text-[11px] font-medium text-[var(--text-secondary)]"
            style={{ boxShadow: 'var(--elev-1)' }}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: 'var(--sem-warn-solid)' }}
              aria-hidden="true"
            />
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
        className="squircle-control relative flex min-h-[36px] w-full items-center gap-2.5 overflow-hidden border border-[var(--border-subtle)] bg-[var(--surface-card)] py-2 pl-4 pr-3.5 text-[12px] font-medium text-[var(--text-primary)]"
        style={{ boxShadow: 'var(--elev-1)' }}
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[2.5px]"
          style={{ backgroundColor: 'var(--sem-warn-solid)' }}
        />
        <AlertTriangle
          className="h-3.5 w-3.5 shrink-0"
          style={{ color: 'var(--sem-warn-text)' }}
          strokeWidth={2.2}
          aria-hidden="true"
        />
        <span className="leading-snug text-[var(--text-secondary)]">{fullNotice}</span>
      </div>
    );
  }

  return null;
});

export default DetectorBanner;
