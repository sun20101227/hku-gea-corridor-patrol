import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  AlertTriangle,
  ChevronDown,
  Flame,
  HelpCircle,
  ImageUp,
  Pin,
  Radio,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import {
  formatHazardScore,
  formatLatencyMs,
  formatOccupancyPct,
  localizeBackendError,
  useLocale,
  type Locale,
} from '../i18n';
import { useReducedMotion } from '../motion';
import { analyzeImage, ApiError, postFeedbackPhoto } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import type {
  PhotoAnalysisItem,
  PhotoAnalysisResult,
  PhotoCategory,
} from '../types/sentinel';
import {
  AnimatedNumber,
  Collapsible,
  KitGlass,
  SegmentedControl,
  type SegmentedOption,
} from './ui';

type LocationKey = 'exit' | 'corridor' | 'end';
type ImageViewMode = 'annotated' | 'raw';
type RouteKey = 'live' | 'analyze';
type ThemeMode = 'light' | 'dark';

interface SemanticTone {
  solid: string;
  tint: string;
  text: string;
  border: string;
}

const LOCATION_COEFF: Record<LocationKey, number> = {
  exit: 3.0,
  corridor: 2.0,
  end: 1.0,
};

const ACCEPT = 'image/jpeg,image/png,image/webp,image/bmp';
const MAX_BYTES = 15 * 1024 * 1024;

/** Critically-damped Apple calm easing (`bounce = 0`, zero overshoot). */
const EASE_SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)';

const RETICLE_CORNERS: ReadonlyArray<{
  key: string;
  dx: number;
  dy: number;
  className: string;
}> = [
  {
    key: 'tl',
    dx: -5,
    dy: -5,
    className: 'top-0 left-0 rounded-tl-[3px] border-t-[2.5px] border-l-[2.5px]',
  },
  {
    key: 'tr',
    dx: 5,
    dy: -5,
    className: 'top-0 right-0 rounded-tr-[3px] border-t-[2.5px] border-r-[2.5px]',
  },
  {
    key: 'bl',
    dx: -5,
    dy: 5,
    className: 'bottom-0 left-0 rounded-bl-[3px] border-b-[2.5px] border-l-[2.5px]',
  },
  {
    key: 'br',
    dx: 5,
    dy: 5,
    className: 'right-0 bottom-0 rounded-br-[3px] border-r-[2.5px] border-b-[2.5px]',
  },
];

const DROPZONE_BRACKETS: ReadonlyArray<{
  key: string;
  dx: number;
  dy: number;
  className: string;
}> = [
  {
    key: 'tl',
    dx: -3,
    dy: -3,
    className: 'top-3 left-3 rounded-tl-[4px] border-t-[1.5px] border-l-[1.5px]',
  },
  {
    key: 'tr',
    dx: 3,
    dy: -3,
    className: 'top-3 right-3 rounded-tr-[4px] border-t-[1.5px] border-r-[1.5px]',
  },
  {
    key: 'bl',
    dx: -3,
    dy: 3,
    className: 'bottom-3 left-3 rounded-bl-[4px] border-b-[1.5px] border-l-[1.5px]',
  },
  {
    key: 'br',
    dx: 3,
    dy: 3,
    className: 'right-3 bottom-3 rounded-br-[4px] border-r-[1.5px] border-b-[1.5px]',
  },
];

const TONES: Record<'danger' | 'info' | 'warn' | 'clear' | 'review', SemanticTone> = {
  danger: {
    solid: 'var(--sem-danger-solid)',
    tint: 'var(--sem-danger-tint)',
    text: 'var(--sem-danger-text)',
    border: 'var(--sem-danger-border)',
  },
  info: {
    solid: 'var(--sem-info-solid)',
    tint: 'var(--sem-info-tint)',
    text: 'var(--sem-info-text)',
    border: 'var(--sem-info-border)',
  },
  warn: {
    solid: 'var(--sem-warn-solid)',
    tint: 'var(--sem-warn-tint)',
    text: 'var(--sem-warn-text)',
    border: 'var(--sem-warn-border)',
  },
  clear: {
    solid: 'var(--sem-clear-solid)',
    tint: 'var(--sem-clear-tint)',
    text: 'var(--sem-clear-text)',
    border: 'var(--sem-clear-border)',
  },
  review: {
    solid: 'var(--sem-review-solid)',
    tint: 'var(--sem-review-tint)',
    text: 'var(--sem-review-text)',
    border: 'var(--sem-review-border)',
  },
};

/** Canonical 2-class + open-set semantic palette (matches Live Patrol 1:1). */
const CATEGORY_TONE: Record<PhotoCategory, SemanticTone> = {
  flammable: TONES.danger,
  non_flammable: TONES.info,
  unknown: TONES.warn,
};

const LEVEL_TONE: Record<PhotoAnalysisResult['summary']['level'], SemanticTone> = {
  high: TONES.danger,
  medium: TONES.warn,
  low: TONES.info,
  clear: TONES.clear,
};

const LOCALE_OPTIONS: ReadonlyArray<SegmentedOption<Locale>> = [
  { value: 'zh', label: '中', ariaLabel: '简体中文', title: '简体中文' },
  { value: 'en', label: 'EN', ariaLabel: 'English', title: 'English' },
];

function readTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('sentinel-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // storage blocked
  }
  return 'light';
}

function formatInteger(v: number): string {
  return String(Math.max(0, Math.round(v)));
}

const REDUNDANT_LABELS = new Set([
  'flammable',
  '0_flammable',
  'non_flammable',
  '1_non_flammable',
  'unknown',
  'unknown_item',
  'unidentified',
  'clutter',
  'clutter_(needs_check)',
  '易燃物',
  '0易燃物',
  '0_易燃物',
  '不易燃物',
  '1不易燃物',
  '1_不易燃物',
  '认不出',
  '杂物',
]);

function normalizeItemSublabel(rawLabel: string | null | undefined, category: PhotoCategory): string | null {
  const trimmed = (rawLabel ?? '').trim();
  if (!trimmed) return null;
  const normalized = trimmed.toLowerCase().replace(/[-\s]+/g, '_');
  if (normalized === category || REDUNDANT_LABELS.has(normalized)) {
    return null;
  }
  return trimmed;
}

