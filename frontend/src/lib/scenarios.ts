import type { SimScenario } from '../types/sentinel';

export type ScenarioTone = 'clear' | 'info' | 'danger' | 'warn' | 'review';

export interface ScenarioSpec {
  id: SimScenario;
  hotkey: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8';
  zhLabel: string;
  enLabel: string;
  zhShort: string;
  enShort: string;
  zhTag: string;
  enTag: string;
  tone: ScenarioTone;
}

/**
 * Canonical single-source-of-truth registry for the 8 integration simulation scenarios
 * (Guide 6 props + fail-safe abstention states). Shared by hotkeys (1-8) and Viewport dock.
 */
export const SCENARIO_LIST: ReadonlyArray<ScenarioSpec> = [
  {
    id: 'clear',
    hotkey: '1',
    zhLabel: '通道畅通',
    enLabel: 'Clear',
    zhShort: '畅通',
    enShort: 'Clear',
    zhTag: '空楼道基准图 · 隐患分 0.0 分',
    enTag: 'Clear Baseline · Score 0.0 pts',
    tone: 'clear',
  },
  {
    id: 'metal_chair',
    hotkey: '2',
    zhLabel: '金属椅（不易燃）',
    enLabel: 'Metal Chair',
    zhShort: '金属椅',
    enShort: 'Metal Chair',
    zhTag: '1 不易燃物 · 易燃系数 0.2 · 低火险',
    enTag: '1 Non-Flammable · Coeff 0.2 · Low Risk',
    tone: 'info',
  },
  {
    id: 'cardboard_boxes',
    hotkey: '3',
    zhLabel: '纸箱堆（易燃）',
    enLabel: 'Cardboard Boxes',
    zhShort: '纸箱堆',
    enShort: 'Cardboard',
    zhTag: '0 易燃物 · 系数 2.0 · 7.8→15.6 分',
    enTag: '0 Flammable · Coeff 2.0 · 7.8→15.6 pts',
    tone: 'danger',
  },
  {
    id: 'mixed_compare',
    hotkey: '4',
    zhLabel: '同框对比',
    enLabel: 'Compare',
    zhShort: '同框对比',
    enShort: 'Compare',
    zhTag: '同尺寸对照：0 易燃物 7.8 分 vs 1 不易燃物 0.78 分',
    enTag: 'Same Size: 0 Flammable 7.8 vs 1 Non-Flammable 0.78',
    tone: 'warn',
  },
  {
    id: 'unknown_item',
    hotkey: '5',
    zhLabel: '未知物（认不出）',
    enLabel: 'Unknown Item',
    zhShort: '认不出',
    enShort: 'Unknown',
    zhTag: '基准差分 >5% · 认不出 · 系数 1.0 需人看',
    enTag: 'Baseline Diff >5% · Unknown · Coeff 1.0 Needs Human',
    tone: 'warn',
  },
  {
    id: 'occluded',
    hotkey: '6',
    zhLabel: '挡镜头（看不清）',
    enLabel: 'Occluded',
    zhShort: '挡镜头',
    enShort: 'Occluded',
    zhTag: '画质门禁 · 看不清绝不静默判畅通',
    enTag: 'Quality Gate · Unreadable Never Silent Clear',
    tone: 'review',
  },
  {
    id: 'dim_light',
    hotkey: '7',
    zhLabel: '低照度（看不清）',
    enLabel: 'Dim Light',
    zhShort: '低照度',
    enShort: 'Dim Light',
    zhTag: '照度不足 · 看不清标需人看',
    enTag: 'Low Brightness · Unreadable Needs Human',
    tone: 'review',
  },
  {
    id: 'unknown_spot',
    hotkey: '8',
    zhLabel: '未知点位',
    enLabel: 'Unknown Spot',
    zhShort: '未知点位',
    enShort: 'Unknown Spot',
    zhTag: '未匹配 A/B/C 基准图 · 不认识这个地方',
    enTag: 'No A/B/C Baseline Match · Unknown Spot',
    tone: 'review',
  },
];

export const SCENARIO_BY_HOTKEY: Readonly<Record<string, ScenarioSpec>> = Object.fromEntries(
  SCENARIO_LIST.map((item) => [item.hotkey, item])
);

const LEGACY_SCENARIO_ALIASES: Readonly<Record<string, SimScenario>> = {
  box: 'cardboard_boxes',
  ebike: 'cardboard_boxes',
  bicycle: 'metal_chair',
  person: 'clear',
  hard_shadow: 'clear',
};

export function normalizeScenario(scenario: SimScenario | string): SimScenario {
  const key = String(scenario || '').trim().toLowerCase();
  if (key in LEGACY_SCENARIO_ALIASES) {
    return LEGACY_SCENARIO_ALIASES[key];
  }
  const found = SCENARIO_LIST.find((item) => item.id === key);
  return found ? found.id : 'clear';
}

export function getScenarioSpec(scenario: SimScenario | string): ScenarioSpec {
  const normalized = normalizeScenario(scenario);
  return SCENARIO_LIST.find((item) => item.id === normalized) ?? SCENARIO_LIST[0];
}
