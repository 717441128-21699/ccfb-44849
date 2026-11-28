import './ui/styles.css';
import { BAYS, depthAt, speed } from './game/bays';
import { CELL_SIZE } from './game/config';
import { GameEngine, createGame } from './game/engine';
import { flowAtCell, occupancy } from './game/flow';
import { bayById, seaStateAt } from './game/typhoon';
import type { CableKind, GameState, PageId, RaftState } from './game/types';
import { PhysicsWorld } from './physics/PhysicsWorld';
import { VisualWorld } from './three/VisualWorld';
import {
  buildPanel,
  cellInspectHtml,
  fmtMoney,
  hourLabel,
  livePanel,
  settlePanel,
  sitePanel
} from './ui/panels';

class App {
  engine: GameEngine;
  page: PageId = 'site';
  selectedSeg = 0;
  visual: VisualWorld | null = null;
  physics: PhysicsWorld;
  private panel = document.getElementById('panel')!;
  private raf = 0;
  private last = 0;
  private simAcc = 0;
  private hoverCell: { col: number; row: number } | null = null;
  private lastPointer: PointerEvent | null = null;

  constructor() {
    this.engine = new GameEngine(createGame());
    this.physics = new PhysicsWorld();
    window.addEventListener('pointermove', (e) => {
      this.lastPointer = e;
    });
    this.bindIntro();
    this.bindTopbar();
  }

  private bindIntro(): void {
    document.getElementById('btn-new')!.addEventListener('click', () => this.startNew());
    const cont = document.getElementById('btn-continue')!;
    if (GameEngine.load()) cont.hidden = false;
    cont.addEventListener('click', () => {
      const saved = GameEngine.load();
      if (saved) {
        this.engine = new GameEngine(saved);
        this.enterBay(saved.bayId ?? 'mid');
      }
    });
  }

  private startNew(): void {
    this.engine = new GameEngine(createGame((Date.now() % 100000) + 7));
    document.getElementById('intro')!.style.display = 'none';
    this.page = 'site';
    this.renderPanel();
    this.syncTabs();
  }

  private enterBay(bayId: string): void {
    if (!this.engine.state.bayId) this.engine.chooseBay(bayId);
    const bay = bayById(bayId);
    document.getElementById('intro')!.style.display = 'none';
    const wrap = document.getElementById('canvas-wrap')!;
    if (this.visual) this.visual.dispose();
    this.visual = new VisualWorld(wrap, bay, this.physics);
    this.visual.onPick = (hit) => this.handlePick(hit);
    this.physics.syncAll(this.engine.state);
    this.visual.syncRafts(this.engine.state);
    this.visual.updateTyphoon(this.engine.state.typhoons);
    this.refreshCellColors();
    this.visual.setView(this.page);
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    this.loop();
  }

