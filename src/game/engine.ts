import { depthAt, speed, type BayDef } from './bays';
import {
  CABLE_SPECS,
  CELL_SIZE,
  COLLISION_BIOMASS_LOSS,
  COMPENSATION,
  COST,
  FLOAT_BUOYANCY,
  MAX_FLOATS_PER_SEG,
  MAX_Ropes_PER_SEG,
  MATURE_WEIGHT,
  PRICE,
  RAFT_GRID,
  ROPE_LENGTH,
  SAVE_KEY,
  START_MONEY
} from './config';
import { flowAtCell, occupancy, raftBiomass } from './flow';
import { cableLoad, evaluateRaft, evaluateSegment, segmentWeight } from './forceModel';
import { Rng } from './rng';
import { bayById, resolveTyphoon, seaStateAt, spawnTyphoon } from './typhoon';
import type {
  CableKind,
  CableState,
  GameState,
  LogEntry,
  RaftState,
  SegmentState,
  TyphoonState
} from './types';

function makeSegment(): SegmentState {
  return { ropes: 0, floats: 2, age: 0, oysterWeight: 0, alive: true, bottomCheckedHour: -1 };
}

function makeCables(kind: CableKind, col: number, row: number): CableState[] {
  const half = 3.6;
  const wx = (col + 0.5) * CELL_SIZE;
  const wz = (row + 0.5) * CELL_SIZE;
  const corners: Array<[number, number]> = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half]
  ];
  return corners.map(([dx, dz], i) => ({
    kind,
    corner: i,
    anchorX: wx + dx * 1.7,
    anchorZ: wz + dz * 1.7,
    broken: false,
    extra: false,
    tension: 0
  }));
}

export function newRaft(
  id: string,
  bay: BayDef,
  col: number,
  row: number,
  day: number,
  kind: CableKind,
  owner: 'player' | 'npc',
  ownerName: string
): RaftState {
  const segments = Array.from({ length: RAFT_GRID * RAFT_GRID }, makeSegment);
  return {
    id,
    owner,
    ownerName,
    bayId: bay.id,
    col,
    row,
    segments,
    cables: makeCables(kind, col, row),
    status: 'normal',
    buildDay: day,
    driftDay: -1,
    x: (col + 0.5) * CELL_SIZE,
    z: (row + 0.5) * CELL_SIZE,
    deckY: 0,
    harvestedKg: 0
  };
}

export function createGame(seed = Date.now() % 100000): GameState {
  return {
    version: 1,
    seed,
    day: 1,
    hour: 6,
    money: START_MONEY,
    bayId: null,
    selectedRaftId: null,
    hoverCell: null,
    rafts: [],
    typhoons: [],
    logs: [],
    ledger: [],
    nextTyphoonDay: 0,
    season: 1,
    seasonStartDay: 1,
    paused: true,
    speed: 1,
    totals: {
      harvestedKg: 0,
      revenue: 0,
      compensationPaid: 0,
      compensationReceived: 0,
      raftLost: 0,
      typhoons: 0
    },
    gameOver: false
  };
}

export class GameEngine {
  state: GameState;
  rng: Rng;
  /** 每小时回调,供 UI/3D 刷新 */
  onTick: ((s: GameState) => void) | null = null;
  onLog: ((e: LogEntry) => void) | null = null;

  constructor(state?: GameState) {
    this.state = state ?? createGame();
    this.rng = new Rng(this.state.seed ^ 0x9e3779b9);
    if (this.state.nextTyphoonDay === 0) this.scheduleTyphoon();
  }

  get bay(): BayDef {
    return bayById(this.state.bayId ?? 'mid');
  }

  log(kind: LogEntry['kind'], text: string): void {
    const e: LogEntry = { day: this.state.day, hour: Math.floor(this.state.hour), kind, text };
    this.state.logs.unshift(e);
    if (this.state.logs.length > 120) this.state.logs.length = 120;
    this.onLog?.(e);
  }

  spend(amount: number, text: string): boolean {
    if (this.state.money < amount) return false;
    this.state.money -= amount;
    this.state.ledger.unshift({ day: this.state.day, text, amount: -amount });
    return true;
  }

