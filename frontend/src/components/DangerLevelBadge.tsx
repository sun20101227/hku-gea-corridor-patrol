import { memo } from 'react';
import { useLocale } from '../i18n';
import type { DangerLevel } from '../types/sentinel';

/** Semantic colour per danger level (0 clear .. 4 critical). */
const LEVEL_TONE: Record<DangerLevel['level'], string> = {
  0: 'clear',
  1: 'info',
  2: 'warn',
  3: 'danger',
  4: 'danger',
};

const LEVEL_TEXT: Record<DangerLevel['level'], Pick<DangerLevel, 'key' | 'grade' | 'zh' | 'en' | 'action_zh' | 'action_en'>> = {
  0: { key: 'clear', grade: '-', zh: '安全', en: 'Clear', action_zh: '无需处理', action_en: 'No action' },
  1: { key: 'low', grade: 'IV', zh: 'Ⅳ 低', en: 'IV Low', action_zh: '留意观察', action_en: 'Keep an eye on it' },
  2: { key: 'medium', grade: 'III', zh: 'Ⅲ 一般', en: 'III Moderate', action_zh: '本周内清理', action_en: 'Clear this week' },
  3: { key: 'high', grade: 'II', zh: 'Ⅱ 较大', en: 'II High', action_zh: '当天清理', action_en: 'Clear today' },
  4: { key: 'critical', grade: 'I', zh: 'Ⅰ 重大', en: 'I Critical', action_zh: '立即清理', action_en: 'Clear immediately' },
};

/** Danger level of one spot, from the building summary's per-spot map. */
export function spotDanger(summary: DangerLevel | null | undefined, spotId: string): DangerLevel | null {
  if (!summary?.spots) return null;
  const raw = summary.spots[spotId] ?? 0;
  const level = (Math.max(0, Math.min(4, Math.round(raw))) as DangerLevel['level']);
  return { level, ...LEVEL_TEXT[level], reason_zh: '', reason_en: '' };
}

interface DangerLevelBadgeProps {
  danger: DangerLevel | null | undefined;
  /** "banner": full width with reason + action; "pill": compact chip. */
  variant?: 'banner' | 'pill';
  className?: string;
}

/**
 * 危险等级 — one rule set for the building, each spot and uploaded photos
 * (see backend/vision/danger_level.py).
 */
function DangerLevelBadgeImpl({ danger, variant = 'pill', className = '' }: DangerLevelBadgeProps) {
  const { t } = useLocale();
  if (!danger) return null;
  const tone = LEVEL_TONE[danger.level];
  const name = t(danger.zh, danger.en);
  const action = t(danger.action_zh, danger.action_en);
  const style = {
    color: `var(--sem-${tone}-text)`,
    backgroundColor: `var(--sem-${tone}-tint)`,
    borderColor: `var(--sem-${tone}-border)`,
  } as const;

  if (variant === 'pill') {
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold ${className}`}
        style={style}
        title={[`${t('危险等级', 'Danger level')}: ${name}`, action, t(danger.reason_zh, danger.reason_en)].filter(Boolean).join(' · ')}
      >
        {t('危险等级', 'Danger')} {name}
      </span>
    );
  }

  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border px-3 py-2 ${className}`}
      style={style}
      role="status"
      aria-live="polite"
    >
      <div className="min-w-0">
        <div className="text-[11px] font-medium opacity-80">{t('全楼危险等级', 'Building danger level')}</div>
        <div className="truncate text-[15px] font-semibold tracking-[-0.01em]">
          {name}
          {danger.level > 0 && (
            <span className="ml-2 text-[12px] font-medium opacity-90">{t(danger.reason_zh, danger.reason_en)}</span>
          )}
        </div>
      </div>
      <span className="shrink-0 whitespace-nowrap text-[12px] font-semibold">{action}</span>
    </div>
  );
}

export const DangerLevelBadge = memo(DangerLevelBadgeImpl);
export default DangerLevelBadge;
