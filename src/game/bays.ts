import type { Vec2 } from './types';

export interface BayDef {
  id: string;
  name: string;
  desc: string;
  cols: number;
  rows: number;
  /** 平均水深(米),湾口更浅/更深按 depthAt 修正 */
  baseDepth: number;
  /** 潮流基底流速 m/s */
  baseFlow: number;
  /** 地形遮蔽系数 0..1,越大台风浪越小 */
  shelter: number;
  /** 台风来袭概率倍率 */
  typhoonExposure: number;
  /** 湾口方向(度),潮流主轴方向 */
  inletAngleDeg: number;
  /** 建排成本倍率 */
  costFactor: number;
}

export const BAYS: BayDef[] = [
  {
    id: 'inner',
    name: '内湾·葫芦澳',
    desc: '群山环抱的内湾,风浪小、台风弱,但水道狭窄流速慢,蚝长得慢。新手友好。',
    cols: 7,
    rows: 6,
    baseDepth: 8,
    baseFlow: 0.28,
    shelter: 0.78,
    typhoonExposure: 0.45,
    inletAngleDeg: 0,
    costFactor: 0.9
  },
  {
    id: 'mid',
    name: '中湾·青沙湾',
    desc: '半开放沙底海湾,流速适中、水深合适,台风有岸线遮挡,是大多数蚝农的选择。',
    cols: 9,
    rows: 8,
    baseDepth: 11,
    baseFlow: 0.5,
    shelter: 0.45,
    typhoonExposure: 0.8,
    inletAngleDeg: -25,
    costFactor: 1
  },
  {
    id: 'outer',
    name: '外湾·流口门',
    desc: '直面大海的湾口门,急流带来丰富饵料,蚝长得飞快;水深浪大,台风直扑,锚缆和浮球都得下重本。',
    cols: 10,
    rows: 9,
    baseDepth: 16,
    baseFlow: 0.82,
    shelter: 0.12,
    typhoonExposure: 1.35,
    inletAngleDeg: 15,
    costFactor: 1.2
  }
];

/** 半日潮:一天两次涨落,振幅按湾型 */
export function tidalLevel(bay: BayDef, hour: number): number {
  const amp = bay.id === 'outer' ? 2.6 : bay.id === 'mid' ? 2.0 : 1.4;
  // 半日周期 12.42h,各湾有相位差
  const phase = { inner: 0.6, mid: 2.1, outer: 3.4 }[bay.id] ?? 0;
  const t = ((hour + phase) / 12.42) * Math.PI * 2;
  // 主潮 + 小潮差调制
  return amp * Math.cos(t) + amp * 0.22 * Math.cos(t * 2 + 0.8);
}

/** 某格的水深(米),低潮面为基准 */
export function depthAt(bay: BayDef, col: number, row: number, hour: number): number {
  const cx = (bay.cols - 1) / 2;
  const cy = (bay.rows - 1) / 2;
  const dx = (col - cx) / bay.cols;
  const dy = (row - cy) / bay.rows;
  // 湾口(row 小的一侧)更深,两侧变浅,模拟冲刷深槽
  const channel = -1.6 * dy + 1.1 * (1 - Math.min(1, dx * dx * 2.2));
  const shoal = bay.id === 'outer' ? -1.8 * Math.max(0, Math.abs(dx) - 0.35) : 0;
  return Math.max(3.2, bay.baseDepth + channel + shoal + tidalLevel(bay, hour));
}

/** 潮流主轴单位向量(湾口方向) */
export function flowAxis(bay: BayDef): Vec2 {
  const a = (bay.inletAngleDeg * Math.PI) / 180;
  return { x: Math.sin(a), z: -Math.cos(a) };
}

/**
 * 单格原始流速(不考虑遮挡):涨潮往湾内、落潮往湾口,大小随地形变化。
 * 返回带方向的向量 m/s。
 */
export function rawFlowAt(bay: BayDef, col: number, row: number, hour: number): Vec2 {
  const cx = (bay.cols - 1) / 2;
  const dx = (col - cx) / bay.cols;
  // 中央深槽流急,岸边流缓
  const terrainFactor = 1 - 0.55 * Math.min(1, Math.abs(dx) * 1.8);
  // 湾口(row 小)与外海交换强
  const mouthFactor = 1 + 0.35 * (1 - row / Math.max(1, bay.rows - 1));
  const tidePhase = -Math.sin(((hour + 1.2) / 12.42) * Math.PI * 2);
  const speed = bay.baseFlow * terrainFactor * mouthFactor * (0.55 + 0.45 * Math.abs(tidePhase));
  const axis = flowAxis(bay);
  // 转流时叠加横向回流
  const lateral = Math.cos(((hour + 1.2) / 12.42) * Math.PI * 2) * 0.12 * (1 - terrainFactor);
  const sign = tidePhase >= 0 ? 1 : -1;
  return {
    x: axis.x * speed * sign + -axis.z * lateral,
    z: axis.z * speed * sign + axis.x * lateral
  };
}

export function speed(v: Vec2): number {
  return Math.hypot(v.x, v.z);
}