  earn(amount: number, text: string): void {
    this.state.money += amount;
    this.state.ledger.unshift({ day: this.state.day, text, amount });
  }

  scheduleTyphoon(): void {
    // 首个台风在 12~20 天后,之后 14~26 天一场,外湾更密
    const exposure = this.state.bayId ? this.bay.typhoonExposure : 1;
    const gap = Math.round(this.rng.int(14, 26) / Math.sqrt(exposure));
    const first = this.state.nextTyphoonDay === 0 ? this.rng.int(12, 20) : 0;
    this.state.nextTyphoonDay = this.state.day + Math.max(6, first || gap);
  }

  // ---------- 经营操作 ----------

  chooseBay(bayId: string): void {
    this.state.bayId = bayId;
    this.scheduleTyphoon();
    this.populateNpcRafts();
    this.log('info', `进驻${this.bay.name},邻居们的排已在湾中`);
  }

  private populateNpcRafts(): void {
    const bay = this.bay;
    const target = Math.round(bay.cols * bay.rows * 0.28);
    let n = 0;
    let guard = 0;
    const names = ['阿福', '海叔', '阿珍', '老周', '阿强', '阿兰', '阿明', '九姐'];
    while (n < target && guard++ < 300) {
      const col = this.rng.int(0, bay.cols - 1);
      const row = this.rng.int(0, bay.rows - 1);
      if (this.raftAt(col, row)) continue;
      const r = newRaft(
        `npc-${n}`,
        bay,
        col,
        row,
        this.state.day - this.rng.int(10, 60),
        this.rng.pick(['hemp', 'nylon', 'nylon']),
        'npc',
        names[n % names.length]
      );
      for (const seg of r.segments) {
        seg.ropes = this.rng.int(2, 4);
        seg.floats = this.rng.int(2, 4);
        seg.oysterWeight = this.rng.range(20, MATURE_WEIGHT);
        seg.age = this.rng.int(5, 90);
      }
      this.state.rafts.push(r);
      n++;
    }
  }

  raftAt(col: number, row: number): RaftState | undefined {
    return this.state.rafts.find(
      (r) => r.bayId === this.bay.id && r.col === col && r.row === row && r.status !== 'lost'
    );
  }

  canBuild(col: number, row: number): { ok: boolean; reason?: string } {
    if (!this.state.bayId) return { ok: false, reason: '请先选择海湾' };
    const bay = this.bay;
    if (col < 0 || row < 0 || col >= bay.cols || row >= bay.rows)
      return { ok: false, reason: '超出海湾范围' };
    if (this.raftAt(col, row)) return { ok: false, reason: '这格已经有排了' };
    const depth = depthAt(bay, col, row, this.state.hour);
    if (depth < ROPE_LENGTH + 1.0) return { ok: false, reason: '水太浅,低潮会触底' };
    return { ok: true };
  }

  buildRaft(col: number, row: number, cable: CableKind): boolean {
    const check = this.canBuild(col, row);
    if (!check.ok) {
      this.log('warn', check.reason ?? '无法搭建');
      return false;
    }
    const cost = Math.round((COST.frame + CABLE_SPECS[cable].cost * 4) * this.bay.costFactor);
    if (!this.spend(cost, `搭建蚝排(${this.bay.name} ${col + 1}-${row + 1})含4条${CABLE_SPECS[cable].label}`)) {
      this.log('warn', '资金不足,搭不起这排');
      return false;
    }
    const id = `r${this.state.rafts.filter((r) => r.owner === 'player').length + 1}`;
    const r = newRaft(id, this.bay, col, row, this.state.day, cable, 'player', '我');
    this.state.rafts.push(r);
    this.state.selectedRaftId = r.id;
    this.log('money', `新蚝排下水:${col + 1}列${row + 1}行,4×4 段,每段预置 2 个浮球`);
    return true;
  }

  private playerRaft(id: string): RaftState | undefined {
    const r = this.state.rafts.find((x) => x.id === id);
    if (!r || r.owner !== 'player') return undefined;
    return r;
  }

