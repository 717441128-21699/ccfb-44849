// 无头冒烟测试:npx tsx src/test/smoke.ts
import { createGame, GameEngine } from '../game/engine';
import { BAYS, depthAt, speed, rawFlowAt } from '../game/bays';
import { MATURE_WEIGHT, ROPE_LENGTH } from '../game/config';
import { evaluateRaft, evaluateSegment } from '../game/forceModel';
import { occupancy, flowAtCell } from '../game/flow';

let failures = 0;
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++;
    console.error('❌ FAIL:', msg);
  } else {
    console.log('✅', msg);
  }
}

function findFreeCell(engine: GameEngine, preferRow: number): { col: number; row: number } {
  for (const row of [preferRow, ...Array.from({ length: BAYS[1].rows }, (_, i) => i)]) {
    for (let col = 0; col < BAYS[1].cols; col++) {
      if (!engine.raftAt(col, row)) return { col, row };
    }
  }
  throw new Error('湾里没有空格了');
}

const engine = new GameEngine(createGame(42));
engine.state.paused = false;
engine.chooseBay('mid');
const bay = BAYS[1];

// ---------- 1. 建排与浮力 ----------
assert(engine.buildRaft(2, 3, 'hemp'), '麻绳排搭建成功');
const raft = engine.state.rafts.find((r) => r.owner === 'player')!;
for (let i = 0; i < 16; i++) engine.addRopes(raft.id, i, 4);
const emptyLoad = evaluateSegment(raft.segments[0], 12);
console.log('   空串重量:', emptyLoad.weight.toFixed(1), 'kgf, 浮力:', emptyLoad.capacity, 'kgf');

// ---------- 2. 生长、超载与下沉(先把台风推远,避免干扰) ----------
engine.state.nextTyphoonDay = engine.state.day + 400;
for (let d = 0; d < 110; d++) engine.advance(10);
console.log('   110天后样段蚝重:', raft.segments[0].oysterWeight.toFixed(1), 'kg/串');
assert(raft.segments[0].oysterWeight > 15, '蚝随时间明显增重(中湾缓流约20kg)');
let sawOverload = false;
for (const s of raft.segments) if (evaluateSegment(s, 10).overload > 0) sawOverload = true;
assert(sawOverload, '蚝长大后出现超载段(重量>浮球浮力)');
assert(raft.status === 'sunk', `超载排被压沉(status=${raft.status})`);

// 补浮球 -> 重新浮起
for (let i = 0; i < 16; i++) engine.addFloats(raft.id, i, 8);
engine.advance(10);
const depths = raft.segments.map((_, i) => {
  const c = i % 4;
  const rr = Math.floor(i / 4);
  return depthAt(bay, raft.col + c - 1.5, raft.row + rr - 1.5, engine.state.hour);
});
const loadAfter = evaluateRaft(raft, depths);
assert(loadAfter.avgDeckY > -1, '补足浮球后排重新浮起(deckY=' + loadAfter.avgDeckY.toFixed(2) + ')');
assert(raft.status === 'normal', `浮球补足后状态恢复 normal(${raft.status})`);

// ---------- 3. 触底死亡(浅水内湾 + 零浮球重排) ----------
const innerEngine = new GameEngine(createGame(7));
innerEngine.state.paused = false;
innerEngine.chooseBay('inner');
const innerBay = BAYS[0];
let shallowCell: { col: number; row: number; depth: number } | null = null;
for (let row = 0; row < innerBay.rows; row++) {
  for (let col = 0; col < innerBay.cols; col++) {
    if (innerEngine.raftAt(col, row)) continue;
    let minD = Infinity;
    for (let h = 0; h < 25; h++) minD = Math.min(minD, depthAt(innerBay, col, row, h));
    if (!shallowCell || minD < shallowCell.depth) shallowCell = { col, row, depth: minD };
  }
}
assert(shallowCell !== null, '内湾找到浅水格');
assert(innerEngine.buildRaft(shallowCell!.col, shallowCell!.row, 'hemp'), '浅水格搭建排');
const r2 = innerEngine.state.rafts.find((r) => r.owner === 'player')!;
for (let i = 0; i < 16; i++) innerEngine.addRopes(r2.id, i, 4);
r2.segments.forEach((s) => {
  s.oysterWeight = 100;
  s.floats = 0;
});
let lowHour = 0;
for (let h = 0; h < 25; h++) {
  if (depthAt(innerBay, r2.col, r2.row, h) < depthAt(innerBay, r2.col, r2.row, lowHour)) lowHour = h;
}
innerEngine.state.hour = lowHour;
const dLow = depthAt(innerBay, r2.col, r2.row, lowHour);
const segCheck = evaluateSegment(r2.segments[0], dLow);
console.log('   浅水格低潮水深', dLow.toFixed(1), 'm 绳头', segCheck.ropeTipY.toFixed(1), 'm 触底=', segCheck.touchesBottom);
assert(segCheck.touchesBottom, '无浮球重排在低潮时绳头触底');
innerEngine.hourlyTick();
assert(r2.segments.some((s) => !s.alive), '触底段的蚝被判定死亡');

