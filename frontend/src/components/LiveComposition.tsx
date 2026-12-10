import { memo, useMemo } from 'react';
import { Flame, MapPinPlus, ShieldCheck } from 'lucide-react';
import { useLocale } from '../i18n';
import type { DetectionBox } from '../types/sentinel';

/** Event SpotManager listens for: open the add-spot panel and scroll to it. */
export const OPEN_ADD_SPOT_EVENT = 'sentinel:open-add-spot';

export function requestAddSpot(): void {
  window.dispatchEvent(new CustomEvent(OPEN_ADD_SPOT_EVENT));
}

type Cat = 'flammable' | 'non_flammable';

/** Share of the frame covered by the union of boxes (normalised 0..1 bbox), in %. */
function unionPct(boxes: DetectionBox['bbox'][], grid = 80): number {
  if (boxes.length === 0) return 0;
  const cells = new Uint8Array(grid * grid);
  for (const [x1, y1, x2, y2] of boxes) {
    const cx1 = Math.max(0, Math.floor(x1 * grid));
    const cy1 = Math.max(0, Math.floor(y1 * grid));
    const cx2 = Math.min(grid, Math.ceil(x2 * grid));
    const cy2 = Math.min(grid, Math.ceil(y2 * grid));
    for (let y = cy1; y < cy2; y++) for (let x = cx1; x < cx2; x++) cells[y * grid + x] = 1;
  }
  let n = 0;
  for (let i = 0; i < cells.length; i++) n += cells[i];
  return (n / cells.length) * 100;
}

const areaPct = ([x1, y1, x2, y2]: DetectionBox['bbox']) => Math.max(0, x2 - x1) * Math.max(0, y2 - y1) * 100;

interface LiveCompositionProps {
  detections: DetectionBox[];
}

/** What the live detector sees right now, split into flammable / non-flammable. */
function LiveCompositionImpl({ detections }: LiveCompositionProps) {
  const { t } = useLocale();

  const { items, stats } = useMemo(() => {
    const objs = detections.filter((d): d is DetectionBox & { category: Cat } =>
      d.category === 'flammable' || d.category === 'non_flammable'
    );
    const sorted = [...objs].sort((a, b) => areaPct(b.bbox) - areaPct(a.bbox));
    const by = (c: Cat) => objs.filter((d) => d.category === c);
    return {
      items: sorted.slice(0, 6),
      stats: {
        flammable: { n: by('flammable').length, pct: unionPct(by('flammable').map((d) => d.bbox)) },
        non_flammable: { n: by('non_flammable').length, pct: unionPct(by('non_flammable').map((d) => d.bbox)) },
        total: objs.length,
        more: Math.max(0, sorted.length - 6),
      },
    };
  }, [detections]);

  const tile = (cat: Cat) => {
    const flam = cat === 'flammable';
    const s = stats[cat];
    return (
      <div
        className="squircle-control flex flex-1 flex-col border px-3 py-2"
        style={{
          borderColor: flam ? 'var(--sem-danger-border)' : 'var(--border-subtle)',
          backgroundColor: flam && s.n > 0 ? 'var(--sem-danger-tint)' : 'var(--surface-card)',
        }}
      >
        <span className="text-[11.5px] font-medium" style={{ color: flam ? 'var(--sem-danger-text)' : 'var(--text-secondary)' }}>
          {flam ? t('易燃物', 'Flammable') : t('不易燃物', 'Non-flammable')}
        </span>
        <span className="num-mono text-[20px] font-semibold leading-tight text-[var(--text-primary)]">
          {s.n}
          <span className="ml-0.5 text-[12px] font-medium text-[var(--text-muted)]">{t('件', '')}</span>
        </span>
        <span className="num-mono text-[11px] text-[var(--text-muted)]">
          {t(`占画面 ${s.pct.toFixed(1)}%`, `${s.pct.toFixed(1)}% of frame`)}
        </span>
      </div>
    );
  };

  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
        {t('当前画面识别到的物品', 'What the camera sees now')}
      </span>
      <div className="flex gap-2">
        {tile('flammable')}
        {tile('non_flammable')}
      </div>
      {stats.total === 0 ? (
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
          <ShieldCheck className="h-3.5 w-3.5" />
          {t('画面里暂时没有识别到杂物。', 'No items detected in view right now.')}
        </span>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-card)]">
          {items.map((d, i) => {
            const flam = d.category === 'flammable';
            return (
              <li key={i} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5" style={{ color: flam ? 'var(--sem-danger-text)' : 'var(--text-secondary)' }}>
                  {flam && <Flame className="h-3 w-3" />}
                  {flam ? t('易燃物', 'Flammable') : t('不易燃物', 'Non-flammable')}
                  {d.item && (
                    <span className="text-[var(--text-secondary)]">· {t(d.item_zh || d.item, d.item)}</span>
                  )}
                </span>
                <span className="num-mono text-[var(--text-muted)]">
                  {t(`占 ${areaPct(d.bbox).toFixed(1)}% · 置信 ${Math.round(d.confidence * 100)}%`, `${areaPct(d.bbox).toFixed(1)}% · conf ${Math.round(d.confidence * 100)}%`)}
                </span>
              </li>
            );
          })}
          {stats.more > 0 && (
            <li className="px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
              {t(`还有 ${stats.more} 件较小的物品`, `${stats.more} smaller items not listed`)}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export const LiveComposition = memo(LiveCompositionImpl);

/** "This view isn't a patrol spot yet": explains why nothing is scored and how to add it. */
export function AddSpotGuide() {
  const { t } = useLocale();
  return (
    <div className="squircle-control flex w-full flex-col gap-2 border border-[var(--sem-brand-solid)]/40 bg-[var(--surface-card)] px-3 py-2.5 text-left text-[11.5px]">
      <span className="font-semibold text-[var(--text-primary)]">{t('想把这里加入巡查？', 'Want to patrol this place?')}</span>
      <ol className="flex flex-col gap-0.5 text-[var(--text-secondary)]">
        <li>{t('1. 保持镜头对准这片地方（可用云台方向键微调）', '1. Keep the camera aimed here (fine-tune with the gimbal arrows)')}</li>
        <li>{t('2. 点下面的按钮，起个名字、选位置类型', '2. Press the button below, name it and pick the place type')}</li>
        <li>{t('3. 保存后，这里的物品就会计分、进入清理表', '3. Once saved, items here are scored and enter the cleanup list')}</li>
      </ol>
      <button
        type="button"
        onClick={requestAddSpot}
        className="apple-press inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 self-start rounded-full bg-[var(--action-primary-bg)] px-3.5 text-[12px] font-semibold text-[var(--action-primary-fg)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
      >
        <MapPinPlus className="h-3.5 w-3.5" />
        {t('把当前画面添加为点位', 'Add this view as a spot')}
      </button>
    </div>
  );
}
