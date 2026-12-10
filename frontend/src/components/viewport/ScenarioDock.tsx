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

const ACTIVE_LED_TOKEN: Readonly<Record<ScenarioTone, string>> = {
  clear: 'var(--sem-clear-solid)',
  info: 'var(--sem-info-solid)',
  danger: 'var(--sem-danger-solid)',
  warn: 'var(--sem-warn-solid)',
  review: 'var(--sem-review-solid)',
};

/**
 * 2×4 Optical Test-Pattern Matrix (zero horizontal overflow / clipping at 1280px & 1440px).
 * Machined Ink active state + clean mono keycaps (1..8) + zero rainbow dots on idle buttons.
 */
export const ScenarioDock = memo(function ScenarioDock({
  activeScenario,
  onSelectScenario,
}: ScenarioDockProps) {
  const { t } = useLocale();
  const normalizedActive = normalizeScenario(activeScenario);
  const activeSpec = getScenarioSpec(normalizedActive);

  return (
    <div className="border-t border-[var(--border-subtle)] px-3 py-2 sm:px-3.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          {t('集成仿真场景', 'Integration Sim Scenarios')}
        </span>
        <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
          {t(activeSpec.zhTag, activeSpec.enTag)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {SCENARIO_LIST.map((item) => {
          const isActive = normalizedActive === item.id;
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
                      backgroundColor: 'var(--action-primary-bg)',
                      color: 'var(--action-primary-fg)',
                      borderColor: 'transparent',
                    }
                  : {
                      backgroundColor: 'var(--surface-control)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }
              }
              className={`apple-press squircle-control flex h-7 w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 border px-2 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] ${
                isActive ? '' : 'hover:bg-[var(--surface-control-hover)]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="num-mono shrink-0 text-[10.5px] font-semibold opacity-60"
                >
                  {item.hotkey}
                </span>
                <span className="truncate">{t(item.zhShort, item.enShort)}</span>
              </span>

              {isActive && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: ACTIVE_LED_TOKEN[item.tone] }}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});

export default ScenarioDock;
