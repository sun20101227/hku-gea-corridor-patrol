import { memo, useCallback, useId, useMemo, type MouseEvent } from 'react';
import { ImageUp, Presentation, Radio, Siren, Volume2, VolumeX } from 'lucide-react';
import { formatFps, formatLatencyMs, useLocale, type Locale } from '../i18n';
import type { ConnectionMode, SentinelState } from '../types/sentinel';
import { AdminAuthButton } from './AdminAuth';
import { KitGlass, SegmentedControl, type SegmentedOption } from './ui';

export interface TopBarProps {
  data: SentinelState;
  theme: 'dark' | 'light';
  onToggleTheme: (e?: MouseEvent<HTMLButtonElement>) => void;
  projectorMode: boolean;
  onToggleProjector: () => void;
  soundMuted?: boolean;
  onToggleSoundMuted?: () => void;
  /** Play the alarm siren now (manual test / to get attention). */
  onPlayAlarm?: () => void;
}

type WorkspaceRoute = 'patrol' | 'analyze';

interface ConnectionStyleMeta {
  zh: string;
  en: string;
  zhTip: string;
  enTip: string;
  dot: string;
  beacon: boolean;
}

const CONNECTION_META: Record<ConnectionMode, ConnectionStyleMeta> = {
  live_hardware: {
    zh: '实机硬件',
    en: 'Live',
    zhTip: '实时摄像头与 Raspberry Pi 5 实机输入',
    enTip: 'Live camera & Raspberry Pi 5 hardware input',
    dot: 'var(--sem-clear-solid)',
    beacon: true,
  },
  backend_sim: {
    zh: '后端仿真',
    en: 'Backend Sim',
    zhTip: '后端集成仿真（仅验证流程，不代表真实模型准确率）',
    enTip: 'Backend Integration Sim (pipeline flow only — not real model accuracy)',
    dot: 'var(--sem-review-solid)',
    beacon: false,
  },
  standalone_demo: {
    zh: '离线仿真',
    en: 'Offline Sim',
    zhTip: '浏览器离线集成仿真（仅演示流程，不代表真实模型准确率）',
    enTip: 'Offline Integration Sim (browser flow preview — not real model accuracy)',
    dot: 'var(--sem-review-solid)',
    beacon: false,
  },
};

/**
 * Mathematical Apple continuous squircle emblem in machined obsidian ink.
 * Never floods crimson — signals active fire hazards solely via a precision corner LED.
 */
