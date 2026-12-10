import { AlertTriangle } from 'lucide-react';
import { useLocale } from '../i18n';
import type { SentinelState } from '../types/sentinel';

/**
 * Honest detector provenance (Gate 3): a red banner when a real camera is running
 * but the YOLO model failed to load, an amber one when nobody is masked as a person.
 */
export function DetectorBanner({ data }: { data: SentinelState }) {
  const { t } = useLocale();
  const det = data.detector;
  if (!det || data.connection === 'standalone_demo') return null;

  if (det.fallback_reason) {
    return (
      <div
        role="alert"
        className="mx-auto mt-3 flex w-full max-w-[1520px] items-start gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-medium text-white"
        style={{ backgroundColor: 'var(--accent-danger)' }}
      >
        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          {t(
            '检测模型未加载：摄像头是真的，但 YOLO 没在运行，画面里的物体不会被识别。请放好 best.pt 后重启。',
            'Detector disabled: the camera is real but YOLO is not running, so objects are not recognised. Put best.pt in place and restart.',
          )}{' '}
          <span className="telemetry-num opacity-80">({det.fallback_reason})</span>
        </span>
      </div>
    );
  }

  if (det.kind === 'ultralytics' && det.people_masking === false) {
    return (
      <div
        role="status"
        className="mx-auto mt-3 flex w-full max-w-[1520px] items-center gap-2 rounded-xl px-4 py-2 text-[12px] font-medium"
        style={{ backgroundColor: 'rgba(255, 159, 10, 0.14)', color: 'var(--accent-warn)' }}
      >
        <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
        {t(
          '行人屏蔽未启用（缺 yolo11n.pt）：静止站立的人可能被当成"认不出"的物体。',
          'Person masking off (yolo11n.pt missing): a person standing still may be reported as an unknown object.',
        )}
      </div>
    );
  }
  return null;
}
