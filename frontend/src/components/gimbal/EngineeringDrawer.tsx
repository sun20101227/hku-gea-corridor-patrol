import { ChevronDown, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { THRESHOLD_BOUNDS } from '../../lib/constants';
import type { PidConfig, ThresholdConfig } from '../../types/sentinel';
import { Collapsible } from '../ui';
import { CapsuleSwitch, HairlineSlider } from './ControlPrimitives';
import { DEFAULT_PID, PID_BOUNDS } from './gimbalMath';

/* ============================================================================
   Vision & Quality Thresholds Panel (Direct top-level inside SpotPatrolDeck)
   Strictly clamped to backend Pydantic THRESHOLD_BOUNDS (prevents HTTP 422).
   ============================================================================ */
export interface VisionThresholdsPanelProps {
  thresholds: ThresholdConfig;
  onUpdateThresholds: (patch: Partial<ThresholdConfig>) => void;
  /** Threshold fixed by the loaded model file; replaces the confidence slider. */
  modelConf?: number | null;
}

export function VisionThresholdsPanel({
  thresholds,
  onUpdateThresholds,
  modelConf = null,
}: VisionThresholdsPanelProps) {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();

  const promptAuth = () =>
    openSignIn(
      t('请登录管理员账号以调整视觉阈值', 'Sign in as admin to adjust vision thresholds')
    );

  return (
    <div className="squircle-card flex flex-col gap-3.5 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
          {t('基准差分与画质门控', 'Baseline Diff & Quality Gates')}
        </span>
        <span className="text-[11px] text-[var(--text-muted)]">
          {t('实时楼道巡查判别阈值', 'Real-time corridor inspection thresholds')}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
        <HairlineSlider
          label={t('巡查间隔', 'Inspection Interval')}
          value={thresholds.check_interval_sec}
          min={THRESHOLD_BOUNDS.check_interval_sec.min}
          max={THRESHOLD_BOUNDS.check_interval_sec.max}
          step={THRESHOLD_BOUNDS.check_interval_sec.step}
          formatValue={(v) => `${v.toFixed(1)} s`}
          locked={isWriteLocked}
          onLockedAttempt={promptAuth}
          onChange={(v) =>
            onUpdateThresholds({ check_interval_sec: Number(v.toFixed(1)) })
          }
        />

        {modelConf != null ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[var(--text-primary)]">
                {t('两类检测置信度', 'Detection Confidence')}
              </span>
              <span className="num-mono squircle-xs border border-[var(--border-subtle)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                {modelConf.toFixed(2)}
              </span>
            </div>
            <span className="text-[11px] leading-snug text-[var(--text-muted)]">
              {t(
                '由当前模型文件固定（开放词汇模型的分数普遍偏低），这里不能调',
                'Fixed by the loaded model file (open-vocabulary scores run low); not adjustable here'
              )}
            </span>
          </div>
        ) : (
          <HairlineSlider
            label={t('两类检测置信度', 'Detection Confidence')}
            value={thresholds.ebike_conf}
            min={THRESHOLD_BOUNDS.ebike_conf.min}
            max={THRESHOLD_BOUNDS.ebike_conf.max}
            step={THRESHOLD_BOUNDS.ebike_conf.step}
            formatValue={(v) => `${v.toFixed(2)} (${Math.round(v * 100)}%)`}
            locked={isWriteLocked}
            onLockedAttempt={promptAuth}
            onChange={(v) =>
              onUpdateThresholds({ ebike_conf: Number(v.toFixed(2)) })
            }
          />
        )}

        <HairlineSlider
          label={t('最低亮度门槛', 'Min Brightness')}
          value={thresholds.min_brightness}
          min={THRESHOLD_BOUNDS.min_brightness.min}
          max={THRESHOLD_BOUNDS.min_brightness.max}
          step={THRESHOLD_BOUNDS.min_brightness.step}
          formatValue={(v) => `${Math.round(v)} / 255`}
          locked={isWriteLocked}
          onLockedAttempt={promptAuth}
          onChange={(v) =>
            onUpdateThresholds({ min_brightness: Math.round(v) })
          }
        />

        <HairlineSlider
          label={t('最低清晰度门槛', 'Min Sharpness')}
          value={thresholds.min_sharpness}
          min={THRESHOLD_BOUNDS.min_sharpness.min}
          max={THRESHOLD_BOUNDS.min_sharpness.max}
          step={THRESHOLD_BOUNDS.min_sharpness.step}
          formatValue={(v) => `${Math.round(v)}`}
          locked={isWriteLocked}
          onLockedAttempt={promptAuth}
          onChange={(v) =>
            onUpdateThresholds({ min_sharpness: Math.round(v) })
          }
        />
      </div>

      <CapsuleSwitch
        label={t('ORB 帧对齐防抖', 'ORB Frame Alignment')}
        description={t(
          '差分前通过 ORB 与 RANSAC 仿射配准补偿视角微小偏移',
          'Compensates micro-shift via ORB + RANSAC affine warp before baseline diffing'
        )}
        checked={thresholds.enable_align}
        locked={isWriteLocked}
        onLockedAttempt={promptAuth}
        onChange={(checked) => onUpdateThresholds({ enable_align: checked })}
      />
    </div>
  );
}

