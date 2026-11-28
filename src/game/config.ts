import type { CableKind } from './types';

/** 时间:现实 10 秒 = 游戏 1 天(1x) */
export const DAY_SECONDS = 10;
export const HOURS_PER_DAY = 24;

/** 物理单位:米、kg、N */
export const GRAVITY = 9.82;
/** 浮球完全淹没时单球浮力 kgf */
export const FLOAT_BUOYANCY = 50;
export const FLOAT_MASS = 2;
export const FLOAT_HEIGHT = 0.5;
/** 浮球顶部在排面下 0.35m */
export const FLOAT_DROP = 0.35;
/** 排框厚度 */
export const RAFT_THICKNESS = 0.35;
/** 每段排框自重 kg */
export const FRAME_MASS_PER_SEG = 12;
/** 排框完全入水后每段塑料管的储备浮力 kgf */
export const FRAME_RESERVE_BUOYANCY = 18;
/** 每段排边长(米),整排 4x4 = 8m */
export const SEG_SIZE = 2;
export const RAFT_GRID = 4;
export const RAFT_SIZE = SEG_SIZE * RAFT_GRID;

/** 空吊绳(含绳夹)重量 kg */
export const EMPTY_ROPE_MASS = 3;
/** 吊绳长度(米),绳头低于排面 4.5m */
export const ROPE_LENGTH = 4.5;
/** 每段最多挂几串 */
export const MAX_Ropes_PER_SEG = 4;
export const MAX_FLOATS_PER_SEG = 10;

/** 养殖 */
export const MATURE_WEIGHT = 110; // kg/串
export const MATURE_DAYS = 100;
export const DAILY_GAIN_AT_FULL_FLOW = 2.1; // kg/天
export const MIN_GROWTH = 0.1;

/** 缆绳参数:断裂强度 kgf、弹簧刚度 N/m、单价 */
export interface CableSpec {
  kind: CableKind;
  label: string;
  strength: number;
  stiffness: number;
  cost: number;
  desc: string;
}

export const CABLE_SPECS: Record<CableKind, CableSpec> = {
  hemp: {
    kind: 'hemp',
    label: '麻绳',
    strength: 500,
    stiffness: 8000,
    cost: 100,
    desc: '便宜,大风浪容易断'
  },
  nylon: {
    kind: 'nylon',
    label: '尼龙缆',
    strength: 1100,
    stiffness: 5000,
    cost: 240,
    desc: '有弹性,中型台风能扛'
  },
  steel: {
    kind: 'steel',
    label: '钢缆',
    strength: 2200,
    stiffness: 12000,
    cost: 460,
    desc: '强度高,直扑台风也未必断'
  }
};

/** 经营成本与售价 */
export const COST = {
  frame: 1800, // 整排竹/塑料管框架(含 4 条麻绳)
  float: 40,
  ropeAndSeed: 25, // 一串吊绳+蚝苗
  remoor: 500, // 断缆后重新抛锚
  floatRefund: 18, // 拆浮球回收
  ropeRefund: 6
};

export const PRICE = {
  mature: 2.1, // 元/kg 达标蚝
  immature: 1.05,
  dead: 0.15
};

/** 碰撞赔偿:撞排者赔给被撞者 */
export const COMPENSATION = 1500;
/** 被撞一方蚝的生物量损失比例 */
export const COLLISION_BIOMASS_LOSS = 0.15;

export const START_MONEY = 55000;

/** 海湾格子(米),一格正好放一排 */
export const CELL_SIZE = 12;

/** 水流拖曳系数(整体排):N 每 m/s 流速差 */
export const CURRENT_DRAG = 1150;
export const AIR_DRAG_AREA = 4.2;

/** 存档 */
export const SAVE_KEY = 'oyster-raft-save-v1';
