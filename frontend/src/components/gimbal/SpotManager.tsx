import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Lock, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { ActionResult, PresetSpot } from '../../types/sentinel';
import { Collapsible, SegmentedControl, type SegmentedOption } from '../ui';

/** Matches backend/core/storage.py MIN_PRESETS / MAX_PRESETS. */
export const MIN_SPOTS = 1;
export const MAX_SPOTS = 5;

type LocationTierKey = '3' | '2' | '1';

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
  const [coeffKey, setCoeffKey] = useState<LocationTierKey>('2');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  const count = presets.length;
  const canAdd = count < MAX_SPOTS;
  const canDelete = count > MIN_SPOTS;

  const pendingDeleteSpot = useMemo(
    () => (confirmDeleteId ? presets.find((p) => p.id === confirmDeleteId) ?? null : null),
    [confirmDeleteId, presets]
  );

  // Auto-cancel pending inline delete confirmation after 4.5s or when list changes
  useEffect(() => {
    if (!confirmDeleteId) return;
    if (!pendingDeleteSpot || !canDelete || isWriteLocked) {
      setConfirmDeleteId(null);
      return;
    }
    confirmBtnRef.current?.focus();
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4500);
    return () => window.clearTimeout(timer);
  }, [canDelete, confirmDeleteId, isWriteLocked, pendingDeleteSpot]);

  const locationOptions = useMemo<ReadonlyArray<SegmentedOption<LocationTierKey>>>(
    () => [
      { value: '3', label: t('出口/楼梯口 ×3', 'Exit ×3') },
      { value: '2', label: t('一般走廊 ×2', 'Corridor ×2') },
      { value: '1', label: t('走廊尽头 ×1', 'End ×1') },
    ],
    [t]
  );

  if (!onAddSpot && !onDeleteSpot) return null;

  const requireLogin = () => {
    openSignIn(t('请登录管理员账号以增删点位', 'Sign in as admin to add or remove spots'));
  };

  const submit = async () => {
    if (!onAddSpot || busy) return;
    setBusy(true);
    try {
      await onAddSpot(name.trim(), Number(coeffKey));
      setFormOpen(false);
      setName('');
    } finally {
      setBusy(false);
    }
  };

  const executeDelete = async (spot: PresetSpot) => {
    if (!onDeleteSpot || busy) return;
    setBusy(true);
    setConfirmDeleteId(null);
    try {
      await onDeleteSpot(spot.id);
    } finally {
      setBusy(false);
    }
  };

  const chip =
    'apple-press inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div className="squircle-card flex flex-col border border-[var(--border-subtle)] bg-[var(--surface-card)]/65 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--text-secondary)]">
          {t('点位管理 · ', 'Spots · ')}
          <span className="num-mono font-semibold text-[var(--text-primary)]">
            {count}/{MAX_SPOTS}
          </span>
          <span className="text-[var(--text-muted)]">
            {t(`（至少 ${MIN_SPOTS} 个）`, ` (min ${MIN_SPOTS})`)}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((p) => {
            const isPending = confirmDeleteId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                disabled={!canDelete || busy}
                onClick={() => {
                  if (isWriteLocked) {
                    requireLogin();
                    return;
                  }
                  setFormOpen(false);
                  setConfirmDeleteId((prev) => (prev === p.id ? null : p.id));
                }}
                aria-pressed={isPending}
                className={`${chip} cursor-pointer ${
                  isPending
                    ? 'border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] text-[var(--sem-danger-text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/70 text-[var(--text-secondary)] hover:border-[var(--sem-danger-border)] hover:text-[var(--sem-danger-text)]'
                }`}
                title={
                  canDelete
                    ? t(`删除点位 ${p.id}`, `Remove spot ${p.id}`)
                    : t('至少保留 1 个点位', 'At least one spot must stay')
                }
              >
                <Trash2 className="h-3 w-3" />
                <span className="num-mono">{p.id}</span>
              </button>
            );
          })}
          <button
            type="button"
            disabled={!canAdd || busy}
            onClick={() => {
              if (isWriteLocked) {
                requireLogin();
                return;
              }
              setConfirmDeleteId(null);
              setFormOpen((v) => !v);
            }}
            aria-expanded={formOpen}
            className={`${chip} cursor-pointer border-transparent bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]`}
            title={
              canAdd
                ? t('在当前云台位置添加点位', 'Add a spot at the current gimbal pose')
                : t('最多 5 个点位', 'At most 5 spots')
            }
          >
            {isWriteLocked ? <Lock className="h-3 w-3" /> : <Plus className="h-3.5 w-3.5" />}
            {t('添加点位', 'Add spot')}
          </button>
        </div>
      </div>

      {/* Inline Two-Step Delete Confirmation (zero jarring native browser confirm()) */}
      <Collapsible open={Boolean(pendingDeleteSpot)} innerClassName="pt-2.5">
        {pendingDeleteSpot && (
          <div
            role="alert"
            className="squircle-control flex flex-wrap items-center justify-between gap-2 border border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] px-3 py-2 text-[11.5px]"
          >
            <div className="flex min-w-0 items-center gap-2 text-[var(--sem-danger-text)]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2.1} />
              <span className="leading-snug">
                {t(
                  `删除点位 ${pendingDeleteSpot.id}（${spotLabel(pendingDeleteSpot.name)}）？待清理项将移除，基准图会备份至 deleted 目录。`,
                  `Remove spot ${pendingDeleteSpot.id} (${spotLabel(pendingDeleteSpot.name)})? Open items will clear and its baseline backs up to deleted/.`
                )}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                ref={confirmBtnRef}
                type="button"
                disabled={busy}
                onClick={() => void executeDelete(pendingDeleteSpot)}
                className="apple-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:opacity-55"
                style={{ backgroundColor: 'var(--sem-danger-solid)' }}
              >
                <Trash2 className="h-3 w-3" />
                <span>{t('确认删除', 'Remove')}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDeleteId(null)}
                className="apple-press inline-flex h-7 cursor-pointer items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
              >
                {t('取消', 'Cancel')}
              </button>
            </div>
          </div>
        )}
      </Collapsible>

      {/* Smoothly Collapsible Add Spot Form */}
      <Collapsible open={formOpen && canAdd} innerClassName="pt-2.5">
        <form
          className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5"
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
            className="squircle-control h-8 min-w-[10rem] flex-1 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-dim)] focus:border-[var(--sem-brand-solid)] focus:outline-none"
          />
          <SegmentedControl<LocationTierKey>
            value={coeffKey}
            options={locationOptions}
            onChange={setCoeffKey}
            ariaLabel={t('位置类型', 'Location type')}
            size="sm"
          />
          <button
            type="submit"
            disabled={busy}
            className={`${chip} h-8 cursor-pointer border-transparent bg-[var(--action-primary-bg)] px-3 text-[var(--action-primary-fg)]`}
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
      </Collapsible>
    </div>
  );
}

export const SpotManager = memo(SpotManagerImpl);
export default SpotManager;
