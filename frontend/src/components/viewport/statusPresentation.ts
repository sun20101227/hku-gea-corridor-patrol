import {
  formatOccupancyPct,
  localizeMatchMethod,
  localizeQualityReason,
  type Locale,
} from '../../i18n';
import type {
  CleanupItem,
  DetectionState,
  PatrolStateV3,
  SentinelState,
  SpotMatchInfo,
  SystemMode,
} from '../../types/sentinel';

export type SemanticTone = 'clear' | 'danger' | 'info' | 'warn' | 'review' | 'brand';

export interface ToneTokens {
  solid: string;
  text: string;
  tint: string;
  border: string;
}

export interface HazardFactors {
  occPct: string;
  flamCoeff: string;
  locCoeff: string;
  roundCoeff: string;
  rounds: number;
}

export interface StatusPresentation {
  headline: string;
  subtitle: string;
  factors: HazardFactors | null;
  tone: SemanticTone;
  pulse: boolean;
  icon: 'clear' | 'warn' | 'danger' | 'review';
}

export interface SpotMatchChip {
  prefix: string;
  numeric?: string;
  suffix?: string;
  tone: 'clear' | 'info' | 'review' | 'neutral';
  tooltip: string;
}

const TONE_TOKEN_MAP: Readonly<Record<SemanticTone, ToneTokens>> = {
  clear: {
    solid: 'var(--sem-clear-solid)',
    text: 'var(--sem-clear-text)',
    tint: 'var(--sem-clear-tint)',
    border: 'var(--sem-clear-border)',
  },
  danger: {
    solid: 'var(--sem-danger-solid)',
    text: 'var(--sem-danger-text)',
    tint: 'var(--sem-danger-tint)',
    border: 'var(--sem-danger-border)',
  },
  info: {
    solid: 'var(--sem-info-solid)',
    text: 'var(--sem-info-text)',
    tint: 'var(--sem-info-tint)',
    border: 'var(--sem-info-border)',
  },
  warn: {
    solid: 'var(--sem-warn-solid)',
    text: 'var(--sem-warn-text)',
    tint: 'var(--sem-warn-tint)',
    border: 'var(--sem-warn-border)',
  },
  review: {
    solid: 'var(--sem-review-solid)',
    text: 'var(--sem-review-text)',
    tint: 'var(--sem-review-tint)',
    border: 'var(--sem-review-border)',
  },
  brand: {
    solid: 'var(--sem-brand-solid)',
    text: 'var(--sem-brand-text)',
    tint: 'var(--sem-brand-tint)',
    border: 'var(--sem-brand-border)',
  },
};

export function getToneTokens(tone: SemanticTone): ToneTokens {
  return TONE_TOKEN_MAP[tone];
}

export function getActiveTopItem(data: SentinelState): CleanupItem | null {
  if (data.v3_state === 'CLEAR') {
    return null;
  }
  const queue = data.cleanup_queue ?? [];
  let best: CleanupItem | null = null;
  for (const item of queue) {
    if (item.spot_id !== data.active_spot_id) {
      continue;
    }
    if (item.review_status !== 'pending' && item.review_status !== 'confirm_correct') {
      continue;
    }
    if (!best || item.hazard_score > best.hazard_score) {
      best = item;
    }
  }
  return best;
}

export function formatSpotMatchChip(
  spotMatch: SpotMatchInfo | undefined,
  v3State: PatrolStateV3 | undefined,
  arucoId: number | undefined,
  locale: Locale
): SpotMatchChip {
  const methodLabel = localizeMatchMethod(spotMatch?.method, locale);

  if (v3State === 'UNKNOWN_SPOT' || spotMatch?.method === 'none') {
    return {
      prefix: locale === 'zh' ? '未匹配' : 'Unmatched',
      tone: 'review',
      tooltip:
        locale === 'zh'
          ? '认地点状态：未匹配已登记点位'
          : 'Spot Match: No registered spot matched',
    };
  }

  if (spotMatch?.method === 'aruco') {
    const id = typeof arucoId === 'number' ? arucoId : 0;
    return {
      prefix: 'ArUco ',
      numeric: `#${id}`,
      tone: 'clear',
      tooltip:
        locale === 'zh' ? `认地点方式：${methodLabel} #${id}` : `Spot Match: ${methodLabel} #${id}`,
    };
  }

  if (spotMatch?.method === 'pose') {
    return {
      prefix: locale === 'zh' ? '云台姿态' : 'Pose',
      tone: 'clear',
      tooltip:
        locale === 'zh'
          ? '认地点方式：云台停在预设点位（无需参考图）'
          : 'Spot Match: Gimbal resting at preset pose (no baseline needed)',
    };
  }

  if (spotMatch?.method === 'orb') {
    const pts = Math.max(0, Math.round(spotMatch.match_count));
    return {
      prefix: 'ORB ',
      numeric: String(pts),
      suffix: locale === 'zh' ? ' 特征点' : ' kpts',
      tone: 'info',
      tooltip:
        locale === 'zh'
          ? `认地点方式：${methodLabel}（${pts} 特征点）`
          : `Spot Match: ${methodLabel} (${pts} kpts)`,
    };
  }

  return {
    prefix: methodLabel,
    tone: 'neutral',
    tooltip: locale === 'zh' ? `认地点方式：${methodLabel}` : `Spot Match: ${methodLabel}`,
  };
}

