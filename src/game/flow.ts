import { speed, type BayDef, rawFlowAt } from './bays';
import {
  DAILY_GAIN_AT_FULL_FLOW,
  MATURE_WEIGHT,
  MAX_FLOATS_PER_SEG,
  MAX_Ropes_PER_SEG,
  MIN_GROWTH
} from './config';
import type { RaftState, SegmentState } from './types';

export interface FlowInfo {
  raw: { x: number; z: number };
  /** 被上游排遮挡后的实际流速向量 */
  effective: { x: number; z: number };
  factor: number;
  blockedBy: number;
}

const occupiedCache = new WeakMap<BayDef, Set<number>>();

function key(col: number, row: number): number {
  return row * 1000 + col;
}

/** 计算全湾占用格集合(存活/在位的排) */
export function occupancy(bay: BayDef, rafts: RaftState[]): Set<number> {
  const set = new Set<number>();
  for (const r of rafts) {
    if (r.bayId === bay.id && r.status !== 'lost' && r.status !== 'drifting') {
      set.add(key(r.col, r.row));
    }
  }
  occupiedCache.set(bay, set);
  return set;
}

/**
 * 水流遮挡:沿来流方向上游 3 格锥区内每有一个排,
 * 本格流速折减 22%,最多折减 65%。里侧排明显变慢。
 */
export function flowAtCell(
  bay: BayDef,
  col: number,
  row: number,
  hour: number,
  occupied: Set<number>
): FlowInfo {
  const raw = rawFlowAt(bay, col, row, hour);
  const sp = speed(raw);
  if (sp < 0.02) return { raw, effective: raw, factor: 1, blockedBy: 0 };

  const ux = raw.x / sp;
  const uz = raw.z / sp;
  let blockers = 0;
  for (let d = 1; d <= 3; d++) {
    const bc = Math.round(col - ux * d);
    const br = Math.round(row - uz * d);
    if (occupied.has(key(bc, br))) blockers++;
    // 锥区侧翼
    const perpX = -uz;
    const perpZ = ux;
    if (d >= 2) {
      if (occupied.has(key(Math.round(bc + perpX), Math.round(br + perpZ)))) blockers++;
      if (occupied.has(key(Math.round(bc - perpX), Math.round(br - perpZ)))) blockers++;
    }
  }
  const factor = Math.max(0.35, 1 - 0.22 * blockers);
  return {
    raw,
    factor,
    blockedBy: blockers,
    effective: { x: raw.x * factor, z: raw.z * factor }
  };
}

/** 一串蚝每天增重(kg):流速越快饵料越多,0.5m/s 为满速基准 */
export function dailyGrowth(seg: SegmentState, effFlowSpeed: number): number {
  if (!seg.alive || seg.oysterWeight >= MATURE_WEIGHT * 1.12) return 0;
  const flowScore = Math.max(0.12, Math.min(1.3, effFlowSpeed / 0.42));
  // 接近成熟时生长放缓
  const matureFactor = 1 - 0.45 * Math.min(1, seg.oysterWeight / MATURE_WEIGHT);
  return Math.max(0.1, DAILY_GAIN_AT_FULL_FLOW * flowScore * matureFactor);
}

export function raftBiomass(raft: RaftState): number {
  return raft.segments.reduce((a, s) => a + (s.alive ? s.ropes * s.oysterWeight : 0), 0);
}

export function capacityText(seg: SegmentState): string {
  return `吊串 ${seg.ropes}/${MAX_Ropes_PER_SEG} · 浮球 ${seg.floats}/${MAX_FLOATS_PER_SEG}`;
}
