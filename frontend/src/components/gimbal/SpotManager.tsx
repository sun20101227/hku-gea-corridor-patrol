import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Crosshair, Lock, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { ActionResult, PresetSpot } from '../../types/sentinel';
import { Collapsible } from '../ui';
import { OPEN_ADD_SPOT_EVENT } from '../LiveComposition';

/** Matches backend/core/storage.py MIN_PRESETS / MAX_PRESETS / PRESET_IDS. */
export const MIN_SPOTS = 1;
export const MAX_SPOTS = 5;
const SPOT_IDS = ['A', 'B', 'C', 'D', 'E'] as const;

/** Servo steps (0..4095, centre 2048) -> degrees from centre. */
const toDeg = (v: number) => Math.round(((v - 2048) * 360) / 4096);
/** Two aims closer than this (servo steps, about 5°) look like the same place. */
const SAME_PLACE_STEPS = 60;

type Panel = 'none' | 'add' | 'remove';

interface LocationTier {
  coeff: 3 | 2 | 1;
  zh: string;
  en: string;
  hintZh: string;
  hintEn: string;
}

const LOCATION_TIERS: LocationTier[] = [
  { coeff: 3, zh: '出口 / 楼梯口', en: 'Exit / stairwell', hintZh: '堵住最危险，评分 ×3', hintEn: 'Worst if blocked, score ×3' },
  { coeff: 2, zh: '一般走廊', en: 'Corridor', hintZh: '评分 ×2', hintEn: 'Score ×2' },
  { coeff: 1, zh: '走廊尽头', en: 'Dead end', hintZh: '评分 ×1', hintEn: 'Score ×1' },
];

interface SpotManagerProps {
  presets: PresetSpot[];
  gimbalYaw?: number;
  gimbalPitch?: number;
  onAddSpot?: (name: string, locationCoeff: number) => Promise<ActionResult | void> | void;
  onDeleteSpot?: (id: string) => Promise<ActionResult | void> | void;
}

/**
 * Add / remove patrol spots (1..5). A new spot is saved at the gimbal's current
 * aim, so the add panel walks the operator through: aim -> name -> type -> save.
 */
