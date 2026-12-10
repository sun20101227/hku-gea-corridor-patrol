import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type Locale = 'zh' | 'en';

export interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (zh: string, en: string) => string;
  spotLabel: (rawName: string) => string;
}

export interface BackendErrorLike {
  status?: number;
  code?: string;
  message?: string;
  retryAfter?: number;
}

const STORAGE_KEY = 'sentinel-locale';
const LOCALE_FADE_OUT_MS = 150; // keep in step with index.css [data-locale-swap]
const LOCALE_FADE_IN_MS = 280;
const CJK_REGEX = /[\u4e00-\u9fff]/;

const KNOWN_SPOT_TRANSLATIONS: ReadonlyArray<{ zh: string; en: string; aliases: string[] }> = [
  {
    zh: '楼梯口',
    en: 'Stairwell',
    aliases: ['stairwell', 'stairwell entry', '楼梯口', '楼梯间'],
  },
  {
    zh: '出口门前',
    en: 'Fire Exit',
    aliases: ['fire exit', 'fire exit door', 'exit door', '出口门前', '安全出口'],
  },
  {
    zh: '走廊尽头',
    en: 'Corridor End',
    aliases: ['corridor end', 'hallway end', '走廊尽头', '通道尽头'],
  },
  {
    zh: '电梯前室',
    en: 'Elevator Lobby',
    aliases: ['elevator lobby', 'lift lobby', '电梯前室', '电梯厅'],
  },
  {
    zh: '未知点位',
    en: 'Unknown Spot',
    aliases: ['unknown spot', 'unknown_spot', '未知点位', '未知位置', '不认识这个地方'],
  },
];

function readInitialLocale(): Locale {
  if (typeof window === 'undefined') {
    return 'zh';
  }
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
  return 'zh';
}

export function formatSpotLabel(rawName: string, locale: Locale): string {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return rawName;
  }

  // Split bilingual labels on ASCII or full-width slash
  if (trimmed.includes('/') || trimmed.includes('／')) {
    const parts = trimmed
      .split(/[/／]/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length >= 2) {
      if (locale === 'zh') {
        const zhPart = parts.find((part) => CJK_REGEX.test(part));
        if (zhPart) return zhPart;
      } else {
        const enPart = parts.find((part) => !CJK_REGEX.test(part));
        if (enPart) return enPart;
      }
    }
  }

  // Known single-language spot names (prevents cross-locale leaks when backend sends 1 language)
  const lower = trimmed.toLowerCase();
  const known = KNOWN_SPOT_TRANSLATIONS.find((entry) =>
    entry.aliases.some((alias) => alias === lower || alias === trimmed)
  );
  if (known) {
    return locale === 'zh' ? known.zh : known.en;
  }

  // Custom single-language spot fallback without cross-locale script leak
  if (locale === 'en' && CJK_REGEX.test(trimmed)) {
    const asciiOnly = trimmed
      .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return asciiOnly.length > 0 ? asciiOnly : 'Corridor Spot';
  }

  return trimmed;
}

export function formatHostPlatform(raw: string | undefined, locale: Locale): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return locale === 'zh' ? '本地边缘主机' : 'Unknown Host';
  }

  const lower = trimmed.toLowerCase();
  const isSim =
    lower.includes('sim') ||
    lower.includes('仿真') ||
    lower.includes('模拟');

  let base: string;
  if (lower.includes('raspberry pi 5') || lower.includes('pi 5')) {
    base = 'Raspberry Pi 5';
  } else if (lower.includes('raspberry pi 4') || lower.includes('pi 4')) {
    base = 'Raspberry Pi 4';
  } else if (lower.includes('raspberry pi')) {
    base = 'Raspberry Pi';
  } else if (lower.includes('backend host')) {
    base = locale === 'zh' ? '后端主机' : 'Backend Host';
  } else if (lower.includes('windows')) {
    base = locale === 'zh' ? 'Windows 开发机' : 'Windows Dev';
  } else if (lower.includes('macos') || lower.includes('darwin')) {
    base = locale === 'zh' ? 'macOS 开发机' : 'macOS Dev';
  } else if (lower.includes('linux') && lower.includes('arm')) {
    base = 'Linux ARM64';
  } else if (lower.includes('linux')) {
    base = 'Linux';
  } else if (lower === 'sim-bus') {
    base = locale === 'zh' ? '仿真总线' : 'Sim Bus';
  } else if (
    lower === 'unknown' ||
    lower === 'unknown host' ||
    lower === 'n/a' ||
    lower === 'none' ||
    lower.includes('unknown')
  ) {
    base = locale === 'zh' ? '本地边缘主机' : 'Unknown Host';
  } else {
    base = trimmed
      .replace(/\s*[·(（]?\s*(simulated|sim|仿真|模拟)\s*[)）]?/gi, '')
      .trim();
    if (!base || base.toLowerCase() === 'unknown') {
      base = locale === 'zh' ? '本地边缘主机' : 'Unknown Host';
    }
  }

  if (isSim) {
    return locale === 'zh' ? `${base} · 集成仿真` : `${base} · Sim`;
  }
  return base;
}