function SentinelLogo({ isAlert }: { isAlert: boolean }) {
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
      {isAlert && (
        <span
          className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] rounded-full ring-[1.5px] ring-[var(--surface-canvas)]"
          style={{ backgroundColor: 'var(--sem-danger-solid)' }}
        />
      )}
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
  onPlayAlarm,
}: TopBarProps) {
  const { locale, setLocale, t } = useLocale();
  const themeMaskId = useId();

  const conn = CONNECTION_META[data.connection] ?? CONNECTION_META.standalone_demo;
  const connLabel = t(conn.zh, conn.en);

  const soundAlertActive = Boolean(data.sound_alert_active);
  const isHighRiskAlert = useMemo(() => {
    if (soundAlertActive) return true;
    const queue = data.cleanup_queue ?? [];
    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      if (item.review_status !== 'pending' && item.review_status !== 'confirm_correct') continue;
      if (item.hazard_score > 6.0 || item.flags.includes('exit_obstruction')) {
        return true;
      }
    }
    return data.priority === 'P1_FLAMMABLE' && data.v3_state !== 'CLEAR';
  }, [soundAlertActive, data.cleanup_queue, data.priority, data.v3_state]);

  const fpsText = formatFps(data.fps);
  const latencyText = formatLatencyMs(data.latency_ms);
  const highLatency = Number.isFinite(data.latency_ms) && data.latency_ms > 180;

  const chimeActive = soundAlertActive && !soundMuted;

  const workspaceOptions = useMemo<ReadonlyArray<SegmentedOption<WorkspaceRoute>>>(
    () => [
      {
        value: 'patrol',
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

  const warmPhotoAnalysisChunk = useCallback(() => {
    void import('./PhotoAnalysisPage').catch(() => {});
  }, []);

  const handleWorkspaceChange = useCallback((next: WorkspaceRoute) => {
    if (next === 'analyze') {
      window.location.hash = '#/analyze';
    } else if (window.location.hash && window.location.hash !== '#/') {
      window.location.hash = '#/';
    }
  }, []);

  const chimeStyle = useMemo(
    () =>
      chimeActive
        ? {
            backgroundColor: 'var(--sem-danger-solid)',
            color: '#ffffff',
          }
        : undefined,
    [chimeActive]
  );

  return (
    <header className="glass-toolbar sticky top-0 z-40 w-full">
      <div className="relative z-10 mx-auto flex h-[52px] max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-5 lg:px-6">
        {/* Left: True Apple Squircle Emblem + Single-Axis 15px Title + Workspace Switcher */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <SentinelLogo isAlert={isHighRiskAlert} />
            <h1 className="truncate text-[15px] font-semibold leading-none tracking-[-0.025em] text-[var(--text-primary)]">
              Burn List
            </h1>
            <span className="hidden shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)]/60 px-2.5 py-0.5 text-[10.5px] font-medium tracking-[0.01em] text-[var(--text-secondary)] shadow-[inset_0_1px_0.5px_var(--glass-rim-top)] xl:inline-flex">
              monster maker
            </span>
          </div>

          <div
            className="shrink-0"
            onPointerEnter={warmPhotoAnalysisChunk}
            onFocus={warmPhotoAnalysisChunk}
          >
            <SegmentedControl<WorkspaceRoute>
              value="patrol"
              options={workspaceOptions}
              onChange={handleWorkspaceChange}
              variant="glass"
              size="sm"
              role="tablist"
              ariaLabel={t('工作区切换', 'Workspace navigation')}
            />
          </div>
        </div>

        {/* Right: Floating Liquid Glass Provenance, FPS|ms, 中|EN, Admin, Chime, Stage & Theme */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Floating Liquid Glass Connection Provenance Pill */}
          <div
            data-glass="regular"
            data-glass-host=""
            className="relative inline-flex h-8 shrink-0 items-center rounded-full text-[11.5px] font-medium text-[var(--text-secondary)]"
            title={t(conn.zhTip, conn.enTip)}
          >
            <KitGlass kind="control" swell={false} pull={false} />
            <span className="relative z-10 inline-flex items-center gap-1.5 px-2.5">
              <span className="relative flex h-1.5 w-1.5 shrink-0 items-center justify-center">
                {conn.beacon && !chimeActive && (
                  <span
                    className="animate-sentinel-beacon absolute inline-flex h-full w-full rounded-full"
                    style={{ backgroundColor: conn.dot }}
                  />
                )}
                <span
                  className="relative inline-flex h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: conn.dot }}
                />
              </span>
              <span className="hidden whitespace-nowrap lg:inline">{connLabel}</span>
            </span>
          </div>

          {/* Floating Liquid Glass FPS & Latency Readout Pill (.num-mono strictly on ASCII leaves) */}
          <div
            data-glass="regular"
            data-glass-host=""
            className="relative hidden h-8 shrink-0 items-center rounded-full text-[11.5px] text-[var(--text-secondary)] lg:inline-flex"
            title={t(
              '实时采集帧率与视觉推理延迟',
              'Live capture frame rate & vision inference latency'
            )}
          >
            <KitGlass kind="control" swell={false} pull={false} />
            <span className="relative z-10 inline-flex items-center gap-2 px-2.5">
              <span className="num-mono font-medium text-[var(--text-primary)]">{fpsText}</span>
              <span className="h-3 w-px bg-[var(--border-strong)]" aria-hidden="true" />
              <span
                className="num-mono font-medium"
                style={{
                  color: highLatency ? 'var(--sem-warn-text)' : 'var(--text-primary)',
                }}
              >
                {latencyText}
              </span>
            </span>
          </div>

          {/* Sliding Liquid Glass Language Switcher */}
          <SegmentedControl<Locale>
            value={locale}
            options={LOCALE_OPTIONS}
            onChange={setLocale}
            variant="glass"
            size="sm"
            role="radiogroup"
            ariaLabel={t('界面语言切换', 'Interface language')}
            title={t('切换中英文界面 (L)', 'Switch language (L)')}
          />

          {/* Admin Sign-In Pill (floating Liquid Glass pill + portaled ModalShell) */}
          <AdminAuthButton enabled={data.connection !== 'standalone_demo'} />

          {/* Local Alert Chime Floating Liquid Glass Pill */}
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
              data-glass={chimeActive ? 'tinted' : 'regular'}
              data-glass-host=""
              className={`relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full text-[12px] font-medium focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] xl:w-auto ${
                chimeActive
                  ? 'animate-sentinel-chime'
                  : soundMuted
                    ? 'text-[var(--text-muted)]'
                    : 'text-[var(--text-primary)]'
              }`}
              style={chimeStyle}
            >
              <KitGlass kind={chimeActive ? 'accent' : 'control'} />
              <span className="relative z-10 inline-flex items-center justify-center gap-1.5 xl:px-2.5">
                {soundMuted ? (
                  <VolumeX className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                )}
                <span className="hidden xl:inline">
                  {soundMuted
                    ? t('已静音', 'Muted')
                    : soundAlertActive
                      ? t('响铃提醒', 'Chime On')
                      : t('响铃', 'Chime')}
                </span>
              </span>
            </button>
          )}

          {/* Manual alarm: plays the siren once, even when the automatic chime is muted */}
          {onPlayAlarm && (
            <button
              type="button"
              onClick={onPlayAlarm}
              aria-label={t('播放报警', 'Play alarm')}
              title={t('手动播放一次报警声（静音时也会响）', 'Play the alarm siren once (even when muted)')}
              data-glass="regular"
              data-glass-host=""
              className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full text-[12px] font-medium text-[var(--sem-danger-text,#C9302C)] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] xl:w-auto"
            >
              <KitGlass kind="control" />
              <span className="relative z-10 inline-flex items-center justify-center gap-1.5 xl:px-2.5">
                <Siren className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                <span className="hidden xl:inline">{t('播放报警', 'Alarm')}</span>
              </span>
            </button>
          )}

          {/* Stage Presentation Mode Floating Liquid Glass Pill (keeps KitGlass mounted — zero WebGL teardown on toggle) */}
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
            data-glass="regular"
            data-glass-host=""
            className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full text-[12px] font-medium focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] sm:w-auto"
          >
            <KitGlass kind="control" />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-[1px] z-[5] rounded-full"
              style={{
                backgroundColor: 'var(--action-primary-bg)',
                opacity: projectorMode ? 1 : 0,
              }}
            />
            <span
              className="relative z-10 inline-flex items-center justify-center gap-1.5 sm:px-2.5"
              style={{
                color: projectorMode ? 'var(--action-primary-fg)' : 'var(--text-primary)',
              }}
            >
              <Presentation className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="hidden sm:inline">
                {projectorMode ? t('大屏已开', 'Stage On') : t('演讲大屏', 'Stage')}
              </span>
            </span>
          </button>

          {/* Theme Toggle Floating Liquid Glass Orb — Sun Rays Retract / Crescent Moon Bite Mask */}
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
            data-glass="regular"
            data-glass-host=""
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
  );
});

export default TopBar;