// ---------- 4. 水流遮挡:构造上游排 ----------
// 找一个流速明显的时刻和格子,沿上游建排后下游应折减
let probe = { col: 4, row: 4, hour: 12 };
for (const h of [3, 6, 9, 15, 18, 21]) {
  const v = speed(rawFlowAt(bay, 4, 4, h));
  if (v > speed(rawFlowAt(bay, probe.col, probe.row, probe.hour))) probe = { col: 4, row: 4, hour: h };
}
const occ0 = new Set<number>();
const before = flowAtCell(bay, probe.col, probe.row, probe.hour, occ0);
const dir = before.raw;
const sp0 = speed(dir);
const upCol = Math.round(probe.col - (dir.x / sp0));
const upRow = Math.round(probe.row - (dir.z / sp0));
if (!engine.raftAt(upCol, upRow) && upCol >= 0 && upRow >= 0 && upCol < bay.cols && upRow < bay.rows) {
  engine.buildRaft(upCol, upRow, 'hemp');
}
const occ1 = occupancy(bay, engine.state.rafts);
const after = flowAtCell(bay, probe.col, probe.row, probe.hour, occ1);
console.log('   上游建排前后流速因子:', before.factor.toFixed(2), '->', after.factor.toFixed(2));
assert(after.factor < before.factor, '上游排遮挡使下游流速明显变慢');

// ---------- 5. 台风:预报-登陆-断缆/漂移 ----------
engine.state.typhoons = engine.state.typhoons.filter((t) => t.phase === 'passed');
const mouthCell = findFreeCell(engine, 0);
assert(engine.buildRaft(mouthCell.col, mouthCell.row, 'hemp'), '湾口麻绳排(不加固)');
const mouth = engine.state.rafts.filter((r) => r.owner === 'player').pop()!;
for (let i = 0; i < 16; i++) {
  engine.addRopes(mouth.id, i, 2);
  engine.addFloats(mouth.id, i, 2);
}
engine.state.nextTyphoonDay = engine.state.day + 4;
let sawForecast = false;
let sawActive = false;
for (let d = 0; d < 10; d++) {
  engine.advance(10);
  if (engine.state.typhoons.some((t) => t.phase === 'forecast')) sawForecast = true;
  if (engine.state.typhoons.some((t) => t.phase === 'active')) sawActive = true;
}
const tp = engine.state.typhoons.find((t) => t.resolved)!;
console.log('   台风:', tp.name, '风', tp.actualWind.toFixed(0), 'm/s 路径', tp.actualTrack.toFixed(0), '°');
assert(sawForecast && sawActive, '台风经历预报与登陆两个阶段,真实路径登陆才揭晓');
const anyBroken = engine.state.rafts.some((r) => r.cables.some((c) => c.broken));
assert(anyBroken, '风浪拉力超过麻绳强度,锚缆断裂');
const anyDrift = engine.state.rafts.some((r) => r.status === 'drifting' || r.status === 'lost');
assert(anyDrift, '全断的排进入漂移/损失结算');

// ---------- 6. 加固/钢缆抗风 ----------
const steelCell = findFreeCell(engine, 1);
if (engine.buildRaft(steelCell.col, steelCell.row, 'steel')) {
  const steel = engine.state.rafts.filter((r) => r.owner === 'player').pop()!;
  engine.reinforce(steel.id);
  engine.state.typhoons = engine.state.typhoons.filter((t) => t.phase === 'passed');
  engine.state.nextTyphoonDay = engine.state.day + 4;
  for (let d = 0; d < 10; d++) engine.advance(10);
  const intact = steel.cables.filter((c) => !c.broken).length;
  console.log('   加固钢缆排剩余缆:', intact, '/', steel.cables.length);
  assert(intact >= steel.cables.length - 1, '加固钢缆排在台风中基本保持完好');
}

// ---------- 7. 提前收排 ----------
const target = engine.state.rafts.find((r) => r.owner === 'player' && r.status !== 'lost')!;
const beforeCount = engine.state.rafts.filter((r) => r.owner === 'player' && r.status !== 'lost').length;
const moneyBefore = engine.state.money;
engine.earlyRetrieve(target.id);
assert(
  engine.state.rafts.filter((r) => r.owner === 'player' && r.status !== 'lost').length === beforeCount - 1,
  '提前收排后该排被拆除'
);
assert(engine.state.money > moneyBefore, '收排获得蚝款与残值');

// ---------- 8. 长周期稳定性 ----------
for (let d = 0; d < 200; d++) engine.advance(10);
assert(Number.isFinite(engine.state.money), '长周期后资金为有限值');
console.log('   第', engine.state.day, '天 余额', Math.round(engine.state.money),
  '台风', engine.state.typhoons.length, '场 日志', engine.state.logs.length, '条');
console.log('   成熟重量基准', MATURE_WEIGHT, 'kg/串,吊绳', ROPE_LENGTH, 'm');

console.log('\n' + (failures === 0 ? '🎉 全部冒烟测试通过' : `⚠️ ${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