export function formatHazardScore(score: number): string {
  if (!Number.isFinite(score) || score <= 0) {
    return '0.0';
  }
  return score < 1 ? score.toFixed(2) : score.toFixed(1);
}

export function formatOccupancyPct(pct: number): string {
  const safe = Number.isFinite(pct) ? Math.max(0, pct) : 0;
  return `${safe.toFixed(1)}%`;
}

export function formatFps(fps: number): string {
  const safe = Number.isFinite(fps) ? Math.max(0, fps) : 0;
  return `${safe.toFixed(1)} FPS`;
}

export function formatLatencyMs(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  return `${Math.round(safe)} ms`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatClock(iso?: string | null): string {
  if (!iso) {
    return '--:--:--';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '--:--:--';
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) {
    return '--';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '--';
  }
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function localizeMatchMethod(
  method: string | null | undefined,
  locale: Locale
): string {
  const key = (method ?? '').trim().toLowerCase();
  if (key === 'aruco') {
    return locale === 'zh' ? 'ArUco 标记' : 'ArUco Marker';
  }
  if (key === 'orb') {
    return locale === 'zh' ? 'ORB 特征匹配' : 'ORB Keypoints';
  }
  if (key === 'auto') {
    return locale === 'zh' ? '自动（ArUco / ORB）' : 'Auto (ArUco / ORB)';
  }
  if (key === 'manual') {
    return locale === 'zh' ? '手动点位' : 'Manual Spot';
  }
  if (key === 'pose') {
    return locale === 'zh' ? '云台姿态' : 'Pose';
  }
  return locale === 'zh' ? '未匹配' : 'Unmatched';
}

export function localizeQualityReason(
  reason: string | null | undefined,
  locale: Locale
): string {
  const raw = (reason ?? '').trim().toLowerCase();
  if (!raw) {
    return locale === 'zh' ? '画面质量正常' : 'Frame quality OK';
  }
  if (raw.includes('camera_disconnected') || raw.includes('disconnected')) {
    return locale === 'zh'
      ? 'USB 摄像头已断开，正在尝试重连'
      : 'USB camera disconnected — reconnecting';
  }
  if (raw.includes('occluded')) {
    return locale === 'zh'
      ? '镜头被遮挡，画面过暗或过糊'
      : 'Lens occluded — frame too dark or blurry';
  }
  if (raw.includes('too_dark') || raw.includes('low_brightness') || raw.includes('dark')) {
    return locale === 'zh'
      ? '画面过暗，低于最低亮度门槛'
      : 'Frame too dark (below brightness threshold)';
  }
  if (raw.includes('too_blurry') || raw.includes('low_sharpness') || raw.includes('blur')) {
    return locale === 'zh'
      ? '画面过糊，低于最低清晰度门槛'
      : 'Frame too blurry (below sharpness threshold)';
  }
  if (raw.includes('unknown_spot')) {
    return locale === 'zh'
      ? '当前视角未匹配到已登记点位'
      : 'View does not match any registered spot';
  }
  if (raw.includes('align') || raw.includes('misalign')) {
    return locale === 'zh'
      ? '视角偏移过大，无法与基准图对齐'
      : 'View shifted too far to align with baseline';
  }
  if (raw.includes('unstable') || raw.includes('moving')) {
    return locale === 'zh'
      ? '画面仍在晃动，等待稳定后判读'
      : 'Camera still moving — waiting for steady frame';
  }
  return locale === 'zh' ? '画面质量异常，建议人工确认' : 'Frame quality degraded — review needed';
}

export function localizeFallbackReason(
  reason: string | null | undefined,
  locale: Locale
): string {
  const raw = (reason ?? '').trim();
  if (!raw) {
    return '';
  }
  const lower = raw.toLowerCase();

  if (lower.includes('filenotfound') || lower.includes('not found') || lower.includes('no such file')) {
    return locale === 'zh'
      ? '未找到权重文件 best.pt'
      : 'Weight file best.pt not found';
  }
  if (lower.includes('ultralytics') || lower.includes('modulenotfound') || lower.includes('no module named')) {
    return locale === 'zh'
      ? '未安装 Ultralytics / PyTorch 运行环境'
      : 'Ultralytics / PyTorch runtime not installed';
  }
  if (lower.includes('class') && (lower.includes('unrecogni') || lower.includes('mismatch') || lower.includes('invalid'))) {
    return locale === 'zh'
      ? '模型类别名称与两类规范（易燃物 / 不易燃物）不匹配'
      : 'Model class names do not match the 2-class taxonomy (Flammable / Non-Flammable)';
  }
  if (lower.includes('permission')) {
    return locale === 'zh'
      ? '无权限读取模型权重文件'
      : 'Permission denied reading model weights';
  }
  if (lower.includes('cuda') || lower.includes('torch') || lower.includes('onnx')) {
    return locale === 'zh'
      ? '推理后端初始化失败'
      : 'Inference runtime failed to initialize';
  }
  return locale === 'zh'
    ? 'YOLO 模型加载失败，已暂停目标识别'
    : 'Failed to load YOLO weights — object recognition paused';
}

export function localizeBackendError(
  err: BackendErrorLike | string | null | undefined,
  locale: Locale
): string {
  if (!err) {
    return locale === 'zh' ? '操作未能完成，请重试' : 'Action could not be completed';
  }

  const status = typeof err === 'string' ? undefined : err.status;
  const code = (typeof err === 'string' ? '' : err.code ?? '').trim().toLowerCase();
  const message = (typeof err === 'string' ? err : err.message ?? '').trim();
  const lower = message.toLowerCase();
  const retryAfter = typeof err === 'string' ? undefined : err.retryAfter;

  // Auth & rate limiting
  if (code === 'rate_limited' || status === 429 || lower.includes('too many')) {
    if (typeof retryAfter === 'number' && retryAfter > 0) {
      return locale === 'zh'
        ? `尝试次数过多，请 ${retryAfter} 秒后再试`
        : `Too many attempts — try again in ${retryAfter} s`;
    }
    return locale === 'zh'
      ? '尝试次数过多，请稍后再试'
      : 'Too many attempts — try again shortly';
  }
  if (code === 'password_not_set' || lower.includes('password not set')) {
    return locale === 'zh'
      ? '尚未设置管理员密码：请在 Raspberry Pi 5 上运行 python -m backend.main --set-admin-password'
      : 'No admin password set yet: run python -m backend.main --set-admin-password on Raspberry Pi 5';
  }
  if (code === 'bad_credentials' || lower.includes('wrong username') || lower.includes('invalid credentials')) {
    return locale === 'zh' ? '用户名或密码错误' : 'Incorrect username or password';
  }
  if (status === 401 || code === 'auth_required' || code === 'unauthorized') {
    return locale === 'zh'
      ? '需要管理员登录后才能执行该操作'
      : 'Admin sign-in is required for this control';
  }

  // Real camera without a real gimbal (servo board missing): motion refused
  if (code === 'gimbal_unavailable' || lower.includes('gimbal not connected')) {
    return locale === 'zh'
      ? '云台未连接（舵机驱动板没有接上）：转动、巡查、扫描和复查都已暂停，实时识别照常'
      : 'Gimbal not connected (servo board missing): motion, patrol, scan and recheck are paused; live detection continues';
  }

  // Local-only EEPROM safety gate
  if (code === 'local_only' || (status === 403 && lower.includes('calibration'))) {
    return locale === 'zh'
      ? 'EEPROM 中点校准仅限在 Raspberry Pi 5 本机执行'
      : 'EEPROM midpoint calibration is only allowed locally on Raspberry Pi 5';
  }
  if (status === 403) {
    return locale === 'zh'
      ? '当前连接无权执行该操作'
      : 'This connection is not authorized for that action';
  }

  // Reference capture guards (409 / 422 / 503)
  if (code === 'active_hazards' || lower.includes('still tracked')) {
    return locale === 'zh'
      ? '当前点位仍有未清理物品，请先清理后再采集基准图，或填写原因强制覆盖'
      : 'Active hazards are still tracked at this spot — clear them first, or force-overwrite with a reason';
  }
  if (code === 'gimbal_moving' || lower.includes('still moving')) {
    return locale === 'zh'
      ? '云台正在转动，请等待停稳后再操作'
      : 'Gimbal is still moving — wait until it settles';
  }
  if (code === 'not_at_spot') {
    return locale === 'zh'
      ? '当前机位未对准该点位，请先切换至此点位'
      : 'Camera is not aimed at this spot — switch to the spot first';
  }
  if (code === 'pose_mismatch') {
    return locale === 'zh'
      ? '云台当前角度偏离点位预设，请先归位或保存新角度'
      : 'Gimbal pose differs from this spot preset — return to the spot or save its pose first';
  }
  if (code === 'bad_quality' || lower.includes('unusable as a reference')) {
    return locale === 'zh'
      ? '当前画面过暗或过糊，无法用作空楼道基准图'
      : 'Current frame is too dark or blurry to use as a baseline';
  }
  if (code === 'camera_disconnected' || status === 503 || lower.includes('camera is disconnected')) {
    return locale === 'zh'
      ? 'USB 摄像头已断开，暂时无法执行操作'
      : 'USB camera is disconnected — action temporarily unavailable';
  }

  // STS3215 hardware & calibration messages
  if (lower.includes('scservo_sdk') || lower.includes('serial driver') || lower.includes('not connected')) {
    return locale === 'zh'
      ? 'STS3215 串口驱动未连接，请检查 ESP32 USB 连接'
      : 'STS3215 serial driver not connected — check ESP32 USB link';
  }
  if (lower.includes('calibration cancelled') || lower.includes('exact confirmation "yes"') || lower.includes('confirm')) {
    return locale === 'zh'
      ? '已取消校准：必须输入完整大写 YES 才会写入 STS3215 EEPROM'
      : 'Calibration cancelled: exact uppercase "YES" is required before writing STS3215 EEPROM';
  }
  if (lower.includes('midpoint eeprom calibration verified') || lower.includes('calibration complete') || lower.includes('calibration readback ok')) {
    return lower.includes('simulated')
      ? locale === 'zh'
        ? '已完成中点校准校验（2048，集成仿真模式）'
        : 'Midpoint calibration verified (2048, integration sim)'
      : locale === 'zh'
        ? 'STS3215 中点校准已写入 EEPROM 并校验通过（2048）'
        : 'STS3215 midpoint written to EEPROM and verified (2048)';
  }
  if (lower.includes('not in position mode')) {
    return locale === 'zh'
      ? '舵机未处于位置模式，已中止校准'
      : 'Servo is not in position mode — calibration aborted';
  }
  if (lower.includes('not stationary')) {
    return locale === 'zh'
      ? '舵机尚未完全静止，已中止校准'
      : 'Servo is not stationary — calibration aborted';
  }
  if (code === 'calibration_rejected' || lower.includes('calibration rejected') || lower.includes('calibration request failed')) {
    return locale === 'zh'
      ? '中点校准未执行，请确认条件后重试'
      : 'Midpoint calibration was rejected — verify conditions and try again';
  }

  // Network & validation fallbacks
  if (
    code === 'network_error' ||
    status === 0 ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('abort') ||
    lower.includes('network request failed')
  ) {
    return locale === 'zh'
      ? '网络请求超时或后端服务无响应'
      : 'Network request timed out or backend unreachable';
  }
  if (status === 422) {
    return locale === 'zh'
      ? '参数超出允许范围，未保存更改'
      : 'Value outside allowed range — change not applied';
  }
  if (status === 404) {
    return locale === 'zh' ? '未找到对应目标记录' : 'Requested item was not found';
  }
  if (typeof status === 'number' && status >= 500) {
    return locale === 'zh'
      ? `后端服务异常（HTTP ${status}）`
      : `Backend server error (HTTP ${status})`;
  }

  return locale === 'zh'
    ? typeof status === 'number' && status > 0
      ? `操作未能完成（HTTP ${status}）`
      : '操作未能完成，请重试'
    : message || 'Action could not be completed';
}

const defaultContextValue: LocaleContextValue = {
  locale: 'zh',
  setLocale: () => {},
  toggleLocale: () => {},
  t: (zh: string) => zh,
  spotLabel: (rawName: string) => formatSpotLabel(rawName, 'zh'),
};

const LocaleContext = createContext<LocaleContextValue>(defaultContextValue);

export function LocaleProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;
  const morphTokenRef = useRef(0);
  const ownsMorphRef = useRef(false);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // Ignore storage write errors
    }
  }, [locale]);

  useEffect(() => {
    return () => {
      morphTokenRef.current += 1;
      if (ownsMorphRef.current && typeof document !== 'undefined') {
        ownsMorphRef.current = false;
        if (document.documentElement.dataset.pageMorph === 'locale') {
          delete document.documentElement.dataset.pageMorph;
        }
        delete document.documentElement.dataset.localeSwap;
      }
    };
  }, []);

  // Language switch: dim the page on the compositor (opacity only, so it stays smooth while the
  // main thread is busy), re-render while it is dim, then bring it back. A View Transition here
  // froze the page for ~250 ms first (full-page snapshot of video + 30 glass canvases) and then
  // played a 200 ms fade that read as an abrupt cut.
  const setLocale = useCallback((next: Locale) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      localeRef.current = next;
      setLocaleState(next);
      return;
    }
    const root = document.documentElement;
    const apply = () => {
      localeRef.current = next;
      root.lang = next === 'zh' ? 'zh-CN' : 'en';
      setLocaleState(next);
    };
    if (next === localeRef.current && !root.dataset.localeSwap) {
      return;
    }
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const busy =
      Boolean(root.dataset.themeSwitch) ||
      (Boolean(root.dataset.pageMorph) && root.dataset.pageMorph !== 'locale');
    if (prefersReduced || busy) {
      apply();
      return;
    }

    const token = ++morphTokenRef.current;
    ownsMorphRef.current = true;
    root.dataset.pageMorph = 'locale'; // also holds glass redraws until the swap is over
    root.dataset.localeSwap = 'out';
    window.setTimeout(() => {
      if (morphTokenRef.current !== token) return;
      apply();
      // Two frames after the commit the new text is laid out: fade back in.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (morphTokenRef.current !== token) return;
          root.dataset.localeSwap = 'in';
          window.setTimeout(() => {
            if (morphTokenRef.current !== token) return;
            delete root.dataset.localeSwap;
            ownsMorphRef.current = false;
            if (root.dataset.pageMorph === 'locale') delete root.dataset.pageMorph;
          }, LOCALE_FADE_IN_MS + 20);
        })
      );
    }, LOCALE_FADE_OUT_MS);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(localeRef.current === 'zh' ? 'en' : 'zh');
  }, [setLocale]);

  const t = useCallback(
    (zh: string, en: string) => (locale === 'zh' ? zh : en),
    [locale]
  );

  const spotLabel = useCallback(
    (rawName: string) => formatSpotLabel(rawName, locale),
    [locale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t,
      spotLabel,
    }),
    [locale, setLocale, toggleLocale, t, spotLabel]
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