function SentinelSquircleLogo({ hasHighRisk }: { hasHighRisk: boolean }) {
  return (
    <div className="relative flex h-7 w-7 shrink-0 items-center justify-center" aria-hidden="true">
      <svg
        width="28"
        height="28"
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-7 w-7"
      >
        <path
          d="M 14 0 C 23.2 0 28 4.8 28 14 C 28 23.2 23.2 28 14 28 C 4.8 28 0 23.2 0 14 C 0 4.8 4.8 0 14 0 Z"
          fill="var(--action-primary-bg)"
        />
        <circle
          cx="14"
          cy="14"
          r="6.6"
          stroke="var(--action-primary-fg)"
          strokeOpacity="0.92"
          strokeWidth="1.55"
        />
        <path
          d="M14 5.1V7.4M14 20.6V22.9M5.1 14H7.4M20.6 14H22.9"
          stroke="var(--action-primary-fg)"
          strokeOpacity="0.72"
          strokeWidth="1.55"
          strokeLinecap="round"
        />
        <circle cx="14" cy="14" r="2.2" fill="var(--action-primary-fg)" />
      </svg>
      {hasHighRisk && (
        <span
          className="absolute -top-0.5 -right-0.5 h-[6px] w-[6px] rounded-full ring-[1.5px] ring-[var(--surface-canvas)]"
          style={{ backgroundColor: 'var(--sem-danger-solid)' }}
        />
      )}
    </div>
  );
}

function CategoryIcon({ category, className = 'h-3 w-3' }: { category: PhotoCategory; className?: string }) {
  if (category === 'flammable') {
    return <Flame className={className} strokeWidth={2.1} aria-hidden="true" />;
  }
  if (category === 'non_flammable') {
    return <Shield className={className} strokeWidth={2.1} aria-hidden="true" />;
  }
  return <HelpCircle className={className} strokeWidth={2.1} aria-hidden="true" />;
}

/**
 * Clipped compositor-only spotlight scrim using `clip-path: polygon(evenodd, ...)`.
 * Strictly contained inside the `overflow-hidden` image frame so it never bleeds
 * over toolbars or adjacent panels, with zero 9999px box-shadow paint cost.
 */
function buildSpotlightClipPath(bbox: [number, number, number, number]): string {
  const x1 = `${(Math.max(0, Math.min(1, bbox[0])) * 100).toFixed(3)}%`;
  const y1 = `${(Math.max(0, Math.min(1, bbox[1])) * 100).toFixed(3)}%`;
  const x2 = `${(Math.max(0, Math.min(1, bbox[2])) * 100).toFixed(3)}%`;
  const y2 = `${(Math.max(0, Math.min(1, bbox[3])) * 100).toFixed(3)}%`;
  return `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${x1} ${y1}, ${x1} ${y2}, ${x2} ${y2}, ${x2} ${y1}, ${x1} ${y1})`;
}

/**
 * Optical lock-on spotlight with 4 critically-damped corner reticles contained
 * strictly inside the `overflow-hidden` photo stage (compositor-only WAAPI, 0% overshoot).
 */
