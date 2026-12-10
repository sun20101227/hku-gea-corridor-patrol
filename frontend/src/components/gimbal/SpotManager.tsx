import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { AlertTriangle, Check, Crosshair, Lock, Plus, Trash2, Undo2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import type { ActionResult, PresetSpot } from '../../types/sentinel';
import { Collapsible, KitGlass } from '../ui';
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

type GlassTone = 'neutral' | 'primary' | 'danger';

const GLASS_TONE: Record<GlassTone, string> = {
  neutral: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
  primary: 'font-semibold text-[var(--text-primary)]',
  danger: 'text-[var(--sem-danger-text)]',
};

/** Pill button in the page's liquid-glass material (same as the gimbal panel's orbs). */
function GlassButton({
  tone = 'neutral',
  active = false,
  className = '',
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: GlassTone; active?: boolean }) {
  return (
    <button
      type="button"
      data-glass="regular"
      data-glass-host=""
      {...rest}
      className={`apple-press relative inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45 ${GLASS_TONE[tone]} ${
        active ? 'ring-1 ring-inset ring-[var(--sem-danger-border)]' : ''
      } ${className}`}
    >
      <KitGlass kind={tone === 'primary' ? 'accent' : 'control'} disabled={rest.disabled} />
      <span className="relative z-10 inline-flex items-center gap-1">{children}</span>
    </button>
  );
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
  // Remove panel: rows are only marked; nothing is deleted until 'Save changes'.
  const [marked, setMarked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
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

  // Drop marks for spots that no longer exist (deleted elsewhere / list refreshed).
  useEffect(() => {
    setMarked((cur) => {
      const next = cur.filter((id) => presets.some((p) => p.id === id));
      return next.length === cur.length ? cur : next;
    });
  }, [presets]);

  // "Add this view as a spot" from the cleanup panel: open the add panel and bring it into view.
  useEffect(() => {
    const onRequest = () => {
      if (isWriteLocked) {
        openSignIn(t('请登录管理员账号以添加点位', 'Sign in as admin to add a spot'));
        return;
      }
      if (!canAdd) return;
      setMarked([]);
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
    setMarked([]);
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

  const remaining = count - marked.length;
  const toggleMark = (id: string) =>
    setMarked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const saveRemovals = async () => {
    if (!onDeleteSpot || busy || marked.length === 0 || remaining < MIN_SPOTS) return;
    setBusy(true);
    try {
      for (const id of marked) {
        await onDeleteSpot(id);
      }
      setMarked([]);
      setPanel('none');
    } finally {
      setBusy(false);
    }
  };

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
            <GlassButton
              tone={panel === 'remove' ? 'danger' : 'neutral'}
              active={panel === 'remove'}
              disabled={busy}
              onClick={() => openPanel('remove')}
              aria-expanded={panel === 'remove'}
            >
              {isWriteLocked ? <Lock className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
              {t('删除点位', 'Remove')}
            </GlassButton>
          )}
          {onAddSpot && (
            <GlassButton
              tone="primary"
              disabled={busy || !canAdd}
              onClick={() => openPanel('add')}
              aria-expanded={panel === 'add'}
              title={canAdd ? undefined : t('已经有 5 个点位，删掉一个才能再加', 'Already 5 spots: remove one first')}
            >
              {isWriteLocked ? <Lock className="h-3 w-3" /> : <Plus className="h-3.5 w-3.5" />}
              {t('添加点位', 'Add spot')}
            </GlassButton>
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
            <GlassButton disabled={busy} onClick={() => setPanel('none')}>
              {t('取消', 'Cancel')}
            </GlassButton>
            <GlassButton type="submit" tone="primary" disabled={busy || !nextId} className="h-8 px-3.5">
              <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
              {t(`保存为点位 ${nextId ?? ''}`, `Save as spot ${nextId ?? ''}`)}
            </GlassButton>
          </div>
        </form>
      </Collapsible>

      {/* Remove: mark rows, then save (or cancel) once */}
      <Collapsible open={panel === 'remove'} innerClassName="pt-2.5">
        <div className="flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]">
          <span className="text-[var(--text-muted)]">
            {canDelete
              ? t(
                  '点"删除"只是先标记，点下面的"保存更改"才会真正删除；随时可以撤销。',
                  'Remove only marks a spot; nothing is deleted until you press Save changes.'
                )
              : t('只剩 1 个点位，至少要保留 1 个，不能再删。', 'Only one spot left; at least one must stay.')}
          </span>
          {presets.map((p) => {
            const isMarked = marked.includes(p.id);
            const lastOne = !isMarked && remaining <= MIN_SPOTS;
            return (
              <div
                key={p.id}
                className={`squircle-control glass-inset flex items-center justify-between gap-2 px-2.5 py-1.5 transition-colors ${
                  isMarked ? 'border-[var(--sem-danger-border)] bg-[var(--sem-danger-tint)]' : ''
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={`min-w-0 truncate ${
                      isMarked ? 'text-[var(--sem-danger-text)] line-through decoration-1' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="num-mono mr-1.5 font-semibold">{p.id}</span>
                    {spotLabel(p.name)}
                  </span>
                  {isMarked && (
                    <span className="shrink-0 rounded-full bg-[var(--sem-danger-solid)] px-1.5 py-px text-[10px] font-semibold text-white">
                      {t('待删除', 'To remove')}
                    </span>
                  )}
                </span>
                <GlassButton
                  tone={isMarked ? 'neutral' : 'danger'}
                  disabled={busy || lastOne}
                  title={lastOne ? t('至少保留 1 个点位', 'At least one spot must stay') : undefined}
                  onClick={() => toggleMark(p.id)}
                >
                  {isMarked ? <Undo2 className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
                  {isMarked ? t('撤销', 'Undo') : t('删除', 'Remove')}
                </GlassButton>
              </div>
            );
          })}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10.5px] text-[var(--text-muted)]">
              {marked.length > 0
                ? t(
                    `将删除 ${marked.join('、')}，它们的待清理项会一起移除；基准图会备份到 refs/deleted。`,
                    `Will remove ${marked.join(', ')} and their open items; baselines are backed up to refs/deleted.`
                  )
                : t('基准图删除后会备份到 refs/deleted，不会直接丢掉。', 'Baselines are backed up to refs/deleted, not discarded.')}
            </span>
            <span className="flex items-center gap-1.5">
              <GlassButton disabled={busy} onClick={() => { setMarked([]); setPanel('none'); }}>
                {t('取消', 'Cancel')}
              </GlassButton>
              <GlassButton
                tone="primary"
                className="h-8 px-3.5"
                disabled={busy || marked.length === 0 || remaining < MIN_SPOTS}
                onClick={() => void saveRemovals()}
              >
                <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                {busy
                  ? t('正在保存…', 'Saving…')
                  : marked.length > 0
                    ? t(`保存更改（删除 ${marked.length} 个）`, `Save changes (remove ${marked.length})`)
                    : t('保存更改', 'Save changes')}
              </GlassButton>
            </span>
          </div>
        </div>
      </Collapsible>
    </div>
  );
}

export const SpotManager = memo(SpotManagerImpl);
export default SpotManager;