/* ============================================================================
   PID Tracking Engineering Drawer (Inside STS3215 Gimbal panel)
   Includes all 8 PidConfig parameters (incl. ki_y and max_output).
   ============================================================================ */
export interface PidEngineeringDrawerProps {
  open: boolean;
  onToggle: () => void;
  pid: PidConfig;
  onUpdatePid: (patch: Partial<PidConfig>) => void;
}

export function PidEngineeringDrawer({
  open,
  onToggle,
  pid,
  onUpdatePid,
}: PidEngineeringDrawerProps) {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();

  const promptAuth = () =>
    openSignIn(
      t('请登录管理员账号以调整 PID 增益', 'Sign in as admin to tune PID gains')
    );

  const handleReset = () => {
    if (isWriteLocked) {
      promptAuth();
      return;
    }
    onUpdatePid(DEFAULT_PID);
  };

  return (
    <div className="border-t border-[var(--border-subtle)] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="apple-press squircle-control inline-flex min-h-[34px] cursor-pointer items-center gap-2 px-2 py-1 text-left text-[12px] font-semibold text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--surface-control)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>{t('PID 追踪增益', 'PID Tracking Gains')}</span>
          <ChevronDown
            className="h-3.5 w-3.5 text-[var(--text-muted)]"
            style={{
              transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 200ms var(--ease-settle)',
            }}
          />
        </button>

        {!open && (
          <div className="hidden items-center gap-3 text-[11px] text-[var(--text-muted)] sm:inline-flex">
            <span>
              <span className="num-mono text-[var(--text-secondary)]">
                Kp {pid.kp_x.toFixed(2)}/{pid.kp_y.toFixed(2)}
              </span>
            </span>
            <span className="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
            <span>
              {t('死区', 'Deadzone')}{' '}
              <span className="num-mono text-[var(--text-secondary)]">
                {pid.deadzone}px
              </span>
            </span>
            <span className="h-3 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
            <span>
              {t('上限', 'Max')}{' '}
              <span className="num-mono text-[var(--text-secondary)]">
                {pid.max_output}
              </span>
            </span>
          </div>
        )}
      </div>

      <Collapsible open={open} innerClassName="pt-3">
        <div className="squircle-card flex flex-col gap-3.5 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                {t('双轴闭环 PID 追踪参数', 'Dual-Axis Closed-Loop PID')}
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {t('兼容官方追踪器算法', 'Matches official tracker control loop')}
              </span>
            </div>

            <button
              type="button"
              onClick={handleReset}
              className="apple-press squircle-control inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t('恢复默认', 'Reset Defaults')}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            <HairlineSlider
              label={t('偏航比例 Kp', 'Yaw Kp')}
              value={pid.kp_x}
              min={PID_BOUNDS.kp.min}
              max={PID_BOUNDS.kp.max}
              step={PID_BOUNDS.kp.step}
              formatValue={(v) => v.toFixed(2)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ kp_x: Number(v.toFixed(2)) })}
            />
            <HairlineSlider
              label={t('偏航积分 Ki', 'Yaw Ki')}
              value={pid.ki_x}
              min={PID_BOUNDS.ki.min}
              max={PID_BOUNDS.ki.max}
              step={PID_BOUNDS.ki.step}
              formatValue={(v) => v.toFixed(3)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ ki_x: Number(v.toFixed(3)) })}
            />
            <HairlineSlider
              label={t('偏航微分 Kd', 'Yaw Kd')}
              value={pid.kd_x}
              min={PID_BOUNDS.kd.min}
              max={PID_BOUNDS.kd.max}
              step={PID_BOUNDS.kd.step}
              formatValue={(v) => v.toFixed(3)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ kd_x: Number(v.toFixed(3)) })}
            />
            <HairlineSlider
              label={t('中心死区', 'Deadzone')}
              value={pid.deadzone}
              min={PID_BOUNDS.deadzone.min}
              max={PID_BOUNDS.deadzone.max}
              step={PID_BOUNDS.deadzone.step}
              formatValue={(v) => `${Math.round(v)} px`}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ deadzone: Math.round(v) })}
            />

            <HairlineSlider
              label={t('俯仰比例 Kp', 'Pitch Kp')}
              value={pid.kp_y}
              min={PID_BOUNDS.kp.min}
              max={PID_BOUNDS.kp.max}
              step={PID_BOUNDS.kp.step}
              formatValue={(v) => v.toFixed(2)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ kp_y: Number(v.toFixed(2)) })}
            />
            <HairlineSlider
              label={t('俯仰积分 Ki', 'Pitch Ki')}
              value={pid.ki_y}
              min={PID_BOUNDS.ki.min}
              max={PID_BOUNDS.ki.max}
              step={PID_BOUNDS.ki.step}
              formatValue={(v) => v.toFixed(3)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ ki_y: Number(v.toFixed(3)) })}
            />
            <HairlineSlider
              label={t('俯仰微分 Kd', 'Pitch Kd')}
              value={pid.kd_y}
              min={PID_BOUNDS.kd.min}
              max={PID_BOUNDS.kd.max}
              step={PID_BOUNDS.kd.step}
              formatValue={(v) => v.toFixed(3)}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ kd_y: Number(v.toFixed(3)) })}
            />
            <HairlineSlider
              label={t('单步输出上限', 'Max Output')}
              value={pid.max_output}
              min={PID_BOUNDS.max_output.min}
              max={PID_BOUNDS.max_output.max}
              step={PID_BOUNDS.max_output.step}
              formatValue={(v) => `${Math.round(v)}`}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(v) => onUpdatePid({ max_output: Math.round(v) })}
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <CapsuleSwitch
              label={t('水平方向反转', 'Reverse Horizontal')}
              description={t(
                '反转舵机 1 偏航轴 PID 输出极性',
                'Inverts Servo 1 Yaw PID output polarity'
              )}
              checked={pid.reverse_x}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(checked) => onUpdatePid({ reverse_x: checked })}
            />
            <CapsuleSwitch
              label={t('垂直方向反转', 'Reverse Vertical')}
              description={t(
                '反转舵机 2 俯仰轴 PID 输出极性',
                'Inverts Servo 2 Pitch PID output polarity'
              )}
              checked={pid.reverse_y}
              locked={isWriteLocked}
              onLockedAttempt={promptAuth}
              onChange={(checked) => onUpdatePid({ reverse_y: checked })}
            />
          </div>
        </div>
      </Collapsible>
    </div>
  );
}
