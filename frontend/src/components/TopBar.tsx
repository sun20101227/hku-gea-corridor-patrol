import { memo, useMemo } from 'react';
import { ImageUp, Moon, Presentation, Sun, Volume2, VolumeX } from 'lucide-react';
import { formatFps, formatLatencyMs, useLocale, type Locale } from '../i18n';
import type { ConnectionMode, SentinelState } from '../types/sentinel';
import { AdminAuthButton } from './AdminAuth';
import { SegmentedControl, type SegmentedOption } from './ui';

export interface TopBarProps {
  data: SentinelState;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  projectorMode: boolean;
  onToggleProjector: () => void;
  soundMuted?: boolean;
  onToggleSoundMuted?: () => void;
}

interface ConnectionStyleMeta {
  zh: string;
  en: string;
  zhTip: string;
  enTip: string;
  dot: string;
  tint: string;
  border: string;
  text: string;
  beacon: boolean;
}

const CONNECTION_META: Record<ConnectionMode, ConnectionStyleMeta> = {
  live_hardware: {
    zh: '实机硬件',
    en: 'LIVE',
    zhTip: '实时摄像头与 Raspberry Pi 5 实机输入',
    enTip: 'Live camera & Raspberry Pi 5 hardware input',
    dot: 'var(--sem-clear-solid)',
    tint: 'var(--sem-clear-tint)',
    border: 'var(--sem-clear-border)',
    text: 'var(--sem-clear-text)',
    beacon: true,
  },
  backend_sim: {
    zh: '后端集成仿真',
    en: 'BACKEND SIM',
    zhTip: '后端集成仿真（仅验证流程，不代表真实模型准确率）',
    enTip: 'Backend Integration Sim (pipeline flow only — not real model accuracy)',
    dot: 'var(--sem-brand-solid)',
    tint: 'var(--sem-brand-tint)',
    border: 'var(--sem-brand-border)',
    text: 'var(--sem-brand-text)',
    beacon: false,
  },
  standalone_demo: {
    zh: '离线集成仿真',
    en: 'OFFLINE SIM',
    zhTip: '浏览器离线集成仿真（仅演示流程，不代表真实模型准确率）',
    enTip: 'Offline Integration Sim (browser flow preview — not real model accuracy)',
    dot: 'var(--sem-review-solid)',
    tint: 'var(--sem-review-tint)',
    border: 'var(--sem-review-border)',
    text: 'var(--sem-review-text)',
    beacon: false,
  },
};

function SentinelLogo({ isAlert }: { isAlert: boolean }) {
  return (
    <div
      className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] transition-colors duration-200"
      style={{
        backgroundColor: isAlert ? 'var(--sem-danger-solid)' : 'var(--sem-brand-solid)',
        boxShadow: 'var(--elev-1)',
      }}
      aria-hidden="true"
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle
          cx="12"
          cy="12"
          r="7.4"
          stroke="white"
          strokeOpacity="0.94"
          strokeWidth="1.7"
        />
        <path
          d="M12 2.4V4.8M12 19.2V21.6M2.4 12H4.8M19.2 12H21.6"
          stroke="white"
          strokeOpacity="0.8"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="2.5" fill="white" />
      </svg>
    </div>
  );
}

const LOCALE_OPTIONS: ReadonlyArray<SegmentedOption<Locale>> = [
  { value: 'zh', label: '中', ariaLabel: '简体中文', title: '简体中文 (L)' },
  { value: 'en', label: 'EN', ariaLabel: 'English', title: 'English (L)' },
];

