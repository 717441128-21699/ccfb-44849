// 全局共享类型定义

export type PageId = 'site' | 'build' | 'live' | 'settle';

export type RaftStatus = 'normal' | 'sunk' | 'drifting' | 'lost';
export type CableKind = 'hemp' | 'nylon' | 'steel';
export type TyphoonPhase = 'forecast' | 'active' | 'passed';
export type OwnerKind = 'player' | 'npc';

export interface SegmentState {
  /** 吊绳串数 0..4 */
  ropes: number;
  /** 浮球数 0..6 */
  floats: number;
  /** 已养殖天数 */
  age: number;
  /** 每串蚝当前重量(kg),含绳重之外的蚝重 */
  oysterWeight: number;
  /** 本格蚝是否存活(触底即死) */
  alive: boolean;
  /** 本小时是否已结算过触底死亡,避免重复扣账 */
  bottomCheckedHour: number;
}

export interface CableState {
  kind: CableKind;
  /** 0..3 四个角,-1 表示加固缆 */
  corner: number;
  anchorX: number;
  anchorZ: number;
  broken: boolean;
  extra: boolean;
  /** 运行期:当前拉力 kgf */
  tension: number;
}

export interface RaftState {
  id: string;
  owner: OwnerKind;
  ownerName: string;
  bayId: string;
  col: number;
  row: number;
  segments: SegmentState[];
  cables: CableState[];
  status: RaftStatus;
  buildDay: number;
  driftDay: number;
  /** 运行期世界坐标(米) */
  x: number;
  z: number;
  /** 运行期吃水标志 */
  deckY: number;
  /** 累计收成 kg */
  harvestedKg: number;
}

export interface TyphoonCandidate {
  label: string;
  /** 相对湾口轴向的偏角(度) */
  angle: number;
  prob: number;
}

export interface TyphoonState {
  id: string;
  name: string;
  forecastDay: number;
  landfallDay: number;
  phase: TyphoonPhase;
  candidates: TyphoonCandidate[];
  windRange: [number, number];
  /** 登陆后才揭晓 */
  actualTrack: number;
  actualWind: number;
  resolved: boolean;
}

export interface LogEntry {
  day: number;
  hour: number;
  kind: 'info' | 'warn' | 'danger' | 'money';
  text: string;
}

export interface Transaction {
  day: number;
  text: string;
  amount: number;
}

export interface SeasonTotals {
  harvestedKg: number;
  revenue: number;
  compensationPaid: number;
  compensationReceived: number;
  raftLost: number;
  typhoons: number;
}

export interface GameState {
  version: number;
  seed: number;
  day: number;
  /** 0..24 小时,浮点 */
  hour: number;
  money: number;
  bayId: string | null;
  selectedRaftId: string | null;
  hoverCell: { col: number; row: number } | null;
  rafts: RaftState[];
  typhoons: TyphoonState[];
  logs: LogEntry[];
  ledger: Transaction[];
  nextTyphoonDay: number;
  season: number;
  seasonStartDay: number;
  paused: boolean;
  speed: 1 | 2 | 4;
  totals: SeasonTotals;
  gameOver: boolean;
}

export interface Vec2 {
  x: number;
  z: number;
}
