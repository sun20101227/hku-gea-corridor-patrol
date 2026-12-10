import { memo } from 'react';
import { useLocale } from '../../i18n';
import {
  getScenarioSpec,
  normalizeScenario,
  SCENARIO_LIST,
  type ScenarioTone,
} from '../../lib/scenarios';
import type { SimScenario } from '../../types/sentinel';

export interface ScenarioDockProps {
  activeScenario: SimScenario;
  onSelectScenario: (scenario: SimScenario) => void;
}

const SCENARIO_TONE_VAR: Readonly<
  Record<ScenarioTone, { solid: string; text: string; tint: string; border: string }>
> = {
  clear: {
    solid: 'var(--sem-clear-solid)',
    text: 'var(--sem-clear-text)',
    tint: 'var(--sem-clear-tint)',
    border: 'var(--sem-clear-border)',
  },
  info: {
    solid: 'var(--sem-info-solid)',
    text: 'var(--sem-info-text)',
    tint: 'var(--sem-info-tint)',
    border: 'var(--sem-info-border)',
  },
  danger: {
    solid: 'var(--sem-danger-solid)',
    text: 'var(--sem-danger-text)',
    tint: 'var(--sem-danger-tint)',
    border: 'var(--sem-danger-border)',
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
};

export const ScenarioDock = memo(function ScenarioDock({
  activeScenario,
  onSelectScenario,
}: ScenarioDockProps) {
  const { t } = useLocale();
  const normalizedActive = normalizeScenario(activeScenario);
  const activeSpec = getScenarioSpec(normalizedActive);

  return (
    <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 sm:px-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          {t('集成仿真场景（1–8）', 'Integration Sim Scenarios (1-8)')}
        </span>
        <span className="text-[11px] font-medium text-[var(--text-secondary)]">
          {t(activeSpec.zhTag, activeSpec.enTag)}
        </span>
      </div>

      <div className="apple-scroll-clean flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
        {SCENARIO_LIST.map((item) => {
          const isActive = normalizedActive === item.id;
          const palette = SCENARIO_TONE_VAR[item.tone];
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isActive}
              title={t(item.zhTag, item.enTag)}
              onClick={() => onSelectScenario(item.id)}
              style={
                isActive
                  ? {
                      backgroundColor: palette.solid,
                      color: '#FFFFFF',
                      borderColor: 'transparent',
                    }
                  : {
                      backgroundColor: 'var(--surface-control)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }
              }
              className={`motion-press inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] ${
                isActive ? '' : 'hover:bg-[var(--surface-control-hover)]'
              }`}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: isActive ? '#FFFFFF' : palette.solid }}
              />
              <span>{t(item.zhShort, item.enShort)}</span>
              <span
                className="telemetry-num text-[10px] opacity-70"
                aria-hidden="true"
              >
                {item.hotkey}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

export default ScenarioDock;