  addRopes(raftId: string, segIdx: number, n: number): boolean {
    const r = this.playerRaft(raftId);
    if (!r || r.status === 'lost') return false;
    const seg = r.segments[segIdx];
    const add = Math.min(n, MAX_Ropes_PER_SEG - seg.ropes);
    if (add <= 0) return false;
    const cost = add * COST.ropeAndSeed;
    if (!this.spend(cost, `${r.id} 段${segIdx + 1} 挂${add}串蚝苗`)) {
      this.log('warn', '资金不足,蚝苗挂不上');
      return false;
    }
    seg.ropes += add;
    return true;
  }

  addFloats(raftId: string, segIdx: number, n: number): boolean {
    const r = this.playerRaft(raftId);
    if (!r || r.status === 'lost') return false;
    const seg = r.segments[segIdx];
    const add = Math.min(n, MAX_FLOATS_PER_SEG - seg.floats);
    if (add <= 0) return false;
    const cost = add * COST.float;
    if (!this.spend(cost, `${r.id} 段${segIdx + 1} 加${add}个浮球`)) return false;
    seg.floats += add;
    this.log('info', `${r.id} 第${segIdx + 1}段补了 ${add} 个浮球,浮力 ${seg.floats * FLOAT_BUOYANCY}kgf`);
    return true;
  }

  removeFloats(raftId: string, segIdx: number, n: number): boolean {
    const r = this.playerRaft(raftId);
    if (!r) return false;
    const seg = r.segments[segIdx];
    const take = Math.min(n, seg.floats - 1);
    if (take <= 0) return false;
    seg.floats -= take;
    this.earn(take * COST.floatRefund, `${r.id} 段${segIdx + 1} 拆回${take}个浮球`);
    return true;
  }

  /** 台风前加固:加 2 条同型缆,并把现有缆全部升一级强度(更换) */
  reinforce(raftId: string): boolean {
    const r = this.playerRaft(raftId);
    if (!r || r.status !== 'normal') return false;
    const order: CableKind[] = ['hemp', 'nylon', 'steel'];
    const cur = r.cables[0]?.kind ?? 'hemp';
    const nextKind = order[Math.min(2, order.indexOf(cur) + 1)];
    const upgradeCost = CABLE_SPECS[nextKind].cost * 4 - CABLE_SPECS[cur].cost * 4;
    const extraCost = CABLE_SPECS[nextKind].cost * 2;
    const cost = Math.max(0, upgradeCost) + extraCost;
    if (!this.spend(cost, `${r.id} 台风加固(升级${CABLE_SPECS[nextKind].label}+2条加固缆)`)) {
      this.log('warn', '资金不足,加固做不了');
      return false;
    }
    for (const c of r.cables) {
      c.kind = nextKind;
      c.broken = false;
    }
    const half = 3.6;
    const wx = r.x;
    const wz = r.z;
    const diag: Array<[number, number]> = [
      [0, -half * 1.9],
      [0, half * 1.9]
    ];
    diag.forEach(([dx, dz], i) => {
      r.cables.push({
        kind: nextKind,
        corner: -1,
        anchorX: wx + dx,
        anchorZ: wz + dz,
        broken: false,
        extra: true,
        tension: 0
      });
      void i;
    });
    this.log('money', `${r.id} 完成加固:6 条${CABLE_SPECS[nextKind].label},抗风能力大增`);
    return true;
  }

