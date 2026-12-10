import { Crosshair, Moon, Presentation, Sun, Volume2, VolumeX } from 'lucide-react';
import { useLocale } from '../i18n';
import { AdminAuthButton } from './AdminAuth';
import type { SentinelState } from '../types/sentinel';

export interface TopBarProps {
  data: SentinelState;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  projectorMode: boolean;
  onToggleProjector: () => void;
  onOpenCalibration: () => void;
  soundMuted?: boolean;
  onToggleSoundMuted?: () => void;
}

const CONNECTION_META: Record<
  SentinelState['connection'],
  {
    zh: string;
    en: string;
    zhTip: string;
    enTip: string;
    dotColor: string;
    pillBg: string;
    pillText: string;
    beacon: boolean;
  }
> = {
  live_hardware: {
    zh: '实机硬件',
    en: 'LIVE HARDWARE',
    zhTip: '实时摄像头与边缘主机实机输入',
    enTip: 'Live camera & edge host hardware input',
    dotColor: 'var(--accent-clear)',
    pillBg: 'rgba(52, 199, 89, 0.12)',
    pillText: 'var(--accent-clear)',
    beacon: true,
  },
  backend_sim: {
    zh: '后端集成仿真',
    en: 'INTEGRATION SIM',
    zhTip: '后端集成仿真（仅验证流程，不代表真实模型准确率）',
    enTip: 'Backend Integration Sim (pipeline flow only — not real model accuracy)',
    dotColor: 'var(--accent-brand)',
    pillBg: 'rgba(0, 113, 227, 0.11)',
    pillText: 'var(--accent-brand)',
    beacon: false,
  },
  standalone_demo: {
    zh: '离线集成仿真',
    en: 'OFFLINE SIM',
    zhTip: '浏览器离线集成仿真（仅演示流程，不代表真实模型准确率）',
    enTip: 'Offline Integration Sim (browser flow preview — not real model accuracy)',
    dotColor: 'var(--accent-demo)',
    pillBg: 'rgba(175, 82, 222, 0.12)',
    pillText: 'var(--accent-demo)',
    beacon: false,
  },
};

function SentinelLogo({ isAlert }: { isAlert: boolean }) {
  return (
    <div
      className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] shadow-sm transition-transform duration-200"
      style={{
        background: isAlert
          ? 'linear-gradient(145deg, #FF453A 0%, #D70015 100%)'
          : 'linear-gradient(145deg, #0071E3 0%, #34AADC 100%)',
        boxShadow: isAlert
          ? '0 4px 12px -4px rgba(255, 59, 48, 0.55), inset 0 0.5px 0 rgba(255,255,255,0.35)'
          : '0 4px 12px -4px rgba(0, 113, 227, 0.45), inset 0 0.5px 0 rgba(255,255,255,0.35)',
      }}
      aria-hidden="true"
    >
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle
          cx="12"
          cy="12"
          r="7.4"
          stroke="white"
          strokeOpacity="0.92"
          strokeWidth="1.65"
        />
        <path
          d="M12 2.4V4.8M12 19.2V21.6M2.4 12H4.8M19.2 12H21.6"
          stroke="white"
          strokeOpacity="0.78"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
        <circle cx="12" cy="12" r="2.6" fill="white" />
      </svg>
    </div>
  );
}