export const TopBar = memo(function TopBar({
  data,
  theme,
  onToggleTheme,
  projectorMode,
  onToggleProjector,
  soundMuted = false,
  onToggleSoundMuted,
}: TopBarProps) {
  const { locale, setLocale, t } = useLocale();

  const conn = CONNECTION_META[data.connection] ?? CONNECTION_META.standalone_demo;
  const connLabel = t(conn.zh, conn.en);

  const soundAlertActive = Boolean(data.sound_alert_active);
  const activeCleanupItems = (data.cleanup_queue ?? []).filter(
    (item) => item.review_status === 'pending' || item.review_status === 'confirm_correct'
  );
  const topActiveHazardScore = activeCleanupItems.reduce(
    (max, item) => Math.max(max, item.hazard_score),
    0
  );
  const hasActiveObstruction = activeCleanupItems.some((item) =>
    item.flags.includes('exit_obstruction')
  );
  const isHighRiskAlert =
    soundAlertActive ||
    topActiveHazardScore > 6.0 ||
    hasActiveObstruction ||
    (data.priority === 'P1_FLAMMABLE' && data.v3_state !== 'CLEAR');

  const fpsText = formatFps(data.fps);
  const latencyText = formatLatencyMs(data.latency_ms);
  const highLatency = Number.isFinite(data.latency_ms) && data.latency_ms > 180;

  const chimeActive = soundAlertActive && !soundMuted;

  const chimeStyle = useMemo(
    () =>
      chimeActive
        ? {
            backgroundColor: 'var(--sem-danger-tint)',
            border: '1px solid var(--sem-danger-border)',
            color: 'var(--sem-danger-text)',
          }
        : undefined,
    [chimeActive]
  );

  const stageStyle = useMemo(
    () =>
      projectorMode
        ? {
            backgroundColor: 'var(--sem-brand-solid)',
            color: '#ffffff',
          }
        : undefined,
    [projectorMode]
  );

  return (
    <header className="glass-toolbar sticky top-0 z-40 w-full">
      <div
        className={`mx-auto flex h-12 items-center justify-between gap-2 px-3 sm:px-5 lg:px-8 ${
          projectorMode ? 'max-w-[1640px]' : 'max-w-[1520px]'
        }`}
      >
        {/* Left: Brand emblem & monster maker identity (subtitle hidden below xl) */}
        <div className="flex min-w-0 items-center gap-2">
          <SentinelLogo isAlert={isHighRiskAlert} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-[14px] font-semibold leading-tight tracking-[-0.025em] text-[var(--text-primary)]">
                {t('楼道易燃物巡检', 'Corridor Flammable Patrol')}
              </h1>
              <span className="hidden shrink-0 rounded-full bg-[var(--surface-control)] px-2 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)] xl:inline-flex">
                monster maker
              </span>
            </div>
            <p className="hidden truncate text-[11px] font-normal leading-tight text-[var(--text-secondary)] xl:block">
              {t(
                'HKU GEA · 历史自适应隐患分级巡查台',
                'HKU GEA · History-Driven Hazard Patrol Console'
              )}
            </p>
          </div>
        </div>

        {/* Right: Provenance + FPS/ms, 中|EN SegmentedControl, AdminAuth, Chime, Stage & Theme */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Connection Provenance Pill */}
          <div
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-semibold tracking-[0.03em] sm:px-2.5"
            style={{
              backgroundColor: conn.tint,
              border: `1px solid ${conn.border}`,
              color: conn.text,
            }}
            title={t(conn.zhTip, conn.enTip)}
          >
            <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
              {conn.beacon && (
                <span
                  className="animate-sentinel-beacon absolute inline-flex h-full w-full rounded-full"
                  style={{ backgroundColor: conn.dot }}
                />
              )}
              <span
                className="relative inline-flex h-2 w-2 rounded-full"
                style={{ backgroundColor: conn.dot }}
              />
            </span>
            <span className="hidden whitespace-nowrap sm:inline">{connLabel}</span>
          </div>

          {/* Live FPS & Inference Latency Chip */}
          <div
            className="telemetry-num hairline-border hidden h-8 shrink-0 items-center gap-2 rounded-full bg-[var(--surface-control)] px-2.5 text-[11.5px] text-[var(--text-secondary)] md:inline-flex"
            title={t(
              '实时采集帧率与视觉推理延迟',
              'Live capture frame rate & vision inference latency'
            )}
          >
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: 'var(--sem-clear-solid)' }}
              />
              <span className="font-medium text-[var(--text-primary)]">{fpsText}</span>
            </span>
            <span className="h-3 w-px bg-[var(--border-strong)]" aria-hidden="true" />
            <span
              className="font-medium"
              style={{
                color: highLatency ? 'var(--sem-warn-text)' : 'var(--text-primary)',
              }}
            >
              {latencyText}
            </span>
          </div>

          {/* Sliding-Thumb Language Switcher */}
          <SegmentedControl<Locale>
            value={locale}
            options={LOCALE_OPTIONS}
            onChange={setLocale}
            size="sm"
            role="radiogroup"
            ariaLabel={t('界面语言切换', 'Interface language')}
            title={t('切换中英文界面 (L)', 'Switch language (L)')}
          />

          {/* Admin Sign-In Pill (portaled modal via ModalShell) */}
          <AdminAuthButton enabled={data.connection !== 'standalone_demo'} />

          {/* Local Alert Chime Toggle (compositor-only ::after pulse ring) */}
          {onToggleSoundMuted && (
            <button
              type="button"
              onClick={onToggleSoundMuted}
              aria-pressed={soundMuted}
              aria-label={
                soundMuted
                  ? t('开启当场响铃提醒 (M)', 'Unmute alert chime (M)')
                  : t('静音当场响铃提醒 (M)', 'Mute alert chime (M)')
              }
              title={
                soundMuted
                  ? t(
                      '响铃提醒已静音 · 点击开启 (M)',
                      'Alert chime muted · Click to unmute (M)'
                    )
                  : soundAlertActive
                    ? t(
                        '连续 ≥2 轮且隐患分 > 6 · 当场响铃中 (M 静音)',
                        '≥2 rounds & score > 6 · Alert chime active (M to mute)'
                      )
                    : t(
                        '当场响铃提醒已就绪（连续 ≥2 轮且分 > 6 触发 · M 静音）',
                        'Alert chime ready (rings at ≥2 rounds & score > 6 · M to mute)'
                      )
              }
              className={`motion-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] lg:w-auto lg:px-2.5 ${
                chimeActive
                  ? 'animate-sentinel-chime'
                  : `bg-[var(--surface-control)] hover:bg-[var(--surface-control-hover)] ${
                      soundMuted ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                    }`
              }`}
              style={chimeStyle}
            >
              {soundMuted ? (
                <VolumeX className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              )}
              <span className="hidden lg:inline">
                {soundMuted
                  ? t('已静音', 'Muted')
                  : soundAlertActive
                    ? t('响铃提醒', 'Chime On')
                    : t('响铃', 'Chime')}
              </span>
            </button>
          )}

          {/* Stand-alone photo analysis page (independent of live patrol) */}
          <a
            href="#/analyze"
            title={t('上传照片分析隐患', 'Upload a photo for hazard analysis')}
            aria-label={t('照片分析', 'Photo Analysis')}
            className="motion-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--surface-control)] text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] sm:w-auto sm:px-2.5"
          >
            <ImageUp className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span className="hidden sm:inline">{t('照片分析', 'Photo')}</span>
          </a>

          {/* Stage Presentation Mode Toggle */}
          <button
            type="button"
            onClick={onToggleProjector}
            aria-pressed={projectorMode}
            aria-label={
              projectorMode
                ? t('退出大屏模式 (P)', 'Exit Stage Mode (P)')
                : t('开启演讲大屏模式 (P)', 'Enable Stage Mode (P)')
            }
            title={t('切换演讲大屏模式 (P)', 'Toggle Stage Mode (P)')}
            className={`motion-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)] sm:w-auto sm:px-2.5 ${
              projectorMode
                ? 'hover:brightness-105'
                : 'bg-[var(--surface-control)] text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)]'
            }`}
            style={stageStyle}
          >
            <Presentation className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span className="hidden sm:inline">
              {projectorMode ? t('大屏已开', 'Stage On') : t('演讲大屏', 'Stage')}
            </span>
          </button>

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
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
            className="motion-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-control)] text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-brand-solid)]"
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
});

export default TopBar;