  /** 断缆排重新抛锚 */
  remoor(raftId: string, cable: CableKind): boolean {
    const r = this.playerRaft(raftId);
    if (!r) return false;
    const cost = CABLE_SPECS[cable].cost * 4 + COST.remoor;
    if (!this.spend(cost, `${r.id} 重新抛锚(4条${CABLE_SPECS[cable].label})`)) return false;
    // 归位到最近空格
    const bay = this.bay;
    let targetCol = Math.max(0, Math.min(bay.cols - 1, Math.round(r.x / CELL_SIZE - 0.5)));
    let targetRow = Math.max(0, Math.min(bay.rows - 1, Math.round(r.z / CELL_SIZE - 0.5)));
    const occupied = new Set(
      this.state.rafts
        .filter((o) => o !== r && o.bayId === bay.id && o.status !== 'lost')
        .map((o) => o.col * 100 + o.row)
    );
    if (occupied.has(targetCol * 100 + targetRow)) {
      outer: for (let rad = 1; rad < 4; rad++) {
        for (let dx = -rad; dx <= rad; dx++) {
          for (let dz = -rad; dz <= rad; dz++) {
            const c = targetCol + dx;
            const rr = targetRow + dz;
            if (c >= 0 && rr >= 0 && c < bay.cols && rr < bay.rows && !occupied.has(c * 100 + rr)) {
              targetCol = c;
              targetRow = rr;
              break outer;
            }
          }
        }
      }
    }
    r.col = targetCol;
    r.row = targetRow;
    r.x = (targetCol + 0.5) * CELL_SIZE;
    r.z = (targetRow + 0.5) * CELL_SIZE;
    r.cables = makeCables(cable, targetCol, targetRow);
    r.status = 'normal';
    this.log('info', `${r.id} 重新抛锚完成,位置 ${targetCol + 1}-${targetRow + 1}`);
    return true;
  }

  /** 提前收排:整排收获并拆除,台风前避险 */
  earlyRetrieve(raftId: string): number {
    const r = this.playerRaft(raftId);
    if (!r || r.status === 'lost') return 0;
    const kg = this.harvestRaft(r, true);
    this.log('money', `${r.id} 提前收排避险,共产出 ${kg.toFixed(0)}kg`);
    return kg;
  }

  harvestRaft(r: RaftState, early = false): number {
    let kg = 0;
    let revenue = 0;
    for (const seg of r.segments) {
      for (let i = 0; i < seg.ropes; i++) {
        const w = seg.oysterWeight;
        kg += w;
        if (!seg.alive) revenue += w * PRICE.dead;
        else if (w >= MATURE_WEIGHT * 0.85) revenue += w * PRICE.mature;
        else revenue += w * PRICE.immature;
      }
    }
    // 回收框架与浮球残值
    const floatCount = r.segments.reduce((a, s) => a + s.floats, 0);
    const salvage = Math.round(COST.frame * 0.35 + floatCount * COST.floatRefund);
    revenue += salvage;
    r.harvestedKg += kg;
    this.state.totals.harvestedKg += kg;
    this.state.totals.revenue += revenue;
    this.earn(Math.round(revenue), `${early ? '提前收' : '收成'} ${r.id} ${kg.toFixed(0)}kg(含残值)`);
    // 拆除
    this.state.rafts = this.state.rafts.filter((x) => x.id !== r.id);
    if (this.state.selectedRaftId === r.id) this.state.selectedRaftId = null;
    return kg;
  }

  harvestAll(): void {
    const mine = this.state.rafts.filter((r) => r.owner === 'player' && r.status !== 'lost');
    if (!mine.length) {
      this.log('warn', '没有可收的排');
      return;
    }
    for (const r of [...mine]) this.harvestRaft(r);
    this.log('money', `本季收成结算完成,余额 ${Math.round(this.state.money)} 元`);
  }

  // ---------- 时间推进 ----------

  advance(dtSeconds: number): void {
    if (this.state.paused || this.state.gameOver) return;
    const dayRate = dtSeconds / 10; // 10 秒一天
    this.state.hour += dayRate * 24 * this.state.speed;
    while (this.state.hour >= 24) {
      this.state.hour -= 24;
      this.state.day++;
      this.onNewDay();
    }
    this.hourlyTick();
    this.onTick?.(this.state);
  }

