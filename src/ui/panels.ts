import { BAYS, depthAt, speed } from '../game/bays';
import {
  CABLE_SPECS,
  COST,
  FLOAT_BUOYANCY,
  MAX_FLOATS_PER_SEG,
  MAX_Ropes_PER_SEG,
  MATURE_WEIGHT,
  PRICE,
  RAFT_GRID
} from '../game/config';
import { flowAtCell } from '../game/flow';
import { evaluateRaft, evaluateSegment } from '../game/forceModel';
import { forecastDescription, seaStateAt } from '../game/typhoon';
import type { GameState, RaftState, SegmentState, TyphoonState } from '../game/types';
import type { GameEngine } from '../game/engine';

export function fmtMoney(n: number): string {
  return Math.round(n).toLocaleString('zh-CN');
}

export function hourLabel(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function statusTag(r: RaftState): string {
  switch (r.status) {
    case 'sunk':
      return '<span class="tag danger">下沉中</span>';
    case 'drifting':
      return '<span class="tag danger">脱锚漂移</span>';
    case 'lost':
      return '<span class="tag danger">已损失</span>';
    default:
      return r.owner === 'player' ? '<span class="tag good">我的排</span>' : '<span class="tag">邻排</span>';
  }
}

function cableSummary(r: RaftState): string {
  const groups = new Map<string, { total: number; broken: number }>();
  for (const c of r.cables) {
    const g = groups.get(c.kind) ?? { total: 0, broken: 0 };
    g.total++;
    if (c.broken) g.broken++;
    groups.set(c.kind, g);
  }
  return [...groups.entries()]
    .map(([k, g]) => `${CABLE_SPECS[k as keyof typeof CABLE_SPECS].label} ${g.total - g.broken}/${g.total}`)
    .join(' · ');
}

// ---------- 选址页 ----------

export function sitePanel(engine: GameEngine): string {
  const s = engine.state;
  if (!s.bayId) {
    return `
      <h2>海湾选址</h2>
      <p class="muted">三个湾地形、流速、遮蔽完全不同。水急的湾蚝长得快,但台风更凶、水深更大,对浮球和锚缆要求更高。</p>
      ${BAYS.map(
        (b) => `
        <div class="card" data-act="choose-bay" data-bay="${b.id}">
          <div class="name">${b.name}</div>
          <div class="desc">${b.desc}</div>
          <span class="tag">基底流速 ${b.baseFlow} m/s</span>
          <span class="tag">平均水深 ${b.baseDepth}m</span>
          <span class="tag ${b.shelter > 0.6 ? 'good' : b.shelter < 0.3 ? 'danger' : 'warn'}">风浪遮蔽 ${Math.round(b.shelter * 100)}%</span>
          <span class="tag ${b.typhoonExposure > 1.1 ? 'danger' : 'good'}">台风暴露 ×${b.typhoonExposure}</span>
          <span class="tag">造价 ×${b.costFactor}</span>
        </div>`
      ).join('')}
    `;
  }
  const bay = engine.bay;
  return `
    <h2>海湾选址 · ${bay.name}</h2>
    <p class="muted">已进驻。海面格颜色:绿=急流好水,蓝=缓流,红=浅水风险。点海面格子可查看该格水深与流速。</p>
    <div class="card" data-act="cell-inspect">
      <div class="name">当前格子 <span id="cell-name">-</span></div>
      <div id="cell-detail" class="muted">把鼠标移到海面格子上…</div>
    </div>
    <h3>本湾参数</h3>
    <span class="tag">${bay.cols}×${bay.rows} 个排格</span>
    <span class="tag">基底流速 ${bay.baseFlow} m/s</span>
    <span class="tag">遮蔽 ${Math.round(bay.shelter * 100)}%</span>
    <h3>全湾占用</h3>
    <div class="muted">共 ${s.rafts.filter((r) => r.bayId === bay.id && r.status !== 'lost').length} 张排(含邻排),排越密上游挡流越严重。</div>
  `;
}

// ---------- 搭建页 ----------

export function buildPanel(engine: GameEngine, selectedSeg: number): string {
  const s = engine.state;
  const r = s.rafts.find((x) => x.id === s.selectedRaftId) ?? null;
  if (!r) {
    return `
      <h2>蚝排搭建</h2>
      <p class="muted">在海面空格上新建蚝排(每张 4×4=16 段,每段独立挂吊串、加浮球)。也可点击已有排进行改造。</p>
      <h3>新排报价(含框架+4 条锚缆)</h3>
      ${(Object.keys(CABLE_SPECS) as Array<keyof typeof CABLE_SPECS>).map(
        (k) => {
          const c = CABLE_SPECS[k];
          const total = Math.round((COST.frame + c.cost * 4) * engine.bay.costFactor);
          return `
          <div class="card" data-act="build-here" data-cable="${k}">
            <div class="name">${c.label}方案 <span class="money">${fmtMoney(total)} 元</span></div>
            <div class="desc">${c.desc}</div>
            <span class="tag">断裂强度 ${c.strength}kgf</span><span class="tag">缆价 ${c.cost}/条</span>
          </div>`;
        }
      ).join('')}
      <p class="muted" id="build-hint">先点海面选一个空格。</p>
    `;
  }
  return raftEditor(engine, r, selectedSeg);
}

export function raftEditor(engine: GameEngine, r: RaftState, selectedSeg: number): string {
  const s = engine.state;
  const hour = s.hour;
  const depths = r.segments.map((_, i) => {
    const c = i % RAFT_GRID;
    const rr = Math.floor(i / RAFT_GRID);
    return depthAt(engine.bay, r.col + c - 1.5, r.row + rr - 1.5, hour);
  });
  const load = evaluateRaft(r, depths);
  const seg = r.segments[selectedSeg];
  const segLoad = evaluateSegment(seg, depths[selectedSeg]);
  const aliveRopes = r.segments.reduce((a, x) => a + (x.alive ? x.ropes : 0), 0);
  return `
    <h2>蚝排 ${r.id} ${statusTag(r)}</h2>
    <div class="muted">位置 ${r.col + 1}列${r.row + 1}行 · ${cableSummary(r)} · 建排第 ${s.day - r.buildDay + 1} 天</div>
    <h3>整排受力</h3>
    <div>总重量 <b class="${load.totalWeight > load.totalBuoy ? 'danger-text' : ''}">${load.totalWeight.toFixed(0)}kgf</b> /
      浮球总浮力 ${load.totalBuoy.toFixed(0)}kgf(另含框架储备浮力)</div>
    <div class="bar"><i class="${load.totalWeight > load.totalBuoy ? 'over' : ''}" style="width:${Math.min(100, (load.totalWeight / Math.max(1, load.totalBuoy)) * 100)}%"></i></div>
    <div class="muted">平均排面 ${load.avgDeckY.toFixed(2)}m(相对水面),${load.sinking ? '<span class="danger-text">已被压入水中!</span>' : '正常漂浮'}</div>

    <h3>16 段排(点击选择)</h3>
    <div class="seg-grid">
      ${r.segments
        .map((sg, i) => {
          const info = evaluateSegment(sg, depths[i]);
          const cls = [
            i === selectedSeg ? 'sel' : '',
            info.touchesBottom ? 'sink' : '',
            !sg.alive && sg.ropes ? 'dead' : ''
          ].join(' ');
          return `<div class="seg-cell ${cls}" data-act="pick-seg" data-seg="${i}">
            <b>${i + 1}</b>
            串${sg.ropes} 球${sg.floats}<br>
            ${info.touchesBottom ? '<span class="danger-text">触底</span>' : info.overload > 0 ? '<span style="color:#ffc978">超载</span>' : '正常'}
          </div>`;
        })
        .join('')}
    </div>

    <h3>第 ${selectedSeg + 1} 段</h3>
    <div class="muted">
      吊串 ${seg.ropes}/${MAX_Ropes_PER_SEG} · 浮球 ${seg.floats}/${MAX_FLOATS_PER_SEG} ·
      蚝重 ${seg.oysterWeight.toFixed(1)}kg/串 · ${seg.alive ? '存活' : '<span class="danger-text">已死亡</span>'}<br>
      本段重量 ${segLoad.weight.toFixed(0)}kgf,浮球浮力 ${segLoad.capacity}kgf,绳头高度 ${segLoad.ropeTipY.toFixed(1)}m,水深 ${depths[selectedSeg].toFixed(1)}m
      ${segLoad.touchesBottom ? '<br><span class="danger-text">绳头已触底!</span>' : ''}
    </div>
    <div class="row" style="margin-top:6px">
      <button class="action" data-act="add-rope" data-n="1">+1串蚝苗(${COST.ropeAndSeed}元)</button>
      <button class="action" data-act="add-rope" data-n="4">+4串</button>
      <button class="action orange" data-act="add-float" data-n="1">+1浮球(${COST.float}元)</button>
      <button class="action orange" data-act="add-float" data-n="2">+2浮球</button>
      <button class="action ghost" data-act="remove-float" data-n="1">拆1球(+${COST.floatRefund}元)</button>
    </div>
    <div class="muted">提示:每加一串,蚝成熟后约重 ${MATURE_WEIGHT}kg;一个浮球提供 ${FLOAT_BUOYANCY}kgf 浮力。</div>

    <h3>锚缆与避险</h3>
    <div class="row">
      <button class="action orange" data-act="reinforce" ${r.status !== 'normal' ? 'disabled' : ''}>台风加固(升缆+2条)</button>
      <button class="action red" data-act="early-retrieve" ${r.status === 'lost' ? 'disabled' : ''}>提前收排避险</button>
      <button class="action ghost" data-act="remoor" ${r.status === 'drifting' ? '' : 'disabled'}>重新抛锚</button>
    </div>
    <div class="muted">存活吊串 ${aliveRopes} 串 · 预计当前整排蚝价约 ${fmtMoney(
      r.segments.reduce((a, sg) => {
        const unit = !sg.alive ? PRICE.dead : sg.oysterWeight >= MATURE_WEIGHT * 0.85 ? PRICE.mature : PRICE.immature;
        return a + sg.ropes * sg.oysterWeight * unit;
      }, 0)
    )} 元</div>
    <div class="row" style="margin-top:8px"><button class="action ghost" data-act="deselect">返回新建列表</button></div>
  `;
}

// ---------- 海况页 ----------

export function livePanel(engine: GameEngine): string {
  const s = engine.state;
  const bay = engine.bay;
  const tp = s.typhoons.find((t) => t.phase !== 'passed') ?? null;
  const rafts = s.rafts.filter((r) => r.bayId === bay.id && r.status !== 'lost');
  return `
    <h2>海况实况</h2>
    ${tp ? typhoonBanner(tp) : '<div class="muted">当前无热带气旋,常规风浪。下一场台风窗口:第 ' + s.nextTyphoonDay + ' 天前后。</div>'}
    <h3>全湾排况(${rafts.length})</h3>
    ${rafts
      .map((r) => {
        const sea = seaStateAt(bay, r.col, r.row, s.hour, tp && tp.phase === 'active' ? tp : null);
        const depths = r.segments.map((_, i) => {
          const c = i % RAFT_GRID;
          const rr = Math.floor(i / RAFT_GRID);
          return depthAt(bay, r.col + c - 1.5, r.row + rr - 1.5, s.hour);
        });
        const load = evaluateRaft(r, depths);
        const intact = r.cables.filter((c) => !c.broken).length;
        const maxTension = Math.max(0, ...r.cables.map((c) => c.tension));
        const minStrength = Math.min(...r.cables.filter((c) => !c.broken).map((c) => CABLE_SPECS[c.kind].strength).concat([Infinity]));
        return `
        <div class="card ${s.selectedRaftId === r.id ? 'selected' : ''}" data-act="select-raft" data-id="${r.id}">
          <div class="name">${r.id} · ${r.ownerName}家 ${statusTag(r)}</div>
          <span class="tag">流速 ${speed(sea.flow).toFixed(2)}m/s</span>
          <span class="tag">风 ${sea.wind.toFixed(0)}m/s</span>
          <span class="tag">浪 ${sea.waveHeight.toFixed(1)}m</span>
          <span class="tag ${intact < r.cables.length ? 'danger' : 'good'}">缆 ${intact}/${r.cables.length}</span>
          ${maxTension > 0 ? `<span class="tag ${maxTension > minStrength * 0.8 ? 'danger' : 'warn'}">峰值拉力 ${maxTension.toFixed(0)}/${minStrength === Infinity ? '-' : minStrength}kgf</span>` : ''}
          <div class="muted">吃水 ${load.avgDeckY.toFixed(2)}m · 载荷率 ${(load.totalWeight / Math.max(1, load.totalBuoy) * 100).toFixed(0)}% · 绳头最低 ${load.minRopeTipY.toFixed(1)}m</div>
        </div>`;
      })
      .join('') || '<div class="muted">湾里还没有排。</div>'}
  `;
}

function typhoonBanner(tp: TyphoonState): string {
  if (tp.phase === 'forecast') {
    return `
      <div class="card" style="border-color:#ff8a7a">
        <div class="name danger-text">🌀 台风预报:${tp.name}</div>
        <div class="muted">${forecastDescription(tp)}</div>
        <div class="muted">路径锥只是概率,真实路线登陆才揭晓。现在可以:加固锚缆,或提前收排止损。</div>
      </div>`;
  }
  return `
    <div class="card" style="border-color:#ff2a2a;background:rgba(255,42,42,0.08)">
      <div class="name danger-text">🌊 台风 ${tp.name} 正在过境!</div>
      <div class="muted">真实路径偏${tp.actualTrack >= 0 ? '东' : '西'} ${Math.abs(tp.actualTrack).toFixed(0)}°,风力 ${tp.actualWind.toFixed(0)}m/s。各排缆绳按实时拉力结算。</div>
    </div>`;
}

// ---------- 结算页 ----------

export function settlePanel(engine: GameEngine): string {
  const s = engine.state;
  const mine = s.rafts.filter((r) => r.owner === 'player' && r.status !== 'lost');
  return `
    <h2>收成结算</h2>
    <h3>本季统计(第 ${s.season} 季)</h3>
    <span class="tag good">产蚝 ${s.totals.harvestedKg.toFixed(0)}kg</span>
    <span class="tag">收入 ${fmtMoney(s.totals.revenue)}元</span>
    <span class="tag danger">赔出 ${fmtMoney(s.totals.compensationPaid)}元</span>
    <span class="tag good">获赔 ${fmtMoney(s.totals.compensationReceived)}元</span>
    <span class="tag danger">失排 ${s.totals.raftLost}</span>
    <span class="tag warn">台风 ${s.totals.typhoons} 场</span>

    <h3>我的蚝排估值</h3>
    ${mine
      .map((r) => {
        const kg = r.segments.reduce((a, sg) => a + (sg.alive ? sg.ropes * sg.oysterWeight : 0), 0);
        const value = r.segments.reduce((a, sg) => {
          const unit = !sg.alive ? PRICE.dead : sg.oysterWeight >= MATURE_WEIGHT * 0.85 ? PRICE.mature : PRICE.immature;
          return a + sg.ropes * sg.oysterWeight * unit;
        }, 0);
        const mature = r.segments.filter((sg) => sg.alive && sg.oysterWeight >= MATURE_WEIGHT * 0.85).reduce((a, sg) => a + sg.ropes, 0);
        return `
        <div class="card" data-act="select-raft" data-id="${r.id}">
          <div class="name">${r.id} ${statusTag(r)}</div>
          <div class="muted">在养 ${kg.toFixed(0)}kg · 可成熟串 ${mature} · 估值 ${fmtMoney(value)}元</div>
        </div>`;
      })
      .join('') || '<div class="muted">还没有在养的排。</div>'}
    <div class="row" style="margin-top:8px">
      <button class="action orange" data-act="harvest-all">全部收成并拆排</button>
      <button class="action" data-act="harvest-selected" ${s.selectedRaftId ? '' : 'disabled'}>只收选中排</button>
    </div>

    <h3>资金流水(近 15 笔)</h3>
    ${s.ledger
      .slice(0, 15)
      .map(
        (t) =>
          `<div class="row" style="justify-content:space-between">
            <span class="muted">D${t.day} ${t.text}</span>
            <b class="${t.amount >= 0 ? 'good-text' : 'danger-text'}">${t.amount >= 0 ? '+' : ''}${fmtMoney(t.amount)}</b>
          </div>`
      )
      .join('')}
  `;
}

export function cellInspectHtml(engine: GameEngine, col: number, row: number): string {
  const bay = engine.bay;
  const s = engine.state;
  const occupiedSet = new Set(
    s.rafts.filter((r) => r.bayId === bay.id && r.status !== 'lost' && r.status !== 'drifting').map((r) => r.col * 100 + r.row)
  );
  const depth = depthAt(bay, col, row, s.hour);
  const fi = flowAtCell(bay, col, row, s.hour, occupiedSet);
  const occupant = s.rafts.find((r) => r.bayId === bay.id && r.col === col && r.row === row && r.status !== 'lost');
  return `
    <b>${col + 1}列 ${row + 1}行</b><br>
    水深(当前潮位) ${depth.toFixed(1)}m<br>
    原始流速 ${speed(fi.raw).toFixed(2)}m/s → 实际 ${speed(fi.effective).toFixed(2)}m/s
    ${fi.blockedBy ? `<span class="danger-text">(被上游${fi.blockedBy}处遮挡,折减${((1 - fi.factor) * 100).toFixed(0)}%)</span>` : '<span class="good-text">(无遮挡)</span>'}<br>
    ${occupant ? `${occupant.id} · ${occupant.ownerName}家占用` : '空格,可搭排'}
  `;
}

export function segSummary(sg: SegmentState): string {
  return `吊串${sg.ropes} 浮球${sg.floats} 蚝重${sg.oysterWeight.toFixed(0)}kg ${sg.alive ? '' : '(死)'}`;
}