function SpotManagerImpl({ presets, gimbalYaw, gimbalPitch, onAddSpot, onDeleteSpot }: SpotManagerProps) {
  const { t, spotLabel } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [panel, setPanel] = useState<Panel>('none');
  const [name, setName] = useState('');
  const [coeff, setCoeff] = useState<3 | 2 | 1>(2);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const count = presets.length;
  const canAdd = count < MAX_SPOTS;
  const canDelete = count > MIN_SPOTS;
  const nextId = useMemo(() => SPOT_IDS.find((id) => !presets.some((p) => p.id === id)) ?? null, [presets]);
  const hasPose = typeof gimbalYaw === 'number' && typeof gimbalPitch === 'number';

  // An existing spot at (almost) the same aim: adding here would duplicate it.
  const samePlaceSpot = useMemo(() => {
    if (!hasPose) return null;
    return (
      presets.find(
        (p) =>
          Math.abs(p.yaw - (gimbalYaw as number)) < SAME_PLACE_STEPS &&
          Math.abs(p.pitch - (gimbalPitch as number)) < SAME_PLACE_STEPS * 3
      ) ?? null
    );
  }, [gimbalPitch, gimbalYaw, hasPose, presets]);

  // Auto-cancel a pending delete confirmation after 6 s or when the list changes
  useEffect(() => {
    if (!confirmDeleteId) return;
    if (!presets.some((p) => p.id === confirmDeleteId) || !canDelete || isWriteLocked) {
      setConfirmDeleteId(null);
      return;
    }
    confirmBtnRef.current?.focus();
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 6000);
    return () => window.clearTimeout(timer);
  }, [canDelete, confirmDeleteId, isWriteLocked, presets]);

  // "Add this view as a spot" from the cleanup panel: open the add panel and bring it into view.
  useEffect(() => {
    const onRequest = () => {
      if (isWriteLocked) {
        openSignIn(t('请登录管理员账号以添加点位', 'Sign in as admin to add a spot'));
        return;
      }
      if (!canAdd) return;
      setConfirmDeleteId(null);
      setPanel('add');
      window.setTimeout(() => rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
    };
    window.addEventListener(OPEN_ADD_SPOT_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_ADD_SPOT_EVENT, onRequest);
  }, [canAdd, isWriteLocked, openSignIn, t]);

  if (!onAddSpot && !onDeleteSpot) return null;

  const openPanel = (next: Panel) => {
    if (isWriteLocked) {
      openSignIn(t('请登录管理员账号以增删点位', 'Sign in as admin to add or remove spots'));
      return;
    }
    setConfirmDeleteId(null);
    setPanel((cur) => (cur === next ? 'none' : next));
  };

  const submit = async () => {
    if (!onAddSpot || busy || !canAdd) return;
    setBusy(true);
    try {
      await onAddSpot(name.trim(), coeff);
      setPanel('none');
      setName('');
      setCoeff(2);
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

  const btn =
    'apple-press inline-flex h-7 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45';
  const stepBadge =
    'num-mono mt-px inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--action-primary-bg)] text-[10px] font-semibold text-[var(--action-primary-fg)]';

  return (
    <div ref={rootRef} className="squircle-card flex flex-col border border-[var(--border-subtle)] bg-[var(--surface-card)]/65 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[var(--text-secondary)]">
          {t('巡查点位 ', 'Patrol spots ')}
          <span className="num-mono font-semibold text-[var(--text-primary)]">
            {count}/{MAX_SPOTS}
          </span>
          <span className="text-[var(--text-muted)]">{t('（可设 1～5 个）', ' (1–5 allowed)')}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {onDeleteSpot && (
            <button
              type="button"
              disabled={busy}
              onClick={() => openPanel('remove')}
              aria-expanded={panel === 'remove'}
              className={`${btn} ${
                panel === 'remove'
                  ? 'border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)] text-[var(--sem-danger-text)]'
                  : 'border-[var(--border-subtle)] bg-[var(--surface-card)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isWriteLocked ? <Lock className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
              {t('删除点位', 'Remove')}
            </button>
          )}
          {onAddSpot && (
            <button
              type="button"
              disabled={busy || !canAdd}
              onClick={() => openPanel('add')}
              aria-expanded={panel === 'add'}
              title={canAdd ? undefined : t('已经有 5 个点位，删掉一个才能再加', 'Already 5 spots: remove one first')}
              className={`${btn} border-transparent bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)]`}
            >
              {isWriteLocked ? <Lock className="h-3 w-3" /> : <Plus className="h-3.5 w-3.5" />}
              {t('添加点位', 'Add spot')}
            </button>
          )}
        </div>
      </div>

      {/* Add: aim -> name -> type -> save */}
      <Collapsible open={panel === 'add' && canAdd} innerClassName="pt-2.5">
        <form
          className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex items-start gap-2">
            <span className={stepBadge}>1</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-medium text-[var(--text-primary)]">
                {t('先把镜头对准新点位', 'Aim the camera at the new spot')}
              </span>
              <span className="text-[var(--text-muted)]">
                {t(
                  '用云台方向键转动，看着实时画面对准要巡查的那片地方。保存时记下的就是此刻的朝向。',
                  'Turn the gimbal with its arrow keys while watching the live view. The aim at the moment you save is what gets stored.'
                )}
              </span>
              {hasPose && (
                <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                  <Crosshair className="h-3 w-3" />
                  {t('当前朝向：', 'Current aim: ')}
                  <span className="num-mono">
                    {t(
                      `水平 ${toDeg(gimbalYaw as number)}°，俯仰 ${toDeg(gimbalPitch as number)}°`,
                      `pan ${toDeg(gimbalYaw as number)}°, tilt ${toDeg(gimbalPitch as number)}°`
                    )}
                  </span>
                </span>
              )}
              {samePlaceSpot && (
                <span className="inline-flex items-start gap-1 text-[var(--sem-danger-text)]">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  {t(
                    `现在和点位 ${samePlaceSpot.id}（${spotLabel(samePlaceSpot.name)}）几乎对着同一个地方，先转到别处再保存。`,
                    `Almost the same aim as spot ${samePlaceSpot.id} (${spotLabel(samePlaceSpot.name)}): turn elsewhere before saving.`
                  )}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-start gap-2">
            <span className={stepBadge}>2</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor="spot-manager-name" className="font-medium text-[var(--text-primary)]">
                {t('起个名字（可不填）', 'Name it (optional)')}
              </label>
              <input
                id="spot-manager-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                placeholder={t(
                  `例如：电梯厅（不填就叫"点位 ${nextId ?? ''}"）`,
                  `e.g. Lift lobby (empty = "Spot ${nextId ?? ''}")`
                )}
                className="squircle-control h-8 w-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-dim)] focus:border-[var(--sem-brand-solid)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-start gap-2">
            <span className={stepBadge}>3</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-medium text-[var(--text-primary)]">{t('这是什么位置？', 'What kind of place is it?')}</span>
              <div role="radiogroup" aria-label={t('位置类型', 'Location type')} className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {LOCATION_TIERS.map((tier) => {
                  const on = coeff === tier.coeff;
                  return (
                    <button
                      key={tier.coeff}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setCoeff(tier.coeff)}
                      className={`squircle-control flex cursor-pointer flex-col items-start border px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] ${
                        on
                          ? 'border-[var(--sem-brand-solid)] bg-[var(--surface-card)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--sem-brand-solid)]'
                          : 'border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="text-[12px] font-medium">{t(tier.zh, tier.en)}</span>
                      <span className="text-[10.5px] text-[var(--text-muted)]">{t(tier.hintZh, tier.hintEn)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => setPanel('none')}
              className={`${btn} border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]`}
            >
              {t('取消', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={busy || !nextId}
              className={`${btn} h-8 border-transparent bg-[var(--action-primary-bg)] px-3 font-semibold text-[var(--action-primary-fg)]`}
            >
              <Plus className="h-3.5 w-3.5" />
              {t(`保存为点位 ${nextId ?? ''}`, `Save as spot ${nextId ?? ''}`)}
            </button>
          </div>
        </form>
      </Collapsible>

      {/* Remove: one row per spot, inline confirmation */}
      <Collapsible open={panel === 'remove'} innerClassName="pt-2.5">
        <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]">
          {!canDelete && (
            <span className="text-[var(--text-muted)]">
              {t('只剩 1 个点位，至少要保留 1 个，不能再删。', 'Only one spot left; at least one must stay.')}
            </span>
          )}
          {presets.map((p) => {
            const pending = confirmDeleteId === p.id;
            return (
              <div
                key={p.id}
                className={`squircle-control flex flex-wrap items-center justify-between gap-2 border px-2.5 py-1.5 ${
                  pending
                    ? 'border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-card)]'
                }`}
              >
                <span className="min-w-0 truncate text-[var(--text-primary)]">
                  <span className="num-mono mr-1.5 font-semibold">{p.id}</span>
                  {spotLabel(p.name)}
                </span>
                {pending ? (
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[var(--sem-danger-text)]">
                      {t('它的待清理项会一起移除，确定？', 'Its open items will be cleared. Sure?')}
                    </span>
                    <button
                      ref={confirmBtnRef}
                      type="button"
                      disabled={busy}
                      onClick={() => void executeDelete(p)}
                      className={`${btn} border-transparent font-semibold text-white`}
                      style={{ backgroundColor: 'var(--sem-danger-solid)' }}
                    >
                      <Trash2 className="h-3 w-3" />
                      {t('确认删除', 'Remove')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(null)}
                      aria-label={t('取消', 'Cancel')}
                      className={`${btn} border-[var(--border-subtle)] bg-[var(--surface-card)] px-1.5 text-[var(--text-secondary)]`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !canDelete}
                    onClick={() => setConfirmDeleteId(p.id)}
                    className={`${btn} border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--sem-danger-border)] hover:text-[var(--sem-danger-text)]`}
                  >
                    <Trash2 className="h-3 w-3" />
                    {t('删除', 'Remove')}
                  </button>
                )}
              </div>
            );
          })}
          <span className="text-[10.5px] text-[var(--text-muted)]">
            {t('删除后，这个点位的基准图会备份到 refs/deleted，不会直接丢掉。', 'Its baseline photo is backed up to refs/deleted, not discarded.')}
          </span>
        </div>
      </Collapsible>
    </div>
  );
}

export const SpotManager = memo(SpotManagerImpl);
export default SpotManager;