  private onNewDay(): void {
    // 每日生长结算(新排当天不计)
    if (this.state.bayId) {
      const bay = this.bay;
      const occupied = occupancy(bay, this.state.rafts);
      for (const r of this.state.rafts) {
        if (r.bayId !== bay.id || r.status === 'lost' || r.buildDay === this.state.day) continue;
        if (r.status === 'sunk') {
          for (const seg of r.segments) seg.age++;
          continue;
        }
        const fi = flowAtCell(bay, r.col, r.row, this.state.hour, occupied);
        const sp = speed(fi.effective);
        for (const seg of r.segments) {
          seg.age++;
          if (!seg.alive) continue;
          // NPC 排按略保守的节奏生长
          const g = r.owner === 'npc'
            ? this.dailyGrowthFor(seg, sp) * 0.85
            : this.dailyGrowthFor(seg, sp);
          seg.oysterWeight = Math.min(MATURE_WEIGHT * 1.12, seg.oysterWeight + g);
        }
      }
    }
    // 台风生成与阶段推进
    if (
      this.state.day >= this.state.nextTyphoonDay - 3 &&
      !this.state.typhoons.some((t) => t.phase !== 'passed')
    ) {
      const tp = spawnTyphoon(this.state.day, this.rng, this.state.typhoons.length);
      this.state.typhoons.unshift(tp);
      this.log('warn', `台风预报:${tp.name} 生成!${tp.landfallDay} 日可能登陆,路径锥已标出`);
    }
    for (const t of this.state.typhoons) {
      if (t.phase === 'forecast' && this.state.day >= t.landfallDay) {
        resolveTyphoon(t, this.rng);
        this.state.totals.typhoons++;
        this.log('danger', `台风 ${t.name} 登陆!真实路径:偏${t.actualTrack >= 0 ? '东' : '西'} ${Math.abs(t.actualTrack).toFixed(0)}°,风力 ${t.actualWind.toFixed(0)}m/s`);
        this.resolveTyphoonImpacts(t);
      }
      if (t.phase === 'active' && this.state.day >= t.landfallDay + 1) {
        t.phase = 'passed';
        this.afterTyphoon(t);
      }
    }
    if (this.state.day >= this.state.nextTyphoonDay + 1 && !this.state.typhoons.some((t) => t.phase !== 'passed')) {
      this.scheduleTyphoon();
    }
    // 季节:120 天
    if (this.state.day - this.state.seasonStartDay >= 120) {
      this.endSeason();
    }
  }

  private endSeason(): void {
    this.log('info', '一个养殖季(120天)结束,可继续下一季,余额与排保留');
    this.state.season++;
    this.state.seasonStartDay = this.state.day;
    this.state.totals = {
      harvestedKg: 0,
      revenue: 0,
      compensationPaid: 0,
      compensationReceived: 0,
      raftLost: 0,
      typhoons: 0
    };
  }

  hourlyTick(): void {
    const bay = this.bay;
    const hour = this.state.hour;
    const activeTp = this.state.typhoons.find((t) => t.phase === 'active') ?? null;

    for (const r of this.state.rafts) {
      if (r.bayId !== bay.id || r.status === 'lost') continue;
      const depths = r.segments.map((_, i) => {
        const c = i % RAFT_GRID;
        const rr = Math.floor(i / RAFT_GRID);
        return depthAt(bay, r.col + c - 1.5, r.row + rr - 1.5, hour);
      });

      if (r.status === 'normal' || r.status === 'sunk') {
        const load = evaluateRaft(r, depths);
        r.deckY = load.avgDeckY;

        // 触底死亡:按段判定
        r.segments.forEach((seg, i) => {
          const info = evaluateSegment(seg, depths[i]);
          if (seg.alive && seg.ropes > 0 && info.touchesBottom && seg.bottomCheckedHour !== this.hourKey()) {
            seg.bottomCheckedHour = this.hourKey();
            seg.alive = false;
            if (r.owner === 'player') {
              this.log(
                'danger',
                `${r.id} 第${i + 1}段绳头扎进海底(水深${depths[i].toFixed(1)}m),${seg.ropes} 串蚝窒息死亡!`
              );
            }
          }
        });

        if (r.status === 'normal' && load.sinking) {
          r.status = 'sunk';
          if (r.owner === 'player')
            this.log('danger', `${r.id} 浮力严重不足,排面被压入水中!快加浮球,否则吊串全灭`);
        } else if (r.status === 'sunk' && !load.sinking) {
          r.status = 'normal';
          if (r.owner === 'player') this.log('info', `${r.id} 浮力恢复,重新浮起`);
        }

        // 生长已移到 onNewDay 按天结算
      }
    }
  }