function SpotlightLockOverlay({
  item,
  index,
  reducedMotion,
}: {
  item: PhotoAnalysisItem;
  index: number;
  reducedMotion: boolean;
}) {
  const cornerRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  const [x1, y1, x2, y2] = item.bbox;
  const tone = CATEGORY_TONE[item.category];
  const flipInside = y1 < 0.09;

  useLayoutEffect(() => {
    if (reducedMotion) return;
    const anims: Animation[] = [];

    RETICLE_CORNERS.forEach((corner, idx) => {
      const el = cornerRefs.current[idx];
      if (!el || typeof el.animate !== 'function') return;
      try {
        const anim = el.animate(
          [
            {
              transform: `translate3d(${corner.dx}px, ${corner.dy}px, 0)`,
              opacity: 0.45,
            },
            {
              transform: 'translate3d(0px, 0px, 0)',
              opacity: 1,
            },
          ],
          { duration: 200, easing: EASE_SETTLE }
        );
        anims.push(anim);
      } catch {
        // WAAPI fallback: stay at final settled position
      }
    });

    const badge = badgeRef.current;
    if (badge && typeof badge.animate === 'function') {
      try {
        anims.push(
          badge.animate(
            [
              {
                transform: `translate3d(0, ${flipInside ? '2px' : '-2px'}, 0)`,
                opacity: 0.5,
              },
              {
                transform: 'translate3d(0, 0, 0)',
                opacity: 1,
              },
            ],
            { duration: 200, easing: EASE_SETTLE }
          )
        );
      } catch {
        // WAAPI fallback
      }
    }

    return () => {
      anims.forEach((anim) => anim.cancel());
    };
  }, [index, x1, y1, x2, y2, flipInside, reducedMotion]);

  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-150"
        style={{
          backgroundColor: 'rgba(9, 9, 11, 0.52)',
          clipPath: buildSpotlightClipPath(item.bbox),
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute rounded-[4px] border"
        style={{
          left: `${x1 * 100}%`,
          top: `${y1 * 100}%`,
          width: `${(x2 - x1) * 100}%`,
          height: `${(y2 - y1) * 100}%`,
          borderColor: tone.border,
        }}
      >
        {RETICLE_CORNERS.map((corner, idx) => (
          <span
            key={corner.key}
            ref={(el) => {
              cornerRefs.current[idx] = el;
            }}
            className={`pointer-events-none absolute h-3.5 w-3.5 max-h-[45%] max-w-[45%] ${corner.className}`}
            style={{
              borderColor: tone.solid,
            }}
          />
        ))}
        <span
          ref={badgeRef}
          className={`num-mono squircle-xs absolute inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm ${
            flipInside ? 'top-1.5 left-1.5' : '-top-6 left-0'
          }`}
          style={{ backgroundColor: tone.solid }}
        >
          #{String(index + 1).padStart(2, '0')} · {formatHazardScore(item.hazard_score)}
        </span>
      </div>
    </>
  );
}

export function PhotoAnalysisPage() {
  const { locale, setLocale, t } = useLocale();
  const reducedMotion = useReducedMotion();

  const [theme, setTheme] = useState<ThemeMode>(readTheme);
  const [location, setLocation] = useState<LocationKey>('exit');
  const [viewMode, setViewMode] = useState<ImageViewMode>('annotated');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<PhotoAnalysisResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [expandedFormula, setExpandedFormula] = useState<number | null>(null);
  // Photo report -> training data: the operator confirms the analysis is right.
  const { isWriteLocked, openSignIn } = useAuth();
  const [savedFor, setSavedFor] = useState<PhotoAnalysisResult | null>(null);
  const [saving, setSaving] = useState(false);

  const themeMaskId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestRef = useRef(0);
  const dragDepthRef = useRef(0);
  const themeSwitchTokenRef = useRef(0);
  const ownsThemeSwitchRef = useRef(false);

  const applyThemeToDom = useCallback((next: ThemeMode) => {
    const root = document.documentElement;
    root.dataset.theme = next;
    root.classList.toggle('dark', next === 'dark');
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = next === 'dark' ? '#0b1018' : '#e6edf6';
    }
    try {
      window.localStorage.setItem('sentinel-theme', next);
    } catch {
      // storage blocked
    }
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [applyThemeToDom, theme]);

  useEffect(() => {
    document.title = t('照片分析 · 楼道易燃物巡检', 'Photo Analysis · Corridor Flammable Patrol');
  }, [t]);

  // Clean up object URL on file replacement or unmount
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  useEffect(() => {
    return () => {
      themeSwitchTokenRef.current += 1;
      if (ownsThemeSwitchRef.current) {
        ownsThemeSwitchRef.current = false;
        delete document.documentElement.dataset.themeSwitch;
      }
    };
  }, []);

  const handleToggleTheme = useCallback(
    (event?: ReactMouseEvent<HTMLButtonElement>) => {
      const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
      const root = document.documentElement;
      const doc = document as Document & {
        startViewTransition?: (cb: () => void) => {
          ready: Promise<void>;
          finished: Promise<void>;
        };
      };

      if (reducedMotion || typeof doc.startViewTransition !== 'function') {
        applyThemeToDom(next);
        setTheme(next);
        return;
      }

      const rect = event?.currentTarget?.getBoundingClientRect();
      const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
      const y = rect ? rect.top + rect.height / 2 : 26;
      const endRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );

      const token = ++themeSwitchTokenRef.current;
      ownsThemeSwitchRef.current = true;
      root.dataset.themeSwitch = 'prep';

      try {
        const vt = doc.startViewTransition(() => {
          root.dataset.themeSwitch = 'swap';
          applyThemeToDom(next);
          flushSync(() => {
            setTheme(next);
          });
        });

        vt.ready
          .then(() => {
            if (themeSwitchTokenRef.current !== token) return;
            document.documentElement.animate(
              {
                clipPath: [
                  `circle(0px at ${x}px ${y}px)`,
                  `circle(${endRadius}px at ${x}px ${y}px)`,
                ],
              },
              {
                duration: 560,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                pseudoElement: '::view-transition-new(root)',
              }
            );
          })
          .catch(() => {
            // Transition skipped or superseded
          });

        vt.finished
          .finally(() => {
            if (themeSwitchTokenRef.current === token) {
              ownsThemeSwitchRef.current = false;
              delete root.dataset.themeSwitch;
            }
          })
          .catch(() => {
            // Already cleaned up
          });
      } catch {
        if (themeSwitchTokenRef.current === token) {
          ownsThemeSwitchRef.current = false;
          delete root.dataset.themeSwitch;
        }
        applyThemeToDom(next);
        setTheme(next);
      }
    },
    [applyThemeToDom, reducedMotion, theme]
  );

  const categoryName = useCallback(
    (c: PhotoCategory) =>
      c === 'flammable'
        ? t('易燃物', 'Flammable')
        : c === 'non_flammable'
          ? t('不易燃物', 'Non-Flammable')
          : t('认不出', 'Unknown'),
    [t]
  );

  const runAnalysis = useCallback(
    async (f: File, loc: LocationKey) => {
      const reqId = ++requestRef.current;
      setBusy(true);
      setError(null);
      setHovered(null);
      setPinned(null);
      try {
        const res = await analyzeImage(f, LOCATION_COEFF[loc]);
        if (reqId === requestRef.current) {
          setResult(res);
          setExpandedFormula(null);
        }
      } catch (err) {
        if (reqId !== requestRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/abort/i.test(msg)) {
          setError(
            t('分析超时，请换一张分辨率更小的照片再试', 'Analysis timed out — try a smaller photo')
          );
        } else if (/not a readable image/i.test(msg)) {
          setError(
            t(
              '无法解码该图片（支持 JPEG / PNG / WebP / BMP）',
              'Unreadable image format (supported: JPEG, PNG, WebP, BMP)'
            )
          );
        } else if (/larger than/i.test(msg)) {
          setError(t('图片体积超过 15 MB 上限', 'Image exceeds the 15 MB limit'));
        } else if (err instanceof ApiError) {
          setError(
            localizeBackendError(
              {
                status: err.status,
                code: err.code,
                message: err.message,
                retryAfter: err.retryAfter,
              },
              locale
            )
          );
        } else {
          setError(localizeBackendError(msg, locale));
        }
        setResult(null);
      } finally {
        if (reqId === requestRef.current) {
          setBusy(false);
        }
      }
    },
    [locale, t]
  );

  const acceptFile = useCallback(
    (f: File | undefined | null) => {
      if (!f) return;
      if (!f.type.startsWith('image/')) {
        setError(t('请选择有效的图片文件', 'Please choose a valid image file'));
        return;
      }
      if (f.size > MAX_BYTES) {
        setError(t('图片体积超过 15 MB 上限', 'Image exceeds the 15 MB limit'));
        return;
      }
      setFile(f);
      setViewMode('annotated');
      void runAnalysis(f, location);
    },
    [location, runAnalysis, t]
  );

  const clearPhoto = useCallback(() => {
    requestRef.current += 1;
    setFile(null);
    setResult(null);
    setError(null);
    setBusy(false);
    setHovered(null);
    setPinned(null);
    setExpandedFormula(null);
    setViewMode('annotated');
  }, []);

  // Support Ctrl+V / Cmd+V clipboard image paste anywhere on the page
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const entry = items[i];
        if (entry && entry.type.startsWith('image/')) {
          const pasted = entry.getAsFile();
          if (pasted) {
            event.preventDefault();
            acceptFile(pasted);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [acceptFile]);

  // Escape unpins spotlight
  useEffect(() => {
    if (pinned === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinned]);

  const changeLocation = useCallback(
    (loc: LocationKey) => {
      setLocation(loc);
      if (file) {
        void runAnalysis(file, loc);
      }
    },
    [file, runAnalysis]
  );

  const routeOptions = useMemo<ReadonlyArray<SegmentedOption<RouteKey>>>(
    () => [
      {
        value: 'live',
        label: <span className="hidden sm:inline">{t('实时巡查', 'Live')}</span>,
        icon: <Radio className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />,
        ariaLabel: t('实时巡查工作台', 'Live Patrol Console'),
        title: t('实时巡查工作台', 'Live Patrol Console'),
      },
      {
        value: 'analyze',
        label: <span className="hidden sm:inline">{t('照片分析', 'Photo')}</span>,
        icon: <ImageUp className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />,
        ariaLabel: t('照片分析', 'Photo Analysis'),
        title: t('上传照片分析隐患', 'Upload a photo for hazard analysis'),
      },
    ],
    [t]
  );

  const locationOptions = useMemo<ReadonlyArray<SegmentedOption<LocationKey>>>(
    () => [
      { value: 'exit', label: t('出口/楼梯口 ×3.0', 'Exit / Stair ×3.0') },
      { value: 'corridor', label: t('一般走廊 ×2.0', 'Corridor ×2.0') },
      { value: 'end', label: t('走廊尽头 ×1.0', 'Corridor End ×1.0') },
    ],
    [t]
  );

  const viewModeOptions = useMemo<ReadonlyArray<SegmentedOption<ImageViewMode>>>(
    () => [
      { value: 'annotated', label: t('标注', 'Annotated') },
      { value: 'raw', label: t('原图', 'Raw') },
    ],
    [t]
  );

  const summary = result?.summary ?? null;
  const levelTone = summary ? LEVEL_TONE[summary.level] : null;
  // Prefer the shared danger grade (Ⅰ–Ⅳ + action) when the backend sends it.
  const levelText = summary?.danger
    ? `${t('危险等级', 'Danger level')} ${t(summary.danger.zh, summary.danger.en)} · ${t(summary.danger.action_zh, summary.danger.action_en)}`
    : summary
    ? summary.level === 'high'
      ? t('高风险', 'High Risk')
      : summary.level === 'medium'
        ? t('中风险', 'Medium Risk')
        : summary.level === 'low'
          ? t('低风险', 'Low Risk')
          : t('未发现隐患', 'All Clear')
    : '';

  const annotatedSrc = result?.annotated_jpeg_base64
    ? `data:image/jpeg;base64,${result.annotated_jpeg_base64}`
    : null;
  const displaySrc = viewMode === 'annotated' && annotatedSrc ? annotatedSrc : previewUrl;

  const activeIdx = pinned ?? hovered;
  const activeItem: PhotoAnalysisItem | null =
    activeIdx !== null && result ? (result.items[activeIdx] ?? null) : null;

  const hasHighRisk = Boolean(summary && (summary.level === 'high' || summary.obstruction));

  return (
    <div className="sentinel-ambient-bg flex min-h-screen flex-col text-[var(--text-primary)]">
      {/* Shared 52px Apple Liquid Glass Header (exact pixel parity with TopBar.tsx) */}
      <header className="glass-toolbar sticky top-0 z-40 w-full">
        <div className="mx-auto flex h-[52px] max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-5 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <SentinelSquircleLogo hasHighRisk={hasHighRisk} />
              <h1 className="truncate text-[15px] font-semibold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
                {t('楼道易燃物巡检', 'Corridor Flammable Patrol')}
              </h1>
              <span className="hidden shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)]/60 px-2.5 py-0.5 text-[10.5px] font-medium tracking-[0.01em] text-[var(--text-secondary)] shadow-[inset_0_1px_0.5px_var(--glass-rim-top)] xl:inline-flex">
                monster maker
              </span>
            </div>

            <div className="shrink-0">
              <SegmentedControl<RouteKey>
                value="analyze"
                options={routeOptions}
                onChange={(next) => {
                  if (next === 'live') {
                    window.location.hash = '#/';
                  }
                }}
                size="sm"
                variant="glass"
                role="tablist"
                ariaLabel={t('工作区切换', 'Workspace navigation')}
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <SegmentedControl<Locale>
              value={locale}
              options={LOCALE_OPTIONS}
              onChange={setLocale}
              size="sm"
              variant="glass"
              role="radiogroup"
              ariaLabel={t('界面语言切换', 'Interface language')}
            />

            <button
              type="button"
              onClick={handleToggleTheme}
              data-glass="regular"
              data-glass-host=""
              aria-label={
                theme === 'dark'
                  ? t('切换至浅色外观', 'Switch to Light mode')
                  : t('切换至深色外观', 'Switch to Dark mode')
              }
              title={
                theme === 'dark'
                  ? t('切换浅色外观', 'Switch to Light Mode')
                  : t('切换深色外观', 'Switch to Dark Mode')
              }
              className="theme-toggle relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-primary)] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            >
              <KitGlass kind="control" />
              <svg
                className="relative z-10 h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <mask id={themeMaskId}>
                  <rect x="0" y="0" width="24" height="24" fill="white" />
                  <circle className="tt-bite" cx="17" cy="7" r="6" fill="black" />
                </mask>
                <circle
                  className="tt-core"
                  cx="12"
                  cy="12"
                  r="5"
                  fill="currentColor"
                  mask={`url(#${themeMaskId})`}
                />
                <g
                  className="tt-rays"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <line x1="12" y1="2.5" x2="12" y2="4.5" />
                  <line x1="12" y1="19.5" x2="12" y2="21.5" />
                  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                  <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                  <line x1="2.5" y1="12" x2="4.5" y2="12" />
                  <line x1="19.5" y1="12" x2="21.5" y2="12" />
                  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                  <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                </g>
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-4 px-3 py-4 sm:px-5 lg:px-6">
        {/* Quiet editorial context strip */}
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {t('单张照片隐患分析', 'Single-Photo Hazard Inspection')}
            </h2>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {t(
                '识别 易燃物 / 不易燃物并按火灾隐患公式分级（独立于实时巡查）',
                'Detects Flammable / Non-Flammable clutter and ranks fire hazard (independent of live patrol)'
              )}
            </p>
          </div>
        </div>

        <div className="grid flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(360px,1fr)] xl:gap-5">
          {/* Left: Optical Inspection Bench */}
          <section className="glass-panel squircle-panel flex min-w-0 flex-col overflow-hidden">
            {/* Control bar: 3 location tiers + Raw/Annotated + Clear + Primary Upload */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
              <SegmentedControl<LocationKey>
                value={location}
                options={locationOptions}
                onChange={changeLocation}
                ariaLabel={t('拍摄位置与位置系数', 'Photo location tier')}
                size="sm"
              />

              <div className="flex flex-wrap items-center gap-1.5">
                {annotatedSrc && previewUrl && (
                  <SegmentedControl<ImageViewMode>
                    value={viewMode}
                    options={viewModeOptions}
                    onChange={setViewMode}
                    ariaLabel={t('切换标注与原图', 'Toggle annotated or raw photo')}
                    size="sm"
                  />
                )}

                {file && (
                  <button
                    type="button"
                    onClick={clearPhoto}
                    disabled={busy}
                    title={t('清除当前照片', 'Clear photo')}
                    aria-label={t('清除当前照片', 'Clear photo')}
                    className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-1 border border-[var(--border-subtle)] bg-[var(--surface-control)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                    <span className="hidden sm:inline">{t('清除', 'Clear')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                  className="apple-press squircle-control inline-flex h-8 cursor-pointer items-center gap-1.5 px-3 text-[12px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--action-primary-bg)',
                    color: 'var(--action-primary-fg)',
                  }}
                >
                  <ImageUp className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                  <span>
                    {busy
                      ? t('分析中…', 'Analyzing…')
                      : file
                        ? t('换一张', 'Replace')
                        : t('选择照片', 'Choose Photo')}
                  </span>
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
            </div>

            {/* Adaptive Studio Dropzone & Clipped Optical Mat */}
            <div
              onDragEnter={(e) => {
                e.preventDefault();
                dragDepthRef.current += 1;
                setDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
                if (dragDepthRef.current === 0) {
                  setDragging(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                dragDepthRef.current = 0;
                setDragging(false);
                acceptFile(e.dataTransfer.files?.[0]);
              }}
              className="relative flex min-h-[380px] flex-1 items-center justify-center p-4 transition-colors duration-200"
              style={{
                backgroundColor: displaySrc ? 'var(--surface-aperture)' : 'var(--surface-sunken)',
              }}
            >
              {displaySrc ? (
                <div
                  onClick={() => {
                    if (pinned !== null) setPinned(null);
                  }}
                  className="squircle-stage relative inline-block max-h-[68vh] max-w-full overflow-hidden"
                >
                  <img
                    src={displaySrc}
                    alt={
                      viewMode === 'annotated'
                        ? t('已标注的楼道照片', 'Annotated corridor photo')
                        : t('原始楼道照片', 'Original corridor photo')
                    }
                    className="block max-h-[68vh] max-w-full select-none object-contain"
                  />

                  {/* Clipped single-layer compositor spotlight + 4 calm lock-on corner reticles */}
                  {activeItem && activeIdx !== null && !busy && (
                    <SpotlightLockOverlay
                      item={activeItem}
                      index={activeIdx}
                      reducedMotion={reducedMotion}
                    />
                  )}

                  {/* Optical scan hairline while analyzing (accessible static text under reduced motion) */}
                  {busy && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35"
                    >
                      {!reducedMotion && <div className="scan-hairline" aria-hidden="true" />}
                      <div className="squircle-control border border-white/15 bg-black/70 px-3.5 py-1.5 text-[12px] font-medium text-white">
                        {t('正在识别与评估隐患…', 'Analyzing photo…')}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                  className="squircle-stage group relative flex h-full min-h-[330px] w-full max-w-[560px] cursor-pointer flex-col items-center justify-center gap-3 border border-dashed px-6 py-12 text-center transition-[transform,border-color,background-color] duration-[220ms] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
                  style={{
                    borderColor: dragging ? 'var(--sem-brand-solid)' : 'var(--border-strong)',
                    backgroundColor: dragging ? 'var(--surface-card)' : 'transparent',
                    boxShadow: dragging
                      ? 'inset 0 0 0 1px var(--sem-brand-border), var(--elev-2)'
                      : 'none',
                    transform: dragging && !reducedMotion ? 'scale(0.992)' : 'scale(1)',
                    transitionTimingFunction: 'var(--ease-settle)',
                  }}
                >
                  {/* Calm critically-damped viewfinder corner brackets (+3px outward on drag-over) */}
                  {DROPZONE_BRACKETS.map((bracket) => (
                    <span
                      key={bracket.key}
                      aria-hidden="true"
                      className={`pointer-events-none absolute h-3.5 w-3.5 transition-[transform,border-color] duration-[220ms] ${bracket.className}`}
                      style={{
                        borderColor: dragging ? 'var(--sem-brand-solid)' : 'var(--border-strong)',
                        transform:
                          dragging && !reducedMotion
                            ? `translate3d(${bracket.dx}px, ${bracket.dy}px, 0)`
                            : 'translate3d(0px, 0px, 0)',
                        transitionTimingFunction: 'var(--ease-settle)',
                      }}
                    />
                  ))}

                  <span
                    className="squircle-control flex h-12 w-12 items-center justify-center border bg-[var(--surface-card)] text-[var(--text-primary)] transition-[transform,border-color] duration-[200ms]"
                    style={{
                      borderColor: dragging ? 'var(--sem-brand-border)' : 'var(--border-subtle)',
                      transform:
                        dragging && !reducedMotion
                          ? 'translate3d(0, -2px, 0)'
                          : 'translate3d(0, 0, 0)',
                      transitionTimingFunction: 'var(--ease-settle)',
                      boxShadow: 'var(--elev-1)',
                    }}
                  >
                    <ImageUp className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </span>

                  <div className="space-y-1">
                    <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                      {dragging
                        ? t('松开即可开始分析', 'Release to analyze photo')
                        : t(
                            '拖入、点击或 Ctrl+V 粘贴楼道照片',
                            'Drop, click, or paste (Ctrl+V) a corridor photo'
                          )}
                    </p>
                    <p className="text-[12px] text-[var(--text-muted)]">
                      {t(
                        '支持 JPEG / PNG / WebP / BMP，单张不超过 15 MB',
                        'Supports JPEG, PNG, WebP, or BMP up to 15 MB'
                      )}
                    </p>
                  </div>
                </button>
              )}
            </div>

            {/* Quiet mono metadata footer */}
            {(file || result) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="max-w-[240px] truncate font-medium text-[var(--text-secondary)]">
                    {result?.filename ?? file?.name ?? t('已上传照片', 'Uploaded photo')}
                  </span>
                  {result && (
                    <>
                      <span className="opacity-40" aria-hidden="true">
                        ·
                      </span>
                      <span className="num-mono shrink-0">
                        {result.width}×{result.height} px
                      </span>
                    </>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  {pinned !== null && (
                    <button
                      type="button"
                      onClick={() => setPinned(null)}
                      className="cursor-pointer text-[11px] font-medium text-[var(--text-secondary)] underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--text-primary)]"
                    >
                      {t('取消聚焦', 'Unpin')}
                    </button>
                  )}
                  {result && file && (
                    <button
                      type="button"
                      disabled={saving || savedFor === result}
                      onClick={async () => {
                        if (isWriteLocked) return openSignIn();
                        setSaving(true);
                        try {
                          await postFeedbackPhoto(
                            file,
                            result.items
                              .filter((it) => it.category === 'flammable' || it.category === 'non_flammable')
                              .map((it) => ({ category: it.category as 'flammable' | 'non_flammable', bbox: it.bbox }))
                          );
                          setSavedFor(result);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : String(err));
                        } finally {
                          setSaving(false);
                        }
                      }}
                      title={t(
                        '标注确认无误后，把这张照片和标注存入复核数据集，用于训练下一代 A 系统',
                        'Save this photo and its labels to the review dataset for the next System A model'
                      )}
                      className="cursor-pointer rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-60"
                    >
                      {savedFor === result
                        ? t('已存入训练数据', 'Saved to training data')
                        : saving
                          ? t('保存中…', 'Saving…')
                          : t('标注无误，存为训练数据', 'Labels correct: save as training data')}
                    </button>
                  )}
                  {result && (
                    <span className="num-mono text-[var(--text-secondary)]">
                      {formatLatencyMs(result.infer_ms)}
                    </span>
                  )}
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-center gap-2 border-t px-4 py-2.5 text-[12px] font-medium"
                style={{
                  backgroundColor: TONES.danger.tint,
                  color: TONES.danger.text,
                  borderColor: TONES.danger.border,
                }}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}
          </section>

          {/* Right: Summary & Ranked Item List */}
          <aside className="flex min-w-0 flex-col gap-4">
            {!result && !busy && (
              <div className="glass-panel squircle-panel px-5 py-5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                <p className="type-micro text-[var(--text-muted)]">
                  {t('计分规则', 'SCORING MODEL')}
                </p>
                <p className="mt-1 text-[14px] font-semibold text-[var(--text-primary)]">
                  {t('火灾隐患分计算方式', 'How Hazard Score Works')}
                </p>
                <div className="squircle-card mt-3 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]">
                  <span>{t('隐患分', 'Score')} = </span>
                  <span>{t('易燃系数', 'Fuel')} × </span>
                  <span>{t('占画面%', 'Area%')} × </span>
                  <span>{t('位置系数', 'Location')} × </span>
                  <span>{t('轮次系数', 'Round')} ÷ </span>
                  <span className="num-mono font-semibold">10</span>
                </div>
                <ul className="mt-3.5 space-y-2 text-[12px]">
                  <li className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span>{t('两类与开放集系数', 'Category coefficients')}</span>
                    <span className="num-mono text-[var(--text-primary)]">2.0 / 0.2 / 1.0</span>
                  </li>
                  <li className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
                    <span>{t('出口 / 一般走廊 / 尽头', 'Exit / Corridor / End')}</span>
                    <span className="num-mono text-[var(--text-primary)]">3.0 / 2.0 / 1.0</span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span>{t('单张照片默认轮次', 'Single-photo round')}</span>
                    <span className="num-mono text-[var(--text-primary)]">R1 · ×1.0</span>
                  </li>
                </ul>
              </div>
            )}

            {summary && levelTone && result && (
              <div
                className="glass-panel squircle-panel stagger-enter overflow-hidden"
                style={{ '--stagger-i': 0 } as CSSProperties}
              >
                <div
                  className="h-[2.5px] w-full"
                  style={{ backgroundColor: levelTone.solid }}
                  aria-hidden="true"
                />

                <div className="px-5 py-4">
                  {/* Top Assessment + Sculptural Hazard Score */}
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="type-micro text-[var(--text-muted)]">
                        {t('综合评估', 'OVERALL ASSESSMENT')}
                      </p>
                      <p
                        className="mt-1 text-[21px] font-semibold tracking-[-0.02em]"
                        style={{ color: levelTone.text }}
                      >
                        {levelText}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="type-micro text-[var(--text-muted)]">
                        {t('最高隐患分', 'TOP SCORE')}
                      </p>
                      <div className="mt-0.5 flex items-baseline justify-end gap-1">
                        <AnimatedNumber
                          value={summary.max_hazard_score}
                          format={formatHazardScore}
                          variant="display"
                          className="text-[28px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]"
                        />
                        <span className="text-[11px] font-medium text-[var(--text-muted)]">
                          {t('分', 'pts')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 3-Class Counters (muted sunken at count 0; tinted ONLY when count > 0) */}
                  <div className="mt-4 grid grid-cols-3 gap-2">
                    {(['flammable', 'non_flammable', 'unknown'] as PhotoCategory[]).map((c) => {
                      const count = summary.counts[c] ?? 0;
                      const active = count > 0;
                      const tone = CATEGORY_TONE[c];
                      return (
                        <div
                          key={c}
                          className="squircle-card border px-2.5 py-2 text-center transition-colors duration-200"
                          style={
                            active
                              ? {
                                  backgroundColor: tone.tint,
                                  borderColor: tone.border,
                                }
                              : {
                                  backgroundColor: 'var(--surface-sunken)',
                                  borderColor: 'var(--border-subtle)',
                                }
                          }
                        >
                          <span
                            className="block"
                            style={{ color: active ? tone.text : 'var(--text-muted)' }}
                          >
                            <AnimatedNumber
                              value={count}
                              format={formatInteger}
                              variant="display"
                              className="text-[20px] font-semibold leading-tight"
                            />
                          </span>
                          <p
                            className="mt-0.5 truncate text-[11px] font-medium"
                            style={{ color: active ? tone.text : 'var(--text-muted)' }}
                          >
                            {categoryName(c)}
                          </p>
                        </div>
                      );
                    })}
                  </div>

                  {/* Proportional Occupancy Meter + Evacuation Cutoff Tick */}
                  <div className="mt-4">
                    <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                      <span className="text-[var(--text-secondary)]">
                        {t('物品占画面比例', 'Items Area Coverage')}
                      </span>
                      <div className="flex items-baseline gap-2">
                        <span className="num-mono font-semibold text-[var(--text-primary)]">
                          {formatOccupancyPct(summary.occupied_pct)}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {t('堵塞线', 'Cutoff')}{' '}
                          <span className="num-mono">
                            {summary.obstruction_threshold_pct.toFixed(0)}%
                          </span>
                        </span>
                      </div>
                    </div>
                    <div className="relative mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-sunken)]">
                      <div
                        className="h-full w-full origin-left rounded-full transition-transform duration-[240ms]"
                        style={{
                          transform: `scaleX(${Math.max(0, Math.min(1, summary.occupied_pct / 100))})`,
                          transitionTimingFunction: 'var(--ease-settle)',
                          backgroundColor: summary.obstruction
                            ? TONES.danger.solid
                            : 'var(--action-primary-bg)',
                        }}
                      />
                      <span
                        aria-hidden="true"
                        title={t(
                          `堵塞阈值 ${summary.obstruction_threshold_pct.toFixed(0)}%`,
                          `Obstruction cutoff ${summary.obstruction_threshold_pct.toFixed(0)}%`
                        )}
                        className="pointer-events-none absolute top-0 bottom-0 w-[1.5px]"
                        style={{
                          left: `${Math.min(98, summary.obstruction_threshold_pct)}%`,
                          backgroundColor: TONES.danger.solid,
                        }}
                      />
                    </div>
                  </div>

                  {/* Editorial Key-Value Strip (never wrap prose <dl> in .num-mono) */}
                  <dl className="mt-3.5 grid grid-cols-3 divide-x divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] py-2.5 text-center">
                    <div className="px-2">
                      <dt className="text-[10.5px] text-[var(--text-muted)]">
                        {t('总隐患分', 'Total')}
                      </dt>
                      <dd className="mt-0.5">
                        <AnimatedNumber
                          value={summary.total_hazard_score}
                          format={formatHazardScore}
                          variant="mono"
                          className="text-[13px] font-semibold text-[var(--text-primary)]"
                        />
                      </dd>
                    </div>
                    <div className="px-2">
                      <dt className="text-[10.5px] text-[var(--text-muted)]">
                        {t('位置系数', 'Location')}
                      </dt>
                      <dd className="num-mono mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        ×{result.location_coeff.toFixed(1)}
                      </dd>
                    </div>
                    <div className="px-2">
                      <dt className="text-[10.5px] text-[var(--text-muted)]">
                        {t('推理耗时', 'Latency')}
                      </dt>
                      <dd className="num-mono mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]">
                        {formatLatencyMs(result.infer_ms)}
                      </dd>
                    </div>
                  </dl>

                  {/* Calm Left-Rail Notices */}
                  <div className="mt-3 flex flex-col gap-1.5">
                    {summary.obstruction && (
                      <NoticeStrip
                        tone="danger"
                        icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {t(
                          `堵塞通道：存在物品占画面 ≥ ${summary.obstruction_threshold_pct.toFixed(0)}%，建议优先清理`,
                          `Obstruction: an item covers ≥ ${summary.obstruction_threshold_pct.toFixed(0)}% of the photo — clear it first`
                        )}
                      </NoticeStrip>
                    )}

                    {summary.needs_human && (
                      <NoticeStrip
                        tone="warn"
                        icon={<HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {t(
                          '存在认不出的物品，需人工确认是否易燃',
                          'Some items are unknown — confirm whether they are flammable'
                        )}
                      </NoticeStrip>
                    )}

                    {result.people_excluded > 0 && (
                      <NoticeStrip
                        tone="info"
                        icon={<Users className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {result.people_excluded === 1
                          ? t('识别到 1 名行人，已排除计分', '1 person detected (excluded from score)')
                          : t(
                              `识别到 ${result.people_excluded} 名行人，已排除计分`,
                              `${result.people_excluded} people detected (excluded from score)`
                            )}
                      </NoticeStrip>
                    )}

                    {result.is_simulated && (
                      <NoticeStrip
                        tone="review"
                        icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {t(
                          '集成仿真检测器，结果仅验证流程（非真实模型准确率）',
                          'Simulated detector — pipeline preview only (not real model accuracy)'
                        )}
                      </NoticeStrip>
                    )}

                    {summary.item_count === 0 && (
                      <NoticeStrip
                        tone="clear"
                        icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        {t('未识别到堆放物，通道畅通', 'No stored items detected — corridor clear')}
                      </NoticeStrip>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Ranked Detected Items List */}
            {result && result.items.length > 0 && (
              <div className="glass-panel squircle-panel overflow-hidden">
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
                  <p className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {t('物品清单（按隐患分排序）', 'Detected Items (Ranked)')}
                  </p>
                  <span className="num-mono rounded-full bg-[var(--surface-sunken)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    {result.items.length}
                  </span>
                </div>

                <ul className="apple-scroll-clean max-h-[48vh] divide-y divide-[var(--border-subtle)] overflow-y-auto">
                  {result.items.map((it, i) => {
                    const tone = CATEGORY_TONE[it.category];
                    const isActive = activeIdx === i;
                    const isPinned = pinned === i;
                    const isExpanded = expandedFormula === i;
                    // The image only says flammable / non-flammable; the list names the object.
                    const displayLabel = it.item
                      ? t(it.item_zh || it.item, it.item)
                      : normalizeItemSublabel(it.label, it.category);

                    return (
                      <li
                        key={`${i}-${it.bbox.join(',')}`}
                        onMouseEnter={() => setHovered(i)}
                        onMouseLeave={() => setHovered((h) => (h === i ? null : h))}
                        onFocus={() => setHovered(i)}
                        onBlur={() => setHovered((h) => (h === i ? null : h))}
                        onClick={() => setPinned((p) => (p === i ? null : i))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPinned((p) => (p === i ? null : i));
                          }
                        }}
                        tabIndex={0}
                        className="stagger-enter relative cursor-pointer px-4 py-2.5 outline-none transition-colors duration-150 focus-visible:bg-[var(--surface-control)]"
                        style={
                          {
                            '--stagger-i': Math.min(i + 1, 8),
                            backgroundColor: isActive ? 'var(--surface-control)' : undefined,
                          } as CSSProperties
                        }
                      >
                        <span
                          aria-hidden="true"
                          className="absolute top-0 bottom-0 left-0 w-[2.5px] transition-opacity duration-150"
                          style={{
                            backgroundColor: it.obstruction ? TONES.danger.solid : tone.solid,
                            opacity: isActive || i === 0 ? 1 : 0.35,
                          }}
                        />

                        <div className="flex items-center justify-between gap-2 pl-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="num-mono w-5 shrink-0 text-[11px] font-semibold text-[var(--text-muted)]">
                              #{String(i + 1).padStart(2, '0')}
                            </span>
                            <span
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                              style={{
                                backgroundColor: tone.tint,
                                color: tone.text,
                                borderColor: tone.border,
                              }}
                            >
                              <CategoryIcon category={it.category} />
                              <span>{categoryName(it.category)}</span>
                            </span>
                            {displayLabel && (
                              <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
                                {displayLabel}
                              </span>
                            )}
                            {it.obstruction && (
                              <span
                                className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold"
                                style={{
                                  backgroundColor: TONES.danger.tint,
                                  color: TONES.danger.text,
                                  borderColor: TONES.danger.border,
                                }}
                              >
                                {t('堵塞', 'Blocking')}
                              </span>
                            )}
                            {isPinned && (
                              <Pin
                                className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                                strokeWidth={2}
                                aria-label={t('已聚焦', 'Pinned')}
                              />
                            )}
                          </div>

                          <div className="flex shrink-0 items-baseline gap-0.5">
                            <AnimatedNumber
                              value={it.hazard_score}
                              format={formatHazardScore}
                              variant="display"
                              className="text-[19px] font-bold tracking-[-0.02em] text-[var(--text-primary)]"
                            />
                            <span className="text-[10.5px] text-[var(--text-muted)]">
                              {t('分', 'pts')}
                            </span>
                          </div>
                        </div>

                        <div className="mt-1.5 flex items-center justify-between gap-2 pl-7 text-[11px] text-[var(--text-muted)]">
                          <div className="flex items-center gap-2.5">
                            <span>
                              {t('占画面', 'Area')}{' '}
                              <span className="num-mono font-medium text-[var(--text-secondary)]">
                                {formatOccupancyPct(it.occupancy_pct)}
                              </span>
                            </span>
                            <span className="opacity-40" aria-hidden="true">
                              ·
                            </span>
                            <span>
                              {t('置信度', 'Conf')}{' '}
                              <span className="num-mono font-medium text-[var(--text-secondary)]">
                                {(it.confidence * 100).toFixed(0)}%
                              </span>
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedFormula((cur) => (cur === i ? null : i));
                            }}
                            aria-expanded={isExpanded}
                            className="squircle-xs inline-flex cursor-pointer items-center gap-0.5 px-1 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
                          >
                            <span>{t('公式', 'Formula')}</span>
                            <ChevronDown
                              className="h-3 w-3 transition-transform duration-[200ms]"
                              style={{
                                transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                                transitionTimingFunction: 'var(--ease-settle)',
                              }}
                              aria-hidden="true"
                            />
                          </button>
                        </div>

                        <Collapsible open={isExpanded}>
                          <div className="squircle-xs mt-2 ml-7 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
                            <span className="num-mono">
                              {it.flammable_coeff.toFixed(1)} × {it.occupancy_pct.toFixed(1)}% ×{' '}
                              {it.location_coeff.toFixed(1)} × {it.round_coeff.toFixed(1)} ÷ 10 ={' '}
                              <strong className="font-semibold text-[var(--text-primary)]">
                                {formatHazardScore(it.hazard_score)}
                              </strong>
                            </span>
                          </div>
                        </Collapsible>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {result && (
              <p className="px-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                {t(
                  '说明：单张照片默认按第 1 轮计分，“连续 2 轮且超过 6 分当场响铃”仅在实时巡查中启用；堵塞判定沿用实时巡查阈值（出口/楼梯口 15%、走廊 30%）。',
                  'Note: single photos count as Round 1 — the “≥2 rounds & score > 6 chime” applies to live patrol only. Obstruction uses the same area cutoffs (15% at exits/stairwells, 30% in corridors).'
                )}
              </p>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}

function NoticeStrip({
  tone,
  icon,
  children,
}: {
  tone: 'danger' | 'warn' | 'info' | 'clear' | 'review';
  icon: ReactNode;
  children: ReactNode;
}) {
  const palette = TONES[tone];
  return (
    <div
      className="squircle-xs flex items-start gap-2 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)]"
      style={{
        borderLeftWidth: '2.5px',
        borderLeftColor: palette.solid,
      }}
    >
      <span className="mt-0.5 shrink-0" style={{ color: palette.text }}>
        {icon}
      </span>
      <span className="leading-snug">{children}</span>
    </div>
  );
}

export default PhotoAnalysisPage;