  private bindTopbar(): void {
    document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) =>
      b.addEventListener('click', () => {
        this.page = b.dataset.page as PageId;
        if (!this.engine.state.bayId && this.page !== 'site') this.page = 'site';
        this.syncTabs();
        this.renderPanel();
        this.visual?.setView(this.page, this.selectedRaft());
      })
    );
    const pauseBtn = document.getElementById('btn-pause')!;
    pauseBtn.addEventListener('click', () => {
      const s = this.engine.state;
      s.paused = !s.paused;
      pauseBtn.textContent = s.paused ? '▶ 继续' : '⏸ 暂停';
    });
    document.querySelectorAll<HTMLButtonElement>('.spd').forEach((b) =>
      b.addEventListener('click', () => {
        this.engine.state.speed = Number(b.dataset.speed) as 1 | 2 | 4;
        document.querySelectorAll('.spd').forEach((x) => x.classList.toggle('on', x === b));
      })
    );
    document.getElementById('btn-save')!.addEventListener('click', () => {
      this.engine.save();
      this.engine.log('info', '进度已存档到浏览器本地');
    });
    document.getElementById('btn-clear-log')!.addEventListener('click', () => {
      this.engine.state.logs = [];
      this.renderLogs();
    });
  }

  private syncTabs(): void {
    document.querySelectorAll<HTMLButtonElement>('.tab').forEach((b) =>
      b.classList.toggle('on', b.dataset.page === this.page)
    );
  }

  private selectedRaft(): RaftState | null {
    const id = this.engine.state.selectedRaftId;
    return this.engine.state.rafts.find((r) => r.id === id) ?? null;
  }

  private handlePick(hit: { col: number; row: number; raftId?: string } | null): void {
    if (!hit) return;
    const s = this.engine.state;
    if (hit.raftId) {
      s.selectedRaftId = hit.raftId;
      if (this.page === 'site') this.page = 'build';
      this.syncTabs();
      const r = this.selectedRaft();
      this.visual?.setView(this.page, r);
      this.renderPanel();
      return;
    }
    if (hit.col < 0) return;
    this.hoverCell = { col: hit.col, row: hit.row };
    s.hoverCell = this.hoverCell;
    if (this.page === 'site') {
      document.getElementById('cell-name')!.textContent = `${hit.col + 1}列${hit.row + 1}行`;
      document.getElementById('cell-detail')!.innerHTML = cellInspectHtml(this.engine, hit.col, hit.row);
    } else if (this.page === 'build') {
      const existing = this.engine.raftAt(hit.col, hit.row);
      if (existing) {
        s.selectedRaftId = existing.id;
        this.selectedSeg = 0;
      } else {
        s.selectedRaftId = null;
      }
      this.renderPanel();
      const hint = document.getElementById('build-hint');
      if (hint && !existing) {
        const check = this.engine.canBuild(hit.col, hit.row);
        hint.innerHTML = check.ok
          ? `已选空格 ${hit.col + 1}-${hit.row + 1},在上方选锚缆方案建排。`
          : `<span class="danger-text">${hit.col + 1}-${hit.row + 1}:${check.reason}</span>`;
        hint.dataset.col = String(hit.col);
        hint.dataset.row = String(hit.row);
      }
    }
  }

  renderPanel(): void {
    switch (this.page) {
      case 'site':
        this.panel.innerHTML = sitePanel(this.engine);
        break;
      case 'build':
        this.panel.innerHTML = buildPanel(this.engine, this.selectedSeg);
        break;
      case 'live':
        this.panel.innerHTML = livePanel(this.engine);
        break;
      case 'settle':
        this.panel.innerHTML = settlePanel(this.engine);
        break;
    }
    this.bindPanelActions();
  }

  private bindPanelActions(): void {
    this.panel.querySelectorAll<HTMLElement>('[data-act]').forEach((el) => {
      el.addEventListener('click', () => {
        const act = el.dataset.act!;
        const s = this.engine.state;
        switch (act) {
          case 'choose-bay':
            this.enterBay(el.dataset.bay!);
            this.renderPanel();
            this.refreshCellColors();
            break;
          case 'build-here': {
            const hint = document.getElementById('build-hint');
            const col = Number(hint?.dataset.col ?? this.hoverCell?.col ?? NaN);
            const row = Number(hint?.dataset.row ?? this.hoverCell?.row ?? NaN);
            if (Number.isNaN(col)) {
              this.engine.log('warn', '先在海面点一个空格');
              return;
            }
            if (this.engine.buildRaft(col, row, el.dataset.cable as CableKind)) {
              this.afterStructureChange();
            }
            break;
          }
          case 'pick-seg':
            this.selectedSeg = Number(el.dataset.seg);
            this.renderPanel();
            break;
          case 'add-rope':
            if (s.selectedRaftId) this.engine.addRopes(s.selectedRaftId, this.selectedSeg, Number(el.dataset.n));
            this.renderPanel();
            break;
          case 'add-float':
            if (s.selectedRaftId) this.engine.addFloats(s.selectedRaftId, this.selectedSeg, Number(el.dataset.n));
            this.renderPanel();
            break;
          case 'remove-float':
            if (s.selectedRaftId) this.engine.removeFloats(s.selectedRaftId, this.selectedSeg, Number(el.dataset.n));
            this.renderPanel();
            break;
          case 'reinforce':
            if (s.selectedRaftId) this.engine.reinforce(s.selectedRaftId);
            this.afterStructureChange();
            break;
          case 'early-retrieve':
            if (s.selectedRaftId) this.engine.earlyRetrieve(s.selectedRaftId);
            this.afterStructureChange();
            break;
          case 'remoor':
            if (s.selectedRaftId) this.engine.remoor(s.selectedRaftId, 'nylon');
            this.afterStructureChange();
            break;
          case 'deselect':
            s.selectedRaftId = null;
            this.renderPanel();
            break;
          case 'select-raft':
            s.selectedRaftId = el.dataset.id!;
            if (this.page === 'settle') {
              this.renderPanel();
            } else {
              this.page = 'live';
              this.syncTabs();
              this.renderPanel();
            }
            this.visual?.setView(this.page, this.selectedRaft());
            break;
          case 'harvest-all':
            this.engine.harvestAll();
            this.afterStructureChange();
            break;
          case 'harvest-selected':
            if (s.selectedRaftId) {
              const r = this.selectedRaft();
              if (r) this.engine.harvestRaft(r);
            }
            this.afterStructureChange();
            break;
        }
      });
    });
  }

  private afterStructureChange(): void {
    this.physics.syncAll(this.engine.state);
    this.visual?.syncRafts(this.engine.state);
    this.refreshCellColors();
    this.markPanelDirty();
    this.renderPanel();
  }

  private refreshCellColors(): void {
    if (!this.visual || !this.engine.state.bayId) return;
    const bay = this.engine.bay;
    const s = this.engine.state;
    const occupied = occupancy(bay, s.rafts);
    const colors = new Map<string, number>();
    for (let row = 0; row < bay.rows; row++) {
      for (let col = 0; col < bay.cols; col++) {
        const depth = depthAt(bay, col, row, s.hour);
        const fi = flowAtCell(bay, col, row, s.hour, occupied);
        const sp = speed(fi.effective);
        let hex: number;
        if (depth < 7.5) hex = 0x7a3b32; // 浅水风险
        else if (sp > 0.55) hex = 0x2f6b4f;
        else if (sp > 0.3) hex = 0x2d5d78;
        else hex = 0x27435e;
        colors.set(`${col}-${row}`, hex);
      }
    }
    this.visual.setCellColors(colors);
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const s = this.engine.state;

    if (this.visual && !s.gameOver) {
      // 经营模拟:固定 20Hz
      this.simAcc += dt;
      const step = 0.05;
      let guard = 0;
      while (this.simAcc >= step && guard++ < 8) {
        this.engine.advance(step);
        this.simAcc -= step;
      }
      const bay = this.engine.bay;
      const tp = s.typhoons.find((t) => t.phase === 'active') ?? null;
      this.physics.syncAll(s);
      this.physics.step(
        step,
        (raft) => seaStateAt(bay, raft.col, raft.row, s.hour, tp),
        now / 1000
      );
      this.physics.writeBack();
      if (Math.floor(now / 200) !== this._lastUiTick) {
        this._lastUiTick = Math.floor(now / 200);
        this.visual.syncRafts(s);
        this.visual.updateTyphoon(s.typhoons);
        this.refreshCellColors();
        this.visual.updateFlow((col, row) => {
          const occ = occupancy(bay, s.rafts);
          const fi = flowAtCell(bay, col, row, s.hour, occ);
          return { x: fi.effective.x, z: fi.effective.z, factor: fi.factor };
        });
        this.visual.setWaveAmp(tp ? 0.55 : 0.22);
        const tpSig = s.typhoons.filter((t) => t.phase !== 'passed').map((t) => `${t.id}:${t.phase}`).join(',');
        if (tpSig !== this._tpSig) {
          this._tpSig = tpSig;
          this.markPanelDirty();
        }
        this.renderPanelThrottled();
        this.updateHud();
        if (s.gameOver && !this._gameOverShown) {
          this._gameOverShown = true;
          this.showGameOver();
        }
      }
    }
    if (this.visual) {
      const hit = this.visual.updateHover(s);
      this.updateTooltip(hit, this.lastPointer ?? undefined);
      this.visual.render(dt, now / 1000);
    }
  };

  private _lastUiTick = -1;
  private _lastPanelTick = -1;
  private _tpSig = '';
  private panelDirty = true;
  private _gameOverShown = false;

  private showGameOver(): void {
    const s = this.engine.state;
    const mask = document.getElementById('modal-mask')!;
    const modal = document.getElementById('modal')!;
    modal.innerHTML = `
      <h2>💸 资不抵债</h2>
      <p>台风季的赔偿和损失让你欠下 <b class="danger-text">${fmtMoney(-s.money)} 元</b>,蚝排经营难以为继。</p>
      <p class="muted">你坚持到了第 ${s.day} 天,共经历 ${s.totals.typhoons} 场台风,累计产蚝 ${s.totals.harvestedKg.toFixed(0)}kg。</p>
      <div class="choice">
        <button id="btn-restart" class="on">重新开一局</button>
      </div>
    `;
    mask.hidden = false;
    document.getElementById('btn-restart')!.addEventListener('click', () => location.reload());
  }

  markPanelDirty(): void {
    this.panelDirty = true;
  }

  private renderPanelThrottled(): void {
    // 搭建页只在结构变化时重绘,避免打断段选择;其余页 1.2s 刷新一次数据
    const tick = Math.floor(performance.now() / 1200);
    if (this.panelDirty || (this.page !== 'build' && tick !== this._lastPanelTick)) {
      this._lastPanelTick = tick;
      this.panelDirty = false;
      this.renderPanel();
      this.renderLogs();
    }
  }

  private updateHud(): void {
    const s = this.engine.state;
    document.getElementById('stat-day')!.textContent = String(s.day);
    document.getElementById('stat-hour')!.textContent = hourLabel(s.hour);
    document.getElementById('stat-money')!.textContent = fmtMoney(s.money);
    document.getElementById('stat-money')!.style.color = s.money < 0 ? '#ff8a7a' : '';
    document.getElementById('btn-pause')!.textContent = s.paused ? '▶ 继续' : '⏸ 暂停';
    const tp = s.typhoons.find((t) => t.phase !== 'passed');
    const wrap = document.getElementById('stat-typhoon-wrap')!;
    if (tp) {
      wrap.hidden = false;
      document.getElementById('stat-typhoon')!.textContent =
        `${tp.name}${tp.phase === 'forecast' ? ` D${tp.landfallDay}` : ' 过境'}`;
    } else {
      wrap.hidden = true;
    }
  }

  private renderLogs(): void {
    const box = document.getElementById('logs')!;
    box.innerHTML = this.engine.state.logs
      .map(
        (l) =>
          `<div class="log-line ${l.kind}"><span class="t">D${l.day} ${hourLabel(l.hour)}</span><span class="x">${l.text}</span></div>`
      )
      .join('');
  }

  private updateTooltip(hit: { col: number; row: number; raftId?: string } | null, ev?: PointerEvent): void {
    const tip = document.getElementById('tooltip')!;
    if (!hit || !this.engine.state.bayId) {
      tip.hidden = true;
      return;
    }
    let html = '';
    if (hit.raftId) {
      const r = this.engine.state.rafts.find((x) => x.id === hit.raftId);
      if (r) {
        const sea = seaStateAt(this.engine.bay, r.col, r.row, this.engine.state.hour, null);
        html = `<b>${r.id} · ${r.ownerName}家</b><br>状态:${r.status}<br>流速 ${speed(sea.flow).toFixed(2)}m/s · 缆 ${r.cables.filter((c) => !c.broken).length}/${r.cables.length}`;
      }
    } else if (hit.col >= 0) {
      html = cellInspectHtml(this.engine, hit.col, hit.row);
    }
    tip.innerHTML = html;
    tip.hidden = !html;
    if (html && ev) {
      const x = Math.min(window.innerWidth - 260, ev.clientX + 16);
      const y = Math.min(window.innerHeight - 160, ev.clientY + 16);
      tip.style.left = Math.max(370, x) + 'px';
      tip.style.top = y + 'px';
      tip.style.bottom = 'auto';
    }
  }
}

// 页面上的 BAYS 引用,确保 tree-shaking 不影响说明常量
void BAYS;
void CELL_SIZE;

const app = new App();
(window as unknown as { __engine: unknown; __physics: unknown; __app: unknown }).__engine = app.engine;
(window as unknown as { __physics: unknown }).__physics = app.physics;
(window as unknown as { __app: unknown }).__app = app;

if (import.meta.env.DEV) {
  await import('./test/browserSmoke');
}