  private hourKey(): number {
    return this.state.day * 24 + Math.floor(this.state.hour);
  }

  private dailyGrowthFor(seg: SegmentState, effSpeed: number): number {
    // 与 flow.ts 同公式,内联避免循环依赖
    if (!seg.alive || seg.oysterWeight >= MATURE_WEIGHT * 1.12) return 0;
    const flowScore = Math.max(0.12, Math.min(1.3, effSpeed / 0.42));
    const matureFactor = 1 - 0.45 * Math.min(1, seg.oysterWeight / MATURE_WEIGHT);
    return Math.max(0.1, 2.1 * flowScore * matureFactor);
  }

  // ---------- 台风:缆绳断裂、漂移、碰撞 ----------

  private resolveTyphoonImpacts(t: TyphoonState): void {
    const bay = this.bay;
    const hour = this.state.hour;
    for (const r of this.state.rafts) {
      if (r.bayId !== bay.id || r.status === 'lost' || r.status === 'drifting') continue;
      const sea = seaStateAt(bay, r.col, r.row, hour, t);
      const flowSp = speed(sea.flow);
      // 逐根缆判断裂:断裂后剩余缆分担更大荷载,级联
      const load = cableLoad(
        r.cables.filter((c) => !c.broken).length,
        flowSp,
        sea.wind,
        sea.waveHeight
      );
      for (const c of r.cables) {
        if (c.broken) continue;
        const spec = CABLE_SPECS[c.kind];
        c.tension = load.peakTension * (0.85 + this.rng.range(0, 0.3));
        if (c.tension > spec.strength) {
          c.broken = true;
          if (r.owner === 'player')
            this.log(
              'danger',
              `${r.id} 一条${spec.label}被拉断(拉力 ${c.tension.toFixed(0)}kgf > 强度 ${spec.strength}kgf)`
            );
          // 重新计算剩余缆荷载
          const reload = cableLoad(
            r.cables.filter((x) => !x.broken).length,
            flowSp,
            sea.wind,
            sea.waveHeight
          );
          for (const k of r.cables) if (!k.broken) k.tension = reload.peakTension;
        }
      }
      const intact = r.cables.filter((c) => !c.broken).length;
      if (intact === 0) {
        r.status = 'drifting';
        r.driftDay = this.state.day;
        if (r.owner === 'player')
          this.log('danger', `${r.id} 锚缆全部断裂,整排被风浪卷走!`);
        else this.log('warn', `${r.ownerName}家的排缆全断,正在漂`);
      } else if (r.owner === 'player') {
        this.log(
          'warn',
          `${r.id} 扛过台风峰值,剩 ${intact}/${r.cables.length} 条缆,峰值拉力 ${load.peakTension.toFixed(0)}kgf`
        );
      }
    }
    this.resolveDrift(t);
  }

  /** 漂移:按风暴流方向推进,撞到在锚排即赔偿 */
  private resolveDrift(t: TyphoonState): void {
    const bay = this.bay;
    const drifting = this.state.rafts.filter((r) => r.status === 'drifting' && r.bayId === bay.id);
    for (const r of drifting) {
      const sea = seaStateAt(bay, r.col, r.row, this.state.hour, t);
      const sp = speed(sea.flow);
      const ux = sp > 0.01 ? sea.flow.x / sp : 0;
      const uz = sp > 0.01 ? sea.flow.z / sp : 0;
      const driftDist = Math.min(CELL_SIZE * 4.5, sp * 3600 * 6 * 0.05); // 风暴 6 小时漂移,封顶 4.5 格
      const steps = Math.max(3, Math.round(driftDist / (CELL_SIZE * 0.5)));
      let hit: RaftState | null = null;
      for (let s = 0; s < steps && !hit; s++) {
        r.x += ux * CELL_SIZE * 0.8;
        r.z += uz * CELL_SIZE * 0.8;
        const cc = Math.floor(r.x / CELL_SIZE);
        const cr = Math.floor(r.z / CELL_SIZE);
        const other = this.state.rafts.find(
          (o) =>
            o !== r &&
            o.bayId === bay.id &&
            o.status !== 'lost' &&
            o.status !== 'drifting' &&
            o.col === cc &&
            o.row === cr
        );
        if (other) hit = other;
      }
      if (hit) {
        this.collision(r, hit);
        r.status = 'lost';
        this.state.totals.raftLost += r.owner === 'player' ? 1 : 0;
      } else if (
        r.x < -CELL_SIZE ||
        r.z < -CELL_SIZE ||
        r.x > bay.cols * CELL_SIZE + CELL_SIZE ||
        r.z > bay.rows * CELL_SIZE + CELL_SIZE
      ) {
        r.status = 'lost';
        this.state.totals.raftLost += r.owner === 'player' ? 1 : 0;
        if (r.owner === 'player') this.log('danger', `${r.id} 被冲出海湾,杳无音信,整排损失`);
      }
    }
  }

