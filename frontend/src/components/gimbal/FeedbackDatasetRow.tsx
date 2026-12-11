import { useEffect, useState } from 'react';
import { Database, Download } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { FEEDBACK_EXPORT_URL, getFeedbackStats } from '../../services/api';

/**
 * The "learn" step of the patrol loop: how many operator-reviewed frames have been
 * saved as training data, and a download for the next training run.
 */
export function FeedbackDatasetRow() {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [stats, setStats] = useState<{ total: number; by_action: Record<string, number> } | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getFeedbackStats()
        .then((s) => alive && setStats(s))
        .catch(() => undefined);
    void load();
    const id = window.setInterval(() => !document.hidden && void load(), 15000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  if (!stats) return null;
  const b = stats.by_action;
  const detail = t(
    `核实 ${b.confirm_correct ?? 0} · 误报 ${b.mark_wrong ?? 0} · 新设施 ${b.new_facility ?? 0} · 照片上报 ${b.photo_report ?? 0}`,
    `confirmed ${b.confirm_correct ?? 0} · wrong ${b.mark_wrong ?? 0} · facility ${b.new_facility ?? 0} · photos ${b.photo_report ?? 0}`
  );

  return (
    <div className="border-t border-[var(--border-subtle)] pt-3">
      <div className="flex items-center gap-2">
        <Database className="h-4 w-4 text-[var(--text-primary)]" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
            {t(`复核数据集：${stats.total} 条`, `Review dataset: ${stats.total} samples`)}
          </div>
          <div className="text-[11px] text-[var(--text-tertiary)]">{detail}</div>
        </div>
        <a
          href={isWriteLocked ? undefined : FEEDBACK_EXPORT_URL}
          onClick={(e) => {
            if (isWriteLocked) {
              e.preventDefault();
              openSignIn();
            }
          }}
          aria-disabled={stats.total === 0}
          className={`inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-primary)] ${
            stats.total === 0 ? 'pointer-events-none opacity-40' : 'hover:bg-[var(--surface-2,rgba(0,0,0,0.05))]'
          }`}
        >
          <Download className="h-3.5 w-3.5" />
          {t('下载', 'Download')}
        </a>
      </div>
      <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">
        {t(
          '在清理卡上点「核实 / 误报 / 新设施」时，当时的画面和修正后的标注会自动存下来，用来训练下一代 A 系统模型。',
          'Each 核实 / 误报 / 新设施 review saves the frame with corrected labels, to train the next System A model.'
        )}
      </div>
    </div>
  );
}
