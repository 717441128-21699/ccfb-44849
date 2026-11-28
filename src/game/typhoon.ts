import { BAYS, type BayDef, flowAxis, rawFlowAt, speed } from './bays';
import { Rng, typhoonName } from './rng';
import type { TyphoonState } from './types';

export interface SeaState {
  flow: { x: number; z: number };
  wind: number; // m/s
  waveHeight: number; // m
  inTyphoon: boolean;
}

const FORECAST_DAYS = 3;

/** 生成下一场台风:预报只给路径锥(3 条候选路径+概率)和风级区间 */
export function spawnTyphoon(day: number, rng: Rng, count: number): TyphoonState {
  const windBase = rng.range(24, 40); // 台风级 ~ 强台风
  return {
    id: `tp-${day}`,
    name: typhoonName(day + count * 13, count),
    forecastDay: day,
    landfallDay: day + FORECAST_DAYS,
    phase: 'forecast',
    candidates: [
      { label: '偏西路径', angle: -28, prob: 0.26 },
      { label: '中线直扑', angle: 0, prob: 0.44 },
      { label: '偏东路径', angle: 28, prob: 0.3 }
    ],
    windRange: [Math.round(windBase - 4), Math.round(windBase + 5)],
    actualTrack: 0,
    actualWind: 0,
    resolved: false
  };
}

/** 登陆当天揭晓真实路径和风级(用世界种子,玩家无法提前知道) */
export function resolveTyphoon(t: TyphoonState, rng: Rng): void {
  const idx = rng.weighted(t.candidates.map((c) => c.prob));
  const base = t.candidates[idx].angle;
  t.actualTrack = base + rng.range(-9, 9);
  t.actualWind = rng.range(t.windRange[0], t.windRange[1]);
  t.resolved = true;
  t.phase = 'active';
}

/** 计算某格当前海况;台风活跃当天叠加风暴潮、风与浪 */
export function seaStateAt(
  bay: BayDef,
  col: number,
  row: number,
  hour: number,
  typhoon: TyphoonState | null
): SeaState {
  const flow = rawFlowAt(bay, col, row, hour);
  if (!typhoon || typhoon.phase !== 'active') {
    return { flow, wind: 3 + Math.sin(hour / 3) * 1.5, waveHeight: 0.35, inTyphoon: false };
  }

  const cx = (bay.cols - 1) / 2;
  const cy = (bay.rows - 1) / 2;
  const dx = (col - cx) / bay.cols;
  const dy = (row - cy) / bay.rows;
  // 格点所在方位角(相对湾口轴向)
  const sideAngle = (Math.atan2(dx, Math.max(0.15, 1 - dy)) * 180) / Math.PI;
  const align = Math.max(0, Math.cos(((typhoon.actualTrack - sideAngle) * Math.PI) / 180));
  // 湾口一排首当其冲,湾底受地形遮蔽
  const mouth = 0.55 + 0.85 * (1 - row / Math.max(1, bay.rows - 1));
  const shelterFactor = 1 - bay.shelter * 0.6;
  const wind = typhoon.actualWind * (0.5 + 0.5 * align) * mouth * shelterFactor;
  const waveHeight = Math.min(4.5, (wind / 11.5) * (1 - bay.shelter * 0.5));

  // 风暴潮:顺湾口轴向的急流
  const axis = flowAxis(bay);
  const surge = (wind / 13) * (1 - bay.shelter * 0.45);
  return {
    flow: { x: flow.x + axis.x * surge, z: flow.z + axis.z * surge },
    wind,
    waveHeight,
    inTyphoon: true
  };
}

/** 台风在各湾的大致影响描述(预报阶段,路径未揭晓时用) */
export function forecastDescription(t: TyphoonState): string {
  const [lo, hi] = t.windRange;
  return `路径锥:${t.candidates.map((c) => `${c.label}${Math.round(c.prob * 100)}%`).join('/')};预计风力 ${lo}~${hi} m/s,${t.landfallDay} 日登陆`;
}

export function bayById(id: string): BayDef {
  return BAYS.find((b) => b.id === id) ?? BAYS[1];
}

export { speed };