  private collision(drifter: RaftState, victim: RaftState): void {
    // 撞排者赔偿;NPC 撞玩家,玩家得钱
    const pay = COMPENSATION;
    const biomassLoss = raftBiomass(victim) * COLLISION_BIOMASS_LOSS;
    for (const seg of victim.segments) {
      if (seg.alive) seg.oysterWeight = Math.max(0, seg.oysterWeight * (1 - COLLISION_BIOMASS_LOSS));
    }
    if (drifter.owner === 'player') {
      this.state.money -= pay;
      this.state.totals.compensationPaid += pay;
      this.state.ledger.unshift({
        day: this.state.day,
        text: `撞坏${victim.ownerName}家的排,赔偿+自身排报废`,
        amount: -pay
      });
      this.log('danger', `你的 ${drifter.id} 撞上${victim.ownerName}家的排!赔偿 ${pay} 元,自家排报废,对方掉蚝约 ${biomassLoss.toFixed(0)}kg`);
      if (this.state.money < 0) {
        this.state.gameOver = true;
        this.state.paused = true;
      }
    } else if (victim.owner === 'player') {
      this.state.money += pay;
      this.state.totals.compensationReceived += pay;
      this.state.ledger.unshift({
        day: this.state.day,
        text: `${drifter.ownerName}的排撞坏你的排,收到赔偿`,
        amount: pay
      });
      this.log('money', `${drifter.ownerName}家的漂移排撞上你的 ${victim.id},赔你 ${pay} 元,你的蚝掉了约 ${biomassLoss.toFixed(0)}kg`);
    } else {
      this.log('info', `${drifter.ownerName}家的排撞上${victim.ownerName}家的排,赔了 ${pay} 元`);
    }
  }

  private afterTyphoon(t: TyphoonState): void {
    const bay = this.bay;
    // 幸存漂移排(未撞未丢)停在海面,需要重新抛锚
    for (const r of this.state.rafts) {
      if (r.bayId !== bay.id) continue;
      if (r.status === 'drifting') {
        const cc = Math.max(0, Math.min(bay.cols - 1, Math.floor(r.x / CELL_SIZE)));
        const cr = Math.max(0, Math.min(bay.rows - 1, Math.floor(r.z / CELL_SIZE)));
        r.col = cc;
        r.row = cr;
        if (r.owner === 'player')
          this.log('warn', `${r.id} 侥幸没撞排,但已脱锚停在 ${cc + 1}-${cr + 1},花钱重新抛锚才能继续养`);
      }
      for (const c of r.cables) c.tension = 0;
    }
    this.log('info', `台风 ${t.name} 过境结束,去海况页查看各排受损情况`);
    void t;
  }

  // ---------- 存档 ----------

  save(): void {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.state));
    } catch {
      /* 存储不可用时忽略 */
    }
  }

  static load(): GameState | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? (JSON.parse(raw) as GameState) : null;
    } catch {
      return null;
    }
  }
}

export function segmentLoadPreview(seg: SegmentState, depth: number) {
  return evaluateSegment(seg, depth);
}

export function segmentWeightOf(seg: SegmentState): number {
  return segmentWeight(seg);
}
