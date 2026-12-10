import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Flame,
  HelpCircle,
  ImageUp,
  Loader2,
  Moon,
  ShieldCheck,
  Sun,
  Users,
} from 'lucide-react';
import { useLocale } from '../i18n';
import { analyzeImage } from '../services/api';
import type { PhotoAnalysisItem, PhotoAnalysisResult, PhotoCategory } from '../types/sentinel';
import { SegmentedControl, type SegmentedOption } from './ui';

type LocationKey = 'exit' | 'corridor';
const LOCATION_COEFF: Record<LocationKey, number> = { exit: 3.0, corridor: 1.0 };
const ACCEPT = 'image/jpeg,image/png,image/webp,image/bmp';
const MAX_BYTES = 15 * 1024 * 1024;

type ThemeMode = 'light' | 'dark';

function readTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('sentinel-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // storage blocked
  }
  return 'light';
}

const CATEGORY_TONE: Record<PhotoCategory, { solid: string; tint: string; text: string; border: string }> = {
  flammable: {
    solid: 'var(--sem-danger-solid)',
    tint: 'var(--sem-danger-tint)',
    text: 'var(--sem-danger-text)',
    border: 'var(--sem-danger-border)',
  },
  non_flammable: {
    solid: 'var(--sem-clear-solid)',
    tint: 'var(--sem-clear-tint)',
    text: 'var(--sem-clear-text)',
    border: 'var(--sem-clear-border)',
  },
  unknown: {
    solid: 'var(--sem-review-solid)',
    tint: 'var(--sem-review-tint)',
    text: 'var(--sem-review-text)',
    border: 'var(--sem-review-border)',
  },
};

const LEVEL_TONE: Record<PhotoAnalysisResult['summary']['level'], keyof typeof CATEGORY_TONE | 'warn'> = {
  high: 'flammable',
  medium: 'warn',
  low: 'non_flammable',
  clear: 'non_flammable',
};

function toneFor(level: PhotoAnalysisResult['summary']['level']) {
  const key = LEVEL_TONE[level];
  if (key === 'warn') {
    return {
      solid: 'var(--sem-warn-solid)',
      tint: 'var(--sem-warn-tint)',
      text: 'var(--sem-warn-text)',
      border: 'var(--sem-warn-border)',
    };
  }
  return CATEGORY_TONE[key];
}