export function formatModeLabel(mode: SystemMode, patrolRunning: boolean, locale: Locale): string {
  if (mode === 'patrol') {
    return patrolRunning
      ? locale === 'zh'
        ? '自动巡查'
        : 'Auto-Patrol'
      : locale === 'zh'
        ? '手动巡查'
        : 'Manual Patrol';
  }
  if (mode === 'track') {
    return locale === 'zh' ? 'PID 追踪' : 'PID Track';
  }
  return locale === 'zh' ? '手动点位' : 'Manual Spot';
}

export function presetStateDotToken(state: DetectionState, repeatDumping?: boolean): string {
  if (repeatDumping && state === 'CLEAR') return 'var(--sem-warn-solid)';
  switch (state) {
    case 'CLEAR':
      return 'var(--sem-clear-solid)';
    case 'CHECKING':
    case 'BLOCKED':
      return 'var(--sem-danger-solid)';
    case 'UNREADABLE':
    case 'MISALIGNED':
      return 'var(--sem-review-solid)';
    case 'NO_REF':
    default:
      return 'var(--sem-brand-solid)';
  }
}

function buildFactors(item: CleanupItem): HazardFactors {
  return {
    occPct: formatOccupancyPct(item.occupancy_pct),
    flamCoeff: item.flammable_coeff.toFixed(1),
    locCoeff: item.location_coeff.toFixed(1),
    roundCoeff: item.round_coeff.toFixed(1),
    rounds: Math.max(1, item.rounds_present),
  };
}

