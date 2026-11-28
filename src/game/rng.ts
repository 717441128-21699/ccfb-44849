// 可复现的种子随机(mulberry32),台风路径/风级用同一套种子结算

export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  pick<T>(arr: T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** 按权重挑下标 */
  weighted(weights: number[]): number {
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r <= 0) return i;
    }
    return weights.length - 1;
  }
}

const TYPHOON_NAMES = [
  '海燕', '榕树', '黄蜂', '鹦鹉', '黑格比', '莫拉菲', '暹芭', '马鞍',
  '纳沙', '珊瑚', '玛娃', '古超', '泰利', '杜苏芮', '苏拉', '海葵'
];

export function typhoonName(seed: number, n: number): string {
  return TYPHOON_NAMES[(seed + n * 7) % TYPHOON_NAMES.length];
}
