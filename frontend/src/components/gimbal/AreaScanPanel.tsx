import { useCallback, useEffect, useState } from 'react';
import { Cpu, Radar, Square } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import {
  getModels,
  postSelectModel,
  postStartScan,
  postStopScan,
  type LiveModelInfo,
} from '../../services/api';
import type { AreaScanStatus } from '../../types/sentinel';

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** One cell per scanned direction: darker red = more flammable material there. */
function ScanStrip({ scan }: { scan: AreaScanStatus }) {
  const { t } = useLocale();
  if (scan.stops.length === 0) return null;
  // Collapse the pitch rows: keep the worst stop of each yaw direction.
  const byYaw = new Map<number, AreaScanStatus['stops'][number]>();
  for (const s of scan.stops) {
    const prev = byYaw.get(s.yaw);
    if (!prev || s.score > prev.score) byYaw.set(s.yaw, s);
  }
  const cols = [...byYaw.values()].sort((a, b) => a.yaw - b.yaw);
  const addedYaw = new Set(scan.added.map((a) => Math.round(a.yaw_deg)));
  return (
    <div className="mt-2">
      <div className="flex gap-[3px]">
        {cols.map((c) => {
          const heat = Math.min(1, c.flammable_pct / 30);
          const isAdded = addedYaw.has(Math.round(c.yaw_deg));
          return (
            <div
              key={c.yaw}
              className={`h-6 flex-1 rounded-[3px] ${isAdded ? 'ring-2 ring-[#FF9500]' : ''}`}
              style={{ background: heat > 0 ? `rgba(255,59,48,${0.15 + heat * 0.85})` : 'var(--surface-2, #E5E5EA)' }}
              title={`${c.yaw_deg > 0 ? '+' : ''}${c.yaw_deg}° · ${t('易燃', 'flammable')} ${c.flammable} (${c.flammable_pct}%) · ${t('不易燃', 'non-flammable')} ${c.non_flammable} · ${t('分', 'score')} ${c.score}`}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[var(--text-tertiary)]">
        <span>{cols[0]?.yaw_deg}°</span>
        <span>{t('越红 = 易燃物越多；橙框 = 已加为点位', 'Redder = more flammables; orange ring = added as a spot')}</span>
        <span>{cols[cols.length - 1]?.yaw_deg}°</span>
      </div>
    </div>
  );
}

export function AreaScanPanel({ scan, spotCount }: { scan?: AreaScanStatus; spotCount: number }) {
  const { t, locale } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<LiveModelInfo[]>([]);
  const [active, setActive] = useState('');
  const [npuUrl, setNpuUrl] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [stopClicked, setStopClicked] = useState(false);

  const refreshModels = useCallback(async () => {
    try {
      const res = await getModels();
      setModels(res.models);
      setActive(res.active);
      setNpuUrl(res.npu_url);
    } catch {
      /* simulator / offline: keep the old list */
    }
  }, []);

  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);

  const running = Boolean(scan?.running);
  const stopping = running && (stopClicked || Boolean(scan?.stopping));
  useEffect(() => {
    if (!running) setStopClicked(false);
  }, [running]);

  const startScan = async () => {
    if (isWriteLocked) return openSignIn();
    setError(null);
    try {
      await postStartScan(30);
    } catch (err) {
      setError(errText(err));
    }
  };

  const stopScan = async () => {
    if (isWriteLocked) return openSignIn();
    setStopClicked(true);
    try {
      await postStopScan();
    } catch (err) {
      setError(errText(err));
      setStopClicked(false);
    }
  };

  const chooseModel = async (file: string) => {
    if (isWriteLocked) return openSignIn();
    if (!file || file === active) return;
    setError(null);
    setSwitching(file);
    try {
      const res = await postSelectModel(file);
      setActive(res.active);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSwitching(null);
    }
  };

  const freeSlots = Math.max(0, 5 - spotCount);
  const finishedNote = (() => {
    if (!scan || running || !scan.finished_at) return null;
    if (scan.message === 'stopped') return t('扫描已手动停止，未新增点位。', 'Scan stopped; no spots added.');
    if (scan.message?.startsWith('error')) return t(`扫描出错：${scan.message}`, `Scan failed: ${scan.message}`);
    if (scan.added.length > 0)
      return t(
        `扫描完成，新增 ${scan.added.length} 个点位：${scan.added.map((a) => a.id).join('、')}`,
        `Scan done, added ${scan.added.length} spot(s): ${scan.added.map((a) => a.id).join(', ')}`
      );
    if (scan.skipped_full > 0)
      return t(
        `扫描完成：还有 ${scan.skipped_full} 处危险方向，但点位已满 5 个。`,
        `Scan done: ${scan.skipped_full} more hot direction(s), but all 5 spots are used.`
      );
    return t('扫描完成，没有发现需要新增的危险方向。', 'Scan done, no new dangerous direction found.');
  })();

  return (
    <div className="space-y-3 rounded-[12px] border border-[var(--border-subtle)] px-3.5 py-3">
      {/* ---- 360° scan ---- */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              {t('360° 一键扫描', '360° one-click scan')}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              {t(
                `云台转一圈（每 30° 上中下各看一次），易燃物多的方向自动加为点位。还可加 ${freeSlots} 个。`,
                `The gimbal turns a full circle (every 30°, three tilts) and adds spots where flammables pile up. ${freeSlots} slot(s) left.`
              )}
            </div>
          </div>
          {running ? (
            <button
              type="button"
              onClick={() => void stopScan()}
              disabled={stopping}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#FF3B30] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-60"
            >
              <Square className="h-3.5 w-3.5" />
              {stopping ? t('正在停止…', 'Stopping…') : t('停止', 'Stop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startScan()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent,#0071E3)] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              title={isWriteLocked ? t('需要先登录管理员', 'Sign in as admin first') : undefined}
            >
              <Radar className="h-3.5 w-3.5" />
              {t('开始扫描', 'Start scan')}
            </button>
          )}
        </div>
        {running && scan && (
          <div className="mt-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-2,#E5E5EA)]">
              <div
                className="h-full bg-[var(--accent,#0071E3)] transition-[width]"
                style={{ width: `${scan.total ? (100 * scan.done) / scan.total : 0}%` }}
              />
            </div>
            <div className="mt-1 text-[11px] tabular-nums text-[var(--text-secondary)]">
              {t(`扫描中 ${scan.done}/${scan.total} 个方向…巡查已暂停`, `Scanning ${scan.done}/${scan.total}… patrol paused`)}
            </div>
          </div>
        )}
        {scan && <ScanStrip scan={scan} />}
        {finishedNote && <div className="mt-1.5 text-[11.5px] text-[var(--text-secondary)]">{finishedNote}</div>}
      </div>

      {/* ---- live model picker ---- */}
      {models.length > 0 && (
        <div className="border-t border-[var(--border-subtle)] pt-3">
          <label className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]" htmlFor="live-model">
            <Cpu className="h-4 w-4" />
            {t('实时识别模型', 'Live detection model')}
          </label>
          <select
            id="live-model"
            className="mt-1.5 w-full rounded-[8px] border border-[var(--border-subtle)] bg-transparent px-2 py-1.5 text-[12.5px] text-[var(--text-primary)]"
            value={switching ?? active}
            disabled={Boolean(switching)}
            onChange={(e) => void chooseModel(e.target.value)}
          >
            {models.map((m) => (
              <option key={m.file} value={m.file}>
                {locale === 'zh' ? m.label_zh : m.label_en} · {m.size_mb} MB
              </option>
            ))}
          </select>
          <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">
            {switching
              ? t('正在加载模型，大模型要十几秒…', 'Loading the model; a big one takes ~10 s…')
              : npuUrl
                ? t(
                    '已接香橙派 NPU：香橙派上有同名模型时用 NPU 计算，否则树莓派 CPU 计算。',
                    'Orange Pi NPU attached: used when it serves the same model, otherwise the Pi CPU runs it.'
                  )
                : t('由树莓派 CPU 计算。', 'Runs on the Pi CPU.')}
          </div>
        </div>
      )}

      {error && <div className="text-[11.5px] text-[#FF3B30]">{error}</div>}

      {/* Always-visible bar while scanning, wherever the page is scrolled */}
      {running && scan && (
        <div className="fixed bottom-5 left-1/2 z-[950] flex -translate-x-1/2 items-center gap-3 rounded-full bg-[#1C1C1E] px-4 py-2 text-[12.5px] text-white shadow-2xl">
          <Radar className="h-4 w-4 animate-pulse" />
          <span className="tabular-nums">
            {stopping
              ? t('正在停止扫描…', 'Stopping the scan…')
              : t(`360° 扫描中 ${scan.done}/${scan.total} · 巡查已暂停`, `360° scan ${scan.done}/${scan.total} · patrol paused`)}
          </span>
          <button
            type="button"
            onClick={() => void stopScan()}
            disabled={stopping}
            className="rounded-full bg-[#FF3B30] px-3 py-1 text-[12px] font-semibold disabled:opacity-60"
          >
            {t('停止', 'Stop')}
          </button>
        </div>
      )}
    </div>
  );
}