export function resolveStatusPresentation(
  data: SentinelState,
  topItem: CleanupItem | null,
  locale: Locale
): StatusPresentation {
  const { state, priority, primary_label: primaryLabel, streak, quality, v3_state: v3State } = data;
  const patrolRound = Math.max(1, data.patrol_round ?? 1);
  const lowerLabel = primaryLabel.toLowerCase();
  const normalizedLabel = lowerLabel.replace(/[_-]+/g, ' ');

  // 1. Hardware safety & Workshop PID Track overrides
  if (lowerLabel.includes('freewheel')) {
    return {
      headline: locale === 'zh' ? 'PID 追踪暂停 · 自由手调' : 'PID Paused · Freewheel',
      subtitle:
        locale === 'zh'
          ? '舵机扭矩已释放 · 可安全手调云台姿态'
          : 'Servo torque released · Safe manual positioning',
      factors: null,
      tone: 'warn',
      pulse: false,
      icon: 'warn',
    };
  }

  if (normalizedLabel.includes('no helmet')) {
    return {
      headline: locale === 'zh' ? 'PID 锁定 · 未戴头盔' : 'PID Lock · No Helmet',
      subtitle:
        locale === 'zh'
          ? '工作坊安全帽追踪 · 双轴云台居中锁定'
          : 'Workshop helmet tracking · Centering target',
      factors: null,
      tone: 'danger',
      pulse: true,
      icon: 'danger',
    };
  }

  if (normalizedLabel.includes('helmet') && state === 'CLEAR') {
    return {
      headline: locale === 'zh' ? '佩戴合规 · 已检出安全帽' : 'All Safe · Helmet Detected',
      subtitle:
        locale === 'zh'
          ? '工作坊安全帽追踪 · 云台静默待命'
          : 'Workshop helmet tracking · Holding steady',
      factors: null,
      tone: 'clear',
      pulse: false,
      icon: 'clear',
    };
  }

  // 2. Explicit abstention states (never silently report Clear)
  if (v3State === 'UNKNOWN_SPOT') {
    return {
      headline: locale === 'zh' ? '不认识这个地方' : 'Unknown Spot',
      subtitle:
        locale === 'zh'
          ? '未匹配 A/B/C 点位基准图 · 拒识以防误报'
          : 'No A/B/C baseline match · Abstaining',
      factors: null,
      tone: 'review',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'UNREADABLE' || state === 'UNREADABLE') {
    const reasonText = localizeQualityReason(quality.reason, locale);
    return {
      headline: locale === 'zh' ? '看不清 · 需人看' : 'Unreadable · Needs Human',
      subtitle:
        locale === 'zh'
          ? `严禁静默判畅通 · ${reasonText}`
          : `Never silent clear · ${reasonText}`,
      factors: null,
      tone: 'review',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'MISALIGNED' || state === 'MISALIGNED') {
    return {
      headline: locale === 'zh' ? '对不准 · 请重拍' : 'Misaligned · Re-Aim',
      subtitle:
        locale === 'zh'
          ? '单应性配准失败 · 请对准点位基准墙面'
          : 'Homography alignment failed · Re-aim spot',
      factors: null,
      tone: 'review',
      pulse: true,
      icon: 'review',
    };
  }

  if (v3State === 'NO_REF' || state === 'NO_REF') {
    return {
      headline: locale === 'zh' ? '未采基准图' : 'No Baseline',
      subtitle:
        locale === 'zh'
          ? '请按 R 键采集当前点位空楼道基准图'
          : 'Press R to capture a clear corridor baseline',
      factors: null,
      tone: 'brand',
      pulse: false,
      icon: 'review',
    };
  }

  // 3. Open-set baseline fallback (`认不出`) — Pure verdict (score rendered once on right)
  if (v3State !== 'CLEAR' && (v3State === 'UNKNOWN_OBJ' || topItem?.category === 'unknown')) {
    const isExitObstruction = Boolean(topItem?.flags.includes('exit_obstruction'));
    return {
      headline:
        locale === 'zh'
          ? isExitObstruction
            ? '认不出 · 堵通道'
            : '认不出 · 需人看'
          : isExitObstruction
            ? 'Unknown · Obstruction'
            : 'Unknown · Needs Human',
      subtitle:
        locale === 'zh'
          ? '基准差分兜底 · 需人工确认是否易燃'
          : 'Baseline diff fallback · Human review required',
      factors: topItem ? buildFactors(topItem) : null,
      tone: isExitObstruction ? 'danger' : 'warn',
      pulse: true,
      icon: isExitObstruction ? 'danger' : 'warn',
    };
  }

  // 4. Detected 2-class objects (`0 易燃物` / `1 不易燃物`) — Pure verdict, zero score duplication
  if (
    v3State !== 'CLEAR' &&
    (v3State === 'DETECTED' || topItem || state === 'BLOCKED' || priority === 'P1_FLAMMABLE')
  ) {
    if (topItem) {
      const isExitObstruction = topItem.flags.includes('exit_obstruction');
      const factors = buildFactors(topItem);

      if (topItem.category === 'non_flammable') {
        return {
          headline:
            locale === 'zh'
              ? isExitObstruction
                ? '1 不易燃物 · 堵通道'
                : '1 不易燃物'
              : isExitObstruction
                ? '1 Non-Flammable · Obstruction'
                : '1 Non-Flammable',
          subtitle:
            locale === 'zh' ? '低火险杂物 · 保持通道畅通' : 'Low fire risk · Keep passage clear',
          factors,
          tone: isExitObstruction ? 'danger' : 'info',
          pulse: isExitObstruction,
          icon: isExitObstruction ? 'danger' : 'warn',
        };
      }

      return {
        headline:
          locale === 'zh'
            ? isExitObstruction
              ? '0 易燃物 · 堵通道'
              : '0 易燃物'
            : isExitObstruction
              ? '0 Flammable · Obstruction'
              : '0 Flammable',
        subtitle:
          locale === 'zh'
            ? '高火险堆放 · 纳入优先清理顺序'
            : 'High fire risk · Queued for priority cleanup',
        factors,
        tone: 'danger',
        pulse: true,
        icon: 'danger',
      };
    }

    return {
      headline: locale === 'zh' ? '画面中有堆放物' : 'Obstruction Detected',
      subtitle:
        locale === 'zh'
          ? '已纳入全楼统一清理顺序表'
          : 'Queued in unified building cleanup table',
      factors: null,
      tone: 'warn',
      pulse: true,
      icon: 'warn',
    };
  }

  // 5. Checking / PID standby / Clear
  if (state === 'CHECKING') {
    const step = Math.max(1, streak);
    return {
      headline: locale === 'zh' ? '稳定复核中' : 'Checking',
      subtitle:
        locale === 'zh'
          ? `画面稳定复核（${step}/2）· 过滤瞬时干扰`
          : `Verifying stability (${step}/2)`,
      factors: null,
      tone: 'warn',
      pulse: true,
      icon: 'warn',
    };
  }

  if (lowerLabel.startsWith('pid lock:')) {
    return {
      headline: locale === 'zh' ? 'PID 追踪锁定' : 'PID Tracking Locked',
      subtitle:
        locale === 'zh'
          ? '双轴云台实时居中跟踪目标'
          : 'Dual-axis gimbal centering target',
      factors: null,
      tone: 'brand',
      pulse: false,
      icon: 'clear',
    };
  }

  if (lowerLabel === 'pid scanning') {
    return {
      headline: locale === 'zh' ? 'PID 追踪待命' : 'PID Scanning',
      subtitle:
        locale === 'zh'
          ? '等待检出目标 · 云台保持姿态'
          : 'Awaiting target · Holding pose',
      factors: null,
      tone: 'clear',
      pulse: false,
      icon: 'clear',
    };
  }

  return {
    headline: locale === 'zh' ? '通道畅通' : 'Clear',
    subtitle:
      locale === 'zh'
        ? `画面无堆积 · 第 ${patrolRound} 轮巡查`
        : `Corridor unobstructed · Round ${patrolRound}`,
    factors: null,
    tone: 'clear',
    pulse: false,
    icon: 'clear',
  };
}