export function PhotoAnalysisPage() {
  const { locale, t, toggleLocale } = useLocale();
  const [theme, setTheme] = useState<ThemeMode>(readTheme);
  const [location, setLocation] = useState<LocationKey>('exit');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<PhotoAnalysisResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('sentinel-theme', theme);
    } catch {
      // storage blocked
    }
  }, [theme]);

  useEffect(() => {
    document.title = t('照片分析 · 楼道易燃物巡检', 'Photo Analysis · Corridor Patrol');
  }, [t]);

  const categoryName = useCallback(
    (c: PhotoCategory) =>
      c === 'flammable'
        ? t('易燃物', 'Flammable')
        : c === 'non_flammable'
          ? t('不易燃物', 'Non-flammable')
          : t('认不出', 'Unidentified'),
    [t]
  );

  const runAnalysis = useCallback(
    async (f: File, loc: LocationKey) => {
      const reqId = ++requestRef.current;
      setBusy(true);
      setError(null);
      setHovered(null);
      try {
        const res = await analyzeImage(f, LOCATION_COEFF[loc]);
        if (reqId === requestRef.current) setResult(res);
      } catch (err) {
        if (reqId !== requestRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(
          /abort/i.test(msg)
            ? t('分析超时，请换一张小一点的照片再试', 'Analysis timed out; try a smaller photo')
            : /not a readable image/i.test(msg)
              ? t('这不是可识别的图片（支持 JPEG / PNG / WebP / BMP）', 'Not a readable image (JPEG / PNG / WebP / BMP)')
              : /larger than/i.test(msg)
                ? t('图片超过 15 MB', 'Image is larger than 15 MB')
                : t(`分析失败：${msg}`, `Analysis failed: ${msg}`)
        );
        setResult(null);
      } finally {
        if (reqId === requestRef.current) setBusy(false);
      }
    },
    [t]
  );

  const acceptFile = useCallback(
    (f: File | undefined | null) => {
      if (!f) return;
      if (!f.type.startsWith('image/')) {
        setError(t('请选择图片文件', 'Please choose an image file'));
        return;
      }
      if (f.size > MAX_BYTES) {
        setError(t('图片超过 15 MB', 'Image is larger than 15 MB'));
        return;
      }
      setFile(f);
      void runAnalysis(f, location);
    },
    [location, runAnalysis, t]
  );

  const changeLocation = useCallback(
    (loc: LocationKey) => {
      setLocation(loc);
      if (file) void runAnalysis(file, loc);
    },
    [file, runAnalysis]
  );

  const locationOptions = useMemo<ReadonlyArray<SegmentedOption<LocationKey>>>(
    () => [
      { value: 'exit', label: t('出口 / 楼梯口 ×3.0', 'Exit / stairwell ×3.0') },
      { value: 'corridor', label: t('普通走廊 ×1.0', 'Corridor ×1.0') },
    ],
    [t]
  );

  const summary = result?.summary;
  const levelTone = summary ? toneFor(summary.level) : null;
  const levelText = summary
    ? summary.level === 'high'
      ? t('高风险', 'High risk')
      : summary.level === 'medium'
        ? t('中风险', 'Medium risk')
        : summary.level === 'low'
          ? t('低风险', 'Low risk')
          : t('未发现隐患', 'No hazard found')
    : '';

  const imgSrc = result?.annotated_jpeg_base64
    ? `data:image/jpeg;base64,${result.annotated_jpeg_base64}`
    : null;
  const hoveredItem: PhotoAnalysisItem | null =
    hovered !== null && result ? (result.items[hovered] ?? null) : null;

  return (
    <div className="min-h-screen bg-[var(--surface-canvas)] text-[var(--text-primary)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--surface-card)]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <a
              href="#/"
              className="motion-press inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-control)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              <span>{t('实时巡查', 'Live Patrol')}</span>
            </a>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">
                {t('照片分析', 'Photo Analysis')}
              </h1>
              <p className="truncate text-[11px] text-[var(--text-muted)]">
                {t(
                  '上传楼道照片，标出物品并按 §5.3 公式给出火灾隐患分（独立于实时巡查）',
                  'Upload a corridor photo to label items and score fire hazard with the §5.3 formula (independent of live patrol)'
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={toggleLocale}
              className="motion-press inline-flex h-8 cursor-pointer items-center rounded-full bg-[var(--surface-control)] px-3 text-[12px] font-semibold hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
              aria-label={t('切换为英文', 'Switch to Chinese')}
            >
              {locale === 'zh' ? 'EN' : '中'}
            </button>
            <button
              type="button"
              onClick={() => setTheme((m) => (m === 'dark' ? 'light' : 'dark'))}
              className="motion-press inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-control)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
              aria-label={theme === 'dark' ? t('切换至浅色外观', 'Switch to Light mode') : t('切换至深色外观', 'Switch to Dark mode')}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1400px] gap-4 px-4 py-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)]">
        {/* Left: upload + annotated photo */}
        <section className="glass-panel flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-lg)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
            <SegmentedControl<LocationKey>
              value={location}
              options={locationOptions}
              onChange={changeLocation}
              ariaLabel={t('拍摄位置（位置系数）', 'Photo location (location coefficient)')}
              size="md"
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
              className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:opacity-60"
              style={{ backgroundColor: 'var(--sem-brand-solid)' }}
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageUp className="h-3.5 w-3.5" />}
              <span>{busy ? t('分析中…', 'Analysing…') : file ? t('换一张', 'Choose another') : t('选择照片', 'Choose photo')}</span>
            </button>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                acceptFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              acceptFile(e.dataTransfer.files?.[0]);
            }}
            className={`relative flex min-h-[360px] flex-1 items-center justify-center bg-[#09090B] p-3 transition-colors ${
              dragging ? 'ring-2 ring-inset ring-[var(--sem-brand-solid)]' : ''
            }`}
          >
            {imgSrc ? (
              <div className="relative inline-block max-h-[72vh] max-w-full">
                <img
                  src={imgSrc}
                  alt={t('已标注的楼道照片', 'Annotated corridor photo')}
                  className="block max-h-[72vh] max-w-full select-none object-contain"
                />
                {hoveredItem && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute rounded-[3px] border-2"
                    style={{
                      left: `${hoveredItem.bbox[0] * 100}%`,
                      top: `${hoveredItem.bbox[1] * 100}%`,
                      width: `${(hoveredItem.bbox[2] - hoveredItem.bbox[0]) * 100}%`,
                      height: `${(hoveredItem.bbox[3] - hoveredItem.bbox[1]) * 100}%`,
                      borderColor: CATEGORY_TONE[hoveredItem.category].solid,
                      boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)',
                    }}
                  />
                )}
                {busy && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                    <Loader2 className="h-7 w-7 animate-spin text-white" />
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={busy}
                className="flex h-full w-full max-w-[520px] cursor-pointer flex-col items-center justify-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-white/25 px-6 py-14 text-center text-[#F5F5F7] hover:border-white/45 focus-visible:outline-2 focus-visible:outline-white"
              >
                {busy ? (
                  <Loader2 className="h-8 w-8 animate-spin" />
                ) : (
                  <ImageUp className="h-8 w-8 text-white/80" strokeWidth={1.6} />
                )}
                <span className="text-[14px] font-semibold">
                  {busy ? t('正在分析…', 'Analysing…') : t('拖入或点击上传楼道照片', 'Drop or click to upload a corridor photo')}
                </span>
                <span className="text-[12px] text-[#AEAEB2]">
                  {t('JPEG / PNG / WebP / BMP，最大 15 MB', 'JPEG / PNG / WebP / BMP, up to 15 MB')}
                </span>
              </button>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 border-t px-4 py-2 text-[12px] font-medium"
              style={{
                backgroundColor: 'var(--sem-danger-tint)',
                color: 'var(--sem-danger-text)',
                borderColor: 'var(--sem-danger-border)',
              }}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Right: summary + item list */}
        <aside className="flex min-w-0 flex-col gap-4">
          {!result && !busy && (
            <div className="glass-panel rounded-[var(--radius-lg)] px-5 py-6 text-[13px] leading-relaxed text-[var(--text-secondary)]">
              <p className="font-semibold text-[var(--text-primary)]">{t('怎么算分', 'How the score works')}</p>
              <p className="telemetry-num mt-2 rounded-[var(--radius-sm)] bg-[var(--surface-sunken)] px-3 py-2 text-[12px]">
                {t(
                  '隐患分 = 易燃系数 × 占画面% × 位置系数 × 轮次系数 ÷ 10',
                  'score = flammable coeff × % of photo × location coeff × round coeff ÷ 10'
                )}
              </p>
              <ul className="mt-3 list-disc space-y-1 pl-5">
                <li>{t('易燃物 2.0 · 不易燃物 0.2 · 认不出 1.0（需人工确认）', 'Flammable 2.0 · non-flammable 0.2 · unidentified 1.0 (needs a human check)')}</li>
                <li>{t('出口 / 楼梯口 3.0 · 普通走廊 1.0', 'Exit / stairwell 3.0 · corridor 1.0')}</li>
                <li>{t('单张照片只算第 1 轮（轮次系数 1.0）', 'A single photo counts as round 1 (round coeff 1.0)')}</li>
              </ul>
            </div>
          )}

          {summary && levelTone && result && (
            <div className="glass-panel overflow-hidden rounded-[var(--radius-lg)]">
              <div className="h-[3px] w-full" style={{ backgroundColor: levelTone.solid }} aria-hidden="true" />
              <div className="px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-medium text-[var(--text-muted)]">{t('综合评估', 'Overall')}</p>
                    <p className="mt-0.5 text-[22px] font-semibold tracking-[-0.02em]" style={{ color: levelTone.text }}>
                      {levelText}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] font-medium text-[var(--text-muted)]">{t('最高隐患分', 'Top score')}</p>
                    <p className="telemetry-num mt-0.5 text-[22px] font-semibold">{summary.max_hazard_score.toFixed(1)}</p>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  {(['flammable', 'non_flammable', 'unknown'] as PhotoCategory[]).map((c) => (
                    <div
                      key={c}
                      className="rounded-[var(--radius-sm)] border px-2 py-2"
                      style={{ backgroundColor: CATEGORY_TONE[c].tint, borderColor: CATEGORY_TONE[c].border }}
                    >
                      <p className="telemetry-num text-[18px] font-semibold" style={{ color: CATEGORY_TONE[c].text }}>
                        {summary.counts[c] ?? 0}
                      </p>
                      <p className="text-[11px]" style={{ color: CATEGORY_TONE[c].text }}>
                        {categoryName(c)}
                      </p>
                    </div>
                  ))}
                </div>

                <dl className="telemetry-num mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
                  <dt className="text-[var(--text-muted)]">{t('总分', 'Total score')}</dt>
                  <dd className="text-right font-semibold">{summary.total_hazard_score.toFixed(1)}</dd>
                  <dt className="text-[var(--text-muted)]">{t('物品占画面', 'Items cover')}</dt>
                  <dd className="text-right font-semibold">{summary.occupied_pct.toFixed(1)}%</dd>
                  <dt className="text-[var(--text-muted)]">{t('堵塞阈值', 'Obstruction threshold')}</dt>
                  <dd className="text-right font-semibold">{summary.obstruction_threshold_pct.toFixed(0)}%</dd>
                  <dt className="text-[var(--text-muted)]">{t('推理耗时', 'Inference')}</dt>
                  <dd className="text-right font-semibold">{Math.round(result.infer_ms)} ms</dd>
                </dl>

                <div className="mt-3 flex flex-col gap-1.5">
                  {summary.obstruction && (
                    <Banner tone="danger" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
                      {t(
                        `堵塞通道：有物品占画面 ≥ ${summary.obstruction_threshold_pct.toFixed(0)}%，应优先清理`,
                        `Obstruction: an item covers ≥ ${summary.obstruction_threshold_pct.toFixed(0)}% of the photo — clear it first`
                      )}
                    </Banner>
                  )}
                  {summary.needs_human && (
                    <Banner tone="review" icon={<HelpCircle className="h-3.5 w-3.5" />}>
                      {t('有认不出的物品，需要人工确认是否易燃', 'Some items are unidentified — a person should check whether they burn')}
                    </Banner>
                  )}
                  {result.people_excluded > 0 && (
                    <Banner tone="info" icon={<Users className="h-3.5 w-3.5" />}>
                      {t(`识别到 ${result.people_excluded} 个人，不计分`, `${result.people_excluded} people detected, not scored`)}
                    </Banner>
                  )}
                  {result.is_simulated && (
                    <Banner tone="review" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
                      {t('模拟检测器，结果不代表真实模型', 'Simulated detector — not real model output')}
                    </Banner>
                  )}
                  {summary.item_count === 0 && (
                    <Banner tone="clear" icon={<ShieldCheck className="h-3.5 w-3.5" />}>
                      {t('没有识别到堆放物', 'No stored items detected')}
                    </Banner>
                  )}
                </div>
              </div>
            </div>
          )}

          {result && result.items.length > 0 && (
            <div className="glass-panel overflow-hidden rounded-[var(--radius-lg)]">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
                <p className="text-[13px] font-semibold">{t('物品清单（按隐患分排序）', 'Items (by hazard score)')}</p>
                <span className="telemetry-num text-[11px] text-[var(--text-muted)]">{result.items.length}</span>
              </div>
              <ul className="max-h-[52vh] divide-y divide-[var(--border-subtle)] overflow-y-auto">
                {result.items.map((it, i) => {
                  const tone = CATEGORY_TONE[it.category];
                  return (
                    <li
                      key={`${i}-${it.bbox.join(',')}`}
                      onMouseEnter={() => setHovered(i)}
                      onMouseLeave={() => setHovered((h) => (h === i ? null : h))}
                      onFocus={() => setHovered(i)}
                      onBlur={() => setHovered((h) => (h === i ? null : h))}
                      tabIndex={0}
                      className="cursor-default px-4 py-2.5 outline-none hover:bg-[var(--surface-control)] focus-visible:bg-[var(--surface-control)]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                            style={{ backgroundColor: tone.tint, color: tone.text, borderColor: tone.border }}
                          >
                            {it.category === 'flammable' && <Flame className="h-3 w-3" aria-hidden="true" />}
                            {categoryName(it.category)}
                          </span>
                          <span className="telemetry-num truncate text-[11.5px] text-[var(--text-muted)]">
                            {t('置信度', 'conf')} {(it.confidence * 100).toFixed(0)}%
                          </span>
                          {it.obstruction && (
                            <span className="shrink-0 text-[11px] font-semibold" style={{ color: 'var(--sem-danger-text)' }}>
                              {t('堵塞', 'Blocking')}
                            </span>
                          )}
                        </span>
                        <span className="telemetry-num shrink-0 text-[16px] font-semibold">{it.hazard_score.toFixed(1)}</span>
                      </div>
                      <p className="telemetry-num mt-1 text-[11.5px] text-[var(--text-secondary)]">
                        {it.flammable_coeff.toFixed(1)} × {it.occupancy_pct.toFixed(1)}% × {it.location_coeff.toFixed(1)} ×{' '}
                        {it.round_coeff.toFixed(1)} ÷ 10 = {it.hazard_score.toFixed(1)}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {result && (
            <p className="px-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
              {t(
                '单张照片只算第 1 轮：“连续 2 轮且超过 6 分就响铃”只在实时巡查里适用；堵塞判定与巡查相同（出口 15%、走廊 30%），但不需要两次回访。',
                'A single photo is round 1: the "2 rounds and score > 6 rings the alarm" rule only applies to live patrol. Obstruction uses the patrol thresholds (exit 15%, corridor 30%) without the two-revisit requirement.'
              )}
            </p>
          )}
        </aside>
      </main>
    </div>
  );
}

function Banner({
  tone,
  icon,
  children,
}: {
  tone: 'danger' | 'review' | 'info' | 'clear';
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-[12px] font-medium"
      style={{
        backgroundColor: `var(--sem-${tone}-tint)`,
        color: `var(--sem-${tone}-text)`,
        borderColor: `var(--sem-${tone}-border)`,
      }}
    >
      <span className="mt-[1px] shrink-0">{icon}</span>
      <span>{children}</span>
    </div>
  );
}

export default PhotoAnalysisPage;
