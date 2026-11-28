import {
  AIR_DRAG_AREA,
  CURRENT_DRAG,
  EMPTY_ROPE_MASS,
  FLOAT_BUOYANCY,
  FLOAT_DROP,
  FLOAT_HEIGHT,
  FLOAT_MASS,
  FRAME_MASS_PER_SEG,
  FRAME_RESERVE_BUOYANCY,
  RAFT_THICKNESS,
  ROPE_LENGTH
} from './config';
import type { RaftState, SegmentState } from './types';

export interface SegmentLoad {
  weight: number; // kgf
  capacity: number; // 浮球满载浮力 kgf
  /** 平衡时排面相对水面高度(m),负为入水 */
  deckY: number;
  /** 绳头相对水面的高度(m) */
  ropeTipY: number;
  /** 绳头是否触底 */
  touchesBottom: boolean;
  /** 超载比例 (weight-capacity)/capacity */
  overload: number;
}

/** 某段排总重量 */
export function segmentWeight(seg: SegmentState): number {
  return (
    FRAME_MASS_PER_SEG +
    seg.floats * FLOAT_MASS +
    seg.ropes * (EMPTY_ROPE_MASS + seg.oysterWeight)
  );
}

/** 给定排面高度 y(相对水面),该段能提供的浮力 kgf */
function buoyancyAt(seg: SegmentState, y: number): number {
  // 浮球:顶部 y-FLOAT_DROP,底部再减 FLOAT_HEIGHT
  const floatTop = y - FLOAT_DROP;
  const floatSub = Math.min(1, Math.max(0, (-floatTop) / FLOAT_HEIGHT + 0.5));
  const floatBuoy = seg.floats * FLOAT_BUOYANCY * floatSub;
  // 框架管自身入水后的储备浮力
  const frameSub = Math.min(1, Math.max(0, (RAFT_THICKNESS / 2 - y) / RAFT_THICKNESS));
  return floatBuoy + FRAME_RESERVE_BUOYANCY * frameSub;
}

/** 二分求浮力平衡高度 */
function equilibriumY(seg: SegmentState, weight: number): number {
  let lo = -4;
  let hi = 0.6;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (buoyancyAt(seg, mid) >= weight) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function evaluateSegment(
  seg: SegmentState,
  depth: number
): SegmentLoad {
  const weight = segmentWeight(seg);
  const capacity = seg.floats * FLOAT_BUOYANCY + FRAME_RESERVE_BUOYANCY;
  const deckY = equilibriumY(seg, weight);
  const ropeTipY = deckY - ROPE_LENGTH;
  return {
    weight,
    capacity: seg.floats * FLOAT_BUOYANCY,
    deckY,
    ropeTipY,
    touchesBottom: ropeTipY <= -depth,
    overload: Math.max(0, (weight - capacity) / Math.max(1, capacity))
  };
}

export interface RaftLoad {
  segments: SegmentLoad[];
  avgDeckY: number;
  totalWeight: number;
  totalBuoy: number;
  /** 最深一段的绳头高度 */
  minRopeTipY: number;
  sinking: boolean;
}

export function evaluateRaft(raft: RaftState, depths: number[]): RaftLoad {
  const segments = raft.segments.map((seg, i) => evaluateSegment(seg, depths[i]));
  const avgDeckY = segments.reduce((a, s) => a + s.deckY, 0) / segments.length;
  const totalWeight = segments.reduce((a, s) => a + s.weight, 0);
  const totalBuoy = segments.reduce((a, s) => a + s.capacity, 0);
  const minRopeTipY = Math.min(...segments.map((s) => s.ropeTipY));
  return {
    segments,
    avgDeckY,
    totalWeight,
    totalBuoy,
    minRopeTipY,
    sinking: avgDeckY < -2.2
  };
}

export interface CableLoad {
  /** 峰值拉力 kgf */
  peakTension: number;
  /** 平均拉力 kgf */
  meanTension: number;
  /** 水平外荷载 kgf */
  horizontalForce: number;
}

/**
 * 锚缆受力:水流拖曳 + 风压 + 波浪冲击,由所有未断缆平均分担,
 * 乘以不均匀系数(迎流侧缆绳受力更大)。
 */
export function cableLoad(
  intactCables: number,
  flowSpeed: number,
  wind: number,
  waveHeight: number
): CableLoad {
  const waterForce = CURRENT_DRAG * flowSpeed;
  const windForce = 0.062 * AIR_DRAG_AREA * wind * wind;
  const base = waterForce + windForce;
  if (intactCables <= 0) {
    return { peakTension: Infinity, meanTension: Infinity, horizontalForce: base };
  }
  const waveFactor = 1 + Math.min(1.2, waveHeight * 0.35);
  const uneven = 1.28;
  const mean = (base * waveFactor) / intactCables;
  return {
    peakTension: mean * uneven,
    meanTension: mean,
    horizontalForce: base
  };
}
