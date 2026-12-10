import { memo, useState } from 'react';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { ActionResult, PresetSpot } from '../../types/sentinel';

/** Matches backend/core/storage.py MIN_PRESETS / MAX_PRESETS. */
export const MIN_SPOTS = 1;
export const MAX_SPOTS = 5;

const LOCATION_OPTIONS: ReadonlyArray<{ coeff: number; zh: string; en: string }> = [
  { coeff: 3.0, zh: '出口 / 楼梯口 ×3.0', en: 'Exit / stairwell ×3.0' },
  { coeff: 2.0, zh: '一般走廊 ×2.0', en: 'Corridor ×2.0' },
  { coeff: 1.0, zh: '走廊尽头 ×1.0', en: 'Corridor end ×1.0' },
];

interface SpotManagerProps {
  presets: PresetSpot[];
  onAddSpot?: (name: string, locationCoeff: number) => Promise<ActionResult | void> | void;
  onDeleteSpot?: (id: string) => Promise<ActionResult | void> | void;
}

/**
 * Add / remove patrol spots (1..5). A new spot is saved at the gimbal's current
 * pose, so the operator aims the camera first, then adds it here.
 */
function SpotManagerImpl({ presets, onAddSpot, onDeleteSpot }: SpotManagerProps) {
  const { t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [coeff, setCoeff] = useState(2.0);
  const [busy, setBusy] = useState(false);

  if (!onAddSpot && !onDeleteSpot) return null;
  const count = presets.length;
  const canAdd = count < MAX_SPOTS;
  const canDelete = count > MIN_SPOTS;

  const requireLogin = () => {
    openSignIn(t('请登录管理员账号以增删点位', 'Sign in as admin to add or remove spots'));
  };

  const submit = async () => {
    if (!onAddSpot || busy) return;
    setBusy(true);
    try {
      await onAddSpot(name.trim(), coeff);
      setFormOpen(false);
      setName('');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (spot: PresetSpot) => {
    if (!onDeleteSpot || busy) return;
    const label = `${spot.id} · ${spotLabel(spot.name)}`;
    const ok = window.confirm(
      t(
        `删除点位 ${label}？\n它的待清理项会一并移除，基准图会移到 refs/deleted 备份；历史记录保留。`,
        `Remove spot ${label}?\nIts open cleanup items are removed and its reference photo is moved to refs/deleted; history is kept.`
      )
    );
    if (!ok) return;
    setBusy(true);
    try {
      await onDeleteSpot(spot.id);
    } finally {
      setBusy(false);
    }
  };

  const chip =
    'apple-press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--text-secondary)]">
          {t(`点位管理 · ${count}/${MAX_SPOTS}（至少 ${MIN_SPOTS} 个）`, `Spots · ${count}/${MAX_SPOTS} (min ${MIN_SPOTS})`)}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={!canDelete || busy}
              onClick={() => (isWriteLocked ? requireLogin() : void remove(p))}
              className={`${chip} cursor-pointer border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--sem-danger-border)] hover:text-[var(--sem-danger-text)]`}
              title={
                canDelete
                  ? t(`删除点位 ${p.id}`, `Remove spot ${p.id}`)
                  : t('至少保留 1 个点位', 'At least one spot must stay')
              }
            >
              <Trash2 className="h-3 w-3" />
              {p.id}
            </button>
          ))}
          <button
            type="button"
            disabled={!canAdd || busy}
            onClick={() => (isWriteLocked ? requireLogin() : setFormOpen((v) => !v))}
            aria-expanded={formOpen}
            className={`${chip} cursor-pointer border-transparent bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]`}
            title={canAdd ? t('在当前云台位置添加点位', 'Add a spot at the current gimbal pose') : t('最多 5 个点位', 'At most 5 spots')}
          >
            {isWriteLocked ? <Lock className="h-3 w-3" /> : <Plus className="h-3.5 w-3.5" />}
            {t('添加点位', 'Add spot')}
          </button>
        </div>
      </div>

      {formOpen && canAdd && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            placeholder={t('点位名称，如：电梯厅', 'Spot name, e.g. Lift lobby')}
            aria-label={t('点位名称', 'Spot name')}
            className="h-8 min-w-[10rem] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[12.5px] text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
          />
          <select
            value={coeff}
            onChange={(e) => setCoeff(Number(e.target.value))}
            aria-label={t('位置类型', 'Location type')}
            className="h-8 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 text-[12.5px] text-[var(--text-primary)]"
          >
            {LOCATION_OPTIONS.map((o) => (
              <option key={o.coeff} value={o.coeff}>
                {t(o.zh, o.en)}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busy}
            className={`${chip} cursor-pointer border-transparent bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]`}
          >
            {t('确认添加', 'Add')}
          </button>
          <span className="w-full text-[11px] text-[var(--text-muted)]">
            {t(
              '会用云台当前朝向作为这个点位的位置：先把镜头对准要巡查的地方，再点确认。',
              "The gimbal's current aim becomes this spot's pose: point the camera first, then confirm."
            )}
          </span>
        </form>
      )}
    </div>
  );
}

export const SpotManager = memo(SpotManagerImpl);
export default SpotManager;