export function TopBar({
  data,
  theme,
  onToggleTheme,
  projectorMode,
  onToggleProjector,
  onOpenCalibration,
  soundMuted = false,
  onToggleSoundMuted,
}: TopBarProps) {
  const { locale, setLocale, t } = useLocale();

  const conn = CONNECTION_META[data.connection] ?? CONNECTION_META.standalone_demo;
  const connLabel = t(conn.zh, conn.en);

  const soundAlertActive = Boolean(data.sound_alert_active);
  const topHazardScore = data.cleanup_queue?.[0]?.hazard_score ?? 0;
  const isHighRiskAlert =
    soundAlertActive || topHazardScore > 6.0 || data.priority === 'P1_FLAMMABLE';

  const fpsDisplay = Number.isFinite(data.fps) ? data.fps.toFixed(1) : '0.0';
  const latencyDisplay = Number.isFinite(data.latency_ms)
    ? Math.round(data.latency_ms)
    : 0;
  const highLatency = latencyDisplay > 180;

  return (
    <header className="glass-toolbar sticky top-0 z-40 w-full">
      <div
        className={`mx-auto flex h-[54px] items-center justify-between gap-3 px-4 transition-[max-width] duration-300 sm:px-6 lg:px-8 ${
          projectorMode ? 'max-w-[1640px]' : 'max-w-[1520px]'
        }`}
      >
        {/* Left: Brand emblem & monster maker · HKU GEA identity */}
        <div className="flex min-w-0 items-center gap-2.5">
          <SentinelLogo isAlert={isHighRiskAlert} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-[14.5px] font-semibold leading-tight tracking-[-0.025em] text-[var(--text-primary)]">
                {t('楼道易燃物巡检', 'Corridor Flammable Patrol')}
              </h1>
              <span className="hidden shrink-0 rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)] sm:inline-flex">
                monster maker
              </span>
            </div>
            <p className="truncate text-[11px] font-normal leading-tight tracking-[-0.01em] text-[var(--text-secondary)]">
              {t(
                'HKU GEA · 历史自适应隐患分级巡查台',
                'HKU GEA · History-Driven Hazard Patrol Console',
              )}
            </p>
          </div>
        </div>

        {/* Center: Provenance pill & real-time telemetry readout */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold tracking-[0.04em] transition-colors"
            style={{
              backgroundColor: conn.pillBg,
              color: conn.pillText,
            }}
            title={t(conn.zhTip, conn.enTip)}
          >
            <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
              {conn.beacon && (
                <span
                  className="animate-sentinel-beacon absolute inline-flex h-full w-full rounded-full"
                  style={{ backgroundColor: conn.dotColor }}
                />
              )}
              <span
                className="relative inline-flex h-2 w-2 rounded-full"
                style={{ backgroundColor: conn.dotColor }}
              />
            </span>
            <span className="whitespace-nowrap">{connLabel}</span>
          </div>

          <div
            className="telemetry-num hairline-border hidden h-8 items-center gap-2 rounded-full bg-[var(--bg-control)] px-3 text-[11.5px] text-[var(--text-secondary)] md:inline-flex"
            title={t(
              '实时采集帧率与视觉推理延迟',
              'Live capture frame rate & vision inference latency',
            )}
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-clear)]" />
              <span className="font-medium text-[var(--text-primary)]">
                {fpsDisplay}
              </span>
              <span className="text-[10.5px] text-[var(--text-muted)]">FPS</span>
            </span>
            <span
              className="h-3 w-px bg-[var(--border-strong)]"
              aria-hidden="true"
            />
            <span className="inline-flex items-center gap-1">
              <span
                className="font-medium"
                style={{
                  color: highLatency
                    ? 'var(--accent-warn)'
                    : 'var(--text-primary)',
                }}
              >
                {latencyDisplay}
              </span>
              <span className="text-[10.5px] text-[var(--text-muted)]">ms</span>
            </span>
          </div>
        </div>

        {/* Right: Segmented 中文|EN, Chime Mute, Stage Mode, Calibration & Theme */}
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Segmented Language Switcher */}
          <div
            role="group"
            aria-label={t('界面语言切换', 'Interface language')}
            title={t('切换中英文界面 (L)', 'Switch language (L)')}
            className="apple-segmented inline-flex h-8 shrink-0 items-center"
          >
            <button
              type="button"
              onClick={() => setLocale('zh')}
              aria-pressed={locale === 'zh'}
              className={`apple-press h-full cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] ${
                locale === 'zh'
                  ? 'apple-segmented-thumb text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              中文
            </button>
            <button
              type="button"
              onClick={() => setLocale('en')}
              aria-pressed={locale === 'en'}
              className={`apple-press h-full cursor-pointer whitespace-nowrap rounded-full px-2.5 text-[11px] font-semibold tracking-[0.02em] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] ${
                locale === 'en'
                  ? 'apple-segmented-thumb text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              EN
            </button>
          </div>

          {/* Admin sign-in: viewing is public, control needs the admin login */}
          <AdminAuthButton enabled={data.connection !== 'standalone_demo'} />

          {/* Local Alert Chime Mute Toggle Pill */}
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
                      'Alert chime muted · Click to unmute (M)',
                    )
                  : soundAlertActive
                    ? t(
                        '连续 2 轮且隐患分 > 6 · 当场响铃中 (M 静音)',
                        '2+ rounds & score > 6 · Alert chime active (M to mute)',
                      )
                    : t(
                        '当场响铃提醒已就绪（连续 2 轮且分 > 6 触发 · M 静音）',
                        'Alert chime ready (rings at >=2 rounds & score > 6 · M to mute)',
                      )
              }
              className={`apple-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                soundAlertActive && !soundMuted ? 'animate-sentinel-chime' : ''
              }`}
              style={
                soundAlertActive && !soundMuted
                  ? {
                      backgroundColor: 'rgba(255, 59, 48, 0.14)',
                      color: 'var(--accent-danger)',
                    }
                  : {
                      backgroundColor: 'var(--bg-control)',
                      color: soundMuted
                        ? 'var(--text-muted)'
                        : 'var(--text-primary)',
                    }
              }
            >
              {soundMuted ? (
                <VolumeX className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              ) : (
                <Volume2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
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

          <button
            type="button"
            onClick={onToggleProjector}
            aria-pressed={projectorMode}
            title={t(
              '切换演讲大屏模式 (P)',
              'Toggle Stage Presentation Mode (P)',
            )}
            className="apple-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
            style={
              projectorMode
                ? {
                    backgroundColor: 'var(--accent-brand)',
                    color: '#ffffff',
                    boxShadow: '0 4px 12px -4px rgba(0, 113, 227, 0.5)',
                  }
                : {
                    backgroundColor: 'var(--bg-control)',
                    color: 'var(--text-primary)',
                  }
            }
          >
            <Presentation className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <span className="hidden sm:inline">
              {projectorMode
                ? t('大屏已开', 'Stage On')
                : t('演讲大屏', 'Stage Mode')}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenCalibration}
            title={t(
              '可选 STS3215 双轴云台中位校准 (2048)',
              'Optional STS3215 Dual-Axis Gimbal Calibration (2048)',
            )}
            className="apple-press relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--bg-control)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
          >
            <Crosshair className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <span className="hidden xl:inline">{t('云台校准', 'Calibrate')}</span>
            {data.gimbal.last_error && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[var(--accent-warn)]"
                title={data.gimbal.last_error}
              />
            )}
          </button>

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
            className="apple-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Moon className="h-3.5 w-3.5" strokeWidth={2} />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}

export default TopBar;
